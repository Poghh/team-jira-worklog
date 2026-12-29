import 'server-only'

import { isPaused } from '@/lib/pause'

import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'

import { findAccount, withAccount } from './accounts'
import { checkClaude } from './claude'
import { accountFallback, getRepo, getReviewConfig, isQuotaError, markAccountExhausted, resolveAddressee, runAccount, templatesForDocs } from './config'
import { type RawFinding, buildFreshRows, cleanSeverity } from './findings'
import type { CopilotIssue } from './model'
import { addWorktree, diffRanges, gitSays, removeWorktree, withRepoLock } from './git'
import { ALLOWED_TOOLS, DISALLOWED_TOOLS, ISOLATION_FLAGS, reviewEnv } from './guard'
import { type CopilotVerdict, type DocFile, type FindingView, type Stance, cleanRaisedBy, copilotSync, findingChain, isCode, isCopilot, isStance, latestCopilotOverview, latestCopilotVerdicts, needsTriage, parseCopilotVerdicts, verdictKey } from './model'
import { forgeOf } from '../forge'
import { getDiscussion, listPullComments, viewerLogin, webRepo } from '../forge/review'
import { type LogLine, bootTime, lastResult, parseLog, pidAlive, readLog, strayLines } from './proc'
import { cleanupLinks, linkDirs, restoreLinks } from './links'
import { type FixerEntry, FIXER_STATUS_LABEL, checkFixerEntry, fixerTurnText, parseFixerMd } from './fixer-md'
import { CHAT_SCHEMA, chatPrompt, commentsBlock, copilotCheckMessage, debateMessage, fixerBatchMessage } from './prompts'
import {
  type MessageRow,
  debateMessages,
  finishMessage,
  getItem,
  getMessage,
  getRound,
  insertFindings,
  insertMessage,
  listFindings,
  listItemFindings,
  listMessages,
  listRounds,
  patchFindingFull,
  runningMessages,
  toRound,
  updateMessage,
  updateRound,
} from './store'

/**
 * Talking to Claude about a finished round, so a first-pass review can become
 * the one that gets posted.
 *
 * Each turn is `claude -p --resume <the round's session>`: the same
 * conversation that did the review, so it still knows what it read. Resuming
 * needs the same working directory, so the round's worktree is recreated at
 * the path it had (`r<roundId>`) at the same sha, and removed again after the
 * turn. A turn runs detached under the same supervisor, same read-only tools,
 * same isolation and environment as the review itself (guard.ts).
 *
 * Claude may *propose* changes to the review; they are stored with the turn
 * and touch nothing until the reviewer applies them.
 */

const LOG_DIR = path.join(process.cwd(), 'data', 'code-review', 'logs')
const SUPERVISOR = path.join(process.cwd(), 'lib/modules/code-review/supervise.mjs')

export interface ChatChanges {
  summary_comment?: string
  update?: Array<{ id: number; title?: string; comment?: string; severity?: string; dismiss?: boolean; reason?: string; follow_reply?: string; raised_by?: RawFinding['raised_by'] }>
  add?: RawFinding[]
}

export interface ChatMessage {
  id: number
  role: 'user' | 'assistant'
  body: string
  changes: ChatChanges | null
  state: 'running' | 'done' | 'failed' | 'cancelled' | 'lost'
  applied: boolean
  message: string
  costUsd: number
  createdAt: number
  /** The finding whose rebuttal thread this turn belongs to; 0 = the round chat. */
  findingId: number
  /** The reviewer's answer to a rebuttal; '' otherwise. */
  stance: Stance | ''
  /** A Copilot check: Claude's verdict per Copilot comment. */
  copilot: CopilotVerdict[]
  /** What Claude is doing right now, while the turn runs. */
  activity: LogLine[]
}

function parseChanges(raw: string): ChatChanges | null {
  if (!raw) return null
  try {
    const c = JSON.parse(raw) as ChatChanges
    const empty = !c.update?.length && !c.add?.length
    return empty ? null : c
  } catch {
    return null
  }
}

function parseDocs(raw: string): DocFile[] {
  try {
    const v = JSON.parse(raw)
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}

export async function listChat(roundId: number): Promise<ChatMessage[]> {
  const rows = listMessages(roundId)
  return Promise.all(
    rows.map(async (m) => ({
      id: m.id,
      role: m.role === 'assistant' ? 'assistant' : 'user',
      body: m.body,
      changes: parseChanges(m.changes),
      state: m.state as ChatMessage['state'],
      applied: m.applied,
      message: m.message,
      costUsd: m.costUsd,
      createdAt: m.createdAt,
      findingId: m.findingId,
      stance: isStance(m.stance) ? m.stance : '',
      copilot: parseCopilotVerdicts(m.copilot),
      activity: m.state === 'running' && m.logPath ? parseLog(await readLog(m.logPath), m.workdir, 4) : [],
    })),
  )
}

/** Where the turn must run to resume the round's session, recreated if needed. */
async function workspace(roundId: number): Promise<{ workdir: string; addDirs: string[]; repoPath: string } | string> {
  const round = getRound(roundId)
  const item = round ? getItem(round.itemId) : null
  if (!round || !item) return 'Không thấy vòng review.'
  const repo = item.repoId ? getRepo(item.repoId) : undefined
  if (item.repoId && !repo) return 'Repo của hồ sơ này đã bị xoá khỏi Cấu hình.'

  const docs = parseDocs(round.docs)
  if (item.kind === 'doc') {
    const prev = listRounds(item.id).filter((r) => r.round < round.round && r.state === 'done').at(-1)
    if (prev) docs.push(...prev.docs)
  }
  const addDirs: string[] = []
  const templateFiles = templatesForDocs(docs, item.templateId).flatMap((u) => u.template.files)
  for (const d of [...docs, ...templateFiles]) {
    const dir = path.dirname(d.path)
    if (!addDirs.includes(dir)) addDirs.push(dir)
  }

  if (!repo) {
    if (!addDirs[0]) return 'Vòng này không có code hay tài liệu để đối chiếu.'
    return { workdir: addDirs[0], addDirs, repoPath: '' }
  }
  if (!round.headSha) return 'Vòng này chưa có commit để mở lại.'
  try {
    // The session lives under the directory the round ran in, so recreate
    // exactly that one — its recorded name, not one derived from the id.
    const name = round.workdir ? path.basename(round.workdir) : `r${roundId}`
    const workdir = await withRepoLock(repo.localPath, () => addWorktree(repo.localPath, name, round.headSha))
    // The linked PRs, back where the session last read them.
    const links = await restoreLinks(roundId, toRound(round).links)
    addDirs.push(...linkDirs(links))
    return { workdir, addDirs, repoPath: repo.localPath }
  } catch (err) {
    return `Không mở lại được code của vòng này: ${gitSays(err)}`
  }
}

/**
 * Pasted test logs can be enormous. Keep the start (the command, the setup)
 * and a long tail (where failures and the summary are) — enough to read the
 * result without blowing past what a prompt can carry.
 */
const MAX_MESSAGE = 60_000
function clip(text: string): string {
  if (text.length <= MAX_MESSAGE) return text
  const head = text.slice(0, 6_000)
  const tail = text.slice(-(MAX_MESSAGE - 6_000))
  return `${head}\n\n…[cắt bớt ${text.length - MAX_MESSAGE} ký tự ở giữa]…\n\n${tail}`
}

/**
 * Claude review checks Copilot's open comments on the PR: verdict and a
 * reply per comment, findings proposed for what really needs fixing.
 */
export async function checkCopilot(roundId: number): Promise<{ ok: boolean; message: string }> {
  const round = getRound(roundId)
  const item = round ? getItem(round.itemId) : undefined
  const repo = item?.repoId ? getRepo(item.repoId) : undefined
  if (!round || !item || item.kind !== 'pr' || !item.prNumber || !repo || !forgeOf(repo)) return { ok: false, message: 'Không thấy PR của vòng review này.' }
  let d
  try {
    d = await getDiscussion(repo, item.prNumber)
  } catch (err) {
    return { ok: false, message: (err as Error).message }
  }
  // Threads the reviewer already answered are settled — not checked again, so the review does not go round in circles.
  const replied = new Set(d.threads.filter((t) => t.comments.slice(1).some((c) => c.author === d.viewer)).map((t) => t.comments[0].id))
  let threads = d.threads.filter((t) => !t.isResolved && isCopilot(t.comments[0]?.author ?? '') && !replied.has(t.comments[0].id))
  let missed: CopilotIssue[] = []
  const before = [...latestCopilotVerdicts(listMessages(roundId).map((m) => ({ state: m.state, copilot: parseCopilotVerdicts(m.copilot) }))).values()]
  // Copilot's latest overview says what it still sees: check only what the
  // review has not triaged or tracked yet, or tracks as fixed while Copilot disagrees.
  const latest = latestCopilotOverview(d.reviews)
  if (latest && !latest.overview.failed) {
    const rows = copilotSync(latest.overview, listFindings(roundId), { replied, verdicts: new Map(before.map((v) => [verdictKey(v), v])) })
    const resolved = new Set(rows.filter((r) => r.section === 'resolved').map((r) => r.issue.commentId))
    const todo = rows.filter(needsTriage)
    const ids = new Set(todo.map((r) => r.issue.commentId))
    missed = todo.filter((r) => r.section === 'missed').map((r) => r.issue)
    const focused = threads.filter((t) => ids.has(t.comments[0].id))
    // Nothing new to triage: re-check what is still open (minus what Copilot saw fixed), and the missed ones.
    if (!focused.length && !missed.length) {
      threads = threads.filter((t) => !resolved.has(t.comments[0].id))
      missed = rows.filter((r) => r.section === 'missed' && r.kind !== 'replied').map((r) => r.issue)
    } else threads = focused
  }
  const n = threads.length + missed.length
  if (!n) return { ok: false, message: 'Không còn điểm Copilot nào cần kiểm tra — các điểm còn lại đã trả lời hoặc đã resolve.' }
  return sendChat(
    roundId,
    `🤖 Kiểm tra ${n} điểm Copilot nêu: cần fix, reply bỏ qua hay cần trao đổi.`,
    0,
    copilotCheckMessage(threads, item.selfReview, missed, before, latest?.url ?? '', getReviewConfig().copilotLang),
  )
}

/**
 * Self review: the markdown the agent fixing the code sent back. Each filled
 * frame lands in its finding's thread; "đã sửa" waits there for the next
 * round to verify, the rest go to Claude review in one turn. `only` = the ids
 * the reviewer kept in the preview.
 */
export async function sendFixerReply(roundId: number, md: string, only: number[]): Promise<{ ok: boolean; message: string }> {
  const round = getRound(roundId)
  const item = round ? getItem(round.itemId) : undefined
  if (!round || !item) return { ok: false, message: 'Không thấy vòng review này.' }
  if (!item.selfReview) return { ok: false, message: 'Chỉ dùng cho hồ sơ tự review.' }
  if (round.state !== 'done') return { ok: false, message: 'Chỉ nhận phản hồi cho vòng review đã xong.' }
  if (listMessages(roundId).some((m) => m.state === 'running')) return { ok: false, message: 'Claude đang trả lời tin trước — đợi chút.' }

  const reply = parseFixerMd(md)
  const findings = new Map(listFindings(roundId).map((f) => [f.id, f]))
  const keep = new Set(only)
  const usable: FixerEntry[] = reply.entries.filter((e) => keep.has(e.id) && !checkFixerEntry(e, findings.get(e.id)).errors.length)
  if (!usable.length) return { ok: false, message: 'Không có phản hồi hợp lệ nào để gửi.' }

  const all = listItemFindings(item.id)
  const ask: Parameters<typeof fixerBatchMessage>[0] = []
  for (const e of usable) {
    const f = findings.get(e.id)!
    const history = debateMessages(findingChain(f, all)).map((m) => ({ role: m.role, body: m.body }))
    insertMessage({ roundId, role: 'user', body: fixerTurnText(e), state: 'done', findingId: e.id })
    if (e.status !== 'fixed') ask.push({ f, status: e.status as 'partly' | 'wontfix' | 'question', commits: e.commits, note: e.note, history })
  }
  const fixed = usable.length - ask.length
  if (!ask.length) {
    return { ok: true, message: `Đã ghi ${fixed} finding "đã sửa" — push code rồi bấm "Review tiếp" để Claude kiểm tra.` }
  }
  const count = (s: FixerEntry['status']) => usable.filter((e) => e.status === s).length
  const tally = (['fixed', 'partly', 'wontfix', 'question'] as const)
    .map((s) => (count(s) ? `${count(s)} ${FIXER_STATUS_LABEL[s].toLowerCase()}` : ''))
    .filter(Boolean)
    .join(', ')
  const r = await sendChat(roundId, `Phản hồi từ agent sửa code: ${usable.length} finding (${tally}). Claude review trả lời ${ask.length} điểm.`, 0, fixerBatchMessage(ask, reply.general))
  return r.ok ? { ok: true, message: `Đã ghi ${usable.length} phản hồi — Claude review đang trả lời ${ask.length} điểm.` } : r
}

/**
 * `findingId`: a rebuttal on that finding of the round, pasted from the Claude
 * session fixing the code — stored in the finding's thread, and the turn is
 * asked to concede or hold rather than answer a free question.
 *
 * `prompt`: what Claude reads, when it is not the reviewer's own words
 * (`text` is what the thread shows).
 */
export async function sendChat(roundId: number, text: string, findingId = 0, prompt?: string): Promise<{ ok: boolean; message: string }> {
  const body = clip(text.trim())
  if (!body) return { ok: false, message: 'Tin nhắn trống.' }
  const round = getRound(roundId)
  if (!round) return { ok: false, message: 'Không thấy vòng review này nữa (có thể đã bị xoá) — tải lại trang.' }
  if (round.state !== 'done') return { ok: false, message: 'Chỉ trao đổi được với vòng review đã xong.' }
  if (isPaused()) return { ok: false, message: 'App đang tạm dừng — bấm «Chạy lại» rồi gửi.' }
  if (listMessages(roundId).some((m) => m.state === 'running')) {
    return { ok: false, message: 'Claude đang trả lời tin trước — đợi chút.' }
  }
  const claude = await checkClaude()
  if (!claude.ok) return { ok: false, message: claude.problem }

  const item = getItem(round.itemId)!
  const finding = findingId ? listFindings(roundId).find((f) => f.id === findingId) : undefined
  if (findingId && !finding) return { ok: false, message: 'Finding này không thuộc vòng review này.' }
  // Earlier turns on this finding (and its versions in earlier rounds), for a session that cannot resume.
  const history = finding ? debateMessages(findingChain(finding, listItemFindings(item.id))) : []
  insertMessage({ roundId, role: 'user', body, state: 'done', findingId })
  const replyId = insertMessage({ roundId, role: 'assistant', state: 'running', bootAt: await bootTime(), findingId })
  const fail = (message: string) => {
    finishMessage(replyId, 'failed', { message })
    return { ok: false, message }
  }

  const ws = await workspace(roundId)
  if (typeof ws === 'string') return fail(ws)

  // What others said on the PR, fresh — "has anyone raised this?" needs it. Best-effort.
  let comments = ''
  const repo = item.repoId ? getRepo(item.repoId) : undefined
  if (item.kind === 'pr' && item.prNumber && repo && forgeOf(repo)) {
    const [list, viewer] = await Promise.all([listPullComments(repo, item.prNumber), viewerLogin(repo).catch(() => '')])
    const posted = new Set(listItemFindings(item.id).flatMap((f) => [f.ghUrl, f.followSentUrl]).filter(Boolean))
    comments = commentsBlock(list, { viewer, posted })
  }

  // The session lives in the config dir of the account the round ran as, so
  // a resumed turn runs there too; an account removed since starts afresh.
  const cfg = getReviewConfig()
  const roundAccountGone = Boolean(round.claudeAccount) && !findAccount(round.claudeAccount)
  // The round's account ran out of credit: its session cannot be resumed there — start afresh on the default account.
  const roundAccountSpent = accountFallback()?.from === round.claudeAccount
  const resume = roundAccountGone || roundAccountSpent ? '' : round.sessionId
  const account = resume ? round.claudeAccount : runAccount()
  if (!resume) updateRound(roundId, { claudeAccount: account, sessionId: '' })
  const fullPrompt = chatPrompt({
    lang: cfg.commentLang,
    kind: item.kind,
    message: finding ? debateMessage(finding, body, resume ? [] : history) : (prompt ?? body),
    summary: round.summary,
    findings: listFindings(roundId),
    fresh: resume ? null : { title: item.title, baseSha: round.baseSha, headSha: round.headSha, docs: parseDocs(round.docs) },
    addressee: resolveAddressee(item),
    self: item.selfReview,
    comments,
  })

  await fs.mkdir(LOG_DIR, { recursive: true })
  const logPath = path.join(LOG_DIR, `m${replyId}.jsonl`)
  await fs.writeFile(logPath, '')
  await fs.rm(`${logPath}.status`, { force: true })

  const args = [
    '-p',
    fullPrompt,
    ...(resume ? ['--resume', resume] : []),
    '--output-format',
    'stream-json',
    '--verbose',
    '--json-schema',
    JSON.stringify(CHAT_SCHEMA),
    '--allowedTools',
    ALLOWED_TOOLS.join(','),
    '--disallowedTools',
    DISALLOWED_TOOLS.join(','),
    ...ISOLATION_FLAGS,
    ...(cfg.model ? ['--model', cfg.model] : []),
    ...ws.addDirs.flatMap((d) => ['--add-dir', d]),
  ]
  try {
    const child = spawn(process.execPath, [SUPERVISOR, logPath, `${logPath}.status`, claude.bin, ...args], {
      cwd: ws.workdir,
      detached: true,
      stdio: 'ignore',
      env: withAccount(reviewEnv(process.env), account),
    })
    child.unref()
    updateMessage(replyId, { pid: child.pid ?? 0, logPath, workdir: ws.workdir })
    return { ok: true, message: '' }
  } catch (err) {
    await cleanup(roundId, ws.workdir)
    return fail(`Không khởi động được claude: ${(err as Error).message}`)
  }
}

async function cleanup(roundId: number, workdir: string) {
  const round = getRound(roundId)
  const item = round ? getItem(round.itemId) : null
  const repo = item?.repoId ? getRepo(item.repoId) : undefined
  // Another turn on the same round may already be using the worktree again.
  if (runningMessages().some((m) => m.roundId === roundId)) return
  if (repo && workdir) await withRepoLock(repo.localPath, () => removeWorktree(repo.localPath, workdir))
  if (round) await cleanupLinks(roundId, toRound(round).links)
}

/** Called from the queue's tick: finish every turn whose process has ended. */
export async function reapChats() {
  const running = runningMessages()
  if (!running.length) return
  const boot = await bootTime()
  for (const m of running) {
    if (!m.pid) {
      // Still being set up by the request that created it — unless that was
      // long ago, in which case the setup died with its server.
      if (Date.now() / 1000 - m.createdAt > 300) finishMessage(m.id, 'lost', { message: 'Không khởi động được — gửi lại.' })
      continue
    }
    if (boot && m.bootAt && m.createdAt < boot) {
      finishMessage(m.id, 'lost', { message: 'Máy đã khởi động lại giữa chừng — gửi lại.' })
      await cleanup(m.roundId, m.workdir)
      continue
    }
    if (pidAlive(m.pid)) continue
    await finalize(m)
  }
}

async function finalize(m: MessageRow) {
  const log = await readLog(m.logPath)
  const result = lastResult(log)
  const out = result?.structured_output as { reply?: string; stance?: string; changes?: ChatChanges; copilot?: unknown; rebuttals?: Array<{ id: number; stance?: string; reply?: string }> } | undefined
  if (!result || result.is_error || !out?.reply) {
    const why = result?.errors?.join(' ') || result?.result || strayLines(log) || 'claude dừng mà không trả lời.'
    // A session that cannot be resumed will never resume: forget it, so the
    // next message starts a fresh one with the review as context.
    if (/no conversation found|session/i.test(why)) updateRound(m.roundId, { sessionId: '' })
    // Out of credit: the next message goes to the default account, in a fresh session.
    const spent = isQuotaError(String(why)) && markAccountExhausted(getRound(m.roundId)?.claudeAccount ?? '')
    if (spent) updateRound(m.roundId, { sessionId: '' })
    finishMessage(m.id, 'failed', { message: spent ? 'Account hết credit / hạn mức — đã chuyển sang account default. Gửi lại tin nhắn để chạy tiếp.' : `Claude không trả lời được: ${String(why).slice(0, 400)} — gửi lại thử.` })
  } else {
    // A batch from the agent fixing the code: each answer goes to its
    // finding's thread with that finding's edits, so each is applied there.
    let changes = out.changes
    if (!m.findingId && Array.isArray(out.rebuttals) && out.rebuttals.length) {
      const ids = new Set(listFindings(m.roundId).map((f) => f.id))
      const answered = new Set<number>()
      for (const r of out.rebuttals) {
        if (!ids.has(r.id) || answered.has(r.id) || !r.reply?.trim()) continue
        answered.add(r.id)
        const update = (changes?.update ?? []).filter((u) => u.id === r.id)
        insertMessage({
          roundId: m.roundId,
          role: 'assistant',
          state: 'done',
          findingId: r.id,
          body: r.reply.trim(),
          stance: isStance(r.stance) ? r.stance : '',
          changes: update.length ? JSON.stringify({ update }) : '',
        })
      }
      changes = changes && { ...changes, update: (changes.update ?? []).filter((u) => !answered.has(u.id)) }
      if (changes && !changes.update?.length && !changes.add?.length) changes = undefined
    }
    finishMessage(m.id, 'done', {
      body: out.reply.trim(),
      changes: changes ? JSON.stringify(changes) : '',
      stance: m.findingId && isStance(out.stance) ? out.stance : '',
      copilot: (() => {
        const v = parseCopilotVerdicts(out.copilot)
        return v.length ? JSON.stringify(v) : ''
      })(),
      costUsd: result.total_cost_usd ?? 0,
    })
    if (result.session_id) updateRound(m.roundId, { sessionId: result.session_id })
  }
  await cleanup(m.roundId, m.workdir)
}

/** The app paused: replies being written are stopped (the reviewer sends again later). */
export async function pauseChats(): Promise<number> {
  const running = runningMessages()
  for (const m of running) await cancelChat(m.id)
  return running.length
}

export async function cancelChat(messageId: number) {
  const m = getMessage(messageId)
  if (!m || m.state !== 'running') return
  if (m.pid) {
    try {
      process.kill(-m.pid, 'SIGTERM')
    } catch {}
  }
  finishMessage(m.id, 'cancelled', { message: 'Đã huỷ.' })
  await cleanup(m.roundId, m.workdir)
}

/**
 * The reviewer accepted what Claude proposed in one turn. Edits apply only to
 * findings of that round; additions are anchored like a review's own.
 */
export async function applyChanges(messageId: number): Promise<{ ok: boolean; message: string }> {
  const m = getMessage(messageId)
  if (!m || m.role !== 'assistant' || m.state !== 'done') return { ok: false, message: 'Không thấy đề xuất.' }
  if (m.applied) return { ok: false, message: 'Đề xuất này đã được áp dụng.' }
  const changes = parseChanges(m.changes)
  if (!changes) return { ok: false, message: 'Tin này không có đề xuất thay đổi.' }
  const round = getRound(m.roundId)
  const item = round ? getItem(round.itemId) : null
  if (!round || !item) return { ok: false, message: 'Không thấy vòng review.' }

  const mine = new Map<number, FindingView>(listFindings(round.id).map((f) => [f.id, f]))
  let edited = 0
  let dismissed = 0
  let replied = 0
  let marked = 0
  const cfgRepo = item.repoId ? getRepo(item.repoId) : undefined
  const githubRepo = cfgRepo ? webRepo(cfgRepo) : ''
  for (const u of changes.update ?? []) {
    if (!mine.has(u.id)) continue
    const raised = cleanRaisedBy(u.raised_by, githubRepo)
    if (raised) {
      patchFindingFull(u.id, { raisedBy: JSON.stringify(raised) })
      marked++
    }
    // The next thing to say on the PR: lands in the finding's "Trả lời tiếp" box, sent only by its own button.
    if (u.follow_reply?.trim() && mine.get(u.id)!.ghUrl) {
      patchFindingFull(u.id, { followReply: u.follow_reply.trim() })
      replied++
    }
    if (u.dismiss) {
      patchFindingFull(u.id, { status: 'dismissed' })
      dismissed++
      continue
    }
    const patch: Record<string, string> = {}
    if (u.title?.trim()) patch.title = u.title.trim()
    if (u.comment?.trim()) patch.body = u.comment.trim()
    if (u.severity) patch.severity = cleanSeverity(u.severity)
    if (Object.keys(patch).length) {
      patchFindingFull(u.id, patch)
      edited++
    }
  }

  let added = 0
  if (changes.add?.length) {
    const repo = item.repoId ? getRepo(item.repoId) : undefined
    const ranges =
      // `isCode`, không phải `kind === 'pr'`: câu hỏi ở đây là "có diff để neo
      // finding vào không", và tự review là code dù không có PR. `runner.ts`
      // đã hỏi đúng câu này ở chỗ tương đương; chỗ này là bản cũ còn sót.
      isCode(item.kind) && repo && round.baseSha && round.headSha
        ? await diffRanges(repo.localPath, round.baseSha, round.headSha).catch(() => null)
        : null
    // After everything the review itself produced, in the order accepted.
    const start = 10_000 + mine.size
    const rows = await buildFreshRows(round, item.kind, repo, changes.add, ranges, start)
    insertFindings(rows)
    added = rows.length
  }

  // The round note is Claude's read for the reviewer, not part of what gets
  // posted — chat does not rewrite it.
  updateMessage(m.id, { applied: true })
  const parts = [edited && `sửa ${edited}`, dismissed && `bỏ ${dismissed}`, added && `thêm ${added}`, replied && `${replied} câu trả lời tiếp (đã vào ô trả lời của finding)`, marked && `đánh dấu ${marked} điểm đã có người nêu`]
  return { ok: true, message: `Đã áp dụng: ${parts.filter(Boolean).join(', ') || 'không có gì thay đổi'}.` }
}
