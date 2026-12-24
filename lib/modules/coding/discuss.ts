import 'server-only'

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'

import { and, asc, eq, sql } from 'drizzle-orm'

import { db } from '@/lib/db'
import { codingDiscuss } from '@/lib/db/schema'

import { findAccount, withAccount } from '../code-review/accounts'
import { checkClaude } from '../code-review/claude'
import { getRepo, isQuotaError, markAccountExhausted, runAccount } from '../code-review/config'
import { type LogLine, bootTime, lastResult, parseLog, pidAlive, readLog, strayLines } from '../code-review/proc'
import { getCodingConfig } from './config'
import { folderExists } from './drive'
import { ensureDetachedWorktree, gitSays } from './git'
import { INVESTIGATE_ALLOWED_TOOLS, INVESTIGATE_DISALLOWED_TOOLS, AGENT_FLAGS, agentEnv } from './guard'
import { KIND_LABEL, TASK_STATE_LABEL, type TaskState, isItemKind } from './model'
import { taskScope } from './scope'
import { stagePick } from './stages'
import { noteModelSeen } from './model-seen'
import { type PointAsk, pointTalks, type PointId } from './review-talk'
import { getFeature, getTaskRow, listMessages, toTask } from './store'

/*
 * «Trao đổi» on a task page: talking with Claude like in Claude desktop, apart
 * from the task's working agent. Claude reads (the task's code, its documents,
 * the shared folder, what the user attaches) and changes nothing; when the talk
 * settles on something to do it proposes actions from a fixed list, each run
 * by the user's click through the module's own server actions (and their
 * checks). The talk is one Claude session, resumed turn after turn; a session
 * that cannot resume starts afresh with the last turns as a recap.
 */

export type DiscussRow = typeof codingDiscuss.$inferSelect

export const DISCUSS_DIR = path.join(process.cwd(), 'data', 'coding', 'discuss')
const LOG_DIR = path.join(process.cwd(), 'data', 'coding', 'logs')
const SUPERVISOR = path.join(process.cwd(), 'lib/modules/code-review/supervise.mjs')
const MAX_MESSAGE = 60_000
/** Turns given back as a recap when the session starts afresh. */
const RECAP_TURNS = 12
/** The strong model, for a turn the user asks to think harder about. */
const DEEP = { model: 'opus', effort: 'high' }

export const ACTION_KINDS = ['assign', 'doc_part', 'pick_mockup', 'sdk_test', 'self_review', 'stop', 'open_tab'] as const
export type DiscussActionKind = (typeof ACTION_KINDS)[number]

export interface DiscussAction {
  kind: DiscussActionKind
  /** What the button says. */
  label: string
  /** assign: the full brief for the task's agent · doc_part: the change to make. */
  text?: string
  /** doc_part: the part's title. */
  part?: string
  /** sdk_test: the whole suite, not only the changed crates. */
  all?: boolean
  /** open_tab: which tab of the task page. */
  tab?: string
}

export interface DiscussFile {
  /** As the user named it. */
  name: string
  /** Stored as, in the task's discuss folder. */
  file: string
  image: boolean
  size: number
}

export interface DiscussView {
  id: number
  role: 'user' | 'assistant'
  body: string
  files: DiscussFile[]
  actions: DiscussAction[]
  done: Record<string, string>
  state: 'running' | 'done' | 'failed' | 'cancelled' | 'lost'
  message: string
  costUsd: number
  model: string
  createdAt: number
  activity: LogLine[]
}

const SCHEMA = {
  type: 'object',
  properties: {
    reply: { type: 'string', description: 'Câu trả lời cho người dùng, markdown, tiếng Việt.' },
    actions: {
      type: 'array',
      description: 'Hành động đề xuất (người dùng bấm mới chạy). Rỗng khi chỉ đang hỏi đáp.',
      items: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: [...ACTION_KINDS] },
          label: { type: 'string' },
          text: { type: 'string' },
          part: { type: 'string' },
          all: { type: 'boolean' },
          tab: { type: 'string', enum: ['result', 'diff', 'test', 'testing', 'approve'] },
        },
        required: ['kind', 'label'],
      },
    },
  },
  required: ['reply'],
}

const nowSql = sql`(strftime('%s','now'))`

function json<T>(raw: string, fallback: T): T {
  try {
    return (JSON.parse(raw) as T) ?? fallback
  } catch {
    return fallback
  }
}

export function taskDiscussDir(taskId: number): string {
  return path.join(DISCUSS_DIR, `t${taskId}`)
}

/** The current talk's turns: those after the last «Trò chuyện mới». */
function rows(taskId: number): DiscussRow[] {
  const all = db.select().from(codingDiscuss).where(eq(codingDiscuss.taskId, taskId)).orderBy(asc(codingDiscuss.id)).all()
  return all.slice(all.findLastIndex(isMark) + 1)
}

const NEW_MARK = 'new-talk'
const isMark = (m: DiscussRow) => m.role === 'user' && !m.body && m.message === NEW_MARK

export function getDiscussRow(id: number): DiscussRow | undefined {
  return db.select().from(codingDiscuss).where(eq(codingDiscuss.id, id)).get()
}

function insert(row: typeof codingDiscuss.$inferInsert): number {
  return db.insert(codingDiscuss).values(row).returning({ id: codingDiscuss.id }).get().id
}

export function updateDiscuss(id: number, patch: Partial<Omit<DiscussRow, 'id'>>) {
  db.update(codingDiscuss).set(patch).where(eq(codingDiscuss.id, id)).run()
}

function finish(id: number, state: 'done' | 'failed' | 'cancelled' | 'lost', patch: Partial<Omit<DiscussRow, 'id' | 'state'>> = {}): boolean {
  return (
    db
      .update(codingDiscuss)
      .set({ ...patch, state, endedAt: nowSql })
      .where(and(eq(codingDiscuss.id, id), eq(codingDiscuss.state, 'running')))
      .run().changes > 0
  )
}

export function cleanActions(raw: unknown): DiscussAction[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((a): a is DiscussAction => !!a && typeof a === 'object' && ACTION_KINDS.includes((a as DiscussAction).kind) && typeof (a as DiscussAction).label === 'string')
    .map((a) => ({ kind: a.kind, label: a.label.trim().slice(0, 120), ...(a.text ? { text: String(a.text) } : {}), ...(a.part ? { part: String(a.part) } : {}), ...(a.all ? { all: true } : {}), ...(a.tab ? { tab: String(a.tab) } : {}) }))
    .filter((a) => a.label && (a.kind !== 'assign' || a.text?.trim()) && (a.kind !== 'doc_part' || (a.part?.trim() && a.text?.trim())))
    .slice(0, 6)
}

export const listDiscuss = (taskId: number): Promise<DiscussView[]> => viewsOf(rows(taskId))

/** What was asked about each review point, from every talk of the task («Trò chuyện mới» does not hide them there). */
export async function listPointTalks(taskId: number): Promise<{ talks: Record<PointId, Array<PointAsk<DiscussView>>>; running: boolean }> {
  const all = db.select().from(codingDiscuss).where(eq(codingDiscuss.taskId, taskId)).orderBy(asc(codingDiscuss.id)).all()
  return { talks: pointTalks(await viewsOf(all)), running: all.some((m) => m.state === 'running') }
}

function viewsOf(list: DiscussRow[]): Promise<DiscussView[]> {
  return Promise.all(
    list.map(async (m) => ({
      id: m.id,
      role: m.role === 'assistant' ? ('assistant' as const) : ('user' as const),
      body: m.body,
      files: json<DiscussFile[]>(m.files, []),
      actions: json<DiscussAction[]>(m.actions, []),
      done: json<Record<string, string>>(m.done, {}),
      state: m.state as DiscussView['state'],
      message: m.message,
      costUsd: m.costUsd,
      model: m.model,
      createdAt: m.createdAt,
      activity: m.state === 'running' && m.logPath ? parseLog(await readLog(m.logPath), m.workdir, 4) : [],
    })),
  )
}

interface Basis {
  discussSession?: string
  discussWorkdir?: string
  discussAccount?: string
}

function basisOf(taskId: number): Basis {
  return json<Basis>(getTaskRow(taskId)?.basis || '{}', {})
}

async function setBasis(taskId: number, patch: Basis) {
  const { patchBasis } = await import('./runner')
  patchBasis(taskId, patch as Record<string, unknown>)
}

function clip(text: string, max = MAX_MESSAGE): string {
  if (text.length <= max) return text
  return `${text.slice(0, 6_000)}\n\n…[cắt bớt ${text.length - max} ký tự ở giữa]…\n\n${text.slice(-(max - 6_000))}`
}

/** Where Claude reads code: the task's worktree (what its agent made), else its parent branch as on origin. */
async function workspace(taskId: number): Promise<{ workdir: string; addDirs: string[]; codeNote: string } | string> {
  const t = getTaskRow(taskId)
  const f = t ? getFeature(t.featureId) : undefined
  if (!t || !f) return 'Không thấy task.'
  const addDirs = [f.folder, taskDiscussDir(taskId)].filter(Boolean)
  if (t.worktree && (await folderExists(t.worktree))) return { workdir: t.worktree, addDirs, codeNote: `worktree của task (nhánh ${t.branch}, có cả code agent đang làm chưa commit)` }
  const repo = getRepo(t.repoId)
  if (repo?.localPath && (await folderExists(repo.localPath))) {
    const base = taskScope(t, f).base
    try {
      const dir = await ensureDetachedWorktree(repo.localPath, getCodingConfig().worktreeRoot, `discuss_${t.id}_${repo.id}`, base)
      return { workdir: dir, addDirs, codeNote: `${repo.name} ở nhánh ${base} như trên origin (task chưa có nhánh riêng)` }
    } catch (err) {
      return `Không mở được code của ${repo.name}: ${gitSays(err)}`
    }
  }
  if (f.folder && (await folderExists(f.folder))) return { workdir: f.folder, addDirs, codeNote: 'không có code trên máy — chỉ thư mục chung' }
  return 'Chưa có code hay thư mục chung trên máy để đọc.'
}

function contextBlock(taskId: number, codeNote: string, workdir: string): string {
  const row = getTaskRow(taskId)!
  const t = toTask(row)
  const f = getFeature(t.featureId)!
  const repo = getRepo(t.repoId)
  const kind = isItemKind(f.kind) ? KIND_LABEL[f.kind] : f.kind
  const lastAgent = [...listMessages(taskId)].reverse().find((m) => m.role === 'agent' && m.state === 'done')
  const lines = [
    `- Việc: ${f.jiraKey} ${f.title} (${kind}). Thư mục chung: ${f.folder || '(chưa có)'} — docs/ là tài liệu (mô tả chức năng, TDD), docs/refs/ tài liệu đính kèm, docs/mockups/ ảnh mockup, decisions/ các quyết định.`,
    `- Task #${t.id}: ${t.jiraKey} ${t.title} · ${t.mode}${t.uiMockup ? ' (UI mockup)' : ''} · repo ${repo?.name ?? t.repoId} · trạng thái «${TASK_STATE_LABEL[t.state as TaskState] ?? t.state}»${t.branch ? ` · nhánh ${t.branch}` : ''}.`,
    `- Code đang đọc được (thư mục làm việc ${workdir}): ${codeNote}.`,
    t.result?.summary ? `- Agent của task báo lần cuối: ${clip(t.result.summary, 2_000)}` : '',
    lastAgent?.body && !t.result?.summary ? `- Lượt cuối của agent: ${clip(lastAgent.body, 2_000)}` : '',
  ]
  return lines.filter(Boolean).join('\n')
}

const RULES = `Bạn đang TRAO ĐỔI với người làm về một task trong module Coding (như chat trong Claude desktop). Tách biệt với agent làm task: agent đó không đọc cuộc trao đổi này.
- Chỉ đọc: đọc code, tài liệu, file đính kèm (ảnh: dùng Read để xem), git log / diff. Không sửa file, không đổi git.
- Trả lời tiếng Việt, gọn, đúng câu hỏi; dẫn file:dòng khi nói về code. Không chắc thì nói không chắc và đọc thêm.
- Hành động (\`actions\`): chỉ đề xuất khi cuộc trao đổi đã rõ việc cần làm; người dùng bấm mới chạy. Các loại:
  · assign {text}: giao agent của task làm. text là yêu cầu ĐẦY ĐỦ, tự đứng được (agent không thấy cuộc trao đổi): làm gì, ở đâu, tiêu chí xong.
  · doc_part {part, text}: (task tài liệu / phân tích) sửa một phần — part đúng tiêu đề phần trong tài liệu.
  · pick_mockup: (task code) lấy code UI mockup đã chốt vào nhánh task.
  · sdk_test {all}: (task SDK) chạy test — all=true chạy toàn bộ.
  · self_review: (task code) cho chạy tự review thay đổi.
  · stop: dừng agent đang chạy.
  · open_tab {tab}: mở một tab của trang task (result | diff | test | testing | approve).
  label là chữ trên nút, tiếng Việt, ngắn.`

function recap(taskId: number, beforeId: number): string {
  const past = rows(taskId)
    .filter((m) => m.id < beforeId && (m.role === 'user' || m.state === 'done'))
    .slice(-RECAP_TURNS)
  if (!past.length) return ''
  return ['Các lượt trao đổi trước (tóm lại để nối tiếp):', ...past.map((m) => `${m.role === 'user' ? 'Người dùng' : 'Bạn'}: ${clip(m.body, 3_000)}`)].join('\n')
}

function filesBlock(taskId: number, files: DiscussFile[]): string {
  if (!files.length) return ''
  const dir = taskDiscussDir(taskId)
  return ['File người dùng đính kèm (đọc hết trước khi trả lời):', ...files.map((x) => `- ${x.name}${x.image ? ' (ảnh)' : ''}: ${path.join(dir, x.file)}${existsSync(path.join(dir, `${x.file}.txt`)) ? ` — bản text: ${path.join(dir, `${x.file}.txt`)}` : ''}`)].join('\n')
}

/** `about`: what the message is about (a review point), told to Claude with it and not kept in the talk. */
export async function sendDiscuss(taskId: number, text: string, files: DiscussFile[], deep: boolean, about = ''): Promise<{ ok: boolean; message: string }> {
  const body = clip(text.trim())
  if (!body && !files.length) return { ok: false, message: 'Tin nhắn trống.' }
  const t = getTaskRow(taskId)
  if (!t) return { ok: false, message: 'Không thấy task.' }
  if (rows(taskId).some((m) => m.state === 'running')) return { ok: false, message: 'Claude đang trả lời tin trước — đợi chút hoặc bấm Dừng.' }
  const { isPaused } = await import('@/lib/pause')
  if (isPaused()) return { ok: false, message: 'App đang tạm dừng — bấm «Chạy lại» rồi gửi.' }
  const { agentBlocked } = await import('./runner')
  const blocked = await agentBlocked(taskId, true)
  if (blocked) return { ok: false, message: blocked }
  const claude = await checkClaude()
  if (!claude.ok) return { ok: false, message: claude.problem }

  const pick = deep ? DEEP : stagePick(getCodingConfig().stageModels, 'chat')
  const userId = insert({ taskId, role: 'user', body, files: JSON.stringify(files), state: 'done' })
  const replyId = insert({ taskId, role: 'assistant', state: 'running', model: pick.model, bootAt: await bootTime() })
  const fail = (message: string) => {
    finish(replyId, 'failed', { message })
    return { ok: false, message }
  }
  const ws = await workspace(taskId)
  if (typeof ws === 'string') return fail(ws)

  // Resume only in the same place, on the same account: a session lives under both.
  const b = basisOf(taskId)
  const accountGone = Boolean(b.discussAccount) && !findAccount(b.discussAccount ?? '')
  const resume = b.discussSession && b.discussWorkdir === ws.workdir && !accountGone ? b.discussSession : ''
  const account = resume ? (b.discussAccount ?? '') : runAccount()
  if (!resume) await setBasis(taskId, { discussSession: '', discussWorkdir: ws.workdir, discussAccount: account })

  const ask = [body || '(chỉ gửi file đính kèm — xem và nói bạn thấy gì liên quan tới task)', filesBlock(taskId, files), about].filter(Boolean).join('\n\n')
  const prompt = resume
    ? `${ask}\n\n(Bối cảnh hiện tại của task:\n${contextBlock(taskId, ws.codeNote, ws.workdir)})`
    : [RULES, `Bối cảnh:\n${contextBlock(taskId, ws.codeNote, ws.workdir)}`, recap(taskId, userId), `Người dùng nói:\n${ask}`].filter(Boolean).join('\n\n')

  await fs.mkdir(LOG_DIR, { recursive: true })
  const logPath = path.join(LOG_DIR, `t${taskId}-d${replyId}.jsonl`)
  await fs.writeFile(logPath, '')
  await fs.rm(`${logPath}.status`, { force: true })
  const args = [
    '-p',
    prompt,
    ...(resume ? ['--resume', resume] : []),
    '--output-format',
    'stream-json',
    '--verbose',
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
    ...ws.addDirs.flatMap((d) => ['--add-dir', d]),
  ]
  try {
    const child = spawn(process.execPath, [SUPERVISOR, logPath, `${logPath}.status`, claude.bin, ...args], {
      cwd: ws.workdir,
      detached: true,
      stdio: 'ignore',
      env: withAccount(agentEnv(process.env), account),
    })
    child.unref()
    updateDiscuss(replyId, { pid: child.pid ?? 0, logPath, workdir: ws.workdir })
    return { ok: true, message: '' }
  } catch (err) {
    return fail(`Không khởi động được claude: ${(err as Error).message}`)
  }
}

/** From the coding tick: finish every talk turn whose process has ended. */
export async function reapDiscuss() {
  const running = db.select().from(codingDiscuss).where(eq(codingDiscuss.state, 'running')).all()
  if (!running.length) return
  const boot = await bootTime()
  for (const m of running) {
    if (!m.pid) {
      if (Date.now() / 1000 - m.createdAt > 300) finish(m.id, 'lost', { message: 'Không khởi động được — gửi lại.' })
      continue
    }
    if (boot && m.bootAt && m.createdAt < boot) {
      finish(m.id, 'lost', { message: 'Máy đã khởi động lại giữa chừng — gửi lại.' })
      continue
    }
    if (pidAlive(m.pid)) continue
    const log = await readLog(m.logPath)
    const result = lastResult(log)
    const out = result?.structured_output as { reply?: string; actions?: unknown } | undefined
    if (!result || result.is_error || !out?.reply) {
      const why = String(result?.errors?.join(' ') || result?.result || strayLines(log) || 'claude dừng mà không trả lời.')
      const b = basisOf(m.taskId)
      if (/no conversation found/i.test(why)) await setBasis(m.taskId, { discussSession: '' })
      const spent = isQuotaError(why) && markAccountExhausted(b.discussAccount ?? '')
      if (spent) await setBasis(m.taskId, { discussSession: '' })
      finish(m.id, 'failed', { message: spent ? 'Account hết credit / hạn mức — đã chuyển account. Gửi lại tin nhắn.' : `Claude không trả lời được: ${why.slice(0, 400)}`, costUsd: result?.total_cost_usd ?? 0 })
      continue
    }
    finish(m.id, 'done', { body: out.reply.trim(), actions: JSON.stringify(cleanActions(out.actions)), costUsd: result.total_cost_usd ?? 0 })
    // «Hỏi kỹ» runs another model than the chat stage: only the stage's own turns tell what it runs with.
    if (m.model === stagePick(getCodingConfig().stageModels, 'chat').model) noteModelSeen('chat', log)
    if (result.session_id) await setBasis(m.taskId, { discussSession: result.session_id })
  }
}

/** The app paused: replies being written are stopped (the user sends again later). */
export async function pauseDiscuss(): Promise<number> {
  const running = db.select().from(codingDiscuss).where(eq(codingDiscuss.state, 'running')).all()
  for (const m of running) {
    if (m.pid) {
      try {
        process.kill(-m.pid, 'SIGTERM')
      } catch {}
    }
    finish(m.id, 'cancelled', { message: 'Tạm dừng (tắt / sleep máy) — gửi lại khi chạy tiếp.' })
  }
  return running.length
}

export async function cancelDiscuss(taskId: number): Promise<boolean> {
  const m = rows(taskId).find((x) => x.state === 'running')
  if (!m) return false
  if (m.pid) {
    try {
      process.kill(-m.pid, 'SIGTERM')
    } catch {}
  }
  return finish(m.id, 'cancelled', { message: 'Đã dừng.' })
}

/** A new talk: the session forgotten (the turns stay, folded away by the page). */
export async function newDiscuss(taskId: number) {
  await setBasis(taskId, { discussSession: '' })
  insert({ taskId, role: 'user', body: '', state: 'done', message: NEW_MARK })
}

export function markActionDone(id: number, index: number, note: string) {
  const m = getDiscussRow(id)
  if (!m) return
  updateDiscuss(id, { done: JSON.stringify({ ...json<Record<string, string>>(m.done, {}), [index]: note }) })
}
