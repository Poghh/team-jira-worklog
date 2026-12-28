import { mockupOnce } from './mockup-once'
import 'server-only'

import fs from 'node:fs/promises'
import path from 'node:path'

import { getRepo } from '../code-review/config'
import { getCodingConfig, memberSlug, syncOf } from './config'
import { docHash, stripFrontMatter } from './doc-storage'
import { docFingerprint } from './drive'
import { contains, fetchOrigin, mergeBase, newOnMaster } from './git'
import { type StepId, featureRepos, parsePublish, withoutSpecs } from './model'
import { checkSettled } from './impacts'
import { docPath, talkToAgent } from './runner'
import { sectionState, splitSections } from './sections'
import { type TaskView, getFeature, getTaskRow, insertTask, listMessages, listTasks, patchTask, queuedMessages } from './store'
import { noSpecRepos, reviewsFor, sharedDocKey, teamPublishes } from './team'
import { mockupCodeFor } from './mockup-code'
import { type ChangeRequest, listChanges } from './changes'
import { followedAll, isCoding, stopKeys } from './code-phase'
import { codeStops, pauseStoppedCode, resumeCode } from './code-stop'
import { heldOf } from './held-changes'
import { MOCKUP_AGAIN } from './stale-label'

/**
 * The chain of a work: each step is made from the ones before it.
 *   analysis → functional description (per app) → TDD → Jira split → code tasks
 *   functional description → UI mockups
 *   master (or develop) synced into the work's branch → code tasks, impact scan
 * Each task keeps (column `basis`) the version of every input it was last made
 * from. When an input changes and has settled (approved / reviewed clean), the
 * tasks made from the older version are flagged, and asked to follow — or,
 * where only the user can act (a merged task, a branch to rebase), warned
 * until done. Nothing that changed upstream is silently left behind.
 */

type FeatureRow = NonNullable<ReturnType<typeof getFeature>>

interface Basis {
  /** input key → hash of the version this task was made from */
  src: Record<string, string>
  /** inputs sent to its agent and not answered yet */
  pending?: { at: number; what: string[] }
  /** analysis task: repos synced with master since the last impact scan, waiting for the others (one scan for all) */
  wait?: { since: number; ranges: Record<string, { from: string; to: string; source: string }> }
  /** "Quét ngay": do not wait for the other repos */
  scanNow?: boolean
  /** Impact warnings the user closed (openImpacts). */
  impactSeen?: string[]
  /** Batches of held changes (change request ids) already taken as followed by this UI-mockup task. */
  absorbed?: string[]
  /** The agent's answer to the last follow-up: no impact / updated — shown until looked at */
  lastCheck?: { at: number; what: string[]; verdict: CheckVerdict; summary: string }
}

interface Input {
  key: string
  label: string
  hash: string
  /** approved / reviewed clean — only then does it go down the chain */
  settled: boolean
  /** where its earlier versions are (docs/history/<name>/) and the text now — to show what changed */
  history?: string
  text?: string
}

/** What an agent's check of a change came to: nothing to change, changed, a point only the user can decide, unclear. */
export type CheckVerdict = 'clean' | 'changed' | 'ask' | 'unknown'

/** The agent's label at the head of its answer; «no change» with a question for the user inside counts as asking. */
export function checkVerdict(said: string, made: boolean): CheckVerdict {
  // The label it was told to open with wins: a turn lists the commits still waiting again, reworded — not new changes.
  if (!/^\s*\[Không ảnh hưởng\]/i.test(said) && made) return 'changed'
  if (/\[Đã cập nhật\]/i.test(said)) return 'changed'
  if (/\[Cần bạn quyết\]/i.test(said) || /bạn (có )?muốn sửa không|cần bạn (duyệt|quyết|xác nhận)/i.test(said)) return 'ask'
  return /\[Không ảnh hưởng\]/i.test(said) ? 'clean' : 'unknown'
}

export interface ChainItem {
  taskId: number
  title: string
  step: StepId
  /** updating: sent to its agent · act: the user has to do something · wait: will be sent when the agent is free */
  kind: 'updating' | 'act' | 'wait' | 'checked'
  what: string
  /** The impact scan waiting for the other repos to sync. */
  scanWait?: { synced: string[]; behind: string[]; since: number }
  /** kind 'checked': the agent looked at a change — no impact / updated / asks the user / see its answer. */
  verdict?: CheckVerdict
  /** A merged UI mockup whose description changed: what changed, so the user knows which screens to look at. */
  /** A merged UI mockup behind its description: the screens named in the change; `coder` = the app's code task not merged yet (it codes the new description). */
  /** Other merged mockup tasks this item speaks for (mockup-once.ts): settled together. */
  also?: number[]
  mockupChange?: { screens: string[]; byScreen: Record<string, string>; sections: string[]; diff: string; app: string; repoId: string; featureId: number; coder: string }
}

const parseBasis = (s: string): Basis => {
  try {
    const v = JSON.parse(s) as Basis
    // No `src` yet: the other fields (extraKeys, jiraMine…) are kept — the whole basis is written back.
    return v && typeof v === 'object' ? { ...v, src: v.src && typeof v.src === 'object' ? v.src : {} } : { src: {} }
  } catch {
    return { src: {} }
  }
}

/** A document's text without its images (a mockup inserted into the description does not change what a mockup is made from). */
// Images and the notes marking where an image goes: putting the chosen mockups in changes nothing a task follows.
const withoutImages = (t: string) => t.replace(/^!\[[^\]]*\]\([^)]*\)\s*$/gm, '').replace(/^\s*<!--\s*hình:[^\n]*-->\s*$/gim, '').replace(/\n{3,}/g, '\n\n')

/** The work's tasks without the descriptions of apps that need none: those follow nothing and hold nothing back. */
const chainTasks = async (f: FeatureRow): Promise<TaskView[]> => withoutSpecs(listTasks(f.id), await noSpecRepos(f))

async function inputsOf(f: FeatureRow, tasks: TaskView[]): Promise<Map<string, Input>> {
  const out = new Map<string, Input>()
  if (!f.folder) return out
  const raw = await fs.readFile(path.join(f.folder, 'docs', 'analysis.md'), 'utf8').catch(() => '')
  if (raw.trim()) {
    const text = stripFrontMatter(raw).trim()
    const reviews = await reviewsFor(f, 'analysis', 'analysis')
    const parts = splitSections(raw)
    out.set('analysis', { key: 'analysis', label: 'Bản phân tích', hash: docHash(text), settled: parts.length > 0 && parts.every((p) => sectionState(p, reviews[p.id]) === 'ok'), history: 'analysis', text })
  }
  const repos = new Map(featureRepos(f).map((r) => [r.repoId, getRepo(r.repoId)?.name ?? r.repoId]))
  for (const t of tasks.filter((x) => x.mode === 'doc')) {
    const file = docPath(f, t as never)
    const text = stripFrontMatter(await fs.readFile(file, 'utf8').catch(() => '')).trim()
    if (!text) continue
    const fp = await docFingerprint(f.folder, text)
    const idle = t.state !== 'running' && t.state !== 'reviewing' && !queuedMessages(t.id).length
    // Reviewed and published here — or published by a teammate (a document taken over either way): the same text.
    const settled = idle && (fp === t.publish?.reviewedHash || fp === t.publish?.hash || (await teamPublishes(f.folder, t)).some((x) => x.hash === fp))
    const kind = t.docKind === 'spec' ? 'spec' : 'tdd'
    const name = `${kind === 'spec' ? 'Mô tả chức năng' : 'TDD'} ${repos.get(t.repoId) ?? ''}`.trim()
    const history = path.basename(file, '.md')
    out.set(`${kind}:${t.repoId}`, { key: `${kind}:${t.repoId}`, label: name, hash: docHash(text), settled, history, text })
    if (kind === 'spec') out.set(`specui:${t.repoId}`, { key: `specui:${t.repoId}`, label: name, hash: docHash(withoutImages(text)), settled, history, text })
  }
  // New code from master (develop for iOS Classic) synced into the work's branch: the point where they last met.
  const cfg = getCodingConfig()
  for (const r of featureRepos(f)) {
    const repo = getRepo(r.repoId)
    if (!repo?.localPath) continue
    const from = syncOf(cfg, r.repoId).from
    const mb = await mergeBase(repo.localPath, `origin/${r.baseRef}`, `origin/${from}`)
    if (mb) out.set(`sync:${r.repoId}`, { key: `sync:${r.repoId}`, label: `Code mới từ ${from} vào nhánh ${r.baseRef} (${repos.get(r.repoId)})`, hash: mb, settled: true })
  }
  return out
}

/** The inputs a task is made from (only those that exist). */
function keysOf(t: TaskView, inputs: Map<string, Input>): string[] {
  const has = (k: string) => inputs.has(k)
  const r = t.repoId
  let keys: string[] = []
  if (t.mode === 'doc') keys = t.docKind === 'spec' ? ['analysis'] : ['analysis', `spec:${r}`]
  else if (t.mode === 'code' && t.uiMockup) keys = [`specui:${r}`]
  else if (t.mode === 'code') keys = [`spec:${r}`, `tdd:${r}`, `sync:${r}`]
  else if (t.mode === 'plan') keys = [...inputs.keys()].filter((k) => k.startsWith('spec:') || k.startsWith('tdd:'))
  // The analysis task stands for the work itself: new code synced from master is scanned for impact on it.
  else if (t.mode === 'analyze') keys = [...inputs.keys()].filter((k) => k.startsWith('sync:'))
  return keys.filter(has)
}

/** The documents an input is itself made from: analysis → description → TDD. */
function upstreamOf(k: string): string[] {
  const [kind, r] = k.split(':')
  if (kind === 'spec' || kind === 'specui') return ['analysis']
  if (kind === 'tdd') return ['analysis', `spec:${r}`]
  return []
}

/** The input key a document task writes (its own document), '' for other tasks. */
const outputOf = (t: TaskView) => (t.mode === 'doc' ? `${t.docKind === 'spec' ? 'spec' : 'tdd'}:${t.repoId}` : t.mode === 'analyze' ? 'analysis' : '')

/**
 * Where the steps before a task still stand unsettled: a document being written or not approved yet, a document
 * task that has not followed its own inputs yet, a change request whose document items are not done. A task only
 * gets a change once everything before it is clean — otherwise it would run once per document as each settles
 * (code + cases + tests again each time), and again later.
 */
function upstreamHold(t: TaskView, keys: string[], inputs: Map<string, Input>, behind: Set<string>, openCr: string[]): string[] {
  const all = new Set<string>()
  for (const k of keys.filter((x) => !x.startsWith('sync:'))) for (const u of [k, ...upstreamOf(k)]) all.add(u.replace(/^specui:/, 'spec:'))
  // A plan reads every document; code (and a mockup) its repo's; sync-only (master code) waits for the documents too.
  if (t.mode === 'code' && !t.uiMockup) for (const u of ['analysis', `spec:${t.repoId}`, `tdd:${t.repoId}`]) all.add(u)
  all.delete(outputOf(t))
  const out = [...all].filter((k) => inputs.has(k) && (!inputs.get(k)!.settled || behind.has(k))).map((k) => inputs.get(k)!.label)
  return [...out, ...openCr]
}

function stepOf(t: TaskView): StepId {
  if (t.mode === 'doc') return t.docKind === 'spec' ? 'spec' : 'tdd'
  if (t.mode === 'code' && t.uiMockup) return 'spec'
  if (t.mode === 'plan') return 'jira'
  if (t.mode === 'analyze') return 'analyze'
  return 'tasks'
}

/** The earlier version (by hash) in docs/history/<name>/, to show what changed. */
async function earlier(f: FeatureRow, input: Input, hash: string): Promise<string | null> {
  if (!input.history) return null
  const dir = path.join(f.folder, 'docs', 'history', input.history)
  const names = (await fs.readdir(dir).catch(() => [] as string[])).filter((n) => n.endsWith('.md')).sort().reverse().slice(0, 40)
  for (const n of names) {
    const t = stripFrontMatter(await fs.readFile(path.join(dir, n), 'utf8').catch(() => '')).trim()
    if (docHash(t) === hash || docHash(withoutImages(t)) === hash) return t
  }
  return null
}

/** Changed lines of two texts (unified, 1 line of context), capped. */
export function lineDiff(before: string, after: string, cap = 8000): string {
  const a = before.split('\n')
  const b = after.split('\n')
  const n = a.length
  const m = b.length
  if (n * m > 4_000_000) return ''
  const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  const rows: Array<[string, string]> = []
  let i = 0
  let j = 0
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      rows.push([' ', a[i]])
      i++
      j++
    } else if (j >= m || (i < n && dp[i + 1][j] >= dp[i][j + 1])) rows.push(['-', a[i++]])
    else rows.push(['+', b[j++]])
  }
  const keep = rows.map((r, x) => r[0] !== ' ' || rows[x - 1]?.[0] !== ' ' || rows[x + 1]?.[0] !== ' ')
  let out = ''
  let gap = false
  rows.forEach((r, x) => {
    if (!keep[x] || (r[0] === ' ' && !rows.slice(Math.max(0, x - 1), x + 2).some((y) => y[0] !== ' '))) {
      if (!gap) out += '…\n'
      gap = true
      return
    }
    gap = false
    out += `${r[0]} ${r[1]}\n`
  })
  return out.length > cap ? `${out.slice(0, cap)}\n… (còn nữa — đọc bản đầy đủ trong thư mục chung)` : out
}

async function changeText(f: FeatureRow, inputs: Map<string, Input>, keys: string[], basis: Basis): Promise<string> {
  const parts: string[] = []
  for (const k of keys) {
    const inp = inputs.get(k)!
    if (k.startsWith('sync:')) continue
    const old = basis.src[k] ? await earlier(f, inp, basis.src[k]) : null
    const d = old !== null && inp.text ? lineDiff(k.startsWith('specui:') ? withoutImages(old) : old, k.startsWith('specui:') ? withoutImages(inp.text) : inp.text) : ''
    parts.push(d ? `### ${inp.label} — chỗ đã đổi\n\`\`\`diff\n${d}\`\`\`` : `### ${inp.label} — đã đổi (không tìm được bản cũ để so: đọc lại bản hiện tại)`)
  }
  return parts.join('\n\n')
}

function messageFor(t: TaskView, labels: string, changes: string, writtenDown = ''): string {
  // The documents only wrote down what the code phase decided: the code is right already, it is only held against them.
  if (writtenDown)
    return `[Đầu vào đổi] ${labels} vừa ghi lại các điều đã chốt lúc code (${writtenDown}).\n\n${changes}\n\nCHỈ ĐỐI CHIẾU: code của task này có đúng như các chỗ vừa ghi không. KHÔNG sửa code, không viết lại case, không chạy build / test. Đúng rồi thì trả \`[Không ảnh hưởng]\`. Có chỗ lệch thì trả \`[Cần bạn quyết]\`, nêu tài liệu ghi gì, code làm gì, và đề xuất sửa bên nào.`
  const head = `[Đầu vào đổi] ${labels} đã đổi (đã duyệt / review sạch) sau lần bạn làm task này.`
  if (t.mode === 'doc')
    return `${head}\n\n${changes}\n\nĐối chiếu tài liệu của bạn với chỗ đã đổi: cập nhật mọi phần bị ảnh hưởng (viết theo trạng thái hiện tại, không ghi lịch sử thay đổi), giữ nguyên phần còn lại. Không ảnh hưởng gì thì nói rõ và giữ nguyên tài liệu.`
  if (t.uiMockup)
    return `${head}\n\n${changes}\n\nXem các màn mockup có bị ảnh hưởng không (bố cục, thành phần, trạng thái, chuỗi). Có thì sửa code UI và chụp lại đúng tên file cũ, cập nhật mockup_options. Không ảnh hưởng thì nói rõ, không chụp lại.`
  if (t.mode === 'plan')
    return `${head}\n\n${changes}\n\nXem việc chia task có cần thêm / sửa / bỏ task nào không. Chỉ đề xuất lại phần bị ảnh hưởng (task cha giữ đúng tiêu đề / existing_key như bản trước); subtask đã tạo trên Jira mà bạn sửa nội dung thì ghi \`key\` = mã Jira của nó, subtask mới thì để trống \`key\`. Không ảnh hưởng thì nói rõ.`
  return `${head}\n\n${changes}\n\nKiểm tra code của task này còn đúng tài liệu mới không. Cần sửa thì sửa + viết / chạy test như thường (người dùng duyệt commit). Không ảnh hưởng thì nói rõ, không đổi code. Dù có sửa hay không, trả lại ĐỦ danh sách \`cases\` (bước Testing) theo yêu cầu mới: sửa case có kết quả mong đợi đổi, thêm case cho phần mới, bỏ case không còn đúng; giữ nguyên tiêu đề case không đổi (để giữ kết quả test cũ). Phần đổi cần task đi cùng (repo khác) làm thì ghi vào \`requests\`.`
}

/** How the agent's answer is read back (the work page shows "no impact" / "updated"). */
const VERDICT = '\n\nMở đầu câu trả lời (summary / reply) bằng đúng một nhãn: `[Không ảnh hưởng]` nếu không phải đổi gì, `[Đã cập nhật]` nếu đã sửa, hoặc `[Cần bạn quyết]` nếu chưa sửa vì còn điểm cần người dùng quyết (đề xuất sửa nằm ngoài phần bạn được sửa, hai cách đều được…) — nói rõ điểm đó và đề xuất.'

const SYNC_MSG = (label: string) =>
  `[Nhánh có code mới] ${label}, và nhánh của task này đã rebase / merge theo. Build + chạy test của task; đọc code mới đụng tới phần task (API, model, màn hình, logic dùng chung) để xem có gì cần sửa theo. Cần sửa thì sửa (người dùng duyệt commit); không thì nói rõ.`

/**
 * The batch of held changes (held-changes.ts) a task's input change comes from, when every document item of its
 * change request that reaches the task only writes down a held change: a UI mockup follows them already; from the
 * code phase, the documents got them all in one go and the code does them already (`followed`: this task's agent had
 * them all in hand; otherwise it checks its code against them, without changing it).
 * `done`: every item of the request is dealt with — later changes go to the task as usual.
 */
async function absorbable(f: FeatureRow, t: TaskView, basis: Basis): Promise<{ cr: string; done: boolean; followed: boolean } | null> {
  const app = getRepo(t.repoId)?.name ?? ''
  const { batches } = await heldOf(f.folder).catch(() => ({ batches: [] as Awaited<ReturnType<typeof heldOf>>['batches'] }))
  const mine = batches.filter((b) => t.uiMockup || b.code)
  if (!mine.length) return null
  const crs = await listChanges(f.folder).catch(() => [])
  // The documents this task reads: what reaches a mockup is the analysis and its own description.
  const reads = (i: { doc: string; repo: string }) =>
    t.uiMockup || (t.mode === 'doc' && t.docKind !== 'spec')
      ? i.doc === 'analysis' || (i.doc === 'spec' && i.repo === app)
      : t.mode === 'doc'
        ? i.doc === 'analysis'
        : t.mode === 'code' && (i.doc === 'spec' || i.doc === 'tdd') && i.repo === app
  for (const b of [...mine].sort((x, y) => y.at.localeCompare(x.at))) {
    if (basis.absorbed?.includes(b.cr)) continue
    const cr = crs.find((c) => c.id === b.cr)
    if (!cr || cr.status !== 'ready') continue
    const docs = cr.items.filter((i) => i.kind === 'doc' && i.state !== 'skipped' && reads(i))
    if (!docs.length || !docs.every((i) => i.fromHeld)) continue
    // Another request changed the same documents since: that part is news, the usual check covers both.
    if (!t.uiMockup && crs.some((c) => c.id !== cr.id && c.created > cr.created && c.items.some((i) => i.kind === 'doc' && i.state === 'done' && reads(i)))) continue
    const lastTurn = Math.max(0, ...listMessages(t.id).filter((m) => (m.role === 'agent' || m.role === 'review') && m.state === 'done').map((m) => m.createdAt))
    return { cr: cr.id, done: cr.items.every((i) => i.state !== 'todo'), followed: !isCoding(t) || followedAll(b.held, memberSlug(getCodingConfig().member), t.id, lastTurn) }
  }
  return null
}

/** What still keeps the code stopped for a change request ([] = it may go on). Documents of repos with no code to do do not count. */
async function stopLeft(f: FeatureRow, cr: ChangeRequest, tasks: TaskView[], inputs: Map<string, Input>, behind: Set<string>): Promise<string[]> {
  if (cr.status === 'scanning') return [`agent đang phân tích ${cr.id}`]
  if (cr.status !== 'ready') return [`${cr.id} phân tích chưa xong — mở nó và chạy lại`]
  const out: string[] = []
  const todo = cr.items.filter((i) => i.kind === 'doc' && i.state === 'todo').length
  if (!cr.items.length) out.push(`${cr.id} chưa có mục nào — mở nó xem agent hỏi gì`)
  if (todo) out.push(`${todo} mục tài liệu của ${cr.id} chưa áp dụng`)
  for (const k of stopKeys(tasks)) {
    const inp = inputs.get(k)
    if (!inp) continue
    const doc = tasks.find((t) => t.mode === 'doc' && outputOf(t) === k)
    if (behind.has(k)) out.push(`${inp.label} đang được cập nhật`)
    else if (!inp.settled) out.push(`${inp.label} chưa ${k === 'analysis' ? 'duyệt hết' : 'review sạch'}`)
    else if (doc && !(await docApproved(f, doc))) out.push(`${inp.label} còn phần chưa duyệt`)
  }
  return out
}

/** The stops of a work and what each still waits for (the banner). */
export async function codeStopsLeft(f: FeatureRow): Promise<Array<{ id: string; base: string; title: string; left: string[] }>> {
  const stops = f.folder ? await codeStops(f.folder) : []
  if (!stops.length) return []
  const tasks = await chainTasks(f)
  const inputs = await inputsOf(f, tasks)
  const { behind } = await holdsOf(f, tasks, inputs)
  return Promise.all(stops.map(async (c) => ({ id: c.id, base: c.base, title: c.title, left: await stopLeft(f, c, tasks, inputs, behind) })))
}

type Reply = ReturnType<typeof listMessages>[number]
const resultOf = (m: Reply): { summary?: string; reply?: string; commits?: Array<{ message?: string }> } => {
  try {
    return JSON.parse(m.result || '{}') ?? {}
  } catch {
    return {}
  }
}
/** What the agent said in a turn. */
const saidOf = (m: Reply) => {
  const r = resultOf(m)
  return `${r.reply || r.summary || m.body || ''}`.trim()
}

/** What a check came to. Its commits count only when the turn before did not list them: a turn lists every one still waiting. */
function verdictOfReply(msgs: Reply[], reply: Reply): CheckVerdict {
  const commitsOf = (m?: Reply) => {
    const c = m ? resultOf(m).commits : []
    return Array.isArray(c) ? c.map((x) => String(x?.message ?? '')) : []
  }
  const before = new Set(commitsOf(msgs.filter((m) => m.role === 'agent' && m.state === 'done' && m.id < reply.id).at(-1)))
  return checkVerdict(saidOf(reply), commitsOf(reply).some((c) => !before.has(c)))
}

/** Every part of a document task approved as it reads now. */
async function docApproved(f: FeatureRow, t: TaskView): Promise<boolean> {
  const file = docPath(f, t as never)
  const parts = splitSections(await fs.readFile(file, 'utf8').catch(() => ''))
  const reviews = await reviewsFor(f, `doc:${t.id}`, sharedDocKey(f, file))
  return parts.length > 0 && parts.every((p) => sectionState(p, reviews[p.id]) === 'ok')
}

/**
 * One pass over a work's chain. `act`: send what is to be sent and remember it
 * (the ticker); without it, only what to warn about (the page).
 */
export async function scanChain(f: FeatureRow, act: boolean): Promise<ChainItem[]> {
  const tasks = await chainTasks(f)
  const inputs = await inputsOf(f, tasks)
  const out: ChainItem[] = []
  const { behind, openCr } = await holdsOf(f, tasks, inputs)
  // Code stopped for a change of direction: agents still at it stop here; the request's owner lets it go on once the documents are settled.
  let stops = f.folder ? await codeStops(f.folder) : []
  if (act && stops.length) {
    const me = memberSlug(getCodingConfig().member)
    for (const c of stops) if (c.owner === me && !(await stopLeft(f, c, tasks, inputs, behind)).length) await resumeCode(f, c, 'tài liệu đã chốt')
    stops = await codeStops(f.folder)
    if (stops.length) await pauseStoppedCode(f)
  }
  for (const t of tasks) {
    const keys = keysOf(t, inputs)
    if (!keys.length) continue
    const row = getTaskRow(t.id)
    if (!row) continue
    const basis = parseBasis(row.basis)
    let dirty = false
    // Inputs this task has not been measured against yet: it was made from what is there now.
    for (const k of keys)
      if (!(k in basis.src)) {
        basis.src[k] = inputs.get(k)!.hash
        dirty = true
      }
    const busy = t.state === 'running' || t.state === 'reviewing' || queuedMessages(t.id).length > 0
    // A follow-up sent earlier: answered once the agent is idle again with a newer turn.
    if (basis.pending) {
      const reply = busy ? undefined : listMessages(t.id).find((m) => m.role === 'agent' && m.state === 'done' && m.createdAt >= basis.pending!.at)
      if (reply) {
        // What the agent concluded stays on the work page until looked at or dealt with — "no impact" is news too.
        const said = saidOf(reply)
        basis.lastCheck = { at: reply.createdAt, what: basis.pending.what, verdict: verdictOfReply(listMessages(t.id), reply), summary: said.replace(/\[(Không ảnh hưởng|Đã cập nhật|Cần bạn quyết)\]\s*/gi, '').slice(0, 300) }
        delete basis.pending
        dirty = true
      } else out.push({ taskId: t.id, title: t.title, step: stepOf(t), kind: 'updating', what: `đang cập nhật theo: ${basis.pending.what.join(', ')}` })
    }
    if (basis.lastCheck && !basis.pending) {
      const check = basis.lastCheck
      const msgs = listMessages(t.id)
      const reply = msgs.find((m) => m.role === 'agent' && m.state === 'done' && m.createdAt === check.at)
      // Read again from the answer itself: the verdict kept with older checks may be a misreading.
      const verdict = reply ? verdictOfReply(msgs, reply) : check.verdict
      const editedDoc = t.mode === 'doc' && verdict === 'changed'
      if (!reply || !checkSettled(msgs, reply, { seen: basis.impactSeen ?? [], editedDoc, allApproved: editedDoc && (await docApproved(f, t)) }))
        out.push({ taskId: t.id, title: t.title, step: stepOf(t), kind: 'checked', verdict, what: `${check.what.join(', ')} — ${check.summary}` })
    }
    const changed = keys.filter((k) => inputs.get(k)!.settled && basis.src[k] !== inputs.get(k)!.hash)
    const unsettled = keys.filter((k) => !inputs.get(k)!.settled && basis.src[k] !== inputs.get(k)!.hash)
    if (unsettled.length && !changed.length && !basis.pending)
      out.push({ taskId: t.id, title: t.title, step: stepOf(t), kind: 'wait', what: `${unsettled.map((k) => inputs.get(k)!.label).join(', ')} đang được sửa hoặc chưa duyệt hết — khi bạn duyệt xong ở bước đó, app tự gửi thay đổi cho task này` })
    if (changed.length) {
      const ran = listMessages(t.id).some((m) => m.role === 'agent' && m.state === 'done')
      const docKeys = changed.filter((k) => !k.startsWith('sync:'))
      const syncKeys = changed.filter((k) => k.startsWith('sync:'))
      const take = (ks: string[]) => {
        for (const k of ks) basis.src[k] = inputs.get(k)!.hash
        dirty = true
      }
      // Not made yet / still being written for the first time: it reads what is there now.
      if (!ran && t.mode !== 'analyze') take(changed)
      else if (t.mode === 'analyze') {
        // New master code synced into the work's branch: noted; scanned once, when the other repos are synced too (below).
        const wait = basis.wait ?? { since: Math.floor(Date.now() / 1000), ranges: {} }
        const cfg = getCodingConfig()
        for (const k of syncKeys) {
          const repoId = k.slice('sync:'.length)
          wait.ranges[repoId] = { from: wait.ranges[repoId]?.from ?? basis.src[k], to: inputs.get(k)!.hash, source: syncOf(cfg, repoId).from }
        }
        basis.wait = wait
        take(syncKeys)
      } else if (t.state === 'merged') {
        // Merged code cannot follow by itself: the user decides (a new task) and marks it seen.
        let docs = docKeys.map((k) => inputs.get(k)!.label)
        // A merged UI mockup whose description changed: the mockup may be behind it. The user says which screens
        // need mocking up again (the mockup is the picture the code follows), or that none do.
        const coders = t.uiMockup ? tasks.filter((x) => x.mode === 'code' && !x.uiMockup && x.repoId === t.repoId && x.state !== 'merged') : []
        if (t.uiMockup && docs.length && tasks.some((x) => x.uiMockup && x.repoId === t.repoId && x.id !== t.id && x.state !== 'merged' && x.state !== 'stopped')) {
          // Being mocked up again in a newer mockup task: that one is made from the new description.
          const again = tasks.find((x) => x.uiMockup && x.repoId === t.repoId && x.id !== t.id && x.state !== 'merged' && x.state !== 'stopped')!
          const done = ['ready', 'committed', 'pushed', 'pr'].includes(again.state)
          out.push({
            taskId: again.id,
            title: t.title,
            step: stepOf(t),
            kind: done ? 'act' : 'updating',
            what: done ? `${MOCKUP_AGAIN}: agent làm xong — chờ bạn chốt mockup ở task ${again.id} (không cần commit / push)` : again.state === 'new' ? `${MOCKUP_AGAIN}: task mockup mới (task ${again.id}) đã tạo, chưa chạy agent` : `${MOCKUP_AGAIN} theo mô tả mới (task ${again.id}) — chốt mockup ở đó`,
          })
          docs = []
        }
        const mockupChange = t.uiMockup && docs.length ? await mockupChangeOf(f, tasks, t, inputs, docKeys, basis, coders[0]).catch(() => undefined) : undefined
        if (docs.length)
          out.push({
            taskId: t.id,
            title: t.title,
            step: stepOf(t),
            kind: 'act',
            mockupChange,
            what: t.uiMockup ? `mockup đã merge, ${docs.join(', ')} đổi sau đó — xem màn nào cần mockup lại${mockupChange?.screens.length ? `: ${mockupChange.screens.join(' · ')}` : ''}` : `đã merge, nhưng ${docs.join(', ')} đổi sau đó — xem có cần task bổ sung không`,
          })
        if (syncKeys.length) take(syncKeys)
      } else {
        // Code tasks: new master code has to be in the task branch (rebase / merge by the user) before the agent checks it.
        const repo = getRepo(t.repoId)
        const ready: string[] = []
        for (const k of syncKeys) {
          const inBranch = repo?.localPath && t.branch ? await contains(repo.localPath, t.branch, inputs.get(k)!.hash) : null
          if (inBranch) ready.push(k)
          else out.push({ taskId: t.id, title: t.title, step: stepOf(t), kind: 'act', what: `${inputs.get(k)!.label} — rebase / merge nhánh task theo rule rồi agent sẽ tự kiểm tra` })
        }
        // A UI-mockup task already follows the changes held while mocking up: once they reach the description
        // (sent as one change request whose document items only write them down), nothing new to send it.
        // Documents and code after a batch of the code phase: the same, once everything before them is settled (one look at it all).
        const upHold = () => (t.uiMockup ? [] : upstreamHold(t, keys, inputs, behind, openCr))
        const absorb = docKeys.length && t.mode !== 'plan' && !upHold().length ? await absorbable(f, t, basis) : null
        if (absorb?.followed) {
          take(docKeys)
          basis.lastCheck = { at: Math.floor(Date.now() / 1000), what: docKeys.map((k) => inputs.get(k)!.label), verdict: 'clean', summary: t.uiMockup ? `Chỉ là các thay đổi đã chốt lúc mockup (gửi gộp ${absorb.cr}) — agent mockup đã làm theo, không gửi lại.` : `Chỉ ghi lại các thay đổi đã chốt lúc code (gửi gộp ${absorb.cr}) — ${isCoding(t) ? 'code đã làm theo' : 'tài liệu này đã sửa trong cùng yêu cầu'}, không cần cập nhật lại.` }
          if (absorb.done) basis.absorbed = [...(basis.absorbed ?? []), absorb.cr]
          docKeys.length = 0
        }
        const send = [...docKeys, ...ready]
        const hold = send.length && !(!t.worktree && t.mode === 'code') ? [...upstreamHold(t, keys, inputs, behind, openCr), ...(isCoding(t) ? stops.map((c) => `code đang dừng theo ${c.id}`) : [])] : []
        if (send.length && hold.length) {
          // Steps before it still moving: sent once they are all clean, in one turn.
          out.push({ taskId: t.id, title: t.title, step: stepOf(t), kind: 'wait', what: `${send.map((k) => inputs.get(k)!.label).join(', ')} đã đổi — đợi các bước trước xong hết (${hold.join(', ')}) rồi app mới gửi một lần cho task này` })
        } else if (send.length) {
          const labels = send.map((k) => inputs.get(k)!.label)
          if (busy) out.push({ taskId: t.id, title: t.title, step: stepOf(t), kind: 'wait', what: `${labels.join(', ')} đã đổi — agent của task đang bận, xong lượt hiện tại app tự gửi` })
          else if (!t.worktree && t.mode === 'code') take(send)
          else {
            if (act) {
              const parts: string[] = []
              if (docKeys.length) parts.push(messageFor(t, docKeys.map((k) => inputs.get(k)!.label).join(', '), await changeText(f, inputs, docKeys, basis), absorb && isCoding(t) ? absorb.cr : ''))
              for (const k of ready) parts.push(SYNC_MSG(inputs.get(k)!.label))
              const r = await talkToAgent(t.id, parts.join('\n\n---\n\n') + VERDICT).catch(() => null)
              if (r?.ok) {
                take(send)
                if (absorb?.done && docKeys.length) basis.absorbed = [...(basis.absorbed ?? []), absorb.cr]
                basis.pending = { at: Math.floor(Date.now() / 1000) - 1, what: labels }
                delete basis.lastCheck
              }
            }
            out.push({ taskId: t.id, title: t.title, step: stepOf(t), kind: 'updating', what: `đang cập nhật theo: ${labels.join(', ')}` })
          }
        }
      }
    }
    if (t.mode === 'analyze' && basis.wait && Object.keys(basis.wait.ranges).length) {
      const w = basis.wait
      const name = (id: string) => getRepo(id)?.name ?? id
      const synced = Object.keys(w.ranges)
      // The other repos of the work: still new master code not synced in? Then wait for them — one scan for all.
      const cfg = getCodingConfig()
      const behind: string[] = []
      for (const fr of featureRepos(f)) {
        if (w.ranges[fr.repoId]) continue
        const repo = getRepo(fr.repoId)
        if (!repo?.localPath) continue
        const n = await newOnMaster(repo.localPath, `origin/${fr.baseRef}`, `origin/${syncOf(cfg, fr.repoId).from}`)
        if (n && n.files.length) behind.push(fr.repoId)
      }
      const overdue = Date.now() / 1000 - w.since > WAIT_MAX_S
      if (!behind.length || overdue || basis.scanNow) {
        if (act) {
          const first = featureRepos(f).find((r) => w.ranges[r.repoId])!
          const id = insertTask({ featureId: f.id, jiraKey: f.jiraKey, title: `Ảnh hưởng code mới · ${synced.map(name).join(' + ')}`, mode: 'impact', repoId: first.repoId, baseRef: first.baseRef, basis: JSON.stringify({ src: {}, ranges: w.ranges }) })
          await talkToAgent(id, '').catch(() => {})
          delete basis.wait
          delete basis.scanNow
          dirty = true
        }
      } else
        out.push({
          taskId: t.id,
          title: 'Quét ảnh hưởng code mới',
          step: 'analyze',
          kind: 'wait',
          what: `đã đồng bộ ${synced.map(name).join(', ')}; còn ${behind.map(name).join(', ')} có code mới chưa đồng bộ — sẽ quét một lượt khi đồng bộ xong`,
          scanWait: { synced: synced.map(name), behind: behind.map(name), since: w.since },
        })
    }
    // Read again: the scan awaits a lot, and a turn / the user may have written other fields of the basis meanwhile (docCrs…).
    if (dirty && act) {
      const { src, pending, wait, scanNow, absorbed, lastCheck } = basis
      patchTask(t.id, { basis: JSON.stringify({ ...parseBasis(getTaskRow(t.id)?.basis ?? ''), src, pending, wait, scanNow, absorbed, lastCheck }) })
    }
  }
  // Mockup code taken into a code task, and the mockup changed since: the task follows only when the user takes it again.
  for (const t of tasks.filter((x) => x.mode === 'code' && !x.uiMockup && x.state !== 'merged' && /"mockupPicked"/.test(getTaskRow(x.id)?.basis ?? ''))) {
    const m = await mockupCodeFor(t).catch(() => null)
    if (m?.picked && m.commits.length) out.push({ taskId: t.id, title: t.title, step: stepOf(t), kind: 'act', what: `UI mockup có ${m.commits.length} commit mới sau lần lấy trước — bấm «Lấy phần mockup mới» trên trang task` })
  }
  return mockupOnce(out)
}

/**
 * What changed in the description a merged UI mockup was made from: the parts changed / added / removed
 * (by title), the screens of the description named in them, and the changed lines.
 */
async function mockupChangeOf(f: FeatureRow, tasks: TaskView[], t: TaskView, inputs: Map<string, Input>, keys: string[], basis: Basis, coder?: TaskView): Promise<ChainItem['mockupChange']> {
  const sections: string[] = []
  const diffs: string[] = []
  let changedText = ''
  for (const k of keys) {
    const inp = inputs.get(k)!
    const old = basis.src[k] ? await earlier(f, inp, basis.src[k]) : null
    if (old === null || !inp.text) continue
    const [a, b] = [splitSections(withoutImages(old)), splitSections(withoutImages(inp.text))]
    const before = new Map(a.map((p) => [p.title, p.hash]))
    const now = new Set(b.map((p) => p.title))
    for (const p of b) if (before.get(p.title) !== p.hash) sections.push(before.has(p.title) ? p.title : `${p.title} (mới)`)
    for (const p of a) if (!now.has(p.title)) sections.push(`${p.title} (đã bỏ)`)
    const d = lineDiff(withoutImages(old), withoutImages(inp.text), 30_000)
    if (d) diffs.push(d)
    // Only the lines that changed (not the context around them), and the titles of the parts that changed.
    changedText += `\n${d
      .split('\n')
      .filter((l) => l.startsWith('+') || l.startsWith('-'))
      .join('\n')}\n${sections.join('\n')}`
  }
  const spec = tasks.find((x) => x.mode === 'doc' && x.docKind === 'spec' && x.repoId === t.repoId)
  const lowText = changedText.toLowerCase().replace(/[*_]/g, '')
  // A screen's name is long ("Thư mục phòng / Chỉnh sửa thư mục — mục Bao gồm và Ngoại trừ"): its pieces of two
  // words or more are looked for, except pieces several screens share (they say nothing about which one).
  const names = (spec?.result?.screens ?? []).map((s) => s.name).filter(Boolean)
  const piecesOf = (n: string) => n.split(/\s+—\s+|\s+\/\s+|[()]/).map((x) => x.trim().toLowerCase()).filter((x) => x.split(/\s+/).length >= 2)
  const count = new Map<string, number>()
  for (const n of names) for (const pc of new Set(piecesOf(n))) count.set(pc, (count.get(pc) ?? 0) + 1)
  const own = (n: string) => piecesOf(n).filter((pc) => count.get(pc) === 1)
  const screens = names.filter((n) => own(n).some((pc) => lowText.includes(pc)))
  // Per screen: the pieces of the diff (between «…» gaps) whose changed lines name it.
  const hunks = diffs.join('\n…\n').split(/\n?…\n/).map((h) => h.trim()).filter(Boolean)
  const changedOf = (h: string) => h.split('\n').filter((l) => l.startsWith('+') || l.startsWith('-')).join('\n').toLowerCase().replace(/[*_]/g, '')
  const byScreen = Object.fromEntries(screens.map((n) => [n, hunks.filter((h) => own(n).some((pc) => changedOf(h).includes(pc))).join('\n…\n')]))
  return { screens, byScreen, sections: [...new Set(sections)], diff: diffs.join('\n'), app: getRepo(t.repoId)?.name ?? '', repoId: t.repoId, featureId: f.id, coder: coder ? coder.jiraKey || coder.title : '' }
}

/** "Đã xem — không cần task bổ sung": a merged task takes the inputs as they are now. */
export async function acknowledgeChain(taskId: number): Promise<void> {
  const row = getTaskRow(taskId)
  const f = row ? getFeature(row.featureId) : undefined
  if (!row || !f) return
  const tasks = await chainTasks(f)
  const t = tasks.find((x) => x.id === taskId)
  if (!t) return
  const inputs = await inputsOf(f, tasks)
  const basis = parseBasis(row.basis)
  for (const k of keysOf(t, inputs)) basis.src[k] = inputs.get(k)!.hash
  delete basis.lastCheck
  patchTask(taskId, { basis: JSON.stringify(basis) })
}

/** A synced repo waits at most this long for the others before its scan runs alone. */
const WAIT_MAX_S = 24 * 3600

const lastScan = new Map<number, number>()
const lastFetch = new Map<number, number>()

/** Fetch every repo of a work (to see the others' syncs / new master code). */
export async function fetchWork(f: FeatureRow): Promise<string[]> {
  lastFetch.set(f.id, Date.now())
  const failed: string[] = []
  for (const r of featureRepos(f)) {
    const repo = getRepo(r.repoId)
    if (repo?.localPath) await fetchOrigin(repo.localPath).catch(() => failed.push(repo.name))
  }
  return failed
}

/** "Fetch & quét": fetch now, then the chain at once — `now`: the waiting scan runs without the other repos. */
export async function fetchAndScan(f: FeatureRow, now: boolean): Promise<{ failed: string[]; items: ChainItem[] }> {
  const failed = await fetchWork(f)
  if (now) {
    const a = listTasks(f.id).find((t) => t.mode === 'analyze')
    const row = a ? getTaskRow(a.id) : undefined
    if (row) {
      const b = parseBasis(row.basis)
      if (b.wait) patchTask(row.id, { basis: JSON.stringify({ ...b, scanNow: true }) })
    }
  }
  lastScan.set(f.id, Date.now())
  return { failed, items: await scanChain(f, true) }
}

/** The ticker: every work's chain, at most once a minute each. */
export async function tickChains(features: FeatureRow[]): Promise<void> {
  for (const f of features) {
    if (Date.now() - (lastScan.get(f.id) ?? 0) < 60_000) continue
    lastScan.set(f.id, Date.now())
    // A scan waiting for other repos: fetch now and then (they may be synced from another machine).
    const a = listTasks(f.id).find((t) => t.mode === 'analyze')
    if (a && /"wait":/.test(getTaskRow(a.id)?.basis ?? '') && Date.now() - (lastFetch.get(f.id) ?? 0) > 10 * 60_000) await fetchWork(f).catch(() => {})
    await scanChain(f, true).catch((err) => console.error('[coding] chain', f.id, err))
  }
}

/**
 * Documents not caught up yet (their task busy, a follow-up unanswered, or made from an input that changed since),
 * and change requests whose document items are still to do.
 */
async function holdsOf(f: FeatureRow, tasks: TaskView[], inputs: Map<string, Input>): Promise<{ behind: Set<string>; openCr: string[] }> {
  const behind = new Set<string>()
  for (const t of tasks) {
    const own = outputOf(t)
    if (!own) continue
    const row = getTaskRow(t.id)
    const b = parseBasis(row?.basis ?? '')
    const busy = t.state === 'running' || t.state === 'reviewing' || queuedMessages(t.id).length > 0
    const stale = keysOf(t, inputs).some((k) => !k.startsWith('sync:') && k in b.src && b.src[k] !== inputs.get(k)!.hash)
    if (busy || (t.mode === 'doc' && (b.pending || stale))) behind.add(own)
  }
  const openCr = (await listChanges(f.folder).catch(() => []))
    .filter((c) => c.status === 'scanning' || c.items.some((i) => i.kind === 'doc' && i.state === 'todo'))
    .map((c) => `yêu cầu thay đổi ${c.id} chưa áp vào tài liệu`)
  return { behind, openCr }
}

/** Why a task's change is held back now ([] = everything before it is clean). For held change items too. */
export async function upstreamHoldOf(f: FeatureRow, taskId: number): Promise<string[]> {
  const tasks = await chainTasks(f)
  const t = tasks.find((x) => x.id === taskId)
  if (!t) return []
  const inputs = await inputsOf(f, tasks)
  const { behind, openCr } = await holdsOf(f, tasks, inputs)
  return upstreamHold(t, keysOf(t, inputs), inputs, behind, openCr)
}
