import 'server-only'

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import { withAccount } from '../code-review/accounts'
import { checkClaude } from '../code-review/claude'
import { getRepo, runAccount } from '../code-review/config'
import type { ChainItem } from './chain'
import { branchPrefixOf, getCodingConfig } from './config'
import { folderExists } from './drive'
import { AGENT_FLAGS, INVESTIGATE_ALLOWED_TOOLS, INVESTIGATE_DISALLOWED_TOOLS, agentEnv } from './guard'
import { type Screen, featureRepos } from './model'
import { stagePick } from './stages'
import { type FeatureRow, getFeature, getTaskRow, insertMessage, insertTask, listTasks, patchTask } from './store'

/**
 * The description changed after an app's UI mockup was merged: an agent — not the user — decides, screen by
 * screen, whether the mockup still shows the new description. None to redo → the app takes the description as
 * seen (the warning ends) and keeps the agent's reasons for the user to read; some to redo → the app opens a
 * mockup task for those screens and starts it, the user only settles the new shots. Run by the ticker, once per
 * change (by its diff), on the merged mockup task's record.
 */

export interface ScreenVerdict {
  screen: string
  verdict: 'same' | 'redo'
  why: string
  /** For `redo`: what has to look different. */
  changes: string[]
}

export interface MockupCheck {
  /** Hash of the change checked: a newer change is checked again. */
  key: string
  state: 'running' | 'done' | 'failed'
  at: string
  screens: ScreenVerdict[]
  /** What the app did with the verdict. */
  acted?: 'ack' | 'redo'
  redoTaskId?: number
  error?: string
  /** The user read the verdict (the note on the screens goes away). */
  seen?: boolean
}

export function mockupCheckOf(basis: string): MockupCheck | undefined {
  try {
    return (JSON.parse(basis || '{}') as { mockupCheck?: MockupCheck }).mockupCheck
  } catch {
    return undefined
  }
}

function saveCheck(taskId: number, check: MockupCheck) {
  let b: Record<string, unknown> = {}
  try {
    b = JSON.parse(getTaskRow(taskId)?.basis || '{}')
  } catch {}
  patchTask(taskId, { basis: JSON.stringify({ src: {}, ...b, mockupCheck: check }) })
}

export const mockupCheckKey = (mc: NonNullable<ChainItem['mockupChange']>) => createHash('sha1').update(`${mc.screens.join('|')}\n${mc.diff}`).digest('hex').slice(0, 16)

const running = new Set<number>()
const FAILED_RETRY_MS = 30 * 60_000

/** `claude -p` with stdin closed; stdout back, or the error it printed. */
function run(bin: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs)
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    child.on('error', reject)
    child.on('close', (code) => {
      clearTimeout(timer)
      if (out.trim()) resolve(out)
      else reject(new Error(err.trim() || `claude thoát với mã ${code}`))
    })
  })
}

const SCHEMA = {
  type: 'object',
  properties: {
    screens: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          screen: { type: 'string', description: 'Tên màn, đúng như trong danh sách.' },
          verdict: { type: 'string', enum: ['same', 'redo'], description: 'same: ảnh mockup hiện có vẫn đúng mô tả mới. redo: màn phải hiện khác đi.' },
          why: { type: 'string', description: 'Lý do ngắn (1–3 câu, tiếng Việt), dẫn chỗ đổi trong mô tả và điều thấy trên ảnh.' },
          changes: { type: 'array', items: { type: 'string' }, description: 'Với redo: từng điểm màn phải khác (thêm / bớt / đổi phần tử, chữ, trạng thái). Với same: [].' },
        },
        required: ['screen', 'verdict', 'why', 'changes'],
      },
    },
  },
  required: ['screens'],
} as const

/** The screens of an app's functional description, as its spec task listed them. */
function specScreens(featureId: number, repoId: string): Screen[] {
  const spec = listTasks(featureId).find((x) => x.mode === 'doc' && x.docKind === 'spec' && x.repoId === repoId)
  return (spec?.result?.screens ?? []) as Screen[]
}

/** Each screen's images in docs/mockups/ (the shots in the description), by the slugs its mockup tasks tied to it. */
async function imagesOf(f: FeatureRow, repoId: string, names: string[]): Promise<Record<string, string[]>> {
  const { mockupSlugs } = await import('./mockup-screens')
  const low = (s: string) => s.trim().toLowerCase()
  const slugs = listTasks(f.id)
    .filter((t) => t.uiMockup && t.repoId === repoId)
    .flatMap((t) => mockupSlugs(t.id))
  const files = (await fs.readdir(path.join(f.folder, 'docs', 'mockups')).catch(() => [] as string[])).filter((n) => /\.(png|jpe?g)$/i.test(n))
  const out: Record<string, string[]> = {}
  for (const n of names) {
    const mine = [...new Set(slugs.filter((s) => low(s.screen) === low(n)).map((s) => s.slug))]
    // Final shots only (an option's images carry «--»).
    out[n] = files.filter((x) => mine.some((s) => (x.startsWith(`${s}.`) || x.startsWith(`${s}_`)) && !x.includes('--'))).sort()
  }
  return out
}

async function judge(f: FeatureRow, mc: NonNullable<ChainItem['mockupChange']>, screens: Screen[], images: Record<string, string[]>): Promise<ScreenVerdict[]> {
  const claude = await checkClaude()
  if (!claude.ok) throw new Error(claude.problem)
  const list = screens
    .map((s) => {
      const imgs = images[s.name] ?? []
      return [
        `### ${s.name}`,
        s.what ? `Mô tả màn: ${s.what}` : '',
        s.states.length ? `Trạng thái: ${s.states.join('; ')}` : '',
        imgs.length ? `Ảnh mockup hiện có (đọc bằng Read): ${imgs.map((x) => `docs/mockups/${x}`).join(', ')}` : 'Không thấy ảnh mockup của màn này.',
        mc.byScreen[s.name] ? `Chỗ mô tả đổi nhắc tới màn này:\n\`\`\`diff\n${mc.byScreen[s.name].slice(0, 5000)}\n\`\`\`` : '',
      ]
        .filter(Boolean)
        .join('\n')
    })
    .join('\n\n')
  const prompt = [
    `Mô tả chức năng ${mc.app} đã đổi SAU KHI mockup UI của app đã chốt. Bạn quyết định, từng màn bên dưới, mockup hiện có còn đúng mô tả mới không. Người dùng chỉ xem lại kết luận của bạn, không tự so.`,
    'Cách làm: đọc chỗ đổi (+ mới, - cũ), mở ảnh mockup của màn (Read) và, nếu cần ngữ cảnh, mô tả chức năng hiện tại trong docs/ của thư mục này.',
    '- `same`: màn trông y như cũ — chỗ đổi chỉ là logic / dữ liệu / đếm / đồng bộ, hoặc chữ không hiện trên màn. Ảnh hiện có vẫn minh hoạ đúng.',
    '- `redo`: màn phải HIỆN KHÁC — thêm / bớt / đổi chỗ phần tử, đổi chữ hiện trên màn, thêm / bỏ trạng thái (rỗng, lỗi, mờ / ẩn, dòng giải thích…), hoặc ảnh đang vẽ điều mô tả mới không còn cho phép.',
    'Chỉ `redo` khi chỉ ra được cụ thể điểm nào trên ảnh sai so với mô tả mới. Không chắc thì nói rõ trong lý do, vẫn chọn một bên.',
    `Toàn bộ chỗ mô tả đã đổi:\n\`\`\`diff\n${mc.diff.slice(0, 30000)}\n\`\`\``,
    `## Các màn cần xét\n\n${list}`,
    'Trả mỗi màn một mục, đúng tên màn như trên. Viết tiếng Việt.',
  ].join('\n\n')
  const pick = stagePick(getCodingConfig().stageModels, 'scan')
  const args = [
    '-p',
    prompt,
    '--output-format',
    'json',
    '--json-schema',
    JSON.stringify(SCHEMA),
    '--allowedTools',
    INVESTIGATE_ALLOWED_TOOLS.join(','),
    '--disallowedTools',
    INVESTIGATE_DISALLOWED_TOOLS.join(','),
    ...AGENT_FLAGS,
    '--model',
    pick.model,
    '--effort',
    pick.effort,
  ]
  const stdout = await run(claude.bin, args, f.folder, withAccount(agentEnv(process.env), runAccount()), 600_000)
  const res = JSON.parse(stdout) as { is_error?: boolean; result?: string; structured_output?: { screens?: ScreenVerdict[] } }
  const got = res.structured_output?.screens
  if (res.is_error || !Array.isArray(got)) throw new Error(res.result || 'Agent không trả kết luận.')
  const low = (s: string) => s.trim().toLowerCase()
  // Every screen asked gets a verdict; one the agent left out is redone (safer than a silent «same»).
  return screens.map((s) => {
    const v = got.find((x) => low(x.screen) === low(s.name))
    return v
      ? { screen: s.name, verdict: v.verdict === 'redo' ? 'redo' : 'same', why: String(v.why ?? '').trim(), changes: (v.changes ?? []).map(String).filter(Boolean) }
      : { screen: s.name, verdict: 'redo', why: 'Agent không trả kết luận cho màn này — làm lại cho chắc.', changes: [] }
  })
}

async function decision(f: FeatureRow, slug: string, text: string) {
  const cfg = getCodingConfig()
  if (!f.folder || !cfg.member || !(await folderExists(f.folder))) return
  const d = new Date()
  const p2 = (n: number) => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`
  const head = ['---', `owner: ${cfg.member}`, 'type: decision', `feature: ${f.jiraKey}`, `created: ${d.toISOString().slice(0, 16).replace('T', ' ')}`, '---', ''].join('\n')
  await fs.mkdir(path.join(f.folder, 'decisions'), { recursive: true })
  await fs.writeFile(path.join(f.folder, 'decisions', `${stamp}-${cfg.member}-${slug}.md`), `${head}${text}\n`).catch(() => {})
}

/** The brief a mockup task gets for one screen to redo: as the «Code mockup» button writes it, with the agent's points. */
function redoBrief(s: Screen, v: ScreenVerdict, diff: string): string {
  return [
    `[Mockup] Màn: ${s.name} (${s.change === 'new' ? 'mới' : 'chỉnh sửa'})`,
    s.what,
    s.states.length ? `Trạng thái cần hình: ${s.states.join('; ')}` : '',
    s.reach ? `Vào tới màn: ${s.reach}` : '',
    'Mô tả chức năng của màn này đã đổi sau lần mockup trước: làm lại mockup đúng mô tả HIỆN TẠI (đọc kỹ các quy tắc / trạng thái đã đổi), chụp lại các ảnh bị ảnh hưởng.',
    `Điểm phải khác (agent kiểm đã chỉ ra):\n${v.changes.length ? v.changes.map((c) => `- ${c}`).join('\n') : `- ${v.why}`}`,
    diff ? `Chỗ mô tả đã đổi liên quan tới màn này (+ mới, - cũ):\n\`\`\`diff\n${diff.slice(0, 6000)}\n\`\`\`` : '',
  ]
    .filter(Boolean)
    .join('\n')
}

/** A new UI-mockup task of the app, named like the ones before it (…_ui-mockup-N). 0 when the work has no such repo. */
function newMockupTask(f: FeatureRow, repoId: string, note: string): number {
  const fr = featureRepos(f).find((r) => r.repoId === repoId)
  if (!fr) return 0
  const tasks = listTasks(f.id)
  const head = `${branchPrefixOf(getCodingConfig(), fr.repoId)}task/`
  let branch = `${head}${f.jiraKey}_ui-mockup`
  for (let i = 2; tasks.some((t) => t.branch === branch && t.repoId === fr.repoId); i++) branch = `${head}${f.jiraKey}_ui-mockup-${i}`
  return insertTask({ featureId: f.id, jiraKey: f.jiraKey, title: 'Code UI mockup', note: note.trim(), branch, repoId: fr.repoId, baseRef: fr.baseRef, mode: 'code', uiMockup: true })
}

/**
 * One merged mockup's change, checked (in the background) and acted on. Skipped while one runs, once done for
 * this change, and for 30 minutes after a failure.
 */
export async function checkMockupChange(f: FeatureRow, item: ChainItem, force = false): Promise<void> {
  const mc = item.mockupChange
  if (!mc || running.has(item.taskId) || !f.folder || !(await folderExists(f.folder))) return
  const key = mockupCheckKey(mc)
  const had = mockupCheckOf(getTaskRow(item.taskId)?.basis ?? '')
  if (!force && had?.key === key && (had.state !== 'failed' || Date.now() - Date.parse(had.at) < FAILED_RETRY_MS)) return
  // A newer mockup task already redoing this app: it is made from the new description.
  if (listTasks(f.id).some((t) => t.uiMockup && t.repoId === mc.repoId && t.id !== item.taskId && t.state !== 'merged' && t.state !== 'stopped')) return
  const all = specScreens(f.id, mc.repoId)
  const low = (s: string) => s.trim().toLowerCase()
  // The screens the change names; none named → every screen that has a mockup.
  const images = await imagesOf(f, mc.repoId, all.map((s) => s.name))
  const screens = mc.screens.length ? all.filter((s) => mc.screens.some((n) => low(n) === low(s.name))) : all.filter((s) => (images[s.name] ?? []).length)
  if (!screens.length) return
  running.add(item.taskId)
  const at = new Date().toISOString()
  saveCheck(item.taskId, { key, state: 'running', at, screens: [] })
  try {
    const verdicts = await judge(f, mc, screens, images)
    const redo = verdicts.filter((v) => v.verdict === 'redo')
    const app = getRepo(mc.repoId)?.name ?? mc.app
    const lines = verdicts.map((v) => `- ${v.screen}: ${v.verdict === 'redo' ? 'cần mockup lại' : 'vẫn đúng'} — ${v.why}${v.changes.length ? `\n${v.changes.map((c) => `  - ${c}`).join('\n')}` : ''}`).join('\n')
    if (!redo.length) {
      const { acknowledgeChain } = await import('./chain')
      for (const id of [item.taskId, ...(item.also ?? [])]) await acknowledgeChain(id)
      await decision(f, `mockup-van-dung-${item.taskId}`, `# Mockup ${app} vẫn đúng sau khi mô tả đổi\n\nAgent kiểm từng màn (người dùng xem lại):\n${lines}`)
      saveCheck(item.taskId, { key, state: 'done', at, screens: verdicts, acted: 'ack' })
      insertMessage({ taskId: item.taskId, role: 'app', body: `Mô tả chức năng đổi sau mockup — agent đã kiểm, mockup vẫn đúng:\n${lines}`, state: 'done' })
      return
    }
    // Some screens look different now: a mockup task for them, started at once (its branch is the app's own name).
    const note = redo.map((v) => redoBrief(screens.find((s) => s.name === v.screen)!, v, mc.byScreen[v.screen] || mc.diff)).join('\n\n')
    const r = { id: newMockupTask(f, mc.repoId, note) }
    if (!r.id) throw new Error('Không tạo được task mockup làm lại (việc này không có repo đó).')
    await decision(f, `mockup-lai-${item.taskId}`, `# Mockup ${app} cần làm lại sau khi mô tả đổi\n\nAgent kiểm từng màn:\n${lines}\n\nApp mở task mockup ${r.id} cho các màn cần làm lại.`)
    saveCheck(item.taskId, { key, state: 'done', at, screens: verdicts, acted: 'redo', redoTaskId: r.id })
    insertMessage({ taskId: item.taskId, role: 'app', body: `Mô tả chức năng đổi sau mockup — agent đã kiểm:\n${lines}\n\nĐã mở task mockup ${r.id} cho ${redo.length} màn cần làm lại.`, state: 'done' })
    const { talkToAgent } = await import('./runner')
    await talkToAgent(r.id, '', true)
  } catch (err) {
    saveCheck(item.taskId, { key, state: 'failed', at, screens: [], error: (err as Error).message.slice(0, 500) })
  } finally {
    running.delete(item.taskId)
  }
}

/** The ticker: every merged mockup with a change not checked yet, checked in the background. */
export function tickMockupChecks(f: FeatureRow, items: ChainItem[]): void {
  for (const it of items) if (it.kind === 'act' && it.mockupChange) void checkMockupChange(f, it).catch((err) => console.error('[coding] mockup check', f.id, err))
}

/** «Đã xem» on the agent's verdict. */
export function markMockupCheckSeen(taskId: number): void {
  const c = mockupCheckOf(getTaskRow(taskId)?.basis ?? '')
  if (c) saveCheck(taskId, { ...c, seen: true })
}

/** The verdict of the merged mockups of an app, newest first: what the screen pages show. */
export function mockupChecksOf(featureId: number, repoId: string): Array<MockupCheck & { taskId: number }> {
  const f = getFeature(featureId)
  if (!f) return []
  return listTasks(f.id)
    .filter((t) => t.uiMockup && t.repoId === repoId && t.state === 'merged')
    .map((t) => ({ taskId: t.id, c: mockupCheckOf(getTaskRow(t.id)?.basis ?? '') }))
    .filter((x): x is { taskId: number; c: MockupCheck } => Boolean(x.c))
    .map((x) => ({ ...x.c, taskId: x.taskId }))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
}
