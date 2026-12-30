import 'server-only'

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { existsSync } from 'node:fs'

import { getBatch } from '@/lib/batch/store'
import { getRepo } from '@/lib/modules/code-review/config'

import { getCodingConfig } from './config'
import { type AgentCase, CASES_NOTE_HEAD, CASES_ONLY_TAG, GUIDE_ASK_HEAD, TOOL_ASK_HEAD, type TaskState, type TestGuide, caseAskHead, featureRepos, parseSteps } from './model'
import { taskScope } from './scope'
import { type DebugLine, findDebugTemp } from './debug-temp'
import { sdkCompat } from './sdk-compat'
import { isIosApp } from './ios-run'
import { logVerdict } from './log-excerpt'
import { needsServer } from './test-tool-model'
import { type CaseLog, caseLogs } from './test-logs'
import { codeChangedAt, isRustSdk, sdkLocalView } from './sdk-local'
import { commandRanAt, lastTestedAt } from './ran-tests'
import { fullSuitePassed, rerunNote } from './test-rerun'
import { type TaskView, getFeature, getTaskRow, listMessages, listTasks, patchTask, toTask } from './store'

/*
 * Step «Testing»: the test cases of every code task — what the agent ran
 * itself (auto), what the app checks (SDK unit tests, the apps still building
 * against the SDK), what the user checks by hand (manual) — and whether the
 * task may be pushed / get its PR. A case can need another task's code (the
 * SDK change and the iOS code that uses it are tested together): it shows on
 * both tasks and holds both PRs until it passes.
 */

export type CaseState = 'pass' | 'fail' | 'skip' | 'todo' | 'stale' | 'blocked' | 'running'

export interface CaseResult {
  status: 'pass' | 'fail' | 'skip'
  note: string
  at: number
  by: string
  /** Recorded from the agent's reading of the log, not by a person. */
  auto?: boolean
  /** Newest change of the code it was tested on (owner + needed tasks): newer code makes it stale. */
  codeAt: number
}

export interface CaseNeed {
  key: string
  taskId: number | null
  title: string
  repoName: string
  /** The task has its code (agent done): the case can be tested. */
  ready: boolean
  state: TaskState | null
  /** No task yet: the form to create it, prefilled. */
  createHref: string
  /** How the case's app gets this SDK task's code: its local build embedded, or the released version pinned. */
  via?: 'local' | 'release' | ''
}

export interface CaseView {
  id: string
  /** The task the case belongs to (its result is kept there). */
  taskId: number
  ownerLabel: string
  kind: 'auto' | 'manual'
  /** agent: from the agent's turn; app: checked by the app. */
  source: 'agent' | 'app'
  title: string
  setup: string
  steps: string
  expect: string
  verify: string
  /** manual: what the agent looks for in the log; set = log recorded + read by the agent before it can pass. */
  logCheck: string
  /** manual: only a proxy (test tool) can set it up — the agent's call; older cases: read from the text. */
  needsProxy?: boolean
  /** The agent's reading of the recorded log (the read that started after the last log ended). */
  logRead: { at: number; taskId: number; state: 'running' | 'done' | 'failed'; verdict: 'pass' | 'fail' | null; text: string } | null
  command: string
  needs: CaseNeed[]
  state: CaseState
  /** What the state rests on, in a line or a few. */
  detail: string[]
  result: CaseResult | null
  /** Where to run / look at it. */
  link: { label: string; href: string } | null
  /** The user's last ask about this case (rewrite it, a question) and the agent's answer. */
  talk?: { ask: string; state: 'queued' | 'running' | 'done' | 'failed'; reply: string } | null
  /** Logs recorded while the user tested it (manual cases). */
  log: CaseLog | null
}

export interface CasesTurn {
  state: 'queued' | 'running' | 'done' | 'failed'
  /** The one case it is about; '' = the whole list. */
  title: string
  /** Only the description in front of the cases is being written. */
  guideOnly: boolean
  /** A test tool is being written or fixed. */
  tool: boolean
  /** What the user asked for, if they wrote something. */
  note: string
  /** When it started (running) or ended (unix seconds). */
  at: number
  reply: string
}

export interface TaskTesting {
  taskId: number
  label: string
  title: string
  repoName: string
  branch: string
  state: TaskState
  /** The agent has finished the code: there is something to test. */
  coded: boolean
  /** The agent (or the self-review) is at work on the task: nothing may be pushed until it is done. */
  agentBusy: boolean
  /** The turn re-running auto cases the user asked for: since when, how many. null = none at work. */
  rerun: { since: number; count: number } | null
  /** The agent rewriting this task's cases (the whole list, or one: `title`); done / failed show for an hour. null = nothing to say. */
  casesTurn: CasesTurn | null
  /** The task's own description for the tester; null = not written. */
  guide: TestGuide | null
  /** The descriptions of the tasks whose manual cases show here too (the SDK's on the app's page). */
  foreignGuides: Array<{ label: string; guide: TestGuide }>
  cases: CaseView[]
  /** Cases of other tasks that need this task's code — they hold this PR too. */
  foreign: CaseView[]
  /** Why push / PR are held; null = may go. */
  prBlocked: string | null
  /** Debug lines the agent added for testing (marked DEBUG-TEMP): to remove before commit. */
  debugTemp: DebugLine[]
  hasWorktree: boolean
  /** The worktree is an iOS app: it can be built and run on a simulator / device from step Testing. */
  iosApp: boolean
  /**
   * What holds the push and a DRAFT PR (code review — Copilot… — before the hand tests): auto cases not passed,
   * a requirement change not taken in, debug lines left. `prBlocked` (every case, manual too) holds «Ready for review».
   */
  pushBlocked: string | null
  /** The branch the task's PR goes into. */
  prBase: string
  /** The branch as git has it (read live): a PR needs it pushed with nothing left behind. */
  git: { pushed: boolean; ahead: number; dirty: number } | null
  /** The branch's open PR on GitHub (read live): it exists even while the task is back to «ready» after fixing review points. */
  openPr?: { number: number; url: string; draft: boolean } | null
  /** A library (Rust SDK) task: its manual cases are tested on the app that goes with it. */
  library: boolean
  /** Keys of this task (its own subtasks): a case needing one of them needs nothing more here. */
  keys: string[]
  repoId: string
  /** The worktree folder name (to tell its own builds from others'). */
  worktreeName: string
  /** The requirement (description / TDD / synced code) changed and the task has not followed yet: '' = up to date. */
  reqChange: string
}

const CODED: TaskState[] = ['ready', 'committed', 'pushed', 'pr', 'merged']
const OK: CaseState[] = ['pass', 'skip']

const labelOf = (t: Pick<TaskView, 'keys' | 'id'>) => t.keys.join(', ') || `#${t.id}`
const hash = (s: string) => createHash('sha1').update(s.trim().toLowerCase()).digest('hex').slice(0, 10)

function results(basis: string | null | undefined): Record<string, CaseResult> {
  try {
    const t = (JSON.parse(basis || '{}') as { testing?: Record<string, CaseResult> }).testing
    return t && typeof t === 'object' ? t : {}
  } catch {
    return {}
  }
}

/** A task's cases as shared with the team: the user's result, else the agent's own run (auto), else todo. Light — no git. */
export function sharedCases(task: { result: { cases?: AgentCase[] } | null }, basis: string | null | undefined): Array<{ title: string; kind: string; status: string }> {
  const stored = results(basis)
  return (task.result?.cases ?? []).map((c) => ({ title: c.title, kind: c.kind, status: stored[`a:${hash(c.title)}`]?.status ?? (c.kind === 'auto' && c.result ? c.result : 'todo') }))
}

/** Records (or clears, status null) the user's result for a case of a task. */
export async function setCaseResult(taskId: number, caseId: string, status: CaseResult['status'] | null, note: string, auto = false, /** Tested by a teammate on their machine, then (epoch s). */ mate?: { by: string; at: number }): Promise<{ ok: boolean; message: string }> {
  const row = getTaskRow(taskId)
  if (!row) return { ok: false, message: 'Không thấy task.' }
  const all = await featureTesting(row.featureId)
  const c = all.flatMap((t) => t.cases).find((x) => x.id === caseId && x.taskId === taskId)
  if (!c) return { ok: false, message: 'Không thấy case — tải lại.' }
  if (mate && c.result && c.result.at > mate.at) return { ok: false, message: `Case «${c.title}» đã có kết quả mới hơn của ${c.result.by}, giữ kết quả đó.` }
  const why = note.trim()
  if (status === 'skip' && why.length < 5) return { ok: false, message: 'Ghi lý do bỏ qua case này (vài chữ).' }
  if (status === 'fail' && !why) return { ok: false, message: 'Ghi ngắn lỗi thấy được.' }
  if (status === 'pass' && c.logCheck && !c.log?.file) return { ok: false, message: 'Case này cần log: bấm «Bắt đầu ghi log», test, «Xong, lấy log», rồi gửi agent đọc — sau đó mới Pass được.' }
  if (status === 'pass' && !auto && c.logCheck && c.logRead?.state !== 'done') return { ok: false, message: c.logRead ? 'Agent đang đọc log — đợi trả lời rồi Pass.' : 'Gửi log cho agent đọc trước («Nhờ agent … đọc log»), xong mới Pass được.' }
  if (status === 'pass' && c.needs.some((n) => !n.ready)) return { ok: false, message: `Case này cần code của ${c.needs.filter((n) => !n.ready).map((n) => n.key).join(', ')} — chưa test được.` }
  // A teammate tested what was there at that time: code changed since makes it stale.
  const codeAt = mate ? mate.at : status ? await codeAtOf(row.featureId, c) : 0
  let basis: Record<string, unknown> = {}
  try {
    basis = JSON.parse(getTaskRow(taskId)?.basis || '{}')
  } catch {}
  const testing = { ...((basis.testing as Record<string, CaseResult>) ?? {}) }
  if (status) testing[caseId] = { status, note: why, at: mate?.at ?? Math.floor(Date.now() / 1000), by: mate?.by ?? (auto ? 'agent đọc log' : getCodingConfig().member), ...(auto ? { auto } : {}), codeAt }
  else delete testing[caseId]
  patchTask(taskId, { basis: JSON.stringify({ src: {}, ...basis, testing }) })
  return { ok: true, message: status === 'pass' ? 'Đã ghi: pass.' : status === 'fail' ? 'Đã ghi: fail.' : status === 'skip' ? 'Đã bỏ qua case.' : 'Đã xoá kết quả.' }
}

/** The auto cases the user last asked the agent to run again: basis.retest. */
function retestOf(basis: string | null | undefined): { at: number; ids: string[] } | null {
  try {
    const r = (JSON.parse(basis || '{}') as { retest?: { at: number; ids: string[] } }).retest
    return r && Array.isArray(r.ids) ? r : null
  } catch {
    return null
  }
}

/** When the agent was asked to read a case's log: basis.logReads[caseId]. */
type LogReadAsk = { at: number; taskId: number; logEnd: number }

function logReadsOf(basis: string | null | undefined): Record<string, LogReadAsk> {
  try {
    return ((JSON.parse(basis || '{}') as { logReads?: Record<string, LogReadAsk> }).logReads ?? {})
  } catch {
    return {}
  }
}

export function noteLogRead(ownerTaskId: number, caseId: string, readerTaskId: number, logEnd: number) {
  let basis: Record<string, unknown> = {}
  try {
    basis = JSON.parse(getTaskRow(ownerTaskId)?.basis || '{}')
  } catch {}
  const logReads = { ...((basis.logReads as Record<string, LogReadAsk>) ?? {}), [caseId]: { at: Math.floor(Date.now() / 1000), taskId: readerTaskId, logEnd } }
  patchTask(ownerTaskId, { basis: JSON.stringify({ src: {}, ...basis, logReads }) })
}

/**
 * A task's messages, for reading its cases next to them. A turn's answer is saved a moment before what it changed (the
 * cases rewritten, a log's verdict): until the task has left «running» that turn still counts as running, or the page
 * shows the answer beside the old cases and stops following.
 */
function messagesOf(taskId: number): ReturnType<typeof listMessages> {
  const msgs = listMessages(taskId)
  if (getTaskRow(taskId)?.state !== 'running') return msgs
  const last = msgs.findLastIndex((m) => m.role === 'agent')
  const m = msgs[last]
  if (m?.state !== 'done' || Date.now() / 1000 - (m.endedAt ?? 0) > 120) return msgs
  return msgs.with(last, { ...m, state: 'running' })
}

/** The first agent turn started after an ask: the one that answers it. */
const turnAfter = <M extends { role: string; createdAt: number }>(msgs: M[], at: number) => msgs.find((m) => m.role === 'agent' && m.createdAt >= at - 5)

/** How many cases' logs one turn was sent (asks made while the agent was busy go together): its one conclusion then belongs to none of them. */
function casesReadIn(readerTaskId: number, turnId: number, msgs: ReturnType<typeof listMessages>): number {
  const featureId = getTaskRow(readerTaskId)?.featureId
  if (!featureId) return 0
  return listTasks(featureId)
    .flatMap((t) => Object.values(logReadsOf(getTaskRow(t.id)?.basis)))
    .filter((a) => a.taskId === readerTaskId && turnAfter(msgs, a.at)?.id === turnId).length
}

/** The agent turn that answered the read (first agent turn started after the ask), with its «KẾT LUẬN: PASS|FAIL». Only for the log recorded last. */
function readOf(ask: LogReadAsk | undefined, log: CaseLog | undefined): CaseView['logRead'] {
  // Asked without a log (a fail the user described): logEnd 0, until one is recorded.
  if (!ask || ask.logEnd !== (log?.end ?? 0) || (ask.logEnd && !log?.file)) return null
  const msgs = messagesOf(ask.taskId)
  const turn = turnAfter(msgs, ask.at)
  if (!turn) return { at: ask.at, taskId: ask.taskId, state: 'running', verdict: null, text: '' }
  if (turn.state === 'running' || turn.state === 'queued') return { at: ask.at, taskId: ask.taskId, state: 'running', verdict: null, text: '' }
  let summary = turn.body
  try {
    summary = String((JSON.parse(turn.result || '{}') as { summary?: string }).summary ?? '') || turn.body
  } catch {}
  const together = turn.state === 'done' ? casesReadIn(ask.taskId, turn.id, msgs) : 1
  if (together > 1) return { at: ask.at, taskId: ask.taskId, state: 'done', verdict: null, text: `Agent đọc log của ${together} case trong cùng một lượt nên app không tự ghi kết quả: xem chi tiết rồi chọn Pass / Fail, hoặc gửi lại riêng case này.\n${summary.slice(0, 4000)}` }
  return { at: ask.at, taskId: ask.taskId, state: turn.state === 'done' ? 'done' : 'failed', verdict: logVerdict(summary)?.verdict ?? null, text: summary.slice(0, 4000) }
}

/**
 * A turn that read a case's log has ended: its PASS / FAIL becomes the case's result, without a click. Not clear: left
 * for the user, and so is a turn that read several cases' logs. What a person recorded after that test stays.
 */
export async function applyLogVerdict(readerTaskId: number, messageId: number, summary: string): Promise<void> {
  const said = logVerdict(summary)
  const reader = getTaskRow(readerTaskId)
  if (!said || !reader) return
  const msgs = listMessages(readerTaskId)
  if (casesReadIn(readerTaskId, messageId, msgs) !== 1) return
  for (const t of listTasks(reader.featureId)) {
    const row = getTaskRow(t.id)
    for (const [caseId, ask] of Object.entries(logReadsOf(row?.basis))) {
      if (ask.taskId !== readerTaskId) continue
      const log = caseLogs(row?.basis)[caseId]
      if (!log?.file || ask.logEnd !== (log.end ?? 0)) continue
      if (turnAfter(msgs, ask.at)?.id !== messageId) continue
      const had = results(row?.basis)[caseId]
      if (had && !had.auto && had.at >= ask.logEnd) continue
      await setCaseResult(t.id, caseId, said.verdict, said.verdict === 'fail' ? (said.why || 'Agent đọc log kết luận fail.').slice(0, 300) : '', true)
    }
  }
}

/** The last message about this case (caseAskHead) and the turn that answered it. */
function talkOf(title: string, msgs: ReturnType<typeof listMessages>): CaseView['talk'] {
  const head = `${caseAskHead(title)}: `
  const ask = msgs.filter((m) => m.role === 'user' && m.body.startsWith(head)).at(-1)
  if (!ask) return null
  const said = ask.body.slice(head.length).split('\n\nCase test: «')[0]
  const turn = ask.state === 'queued' ? undefined : msgs.find((m) => m.role === 'agent' && m.id > ask.id)
  if (!turn) return { ask: said, state: 'queued', reply: '' }
  if (turn.state === 'running') return { ask: said, state: 'running', reply: '' }
  return turn.state === 'done' ? { ask: said, state: 'done', reply: turn.body.slice(0, 1500) } : { ask: said, state: 'failed', reply: turn.message ?? '' }
}

/** The last ask to rewrite cases and where its turn stands. */
function casesTurnOf(msgs: ReturnType<typeof listMessages>): CasesTurn | null {
  const ask = msgs.filter((m) => m.role === 'user' && m.body.startsWith(CASES_ONLY_TAG)).at(-1)
  if (!ask) return null
  const title = /^ Case «([\s\S]*?)»: /.exec(ask.body.slice(CASES_ONLY_TAG.length))?.[1] ?? ''
  const note = title ? ask.body.slice(`${caseAskHead(title)}: `.length).split('\n\nCase test: «')[0] : (new RegExp(`${CASES_NOTE_HEAD}\\n([\\s\\S]*?)\\n\\nCase manual viết`).exec(ask.body)?.[1] ?? '')
  const guideOnly = ask.body.startsWith(GUIDE_ASK_HEAD)
  const tool = ask.body.startsWith(TOOL_ASK_HEAD)
  const turn = ask.state === 'queued' ? undefined : msgs.find((m) => m.role === 'agent' && m.id > ask.id)
  if (!turn) return { state: 'queued', title, guideOnly, tool, note, at: ask.createdAt, reply: '' }
  if (turn.state === 'running') return { state: 'running', title, guideOnly, tool, note, at: turn.createdAt, reply: '' }
  const at = turn.endedAt ?? turn.createdAt
  if (Date.now() / 1000 - at > 3600) return null
  return turn.state === 'done' ? { state: 'done', title, guideOnly, tool, note, at, reply: turn.body.slice(0, 1500) } : { state: 'failed', title, guideOnly, tool, note, at, reply: turn.message ?? '' }
}

/** Newest code change the case rests on: its task and the tasks it needs. */
async function codeAtOf(featureId: number, c: Pick<CaseView, 'taskId' | 'needs'>): Promise<number> {
  const f = getFeature(featureId)
  if (!f) return 0
  const ids = [c.taskId, ...c.needs.map((n) => n.taskId).filter((x): x is number => x !== null)]
  let newest = 0
  for (const id of ids) newest = Math.max(newest, await taskCodeAt(id))
  return newest
}

const codeAtCache = new Map<number, { at: number; v: number }>()
async function taskCodeAt(taskId: number): Promise<number> {
  const hit = codeAtCache.get(taskId)
  if (hit && Date.now() - hit.at < 5_000) return hit.v
  const row = getTaskRow(taskId)
  const f = row ? getFeature(row.featureId) : undefined
  const v = row && f && row.worktree && existsSync(row.worktree) ? await codeChangedAt(row.worktree, taskScope(row, f).base) : 0
  codeAtCache.set(taskId, { at: Date.now(), v })
  return v
}

/** Every code task of a work with its cases (UI mockup tasks have none: they are only looked at). `live` false: GitHub is not asked for the PRs. */
export async function featureTesting(featureId: number, live = true): Promise<TaskTesting[]> {
  const f = getFeature(featureId)
  if (!f) return []
  const tasks = listTasks(featureId).filter((t) => t.mode === 'code' && !t.uiMockup)
  const repoName = (id: string) => getRepo(id)?.name ?? id
  // The Jira breakdown: subtasks not made into tasks yet, to point a need at.
  const plan = parseSteps(f.steps).jiraPlan
  const items = (plan ? getBatch(plan.batchId)?.items ?? [] : []).filter((i) => i.parentId !== null && i.key)
  const repoIdOf = (name: string) => featureRepos(f).find((r) => repoName(r.repoId) === name)?.repoId ?? ''
  const known = new Set([...tasks.flatMap((t) => t.keys), ...items.map((i) => i.key!)])

  // A task made from a case's need goes with the case's task (built and tested together before merging).
  const needOf = (key: string, from?: TaskView): CaseNeed => {
    const t = tasks.find((x) => x.keys.includes(key))
    if (t) return { key, taskId: t.id, title: t.title, repoName: repoName(t.repoId), ready: CODED.includes(t.casesPrev ?? t.state), state: t.state, createHref: '' }
    const i = items.find((x) => x.key === key)
    const repo = i && plan ? plan.repoByItem[i.id] ?? '' : ''
    const q = new URLSearchParams({ step: 'tasks', add: '1', key, title: i?.title ?? '', note: i?.description ?? '' })
    if (from?.keys[0]) q.set('pair', from.keys[0])
    if (repo && repoIdOf(repo)) q.set('repo', repoIdOf(repo))
    return { key, taskId: null, title: i?.title ?? '', repoName: repo, ready: false, state: null, createHref: `/m/coding/${f.id}?${q}` }
  }

  const out: TaskTesting[] = []
  for (const listed of tasks) {
    // Read again with its messages: the tasks before this one took a while, and a turn may have ended meanwhile.
    const row = getTaskRow(listed.id)
    const t = row ? toTask(row) : listed
    const msgs = messagesOf(t.id)
    const stored = results(row?.basis)
    const own = new Set(t.keys)
    const keysIn = (s: string) => [...new Set(s.toUpperCase().match(/\b[A-Z][A-Z0-9]+-\d+\b/g) ?? [])].filter((k) => known.has(k) && !own.has(k))
    const coded = CODED.includes(t.casesPrev ?? t.state)
    const agentCases: AgentCase[] = t.result?.cases?.length
      ? t.result.cases
      : (t.result?.selftest ?? []).map((s) => ({ title: s, kind: 'manual' as const, setup: '', steps: '', expect: '', verify: '', logCheck: '', needs: keysIn(s), command: '', result: null }))
    const agentBusy = t.state === 'running' || t.state === 'reviewing' || msgs.some((m) => (m.role === 'agent' || m.role === 'review') && m.state === 'running')
    // Asked again and no agent turn started since has ended: those cases are being run (or wait in line for the turn).
    const ask = retestOf(row?.basis)
    const rerunning = new Set(ask && agentBusy && !msgs.some((m) => m.role === 'agent' && m.state !== 'running' && m.createdAt >= ask.at) ? ask.ids : [])
    // When the agent last ran tests: its passes are as old as the end of that turn. A later turn that ran none (a
    // question answered, replies written) repeats the same results and does not make them newer.
    const turns = t.state !== 'merged' ? msgs.filter((m) => m.role === 'agent' && m.state === 'done') : []
    const lastTests = await lastTestedAt(turns)
    // Whatever the task's state: while the agent runs (or was stopped / failed) an old pass on newer code is still old.
    const codeAt = t.state !== 'merged' ? await taskCodeAt(t.id) : 0
    const cases: CaseView[] = []
    const logs = caseLogs(row?.basis)
    const base = { taskId: t.id, ownerLabel: labelOf(t), result: null, link: null, log: null, setup: '', steps: '', expect: '', verify: '', logCheck: '', logRead: null, command: '', detail: [] as string[] }
    const reads = logReadsOf(row?.basis)
    // SDK work: the app's own runs in the worktree (read once; also settles failures the agent saw from its environment).
    const sdkView = coded && t.state !== 'merged' && t.worktree && isRustSdk(t.worktree) ? await sdkLocalView(t.id, t.worktree, taskScope(t, f).base) : null
    const rerunOk = fullSuitePassed(sdkView)
    for (const c of agentCases) {
      // Asked to run again and its command is no test (cargo clippy…): the turn that ran it counts for this case.
      const testedAt = c.kind === 'auto' && codeAt > lastTests + 60 ? (await commandRanAt(turns, c.command, lastTests)) || lastTests : lastTests
      cases.push({
        ...base,
        talk: talkOf(c.title, msgs),
        id: `a:${hash(c.title)}`,
        kind: c.kind,
        source: 'agent',
        title: c.title,
        setup: c.setup,
        steps: c.steps,
        expect: c.expect,
        verify: c.verify,
        needsProxy: c.kind === 'manual' && (c.needsProxy ?? needsServer(c)),
        logCheck: c.kind === 'manual' ? c.logCheck || (/\blog\b/i.test(c.verify) ? c.verify : '') : '',
        logRead: readOf(reads[`a:${hash(c.title)}`], logs[`a:${hash(c.title)}`]),
        command: c.command,
        needs: [...new Set([...c.needs, ...keysIn(`${c.title} ${c.steps}`)])].filter((k) => !own.has(k)).map((k) => needOf(k, t)),
        state: c.kind === 'auto' ? (c.result === 'fail' ? (rerunOk ? 'pass' : 'fail') : c.result === 'pass' ? (codeAt > testedAt + 60 ? 'stale' : 'pass') : 'todo') : 'todo',
        detail: c.kind === 'auto' && c.result === 'fail' && rerunOk ? [`Agent chạy fail — ${rerunNote(sdkView, 1).replace(/^agent chạy 1 lỗi — /, '')}.`] : c.kind === 'auto' ? [c.result ? `Agent chạy ${c.result === 'pass' ? 'pass' : 'fail'}${testedAt ? ` lúc ${clock(testedAt)}` : ''}${c.result === 'pass' && codeAt > testedAt + 60 ? ' — code đã sửa sau đó, cần chạy lại' : ''}.` : 'Agent chưa báo kết quả.'] : [],
      })
    }
    if (!t.result?.cases?.length && t.result?.tests) {
      const r = t.result.tests
      cases.push({
        ...base,
        id: 'app:agent-tests',
        kind: 'auto',
        source: 'agent',
        title: 'Unit test (agent chạy)',
        command: r.command,
        needs: [],
        state: r.failed > 0 ? (rerunOk ? 'pass' : 'fail') : r.passed > 0 ? (codeAt > lastTests + 60 ? 'stale' : 'pass') : 'todo',
        detail: r.failed > 0 && rerunOk ? [rerunNote(sdkView, r.failed) + '.'] : [`${r.passed} pass · ${r.failed} fail${r.note ? ` — ${r.note}` : ''}`],
      })
    }
    // SDK work: the app's own test run in the worktree, and the apps that consume the SDK.
    if (sdkView) {
      const v = sdkView
      const jobs = [v.jobs.test, v.jobs.testAll].filter((j) => !!j).sort((a, b) => b!.startedAt - a!.startedAt)
      const j = jobs[0]
      const ports = j?.skipped.filter((x) => x.reason === 'port') ?? []
      const state: CaseState = !j ? 'todo' : j.state === 'running' ? 'running' : j.state !== 'ok' || (j.tests?.failed ?? 0) > 0 ? 'fail' : v.codeChangedAt > j.startedAt ? 'stale' : ports.length ? 'todo' : 'pass'
      cases.push({
        ...base,
        id: 'app:sdk-tests',
        kind: 'auto',
        source: 'app',
        title: 'Unit test SDK (app chạy trong worktree)',
        needs: [],
        state,
        detail: !j
          ? ['Chưa chạy — bấm «Test crate đã đổi» ở tab Test & build SDK.']
          : [
              `${j.kind === 'testAll' ? 'Test toàn bộ' : 'Test crate đã đổi'} lúc ${clock(j.startedAt)}: ${j.tests ? `${j.tests.passed} pass · ${j.tests.failed} lỗi` : j.state}.`,
              ...(state === 'stale' ? ['Code đã sửa sau lần chạy — chạy lại.'] : []),
              ...(ports.length ? [`${ports.length} test chưa chạy vì bận cổng — chạy lại khi cổng trống.`] : []),
            ],
        link: { label: 'Mở tab Test & build SDK', href: `/m/coding/t/${t.id}?tab=test` },
      })
      // A case of the agent that only (re)runs the SDK's tests — e.g. after a port was taken on the Mac — is what
      // the app runs itself (Test & build SDK): it follows that run instead of waiting on the user's hands.
      for (const c of cases)
        if (c.source === 'agent' && c.taskId === t.id && /\bcargo (nextest|test)\b/.test(`${c.steps}\n${c.command}`)) {
          c.kind = 'auto'
          c.state = state === 'todo' && !j ? 'todo' : state
          c.detail = [`App tự chạy thay cho case này (tab Test & build SDK).`, ...(j ? [`${j.kind === 'testAll' ? 'Test toàn bộ' : 'Test crate đã đổi'} lúc ${clock(j.startedAt)}: ${j.tests ? `${j.tests.passed} pass · ${j.tests.failed} lỗi` : j.state}.`] : [])]
          c.link = { label: 'Mở tab Test & build SDK', href: `/m/coding/t/${t.id}?tab=test` }
        }
      const compat = await sdkCompat(t.id).catch(() => null)
      for (const r of compat?.repos.filter((x) => x.uses) ?? []) {
        const places = r.places
        const taskPlaces = places.filter((p) => p.kind === 'task')
        const basePlace = places.find((p) => p.kind === 'base')
        const breaks = (p: (typeof places)[number]) => p.issues.filter((i) => i.level === 'break')
        const fixed = taskPlaces.find((p) => breaks(p).length === 0)
        const consumer = tasks.filter((x) => x.repoId === r.repoId && x.state !== 'merged')
        // Who fixes it: the consumer task(s) already made, else the subtasks of that app planned on Jira.
        const fixerKeys = consumer.length
          ? consumer.map((x) => x.keys[0]).filter(Boolean)
          : (() => {
              const mine = items.filter((i) => plan?.repoByItem[i.id] === r.repoName)
              const sdk = mine.filter((i) => /sdk/i.test(i.title))
              return (sdk.length ? sdk : mine).slice(0, 2).map((i) => i.key!)
            })()
        const baseBreaks = basePlace ? breaks(basePlace) : []
        const anyBreak = places.some((p) => breaks(p).length > 0)
        const state: CaseState = !anyBreak || fixed ? 'pass' : consumer.length ? 'fail' : 'blocked'
        const lines = (p: (typeof places)[number]) => breaks(p).slice(0, 6).map((i) => `${p.label} · ${i.file}:${i.line} — ${i.message}`)
        cases.push({
          ...base,
          id: `app:compat:${r.repoId}`,
          kind: 'auto',
          source: 'app',
          title: `${r.repoName} build được với SDK này (không gãy chỗ gọi API)`,
          needs: anyBreak && !fixed ? fixerKeys.map((k) => needOf(k, t)) : [],
          state,
          detail: [
            compat!.changes.length ? `SDK đổi: ${compat!.changes.map((c) => c.detail).join('; ')}.` : '',
            ...(fixed ? [`Đã sửa trong ${fixed.label}.`] : !anyBreak ? ['Không thấy chỗ nào gãy.'] : [...lines(basePlace ?? places[0]), ...taskPlaces.flatMap(lines)]),
            anyBreak && !fixed ? (fixerKeys.length ? `Phần sửa thuộc task ${r.repoName}: ${fixerKeys.join(', ')}${consumer.length ? '' : ' (chưa có task code — tạo task)'}.` : `Cần một task ${r.repoName} để sửa.`) : '',
            ...(baseBreaks.length && !fixed ? ['Nhúng SDK local vào app sẽ không build được cho tới khi sửa các chỗ trên.'] : []),
          ].filter(Boolean),
        })
      }
    }
    // A hand test that runs the app on this SDK cannot start while the app does not build against it:
    // it waits on the app task that fixes the call sites too.
    for (const c of cases.filter((x) => x.id.startsWith('app:compat:') && x.needs.length)) {
      const app = c.title.split(' build được')[0].toLowerCase()
      for (const m of cases.filter((x) => x.source === 'agent' && x.kind === 'manual' && `${x.title} ${x.steps}`.toLowerCase().includes(app)))
        for (const n of c.needs) if (!m.needs.some((x) => x.key === n.key)) m.needs.push(n)
    }
    for (const c of cases) {
      const r = stored[c.id] ?? null
      c.result = r
      c.log = logs[c.id] ?? null
      if (c.source === 'app' && !(r?.status === 'skip')) continue
      if (r) {
        const now = await codeAtOf(featureId, c)
        c.state = r.status === 'skip' ? 'skip' : r.codeAt && now > r.codeAt + 1 ? 'stale' : r.status
        if (c.state === 'stale') c.detail = [...c.detail, `Kết quả ${r.status} lúc ${clock(r.at)} — code đã sửa sau đó, test lại.`]
      }
      if (c.state !== 'skip' && c.state !== 'pass' && c.needs.some((n) => !n.ready)) c.state = 'blocked'
      if (c.state !== 'skip' && rerunning.has(c.id)) {
        c.state = 'running'
        c.detail = ['Agent đang chạy lại trên code hiện tại — có kết quả khi agent xong lượt.']
      }
    }
    const rerunCount = cases.filter((c) => c.source === 'agent' && c.state === 'running').length
    const hasWorktree = !!t.worktree && existsSync(t.worktree)
    const debugTemp = hasWorktree && t.state !== 'merged' ? await findDebugTemp(t.worktree) : []
    out.push({ taskId: t.id, label: labelOf(t), title: t.title, repoName: repoName(t.repoId), branch: t.branch, state: t.state, coded, agentBusy, rerun: rerunCount && ask ? { since: ask.at, count: rerunCount } : null, casesTurn: casesTurnOf(msgs), guide: t.result?.testGuide ?? null, foreignGuides: [], cases, foreign: [], prBlocked: null, pushBlocked: null, prBase: f ? taskScope(t, f).target : t.baseRef, git: null, debugTemp, hasWorktree, iosApp: hasWorktree && t.state !== 'merged' && isIosApp(t.worktree), library: hasWorktree && isRustSdk(t.worktree), keys: t.keys, repoId: t.repoId, worktreeName: t.worktree ? t.worktree.split('/').pop() ?? '' : '', reqChange: '' })
  }
  // Requirements changed upstream and the task's agent has not followed yet (updating, or waiting for the documents / the agent).
  const f2 = getFeature(featureId)
  const chain = f2 ? await import('./chain').then((m) => m.scanChain(f2, false)).catch(() => []) : []
  for (const t of out) {
    if (t.state === 'merged') continue
    const mine = chain.filter((c) => c.taskId === t.taskId && (c.kind === 'updating' || c.kind === 'wait'))
    t.reqChange = mine.map((c) => c.what).join('; ')
  }
  // Where each branch stands in git (for «push first» before a PR): on origin, commits not pushed, files not committed.
  await Promise.all(
    out.map(async (o) => {
      const t = tasks.find((x) => x.id === o.taskId)
      if (!t?.worktree || !t.branch || t.state === 'merged' || !existsSync(t.worktree)) return
      o.git = await branchGit(t.worktree, t.branch).catch(() => null)
      // Pushed: its PR may exist already (a fix after review puts the task back to «ready»; the PR stays).
      if (live && o.git?.pushed && t.state !== 'pr') {
        const { syncTaskPrSoft } = await import('./pr')
        const pr = (await syncTaskPrSoft(t.id).catch(() => ({ pr: null }))).pr
        o.openPr = pr && pr.state === 'open' ? { number: pr.number, url: pr.url, draft: pr.draft } : null
      }
    }),
  )
  // An app task with an SDK task's local build embedded (or its release pinned): cases between them have it.
  const sdkOf = new Map<number, { sdk: number; via: 'local' | 'release' }>()
  for (const x of tasks) {
    try {
      const b = JSON.parse(getTaskRow(x.id)?.basis || '{}') as { sdkEmbed?: { sdkTaskId?: number }; sdkPinned?: string }
      if (b.sdkEmbed?.sdkTaskId) sdkOf.set(x.id, { sdk: b.sdkEmbed.sdkTaskId, via: 'local' })
      else if (b.sdkPinned) for (const p of tasks.filter((y) => y.id !== x.id && y.worktree && isRustSdk(y.worktree))) sdkOf.set(x.id, { sdk: p.id, via: 'release' })
    } catch {}
  }
  for (const t of out)
    for (const c of t.cases)
      for (const n of c.needs) {
        const a = sdkOf.get(t.taskId)
        const b = n.taskId ? sdkOf.get(n.taskId) : undefined
        n.via = a && a.sdk === n.taskId ? a.via : b && b.sdk === t.taskId ? b.via : ''
      }
  for (const t of out) {
    const keys = new Set(tasks.find((x) => x.id === t.taskId)?.keys ?? [])
    t.foreign = out.filter((o) => o.taskId !== t.taskId).flatMap((o) => o.cases.filter((c) => c.needs.some((n) => keys.has(n.key))))
    t.foreignGuides = out.flatMap((o) => (o.guide && t.foreign.some((c) => c.taskId === o.taskId && c.kind === 'manual') ? [{ label: o.label.split(',')[0], guide: o.guide }] : []))
    t.prBlocked = t.state === 'merged' ? null : gate([...t.cases, ...t.foreign])
    t.pushBlocked = t.state === 'merged' ? null : gate([...t.cases, ...t.foreign].filter((c) => c.kind === 'auto'), 'auto')
    const extra = [
      t.state !== 'merged' && t.agentBusy ? 'Agent đang làm — đợi agent xong lượt rồi mới push được.' : '',
      t.reqChange ? `Yêu cầu đã đổi, task chưa cập nhật xong (${t.reqChange}) — đợi agent cập nhật code / case rồi test lại.` : '',
      t.state !== 'merged' && t.debugTemp.length ? `Còn ${t.debugTemp.length} dòng log debug tạm (DEBUG-TEMP) — bấm «Gỡ log debug».` : '',
    ].filter(Boolean)
    if (extra.length) {
      t.prBlocked = [...extra, t.prBlocked].filter(Boolean).join(' ')
      t.pushBlocked = [...extra, t.pushBlocked].filter(Boolean).join(' ')
    }
  }
  return out
}

/** Why push / PR are held by the cases, or null. */
function gate(cases: CaseView[], only: 'auto' | '' = ''): string | null {
  const left = cases.filter((c) => !OK.includes(c.state))
  if (!left.length) return null
  const n = (s: CaseState) => left.filter((c) => c.state === s).length
  const parts = [
    n('fail') ? `${n('fail')} fail` : '',
    n('running') ? `${n('running')} đang chạy` : '',
    n('todo') ? `${n('todo')} chưa test` : '',
    n('stale') ? `${n('stale')} cần test lại` : '',
    n('blocked') ? `${n('blocked')} chờ ${[...new Set(left.filter((c) => c.state === 'blocked').flatMap((c) => c.needs.filter((x) => !x.ready).map((x) => x.key)))].join(', ')}` : '',
  ].filter(Boolean)
  return `Còn ${left.length} case ${only === 'auto' ? 'auto ' : ''}chưa pass (${parts.join(', ')}) — xem bước Testing. Case không cần thì bấm «Bỏ qua» và ghi lý do.`
}

export async function taskTesting(taskId: number): Promise<TaskTesting | null> {
  const row = getTaskRow(taskId)
  if (!row) return null
  const t = toTask(row)
  if (t.mode !== 'code' || t.uiMockup) return null
  return (await featureTesting(row.featureId)).find((x) => x.taskId === taskId) ?? null
}

function clock(sec: number): string {
  const d = new Date(sec * 1000)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())} ${p(d.getDate())}/${p(d.getMonth() + 1)}`
}

const sh = promisify(execFile)

/** The task branch on origin (as of the last fetch / push), its commits not there yet, and files not committed. */
async function branchGit(worktree: string, branch: string): Promise<{ pushed: boolean; ahead: number; dirty: number }> {
  const g = (args: string[]) => sh('git', ['-C', worktree, ...args], { timeout: 15_000, maxBuffer: 8 << 20 }).then((r) => r.stdout)
  const pushed = await g(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`])
    .then(() => true)
    .catch(() => false)
  const ahead = pushed ? Number((await g(['rev-list', '--count', `origin/${branch}..HEAD`]).catch(() => '0')).trim()) || 0 : 0
  const dirty = (await g(['status', '--porcelain', '--untracked-files=normal']).catch(() => '')).split('\n').filter(Boolean).length
  return { pushed, ahead, dirty }
}
