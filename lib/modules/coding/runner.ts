import { outsideForAgent } from './outside'
import { pairedTasks } from './deps'
import 'server-only'

import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'

import { findAccount, withAccount } from '../code-review/accounts'
import { checkClaude } from '../code-review/claude'
import { getRepo, getReviewConfig, getTemplates, isQuotaError, markAccountExhausted, runAccount } from '../code-review/config'
import type { DocTemplate } from '../code-review/model'
import { LESSONS_IN_PROMPT, listLessons } from '../code-review/lessons'
import { ticketMarkdown } from '../code-review/jira'
import { pointRulesText } from '@/lib/ai/claude'
import { getBatch, saveBatch } from '@/lib/batch/store'
import { blankItem } from '@/lib/batch/model'
import { type LogLine, allResults, bootTime, lastResult, parseLog, pidAlive, readLog, strayLines } from '../code-review/proc'
import { getCodingConfig, memberSlug, syncOf, taskPrefixesOf, xcodeEnv } from './config'
import { PAUSED_MSG, isPaused } from '@/lib/pause'
import { docFingerprint, folderExists, writeStatus } from './drive'
import { heldByMate, noSpecRepos, readTeam, reviewsFor, sharedDocKey, writeTeamFile, yieldReclaimed } from './team'
import { type ChangeRequest, UPDATE_ITEMS_TAG, outcomesKey, addDrafts, changeApplier, changeOfTask, listChanges, saveChange, threadsOf, threadsOfAsk, updateItemsMessage, writeAgreedDecision } from './changes'
import { pollDocReviews } from './doc-review'
import { listRemoteBranches } from '../code-review/git'
import { unmergedTasks } from './pr'
import { branchWhere, commitsWithFiles, ensureDetachedWorktree, ensureWorktree, gitSays, mergeBase, rangePatch, taskBranchesOf } from './git'
import { AGENT_ALLOWED_TOOLS, AGENT_DISALLOWED_TOOLS, AGENT_FLAGS, INVESTIGATE_ALLOWED_TOOLS, INVESTIGATE_DISALLOWED_TOOLS, agentEnv } from './guard'
import { type Stage, stagePick } from './stages'
import { noteModelSeen } from './model-seen'
import { applyEdits, impactAsked, parseSectionMessage, replaceParts, sectionMessage, sectionState, splitSections, notApplied, withheldNote, withheldParts } from './sections'
import { type PartStates, apply as applyPart, applyTurn, freshBatch, lastAskKind, migrate, next as nextPart, askKind, pointStatus } from './part-state'
import { POINT_RULES, continueMark, isContinuation, isPointAsk, partTalkText, partThreads, pointIdsOf, pointTalkText, talksByPoint } from './point-talks'
import { hunks } from './line-diff'
import { PEER_ASK, PEER_REPLY, peerRefusal, peerRounds } from './peer-asks'
import { CASES_ONLY_TAG, TOOL_ASK_HEAD, isNoCodeAsk, scopeLines, isLibraryRepo, AGENT_SCHEMA, DOC_CHANGE_HINT, ANALYZE_SCHEMA, type AgentResult, CHANGE_SCHEMA, DOC_SCHEMA, IMPACT_SCHEMA, SECTION_SCHEMA, TASK_STATE_LABEL, PLAN_SCHEMA, cleanSvg, parseSteps, slugify, specFileFor, LESSONS_SCHEMA, INVESTIGATE_SCHEMA, REQUEST_SCHEMA, isRequestKey, REVIEW_SCHEMA, docFileFor, parsePublish, type ReviewResult, mustFix, parseReviewResult, type TaskMode, type TaskState, featureRefRepos, featureRepos, isItemKind, isTaskMode, parseAgentResult, DOC_REVIEW_SCHEMA, DOC_COMMENT_RULE, RESOLVE_SCHEMA } from './model'
import { mergeCases } from './merge-cases'
import { shareTestingSoon, takeMateRequests } from './mate-testing'
import { othersBlock, othersOpen, replaceItems } from './change-overlap'
import { taskScope } from './scope'
import { fullSuitePassed } from './test-rerun'
import { SHARED_RULES_HINT, addMockupRules, rulesBlock, rulesOf } from './mockup-rules'
import { notesFile } from './repo-notes'
import { docHash, dropChangeLog, joinBrokenTableRows, stripFrontMatter } from './doc-storage'
import { addDocLessons, docLessonsText } from './doc-lessons'
import { type DocFinding, type DocFindings, DOC_REVIEW_PREVIOUS, DOC_ROUND_LIMIT, asReview, foldRound, isBlocking, resolvePoint, roundsOf } from './doc-findings'
import {
  type MessageRow,
  featureCost,
  finishMessage,
  getFeature,
  getTaskRow,
  casesPrevOf,
  handedBackOf,
  insertMessage,
  listFeatures,
  listMessages,
  listTasks,
  patchFeature,
  patchTask,
  queuedMessages,
  runningAgents,
  taskLinks,
  tasksWithQueue,
  toTask,
  updateMessage,
} from './store'
import { isCoding } from './code-phase'
import { codeStopped } from './code-stop'
import { releaseHeldItems } from './held-items'
import { releaseTestSim } from './test-sim'

/**
 * One agent per task, run as `claude -p` in the task's worktree under the same
 * supervisor as Code review's rounds (it outlives requests and dev-server
 * reloads). The first turn gets the whole brief; later turns resume the
 * session with what the user said. A turn ends with an AgentResult: done
 * (ready for the user to approve a commit), a question, or blocked.
 */

const LOG_DIR = path.join(process.cwd(), 'data', 'coding', 'logs')
const SUPERVISOR = path.join(process.cwd(), 'lib/modules/code-review/supervise.mjs')
const KIT = path.join(process.cwd(), 'coding-kit')

const g = globalThis as unknown as { __codingTimer?: NodeJS.Timeout; __codingTimerOwner?: symbol; __codingTicking?: boolean; __codingPreparing?: Set<number>; __planSigs?: Map<number, string>; __prPolled?: Map<number, number>; __mateAnswersAt?: number }
const preparing = (g.__codingPreparing ??= new Set())
/** A turn / review of this task is being set up (between one turn ending and the next showing as running). */
export const isPreparing = (taskId: number) => preparing.has(taskId)
/** This copy of the module: after a hot reload the timer must call the new code, not the old closure. */
const OWNER = Symbol('coding-runner')

export function ensureCodingTicker() {
  if (g.__codingTimerOwner === OWNER && g.__codingTimer) return
  if (g.__codingTimer) clearInterval(g.__codingTimer)
  g.__codingTimerOwner = OWNER
  g.__codingTimer = setInterval(() => void codingTick(), 4000)
  g.__codingTimer.unref?.()
}

export async function codingTick() {
  if (g.__codingTicking) return
  g.__codingTicking = true
  try {
    // The worktree folder on a removable drive: unplugged → paused by itself, plugged back → resumed.
    await import('@/lib/pause').then((m) => m.watchDrive()).catch(() => {})
    // What is «Dọn được ngay» on disk (done work, old logs…): cleaned by itself now and then (Settings → Dung lượng).
    await import('@/lib/storage').then((m) => m.tickAutoClean()).catch(() => {})
    await reap()
    // «Trao đổi» turns finished.
    const { reapDiscuss } = await import('./discuss')
    await reapDiscuss().catch(() => {})
    // Documents reviewed by the Code review module: a finished round's findings go to the document's agent.
    await pollDocReviews(
      (taskId, text) => talkToAgent(taskId, text),
      async (taskId) => {
        const t = getTaskRow(taskId)
        const f = t ? getFeature(t.featureId) : undefined
        return t && f?.folder ? fs.readFile(docPath(f, t), 'utf8') : ''
      },
    )
    // Teammates' answers to this machine's agent questions (their status files): the agent carries on with them.
    await takeMateAnswers().catch(() => {})
    // …and what they pressed on this machine's step Testing.
    await takeMateRequests().catch((err) => console.error('[coding] mate requests', err))
    // What waits for an agent (refused earlier: too many agents running) starts as soon as one is free.
    await drainQueue()
    // Change-request items for code tasks held until the task's documents are approved again.
    await releaseHeldItems().catch(() => {})
    // What changed up the chain (documents approved anew, master synced) goes down to the tasks made from it.
    const { tickChains } = await import('./chain')
    await tickChains(listFeatures('active'))
    // Confluence pages the work reads (BE TDD, contracts…) edited since they were saved: taken in, a change request opened.
    const { tickRefWatch } = await import('./ref-watch')
    tickRefWatch()
    // An SDK task's branch released (Release SDK): the app tasks going with it are told to pin that version.
    const { tickSdkReleases } = await import('./sdk-pin')
    await tickSdkReleases()
    // The Jira breakdown changed outside this module (issues created / edited on the Task board): teammates read it
    // from this member's team file, written again now.
    const { planSignature } = await import('./plan-rows')
    const sigs = (g.__planSigs ??= new Map<number, string>())
    for (const f of listFeatures('active')) {
      if (!f.folder) continue
      // …and when a document is published (teammates who take it over compare with that version).
      const pubs = listTasks(f.id)
        .filter((t) => t.mode === 'doc' && t.publish?.hash)
        .map((t) => `${t.id}:${t.publish!.hash}:${t.publish!.version}`)
        .join(',')
      const sig = `${planSignature(parseSteps(f.steps))}|${pubs}`
      if (sig === '|' || sigs.get(f.id) === sig) continue
      sigs.set(f.id, sig)
      await refreshStatus(f.id).catch(() => {})
    }
    await tickPrComments()
  } catch (err) {
    console.error('[coding] tick', err)
  } finally {
    g.__codingTicking = false
  }
}

type Started = { ok: boolean; message: string; needsBranch?: boolean; queued?: boolean }

/** A self-review waiting in line (the agent limit was reached): the queue drain starts it as a review, not a turn. */
const REVIEW_MARK = '[[tự review]]'
/**
 * Where the task stood before a turn that changes no code (rewrites its cases, suggests on review points, answers
 * points kept as they are; basis.casesPrev): it
 * goes back there after — not to «ready» (code to approve). Retried after a failure: the state before the first try.
 */
function casesPrevFor(task: { state: string; basis: string | null }, asks: string[]): string {
  const said = asks.filter((b) => b.trim() && b !== REVIEW_MARK)
  if (!said.length || !said.every(isNoCodeAsk)) return ''
  return task.state === 'running' || task.state === 'failed' ? casesPrevOf(task.basis) : task.state
}

/** What a turn said of the points it was given over the earlier ones; a fixed Code review point needs nothing more. */
function mergeReplies(old: AgentResult['replies'], now: AgentResult['replies']): AgentResult['replies'] {
  const given = new Set(now.map((r) => r.commentId))
  return [...now, ...old.filter((r) => !given.has(r.commentId) && !(r.commentId < 0 && r.action === 'fixed'))]
}

/** The new test description over the old one: none given keeps the old; asked about single cases only, its names and words are added to it. */
function mergeGuide(old: AgentResult['testGuide'], now: AgentResult['testGuide'], asks: string[]): AgentResult['testGuide'] {
  if (!now || !old) return now ?? old
  if (!asks.length || !asks.every((b) => b.startsWith(`${CASES_ONLY_TAG} Case «`) || b.startsWith(TOOL_ASK_HEAD))) return now
  const name = (s: string) => s.trim().toLowerCase()
  return {
    about: now.about || old.about,
    data: [...old.data.map((d) => now.data.find((x) => name(x.name) === name(d.name)) ?? d), ...now.data.filter((x) => !old.data.some((d) => name(d.name) === name(x.name)))],
    terms: [...old.terms.map((d) => now.terms.find((x) => name(x.term) === name(d.term)) ?? d), ...now.terms.filter((x) => !old.terms.some((d) => name(d.term) === name(x.term)))],
  }
}

/**
 * Why no agent may run on this task from this machine now ('' = it may): this member left the work (until «Vào
 * lại»), the task was given back to its owner (or the owner took it back), or a teammate took this machine's task
 * over, or the code is stopped while the documents change (not for a read-only talk: `talkOnly`). Every start of an
 * agent turn, self-review or talk checks it — so a change to the work does not wake it.
 */
export async function agentBlocked(taskId: number, talkOnly = false): Promise<string> {
  const task = getTaskRow(taskId)
  const feature = task ? getFeature(task.featureId) : undefined
  if (!task || !feature) return ''
  if (parseSteps(feature.steps).left) return 'Bạn đã rời việc này — bấm «Vào lại» trên trang việc rồi mới chạy agent.'
  // Given back to its owner (or the owner took it back): two machines must not both run it.
  if (task.fromTeam && (await yieldReclaimed(task.id).catch(() => false))) void refreshStatus(task.featureId).catch(() => {})
  const back = task.fromTeam ? handedBackOf(getTaskRow(taskId)?.basis) : undefined
  if (back) return `Task này đã trả lại cho ${back.to} — bấm «Nhận lại» nếu cần làm tiếp ở máy này.`
  // A teammate took this machine's task over (after it was last taken back here): theirs until taken back.
  const holder = task.fromTeam ? '' : await heldByMate(task.id).catch(() => '')
  if (holder) return `${holder} đã nhận làm tiếp task này — bấm «Nhận về làm tiếp» trong task nếu bạn làm tiếp ở máy này.`
  if (!talkOnly && isCoding(task)) return codeStopped(feature.folder)
  return ''
}

/** Marks a teammate's answer sent to this machine's agent (see takeMateAnswers). */
const MATE_ANSWER_TAG = '[Trả lời từ '

/**
 * Teammates answer this machine's agent questions from theirs (equal rights): each answer for a task still asking
 * that same question goes to its agent once. Reads the local status files only; at most every 30 s.
 */
async function takeMateAnswers() {
  const now = Date.now()
  if (now - (g.__mateAnswersAt ?? 0) < 30_000) return
  g.__mateAnswersAt = now
  const me = memberSlug(getCodingConfig().member)
  if (!me) return
  const { askAtOf } = await import('./team')
  for (const f of listFeatures('active')) {
    if (!f.folder) continue
    for (const m of await readTeam(f.folder).catch(() => []))
      for (const a of m.mateAnswers ?? []) {
        if (a.member !== me) continue
        const t = getTaskRow(a.taskId)
        if (!t || t.featureId !== f.id) continue
        let basis: { mateAnswered?: string[] } = {}
        try {
          basis = JSON.parse(t.basis || '{}')
        } catch {}
        const key = `${m.member}@${a.at}`
        if (basis.mateAnswered?.includes(key)) continue
        patchBasis(t.id, { mateAnswered: [...(basis.mateAnswered ?? []), key].slice(-50) })
        // Answered a question the agent no longer asks: kept in the talk for the user to read, not run.
        if (t.state !== 'question' || askAtOf(t.id) !== a.askAt) {
          insertMessage({ taskId: t.id, role: 'app', body: `${m.member} đã trả lời câu hỏi trước của agent (không chạy vì agent đã sang bước khác): ${a.text}`, state: 'done' })
          continue
        }
        await talkToAgent(t.id, `${MATE_ANSWER_TAG}${m.member}] ${a.text}\n\n(${m.member} cùng làm việc này, trả lời thay từ máy họ — coi như câu trả lời của người dùng.)`).catch(() => null)
      }
  }
}

/**
 * The user's message to the task's agent (or none: start / continue). While
 * the agent is busy the message waits and goes with the next turn. The first
 * turn creates the branch and its worktree — only once the user confirmed
 * that (`branchConfirmed`).
 */
export async function talkToAgent(taskId: number, text: string, branchConfirmed = false): Promise<Started> {
  const task = getTaskRow(taskId)
  if (!task) return { ok: false, message: 'Không thấy task.' }
  const blocked = await agentBlocked(task.id)
  if (blocked) return { ok: false, message: blocked }
  const owner = getFeature(task.featureId)
  const investigating = owner ? !['code', 'resolve', 'sync'].includes(modeOf(task, owner)) : false
  // A layout sketch for a mockup task reads the code only: no branch, no worktree of its own yet.
  const sketching = Boolean(task.uiMockup && text.startsWith(SKETCH_TAG))
  if (!investigating && !sketching && !(task.worktree && (await folderExists(task.worktree)))) {
    if (!branchConfirmed) return { ok: false, needsBranch: true, message: 'Cần xác nhận tạo nhánh và worktree trước khi agent chạy.' }
    // The user's rule: the previous chunk is PR'd into the feature branch and merged before a new task branch is cut.
    // A branch that exists already (a teammate's, pushed) is not cut here: the agent carries on from its code.
    const repoPath = getRepo(task.repoId)?.localPath
    const cut = !repoPath || !task.branch || (await branchWhere(repoPath, task.branch).catch(() => 'new' as const)) === 'new'
    const waiting = task.uiMockup || task.mode === 'resolve' || task.mode === 'sync' || !cut ? [] : await unmergedTasks(task.featureId, task.id)
    if (waiting.length) {
      return { ok: false, message: `Chưa tách nhánh mới được: ${waiting.map((w) => `${w.jiraKey || w.title} (${w.label})`).join(', ')}. Task trước phải PR vào nhánh feature, review ok và merge xong.` }
    }
  }
  let body = text.trim()
  // A reply to the talk about one part of a document: sent into that part's light session (minutes faster than
  // the whole document's session). "Chung:" in front keeps it in the document's session.
  let routed = ''
  if (owner && (modeOf(task, owner) === 'doc' || modeOf(task, owner) === 'analyze') && body) {
    const general = /^chung\s*:\s*/i.exec(body)
    if (general) body = body.slice(general[0].length).trim()
    else {
      const on = partTalkOf(taskId, body)
      if (on) {
        routed = on.title
        // The talk it carries on goes to the agent word for word (sectionPrompt); about points, it may fix them where they are felt.
        body = sectionMessage(on.title, `${continueMark(on.ids)}\n${body}`, [], on.ids.length > 0 || 'chat')
      }
    }
  }
  const via = routed ? `Gửi vào trao đổi của phần «${routed}» (nối tiếp câu bạn vừa hỏi về phần đó) — phần khác mà tin này nói tới cũng được sửa. Muốn agent đọc lại cả tài liệu thì bắt đầu tin bằng "Chung:".` : ''
  if (listMessages(taskId).some((m) => (m.role === 'agent' || m.role === 'review') && m.state === 'running') || preparing.has(taskId)) {
    // Branch confirmed while the agent is on something that needs none (a sketch): the first coding turn waits in line.
    if (!body && branchConfirmed && !task.worktree) {
      insertMessage({ taskId, role: 'user', body: 'Bắt đầu (đã xác nhận tạo nhánh).', state: 'queued' })
      return { ok: true, queued: true, message: 'Agent đang làm việc khác (vd vẽ phác thảo) — tạo nhánh và bắt đầu sẽ tự chạy ngay khi xong.' }
    }
    if (!body) return { ok: false, message: 'Agent đang chạy rồi.' }
    if (alreadyAsked(taskId, body)) return { ok: true, queued: true, message: ASKED }
    insertMessage({ taskId, role: 'user', body, state: 'queued' })
    return { ok: true, queued: true, message: via || 'Agent đang làm — tin nhắn sẽ được đọc khi xong bước hiện tại.' }
  }
  // Waiting in line (every agent busy): the same words are not queued twice.
  if (body && alreadyAsked(taskId, body)) return { ok: true, queued: true, message: ASKED }
  if (body) insertMessage({ taskId, role: 'user', body, state: 'queued' })
  const r = await startTurn(taskId)
  return via && r.ok ? { ...r, message: via } : r
}

/**
 * The part a message typed in the task's chat follows up on: the user's last word was about one part of the
 * document (a question or a change on it, or on its reviewer points — `ids`), and the agent's answer to it — if it
 * is in — is the last thing said. Not when the message names another part, or after the document's own session spoke since.
 */
function partTalkOf(taskId: number, text: string): { title: string; ids: string[] } | null {
  if (text.startsWith('[')) return null
  const msgs = listMessages(taskId).filter((m) => m.state !== 'cancelled' && m.role !== 'app' && !(m.role === 'user' && (m.body === REVIEW_MARK || !m.body.trim())))
  const u = msgs.map((m) => m.role === 'user').lastIndexOf(true)
  const sec = u >= 0 ? parseSectionMessage(msgs[u]!.body) : null
  // An undo the user did is not a talk to follow up.
  if (!sec || sec.text.startsWith('[Hoàn tác]')) return null
  // An hour on, it is a new subject.
  if (Date.now() / 1000 - msgs[u]!.createdAt > 3600) return null
  const after = msgs.slice(u + 1)
  // The document's session (or a review) spoke after: the user answers that, not the part.
  if (after.some((m) => m.role === 'review' || (m.role === 'agent' && !m.logPath.endsWith(`${SECTION_LOG}.jsonl`) && m.state !== 'running'))) return null
  // Another part named: not a follow-up on this one.
  const named = [...text.matchAll(/«([^»]+)»/g)].map((x) => x[1]!.trim())
  if (named.some((n) => n !== sec.title)) return null
  return { title: sec.title, ids: pointIdsOf(sec.text) }
}

const ASKED = 'Đã gửi việc này rồi — agent đang làm hoặc sẽ đọc khi xong bước hiện tại.'

/**
 * The same words are waiting in line already, or are what the running turn answers: a second click on a button
 * («Làm theo đề xuất», «Nhờ sửa»…) while the agent works — not queued again, which would run the same job twice.
 */
function alreadyAsked(taskId: number, body: string): boolean {
  const msgs = listMessages(taskId).filter((m) => m.state !== 'cancelled')
  if (msgs.some((m) => m.role === 'user' && m.state === 'queued' && m.body === body)) return true
  const run = msgs.findIndex((m) => (m.role === 'agent' || m.role === 'review') && m.state === 'running')
  return run > 0 && msgs.slice(0, run).findLast((m) => m.role === 'user')?.body === body
}

async function startTurn(taskId: number, extra = ''): Promise<Started> {
  // One turn per task. Checked and claimed before anything awaits: a message sent while the queue
  // drains (or two clicks) would otherwise both pass and start two agents on the same session — the
  // second with nothing to read, rewriting the whole document on a bare "continue".
  if (preparing.has(taskId) || listMessages(taskId).some((m) => (m.role === 'agent' || m.role === 'review') && m.state === 'running')) {
    if (extra && alreadyAsked(taskId, extra)) return { ok: true, message: ASKED }
    if (extra) insertMessage({ taskId, role: 'user', body: extra, state: 'queued' })
    return { ok: true, message: 'Agent đang làm — tin nhắn sẽ được đọc khi xong bước hiện tại.' }
  }
  preparing.add(taskId)
  try {
    return await startTurnClaimed(taskId, extra)
  } finally {
    // Kept while the turn is set up in the background; released here when it did not start.
    if (!listMessages(taskId).some((m) => m.role === 'agent' && m.state === 'running')) preparing.delete(taskId)
  }
}

/** Does this turn of a change's agent (re)write its items? The first scan, an ask to update them, the answer to its own question. The rest is talk. */
function writesItems(before: MessageRow[], asks: string[]): boolean {
  const last = before.findLast((m) => m.role === 'agent' && m.state === 'done')
  if (!last || asks.some((b) => b.startsWith(UPDATE_ITEMS_TAG))) return true
  try {
    return parseAgentResult(JSON.parse(last.result || 'null'))?.status === 'question'
  } catch {
    return false
  }
}

/** A scan of a change request, while another one of the same work is being scanned (or talked over). */
function changeWaits(task: { id: number; featureId: number; mode: string }, extra = ''): boolean {
  if (task.mode !== 'change' || !writesItems(listMessages(task.id), [extra, ...queuedMessages(task.id).map((q) => q.body)])) return false
  return listTasks(task.featureId).some((t) => t.mode === 'change' && t.id !== task.id && (preparing.has(t.id) || listMessages(t.id).some((m) => m.role === 'agent' && m.state === 'running')))
}

async function startTurnClaimed(taskId: number, extra: string): Promise<Started> {
  const task = getTaskRow(taskId)
  const feature = task ? getFeature(task.featureId) : undefined
  if (!task || !feature) return { ok: false, message: 'Không thấy task.' }
  // Every way a turn starts (a click, the queue, a change up the chain…) passes here.
  const blocked = await agentBlocked(task.id)
  if (blocked) return { ok: false, message: blocked }
  const cfg = getCodingConfig()
  const scope = taskScope(task, feature)
  const repo = scope.repo
  if (!repo) return { ok: false, message: 'Repo của task không còn trong Cấu hình Code review.' }
  if (!cfg.member) return { ok: false, message: 'Chưa đặt tên member trong Cấu hình Coding.' }
  if (cfg.maxCostUsd > 0 && featureCost(feature.id) >= cfg.maxCostUsd) return { ok: false, message: `Việc này đã dùng hết giới hạn $${cfg.maxCostUsd} — tăng giới hạn trong Cấu hình nếu muốn chạy tiếp.` }
  // The app paused: the turn waits in line like a full queue, and starts on «Chạy lại».
  if (isPaused()) {
    const waiting = queuedMessages(taskId).filter((q) => q.body !== REVIEW_MARK)
    if (extra || !waiting.length) insertMessage({ taskId, role: 'user', body: extra, state: 'queued' })
    return { ok: true, queued: true, message: PAUSED_MSG }
  }
  // This task's own claim is in `preparing`: count the others.
  if (runningAgents().length + preparing.size - 1 >= Math.max(1, cfg.concurrency)) {
    // Full: wait in line instead of refusing — it starts by itself when an agent is free (drainQueue).
    const waiting = queuedMessages(taskId).filter((q) => q.body !== REVIEW_MARK)
    if (extra || !waiting.length) insertMessage({ taskId, role: 'user', body: extra, state: 'queued' })
    const ahead = tasksWithQueue().indexOf(taskId)
    return { ok: true, queued: true, message: `Đang chạy đủ ${cfg.concurrency} agent — đã xếp hàng${ahead > 0 ? ` (thứ ${ahead + 1})` : ''}, tự chạy khi có agent rảnh.` }
  }
  // Change requests of one work are scanned one after the other: the later one reads what the earlier ones found.
  if (changeWaits(task, extra)) {
    if (extra || !queuedMessages(taskId).length) insertMessage({ taskId, role: 'user', body: extra, state: 'queued' })
    return { ok: true, queued: true, message: 'Đang phân tích một CR khác của việc này — CR này chạy ngay sau đó để đối chiếu, bỏ phần trùng.' }
  }
  const claude = await checkClaude()
  if (!claude.ok) return { ok: false, message: claude.problem }

  // A turn of the agent supersedes a self-review that was waiting in line.
  for (const q of queuedMessages(taskId).filter((x) => x.body === REVIEW_MARK)) updateMessage(q.id, { state: 'done' })
  const queued = queuedMessages(taskId)
  const replyId = insertMessage({ taskId, role: 'agent', state: 'running', bootAt: await bootTime() })
  for (const q of queued) updateMessage(q.id, { state: 'done' })
  if (task.uiMockup && [extra, ...queued.map((q) => q.body)].some((b) => b.startsWith(SKETCH_TAG))) patchBasis(taskId, { sketchPrev: task.state })
  const casesPrev = casesPrevFor(task, [extra, ...queued.map((q) => q.body)])
  if (casesPrev || casesPrevOf(task.basis)) patchBasis(taskId, { casesPrev })
  patchTask(taskId, { state: 'running' })

  // Worktrees + spawn after the response: a first fetch / checkout can take minutes.
  void (async () => {
    try {
      const sketchAsk = task.uiMockup ? (extra.startsWith(SKETCH_TAG) ? extra : queued.length > 0 && queued.every((q) => q.body.startsWith(SKETCH_TAG)) ? queued.map((q) => q.body).join('\n\n') : '') : ''
      const mode = sketchAsk ? 'investigate' : modeOf(task, feature)
      const readOnly = mode !== 'code' && mode !== 'resolve' && mode !== 'sync'
      const addDirs = [feature.folder, KIT].filter(Boolean)
      let peerText = ''
      let compareNote = ''
      let workdir: string
      const others: Array<{ name: string; dir: string; base: string }> = []
      let resolveText = ''
      if (mode === 'sync') {
        // A detached worktree of its own at the sha the branch had: the app rebases / merges there, the agent settles.
        const { syncBasisOf, prepareSync } = await import('./sync')
        const sb = syncBasisOf(task.basis)
        if (!sb) throw new Error('Task đồng bộ thiếu thông tin nhánh.')
        const { ensureSyncWorktree } = await import('./git')
        workdir = await ensureSyncWorktree(repo.localPath, cfg.worktreeRoot, `sync_${sb.target.replace(/[^A-Za-z0-9._-]+/g, '_')}_${repo.id.slice(0, 8)}`, sb.startSha)
        resolveText = await prepareSync({ ...task, worktree: workdir }, workdir)
      } else if (mode === 'resolve') {
        // Cut from the work's branch, the environment merged in and left uncommitted: the agent settles the conflicts.
        // The repos share resolve branch names (same work, same environment): the folder names the repo too.
        workdir = await ensureWorktree(repo.localPath, cfg.worktreeRoot, `${task.branch.replace(/[^A-Za-z0-9._-]+/g, '_')}_${repo.id.slice(0, 8)}`, task.branch, scope.base, taskPrefixesOf(cfg, repo.id))
        const { prepareResolve } = await import('./resolve')
        resolveText = await prepareResolve(task, workdir, scope.base, scope.target, taskPrefixesOf(cfg, repo.id))
      } else if (mode === 'code') {
        workdir = await ensureWorktree(repo.localPath, cfg.worktreeRoot, task.branch.replace(/[^A-Za-z0-9._-]+/g, '_'), task.branch, scope.base, taskPrefixesOf(cfg, repo.id))
        await prepareWorktree(taskId, workdir, cfg.repoTests[repo.id]?.setup ?? '', xcodeEnv(cfg, repo.id))
        const peer = await peerApps(feature, task).catch(() => ({ text: '', dirs: [] as string[] }))
        addDirs.push(...peer.dirs)
        // A hand test's log the message points at: read whole, not only the excerpt in the message.
        const { logDirsIn } = await import('./test-logs')
        addDirs.push(...logDirsIn(queued.map((q) => q.body).join('\n')))
        // Tasks it goes with (SDK ⇄ app, not merged yet): their worktrees are read for the other side of the change.
        if (!task.uiMockup) {
          const { pairedTasks } = await import('./deps')
          for (const p of pairedTasks(feature.id, task.id)) if (p.worktree && (await folderExists(p.worktree)) && !addDirs.includes(p.worktree)) addDirs.push(p.worktree)
          if (!casesPrev) await autoEmbedSdk(taskId, workdir).catch(() => null)
        }
        peerText = peer.text
        // The mainline beside the task (made from the task page): to tell a bug already there from one of this branch.
        const cmp = compareDirOf(workdir, syncOf(cfg, repo.id).from)
        if (await folderExists(cmp)) {
          addDirs.push(cmp)
          compareNote = `Worktree so sánh: \`${cmp}\` — bản origin/${syncOf(cfg, repo.id).from} (detached), app tạo để biết lỗi có sẵn từ ${syncOf(cfg, repo.id).from} hay do nhánh này. Được đặt test / mock tạm ở đó để chạy cùng test, gỡ hết trước khi xong lượt; không commit ở đó.`
        }
        // UI already coded and approved in the app's mockup task: taken over, not written again.
        if (!task.uiMockup) {
          const { mockupNote } = await import('./mockup-code')
          const note = await mockupNote(toTask(task)).catch(() => '')
          if (note) peerText = [peerText, note].filter(Boolean).join('\n\n')
        }
      } else {
        // Read-only: the branches as they are on origin now, nothing created.
        // An impact scan reads master as it is now; everything else reads the work's parent branch.
        // A scan after syncing (ranges): the work's branch as it is now, in every repo synced; before syncing: master as it is now.
        const ranges = impactRanges(task.basis)
        workdir = await ensureDetachedWorktree(repo.localPath, cfg.worktreeRoot, `${mode}_${task.id}_${repo.id}`, mode === 'impact' ? (ranges ? scope.base : syncOf(cfg, repo.id).from) : scope.base)
        if (mode === 'impact' && ranges)
          for (const fr of featureRepos(feature)) {
            const r = getRepo(fr.repoId)
            if (!r || r.id === repo.id || !ranges[r.id]) continue
            const dir = await ensureDetachedWorktree(r.localPath, cfg.worktreeRoot, `${mode}_${task.id}_${r.id}`, fr.baseRef)
            others.push({ name: r.name, dir, base: fr.baseRef })
            addDirs.push(dir)
          }
        // The agent's git runs only in its own folder: each repo's new code read by the app, written where it may Read.
        if (mode === 'impact' && ranges) {
          const pd = impactPatchDir(cfg.worktreeRoot, task.id)
          await fs.mkdir(pd, { recursive: true })
          for (const fr of featureRepos(feature)) {
            const rg = ranges[fr.repoId]
            const r = getRepo(fr.repoId)
            if (!rg || !r) continue
            await fs.writeFile(path.join(pd, `${fr.repoId}.diff`), await rangePatch(r.localPath, rg.from, rg.to).catch((err) => `(app không đọc được diff: ${gitSays(err)})`))
          }
          addDirs.push(pd)
        }
        if (mode === 'doc') for (const t of isSpec(task) ? specTemplates() : templatesFor(feature, repo.id)) for (const f of t.files) if (!addDirs.includes(path.dirname(f.path))) addDirs.push(path.dirname(f.path))
        // A TDD reads the other repos of the work too (SDK ⇄ app): what it would ask them is often answered in their code.
        if (mode === 'doc' && !isSpec(task))
          for (const fr of featureRepos(feature)) {
            const r = getRepo(fr.repoId)
            if (!r || r.id === repo.id) continue
            const dir = await ensureDetachedWorktree(r.localPath, cfg.worktreeRoot, `${mode}_${task.id}_${r.id}`, fr.baseRef).catch(() => '')
            if (!dir) continue
            others.push({ name: r.name, dir, base: fr.baseRef })
            addDirs.push(dir)
          }
        if (mode === 'analyze' || mode === 'lessons' || mode === 'plan' || mode === 'change' || feature.kind === 'request') {
          // Every repo of the work, and the reference clones, readable side by side.
          for (const fr of featureRepos(feature)) {
            const r = getRepo(fr.repoId)
            if (!r || r.id === repo.id) continue
            const dir = await ensureDetachedWorktree(r.localPath, cfg.worktreeRoot, `${mode}_${task.id}_${r.id}`, fr.baseRef)
            others.push({ name: r.name, dir, base: fr.baseRef })
            addDirs.push(dir)
          }
          for (const id of featureRefRepos(feature)) {
            const rr = cfg.refRepos.find((x) => x.id === id)
            if (rr?.path && (await folderExists(rr.path))) addDirs.push(rr.path)
          }
          for (const t of templatesFor(feature)) for (const f of t.files) if (!addDirs.includes(path.dirname(f.path))) addDirs.push(path.dirname(f.path))
        }
      }
      // A sketch reads a throwaway copy: the mockup task's own worktree (its branch) is made only when it codes.
      if (workdir !== task.worktree && !sketchAsk) patchTask(taskId, { worktree: workdir })

      const reviewCfg = getReviewConfig()
      const accountGone = Boolean(reviewCfg.claudeAccount) && !findAccount(reviewCfg.claudeAccount)
      // Feedback on parts of a document: a fresh, light session that rewrites only those parts — not the
      // long analysis session resumed (minutes and dollars to change a line).
      // Fixing a document after its self-review: the same light way, only the parts it changes.
      // …and following a change up the chain ([Đầu vào đổi]): the diff to apply, not the whole document rewritten.
      // …and a rule applied over the whole document. Part asks queued beside them ride along in the same light turn.
      const fixAsk =
        mode === 'doc'
          ? isLightAsk(extra)
            ? extra
            : !extra && queued.some((q) => isLightAsk(q.body)) && queued.every((q) => isLightAsk(q.body) || parseSectionMessage(q.body))
              ? queued.map((q) => q.body).join('\n\n')
              : ''
          : ''
      const manualAsk = mode === 'analyze' || mode === 'doc' ? (extra.startsWith(MANUAL_TAG) ? extra : queued.length > 0 && queued.every((q) => q.body.startsWith(MANUAL_TAG)) ? queued.map((q) => q.body).join('\n\n') : '') : ''
      const sectionTurn = Boolean(fixAsk) || Boolean(manualAsk) || (!extra && (mode === 'analyze' || mode === 'doc') && queued.length > 0 && queued.every((q) => parseSectionMessage(q.body)))
      // A UI mockup task works screen by screen: a new screen starts a fresh session (the shared rules, the
      // chosen sketch and the other screens' decisions come in its prompt) instead of resuming one that grew
      // with every screen before — each turn re-reads the whole history.
      const askScreen = task.uiMockup && !sketchAsk ? mockupScreenOf([extra, ...queued.map((q) => q.body)]) : ''
      const prevScreen = (() => {
        try {
          return (JSON.parse(task.basis || '{}') as { sessionScreen?: string }).sessionScreen ?? ''
        } catch {
          return ''
        }
      })()
      const newScreen = Boolean(askScreen && askScreen !== prevScreen)
      if (askScreen) patchBasis(taskId, { sessionScreen: askScreen })
      // The session grew too big to carry on cheaply: a fresh one, handed the talk so far (point 3 of the cost fix).
      const tooBig = !sectionTurn && !newScreen && Boolean(task.sessionId) && (await sessionTokens(task)) > SESSION_TOKEN_LIMIT
      const resume = sectionTurn || newScreen || tooBig ? '' : task.sessionId
      // Any fresh session on a task with talk behind it (too big, taken back from a teammate, the old one lost) gets that talk.
      const handover = !resume && !sectionTurn && !newScreen && !sketchAsk ? recentTalkText(task.id, 20, '## Bàn giao từ phiên trước (app mở phiên mới — đây là trao đổi với người dùng ở các lượt trước, đã chốt ở đó; đừng làm ngược)') : ''
      const rules = task.uiMockup && !sketchAsk ? [mockupRulesText(feature.id, task.id, task.repoId), await heldText(feature.folder)].filter(Boolean).join('\n\n') : mode === 'code' && !sketchAsk ? await heldText(feature.folder) : ''
      const prompt = sketchAsk
        ? await sketchPrompt(task, feature, repo.name, sketchAsk)
        : manualAsk
        ? await manualReviewPrompt(task, feature, mode, manualAsk)
        : fixAsk
        ? await reviewFixPrompt(task, feature, fixAsk)
        : sectionTurn
        ? await sectionPrompt(task, feature, mode, queued)
        : resume && !(mode === 'sync' && resolveText)
          ? `${followUpPrompt(queued, extra, readOnly)}${mode === 'doc' ? `\n${DOC_OUTPUT_RULE}` : ''}${feature.kind === 'request' ? `\n${replyLangLine(feature)}` : ''}${mode === 'resolve' || mode === 'sync' ? '\n`resolutions`: một mục cho mỗi file bạn xử lý ở lượt này (file conflict, hoặc file sửa thêm với state `extra`) — conflict gì, gộp ra sao, chỗ người duyệt nên xem kỹ. `impact`: kết luận resolve có đổi hành vi so với từng phía không (viết lại đầy đủ mỗi lượt).' : ''}${mode === 'code' && testCommand(cfg, workdir, task.repoId).includes('-destination') ? `\n${SIM_RULE} Lệnh test: \`${testCommand(cfg, workdir, task.repoId)}\`` : ''}${rules ? `\n${rules}` : ''}${compareNote ? `\n${compareNote}` : ''}`
          : resolveText
          ? `${resolveText}${extra ? `\n\n${extra}` : ''}${queued.some((q) => q.body.trim()) ? `\n\nNgười dùng nhắn:\n"""\n${queued.map((q) => q.body.trim()).filter(Boolean).join('\n\n')}\n"""` : ''}`
          : `${await firstPrompt(task, feature, cfg, workdir, queued, mode, repo.name, scope.base, others)}${peerText ? `\n\n${peerText}` : ''}${compareNote ? `\n\n${compareNote}` : ''}${rules ? `\n${rules}` : ''}${handover ? `\n\n${handover}` : ''}${extra ? `\n\n${extra}` : ''}`

      // How the user wants documents written (learnt from their own edits): every document turn reads it.
      const lessons = !sketchAsk && (mode === 'doc' || mode === 'analyze') ? await docLessonsText(mode === 'analyze' ? 'analysis' : isSpec(task) ? 'spec' : 'tdd').catch(() => '') : ''
      const otherText = mode === 'change' && writesItems(listMessages(taskId).filter((m) => m.id < replyId), [extra, ...queued.map((q) => q.body)]) ? await otherChanges(feature, taskId) : ''
      const fullPrompt = `${prompt}${lessons}${otherText}`
      await fs.mkdir(LOG_DIR, { recursive: true })
      const logPath = path.join(LOG_DIR, `t${taskId}-m${replyId}${sketchAsk ? SKETCH_LOG : sectionTurn ? SECTION_LOG : ''}.jsonl`)
      await fs.writeFile(logPath, '')
      await fs.rm(`${logPath}.status`, { force: true })
      const args = [
        '-p',
        fullPrompt,
        ...(resume && !sketchAsk ? ['--resume', resume] : []),
        '--output-format',
        'stream-json',
        '--verbose',
        '--json-schema',
        JSON.stringify(sketchAsk ? SKETCH_SCHEMA : manualAsk ? MANUAL_SCHEMA : sectionTurn ? SECTION_SCHEMA : mode === 'analyze' ? ANALYZE_SCHEMA : mode === 'investigate' ? (feature.kind === 'request' ? REQUEST_SCHEMA : INVESTIGATE_SCHEMA) : mode === 'doc' ? DOC_SCHEMA : mode === 'lessons' ? LESSONS_SCHEMA : mode === 'plan' ? PLAN_SCHEMA : mode === 'impact' ? IMPACT_SCHEMA : mode === 'change' ? CHANGE_SCHEMA : mode === 'resolve' || mode === 'sync' ? RESOLVE_SCHEMA : AGENT_SCHEMA),
        '--allowedTools',
        (readOnly ? INVESTIGATE_ALLOWED_TOOLS : AGENT_ALLOWED_TOOLS).join(','),
        '--disallowedTools',
        (readOnly ? INVESTIGATE_DISALLOWED_TOOLS : AGENT_DISALLOWED_TOOLS).join(','),
        ...AGENT_FLAGS,
        ...pickArgs(cfg, sketchAsk ? 'sketch' : stageOf(mode, task.uiMockup, sectionTurn)),
        ...addDirs.flatMap((d) => ['--add-dir', d]),
      ]
      const child = spawn(process.execPath, [SUPERVISOR, logPath, `${logPath}.status`, claude.bin, ...args], {
        cwd: workdir,
        detached: true,
        stdio: 'ignore',
        // The repo's own Xcode (DEVELOPER_DIR): xcodebuild / xcrun the agent runs pick it.
        // A build may run past Bash's 10-minute cap: the agent waits on the command itself, not on a guessed `sleep`.
        env: { ...withAccount(agentEnv(process.env), accountGone ? '' : runAccount()), ...xcodeEnv(cfg, repo.id), BASH_MAX_TIMEOUT_MS: '3600000' },
      })
      child.unref()
      updateMessage(replyId, { pid: child.pid ?? 0, logPath, workdir })
    } catch (err) {
      finishMessage(replyId, 'failed', { message: `Không chuẩn bị được: ${gitSays(err)}` })
      patchTask(taskId, { state: 'failed' })
    } finally {
      preparing.delete(taskId)
    }
  })()
  return { ok: true, message: 'Agent bắt đầu làm.' }
}

/**
 * Feedback queued while the agent limit was reached (or while the task's agent
 * was busy) starts by itself when there is room — nobody has to come back and
 * press "viết tiếp". A code task whose branch was never confirmed waits for the user.
 */
async function drainQueue() {
  // Paused (the machine is about to sleep / shut down): what waits keeps waiting until «Chạy lại».
  if (isPaused()) return
  const cfg = getCodingConfig()
  for (const id of tasksWithQueue()) {
    if (runningAgents().length + preparing.size >= Math.max(1, cfg.concurrency)) return
    if (preparing.has(id) || listMessages(id).some((m) => (m.role === 'agent' || m.role === 'review') && m.state === 'running')) continue
    const task = getTaskRow(id)
    const feature = task ? getFeature(task.featureId) : undefined
    if (!task || !feature || feature.status === 'released') continue
    // Left the work / given back / held by a teammate: waits there (it runs once back), the rest of the queue goes on.
    if (await agentBlocked(id)) continue
    if (changeWaits(task)) continue
    const q = queuedMessages(id)
    if (modeOf(task, feature) === 'code' && !(task.uiMockup && q.length && q.every((m) => m.body.startsWith(SKETCH_TAG))) && !(task.worktree && (await folderExists(task.worktree)))) continue
    if (q.length && q.every((m) => m.body === REVIEW_MARK)) {
      for (const m of q) updateMessage(m.id, { state: 'done' })
      const r = await startReview(id)
      if (!r.ok || r.queued) return
      continue
    }
    const r = await startTurn(id)
    if (!r.ok || r.queued) return
  }
}

/** What a task does: an investigation item's tasks investigate; otherwise the task's own mode. */
export function modeOf(task: { mode: string }, feature: { kind: string }): TaskMode {
  if (feature.kind === 'investigate' || feature.kind === 'request') return 'investigate'
  return isTaskMode(task.mode) ? task.mode : 'code'
}

/**
 * The TDD templates for the repos of this work (TDD iOS Lite, TDD SDK…): Code review's tied to these repos and
 * Coding's sample pages. The functional-description template (Cấu hình → mẫu mô tả chức năng, or an FRD tied to the
 * repo beside its TDD templates) is never one. A sample page tied to no repo counts only for a repo with no TDD template of its own — an
 * SDK sample given to an iOS TDD beside the iOS template mixes two layouts.
 */
export function templatesFor(feature: Parameters<typeof featureRepos>[0], onlyRepo = ''): DocTemplate[] {
  const cfg = getCodingConfig()
  const ids = new Set(onlyRepo ? [onlyRepo] : featureRepos(feature).map((r) => r.repoId))
  const all = getTemplates().filter((t) => t.id !== cfg.specTemplateId)
  // Code review ties every template of a repo to it (its FRD too): when some are named TDD, only those.
  const tiedAll = all.filter((t) => t.repoIds.some((id) => ids.has(id)))
  const tied = tiedAll.some((t) => /\btdd\b/i.test(t.name)) ? tiedAll.filter((t) => /\btdd\b/i.test(t.name)) : tiedAll
  const pages = cfg.templatePages.filter((p) => p.kind === 'tdd')
  const ownPages = pageTemplates(pages.filter((p) => p.repoId && ids.has(p.repoId)))
  const own = [...ownPages, ...tied]
  if (own.length) return own
  const shared = pageTemplates(pages.filter((p) => !p.repoId))
  return shared.length ? shared : all
}

/** The template the functional description (US–AC) follows, chosen in Coding's config. */
export function specTemplates(): DocTemplate[] {
  const cfg = getCodingConfig()
  const t = cfg.specTemplateId ? getTemplates().find((x) => x.id === cfg.specTemplateId) : undefined
  return [...(t ? [t] : []), ...pageTemplates(cfg.templatePages.filter((p) => p.kind === 'spec'))]
}

/**
 * The work's other documents as readers find them — their Confluence pages.
 * A published document points to these, never to the shared folder's files
 * (docs/…md, analysis, refs, mockups): those are this module's working files.
 */
/** A TDD and the TDDs of the work's other repos: one design seen from two sides, kept in step — never a question one of them answers. */
function peerDocLine(feature: Parameters<typeof featureRepos>[0], task: { repoId: string }, repoName: string): string {
  const names = featureRepos(feature).filter((r) => r.repoId !== task.repoId).map((r) => getRepo(r.repoId)?.name ?? '').filter(Boolean)
  if (!names.length) return ''
  return [
    `- TDD của repo khác trong việc này (cùng một thiết kế nhìn từ hai phía — phải KHỚP nhau): ${names.map((n) => `**${n}** \`${docFileFor(n)}\``).join(', ')} trong thư mục dùng chung; code của các repo đó ở danh sách repo (chỉ đọc).`,
    '  - Chỗ hai bên gặp nhau (API / hàm gọi qua lại, kiểu dữ liệu, mã lỗi và cách map lỗi, ai làm việc gì — refresh, retry, đăng xuất…, luồng / thread / actor, thứ tự sự kiện) ghi ĐÚNG như TDD + code của repo kia; repo nào sở hữu API thì bên đó quyết, bên dùng ghi theo.',
    `  - TRƯỚC khi ghi một câu hỏi / rủi ro về repo kia vào phần câu hỏi cần chốt: đọc TDD và code của repo đó. Đã có câu trả lời → ghi thành nội dung (dẫn "theo TDD <repo> mục …"), KHÔNG để thành câu hỏi. Chưa có → hỏi agent của TDD kia qua \`peer_asks\` (app tự chuyển, câu trả lời quay về trong lượt sau), KHÔNG ghi vào tài liệu. Phần câu hỏi cần chốt chỉ giữ điều PO / BE / khách phải quyết.`,
    `  - Thấy TDD kia ghi khác bạn ở chỗ hai bên gặp nhau: repo kia sở hữu điểm đó thì sửa TDD ${repoName} theo; bạn sở hữu thì nêu trong \`peer_asks\` để bên kia sửa.`,
  ].join('\n')
}

function docLinksLine(feature: Parameters<typeof featureRepos>[0] & { id: number }, task: { id: number }): string {
  const rows = listTasks(feature.id)
    .filter((t) => t.mode === 'doc' && t.id !== task.id)
    .map((t) => {
      const kind = t.docKind === 'spec' ? 'Mô tả chức năng' : 'TDD'
      const repo = getRepo(t.repoId)?.name ?? t.repoId
      const url = t.publish?.url || t.publish?.target?.url || ''
      const title = t.publish?.title || t.publish?.target?.pageTitle || ''
      return `  - ${kind} ${repo}: ${url ? `[${title || url}](${url})` : '(chưa có trang Confluence — nói tới bằng tên tài liệu, không ghi đường dẫn file)'}`
    })
  return rows.length ? ['- Tài liệu khác của việc này trên Confluence — trong tài liệu, dẫn tới chúng bằng link này (không ghi `docs/…`):', ...rows].join('\n') : ''
}

/** Confluence pages chosen as templates, as templates the prompts list (their saved markdown). */
function pageTemplates(pages: ReturnType<typeof getCodingConfig>['templatePages']): DocTemplate[] {
  return pages.map((p) => ({ id: `page-${p.pageId}`, name: `${p.title} (Confluence)`, note: '', files: [{ name: path.basename(p.file), role: 'other', path: p.file }], repoIds: p.repoId ? [p.repoId] : [] }) as DocTemplate)
}

const isSpec = (task: { docKind?: string }) => task.docKind === 'spec'

/** The architecture notes (coding-kit/repos/<repo>.md) of these repos that exist, as a prompt line. */
async function notesLine(names: string[]): Promise<string> {
  const have: string[] = []
  for (const n of names) {
    const f = notesFile(n)
    if (await fs.access(f).then(() => true, () => false)) have.push(`**${n}**: ${f}`)
  }
  return have.length ? `- Ghi chú kiến trúc repo (ĐỌC TRƯỚC khi đọc code — cách repo tổ chức, thêm màn / tính năng ở đâu, build / test, chỗ cần tránh): ${have.join('; ')}` : ''
}

/** The repo's CI format / lint checks: the agent leaves them clean before ending a turn (the app checks again before a push). */
function lintRule(repoId: string): string {
  const cmds = (getCodingConfig().repoTests[repoId]?.lint ?? '').split('\n').map((x) => x.trim()).filter(Boolean)
  if (!cmds.length) return ''
  return `- Kiểm format / lint giống CI — BẮT BUỘC sạch trước khi kết thúc lượt (app chạy lại trước khi push, lỗi là không push được): ${cmds.map((c) => `\`${c}\``).join(', ')} — chạy từng lệnh riêng, không nối bằng && / |. Lỗi format: sửa bằng chính công cụ đó trên file bạn đã sửa (vd \`swiftformat <file>\`; Rust: đúng lệnh trên, bỏ \`-- --check\`), không format cả repo bằng tay, không sửa file ngoài thay đổi của task. Cảnh báo / lỗi lint trong file bạn sửa: sửa code cho hết (không tắt rule, không thêm \`// swiftlint:disable\`). Lỗi có sẵn ở file task không đụng (từ nhánh gốc): không sửa, chỉ nêu trong câu trả lời — app tách riêng phần đó. Kết quả lint KHÔNG ghi vào \`tests\` (\`tests\` chỉ là unit / UI test).`
}

function testCommand(cfg: ReturnType<typeof getCodingConfig>, workdir: string, repoId: string): string {
  const own = cfg.repoTests[repoId]
  if (own?.command) return own.command
  const scheme = own?.scheme || cfg.scheme
  if (!scheme) return ''
  const extra = own?.testArgs || cfg.testArgs
  const derived = path.join(path.dirname(workdir), `.derived-${path.basename(workdir)}`)
  return `xcodebuild test -scheme '${scheme}' -destination '${own?.destination || cfg.destination}' -derivedDataPath '${derived}'${extra ? ` ${extra}` : ''}`
}

async function firstPrompt(
  task: NonNullable<ReturnType<typeof getTaskRow>>,
  feature: NonNullable<ReturnType<typeof getFeature>>,
  cfg: ReturnType<typeof getCodingConfig>,
  workdir: string,
  queued: MessageRow[],
  mode: TaskMode,
  repoName: string,
  base: string,
  others: Array<{ name: string; dir: string; base: string }>,
): Promise<string> {
  const keys = [...new Set([task.jiraKey, ...(mode === 'code' ? taskLinks(task.basis).extraKeys : []), mode === 'analyze' || mode === 'plan' ? feature.jiraKey : ''].filter((k) => k && !isRequestKey(k)))]
  const tickets: string[] = []
  for (const k of keys) {
    try {
      const t = await ticketMarkdown(k)
      tickets.push(t.markdown.length > 15_000 ? `${t.markdown.slice(0, 15_000)}\n…` : t.markdown)
    } catch (err) {
      tickets.push(`(Không đọc được ticket ${k}: ${(err as Error).message})`)
    }
  }
  const now = new Date()
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
  const test = mode === 'analyze' ? '' : testCommand(cfg, workdir, task.repoId || featureRepos(feature)[0]?.repoId || '')
  const where =
    mode === 'code'
      ? `- Bạn đang ở worktree của task (thư mục hiện tại) — repo **${repoName}**, nhánh \`${task.branch}\` tách từ \`${base}\`. Task này chỉ sửa repo này.\n- Làm theo TDD CỦA REPO NÀY: \`${docFileFor(repoName)}\` trong thư mục dùng chung (mỗi repo kiến trúc khác nhau — đừng áp cách làm của repo khác), mục "${repoName}" trong \`docs/analysis.md\`, và \`${specFileFor(repoName)}\` (mô tả chức năng của app này — hành vi người dùng thấy).`
      : `- Bạn đang ở bản sao CHỈ ĐỌC của repo **${repoName}**, nhánh \`${base}\` (origin, mới nhất). Không sửa file nào.`
  const repos = (mode === 'analyze' || mode === 'lessons' || mode === 'plan' || mode === 'change' || feature.kind === 'request' || (mode === 'doc' && !isSpec(task))) && others.length ? ['- Các repo khác của việc này (chỉ đọc):', ...others.map((o) => `  - **${o.name}** (\`${o.base}\`): ${o.dir}`)].join('\n') : ''
  const refs = mode === 'analyze' ? featureRefRepos(feature).map((id) => cfg.refRepos.find((x) => x.id === id)).filter(Boolean) : []
  const templates = mode === 'analyze' ? templatesFor(feature) : mode === 'doc' ? (isSpec(task) ? specTemplates() : templatesFor(feature, task.repoId || featureRepos(feature)[0]?.repoId || '')) : []
  return [
    `# ${mode === 'analyze' ? 'Phân tích yêu cầu' : mode === 'investigate' ? (feature.kind === 'request' ? 'Trả lời yêu cầu' : 'Điều tra') : mode === 'doc' ? 'Viết tài liệu' : mode === 'lessons' ? 'Rút bài học' : mode === 'plan' ? 'Chia task Jira' : mode === 'impact' ? 'Quét ảnh hưởng code mới trên master' : mode === 'change' ? 'Phân tích thay đổi yêu cầu' : task.uiMockup ? 'Code UI mockup' : task.bug ? 'Sửa bug QA' : 'Task'} ${task.jiraKey} · ${task.title}`,
    mode === 'doc' && isSpec(task)
      ? `- Tài liệu này là MÔ TẢ CHỨC NĂNG (User Story – Acceptance Criteria) cho app **${repoName}** — khách hàng và QC đọc. Bám theo UI / thiết kế của CHÍNH app này (app khác có thể khác) — chỉ đọc code và ảnh màn hình của app này. Viết bằng **${cfg.specLang === 'en' ? 'tiếng Anh' : 'tiếng Việt'}**. Bản nháp hiện tại (nếu có) ở \`${specFileFor(repoName)}\` trong thư mục dùng chung — đọc trước, viết tiếp / sửa trên đó; mô tả chức năng của app khác (\`docs/spec-*.md\`) chỉ để giữ cùng phạm vi, không chép UI. Hình minh hoạ: \`docs/mockups/\`, tên file của app này bắt đầu bằng \`${slugify(repoName, 30)}-\` (ảnh người dùng đưa vào — xem bằng Read). Thứ tự: viết tài liệu bằng chữ và liệt kê \`screens\` trước; xin ảnh / vẽ wireframe (đặt tên cùng tiền tố) chỉ khi người dùng nhắn "Đề xuất design cho màn «…»". ${DOC_OUTPUT_RULE}`
      : mode === 'doc'
        ? `- Tài liệu này là TDD cho repo **${repoName}**. Bản nháp hiện tại (nếu có) ở \`${docFileFor(repoName)}\` trong thư mục dùng chung — đọc trước, viết tiếp / sửa trên đó (và \`${specFileFor(repoName)}\` — mô tả chức năng đã duyệt của app này — nếu có; repo thư viện thì đọc mô tả chức năng của các app dùng nó). ${DOC_OUTPUT_RULE}`
        : '',
    '',
    `- Việc: ${feature.jiraKey} · ${feature.title} (loại: ${isItemKind(feature.kind) ? feature.kind : 'feature'})`,
    feature.kind === 'request' ? `- ${replyLangLine(feature)}` : '',
    `- Thư mục dùng chung: ${feature.folder || '(chưa có)'} — tài liệu tham khảo ở \`docs/refs/\` (trang Confluence đã lưu, thông tin người dùng bổ sung).`,
    `- Member (tên dùng khi ghi file vào thư mục dùng chung): ${memberSlug(cfg.member)}`,
    `- Bây giờ: ${stamp}`,
    where,
    repos,
    refs.length ? ['- Code nền tảng khác để tham khảo (chỉ đọc):', ...refs.map((r) => `  - **${r!.name}**: ${r!.path}${r!.note ? ` — ${r!.note}` : ''}`)].join('\n') : '',
    templates.length
      ? [mode === 'doc' ? '- Mẫu tài liệu của team — ĐỌC KỸ, theo đúng cấu trúc mục, cách đặt tiêu đề và giọng văn của mẫu:' : '- Mẫu tài liệu của team (TDD…) — bản phân tích nêu các mục TDD cần viết theo mẫu này:', ...templates.map((t) => `  - **${t.name}**${t.note ? ` — ${t.note.replace(/\s+/g, ' ').slice(0, 300)}` : ''}: ${t.files.map((f) => f.path).join(', ')}`)].join('\n')
      : '',
    mode === 'doc' ? docLinksLine(feature, task) : '',
    mode === 'doc' && !isSpec(task) ? peerDocLine(feature, task, repoName) : '',
    await notesLine(mode === 'analyze' || mode === 'lessons' || mode === 'plan' || mode === 'change' ? [repoName, ...others.map((o) => o.name)] : [repoName]),
    mode === 'change' ? await changeContext(feature) : '',
    workScope(feature),
    mode === 'analyze' ? await inProgressLines(feature) : '',
    mode === 'impact' && impactRanges(task.basis)
      ? await impactRangeLines(feature, task, workdir, others)
      : mode === 'impact'
      ? [
          `- Bạn đang ở bản sao CHỈ ĐỌC của \`origin/${syncOf(cfg, task.repoId || featureRepos(feature)[0]?.repoId || "").from}\` (mới nhất — repo này lấy code mới từ nhánh đó). Code mới cần quét: \`git log origin/${base}..origin/${syncOf(cfg, task.repoId || featureRepos(feature)[0]?.repoId || "").from}\` (commit nhánh đó có mà nhánh của việc \`${base}\` chưa có).`,
          `- Nhánh task của việc này trong repo (đọc thay đổi bằng \`git diff origin/${base}...<nhánh>\`): ${
            listTasks(feature.id)
              .filter((t) => t.mode === 'code' && t.branch && t.repoId === (task.repoId || featureRepos(feature)[0]?.repoId))
              .map((t) => `\`${t.branch}\` (${t.title})`)
              .join(', ') || 'chưa có'
          }`,
        ].join('\n')
      : '',
    mode === 'plan' && parseSteps(feature.steps).inProgress ? '- Việc đang làm dở: subtask "Rà soát & sửa code đã làm" (nếu bản phân tích có) giữ thành subtask riêng của repo đó; mọi subtask khác cùng repo đụng phần code đã làm ghi `after` subtask rà soát đó.' : '',
    mode === 'plan' ? `- Quy tắc story point của team (subtask):\n${pointRulesText()}\n- Các repo của việc này: ${featureRepos(feature).map((r) => getRepo(r.repoId)?.name ?? r.repoId).join(', ')}` : '',
    mode === 'code' && !task.uiMockup ? relatedTaskLines(feature, task) : '',
    // Commits made outside the module (by hand, another machine) that the user took note of: the agent reads them first.
    mode === 'code' ? outsideForAgent(task.id) : '',
    // Edit / Write drop the spaces of a blank line; the app puts them back after the turn (blank-indent.ts).
    mode === 'code' ? '- Dòng trắng có thụt lề (`    `): Edit / Write làm mất khoảng trắng, app TỰ trả lại sau mỗi lượt (cả các file chỉ bị mất thụt lề cũng về đúng bản gốc). Đừng tìm cách sửa, đừng báo vướng vì chuyện này.' : '',
    mode === 'code' ? `- Lệnh chạy test: ${test ? `\`${test}\`` : '(chưa cấu hình scheme cho repo này — hỏi người dùng nếu cần chạy test)'}` : '',
    mode === 'code' && test.includes('-destination') ? `- ${SIM_RULE}` : '',
    mode === 'code' ? lintRule(task.repoId) : '',
    mode === 'code' && cfg.repoTests[task.repoId]?.xcode ? `- Repo này build bằng ${path.basename(cfg.repoTests[task.repoId]!.xcode!, '.app')} (DEVELOPER_DIR đã đặt sẵn — xcodebuild / xcrun tự dùng bản này). Không đổi xcode-select, không gọi Xcode khác.` : '',
    task.uiMockup ? `- Các màn trong mô tả chức năng của app này (\`mockup_options.screen\` ghi ĐÚNG một tên trong đây, kể cả màn bạn vẽ thêm ngoài màn được yêu cầu): ${(listTasks(feature.id).find((t) => t.mode === 'doc' && t.docKind === 'spec' && t.repoId === task.repoId)?.result?.screens ?? []).map((x) => `«${x.name}»`).join(', ') || '(chưa có)'}` : '',
    `- Quy tắc team và hướng dẫn công đoạn: thư mục ${KIT} — ĐỌC \`stages/${isSpec(task) && mode === 'doc' ? 'spec.md' : task.uiMockup ? 'ui-mockup.md' : stageFile(mode, feature.kind, task.bug)}\` và mọi file trong \`team/\` trước khi làm.`,
    '',
    task.note ? `## Người dùng mô tả\n\n${task.note}\n` : '',
    ...tickets.map((t) => `## Ticket Jira\n\n${t}\n`),
    queued.length ? `## Người dùng nhắn thêm\n\n${queued.map((q) => q.body).join('\n\n')}\n` : '',
    `Làm theo \`stages/${isSpec(task) && mode === 'doc' ? 'spec.md' : task.uiMockup ? 'ui-mockup.md' : stageFile(mode, feature.kind, task.bug)}\`. Kết thúc lượt bằng kết quả theo schema.`,
  ]
    .filter(Boolean)
    .join('\n')
}

/**
 * For a code task: the other pieces of the work (code tasks of every repo,
 * subtasks on Jira not made into tasks yet) and what this one waits for, so
 * the agent sees a dependency nobody declared and stops on it instead of
 * coding around missing code.
 */
function relatedTaskLines(feature: NonNullable<ReturnType<typeof getFeature>>, task: NonNullable<ReturnType<typeof getTaskRow>>): string {
  const mine = [task.jiraKey, ...taskLinks(task.basis).extraKeys].filter(Boolean)
  const waitFor = taskLinks(task.basis).waitFor
  const paired = pairedTasksSync(feature.id, task.id)
  const repoName = (id: string) => getRepo(id)?.name ?? id
  const tasks = listTasks(feature.id).filter((t) => t.mode === 'code' && !t.uiMockup && t.id !== task.id)
  const lines = tasks.map((t) => `  - ${t.keys.join(', ') || '(không mã)'} · ${t.title} — ${repoName(t.repoId)}, ${t.state === 'merged' ? 'ĐÃ MERGE vào nhánh feature' : `${TASK_STATE_LABEL[t.state]}, CHƯA merge`}${t.branch ? ` (nhánh \`${t.branch}\`)` : ''}`)
  // Subtasks of the breakdown on Jira that are no code task yet, with who waits for whom.
  const plan = parseSteps(feature.steps).jiraPlan
  const batch = plan ? getBatch(plan.batchId) : null
  const keyOf = new Map((batch?.items ?? []).map((i) => [i.id, i.key ?? '']))
  const taken = new Set([...mine, ...tasks.flatMap((t) => t.keys)])
  for (const i of (batch?.items ?? []).filter((x) => x.parentId !== null && x.key && !taken.has(x.key))) lines.push(`  - ${i.key} · ${i.title} — ${plan?.repoByItem[i.id] ?? '?'}, chưa có task code (chưa làm)`)
  const planned = (batch?.items ?? []).filter((i) => i.key && mine.includes(i.key)).flatMap((i) => (plan?.waitByItem?.[i.id] ?? []).map((id) => keyOf.get(id) ?? '')).filter(Boolean)
  if (!lines.length && !waitFor.length && !planned.length && !paired.length) return ''
  return [
    '## Các task khác của việc này',
    ...(lines.length ? ['- Task / subtask (mọi repo):', ...lines] : []),
    `- Task này (${mine.join(', ') || 'không mã'}) được khai báo đợi: ${waitFor.length ? waitFor.join(', ') : 'không có'}${planned.length ? `; bản chia task ghi phải đợi: ${[...new Set(planned)].join(', ')}` : ''}. App chỉ tách nhánh khi các task được đợi đã merge.`,
    ...(paired.length
      ? [
          '- Task ĐI CÙNG (repo khác, code và test chung với task này trước khi merge — KHÔNG phải đợi merge):',
          ...paired.map((p) => `  - ${p.keys.join(', ') || '#' + p.id} · ${p.title} — ${repoName(p.repoId)}, ${TASK_STATE_LABEL[p.state]}${p.worktree ? `; worktree \`${p.worktree}\` (được thêm vào thư mục bạn đọc được — CHỈ ĐỌC, không sửa)` : '; chưa có worktree'}`),
          '  Dùng code của task đi cùng như đã có: task app dùng API mới của task SDK qua bản SDK local (app nhúng sẵn vào worktree app: project.yml trỏ `path:` tới bản build, đánh dấu SDK-LOCAL — KHÔNG sửa / commit các dòng đó, không đưa project.yml / xcodeproj / Package.resolved đổi vì SDK local vào `commits`). Task SDK: kiểm tra chỗ app gọi API đổi trong worktree app.',
          '  Cần phía bên kia đổi gì (API thiếu / khác, chỗ gọi phải sửa) thì KHÔNG tự sửa repo kia: ghi vào `requests` (mã task + yêu cầu cụ thể) — người dùng chuyển sang agent của task đó.',
        ]
      : []),
    '- TRƯỚC KHI CODE, kiểm tra phụ thuộc: task này có cần code / API / model / gói SDK mà một task ở trên làm và CHƯA merge vào nhánh feature (nhánh của bạn chưa có) không? Task đi cùng thì dùng như trên. Task khác: DỪNG — trả `status: "question"`: cần gì, của task nào (mã), và đề xuất thêm mã đó vào «Đi cùng» (repo khác, test chung) hoặc «Đợi task» (phải merge trước). Không tự viết tạm phần của task khác, không giả lập API chưa có. Chỉ phụ thuộc nhẹ (làm được, sau chỉ nối lại) thì làm tiếp và ghi rõ trong `summary`.',
    mine.length > 1 ? `- Task này làm chung các subtask ${mine.join(', ')}: đọc đủ các ticket ở cuối prompt; commit ghi \`Ref: ${mine.join(', ')}\` (mã nào commit đó thực sự đụng).` : '',
  ]
    .filter(Boolean)
    .join('\n')
}

/**
 * An app task that goes with an SDK task: before its agent runs, the local
 * build of the SDK is put into its worktree (project.yml → path, xcodegen) so
 * the agent builds and tests against the new SDK. Only when the SDK task has a
 * package built and nothing is embedded yet; the commit guard keeps it out of commits.
 */
export async function autoEmbedSdk(taskId: number, workdir: string): Promise<void> {
  const task = getTaskRow(taskId)
  if (!task) return
  const { isRustSdk } = await import('./sdk-local')
  if (isRustSdk(workdir)) return
  const sdk = pairedTasks(task.featureId, taskId).find((p) => p.worktree && isRustSdk(p.worktree))
  if (!sdk) return
  const { embedSdk, embedState } = await import('./sdk-embed')
  const st = await embedState(workdir)
  if (!st.supported) return
  const label = sdk.keys[0] ?? '#' + sdk.id
  // The build the app uses must hold the SDK code as it is now: a change after it is not in the app.
  const sdkRow = getTaskRow(sdk.id)
  if (sdkRow) {
    const { sdkLocalView } = await import('./sdk-local')
    const v = await sdkLocalView(sdk.id, sdk.worktree, sdkRow.baseRef).catch(() => null)
    const built = v?.jobs.build
    if (v?.packageReady && built && v.codeChangedAt > built.startedAt)
      insertMessage({ taskId, role: 'app', body: `⚠ Code SDK của task đi cùng ${label} đã sửa sau bản build local (${new Date(built.startedAt * 1000).toLocaleString('vi-VN')}) — app đang chạy với SDK cũ. Build lại ở tab Test & build SDK của ${label}, rồi build lại app.`, state: 'done' })
    if (v && built?.state === 'failed') insertMessage({ taskId, role: 'app', body: `⚠ Lần build SDK local gần nhất của ${label} bị lỗi — bản SDK app dùng là bản build trước đó (nếu có). Xem tab Test & build SDK của ${label}.`, state: 'done' })
  }
  if (st.embedded) return
  // The released SDK was pinned on purpose (Release SDK): the local build is not put back.
  try {
    if ((JSON.parse(task.basis || '{}') as { sdkPinned?: string }).sdkPinned) return
  } catch {}
  const dir = path.join(sdk.worktree, 'matrix-rust-sdk')
  if (!existsSync(path.join(dir, 'Package.swift'))) {
    insertMessage({ taskId, role: 'app', body: `⚠ Task đi cùng ${label} (SDK) chưa có bản build local — chưa nhúng SDK local được. Build ở tab Test & build SDK của task đó rồi bấm «Nhúng SDK local».`, state: 'done' })
    return
  }
  const r = await embedSdk(workdir, dir)
  if (r.ok) {
    let basis: Record<string, unknown> = {}
    try {
      basis = JSON.parse(getTaskRow(taskId)?.basis || '{}')
    } catch {}
    patchTask(taskId, { basis: JSON.stringify({ src: {}, ...basis, sdkEmbed: { sdkTaskId: sdk.id, cleanResolved: r.cleanResolved ?? [] } }) })
  }
  insertMessage({ taskId, role: 'app', body: r.message, state: 'done' })
}

function pairedTasksSync(featureId: number, taskId: number) {
  return pairedTasks(featureId, taskId)
}

function stageFile(mode: TaskMode, kind: string, bug = false): string {
  if (mode === 'lessons') return 'lessons.md'
  if (mode === 'plan') return 'plan.md'
  if (mode === 'impact') return 'impact.md'
  if (mode === 'change') return 'change.md'
  if (mode === 'doc') return 'doc.md'
  if (mode === 'analyze') return 'analyze.md'
  if (mode === 'investigate') return kind === 'request' ? 'request.md' : 'investigate.md'
  return bug || kind === 'bugfix' || kind === 'hotfix' ? 'bugfix.md' : 'code.md'
}

/** A request's reply language, as a prompt line (the user picks it per request). */
function replyLangLine(feature: { steps: string }): string {
  return `Ngôn ngữ phản hồi (\`answer_draft\`): **${parseSteps(feature.steps).request?.lang === 'en' ? 'English' : 'Tiếng Việt'}** — báo cáo (\`report\`) vẫn viết tiếng Việt.`
}

/** Agents test on their own simulator only (test-sim.ts shuts it down after the turn). */
/** The mainline worktree beside a task's (`<worktree>-<mainline>`): made from the task page, for comparing. */
export const compareDirOf = (worktree: string, mainline: string) => `${worktree.replace(/\/+$/, '')}-${mainline.replace(/[^A-Za-z0-9._-]+/g, '_')}`

const SIM_RULE = 'Simulator: chạy test trên simulator trong lệnh test (máy riêng cho agent). Chỉ khi cần thêm loại máy (vd iPad) mới đổi `-destination`, sang simulator tên bắt đầu bằng «Agent»: có sẵn đúng loại thì dùng lại, chưa có thì tự tạo (`xcrun simctl create "Agent …" <device type> <runtime>`, xem loại máy / runtime bằng `xcrun simctl list`). Không boot / mở / cài app lên simulator nào không tên «Agent …» (đó là máy người dùng đang dùng). Không chạy nhiều lệnh xcodebuild song song — chạy lần lượt, lọc bằng `-only-testing` khi chỉ cần vài bộ test. App tự tắt simulator trong lệnh test khi lượt của bạn xong.'

/** A document turn returns only the parts it changed once a draft exists: the whole document in one answer
 *  is slow, costly and can run past the CLI's output limit. */
const DOC_OUTPUT_RULE = 'Bạn KHÔNG ghi file — app lưu giúp: lần đầu (chưa có bản nháp) hoặc khi đổi cấu trúc nhiều phần thì trả toàn bộ tài liệu trong `doc`; các lượt sửa sau để `doc` trống. Sửa vài câu / AC / dòng bảng thì trả `edits` (đoạn chép nguyên văn → đoạn mới), KHÔNG chép lại cả phần; chỉ phần viết lại phần lớn mới trả trong `parts` (đủ nội dung của phần đó, giữ nguyên văn các mục con không sửa). Trả kết quả (StructuredOutput) MỘT lần, ở cuối lượt — app chỉ lấy lần trả cuối: không chạy agent con ở chế độ nền (`run_in_background`), chờ mọi agent con xong rồi mới trả; đã soạn `doc` mà còn sửa tiếp thì trả lại TOÀN BỘ `doc` đã sửa, không trả `parts` / `edits` thay cho nó.'

/**
 * A background task of the agent (a test run left watching) finishing after the agent answered wakes it again: that
 * short extra turn returns a result of its own, often without the lists it gave a moment ago («câu trả lời giữ
 * nguyên…»). What it left empty is taken from the run's earlier result, so the replies, commits and cases of the real
 * work are not lost; its summary goes after the earlier one.
 */
function carryOver(last: AgentResult | null, earlier: Array<AgentResult | null>): AgentResult | null {
  const main = earlier.filter((x): x is AgentResult => !!x).at(-1)
  if (!last || !main) return last
  const out = { ...last } as Record<string, unknown>
  const from = main as unknown as Record<string, unknown>
  let took = false
  for (const [k, v] of Object.entries(from)) {
    const mine = out[k]
    const empty = mine === null || mine === undefined || mine === '' || (Array.isArray(mine) && mine.length === 0)
    const full = v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0)
    if (k === 'summary' || k === 'status' || k === 'question' || k === 'options' || !empty || !full) continue
    out[k] = v
    took = true
  }
  if (took && main.summary && main.summary !== last.summary) out.summary = `${main.summary}\n\n${last.summary}`
  return out as unknown as AgentResult
}

function followUpPrompt(queued: MessageRow[], extra = '', readOnly = false): string {
  const said = queued.map((q) => q.body.trim()).filter(Boolean)
  return [
    said.length ? `Người dùng nhắn:\n"""\n${said.join('\n\n')}\n"""` : extra ? '' : 'Người dùng bảo làm tiếp.',
    extra,
    '',
    'Tiếp tục theo hướng dẫn công đoạn đã đọc (đọc lại thư mục dùng chung nếu cần — member khác có thể vừa ghi quyết định mới). ' +
      (readOnly
        ? 'Nếu người dùng vừa trả lời câu hỏi của bạn, ghi câu trả lời vào `decisions` của kết quả (app lưu thành file trong `decisions/` — lượt này không có công cụ ghi file, đừng nhờ người dùng tự lưu) rồi làm tiếp.'
        : 'Nếu người dùng vừa trả lời câu hỏi của bạn, ghi câu trả lời thành một file quyết định trong `decisions/` rồi làm tiếp.') +
      ' Kết thúc lượt bằng kết quả theo schema (khi code: `commits` phải phủ TOÀN BỘ thay đổi chưa commit hiện có trong worktree; khi điều tra: `report` và `jira` viết lại đầy đủ; khi phân tích: `analysis` và `tasks` viết lại đầy đủ). Thư mục `docs/refs/` có thể vừa có tài liệu / thông tin mới.',
  ].join('\n')
}

/* ── reaping ────────────────────────────────────────────────────────────── */

async function reap() {
  const boot = await bootTime()
  for (const m of runningAgents()) {
    if (!m.pid) {
      if (!preparing.has(m.taskId) && Date.now() / 1000 - m.createdAt > 900) {
        finishMessage(m.id, 'lost', { message: 'Agent không khởi động được sau 15 phút — bấm «Gửi lại yêu cầu này» để chạy lại.' })
        patchTask(m.taskId, { state: 'failed' })
      }
      continue
    }
    if (boot && m.bootAt && m.createdAt < boot) {
      finishMessage(m.id, 'lost', { message: 'Máy khởi động lại khi agent đang chạy nên lượt này bị ngắt — bấm «Gửi lại yêu cầu này» để chạy tiếp.' })
      patchTask(m.taskId, { state: 'failed' })
      continue
    }
    if (pidAlive(m.pid)) continue
    await finalize(m)
    await releaseTestSim(m.taskId)
  }
}

/** What the user said that this turn answers: their messages since the turn before it. */
function asksOf(m: MessageRow): MessageRow[] {
  const msgs = listMessages(m.taskId)
  const before = msgs.filter((x) => (x.role === 'agent' || x.role === 'review') && x.id < m.id).at(-1)?.id ?? 0
  return msgs.filter((x) => x.role === 'user' && x.id > before && x.id < m.id && x.body !== REVIEW_MARK)
}

/* ── TDDs of one work talk to each other (SDK ⇄ app) ─────────────────────────────── */

/** The TDD tasks of the work's other repos, here: where a question of this TDD goes. */
function peerDocTasks(task: { id: number; featureId: number; repoId: string }) {
  return listTasks(task.featureId).filter((t) => t.mode === 'doc' && !isSpec(t) && t.id !== task.id && t.repoId && t.repoId !== task.repoId)
}

/**
 * After a TDD turn: what it asked the other repo's TDD (`peer_asks`) goes to that TDD's agent, once each; and a turn
 * that answered such a question sends its answer back to the asking TDD. The two documents settle between themselves
 * what one could answer for the other — no open question left for the user to carry across. Not without end: see
 * peerRefusal for when the question goes to the user instead.
 */
async function forwardPeerAsks(m: MessageRow, task: NonNullable<ReturnType<typeof getTaskRow>>, out: AgentResult) {
  if (task.mode !== 'doc' || isSpec(task)) return
  const me = getRepo(task.repoId)?.name ?? task.repoId
  const peers = peerDocTasks(task)
  // Answers first: this turn read a question from another TDD.
  const reply = (out.reply || out.summary).trim()
  for (const q of asksOf(m).filter((x) => x.body.startsWith(PEER_ASK))) {
    const from = Number(/#(\d+)\]/.exec(q.body)?.[1])
    if (!from || !getTaskRow(from) || !reply) continue
    await talkToAgent(from, `${PEER_REPLY}${me} · #${task.id}] ${reply}\n\nCâu đã hỏi:\n${q.body.split('\n').slice(1).join('\n').trim()}\n\nĐọc lại \`${docFileFor(me)}\` (agent bên đó vừa cập nhật nếu cần) rồi cập nhật TDD của bạn theo câu trả lời: ghi thành nội dung, bỏ câu hỏi / rủi ro tương ứng ở phần câu hỏi cần chốt nếu đã có. Câu trả lời chưa đủ thì hỏi tiếp bằng \`peer_asks\`.`).catch((err) => console.error('[coding] peer reply', err))
  }
  if (!out.peerAsks.length) return
  const b = basisOf(task.id)
  const sent = (b.peerSent as Record<string, number> | undefined) ?? {}
  const left: string[] = []
  // One message per TDD however many questions: one turn there, one answer back.
  const byPeer = new Map<number, { to: (typeof peers)[number]; repo: string; texts: string[] }>()
  for (const a of out.peerAsks) {
    const to = peers.find((t) => (getRepo(t.repoId)?.name ?? '').toLowerCase() === a.repo.toLowerCase())
    if (!to) {
      left.push(`«${a.text}» (${a.repo}: chưa có task TDD ở máy này)`)
      continue
    }
    if (sent[`${to.id}|${a.text}`]) continue
    const g = byPeer.get(to.id) ?? { to, repo: a.repo, texts: [] }
    if (!g.texts.includes(a.text)) g.texts.push(a.text)
    byPeer.set(to.id, g)
  }
  for (const { to, repo, texts } of byPeer.values()) {
    const rounds = peerRounds({ id: task.id, msgs: listMessages(task.id) }, { id: to.id, msgs: listMessages(to.id) }, (x) => APP_ASK.test(x))
    const no = peerRefusal({ state: to.state, published: Boolean(to.publish?.hash) }, rounds)
    const ask = texts.length > 1 ? texts.map((t, i) => `${i + 1}. ${t}`).join('\n') : texts[0]!
    const r = no
      ? { ok: false, message: no }
      : await talkToAgent(to.id, `${PEER_ASK}${me} · #${task.id}]\n${ask}\n\nTDD ${me} (\`${docFileFor(me)}\`) cần điều này để hai tài liệu khớp. Trả lời trong \`reply\` (ngắn, cụ thể: API, kiểu, ai xử lý gì${texts.length > 1 ? '; đủ từng câu theo số' : ''}); nếu TDD của bạn thiếu / sai điểm này thì sửa luôn trong tài liệu. Câu hỏi chỉ PO / BE / khách quyết được thì nói rõ là vậy.`).catch(() => null)
    for (const t of texts) {
      if (r?.ok) sent[`${to.id}|${t}`] = Math.floor(Date.now() / 1000)
      else left.push(`«${t}» (${repo}: ${r?.message ?? 'không gửi được'})`)
    }
  }
  patchBasis(task.id, { peerSent: sent })
  if (left.length) insertMessage({ taskId: task.id, role: 'app', body: `Chưa chuyển được câu hỏi sang TDD repo kia:\n${left.map((x) => `- ${x}`).join('\n')}\n\nBạn trả lời thẳng ở đây, hoặc xử lý xong thì nhắn agent hỏi lại.`, state: 'done' })
}

async function finalize(m: MessageRow) {
  if (m.role === 'review') return finalizeReview(m)
  const log = await readLog(m.logPath)
  const res = lastResult(log)
  let out = carryOver(parseAgentResult(res?.structured_output), allResults(log).slice(0, -1).map((r) => parseAgentResult(r.structured_output)))
  const task = getTaskRow(m.taskId)
  if (!task) return
  // Which model the turn really ran with (a short name like «opus» resolves to the newest): shown in Settings.
  const ownerOf = getFeature(task.featureId)
  if (ownerOf) noteModelSeen(m.logPath.endsWith(`${SKETCH_LOG}.jsonl`) ? 'sketch' : stageOf(modeOf(task, ownerOf), task.uiMockup, m.logPath.endsWith(`${SECTION_LOG}.jsonl`)), log)
  if (m.logPath.endsWith(`${SKETCH_LOG}.jsonl`)) return finalizeSketch(m, task, res, log)
  const sectionTurn = m.logPath.endsWith(`${SECTION_LOG}.jsonl`)
  // A resumed session reports what the WHOLE session cost so far: only the part since its last turn is this turn's.
  let cost = res?.total_cost_usd ?? 0
  if (res?.session_id && !sectionTurn) {
    const seen = sessionCostOf(task.basis)
    const before = seen[res.session_id] ?? 0
    patchBasis(task.id, { sessionCost: { ...seen, [res.session_id]: cost } })
    if (cost >= before) cost -= before
  }
  // A part edit ran in a throwaway session: the document's own session stays the one to resume.
  if (res?.session_id && !sectionTurn) {
    patchTask(task.id, { sessionId: res.session_id })
    const tokens = contextTokensOf(log)
    if (tokens) patchBasis(task.id, { sessionTokens: { id: res.session_id, tokens } })
  }
  if (!res || res.is_error || !out) {
    const why = res?.errors?.join(' ') || res?.result || strayLines(log) || 'agent dừng mà không trả kết quả.'
    // The session to resume is gone (made under another Claude account, or cleaned up): the same ask again, in a new session.
    if (/no conversation found/i.test(String(why)) && task.sessionId) {
      patchTask(task.id, { sessionId: '' })
      const msgs = listMessages(task.id)
      const before = msgs.filter((x) => x.role === 'agent' && x.id < m.id).at(-1)?.createdAt ?? 0
      const asks = msgs.filter((x) => x.role === 'user' && x.state === 'done' && x.createdAt >= before && x.createdAt <= m.createdAt + 5)
      if (asks.length && finishMessage(m.id, 'failed', { message: 'Phiên trước của agent không còn (tạo ở account Claude khác) — chạy lại yêu cầu này trong phiên mới.', costUsd: cost })) {
        patchTask(task.id, { costUsd: task.costUsd + cost })
        for (const a of asks) insertMessage({ taskId: task.id, role: 'user', body: a.body, state: 'queued' })
        await startTurn(task.id)
        return
      }
    }
    // Out of credit on the chosen account: carry on with the default one (a new session — the old one lives in the other account).
    if (isQuotaError(String(why)) && markAccountExhausted(getReviewConfig().claudeAccount)) {
      if (finishMessage(m.id, 'failed', { message: 'Account hết credit / hạn mức — tự chuyển sang account default và chạy lại.', costUsd: cost })) {
        patchTask(task.id, { sessionId: '', costUsd: task.costUsd + cost })
        const again = casesPrevOf(task.basis) ? listMessages(task.id).filter((x) => x.role === 'user' && x.id < m.id && isNoCodeAsk(x.body)).at(-1)?.body : ''
        insertMessage({ taskId: task.id, role: 'user', body: again || 'Lượt trước dừng vì account hết credit — làm tiếp từ trạng thái hiện tại của worktree và thư mục chung.', state: 'queued' })
        await startTurn(task.id)
      }
      return
    }
    if (finishMessage(m.id, 'failed', { message: String(why).slice(0, 600), costUsd: cost })) patchTask(task.id, { state: 'failed', costUsd: task.costUsd + cost })
    const owner = getFeature(task.featureId)
    if (owner && task.mode === 'change') await saveChangeScan(owner, task.id, null).catch(() => {})
    return
  }
  if (sectionTurn) return finalizeSections(m, task, out, cost)
  const owner = getFeature(task.featureId)
  // The document before this turn: each part's review state follows what the turn changed (part-state).
  const tracked = owner ? modeOf(task, owner) : 'code'
  const beforeDoc = owner && (tracked === 'doc' || tracked === 'analyze') ? (await docFile(owner, task, tracked).catch(() => ({ raw: '' }))).raw : ''
  // A document turn that sent only the parts it changed: merged into the current document here.
  let merged: { raw: string; text: string; note: string; applied: AgentResult['edits'] } | null = null
  let editNote = ''
  if (owner && !out.doc && (out.parts.length || out.edits.length) && modeOf(task, owner) === 'doc') {
    merged = await mergeDocParts(m, task, owner, 'doc', out.parts, out.edits).catch((err) => {
      console.error('[coding] doc parts', err)
      return null
    })
    if (merged) out.edits = merged.applied
    if (!out.edits.length) editNote += await copiedWhole(owner, task, out.parts)
  }
  if (!finishMessage(m.id, 'done', { body: `${out.reply || out.summary}${merged?.note ?? ''}${editNote}`, result: JSON.stringify(out), costUsd: cost })) return
  // Only to write down: kept for the one go once the code is done — nothing to click (`global`: the user decides, on the task).
  if (owner && isCoding(task) && out.docChange.length >= 10 && out.docScope === 'doc') await holdFromTurn(owner, task, m.id, out.docChange).catch((err) => console.error('[coding] hold', err))
  // It read the log of a hand test: its conclusion is the case's result.
  if (isCoding(task) && out.status === 'done') await (await import('./testing')).applyLogVerdict(task.id, m.id, out.summary).catch((err) => console.error('[coding] log verdict', err))
  // Asked for a test tool: kept in the work's folder; it runs only when the user turns it on.
  if (isCoding(task) && (out.testTools.length || out.testToolsBad.length) && asksOf(m).some((x) => x.body.startsWith(TOOL_ASK_HEAD))) {
    const { saveTestTools } = await import('./test-tools')
    const bad = [...out.testToolsBad, ...(await saveTestTools(task.featureId, out.testTools).catch((err: unknown) => [String(err)]))]
    if (bad.length) insertMessage({ taskId: task.id, role: 'app', body: `Tool test agent viết có lỗi: ${bad.join('; ')}. Bấm «Nhờ agent sửa tool» ở tab Test.`, state: 'done' })
  }
  // No code changed (cases rewritten, suggestions, points kept): the code, its commits, its tests and where the task stands stay as they were.
  const casesPrev = casesPrevOf(task.basis)
  // It changed code all the same (a note of the user asked for it): an ordinary turn, to approve and review.
  const fixedAnyway = Boolean(casesPrev) && out.replies.some((r) => r.action === 'fixed')
  if (fixedAnyway) patchBasis(task.id, { casesPrev: '' })
  if (casesPrev && !fixedAnyway && out.status === 'done') {
    const had = parseAgentResult(JSON.parse(task.result || 'null'))
    const testGuide = mergeGuide(had?.testGuide ?? null, out.testGuide, asksOf(m).map((x) => x.body))
    patchBasis(task.id, { casesPrev: '' })
    patchTask(task.id, { state: casesPrev as TaskState, result: JSON.stringify(had ? { ...had, cases: mergeCases(had.cases, out.cases, out.dropCases), testGuide, replies: mergeReplies(had.replies, out.replies) } : out), costUsd: task.costUsd + cost })
    await refreshStatus(task.featureId)
    if (queuedMessages(task.id).length) await startTurn(task.id)
    return
  }
  // Files the agent asked to delete, inside its worktree only.
  for (const rel of out.remove) {
    const full = path.resolve(task.worktree, rel)
    if (task.worktree && full.startsWith(task.worktree + path.sep)) await fs.rm(full, { force: true }).catch(() => {})
  }
  const feature = getFeature(task.featureId)
  const mode = feature ? modeOf(task, feature) : 'code'
  if (mode === 'investigate' && out.report) await saveReport(feature!, task, out.report, out.answerDraft).catch((err) => console.error('[coding] report', err))
  if (mode === 'analyze' && out.analysis) await saveAnalysis(feature!, out.analysis).catch((err) => console.error('[coding] analysis', err))
  if (mode === 'change' && feature) await saveChangeScan(feature, task.id, out, m.id).catch((err) => console.error('[coding] change', err))
  if (mode === 'impact' && out.report) await saveImpact(feature!, task, out.report).catch((err) => console.error('[coding] impact', err))
  // The scan is read-only: what the user settled in the discussion is written here, once each.
  if (mode !== 'code' && mode !== 'resolve' && mode !== 'sync' && out.decisions.length) await saveImpactDecisions(feature!, task, out.decisions).catch((err) => console.error('[coding] decisions', err))
  if (mode === 'plan' && out.jiraPlan) await savePlan(feature!, out.jiraPlan, out.summary).catch((err) => console.error('[coding] plan', err))
  if (mode === 'doc' && out.mockups.length) await saveMockups(feature!, out.mockups).catch((err) => console.error('[coding] mockups', err))
  if (mode === 'doc' && out.doc) {
    await saveDoc(feature!, task, out.doc, out.docTitle).catch((err) => console.error('[coding] doc', err))
    // Written again as a whole: no part is the user's own hand any more.
    patchBasis(task.id, { userParts: [] })
  } else if (mode === 'doc' && merged && merged.text !== merged.raw) {
    await saveDoc(feature!, task, merged.text, out.docTitle || docTitleOf(merged.raw)).catch((err) => console.error('[coding] doc', err))
    addUserParts(task.id, [...out.parts.map((x) => x.title), ...out.edits.map((x) => x.part)].filter((t) => askedParts(task.id, m.id).includes(t)))
  }
  // A resolve turn: what was decided per file, kept across turns (a later turn names only the files it touched).
  if (mode === 'resolve' || mode === 'sync') {
    const { saveResolutions } = await import('./resolve')
    saveResolutions(task.id, res?.structured_output as { resolutions?: unknown; impact?: unknown } | undefined)
  }
  // Blank lines that lost their indent (the agent's Edit / Write drop trailing spaces; the team rejects it): put back.
  if (mode === 'code' && feature && task.worktree) await fixBlankIndent(task.id, task.worktree, taskScope(task, feature).base)
  if (feature && beforeDoc && (mode === 'doc' || mode === 'analyze')) {
    const afterDoc = (await docFile(feature, task, mode).catch(() => ({ raw: '' }))).raw
    if (afterDoc && afterDoc !== beforeDoc) recordTurn(task.id, m, beforeDoc, afterDoc, out.settled)
  }
  const state: TaskState = out.status === 'done' ? (mode === 'code' || mode === 'doc' || mode === 'resolve' || mode === 'sync' ? 'ready' : 'reported') : out.status === 'question' ? 'question' : 'failed'
  // A turn about one part (insert images, fix a review point) often lists none or only the screen it touched:
  // the screens listed before stay, the turn's own list updates / renames the ones it names.
  if (mode === 'doc' || mode === 'analyze') out.screens = mergeScreens(task.result, out.screens ?? [])
  // Asked about cases along with other work: the answer may hold only the case asked about.
  // The cases written before stay: a turn lists the new / changed ones and names the ones to drop (a code fix used to
  // answer with only the cases about that fix, and the rest of the list was lost).
  if (mode === 'code' && (out.cases.length || out.dropCases.length)) out.cases = mergeCases(parseAgentResult(JSON.parse(task.result || 'null'))?.cases ?? [], out.cases, out.dropCases)
  else if (mode === 'code' && !out.cases.length) out.cases = parseAgentResult(JSON.parse(task.result || 'null'))?.cases ?? []
  // A turn answers only the points it was given (new Copilot comments…): the earlier ones still to settle stay — the
  // questions waiting for the user, replies for the PR, points kept as they are. A fixed Code review point needs nothing.
  if (mode === 'code') {
    out.replies = mergeReplies(parseAgentResult(JSON.parse(task.result || 'null'))?.replies ?? [], out.replies)
  }
  // A turn that says nothing of the test description leaves it as it was.
  if (mode === 'code') out.testGuide = mergeGuide(parseAgentResult(JSON.parse(task.result || 'null'))?.testGuide ?? null, out.testGuide, asksOf(m).map((x) => x.body))
  patchTask(task.id, { state, result: JSON.stringify(out), costUsd: task.costUsd + cost })
  await refreshStatus(task.featureId)
  if (mode === 'doc') await forwardPeerAsks(m, task, out).catch((err) => console.error('[coding] peer asks', err))
  // A sync turn done: the app carries the rebase on — a next commit in conflict goes back to the agent by itself.
  if (mode === 'sync' && state === 'ready' && !queuedMessages(task.id).length) {
    const { advanceSync, syncBasisOf } = await import('./sync')
    const sb = syncBasisOf(getTaskRow(task.id)?.basis ?? null)
    const { rebasing } = await import('./git')
    // The user chose to look at each commit: it waits for «Duyệt & chạy tiếp».
    if (sb?.pause && sb.op === 'rebase' && task.worktree && (await rebasing(task.worktree))) {
      insertMessage({ taskId: task.id, role: 'app', body: 'Agent sửa xong commit này — xem lại rồi bấm «Duyệt & chạy tiếp» (hoặc nhắn agent sửa).', state: 'done' })
      return
    }
    const a = await advanceSync(getTaskRow(task.id)!).catch((err: unknown) => ({ state: 'open' as const, message: err instanceof Error ? err.message.split('\n')[0] : String(err) }))
    if (a.message) insertMessage({ taskId: task.id, role: 'app', body: a.message, state: 'done' })
    if (a.state === 'again') {
      await startTurn(task.id)
      return
    }
  }
  // The user wrote while the agent worked: carry on with that, unless it is waiting on an answer.
  if (queuedMessages(task.id).length && state !== 'question') {
    await startTurn(task.id)
    return
  }
  // Code ready: a fresh, read-only reviewer looks at the change before the user does.
  if (task.uiMockup && feature) {
    // Screens drawn under the agent's own names: tied to the description's screens (clear matches), the rest told.
    const { alignMockupScreens } = await import('./mockup-screens')
    const loose = alignMockupScreens(task.id)
    const turn = parseAgentResult(JSON.parse(getTaskRow(task.id)?.result || 'null'))
    if (turn?.sharedRules.length) recordRules(task.id, [...new Set(turn.mockupOptions.map((o) => o.screen))].join(', ') || 'mockup', '', turn.sharedRules)
    const seen = (() => {
      try {
        return (JSON.parse(getTaskRow(task.id)?.basis || '{}') as { looseSeen?: string }).looseSeen ?? ''
      } catch {
        return ''
      }
    })()
    const key = loose.map((l) => l.slug).sort().join(',')
    if (key && key !== seen)
      insertMessage({ taskId: task.id, role: 'app', body: `Agent vẽ thêm màn có tên không khớp màn nào trong mô tả chức năng: ${loose.map((l) => `«${l.screen}»`).join(', ')}. Vào bước «Mô tả chức năng» → mục «Màn hình cần thiết kế», mở màn tương ứng và bấm «Là màn này» để gắn ảnh vào đúng màn.`, state: 'done' })
    if (key !== seen) patchBasis(task.id, { looseSeen: key })
    await collectMockups(feature, task).catch((err) => console.error('[coding] collect mockups', err))
  }
  // Once on Confluence, a document is reviewed by the Code review module (each publish queues a round there), not here.
  const external = mode === 'doc' && Boolean(parsePublish(getTaskRow(task.id)?.publish ?? '')?.review?.itemId)
  // The turn only rewrote the test cases (asked from the Testing step): the code did not change, nothing to review.
  const asked = asksOf(m)
  const casesOnly = mode === 'code' && asked.length > 0 && asked.every((x) => x.body.startsWith(CASES_ONLY_TAG))
  // It left nothing to commit or push (read a test's log, answered a question): nothing to review, the task goes back to its PR.
  if (mode === 'code' && state === 'ready' && !casesOnly && !task.uiMockup) {
    const { settleReady } = await import('./pr')
    const now = getTaskRow(task.id)
    if (now) await settleReady(now).catch((err) => console.error('[coding] settle', err))
    if (['pushed', 'pr'].includes(getTaskRow(task.id)?.state ?? '')) return
  }
  // A document the user is editing waits for them to ask (userEditing).
  if (state === 'ready' && !casesOnly && !task.uiMockup && (mode === 'code' || (mode === 'doc' && !external && !userEditing(task.id, m.id))) && reviewsSinceUser(task.id) < reviewCap(mode)) await startReview(task.id)
}

/** How often each task's PR is asked for new comments (one GitHub query each). */
const PR_POLL_MS = 3 * 60_000

/** The user is looking at a PR with something nobody handled: read it at the next tick, not minutes later. */
export const pollPrSoon = (taskId: number) => void g.__prPolled?.delete(taskId)

/** A task whose PR the ticker looks after. */
export const advisable = (t: { mode: string; branch: string; worktree: string; state: string }) => t.mode === 'code' && !!t.branch && !!t.worktree && ['pr', 'ready', 'committed', 'pushed'].includes(t.state)

/** What the ticker handed to the agent already, one entry per try (see autoAdviceAction). */
export function prAutoOf(basis: string | null): number[] {
  try {
    return (JSON.parse(basis || '{}') as { prAuto?: number[] }).prAuto ?? []
  } catch {
    return []
  }
}

/**
 * New comments on a task's open PR (Copilot, teammates) and Code review points go to its agent as they come, without a
 * click: it checks each and suggests, the user decides; nothing is changed or sent to GitHub by itself.
 */
async function tickPrComments(): Promise<void> {
  const polled = (g.__prPolled ??= new Map<number, number>())
  const now = Date.now()
  const { autoAdviceAction } = await import('@/app/m/coding/actions')
  for (const f of listFeatures('active'))
    for (const t of listTasks(f.id)) {
      if (!advisable(t)) continue
      if (now - (polled.get(t.id) ?? 0) < PR_POLL_MS) continue
      polled.set(t.id, now)
      // Busy (a turn, a review or messages waiting): next time.
      if (preparing.has(t.id) || queuedMessages(t.id).length || listMessages(t.id).some((m) => (m.role === 'agent' || m.role === 'review') && m.state === 'running')) continue
      const r = await autoAdviceAction(t.id).catch((err: unknown) => ({ ok: false, message: String(err) }))
      if (!r.ok) console.error('[coding] pr comments', t.id, r.message)
    }
}

/** restoreBlankIndent, told in the task's thread when it rewrote something. */
async function fixBlankIndent(taskId: number, worktree: string, base: string): Promise<void> {
  const { restoreBlankIndent } = await import('./blank-indent')
  const fixed = await restoreBlankIndent(worktree, base).catch((err) => (console.error('[coding] blank indent', err), [] as string[]))
  // End of an agent turn (and before a review): the worktree as the module leaves it — later edits are outside ones.
  await import('./outside').then((m) => m.noteTree(worktree)).catch(() => {})
  // The content the turn's tests ran on is remembered now: the same bytes written again later (xcodegen) are no change.
  await import('./sdk-local').then((m) => m.codeChangedAt(worktree, base)).catch(() => {})
  if (fixed.length) insertMessage({ taskId, role: 'app', body: `App đã trả lại thụt lề cho các dòng trắng (quy tắc repo: không xoá khoảng trắng của dòng trắng) ở ${fixed.length} file: ${fixed.map((f) => `\`${path.basename(f)}\``).join(', ')}.`, state: 'done' })
}

/** Each repo's own scope (iOS Classic only a part…), told to every agent of the work. */
function workScope(feature: NonNullable<ReturnType<typeof getFeature>>): string {
  return scopeLines(featureRepos(feature).map((r) => ({ name: getRepo(r.repoId)?.name ?? r.repoId, scope: r.scope })))
}

/** A work brought in half-way: the analysis says what is done, in progress and left, from the code itself. */
export async function inProgressLines(feature: NonNullable<ReturnType<typeof getFeature>>): Promise<string> {
  const ip = parseSteps(feature.steps).inProgress
  if (!ip) return ''
  return [
    '## Việc đang làm dở — phân tích theo hiện trạng',
    'Việc này đã có tài liệu (docs/refs/) và đã code một phần trước khi vào module này. Đừng phân tích như làm từ đầu:',
    '- App đã đọc git sẵn cho bạn (mục "Hiện trạng git" bên dưới): commit trên nhánh cha từng repo (kèm file mỗi commit) và các nhánh task. Dùng danh sách đó, đọc code bằng Read / Grep (repo khác: theo đường dẫn ở trên), đối chiếu với tài liệu.',
    '- Lệnh git chỉ chạy được ở THƯ MỤC HIỆN TẠI, gọi thẳng từng lệnh: `git log …`, `git show <sha>`, `git diff A...B` — không `cd`, không `git -C`, không nối `&&` / `|` / `;`, không `git branch` (bị chặn). Repo khác không chạy git được: dùng danh sách bên dưới + Read.',
    '- Trong bản phân tích có mục `## Hiện trạng` với bảng cho TỪNG repo: yêu cầu · trạng thái (Đã làm / Đang làm / Chưa làm / Không làm (phạm vi)) · dẫn chứng (file: symbol, nhánh, commit) · chỗ code đang lệch tài liệu.',
    '- Repo chưa có dòng code nào của việc (vd iOS Classic): mọi yêu cầu trong phạm vi là "Chưa làm" — vẫn chỉ ra file / màn cần sửa; phần app kia đã làm là mẫu tham chiếu cho logic dùng chung.',
    '- Đề xuất task (`tasks`) cho phần còn lại (đang làm dở + chưa làm), không lặp lại phần đã xong.',
    '- Phần ĐÃ LÀM còn việc (code lệch tài liệu, lỗi thấy được, US đã làm mà thiếu test): thêm ĐÚNG MỘT task "Rà soát & sửa code đã làm" cho mỗi repo có việc như vậy, đặt ĐẦU danh sách task của repo đó (task SDK vẫn trước task app). `note` liệt kê từng mục cần sửa / test cần viết (US · file: symbol · lệch gì / lỗi gì / thiếu test nào) — task này chỉ đưa code đã có về đúng tài liệu và đủ test, không làm US mới; các task khác tách nhánh sau khi nó merge (trừ khi không đụng phần code cũ). Repo không có mục nào như vậy: không thêm task rà soát.',
    ip.note ? `- Người dùng mô tả hiện trạng: ${ip.note}` : '',
    await inProgressGit(feature),
  ]
    .filter(Boolean)
    .join('\n')
}

/** What git says about a half-done work, read by the app (the agent cannot run git outside its own folder). */
async function inProgressGit(feature: NonNullable<ReturnType<typeof getFeature>>): Promise<string> {
  const cfg = getCodingConfig()
  const out: string[] = ['### Hiện trạng git (app đọc từ origin)']
  for (const fr of featureRepos(feature)) {
    const repo = getRepo(fr.repoId)
    if (!repo) continue
    const main = syncOf(cfg, fr.repoId).from
    const parent = `refs/remotes/origin/${fr.baseRef}`
    out.push(`#### ${repo.name} — nhánh cha \`${fr.baseRef}\` (so với \`${main}\`)`)
    const mb = await mergeBase(repo.localPath, parent, `refs/remotes/origin/${main}`).catch(() => null)
    if (!mb) {
      out.push('- (không đọc được nhánh cha / nhánh gốc trên origin)')
      continue
    }
    const commits = await commitsWithFiles(repo.localPath, mb, parent, 80)
    out.push(commits.length ? `- ${commits.length >= 80 ? '80 commit mới nhất' : `${commits.length} commit`} của việc trên nhánh cha (cũ → mới):` : '- Nhánh cha chưa có commit nào của việc.')
    for (const c of commits) out.push(`  - \`${c.sha}\` ${c.date} ${c.subject}${c.files.length ? ` — ${c.files.slice(0, 12).join(', ')}${c.files.length > 12 ? ` (+${c.files.length - 12})` : ''}` : ''}`)
    const branches = await taskBranchesOf(repo.localPath, fr.baseRef, main, taskPrefixesOf(cfg, fr.repoId)).catch(() => [])
    if (!branches.length) {
      out.push('- Nhánh task: không có.')
      continue
    }
    out.push('- Nhánh task:')
    for (const b of branches.slice(0, 20)) {
      out.push(`  - \`${b.branch}\` — ${b.merged ? 'đã merge vào nhánh cha' : `chưa merge, ${b.ahead} commit chưa vào nhánh cha`} (${b.date})`)
      if (b.merged) continue
      for (const c of await commitsWithFiles(repo.localPath, parent, `refs/remotes/origin/${b.branch}`, 15)) out.push(`    - \`${c.sha}\` ${c.subject}${c.files.length ? ` — ${c.files.slice(0, 8).join(', ')}${c.files.length > 8 ? ` (+${c.files.length - 8})` : ''}` : ''}`)
    }
  }
  return out.join('\n')
}

/* ── the other app (iOS Lite ↔ iOS Classic) ─────────────────────────────── */

/**
 * A work built in two apps: the other app's code, for the code agent and its
 * reviewer to compare the shared business logic against — a throwaway
 * detached copy of its newest task branch on origin (else its parent branch),
 * never committed or pushed. Nothing when the work has a single app.
 */
async function peerApps(feature: NonNullable<ReturnType<typeof getFeature>>, task: NonNullable<ReturnType<typeof getTaskRow>>): Promise<{ text: string; dirs: string[] }> {
  const cfg = getCodingConfig()
  const apps = featureRepos(feature).filter((r) => !isLibraryRepo(getRepo(r.repoId)?.name ?? ''))
  if (apps.length < 2 || !apps.some((a) => a.repoId === task.repoId)) return { text: '', dirs: [] }
  const lines: string[] = []
  const dirs: string[] = []
  const team = await readTeam(feature.folder).catch(() => [])
  for (const a of apps.filter((x) => x.repoId !== task.repoId)) {
    const repo = getRepo(a.repoId)
    if (!repo) continue
    const mine = listTasks(feature.id).filter((t) => t.mode === 'code' && t.repoId === a.repoId && t.branch && !t.uiMockup)
    const theirs = team.flatMap((m) => m.tasks.filter((t) => t.mode === 'code' && t.repo === repo.name && t.branch).map((t) => ({ branch: t.branch, title: t.title, state: t.state, updatedAt: t.updatedAt })))
    const branches = [...mine.map((t) => ({ branch: t.branch, title: t.title, state: t.state as string, updatedAt: t.updatedAt })), ...theirs].sort((x, y) => y.updatedAt - x.updatedAt)
    const remote = await listRemoteBranches(repo.localPath).catch(() => [] as string[])
    const ref = branches.find((b) => remote.includes(b.branch))?.branch ?? a.baseRef
    try {
      const dir = await ensureDetachedWorktree(repo.localPath, cfg.worktreeRoot, `peer_${task.id}_${repo.id}`, ref)
      dirs.push(dir)
      lines.push(
        `- App kia: **${repo.name}** — code để đối chiếu logic dùng chung (bản sao CHỈ ĐỌC, KHÔNG sửa): ${dir} (nhánh \`${ref}\`). TDD: \`${docFileFor(repo.name)}\`, mô tả chức năng: \`${specFileFor(repo.name)}\` trong thư mục dùng chung.${branches.length ? ` Nhánh task của app kia: ${branches.map((b) => `\`${b.branch}\` (${b.title} — ${b.state})`).join(', ')}.` : ' App kia chưa có nhánh task.'}`,
      )
    } catch (err) {
      lines.push(`- App kia: **${repo.name}** — chưa lấy được code (${gitSays(err)}); đối chiếu theo TDD \`${docFileFor(repo.name)}\` và mô tả chức năng \`${specFileFor(repo.name)}\`.`)
    }
    // Coding this app's UI mockup: the other app's mockup (its sketches chosen, its mockup branch) shows how the screens were settled.
    if (task.uiMockup) {
      const sk = peerSketches(feature.id, task.repoId).filter((p) => p.repoId === a.repoId)
      if (sk.length) lines.push(`- Phác thảo ${repo.name} đã chốt (trong thư mục dùng chung — mở xem): ${sk.map((p) => `«${p.screen}» phương án ${p.option.option} \`${p.option.file}\`${p.frames.length ? ` + ${p.frames.length} khung trạng thái (${p.frames.map((f) => `\`${f.file}\``).join(', ')})` : ''}`).join('; ')}.`)
      const mock = listTasks(feature.id).find((t) => t.uiMockup && t.repoId === a.repoId && t.branch && t.state !== 'merged')
      if (mock) {
        try {
          const dir = await ensureDetachedWorktree(repo.localPath, cfg.worktreeRoot, `peermock_${task.id}_${repo.id}`, mock.branch, true)
          dirs.push(dir)
          lines.push(`- Code UI mockup của ${repo.name} (bản sao CHỈ ĐỌC, KHÔNG sửa): ${dir} (nhánh \`${mock.branch}\`, phần đã commit) — tham khảo cách xử lý trạng thái, dữ liệu mẫu, luồng màn; KHÔNG chép giao diện: style / component theo app này.`)
        } catch {
          // Not committed yet / no such branch here: the sketches above are enough.
        }
      }
      if (sk.length || mock) lines.push('- Mockup: GIỮ GIỐNG app kia luồng xử lý, các trạng thái, thông tin và thứ tự, chỗ thêm UI mới, quy tắc chặn / cho phép; style / component theo app này. Chỗ cố ý khác thì ghi rõ trong `summary`.')
    }
  }
  if (!lines.length) return { text: '', dirs: [] }
  return {
    text: ['## Logic dùng chung với app kia', 'Việc này làm cho cả hai app: code và kiến trúc khác nhau nhưng LOGIC NGHIỆP VỤ phải giống nhau (định nghĩa, thứ tự xử lý, quy tắc chọn / chặn, mặc định, trường hợp biên, dữ liệu ghi lên server). Đối chiếu với app kia; thấy lệch thì báo rõ (quy tắc nào, mỗi bên làm gì) — không sửa app kia. Xem `team/products.md`.', ...lines].join('\n'),
    dirs,
  }
}

/* ── change requests ───────────────────────────────────────────────────── */

/** The open requests the turn's prompt carried (otherChanges). */
function checkedWithOf(basis: string): string[] | undefined {
  try {
    return (JSON.parse(basis || '{}') as { checkedWith?: string[] }).checkedWith
  } catch {
    return undefined
  }
}

/** What the other open change requests still have to do, for a turn that writes this one's items; notes which were compared. */
async function otherChanges(feature: NonNullable<ReturnType<typeof getFeature>>, taskId: number): Promise<string> {
  const cr = await changeOfTask(feature.folder, taskId)
  if (!cr) return ''
  const all = await listChanges(feature.folder)
  patchBasis(taskId, { checkedWith: othersOpen(all, cr).map((c) => c.id) })
  const text = othersBlock(all, cr)
  return text ? `\n\n${text}` : ''
}

/** What the change-request agent needs to place its items: every document with its parts, every task with its branch. */
async function changeContext(feature: NonNullable<ReturnType<typeof getFeature>>): Promise<string> {
  const docs: string[] = []
  const add = async (label: string, file: string) => {
    const raw = await fs.readFile(file, 'utf8').catch(() => '')
    if (!raw) return
    docs.push(`- ${label} — \`${path.relative(feature.folder, file)}\`, các phần: ${splitSections(raw).map((p) => `«${p.title}»`).join(', ')}`)
  }
  await add('Bản phân tích (doc: analysis)', path.join(feature.folder, 'docs', 'analysis.md'))
  const noSpec = await noSpecRepos(feature)
  for (const fr of featureRepos(feature)) {
    const name = getRepo(fr.repoId)?.name ?? fr.repoId
    if (noSpec.includes(fr.repoId)) docs.push(`- ${name}: người dùng đã chọn KHÔNG cần mô tả chức năng — không tạo mục \`doc: spec\` cho app này`)
    else await add(`Mô tả chức năng ${name} (doc: spec, repo: ${name})`, path.join(feature.folder, specFileFor(name)))
    await add(`TDD ${name} (doc: tdd, repo: ${name})`, path.join(feature.folder, docFileFor(name)))
  }
  const tasks = listTasks(feature.id)
    .filter((t) => t.mode === 'code' && t.branch)
    .map((t) => `- \`${t.branch}\` · ${getRepo(t.repoId)?.name ?? t.repoId} · ${t.title} — ${TASK_STATE_LABEL[t.state]}`)
  const team = (await readTeam(feature.folder)).flatMap((m) => m.tasks.filter((t) => t.mode === 'code' && t.branch).map((t) => `- \`${t.branch}\` · ${t.repo} · ${t.title} — ${t.state} (của ${m.member})`))
  return [
    '## Tài liệu hiện có (tên phần dùng cho `items[].part`)',
    docs.length ? docs.join('\n') : '- (chưa có tài liệu nào)',
    '',
    '## Task code (nhánh dùng cho `items[].task`)',
    [...tasks, ...team].join('\n') || '- (chưa có task code)',
  ].join('\n')
}

/**
 * The scan of a change request done: its report and items go into the
 * request's file. A later chat turn only talks (answers, drafts for other
 * teams) and leaves report and items as they are — unless the user asked to
 * fold the discussion in (UPDATE_ITEMS_TAG).
 */
async function saveChangeScan(feature: NonNullable<ReturnType<typeof getFeature>>, taskId: number, out: AgentResult | null, msgId = 0) {
  const cr = await changeOfTask(feature.folder, taskId)
  if (!cr) return
  const at = new Date().toISOString()
  const threads = addDrafts(threadsOf(cr), out?.drafts ?? [], at)
  const msgs = listMessages(taskId)
  const idx = msgId ? msgs.findIndex((m) => m.id === msgId) : -1
  const before = idx > 0 ? msgs.slice(0, idx) : []
  const prevAgent = [...before].reverse().findIndex((m) => m.role === 'agent')
  const asks = (prevAgent >= 0 ? before.slice(before.length - prevAgent) : before).filter((m) => m.role === 'user')
  const update = writesItems(before, asks.map((m) => m.body))
  if (!update) {
    // A thread handed to the agent: its reading goes into that thread, beside the answer it read.
    const about = [...new Set(asks.flatMap((m) => threadsOfAsk(m.body)))]
    const said = out?.reply || out?.summary || ''
    const hands = cr.auto !== false
    let agreedNow = 0
    for (const id of about) {
      const t = threads.find((x) => x.id === id)
      const n = out?.threadNotes.find((x) => x.thread === id)
      // Just this thread (the user asked about it): the full reply goes in; several at once: each thread's own note.
      const note = about.length === 1 ? said || n?.note || '' : n?.note || ''
      if (t && note) t.messages.push({ from: 'agent', text: note, at })
      // Hands-off: a thread the agent finds settled is agreed with its proposed outcome (the user can reopen it).
      if (t && hands && n?.agreed && n.outcome && t.status !== 'agreed' && !out?.drafts.some((d) => d.thread === id)) {
        t.status = 'agreed'
        t.outcome = n.outcome
        t.byAgent = true
        agreedNow++
      }
    }
    if (!out?.drafts.length && !(about.length && said) && !agreedNow) return
    const next = { ...cr, threads, drafts: [] }
    // Every talk agreed: fold the outcomes into the items now, and apply them when that is done.
    if (hands && agreedNow && threads.length && threads.every((t) => t.status === 'agreed')) {
      insertMessage({ taskId, role: 'user', body: updateItemsMessage(next), state: 'queued' })
      await writeAgreedDecision(feature.folder, next, feature.jiraKey).catch(() => {})
      await saveChange(feature.folder, { ...next, status: 'scanning', applyNext: true })
      return
    }
    await saveChange(feature.folder, next)
    return
  }
  const applyNext = Boolean(cr.applyNext && out && out.status !== 'blocked')
  const checkedWith = out && out.status !== 'blocked' ? checkedWithOf(getTaskRow(taskId)?.basis ?? '') : undefined
  const saved: ChangeRequest = {
    ...cr,
    ...(checkedWith ? { checkedWith } : {}),
    applyNext: false,
    // The items now carry these outcomes.
    syncedOutcomes: out && out.status !== 'blocked' ? outcomesKey(threads) : cr.syncedOutcomes,
    threads,
    drafts: [],
    // A failed follow-up turn does not undo a scan that already gave its items.
    status: out && out.status !== 'blocked' ? 'ready' : cr.items.length ? 'ready' : 'failed',
    summary: out?.summary || cr.summary,
    report: out?.report || cr.report,
    // A turn that only answered (no items back) keeps the list; a re-scan keeps what was already ticked off (same title).
    items: !out?.changeItems.length ? cr.items : out.changeItems.map((it, i) => {
      const prev = cr.items.find((x) => x.title === it.title && x.state !== 'todo')
      return { ...it, n: i + 1, state: prev?.state ?? 'todo', why: prev?.why ?? '', at: prev?.at ?? at, ...(prev?.mergedInto ? { mergedInto: prev.mergedInto } : {}) }
    }),
  }
  await saveChange(feature.folder, saved)
  // Items of other open requests this one carries now: ticked off there, after this one is safely written.
  if (out?.replaces.length) {
    const merged = replaceItems(await listChanges(feature.folder), saved, out.replaces, at)
    for (const c of merged) await saveChange(feature.folder, c)
    if (merged.length)
      insertMessage({ taskId, role: 'app', body: `Đã bỏ phần trùng với CR khác: ${merged.map((c) => `${c.id} mục ${c.items.filter((i) => i.mergedInto === saved.id && i.at === at).map((i) => i.n).join(', ')}`).join('; ')}. Cần giữ riêng thì bấm «Mở lại» ở mục đó.`, state: 'done' })
  }
  // Hands-off: the items now carry what was agreed — apply the document ones (undo stays possible).
  if (applyNext) {
    const apply = changeApplier()
    const r = apply ? await apply(feature.id, cr.base).catch((err) => ({ ok: false, message: (err as Error).message })) : { ok: false, message: 'bấm “Áp dụng tất cả mục tài liệu” ở màn thay đổi yêu cầu.' }
    if (!r.ok) insertMessage({ taskId, role: 'app', body: `Không tự áp dụng mục tài liệu được: ${r.message}`, state: 'done' })
  }
}

/** Before a document is rewritten: its current text kept in docs/history/<doc>/<stamp>-<member>.md. */
async function snapshot(feature: NonNullable<ReturnType<typeof getFeature>>, file: string, next: string) {
  const old = await fs.readFile(file, 'utf8').catch(() => '')
  if (!old.trim() || stripFrontMatter(old).trim() === next.trim()) return
  const d = new Date()
  const p2 = (n: number) => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`
  const dir = path.join(feature.folder, 'docs', 'history', path.basename(file, '.md'))
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${stamp}-${memberSlug(getCodingConfig().member)}.md`), old)
}

/** Impact scan after a sync: per repo, the new code that came into the work's branch (from..to). */
export function impactRanges(basis: string): Record<string, { from: string; to: string; source: string }> | null {
  try {
    const r = (JSON.parse(basis || '{}') as { ranges?: Record<string, { from: string; to: string; source: string }> }).ranges
    return r && Object.keys(r).length ? r : null
  } catch {
    return null
  }
}

/** Where the app writes each repo's new code (patch) for an impact scan: outside every worktree, under the worktree root. */
const impactPatchDir = (root: string, taskId: number) => path.join(root, `.impact_${taskId}`)

async function impactRangeLines(feature: NonNullable<ReturnType<typeof getFeature>>, task: NonNullable<ReturnType<typeof getTaskRow>>, workdir: string, others: Array<{ name: string; dir: string; base: string }>): Promise<string> {
  const ranges = impactRanges(task.basis) ?? {}
  const pd = impactPatchDir(getCodingConfig().worktreeRoot, task.id)
  const lines = [
    '- Code mới vừa đồng bộ vào nhánh của việc — quét MỘT lượt cho mọi repo dưới đây (bản sao CHỈ ĐỌC của nhánh việc lúc này).',
    '- App đã đọc git sẵn: danh sách commit (kèm file) ở dưới, toàn bộ diff của từng repo trong file `.diff` (đọc bằng Read, file dài thì đọc từng đoạn bằng offset / limit). Đọc code quanh chỗ đổi bằng Read / Grep theo đường dẫn tuyệt đối của repo.',
    '- Bash KHÔNG cần cho lượt này: không `cd`, không `git -C`, không nối `&&` / `|` / `;` (bị chặn). Nếu cần, `git log` / `git show <sha>` chỉ chạy được ở thư mục hiện tại, từng lệnh một.',
  ]
  for (const fr of featureRepos(feature)) {
    const rg = ranges[fr.repoId]
    if (!rg) continue
    const name = getRepo(fr.repoId)?.name ?? fr.repoId
    const dir = fr.repoId === task.repoId ? workdir : others.find((o) => o.name === name)?.dir ?? ''
    const branches = listTasks(feature.id).filter((t) => t.mode === 'code' && t.branch && t.repoId === fr.repoId)
    lines.push(
      `  - **${name}** (\`${dir}\`, nhánh \`${fr.baseRef}\`, lấy code mới từ \`${rg.source}\`, ${rg.from.slice(0, 12)}..${rg.to.slice(0, 12)}): diff \`${path.join(pd, `${fr.repoId}.diff`)}\`. Nhánh task: ${branches.map((t) => `\`${t.branch}\` (${t.title})`).join(', ') || 'chưa có'}`,
    )
    const repoPath = getRepo(fr.repoId)?.localPath
    const commits = repoPath ? await commitsWithFiles(repoPath, rg.from, rg.to, 150) : []
    for (const c of commits) lines.push(`    - \`${c.sha}\` ${c.date} ${c.subject}${c.files.length ? ` — ${c.files.slice(0, 10).join(', ')}${c.files.length > 10 ? ` (+${c.files.length - 10})` : ''}` : ''}`)
    if (commits.length >= 150) lines.push('    - … (chỉ 150 commit mới nhất; đủ thay đổi trong file diff)')
  }
  if (Object.keys(ranges).length > 1) lines.push('- Nhiều repo: xem cả ảnh hưởng CHÉO (SDK đổi API mà app dùng, logic dùng chung Lite ↔ Classic bị lệch) — nêu riêng trong báo cáo.')
  return lines.join('\n')
}

/**
 * A new task worktree made ready to build, once: the repo's setup command from
 * Cấu hình (iOS Classic generates its project and pods). Run by the app, not
 * the agent (its tools stop at xcodebuild); a failure is said in the chat and
 * the agent goes on (it will report what does not build).
 */
async function prepareWorktree(taskId: number, workdir: string, setup: string, env: Record<string, string> = {}) {
  if (!setup.trim()) return
  const mark = path.join(path.dirname(workdir), `.setup-${path.basename(workdir)}`)
  if (await fs.stat(mark).then(() => true, () => false)) return
  try {
    await run('/bin/bash', ['-lc', setup], { cwd: workdir, timeout: 30 * 60_000, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env } })
    await fs.writeFile(mark, new Date().toISOString())
    insertMessage({ taskId, role: 'app', body: `Đã chuẩn bị worktree: ${setup}`, state: 'done' })
    await import('./outside').then((m) => m.noteTree(workdir)).catch(() => {})
  } catch (err) {
    const e = err as { stderr?: string; message?: string }
    insertMessage({ taskId, role: 'app', body: `Chuẩn bị worktree lỗi (${setup}): ${(e.stderr || e.message || '').slice(-600)}`, state: 'done' })
  }
}

/* ── part-by-part feedback ─────────────────────────────────────────────── */

const SECTION_LOG = '-section'
const run = promisify(execFile)

/** The document a part edit works on: the analysis, or the doc task's file. */
async function docFile(feature: NonNullable<ReturnType<typeof getFeature>>, task: NonNullable<ReturnType<typeof getTaskRow>>, mode: TaskMode): Promise<{ file: string; raw: string }> {
  const file = mode === 'analyze' ? path.join(feature.folder, 'docs', 'analysis.md') : docPath(feature, task)
  let raw = await fs.readFile(file, 'utf8').catch(() => '')
  if (!raw && mode === 'analyze') raw = parseResult(task.result)?.analysis ?? ''
  return { file, raw }
}

function parseResult(raw: string): AgentResult | null {
  try {
    return parseAgentResult(JSON.parse(raw))
  } catch {
    return null
  }
}

/**
 * The team's writing rules for a document (Văn phong, Luôn cắt and the rules per part — from the stage
 * file), for the turns that change parts of it and for its reviewer: the stage file is read only by
 * the long writing session, so without them a fix turn writes back what the guide cuts.
 */
async function writingRules(task: { docKind?: string }): Promise<string> {
  const md = await fs.readFile(path.join(KIT, 'stages', isSpec(task) ? 'spec.md' : 'doc.md'), 'utf8').catch(() => '')
  const want = isSpec(task) ? ['Văn phong', 'Luôn cắt', 'Theo từng mục'] : ['Văn phong', 'Luôn cắt', 'Repo iOS']
  return md
    .split(/^(?=## )/m)
    .filter((b) => want.some((w) => b.startsWith(`## ${w}`)))
    .map((b) => b.trim().replace(/^## /, '### '))
    .concat(isSpec(task) && getCodingConfig().member ? [`Người làm tài liệu: ${memberSlug(getCodingConfig().member)}`] : [])
    .join('\n\n')
}

const oneLine = (t: string, max = 220) => {
  const x = t.replace(/\s+/g, ' ').trim()
  return x.length > max ? `${x.slice(0, max)}…` : x
}

async function sectionPrompt(task: NonNullable<ReturnType<typeof getTaskRow>>, feature: NonNullable<ReturnType<typeof getFeature>>, mode: TaskMode, queued: MessageRow[]): Promise<string> {
  const { raw } = await docFile(feature, task, mode)
  const text = stripFrontMatter(raw).trim()
  const parts = splitSections(text)
  const reviews = mode === 'analyze' ? await reviewsFor(feature, 'analysis', 'analysis') : await reviewsFor(feature, `doc:${task.id}`, sharedDocKey(feature, docPath(feature, task)))
  const approved = parts.filter((p) => sectionState(p, reviews[p.id]) === 'ok').map((p) => p.title)
  const asks = queued.map((q) => parseSectionMessage(q.body)).filter((x): x is { title: string; text: string } => Boolean(x))
  const targets = [...new Set(asks.map((a) => a.title))]
  // The talk before this turn (the asks themselves left out: they are what to answer now).
  const prior = listMessages(task.id).filter((x) => !queued.some((q) => q.id === x.id))
  const threads = partThreads(talkRows(prior), parseSectionMessage)
  const findings = docFindingsOf(task.id)?.items ?? []
  // About the reviewer's points: everything said on them before, word for word — what was agreed there is decided.
  const pointTalk = targets
    .map((t) => {
      const ids = [...new Set(asks.filter((a) => a.title === t).flatMap((a) => pointIdsOf(a.text)))]
      return ids.length ? pointTalkText(threads.get(t) ?? [], t, ids.map((id) => findings.find((x) => x.id === id) ?? { id })) : ''
    })
    .filter(Boolean)
  // A follow-up typed in the chat: the latest talk on that part, word for word (not just the agent's last answer).
  const going = targets.filter((t) => asks.some((a) => a.title === t && isContinuation(a.text)))
  const partTalk = going.map((t) => partTalkText(threads.get(t) ?? [], t)).filter(Boolean)
  // Fixing the reviewer's points: every part the point touches may change, approved ones too.
  const onPoints = asks.some((a) => isPointAsk(a.text))
  // «Cập nhật đồng bộ»: the whole document made consistent in this one turn — a fix held to one part put others out of step.
  const sync = asks.some((a) => impactAsked(a.text))
  // Typed in the chat: about whatever it names, not only the part whose talk it carries on.
  const chat = asks.some((a) => isContinuation(a.text))
  const wide = onPoints || sync || chat
  // Parts the user wrote stay theirs unless asked about (finalizeSections drops such edits): said here, so the agent reports instead.
  const byHand = sync && !onPoints && mode === 'doc' ? userPartsOf(task.id).filter((t) => !targets.includes(t)) : []
  // Earlier feedback on the same parts, so the agent does not undo what was agreed (a part whose talk is carried on gets it whole above).
  const history = prior
    .filter((x) => x.role === 'user' && x.state === 'done')
    .map((x) => parseSectionMessage(x.body))
    .filter((x): x is { title: string; text: string } => Boolean(x && targets.includes(x.title) && !going.includes(x.title)))
    // The last few only, one line each: a long run of old asks worded like the new one buried it — the agent
    // answered the old ones instead.
    .slice(-8)
    .map((h) => ({ title: h.title, text: oneLine(h.text.replace(/\n*\(Chỉ sửa đúng đoạn này[\s\S]*?\)/, '')) }))
  const ask = asks.map((a, i) => `${asks.length > 1 ? `${i + 1}. ` : '- '}Phần «${a.title}»: ${a.text}`)
  // The reviewer's points still open on these parts: the fix may settle some it was not asked about (said in `settled`).
  const states = mode === 'doc' ? partStatesOf(task.id, raw) : {}
  const openPoints = findings.filter((x) => x.part && targets.includes(x.part) && pointStatus(x, states[x.part]) === 'open')
  const what = mode === 'analyze' ? `bản phân tích yêu cầu của ${feature.jiraKey}` : `tài liệu "${task.title}" của ${feature.jiraKey}`
  const fence = '"""'
  return [
    `# Sửa theo góp ý — ${what}`,
    '',
    onPoints
      ? `Người dùng đang duyệt ${what} theo từng phần và vừa nhờ xử lý góp ý của reviewer. Sửa ở MỌI phần góp ý cần đổi (xem "Khi xử lý góp ý của reviewer"); trả chỗ sửa trong \`edits\` (sửa nhỏ) hoặc cả phần trong \`parts\` (viết lại phần lớn), app tự ghép vào tài liệu — các phần khác giữ nguyên.`
      : sync
        ? `Người dùng đang duyệt ${what} theo từng phần; vài phần đang lệch nhau sau các lần sửa trước và người dùng nhờ ĐỒNG BỘ CẢ TÀI LIỆU trong một lượt. Sửa mọi phần cần đổi để tài liệu khớp nhau; trả chỗ sửa trong \`edits\` (sửa nhỏ) hoặc cả phần trong \`parts\` (viết lại phần lớn), app tự ghép vào tài liệu — chỗ không liên quan giữ nguyên văn.`
        : chat
        ? `Người dùng đang duyệt ${what} và nhắn từ khung chat (nối tiếp trao đổi về một phần). Sửa MỌI chỗ tin nhắn nói tới, kể cả ở phần khác; trả chỗ sửa trong \`edits\` (sửa nhỏ) hoặc cả phần trong \`parts\` (viết lại phần lớn), app tự ghép vào tài liệu — chỗ không liên quan giữ nguyên.`
        : `Người dùng đang duyệt ${what} theo từng phần và vừa góp ý. Sửa ĐÚNG phần được góp ý; trả chỗ sửa trong \`edits\` (sửa nhỏ) hoặc cả phần trong \`parts\` (viết lại phần lớn), app tự ghép vào tài liệu — các phần khác giữ nguyên.`,
    `Bạn ở bản sao CHỈ ĐỌC của repo (và các thư mục được thêm: thư mục dùng chung ${feature.folder}, coding-kit). Không sửa file. Cần kiểm chứng thì đọc nhanh đúng chỗ (grep / đọc vài file) — KHÔNG phân tích lại từ đầu. Mỗi lần gọi Bash một lệnh.`,
    mode === 'doc' && !isSpec(task) ? peerDocLine(feature, task, getRepo(task.repoId)?.name ?? '') : '',
    '',
    '## Góp ý cần xử lý BÂY GIỜ',
    ...ask,
    '',
    'Chỉ xử lý và trả lời đúng góp ý trên. `reply` nói về góp ý này, không nhắc lại góp ý cũ.',
    '',
    '## Danh sách phần (tên dùng trong `parts.title`)',
    ...parts.map((p) => `- «${p.title}»${approved.includes(p.title) ? (wide ? ' — ĐÃ DUYỆT (chỉ đổi khi góp ý cần)' : ' — ĐÃ DUYỆT, không đổi') : ''}${targets.includes(p.title) ? ' — CẦN SỬA' : ''}${byHand.includes(p.title) ? ' — NGƯỜI DÙNG TỰ VIẾT (không sửa; cần đổi thì ghi vào `impacts`)' : ''}`),
    '',
    workScope(feature),
    '',
    '## Quy tắc',
    '- Sửa vài câu / AC / dòng bảng: trả `edits` — `find` chép NGUYÊN VĂN đoạn cũ (đủ dài để chỉ khớp một chỗ trong phần), `replace` là đoạn mới. KHÔNG chép lại cả phần chỉ để đổi vài dòng.',
    '- Viết lại phần lớn một phần: `parts[].markdown` là TOÀN BỘ nội dung mới của phần, bắt đầu bằng đúng dòng tiêu đề hiện có (giữ nguyên số thứ tự / cấp tiêu đề). Giữ ngôn ngữ, văn phong, định dạng của tài liệu.',
    '- Chỉ sửa phần khác (`edits` / `parts`) khi góp ý buộc phần đó phải đổi theo; phần ĐÃ DUYỆT chỉ đổi khi thật sự bắt buộc, và nói rõ trong `reply`.',
    sync
      ? '- Đồng bộ: chốt trước bản đúng của từng điểm lệch (theo nội dung mới nhất đã sửa và điều người dùng đã chốt), rồi sửa MỌI chỗ nói khác đi. Sửa xong, đọc lại TOÀN BỘ tài liệu với các chỗ sửa đã ghép: còn chỗ nào lệch vì lần sửa này thì sửa luôn trong lượt này. `impacts` CHỈ ghi phần bạn không tự quyết được (hai cách hiểu đều hợp lý, hoặc phần người dùng tự viết) — `why` nói rõ cần người dùng chốt điều gì; không còn thì để trống. Cảnh báo không đúng nữa: giữ nguyên phần đó và nói lý do trong `reply`.'
      : '- Sửa xong, đọc lại các phần KHÁC xem lần sửa này ảnh hưởng gì: phần nào giờ mâu thuẫn với nội dung mới (con số, luồng, quy tắc, tên gọi), phần nào không còn cần (vd vì vừa xoá / bỏ một chức năng), phần nào nên cập nhật theo. Ghi vào `impacts` (mỗi phần một dòng, nói rõ chỗ nào) — KHÔNG tự sửa các phần đó; người dùng xem rồi quyết.',
    '- Góp ý chỉ là câu hỏi: trả lời trong `reply`, `edits` và `parts` để trống.',
    '- Góp ý là một quy tắc chung (vd "đừng viết câu dặn riêng QC", "không ghi tình trạng làm việc") mà chỗ khác trong tài liệu cũng vi phạm: chỉ sửa phần được góp ý, rồi điền `elsewhere` (quy tắc + các chỗ khác). KHÔNG tự sửa các chỗ đó — app hiện cho người dùng bấm rà cả tài liệu, cả tài liệu của app kia.',
    '- `reply`: ngắn — đã sửa gì / vì sao giữ nguyên.',
    ...(mode === 'doc' && asks.some((a) => /\bCR-\d+/.test(a.text))
      ? ['- Góp ý có mã CR-… (thay đổi yêu cầu): sửa thẳng nội dung cho đúng yêu cầu mới, viết như thể từ đầu đã vậy — KHÔNG ghi "thay quyết định…", "trước đây…", mã CR, ngày thay đổi, và không thêm dòng lịch sử thay đổi (feature đang làm; lịch sử nằm ở app).']
      : []),
    ...(mode === 'doc' ? [imageRule(feature.folder, parts.filter((p) => targets.includes(p.title)).map((p) => p.body).join('\n'))] : []),
    ...(onPoints ? ['', POINT_RULES] : []),
    mode === 'doc' ? `\n## Cách viết của team (phần viết lại phải theo)\n${await writingRules(task)}` : '',
    ...(openPoints.length
      ? [
          '',
          '## Góp ý của reviewer còn mở ở các phần này',
          'Không tự sửa theo các điểm này nếu không được nhờ. Sửa xong, đọc lại nội dung mới: điểm nào giờ đã xử lý xong (được nhờ, hoặc lần sửa này giải quyết luôn) thì ghi mã vào `settled`.',
          ...openPoints.map((x) => `- ${x.id} · ${x.title}: ${oneLine(x.comment, 300)}`),
        ]
      : []),
    ...pointTalk.flatMap((x) => ['', x]),
    ...partTalk.flatMap((x) => ['', x]),
    ...(history.length ? ['', '## Góp ý CŨ cho các phần này — đã xử lý xong', 'Chỉ để không làm ngược lại điều đã chốt. KHÔNG xử lý lại, KHÔNG trả lời các góp ý này.', ...history.map((h) => `- «${h.title}»: ${h.text}`)] : []),
    '',
    '## Tài liệu hiện tại',
    fence,
    text,
    fence,
    '',
    '## Nhắc lại — góp ý cần xử lý bây giờ',
    ...ask,
  ].join('\n')
}

/* ── layout sketches before a mockup is coded ─────────────────────────── */

/** A quick layout sketch for a screen, before any code: "[Phác thảo] slug=<slug> | <screen>". */
export const SKETCH_TAG = '[Phác thảo]'
const SKETCH_LOG = '-sketch'

const SKETCH_SCHEMA = {
  type: 'object',
  properties: {
    reply: { type: 'string', description: 'Tiếng Việt, ngắn: ý tưởng từng phương án / đã chỉnh gì theo góp ý / câu trả lời khi người dùng hỏi. Câu cần người dùng xác nhận để ở `questions`, không lặp lại ở đây.' },
    questions: { type: 'array', items: { type: 'string' }, description: 'Điểm cần người dùng xác nhận trước khi vẽ tiếp, mỗi điểm một câu, kèm gợi ý của bạn trong ngoặc. Không có thì mảng rỗng.' },
    doc_change: { type: 'string', description: DOC_CHANGE_HINT },
    shared_rules: { type: 'array', items: { type: 'string' }, description: SHARED_RULES_HINT },
    options: {
      type: 'array',
      description: '2–3 phương án lần đầu; khi chỉnh theo góp ý thì trả lại đủ các phương án còn giữ (cùng chữ cái). Khi chỉ hỏi: trả phương án nào cần cập nhật mô tả (svg bỏ trống), hoặc mảng rỗng.',
      items: {
        type: 'object',
        properties: {
          option: { type: 'string', description: '"A", "B", "C".' },
          title: { type: 'string', description: 'Ý tưởng bố trí, 1 câu ngắn (≤ 15 chữ).' },
          detail: { type: 'string', description: 'Mô tả rõ phương án cho người không đọc được wireframe: từng vùng từ trên xuống, đánh số ①②③… khớp số trên hình; bấm / vuốt gì thì sao; các trạng thái; ưu / nhược so với phương án khác. Gạch đầu dòng, tiếng Việt.' },
          svg: { type: 'string', description: 'Wireframe SVG đầy đủ (<svg …>…</svg>), viewBox="0 0 390 844", nền trắng, xám / đen, chữ thật tiếng Việt như trên app, số ①②③ ở các vùng chính; không script, không ảnh ngoài. Bỏ trống ("") nếu không vẽ lại phương án này (giữ hình cũ).' },
        },
        required: ['option', 'title', 'detail', 'svg'],
      },
    },
    frames: {
      type: 'array',
      description: 'CHỈ khi được yêu cầu vẽ các trạng thái của phương án đã chốt: mỗi trạng thái một khung. Ngoài ra bỏ qua.',
      items: {
        type: 'object',
        properties: {
          state: { type: 'string', description: 'Tên trạng thái ngắn, vd "Trống", "Đang chọn loại phòng", "Lỗi mạng".' },
          detail: { type: 'string', description: 'Khác gì so với trạng thái chính (đánh số ①②… khớp hình), khi nào vào trạng thái này, thoát ra thế nào. Gạch đầu dòng, tiếng Việt.' },
          svg: { type: 'string', description: 'Khung SVG đầy đủ, cùng quy cách wireframe. Bỏ trống ("") nếu không vẽ lại khung này (giữ hình cũ).' },
        },
        required: ['state', 'detail', 'svg'],
      },
    },
  },
  required: ['reply', 'options'],
  additionalProperties: false,
} as const

export interface SketchState {
  screen: string
  round: number
  options: Array<{ option: string; title: string; file: string; detail?: string }>
  reply: string
  chosen?: string
  at: string
  /** The user's questions / feedback and the agent's answers, oldest first (`frame`: about one state frame). */
  thread?: Array<{ option?: string; states?: boolean; frame?: string; kind: 'ask' | 'redraw'; q: string; a: string; at: string; questions?: string[]; docChange?: string }>
  /** Once an option is chosen: each state of the screen drawn after it. `stale`: the option was redrawn since. */
  states?: { option: string; frames: SketchFrame[]; reply: string; stale?: boolean; at: string }
}

export interface SketchFrame {
  state: string
  file: string
  detail?: string
}

/** How a sketch ask is written: "[Phác thảo] slug=… | screen", then "Phương án: B" (optional), then "Hỏi: …" / "Góp ý: …" / the brief. */
export function sketchAskOf(body: string): { slug: string; screen: string; option?: string; kind: 'ask' | 'redraw'; text: string; states?: boolean; frame?: string } | null {
  const m = /^\[Phác thảo\] slug=(\S+) \| (.+)$/m.exec(body)
  if (!m) return null
  const rest = body.slice(body.indexOf(m[0]) + m[0].length).replace(/^\n/, '')
  // "Trạng thái của: A" — the states of the chosen option; "Khung: <state>" — one of them.
  const st = /^Trạng thái của: (\S+)\s*$/m.exec(rest)?.[1]
  const frame = /^Khung: (.+)$/m.exec(rest)?.[1]?.trim()
  const opt = st ?? /^Phương án: (\S+)\s*$/m.exec(rest)?.[1]
  const kind = /^Hỏi:/m.test(rest) ? 'ask' : 'redraw'
  const text = rest
    .replace(/^Trạng thái của: \S+\s*$/m, '')
    .replace(/^Khung: .+$/m, '')
    .replace(/^Phương án: \S+\s*$/m, '')
    .replace(/^(Hỏi|Góp ý(?: của người dùng)?):\s*/m, '')
    .replace(/^Người dùng ghi chú:\s*/m, '')
    .trim()
  return { slug: m[1], screen: m[2].trim(), option: opt?.toUpperCase(), kind, text, ...(st ? { states: true } : {}), ...(frame ? { frame } : {}) }
}

/** The sketches of every screen of a mockup task (task.basis.sketches). */
export function sketchesOf(basis: string): Record<string, SketchState> {
  try {
    return (JSON.parse(basis || '{}') as { sketches?: Record<string, SketchState> }).sketches ?? {}
  } catch {
    return {}
  }
}

const SKETCH_ASKS_BACK = [
  '- Điểm cần người dùng xác nhận: mỗi điểm một câu trong `questions` (kèm gợi ý của bạn), không viết lại trong `reply` — app hiện ô trả lời cho từng câu.',
  '- Người dùng vừa chốt điều mà các màn khác của app cũng phải theo (bố cục, cách báo lỗi / trạng thái, thứ tự, chữ, hành vi): ghi vào `shared_rules` — app nhắc các màn khác theo.',
  '- Cách người dùng chốt khác tài liệu (spec / phân tích đang ghi khác): nêu ở `doc_change` (tài liệu, mục US / AC, đang ghi gì → phải sửa thành gì) — app cho họ bấm tạo yêu cầu thay đổi tài liệu. Bạn không sửa tài liệu.',
].join('\n')

export const sketchSlug = (app: string, screen: string) => `${slugify(app, 20)}-${slugify(screen, 40)}`

/** A sketch chosen in the other app of the same work: its direction is kept when this app's screen is sketched. */
export interface PeerSketch {
  app: string
  repoId: string
  taskId: number
  screen: string
  slug: string
  option: { option: string; title: string; file: string; detail?: string }
  frames: SketchFrame[]
  /** What the user and the agent settled on while sketching it (newest last). */
  agreed: Array<{ q: string; a: string }>
}

/** Every screen sketched and chosen in the work's other app(s) (their UI-mockup tasks on this machine). */
export function peerSketches(featureId: number, repoId: string): PeerSketch[] {
  const out: PeerSketch[] = []
  for (const t of listTasks(featureId).filter((x) => x.uiMockup && x.repoId !== repoId && !isLibraryRepo(getRepo(x.repoId)?.name ?? ''))) {
    const app = getRepo(t.repoId)?.name ?? ''
    for (const [slug, s] of Object.entries(sketchesOf(getTaskRow(t.id)?.basis ?? ''))) {
      const option = s.chosen ? s.options.find((o) => o.option === s.chosen) : undefined
      if (!option) continue
      const frames = s.states?.option === option.option ? s.states.frames : []
      const agreed = (s.thread ?? []).filter((x) => !x.option || x.option === option.option).slice(-6).map((x) => ({ q: x.q, a: x.a }))
      out.push({ app, repoId: t.repoId, taskId: t.id, screen: s.screen, slug, option, frames, agreed })
    }
  }
  return out
}

/** The prompt block: what the other app chose, to be kept in direction (flow, states, content) but drawn in this app's own style. */
function peerSketchBlock(featureId: number, repoId: string, app: string, screen: string): string {
  const peers = peerSketches(featureId, repoId)
  if (!peers.length) return ''
  const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)
  return [
    '',
    '## App kia đã chốt phác thảo (cùng việc)',
    `Việc này làm cho cả hai app. Dưới đây là các màn app kia đã chốt. Tìm màn tương ứng với «${screen}» (tên có thể khác) và MỞ XEM file SVG của nó (Read) trước khi vẽ / trả lời.`,
    `- GIỮ GIỐNG app kia: luồng xử lý, các trạng thái (trống, tải, lỗi, xác nhận…), thông tin hiện ra và thứ tự, chỗ thêm UI mới, quy tắc chặn / cho phép, chữ hiển thị.`,
    `- THEO ${app}: style, component, thanh tiêu đề / điều hướng, kiểu nút, khoảng cách — xem các màn đang có trong code của ${app}. Không chép giao diện app kia.`,
    '- Chỗ cố ý khác app kia: nói rõ trong `detail` / `reply` và lý do. Thấy app kia chốt điều mâu thuẫn với mô tả chức năng của app này: hỏi lại trong `questions` hoặc nêu ở `doc_change`.',
    ...peers.map((p) =>
      [
        '',
        `### ${p.app} — ${p.screen}: phương án ${p.option.option} — ${p.option.title}`,
        `File: \`${p.option.file}\``,
        p.option.detail ? cut(p.option.detail, 1500) : '',
        p.frames.length ? `Trạng thái đã vẽ:\n${p.frames.map((f) => `- ${f.state} — \`${f.file}\`${f.detail ? `: ${cut(f.detail, 300)}` : ''}`).join('\n')}` : '',
        p.agreed.length ? `Đã trao đổi với người dùng:\n${p.agreed.map((x) => `- Hỏi / góp ý: ${cut(x.q, 300)}\n  Trả lời: ${cut(x.a, 300)}`).join('\n')}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    ),
  ].join('\n')
}

/** Rules a mockup turn settled: kept on the task, and the screens settled before flagged to be checked. */
function recordRules(taskId: number, from: string, fromSlug: string, rules: unknown) {
  const row = getTaskRow(taskId)
  if (!row) return
  const sk = sketchesOf(row.basis)
  let opts: AgentResult['mockupOptions'] = []
  try {
    opts = parseAgentResult(JSON.parse(row.result || ''))?.mockupOptions ?? []
  } catch {}
  const settled = [...new Set([...Object.entries(sk).filter(([, v]) => v.chosen).map(([k]) => k), ...opts.map((o) => o.slug)])]
  const added = addMockupRules(taskId, from, fromSlug, rules, settled)
  if (added.length) insertMessage({ taskId, role: 'app', body: `Quy ước chung mới (màn «${from}»):\n${added.map((r) => `- ${r.rule}`).join('\n')}\nCác màn khác sẽ theo; màn đã chốt trước đó được đánh dấu để kiểm tra lại.`, state: 'done' })
}

/** The app's shared mockup rules, and the other app's, for a mockup / sketch prompt. */
function mockupRulesText(featureId: number, taskId: number, repoId: string): string {
  const own = rulesOf(getTaskRow(taskId)?.basis ?? '').rules
  const peer = listTasks(featureId)
    .filter((t) => t.uiMockup && t.repoId !== repoId && !isLibraryRepo(getRepo(t.repoId)?.name ?? ''))
    .map((t) => ({ app: getRepo(t.repoId)?.name ?? '', rules: rulesOf(getTaskRow(t.id)?.basis ?? '').rules }))
  return rulesBlock(own, peer)
}

/** The other screens of this app already sketched and chosen: kept consistent with. */
function ownSketchBlock(task: NonNullable<ReturnType<typeof getTaskRow>>, slug: string): string {
  const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)
  const others = Object.entries(sketchesOf(task.basis)).filter(([k, v]) => k !== slug && v.chosen)
  if (!others.length) return ''
  return [
    '',
    '## Các màn khác của app này đã chốt phác thảo',
    'Giữ NHẤT QUÁN với các màn này (cùng cách trình bày loại / phòng, cách báo lỗi, thứ tự, chữ, icon). Màn liên quan thì mở SVG xem (Read).',
    ...others.map(([, v]) => {
      const o = v.options.find((x) => x.option === v.chosen)
      const agreed = (v.thread ?? []).filter((x) => !x.option || x.option === v.chosen).slice(-3)
      return [
        `- «${v.screen}»: phương án ${v.chosen} — ${o?.title ?? ''} \`${o?.file ?? ''}\`${v.states?.frames.length ? ` + ${v.states.frames.length} khung trạng thái` : ''}`,
        ...agreed.map((x) => `  - Đã trao đổi: ${cut(x.q, 200)} → ${cut(x.a, 200)}`),
      ].join('\n')
    }),
  ].join('\n')
}

/** A document change a code turn found that only has to be written down: into the held list, the talk marked so. */
async function holdFromTurn(feature: NonNullable<ReturnType<typeof getFeature>>, task: NonNullable<ReturnType<typeof getTaskRow>>, msgId: number, text: string) {
  if (!feature.folder) return
  const { heldOf, holdChange } = await import('./held-changes')
  const key = `msg:${msgId}`
  // The same words held already (an agent repeating itself): once is enough.
  const same = (await heldOf(feature.folder)).held.find((h) => h.text.trim() === text.trim())
  const id = same?.id ?? (await holdChange(feature.folder, { source: key, taskId: task.id, app: getRepo(task.repoId)?.name ?? '', screen: '', text: text.trim(), code: true })).held.id
  patchBasis(task.id, { docCrs: { ...toTask(getTaskRow(task.id) ?? task).docCrs, [key]: { id: 'HELD', base: id } } })
}

/** Document changes decided while mocking up or coding, not in the documents yet (held-changes.ts): followed by every such turn and review. */
async function heldText(folder: string): Promise<string> {
  if (!folder) return ''
  const { heldBlock, heldOf } = await import('./held-changes')
  return heldBlock((await heldOf(folder).catch(() => ({ held: [] }))).held)
}

async function sketchPrompt(task: NonNullable<ReturnType<typeof getTaskRow>>, feature: NonNullable<ReturnType<typeof getFeature>>, app: string, ask: string): Promise<string> {
  const a = sketchAskOf(ask)
  const prev = a ? sketchesOf(task.basis)[a.slug] : undefined
  // Every image the user attached for this screen, in any round: the sketch must follow them.
  const refs = a
    ? [...new Set(listMessages(task.id).filter((x) => x.role === 'user' && x.body.includes(`slug=${a.slug} `)).flatMap((x) => [...x.body.matchAll(/`(docs\/refs\/[^`]+\.(?:png|jpe?g))`/gi)].map((r) => r[1])))]
    : []
  const refBlock = refs.length
    ? [
        '',
        '## Ảnh người dùng đính kèm cho màn này',
        ...refs.map((r) => `- \`${r}\``),
        'MỞ XEM TỪNG ẢNH (Read) trước khi vẽ / trả lời. Đọc lời người dùng đi kèm (cả trao đổi trước) để biết ảnh dùng làm gì:',
        '- Ảnh mẫu ("giống ảnh này", "làm như vầy"): bám sát bố cục, thứ tự, kiểu thanh tiêu đề, nút, khoảng cách, chữ trong ảnh. Chỗ nào cố ý làm khác thì nói rõ trong `reply` và lý do.',
        '- Ảnh CHỈ CHỖ cần đổi ("xoá X" rồi "ý tôi là ảnh này"): ảnh cho thấy X nằm ở đâu — làm đúng việc được nhờ với X (xoá / sửa), KHÔNG chép cả ảnh vào phác thảo.',
        'Không rõ ảnh là mẫu hay chỉ chỗ: hỏi lại, không đoán.',
      ].join('\n')
    : ''
  // The user may be looking at the code mockup's capture (real UI, sample data) while talking in the sketch box.
  const codeShots = a ? `\n## Ảnh chụp code mockup của app này\nNgoài phác thảo SVG, task «Code UI mockup» chụp màn thật thành \`docs/mockups/<slug màn>…png\` (dữ liệu mẫu trong code: tên hội thoại, avatar…). Người dùng nhắc tới một mục / chữ KHÔNG có trong phác thảo của bạn: tìm trong các ảnh đó (ls \`docs/mockups/\`, Read ảnh gần tên màn). Thấy thì nói rõ: mục đó nằm trong code mockup (ảnh nào), sửa phải nhắn ở task «Code UI mockup» — phác thảo không đổi. Không thấy ở đâu thì hỏi lại; KHÔNG tự đoán một chỗ khác để sửa.` : ''
  const thread = prev?.thread?.length ? `\n## Trao đổi trước (gần nhất cuối)\n${prev.thread.slice(-6).map((t) => `- Người dùng${t.option ? ` (về ${t.option})` : ''}: ${t.q.slice(0, 400)}\n  Bạn: ${t.a.slice(0, 400)}`).join('\n')}` : ''
  const peer = [peerSketchBlock(feature.id, task.repoId, app, prev?.screen ?? a?.screen ?? ''), a ? ownSketchBlock(task, a.slug) : '', mockupRulesText(feature.id, task.id, task.repoId), await heldText(feature.folder)].filter(Boolean).join('\n')
  const list = prev ? prev.options.map((o) => `- ${o.option}: ${o.title} — \`${o.file}\`${o.detail ? '' : ' (chưa có mô tả chi tiết)'}`).join('\n') : ''
  if (prev && a?.states) {
    const base = prev.options.find((o) => o.option === a.option)
    const have = prev.states && prev.states.option === a.option ? prev.states.frames : []
    return [
      `# Phác thảo các trạng thái — ${prev.screen} (${app}) · ${feature.jiraKey}`,
      '',
      `Người dùng đã chốt phương án ${a.option} của phác thảo bố cục. Giờ ${a.kind === 'ask' ? 'trả lời câu hỏi về' : 'vẽ'} các TRẠNG THÁI của màn theo đúng bố cục đó (wireframe SVG, chưa code). Đọc file SVG đã chốt và mô tả chức năng (docs/) trong thư mục chung ${feature.folder}. Mỗi lần gọi Bash một lệnh. Không code gì.`,
      '',
      `## Phương án đã chốt: ${a.option} — ${base?.title ?? ''}`,
      base ? `File: \`${base.file}\`` : '',
      base?.detail ?? '',
      have.length ? `\n## Khung trạng thái đã vẽ\n${have.map((x) => `- ${x.state} — \`${x.file}\``).join('\n')}` : '',
      refBlock,
      codeShots,
      peer,
      thread,
      '',
      a.frame ? `## ${a.kind === 'ask' ? 'Câu hỏi' : 'Góp ý'} về khung «${a.frame}»` : a.kind === 'ask' ? '## Câu hỏi' : '## Yêu cầu',
      a.text || 'Vẽ các trạng thái quan trọng của màn.',
      '',
      '## Trả về',
      '- `options`: mảng rỗng.',
      a.kind === 'ask'
        ? '- `reply`: trả lời thẳng, ngắn, dễ hiểu. `frames`: chỉ khung cần cập nhật mô tả, `svg` TRỐNG (giữ hình). Chỉ vẽ lại khi người dùng nói rõ.'
        : a.frame
          ? `- \`frames\`: vẽ lại ĐÚNG khung «${a.frame}» (đọc file cũ, chỉnh đúng chỗ góp ý, giữ phần còn lại; giữ nguyên tên trạng thái). Khung khác không trả. Thêm khung mới chỉ khi người dùng xin.`
          : '- `frames`: mỗi trạng thái một khung đầy đủ (không gộp nhiều trạng thái vào một hình). Trạng thái trong yêu cầu trước; thêm trạng thái quan trọng còn thiếu nếu thấy cần (trống, đang tải, lỗi, danh sách dài, màn / sheet con mở ra, xác nhận xoá…), tối đa 8 khung. Khung đã vẽ mà vẫn đúng thì trả lại với `svg` trống.',
      '- Mỗi khung GIỮ NGUYÊN bố cục chung của phương án đã chốt, chỉ khác phần thay đổi của trạng thái; đánh số ①②… ở chỗ khác, `detail` giải thích đúng các số đó, khi nào vào / thoát trạng thái.',
      '- Wireframe: SVG viewBox 390×844, nền trắng, đen / xám / một màu nhấn, chữ thật tiếng Việt; không script, không ảnh / font ngoài.',
      '- `reply`: ngắn — đã vẽ những trạng thái nào.',
      SKETCH_ASKS_BACK,
    ]
      .filter((x) => x !== '')
      .join('\n')
  }
  if (prev && a?.kind === 'ask') {
    return [
      `# Hỏi về phác thảo — ${prev.screen} (${app}) · ${feature.jiraKey}`,
      '',
      `Người dùng hỏi về ${a.option ? `phương án ${a.option}` : 'các phương án'} phác thảo bố cục (wireframe SVG, chưa code). Đọc file SVG trong thư mục chung ${feature.folder} và mô tả chức năng trong docs/ nếu cần. Mỗi lần gọi Bash một lệnh. Không code gì.`,
      '',
      `## Phác thảo hiện có (vòng ${prev.round})`,
      list,
      prev.chosen ? `Đã chốt: ${prev.chosen}` : '',
      refBlock,
      codeShots,
      peer,
      thread,
      '',
      '## Câu hỏi / trao đổi',
      a.text || 'Mô tả chi tiết phương án.',
      '',
      '## Trả lời',
      '- `reply`: trả lời thẳng, tiếng Việt, ngắn gọn, dễ hiểu với người không đọc wireframe.',
      '- Người dùng nói chưa giống ảnh / ý tưởng: so hình hiện tại với ảnh, liệt kê cụ thể chỗ khác, đề xuất sẽ chỉnh gì, và hỏi lại chỗ còn mơ hồ — để họ bấm «vẽ lại» khi đã thống nhất.',
      `- \`options\`: trả ${a.option ? `phương án ${a.option}` : 'các phương án'} với \`detail\` mô tả rõ (từng vùng từ trên xuống, thao tác, trạng thái, ưu / nhược) và \`svg\` để TRỐNG — giữ hình cũ.`,
      '- Chỉ vẽ lại (điền `svg`) khi người dùng nói rõ muốn sửa hình.',
      SKETCH_ASKS_BACK,
    ]
      .filter((x) => x !== '')
      .join('\n')
  }
  return [
    `# Phác thảo bố cục — ${prev?.screen ?? a?.screen ?? ''} (${app}) · ${feature.jiraKey}`,
    '',
    'Trước khi code mockup thật, vẽ PHÁC THẢO bố cục (wireframe) để người dùng xem nhanh, góp ý, chỉnh và chốt. Không code gì.',
    `Bạn ở bản sao CHỈ ĐỌC của repo ${app} (nhánh của việc) và thư mục dùng chung ${feature.folder}. Đọc nhanh: mô tả chức năng của app này trong docs/, decisions/, ảnh / ghi chú người dùng đính kèm (docs/refs/), và các màn đang có gần nhất trong code để phác thảo đúng kiểu của app (thanh tiêu đề, danh sách, nút, khoảng cách). Mỗi lần gọi Bash một lệnh. Đừng phân tích lại cả việc.`,
    '',
    '## Dựa vào UI có sẵn trong code',
    '- Màn «Sửa» (đã có trong app): tìm ĐÚNG màn đó trong code (view controller / view / storyboard / xib), phác thảo từ bố cục hiện tại rồi thêm phần thay đổi — không vẽ lại từ đầu.',
    '- Màn «Mới»: tìm 1–2 màn cùng loại đang có trong app (cùng kiểu danh sách / sheet / form…) và theo đúng component, thanh tiêu đề, nút, chữ của chúng.',
    '- Người dùng không ghi chú gì thì chính code là căn cứ chính. Trong `reply` nêu ngắn đã dựa theo màn / file nào.',
    '',
    '## Yêu cầu',
    ask.replace(/^\[Phác thảo\] slug=\S+ \| /m, 'Màn: '),
    refBlock,
    codeShots,
    peer,
    thread,
    prev
      ? `\n## Phác thảo hiện có (vòng ${prev.round})\n${list}${prev.chosen ? `\nĐã chốt: ${prev.chosen}` : ''}\n${
          a?.option
            ? `Người dùng góp ý cho RIÊNG phương án ${a.option}: vẽ lại đúng phương án này (đọc file SVG cũ, chỉnh đúng chỗ, giữ phần còn lại). Phương án khác không vẽ lại: bỏ ra khỏi \`options\` (hoặc svg trống).`
            : 'Người dùng góp ý ở trên: chỉnh đúng chỗ đó (đọc file SVG cũ), giữ phần còn lại; trả lại các phương án còn giữ.'
        }`
      : '\nLần đầu: 2–3 phương án khác nhau thật sự (vd danh sách hay lưới, vị trí nút, cách báo trạng thái).',
    '',
    '## Wireframe',
    '- SVG viewBox 390×844 (iPhone), nền trắng, chỉ đen / xám / một màu nhấn; hình khối đơn giản, chữ thật tiếng Việt như trên app.',
    '- Vẽ trạng thái chính; trạng thái khác quan trọng thì ghi chú nhỏ cạnh hình hoặc vẽ thêm khung nhỏ.',
    '- Người xem không quen đọc wireframe: đặt số ①②③… (vòng tròn nhỏ màu nhấn) ở các vùng chính trên hình, và `detail` của phương án giải thích đúng từng số đó (vùng gì, bấm / vuốt thì sao, trạng thái, ưu / nhược).',
    '- `title` ngắn (≤ 15 chữ); mọi giải thích dài để ở `detail`.',
    '- Không script, không ảnh ngoài, không font ngoài.',
    SKETCH_ASKS_BACK,
  ].join('\n')
}

interface SketchOut {
  shared_rules?: string[]
  reply?: string
  questions?: string[]
  doc_change?: string
  options?: Array<{ option?: string; title?: string; detail?: string; svg?: string }>
  frames?: Array<{ state?: string; detail?: string; svg?: string }>
}

/** What a sketch turn asks back of the user, kept with its thread entry. */
const sketchAsks = (out: SketchOut | undefined) => {
  const questions = (Array.isArray(out?.questions) ? out.questions : []).map((x) => String(x ?? '').trim()).filter(Boolean).slice(0, 8)
  const docChange = String(out?.doc_change ?? '').trim()
  return { ...(questions.length ? { questions } : {}), ...(docChange ? { docChange } : {}) }
}

async function finalizeSketch(m: MessageRow, task: NonNullable<ReturnType<typeof getTaskRow>>, res: ReturnType<typeof lastResult>, log: Awaited<ReturnType<typeof readLog>>) {
  const cost = res?.total_cost_usd ?? 0
  const prev = (() => {
    try {
      return (JSON.parse(task.basis || '{}') as { sketchPrev?: string }).sketchPrev ?? ''
    } catch {
      return ''
    }
  })()
  const back = (prev && prev !== 'running' ? prev : task.worktree ? 'ready' : 'new') as TaskState
  const out = res?.structured_output as SketchOut | undefined
  const feature = getFeature(task.featureId)
  const ask = [...listMessages(task.id)].reverse().find((x) => x.role === 'user' && x.body.startsWith(SKETCH_TAG) && x.createdAt <= m.createdAt + 5)
  const a = ask ? sketchAskOf(ask.body) : null
  const was = a ? sketchesOf(task.basis)[a.slug] : undefined
  // A question, or feedback on one option, may come back without new drawings: the old ones stay.
  const partial = Boolean(was && (a?.kind === 'ask' || a?.option))
  if (a && res && !res.is_error && out?.shared_rules?.length) recordRules(task.id, was?.screen ?? a.screen, a.slug, out.shared_rules)
  if (a?.states && was && feature?.folder && res && !res.is_error) return finalizeStates(m, task, a, was, out, feature.folder, cost, back)
  if (!res || res.is_error || !feature?.folder || !a || !(out?.options?.length || (partial && out?.reply))) {
    const why = res?.errors?.join(' ') || res?.result || strayLines(log) || 'agent dừng mà không trả phác thảo.'
    if (finishMessage(m.id, 'failed', { message: String(why).slice(0, 600), costUsd: cost })) patchTask(task.id, { state: back, costUsd: task.costUsd + cost })
    return
  }
  const { slug } = a
  const screen = was?.screen ?? a.screen
  const dir = path.join(feature.folder, 'docs', 'mockups', 'sketch')
  await fs.mkdir(dir, { recursive: true })
  const options: SketchState['options'] = []
  let drawn = 0
  const redrawn = new Set<string>()
  for (const o of (out?.options ?? []).slice(0, 4)) {
    const opt = String(o.option ?? '').trim().toUpperCase().slice(0, 2) || String.fromCharCode(65 + options.length)
    const old = was?.options.find((x) => x.option === opt)
    const svg = cleanSvg(String(o.svg ?? ''))
    const file = `docs/mockups/sketch/${slug}--${opt.toLowerCase()}.svg`
    if (/^\s*<svg[\s>]/i.test(svg)) {
      await fs.writeFile(path.join(feature.folder, file), svg)
      drawn++
      redrawn.add(opt)
    } else if (!old) continue
    const detail = String(o.detail ?? '').trim() || old?.detail
    options.push({ option: opt, title: String(o.title ?? '').trim() || old?.title || '', file: old && !/^\s*<svg/i.test(svg) ? old.file : file, ...(detail ? { detail } : {}) })
  }
  // Partial answers update what came back and keep every other option as it was.
  const merged = partial && was ? was.options.map((x) => options.find((o) => o.option === x.option) ?? x) : options
  if (!merged.length) {
    if (finishMessage(m.id, 'failed', { message: 'Agent không trả phương án nào vẽ được.', costUsd: cost })) patchTask(task.id, { state: back, costUsd: task.costUsd + cost })
    return
  }
  const reply = String(out?.reply ?? '').trim()
  const all = sketchesOf(task.basis)
  const now = new Date().toISOString()
  const thread = [...(was?.thread ?? []), ...(was ? [{ ...(a.option ? { option: a.option } : {}), kind: a.kind, q: a.text.slice(0, 2000), a: reply, at: now, ...sketchAsks(out) }] : [])].slice(-40)
  all[slug] = {
    screen,
    round: (was?.round ?? 0) + (drawn ? 1 : 0),
    options: merged,
    // A question's answer lives in the thread; the sketch's own note stays.
    reply: a.kind === 'ask' && was ? was.reply : reply,
    chosen: was?.chosen && merged.some((o) => o.option === was.chosen) ? was.chosen : undefined,
    at: now,
    ...(thread.length ? { thread } : {}),
    // The states were drawn after the chosen option: redrawing it makes them out of date.
    ...(was?.states ? { states: { ...was.states, ...(redrawn.has(was.states.option) ? { stale: true } : {}) } } : {}),
  }
  patchBasis(task.id, { sketches: all })
  if (!finishMessage(m.id, 'done', { body: a.kind === 'ask' ? `Trả lời về phác thảo «${screen}»${a.option ? ` ${a.option}` : ''}: ${reply}` : `Phác thảo «${screen}» vòng ${all[slug].round}: ${merged.map((o) => o.option).join(', ')} — ${reply}`, costUsd: cost })) return
  patchTask(task.id, { state: back, costUsd: task.costUsd + cost })
  if (queuedMessages(task.id).length) await startTurn(task.id)
}

/** A turn on the states of the chosen sketch: frames saved next to it, merged with the ones already drawn. */
async function finalizeStates(
  m: MessageRow,
  task: NonNullable<ReturnType<typeof getTaskRow>>,
  a: NonNullable<ReturnType<typeof sketchAskOf>>,
  was: SketchState,
  out: SketchOut | undefined,
  folder: string,
  cost: number,
  back: TaskState,
) {
  const option = a.option ?? was.chosen ?? ''
  const old = was.states?.option === option ? was.states.frames : []
  const key = (x: string) => x.trim().toLowerCase()
  const got: SketchFrame[] = []
  let drawn = 0
  await fs.mkdir(path.join(folder, 'docs', 'mockups', 'sketch'), { recursive: true })
  for (const fr of (out?.frames ?? []).slice(0, 10)) {
    const state = String(fr.state ?? '').trim()
    if (!state) continue
    const prev = old.find((x) => key(x.state) === key(state))
    const svg = cleanSvg(String(fr.svg ?? ''))
    let file = prev?.file
    if (/^\s*<svg[\s>]/i.test(svg)) {
      file = `docs/mockups/sketch/${a.slug}--${option.toLowerCase()}-st-${slugify(state, 30) || got.length + 1}.svg`
      await fs.writeFile(path.join(folder, file), svg)
      drawn++
    }
    if (!file) continue
    const detail = String(fr.detail ?? '').trim() || prev?.detail
    got.push({ state, file, ...(detail ? { detail } : {}) })
  }
  const reply = String(out?.reply ?? '').trim()
  // One frame / a question: the rest stay. A full drawing: what came back (old frames returned unchanged included).
  const partial = a.kind === 'ask' || Boolean(a.frame)
  const frames = partial ? [...old.map((x) => got.find((g) => key(g.state) === key(x.state)) ?? x), ...got.filter((g) => !old.some((x) => key(x.state) === key(g.state)))] : got
  if (!frames.length && !reply) {
    if (finishMessage(m.id, 'failed', { message: 'Agent không trả khung trạng thái nào.', costUsd: cost })) patchTask(task.id, { state: back, costUsd: task.costUsd + cost })
    return
  }
  const now = new Date().toISOString()
  const all = sketchesOf(getTaskRow(task.id)?.basis ?? task.basis)
  const cur = all[a.slug] ?? was
  const thread = [...(cur.thread ?? []), { option, states: true, ...(a.frame ? { frame: a.frame } : {}), kind: a.kind, q: a.text.slice(0, 2000), a: reply, at: now, ...sketchAsks(out) }].slice(-40)
  all[a.slug] = {
    ...cur,
    at: now,
    thread,
    // A full redraw after the option changed brings the frames up to date; anything less keeps the flag.
    states: { option, frames, reply: a.kind === 'ask' && cur.states ? cur.states.reply : reply, ...(cur.states?.stale && cur.states.option === option && (partial || !drawn) ? { stale: true } : {}), at: now },
  }
  patchBasis(task.id, { sketches: all })
  if (!finishMessage(m.id, 'done', { body: `Trạng thái phác thảo «${cur.screen}» (${option}): ${frames.map((x) => x.state).join(', ')} — ${reply}`, costUsd: cost })) return
  patchTask(task.id, { state: back, costUsd: task.costUsd + cost })
  if (queuedMessages(task.id).length) await startTurn(task.id)
}

/** Marks the loop's fix request for a document (a light part-edit turn, not the long writing session). */
const REVIEW_FIX_TAG = '[Sửa theo review]'
/** The user edited parts by hand and asks the agent to look: a light turn that checks, follows and learns. */
export const MANUAL_TAG = '[Người dùng tự sửa]'
/** What chain.ts sends when an input changed — for a document, also a light part-edit turn. */
const CHAIN_TAG = '[Đầu vào đổi]'
/** A rule the user wants applied over the whole document (applyEverywhereAction): a light turn too, edits only. */
export const SWEEP_TAG = '[Áp dụng góp ý cho cả tài liệu]'
/** A light turn: the document, the ask and the recent talk in a fresh session — not the long writing session resumed. */
const isLightAsk = (b: string) => b.startsWith(REVIEW_FIX_TAG) || b.startsWith(CHAIN_TAG) || b.startsWith(SWEEP_TAG)

/** Asks the app sends by itself (not words the user typed): left out of the talk carried into a fresh session. */
const APP_ASK = /^(\[\[|\[(Đầu vào đổi|Áp dụng góp ý cho cả tài liệu|Sửa theo review|Người dùng tự sửa|Hỏi từ TDD|Trả lời từ TDD|Code review|Gửi lại chỗ sửa)\b)/

/**
 * The user's own asks on this task and the agent's answer to each, one line apiece, newest last — what a fresh
 * session needs from the talk so it does not undo what was agreed there. '' when there is none.
 */
function recentTalkText(taskId: number, n = 8, head = '## Trao đổi gần đây với người dùng (đã chốt ở đây — đừng làm ngược)'): string {
  const msgs = listMessages(taskId)
  const pairs: string[] = []
  msgs.forEach((m, i) => {
    if (m.role !== 'user' || m.state !== 'done' || !m.body.trim() || APP_ASK.test(m.body.trim())) return
    const answer = msgs.slice(i + 1).find((x) => x.role === 'agent' || x.role === 'user')
    const reply = answer?.role === 'agent' && answer.state === 'done' ? oneLine(answer.body || answer.message, 400) : ''
    pairs.push(`- Người dùng: ${oneLine(m.body, 500)}${reply ? `\n  Agent: ${reply}` : ''}`)
  })
  return pairs.length ? `${head}\n${pairs.slice(-n).join('\n')}\n` : ''
}

async function reviewFixPrompt(task: NonNullable<ReturnType<typeof getTaskRow>>, feature: NonNullable<ReturnType<typeof getFeature>>, ask: string): Promise<string> {
  const { raw } = await docFile(feature, task, 'doc')
  const text = stripFrontMatter(raw).trim()
  const parts = splitSections(text)
  const kept = await approvedParts(feature, task)
  const mine = userPartsOf(task.id)
  // What the turn carries: a reviewer's points, a change up the chain, a rule for the whole document — or several
  // of them, with part asks queued beside (then every ask is passed as written).
  const chain = ask.includes(CHAIN_TAG)
  const sweep = ask.includes(SWEEP_TAG)
  const review = ask.includes(REVIEW_FIX_TAG)
  const mixed = [chain, sweep, review].filter(Boolean).length > 1 || ask.split(/\n{2,}/).some((b) => parseSectionMessage(b))
  const points = review && !mixed ? ask.split('\n').filter((l) => l.startsWith('- ')).join('\n') : ask
  const fence = '"""'
  return [
    mixed
      ? `# Xử lý các yêu cầu dưới đây — tài liệu "${task.title}" của ${feature.jiraKey}`
      : chain
        ? `# Cập nhật theo thay đổi phía trước — tài liệu "${task.title}" của ${feature.jiraKey}`
        : sweep
          ? `# Áp dụng một quy tắc cho cả tài liệu — tài liệu "${task.title}" của ${feature.jiraKey}`
          : `# Sửa theo review — tài liệu "${task.title}" của ${feature.jiraKey}`,
    '',
    mixed
      ? 'Có nhiều yêu cầu cùng lúc (mỗi khối dưới đây mở đầu bằng loại của nó: `[Đầu vào đổi]` — tài liệu phía trước vừa đổi; `[Áp dụng góp ý cho cả tài liệu]` — quy tắc rà cả tài liệu; `[Sửa theo review]` — điểm reviewer nêu; `[Phần «…»]` — góp ý của người dùng cho đúng phần đó). Xử lý từng yêu cầu theo đúng lời của nó: sửa nhỏ trả trong `edits`, phần viết lại phần lớn trả trong `parts` — app tự ghép, các phần khác giữ nguyên văn.'
      : chain
        ? 'Tài liệu phía trước (bản phân tích / mô tả chức năng) vừa đổi — chỗ đổi ở dưới. Cập nhật các phần của tài liệu này bị ảnh hưởng: sửa nhỏ trả trong `edits`, phần viết lại phần lớn trả trong `parts` — app tự ghép, các phần khác giữ nguyên văn. Không ảnh hưởng thì để trống cả hai.'
        : sweep
          ? 'Người dùng chốt một quy tắc chung cho tài liệu (ở dưới). Rà TOÀN BỘ tài liệu, sửa mọi chỗ chưa theo quy tắc bằng `edits` (đoạn chép nguyên văn → đoạn mới); `parts` để trống trừ khi phải viết lại phần lớn. Không có chỗ nào thì để trống cả hai và nói rõ trong `reply`.'
          : 'Một reviewer (phiên Claude khác, chỉ đọc) nêu các điểm còn mở dưới đây. Sửa những điểm bạn đồng ý: sửa nhỏ (một AC, một câu, một dòng bảng) trả trong `edits`, chỉ phần viết lại phần lớn mới trả trong `parts` — app tự ghép, các phần khác giữ nguyên văn.',
    `Bạn ở bản sao CHỈ ĐỌC của repo (và thư mục dùng chung ${feature.folder}, coding-kit). Không sửa file. Cần kiểm chứng thì đọc nhanh đúng chỗ (decisions/, docs/analysis.md, vài file code) — KHÔNG viết lại tài liệu từ đầu. Mỗi lần gọi Bash một lệnh.`,
    !isSpec(task) ? peerDocLine(feature, task, getRepo(task.repoId)?.name ?? '') : '',
    '',
    mixed ? '## Yêu cầu' : chain ? '## Thay đổi' : sweep ? '## Quy tắc cần áp dụng' : '## Điểm còn mở',
    points,
    '',
    recentTalkText(task.id),
    '## Danh sách phần (tên dùng trong `parts.title`)',
    ...parts.map((p) => `- «${p.title}»${mine.includes(p.title) ? ' — của NGƯỜI DÙNG (họ sửa / nhờ sửa theo ý họ): KHÔNG được đổi (có trả lại cũng bị bỏ); điểm về phần này thì hỏi lại họ trong \`reply\`: "Rn: … — đề xuất …, bạn muốn sửa không?"' : kept.includes(p.title) ? (sweep ? ' — người dùng ĐÃ DUYỆT: vẫn sửa nếu vi phạm quy tắc' : ' — người dùng ĐÃ DUYỆT: chỉ đổi khi điểm review là lỗi thật') : ''}`),
    '',
    workScope(feature),
    '',
    '## Quy tắc',
    '- Sửa vài câu / AC / dòng bảng: trả `edits` — `find` chép NGUYÊN VĂN đoạn cũ (đủ dài để chỉ khớp một chỗ trong phần), `replace` là đoạn mới. KHÔNG chép lại cả phần chỉ để đổi vài dòng.',
    '- `parts[].markdown` (chỉ khi viết lại phần lớn) là TOÀN BỘ nội dung mới của phần, bắt đầu bằng đúng dòng tiêu đề hiện có. Giữ ngôn ngữ, văn phong, định dạng. Viết theo trạng thái hiện tại, không ghi lịch sử thay đổi.',
    '- Bỏ hẳn một mục con (`###`) của phần: ghi tiêu đề của nó vào `parts[].removed` (hoặc xoá bằng `edits`). Mục con thiếu mà không ghi ở `removed` thì app coi là gửi thiếu và giữ bản cũ của cả phần.',
    chain
      ? `- \`reply\`: mở đầu bằng \`[Không ảnh hưởng]\`, \`[Đã cập nhật]\` hoặc \`[Cần bạn quyết]\` (chưa sửa vì cần người dùng quyết), rồi nói ngắn đã sửa phần nào, vì sao / điểm cần quyết.${mixed ? ' Sau đó nói ngắn từng yêu cầu còn lại đã xử lý thế nào.' : ''}`
      : sweep || mixed
        ? '- `reply`: ngắn — từng yêu cầu đã sửa ở đâu / vì sao giữ nguyên.'
        : docFindingsOf(task.id)?.settle
        ? '- **VÒNG CHỐT** — đã qua nhiều vòng mà các điểm này vẫn còn, lượt này phải xử lý XONG TỪNG điểm, không để lại điểm nào: (a) sửa theo đề xuất của reviewer; hoặc (b) điểm cần thông tin / quyết định chỉ PO / khách có → đưa thành một câu hỏi rõ ràng trong mục "Câu hỏi cần xác nhận" (kèm phương án đề xuất), và ở chỗ liên quan viết theo phương án đề xuất. KHÔNG được chỉ trả lời "không đồng ý" rồi giữ nguyên — trừ khi reviewer sai hẳn với quyết định đã chốt / UI thật, khi đó dẫn chứng cụ thể (file, mục quyết định). `reply`: từng id — "R3: đã sửa ở …" / "R5: đưa thành câu hỏi Qn" / "R7: reviewer sai vì … (dẫn chứng)".'
        : '- `reply`: trả lời TỪNG điểm theo id — "R3: đã sửa ở …" hoặc "R5: không đồng ý vì … (dẫn quyết định / UI thật)". Vòng review sau đọc câu trả lời này.',
    '- Đặt nội dung vào ĐÚNG mục của nó theo khung mẫu (case / chi tiết màn → AC, quy tắc → BR, điều cần chốt → Câu hỏi cần xác nhận); không dồn lên phần tổng quan (mục 2), không thêm mục / khối mẫu không có.',
    '- Sửa xong mỗi điểm: tìm MỌI chỗ khác trong tài liệu nói về cùng điều đó — thuật ngữ, US / AC, BR, tiêu chí hoàn thành, câu hỏi cần xác nhận, chỗ trỏ tới số mục / số câu hỏi / số BR — và sửa cho khớp; trả cả những phần đó trong `parts`. Tài liệu không được nói một điều hai kiểu. (Phần người dùng tự sửa tay thì không đổi — nêu chỗ lệch trong `reply`.)',
    '',
    `## Cách viết của team (phần viết lại phải theo)\n${await writingRules(task)}`,
    '',
    '## Tài liệu hiện tại',
    fence,
    text,
    fence,
  ].join('\n')
}

const MANUAL_SCHEMA = {
  ...SECTION_SCHEMA,
  properties: {
    ...SECTION_SCHEMA.properties,
    lessons: {
      type: 'array',
      description: 'Bài học về CÁCH VIẾT tài liệu rút ra từ chỉnh sửa của người dùng (tổng quát, dùng được cho tài liệu sau). Không có thì để trống.',
      items: { type: 'object', properties: { text: { type: 'string', description: 'Một câu, dạng quy tắc ("Không …", "Viết … thay vì …").' }, why: { type: 'string', description: 'Người dùng đã sửa gì cho thấy điều này.' } }, required: ['text'] },
    },
  },
} as const

async function manualReviewPrompt(task: NonNullable<ReturnType<typeof getTaskRow>>, feature: NonNullable<ReturnType<typeof getFeature>>, mode: TaskMode, ask: string): Promise<string> {
  const { raw } = await docFile(feature, task, mode)
  const text = stripFrontMatter(raw).trim()
  const parts = splitSections(text)
  const what = mode === 'analyze' ? `bản phân tích yêu cầu của ${feature.jiraKey}` : `tài liệu "${task.title}" của ${feature.jiraKey}`
  const fence = '"""'
  return [
    `# Người dùng vừa tự sửa ${what}`,
    '',
    'Chỗ người dùng sửa là Ý CỦA HỌ — không hoàn tác, không viết lại phần họ đã sửa. Việc của bạn:',
    '1. `reply` (tiếng Việt, ngắn, theo từng phần): người dùng đã đổi gì — lược bỏ, đổi logic / hành vi, đổi câu chữ, thêm case… — và điều đó kéo theo gì (AC khác, quy tắc dùng chung, câu hỏi cần xác nhận, code / TDD phải theo).',
    '2. Chỗ họ sửa có mâu thuẫn với phần khác, với bản phân tích, `decisions/` hay code thật không → nói rõ trong `reply` để họ quyết; KHÔNG tự sửa phần họ đã sửa.',
    '3. Các phần KHÁC phải đổi theo cho khớp (vd quy tắc dùng chung, câu hỏi cần xác nhận, mục liên quan) → sửa nhỏ trả trong `edits` (đoạn chép nguyên văn → đoạn mới), viết lại phần lớn thì trả trong `parts` (toàn bộ nội dung mới của phần, bắt đầu bằng dòng tiêu đề). Không cần thì để trống.',
    '4. `lessons`: điều người dùng muốn về CÁCH VIẾT tài liệu, tổng quát để lần sau tự làm đúng (vd "Không lặp lại quy tắc trong từng AC", "Bỏ phần giải thích kỹ thuật cho khách"). Chỉ khi chỉnh sửa thể hiện rõ.',
    '5. Sửa vài câu / vài dòng trong một phần dài: dùng `edits` (`old` chép NGUYÊN VĂN đoạn hiện có, đủ dài để chỉ khớp một chỗ; `new` là đoạn thay) — KHÔNG chép lại cả phần. Chỉ trả cả phần trong `parts` khi viết lại phần lớn phần đó hoặc phần ngắn.',
    `Bạn ở bản sao CHỈ ĐỌC của repo và thư mục dùng chung ${feature.folder}. Cần kiểm chứng thì đọc nhanh đúng chỗ. Mỗi lần gọi Bash một lệnh.`,
    '',
    '## Chỗ người dùng sửa',
    ask.replace(MANUAL_TAG, '').trim(),
    '',
    '## Danh sách phần (tên dùng trong `parts.title`)',
    ...parts.map((p) => `- «${p.title}»`),
    mode === 'doc' ? `\n## Cách viết của team (phần khác viết lại phải theo)\n${await writingRules(task)}` : '',
    '',
    '## Tài liệu hiện tại',
    fence,
    text,
    fence,
  ].join('\n')
}

/** A part edit done: splice the rewritten parts into the document; the rest stays byte for byte. */
/** A turn's screens over the ones listed before: same / renamed screens (one name the start of the other) take the new entry. */
function mergeScreens(prevResult: string, now: AgentResult['screens']): AgentResult['screens'] {
  let before: AgentResult['screens'] = []
  try {
    before = parseAgentResult(JSON.parse(prevResult || '{}'))?.screens ?? []
  } catch {}
  const key = (n: string) => n.normalize('NFC').toLowerCase().replace(/\s*\(.*?\)\s*/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  const same = (a: string, b: string) => key(a) === key(b) || key(a).startsWith(key(b)) || key(b).startsWith(key(a))
  const out = [...now]
  before.forEach((b, i) => {
    if (out.some((x) => same(x.name, b.name))) return
    // Keep the old order: after the screen it followed.
    const prevName = before[i - 1]?.name
    const at = prevName ? out.findIndex((x) => same(x.name, prevName)) : -1
    out.splice(at >= 0 ? at + 1 : i === 0 ? 0 : out.length, 0, b)
  })
  return out
}

/** The screen a mockup ask is about ([Mockup] Màn: X / [Mockup] Kiểm tra màn «X» / [Chốt mockup] Màn «X»). */
function mockupScreenOf(bodies: string[]): string {
  for (const b of bodies) {
    const m = /^\[Mockup\] Màn: (.+?)(?: \((?:mới|chỉnh sửa)\))?$/m.exec(b) ?? /^\[(?:Mockup|Chốt mockup)\][^«\n]*«([^»]+)»/m.exec(b)
    if (m) return m[1].trim()
  }
  return ''
}

/** slug → spec screen the mockup task's images were tied to. */
function mapOfScreens(basis: string): Record<string, string> {
  try {
    return (JSON.parse(basis || '{}') as { screenMap?: Record<string, string> }).screenMap ?? {}
  } catch {
    return {}
  }
}

/** Per Claude session, the total it reported at its last turn (its cost so far). */
/**
 * A session past this many tokens of context is not resumed: every turn on it re-reads (and, once the cache is cold,
 * re-writes) all of it — dollars for a one-line answer. The next turn starts fresh with a handover from the talk.
 */
const SESSION_TOKEN_LIMIT = 200_000

/** The context the last model call of a turn carried (input + cache), from its stream log; 0 when unknown. */
function contextTokensOf(log: string): number {
  const lines = log.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!.trim()
    if (!l.startsWith('{"type":"assistant"')) continue
    try {
      const u = (JSON.parse(l) as { message?: { usage?: Record<string, number> } }).message?.usage
      if (u) return (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
    } catch {}
  }
  return 0
}

/** The same, for a session from before it was recorded: read off the last turn's log that ran on it. */
async function sessionTokens(task: { id: number; basis: string; sessionId: string }): Promise<number> {
  const known = sessionTokensOf(task.basis, task.sessionId)
  if (known) return known
  const last = listMessages(task.id).findLast((m) => m.role === 'agent' && m.logPath && !m.logPath.endsWith(`${SECTION_LOG}.jsonl`) && !m.logPath.endsWith(`${SKETCH_LOG}.jsonl`))
  if (!last) return 0
  const log = await readLog(last.logPath).catch(() => '')
  return log.includes(task.sessionId) ? contextTokensOf(log) : 0
}

/** How big the task's resumable session has grown (tokens of context at its last turn). */
function sessionTokensOf(basis: string, sessionId: string): number {
  try {
    const t = (JSON.parse(basis || '{}') as { sessionTokens?: { id: string; tokens: number } }).sessionTokens
    return t && t.id === sessionId ? t.tokens : 0
  } catch {
    return 0
  }
}

function sessionCostOf(basis: string): Record<string, number> {
  try {
    return (JSON.parse(basis || '{}') as { sessionCost?: Record<string, number> }).sessionCost ?? {}
  } catch {
    return {}
  }
}

/** Which kind of turn this is, for its model / effort (stages.ts). */
function stageOf(mode: TaskMode, uiMockup: boolean, sectionTurn: boolean): Stage {
  if (mode === 'analyze') return sectionTurn ? 'docEdit' : 'analyze'
  if (mode === 'doc') return sectionTurn ? 'docEdit' : 'docWrite'
  if (mode === 'code') return uiMockup ? 'mockup' : 'code'
  if (mode === 'resolve' || mode === 'sync') return 'code'
  if (mode === 'change' || mode === 'impact') return 'scan'
  if (mode === 'plan') return 'plan'
  if (mode === 'lessons') return 'lessons'
  return 'investigate'
}

const pickArgs = (cfg: { stageModels?: Record<string, { model: string; effort: string }> }, stage: Stage) => {
  const p = stagePick(cfg.stageModels, stage)
  return ['--model', p.model, '--effort', p.effort]
}

/**
 * Images in a document part: where the files are, and how to redraw one. An agent asked to "redraw the flow" looked
 * for `mockups/…` at the folder's root, found nothing, and put a mermaid block in its place — which neither the
 * app nor Confluence draws.
 */
function imageRule(folder: string, body: string): string {
  const imgs = [...new Set([...body.matchAll(/!\[[^\]]*\]\((mockups\/[^)\s]+)\)/g)].map((x) => x[1]))]
  return [
    `- Hình trong tài liệu (\`![…](mockups/<tên>.svg)\`) là file trong \`docs/mockups/\` của thư mục dùng chung${imgs.length ? ` — phần được góp ý có: ${imgs.map((x) => `\`${folder}/docs/${x}\``).join(', ')} (xem bằng Read)` : ''}.`,
    '- Sửa / vẽ lại một hình: đọc file SVG cũ, trả bản mới trong `mockups` với ĐÚNG `name` cũ (không đuôi .svg) — app ghi đè file; giữ nguyên dòng `![…](…)` trong tài liệu. Hình mới: `mockups` với tên mới + chèn dòng `![mô tả](mockups/<tên>.svg)` vào phần. KHÔNG thay hình bằng mermaid / khối code / ASCII — trang xem và Confluence không vẽ chúng.',
    '- Vẽ SVG: mọi chữ nằm gọn trong khung của nó (khung đủ rộng, xuống dòng bằng nhiều `<text>`), mũi tên và ghi chú không đè lên chữ / khung khác; sơ đồ nhiều nhánh thì giãn khung hình (width / height / viewBox) thay vì dồn chật.',
    '- Sơ đồ (luồng, trạng thái…) chọn loại nào cũng được — khối, sequence, state machine, swimlane… — miễn người đọc nhìn vào hình dung được luồng ngay: chọn loại hợp với điều cần nói nhất, đi theo một hướng đọc (trên xuống / trái sang phải), luồng chính nổi rõ, nhánh phụ / lỗi tách ra. Mỗi khung chỉ tên thành phần / trạng thái (một dòng, cùng lắm thêm một dòng phụ ngắn); nhãn mũi tên ≤ 5 từ. Chi tiết (ai ghi, khi nào xoá, ca nào giữ màn…) để ở bảng / mục khác của tài liệu, không nhồi vào khung. Mỗi mũi tên một ý; hai mũi tên ngược chiều từ cùng một cột không vẽ chung một dòng (nhìn thành mũi tên hai chiều).',
  ].join('\n')
}

/** Marks the app's ask to send a whole part again (sent once). */
const CUT_TAG = '[Gửi lại đủ phần]'
/** Marks the app's ask to send small edits again that did not match (sent once). */
const EDIT_TAG = '[Gửi lại chỗ sửa]'
/** Marks the app's ask to send the whole document: it is not written yet and the turn sent only changes to it (sent once). */
const WHOLE_TAG = '[Gửi lại cả tài liệu]'

/** Parts an agent rewrote, merged into the current document. A part sent back missing sub-sections keeps
 *  its old text (merging it would drop them) and the agent is asked once to send the whole part again. */
async function mergeDocParts(m: MessageRow, task: NonNullable<ReturnType<typeof getTaskRow>>, feature: NonNullable<ReturnType<typeof getFeature>>, mode: TaskMode, parts: Array<{ title: string; markdown: string }>, edits: AgentResult['edits'] = []) {
  const { raw } = await docFile(feature, task, mode)
  // No document yet, and the turn sent edits on top of it: those changes are to a document that never reached the
  // app (the agent answered more than once in the turn — a whole `doc`, then changes to it — and only the last
  // answer is read). Taking the parts as the document would keep a stub of it: ask for the whole document instead.
  if (!splitSections(raw).length && edits.length) {
    const asked = [...listMessages(task.id)].reverse().find((x) => x.role === 'user' && x.createdAt <= m.createdAt + 5)
    const again = !asked?.body.includes(WHOLE_TAG)
    if (again)
      insertMessage({
        taskId: task.id,
        role: 'user',
        state: 'queued',
        body: `${WHOLE_TAG} Tài liệu chưa được lưu: lượt vừa rồi chỉ gửi ${parts.length ? `${parts.length} phần và ` : ''}${edits.length} chỗ sửa trên một bản app chưa nhận được (chỉ lần trả cuối của lượt được đọc). Gửi lại TOÀN BỘ tài liệu — đã gồm các chỗ sửa đó — trong \`doc\`; \`parts\` / \`edits\` để trống.`,
      })
    return { raw, text: raw, note: notApplied([{ part: 'cả tài liệu', why: `chưa có tài liệu để ghép ${edits.length} chỗ sửa vào — ${again ? 'app đã nhờ agent gửi lại cả tài liệu' : 'nhắn agent gửi lại cả tài liệu trong `doc`'}` }]), applied: [] as AgentResult['edits'] }
  }
  // A document with no parts yet (its first write never came through): the parts sent ARE the document — there is
  // nothing to place them into, and dropping them leaves it empty while the agent believes it wrote it.
  const r = !splitSections(raw).length && parts.length ? { text: `${parts.map((p) => p.markdown.trim()).join('\n\n')}\n`, missed: [] as string[], cut: [] as Array<{ title: string; lost: string[] }> } : replaceParts(raw, parts)
  // Small edits on top: verbatim text → new text, inside the part they name.
  const e = edits.length ? applyEdits(r.text, edits) : { text: r.text, failed: [], touched: [], applied: [] }
  const text = e.text
  // What did not go in, said under the agent's answer (its `reply` reads as if everything did).
  const skipped: Array<{ part: string; why: string }> = []
  if (e.failed.length) {
    const asked = [...listMessages(task.id)].reverse().find((x) => x.role === 'user' && x.createdAt <= m.createdAt + 5)
    const again = !asked?.body.includes(EDIT_TAG)
    if (again)
      insertMessage({
        taskId: task.id,
        role: 'user',
        state: 'queued',
        // Everything the agent needs to do it again in a new run: what was asked, what it meant to change (find AND
        // replace, whole), and the passage of the document nearest to what it quoted.
        body: sectionMessage(
          e.failed[0].part,
          [
            `${EDIT_TAG} App chưa áp dụng được ${e.failed.length} chỗ sửa của lượt vừa rồi, vì đoạn \`find\` không khớp đúng một chỗ trong tài liệu hiện tại. Các chỗ sửa khác đã vào — không làm lại.`,
            ...(asked && !asked.body.includes(EDIT_TAG) ? ['', 'Yêu cầu của lượt đó:', '```', (parseSectionMessage(asked.body)?.text ?? asked.body).slice(0, 2000), '```'] : []),
            ...e.failed.flatMap((f, i) => [
              '',
              `### Chỗ ${i + 1} — «${f.part}» (${f.why})`,
              'find bạn gửi:',
              '```',
              f.find,
              '```',
              'replace bạn gửi:',
              '```',
              f.replace,
              '```',
              ...(f.near ? ['Đoạn gần nhất trong tài liệu (có thể chính là đoạn bạn định sửa — chép lại đúng như vầy):', '```', f.near, '```'] : []),
            ]),
            '',
            'Đọc lại đúng các đoạn đó trong tài liệu, rồi gửi lại các chỗ sửa này với `find` chép NGUYÊN VĂN từ tài liệu (đủ dài để chỉ khớp một chỗ) và `replace` giữ đúng ý thay đổi ở trên. Đoạn đó đã đổi khác hẳn, hoặc không cần sửa nữa: nói rõ trong `reply`.',
          ].join('\n'),
          [],
          // A fix of the reviewer's points may touch every part it needs: the retry is held to no less.
          Boolean(asked && isPointAsk(parseSectionMessage(asked.body)?.text ?? '')),
        ),
      })
    for (const f of e.failed) skipped.push({ part: f.part, why: `${f.why} — ${again ? 'app đã nhờ agent gửi lại chỗ sửa này' : 'nhắn agent gửi lại chỗ sửa này'}` })
  }
  for (const t of r.missed) skipped.push({ part: t, why: 'không thấy phần này trong tài liệu' })
  if (r.cut.length) {
    // Asked once to send the whole part back; a second short one is left to the user.
    const asked = [...listMessages(task.id)].reverse().find((x) => x.role === 'user' && x.createdAt <= m.createdAt + 5)
    const again = !asked?.body.includes(CUT_TAG)
    if (again)
      for (const c of r.cut)
        insertMessage({
          taskId: task.id,
          role: 'user',
          state: 'queued',
          body: sectionMessage(c.title, `${CUT_TAG} Bản bạn vừa gửi cho phần này thiếu các mục: ${c.lost.map((h) => `«${h}»`).join(', ')}, nên app chưa ghép. Gửi lại TOÀN BỘ phần «${c.title}» — giữ nguyên văn mọi mục không cần sửa, chỉ áp dụng thay đổi vừa làm. Nếu bạn CỐ Ý bỏ các mục đó (vd mục mẫu không có), gửi lại phần kèm \`removed\` ghi tiêu đề các mục đó.`, []),
        })
    for (const c of r.cut) skipped.push({ part: c.title, why: `bản agent gửi thiếu mục ${c.lost.map((h) => `«${h}»`).join(', ')} — ghép vào sẽ mất các mục đó, nên giữ bản cũ; ${again ? 'app đã nhờ agent gửi lại đủ phần' : 'nhắn agent gửi lại đủ cả phần'}` })
  }
  // The edits that went in, under the document's own part titles (what the screens track per part).
  return { raw, text, note: notApplied(skipped), applied: e.applied }
}

function docTitleOf(raw: string): string {
  return /^title:\s*(.+)$/m.exec(raw.match(/^---\n[\s\S]*?\n---/)?.[0] ?? '')?.[1]?.trim() ?? ''
}

/**
 * Long parts sent back whole for a few changed lines (the slow way — every character is written out again):
 * said in the turn's message, so it shows why the turn took minutes.
 */
async function copiedWhole(feature: NonNullable<ReturnType<typeof getFeature>>, task: NonNullable<ReturnType<typeof getTaskRow>>, parts: Array<{ title: string; markdown: string }>): Promise<string> {
  const { raw } = await docFile(feature, task, 'doc').catch(() => ({ raw: '' }))
  const now = splitSections(stripFrontMatter(raw).trim())
  const slow = parts.flatMap((p) => {
    const old = now.find((x) => x.title === p.title)
    if (!old || old.body.length < 8000) return []
    const changed = hunks(old.body, p.markdown).reduce((n, h) => n + Math.max(h.old.length, h.now.length), 0)
    return changed / Math.max(1, old.body.split('\n').length) < 0.2 ? [`«${p.title}» (${Math.round(p.markdown.length / 1000)}k ký tự, đổi ${changed} dòng)`] : []
  })
  return slow.length ? `\n\n_Agent chép lại cả phần dài chỉ để đổi vài dòng: ${slow.join(', ')} — vì vậy lượt này lâu._` : ''
}

/** The agent's answer to a talk about a review point concludes "keep as it is" (asked to open its reply so). */
const KEEP_MARK = /^\s*\[Giữ nguyên\]/

/**
 * A talk about a review point ("Về góp ý R5 …") that ended in agreement to keep the document as it is: the
 * point is settled — marked resolved, as if the user pressed "Đã giải quyết" (re-openable).
 */
async function settleTalkedPoints(feature: NonNullable<ReturnType<typeof getFeature>>, task: NonNullable<ReturnType<typeof getTaskRow>>, replyId: number) {
  const taskId = task.id
  const msgs = listMessages(taskId)
  const at = msgs.findIndex((x) => x.id === replyId)
  const asked: string[] = []
  for (let j = at - 1; j >= 0; j--) {
    const x = msgs[j]!
    if (x.role === 'agent' || x.role === 'review') break
    const id = x.role === 'user' ? /Về góp ý (R\d+) của reviewer/.exec(x.body)?.[1] : undefined
    if (id) asked.push(id)
  }
  if (!asked.length) return
  const t = getTaskRow(taskId)
  let rv: import('./doc-findings').DocFindings | undefined
  try {
    rv = (JSON.parse(t?.basis || '{}') as { rv?: typeof rv }).rv
  } catch {}
  for (const id of asked) if (rv) rv = resolvePoint(rv, id, true) ?? rv
  if (!rv) return
  patchBasis(taskId, { rv })
  // The part's own record of the point too (it overrides `rv` once the point was opened / closed there).
  const md = (await docFile(feature, task, 'doc').catch(() => ({ raw: '' }))).raw
  const bodies = splitSections(md)
  const items = rv.items
  const now = Math.floor(Date.now() / 1000)
  updatePartStates(taskId, md, (s) =>
    asked.reduce<PartStates>((x, id) => {
      const part = items.find((i) => i.id === id)?.part
      return part ? applyPart(x, part, { type: 'resolvePoint', id, at: now }, bodies.find((b) => b.title === part)?.body) : x
    }, s),
  )
}

async function finalizeSections(m: MessageRow, task: NonNullable<ReturnType<typeof getTaskRow>>, out: AgentResult, cost: number) {
  const feature = getFeature(task.featureId)
  const mode = feature ? modeOf(task, feature) : 'code'
  // Images it drew or redrew for these parts (same name = the file is replaced).
  if (mode === 'doc' && feature && out.mockups.length) await saveMockups(feature, out.mockups).catch((err) => console.error('[coding] mockups', err))
  let note = ''
  // Parts the user wrote by hand stay theirs: changed only when this turn is their own feedback on that part —
  // or a fix of the reviewer's points, which may change every part the point touches (R9 was fixed in another part).
  const mine = mode === 'doc' ? userPartsOf(task.id) : []
  // The parts this turn is the user's own word on (feedback on a part, "Nhờ sửa", a review point they picked).
  const askedFor: string[] = []
  // The reviewer's points it was asked about (to fix, or talked over).
  const askedPoints: string[] = []
  // Typed in the chat (or the app's retry of a turn already let through): it may change whatever part it names.
  let anyPart = false
  if (mode === 'doc') {
    const before = listMessages(task.id).filter((x) => x.id < m.id)
    const from = before.map((x) => x.role !== 'user').lastIndexOf(true)
    for (const x of before.slice(from + 1)) {
      const sec = x.role === 'user' && x.state !== 'cancelled' ? parseSectionMessage(x.body) : null
      if (!sec) continue
      askedFor.push(sec.title)
      if (isContinuation(sec.text) || sec.text.startsWith(EDIT_TAG)) anyPart = true
      if (isPointAsk(sec.text)) askedPoints.push(...pointIdsOf(sec.text))
    }
  }
  const theirs = (t: string) => !anyPart && !askedPoints.length && mine.includes(t) && !askedFor.includes(t)
  if (mode === 'doc' && !out.doc && !out.parts.length && !out.edits.length && KEEP_MARK.test(out.reply || out.summary || '') && feature) await settleTalkedPoints(feature, task, m.id)
  const kept = [...new Set([...out.parts.map((p) => p.title), ...out.edits.map((x) => x.part)].filter(theirs))]
  if (kept.length) {
    const now = feature ? (await docFile(feature, task, mode).catch(() => ({ raw: '' }))).raw : ''
    const withheld = { base: Object.fromEntries(splitSections(now).filter((p) => kept.includes(p.title)).map((p) => [p.title, p.hash])), parts: out.parts.filter((p) => theirs(p.title)), edits: out.edits.filter((x) => theirs(x.part)) }
    out = { ...out, withheld, parts: out.parts.filter((p) => !theirs(p.title)), edits: out.edits.filter((x) => !theirs(x.part)) }
  }
  // The reviewer's points this fix dealt with (asked for, or settled along the way): marked fixed — once the change is in.
  const sent = Boolean(out.parts.length || out.edits.length)
  const settle = mode === 'doc' && out.settled.length && sent ? out.settled : []
  // The document before and after the turn: each part's review state follows it (part-state).
  let before = ''
  let after = ''
  if (feature && (out.parts.length || out.edits.length)) {
    const { raw, text, note: n, applied } = await mergeDocParts(m, task, feature, mode, out.parts, out.edits)
    out = { ...out, edits: applied }
    note = n + note
    before = raw
    if (mode === 'analyze') {
      await saveAnalysis(feature, text).catch((err) => console.error('[coding] analysis', err))
      // The task's result follows the document, so a later reload shows the new text.
      const prev = parseResult(task.result)
      if (prev) patchTask(task.id, { result: JSON.stringify({ ...prev, analysis: text }) })
    } else {
      await saveDoc(feature, task, text, docTitleOf(raw)).catch((err) => console.error('[coding] doc', err))
      // Rewritten on the user's own word (feedback on that part, "Nhờ sửa"): theirs from now on, like a hand edit.
      addUserParts(task.id, [...out.parts.map((p) => p.title), ...out.edits.map((x) => x.part)].filter((t) => askedFor.includes(t)))
    }
    after = (await docFile(feature, task, mode).catch(() => ({ raw: text }))).raw
  }
  // Some of what it sent went in (front matter aside: every save rewrites it).
  const moved = Boolean(before) && stripFrontMatter(before).trim() !== stripFrontMatter(after).trim()
  // Points asked about or said dealt with are recorded even when no text changed (an answer, "already there") — but
  // the agent's word that they are dealt with stands only when its change went in, or it sent none on purpose: what
  // it sent and the app could not apply leaves them open (the retry the app asked for settles them).
  if (feature && (mode === 'doc' || mode === 'analyze') && (before || askedPoints.length || out.settled.length)) {
    const now = before ? '' : (await docFile(feature, task, mode).catch(() => ({ raw: '' }))).raw
    recordTurn(task.id, m, before || now, after || now, mode === 'doc' && (!sent || moved) ? out.settled : [])
  }
  // The user's own edits looked at: what it learnt about writing goes to the lessons every document agent reads.
  const asked = [...listMessages(task.id)].reverse().find((x) => x.role === 'user' && x.createdAt <= m.createdAt + 5)
  const manualTurn = Boolean(asked?.body.startsWith(MANUAL_TAG))
  // Feedback on one part that states a general rule: a writing lesson too, for every document agent and reviewer (both apps).
  if (!manualTurn && feature && out.elsewhere?.rule && mode === 'doc') {
    const said = asked ? parseSectionMessage(asked.body)?.text ?? '' : ''
    const n = await addDocLessons(isSpec(task) ? 'spec' : 'tdd', feature.jiraKey, [{ text: out.elsewhere.rule, why: said ? `Góp ý: ${said.slice(0, 200)}` : '' }]).catch(() => 0)
    if (n) note += `\n\nĐã ghi bài học cách viết: «${out.elsewhere.rule}»`
  }
  if (manualTurn && feature) {
    const lessons = (out.lessons ?? []).map((l) => ({ text: l.text, why: l.why }))
    const n = lessons.length ? await addDocLessons(mode === 'analyze' ? 'analysis' : isSpec(task) ? 'spec' : 'tdd', feature.jiraKey, lessons).catch(() => 0) : 0
    if (n) note += `\n\nĐã ghi ${n} bài học cách viết: ${lessons.map((l) => `«${l.text}»`).join('; ')}`
    // Only the parts this turn looked at leave the list; parts edited (again) meanwhile stay to be checked.
    const looked = [...(asked?.body ?? '').matchAll(/^### Phần «(.+?)»$/gm)].map((x) => x[1])
    const at = (asked?.createdAt ?? 0) * 1000
    let edits: Array<{ title: string; at: string }> = []
    try {
      edits = (JSON.parse(getTaskRow(task.id)?.basis || '{}') as { manualEdits?: Array<{ title: string; at: string }> }).manualEdits ?? []
    } catch {}
    patchBasis(task.id, { manualEdits: edits.filter((e) => !looked.includes(e.title) || Date.parse(e.at) > at) })
  }
  if (settle.length) {
    const rv = docFindingsOf(task.id)
    // Only the points of the parts this turn changed — or the points it was asked about, fixed where they are felt —, not dealt with already.
    const changed = new Set([...out.parts.map((p) => p.title), ...out.edits.map((x) => x.part)])
    const done = (rv?.items ?? []).filter((x) => settle.includes(x.id) && x.status !== 'fixed' && x.status !== 'resolved' && (!x.part || changed.has(x.part) || (moved && askedPoints.includes(x.id))))
    if (rv && done.length) {
      const ids = new Set(done.map((x) => x.id))
      // `was`: where an undo of this fix (or the user's "Mở lại") puts it back.
      patchBasis(task.id, { rv: { ...rv, items: rv.items.map((x) => (ids.has(x.id) ? { ...x, status: 'fixed' as const, was: x.status as DocFinding['was'], note: 'Agent đã xử lý ở lần sửa phần này (chưa qua reviewer xác nhận).' } : x)) } })
      note += `\n\nĐã xử lý xong góp ý của reviewer: ${done.map((x) => x.id).join(', ')}.`
    }
  }
  // First, not under an answer that reads as if everything went in.
  const reply = `${kept.length ? withheldNote(kept) : ''}${out.reply || out.summary || (out.status === 'question' ? out.question : '')}${note}`
  if (!finishMessage(m.id, out.status === 'blocked' ? 'failed' : 'done', { body: reply, message: out.status === 'blocked' ? reply : '', result: JSON.stringify(out), costUsd: cost })) return
  // Back to where it was (reported analysis / ready document); a document changed this way needs a new review before publishing.
  patchTask(task.id, { state: mode === 'analyze' ? 'reported' : 'ready', costUsd: task.costUsd + cost })
  await refreshStatus(task.featureId)
  if (mode === 'doc') await forwardPeerAsks(m, task, out).catch((err) => console.error('[coding] peer asks', err))
  if (queuedMessages(task.id).length) {
    await startTurn(task.id)
    return
  }
  // A document changed part by part goes through the same review ↔ fix loop as a full write (until Confluence takes over the reviews).
  const external = Boolean(parsePublish(getTaskRow(task.id)?.publish ?? '')?.review?.itemId)
  // The review's points are fixed a batch at a time (reviewFixText): the next batch before the next review.
  if (mode === 'doc' && !external && fixSentOf(task.id).length && !userEditing(task.id, m.id)) {
    const rv = lastReviewResult(task.id)
    if (rv && nextFixBatch(task.id, rv).length) {
      const r = await startTurn(task.id, await reviewFixText(task, rv))
      if (!r.ok) insertMessage({ taskId: task.id, role: 'app', body: `Không tự sửa tiếp theo review được: ${r.message}`, state: 'done' })
      return
    }
  }
  // After a fix turn, the next round runs even when nothing changed: the reviewer judges the writer's objections.
  if (mode === 'doc' && (out.parts.length || out.edits.length || openFindings(task.id).length || manualTurn) && !external && !userEditing(task.id, m.id) && reviewsSinceUser(task.id) < reviewCap(mode)) await startReview(task.id)
}

/* ── self review ↔ fix ──────────────────────────────────────────────────── */

/**
 * How many review ↔ fix rounds run by themselves: the configured number for
 * code; a document keeps going until a review finds nothing to fix (at most 3 —
 * the rounds converge, see previousReviews; what is left goes to the user). 0 in the config turns both off.
 */
function reviewCap(mode: TaskMode): number {
  const n = getCodingConfig().reviewRounds
  // A document: the loop runs until it is clean — its normal rounds, then the settling one (doc-findings) —
  // so the user gets a finished document, not points left half done.
  return mode === 'doc' && n > 0 ? DOC_ROUND_LIMIT + 1 : n
}

/**
 * The parts a document review reads: only those changed since the last review that ran to the end
 * (their hashes kept on the task), not the whole document again each round.
 */
async function reviewScope(feature: NonNullable<ReturnType<typeof getFeature>>, task: NonNullable<ReturnType<typeof getTaskRow>>): Promise<string> {
  const text = stripFrontMatter(await fs.readFile(docPath(feature, task), 'utf8').catch(() => ''))
  const parts = splitSections(text)
  let before: Record<string, string> = {}
  try {
    before = (JSON.parse(task.basis || '{}') as { reviewedParts?: Record<string, string> }).reviewedParts ?? {}
  } catch {}
  patchBasis(task.id, { reviewingParts: Object.fromEntries(parts.map((p) => [p.title, p.hash])) })
  if (!Object.keys(before).length) return ''
  const changed = parts.filter((p) => before[p.title] !== p.hash)
  if (!changed.length || changed.length === parts.length) return ''
  return [
    '',
    '## Phạm vi lần này',
    `Các phần khác đã được review ở lượt trước và không đổi. Lần này CHỈ soát các phần đã đổi: ${changed.map((p) => `«${p.title}»`).join(', ')} — đọc phần khác chỉ khi cần đối chiếu (vd một AC nhắc tới quy tắc chung). Không nêu điểm mới ở phần không đổi; điểm cũ còn mở vẫn đánh giá như hướng dẫn ở trên.`,
  ].join('\n')
}

/**
 * The user pressed review / fix: a new review ↔ fix loop starts there, with its
 * own rounds (a done marker, not shown — reviewsSinceUser stops at it). Without
 * it, each press added to the count until the loop stopped after one fix,
 * leaving the fixed points unchecked.
 */
export function startLoop(taskId: number) {
  insertMessage({ taskId, role: 'user', body: REVIEW_MARK, state: 'done' })
}

/** Review turns since the user last said something or approved a commit — the loop's round count. `beforeId`: only messages before it. */
function reviewsSinceUser(taskId: number, beforeId = Infinity): number {
  let n = 0
  for (const m of [...listMessages(taskId)].filter((x) => x.id < beforeId).reverse()) {
    // The loop's own fix request (queued when the agents were full) is not the user writing.
    if ((m.role === 'user' && !m.body.startsWith(REVIEW_FIX_TAG)) || m.role === 'app') break
    if (m.role === 'review' && m.state === 'done') n++
  }
  return n
}

/** What the loop itself (or the chain) asks — not the user editing. */
const loopAsk = (b: string) => b === REVIEW_MARK || b.startsWith(REVIEW_FIX_TAG) || b.startsWith(CHAIN_TAG)

/**
 * Who asked for the agent turn `msgs[i]`: the user (feedback on a part, "Nhờ sửa", a fix of a review point they
 * picked) or the agent's own loop (a fix after its self-review, a changed input, a check of hand edits).
 */
export function askedBy(msgs: Array<{ role: string; state: string; body: string }>, i: number): 'user' | 'loop' {
  for (let j = i - 1; j >= 0; j--) {
    const m = msgs[j]!
    if (m.role === 'agent' || m.role === 'review') break
    if (m.role === 'user' && m.state !== 'cancelled' && !loopAsk(m.body) && !m.body.startsWith(MANUAL_TAG)) return 'user'
  }
  return 'loop'
}

/**
 * A document turn the user asked for (feedback on parts, a hand edit, a
 * message) once the document has been reviewed: no review starts by itself —
 * the user is still editing, and reviewing each edit only raises points on a
 * half-done version. They press "Review lại" when done.
 */
function userEditing(taskId: number, turnId: number): boolean {
  const before = listMessages(taskId).filter((x) => x.id < turnId)
  if (!before.some((x) => x.role === 'review' && x.state === 'done')) return false
  // The messages this turn answers: the user's since the last agent / review / app message.
  const from = before.map((x) => x.role !== 'user').lastIndexOf(true)
  return before.slice(from + 1).some((x) => x.role === 'user' && x.state !== 'cancelled' && !loopAsk(x.body))
}

/** The latest answer, when its changes to the user's own parts were held back and not put in since. */
export function lastWithheld(taskId: number): { id: number; parts: string[] } | null {
  const m = listMessages(taskId).findLast((x) => x.role === 'agent' && x.state === 'done')
  return m && withheldParts(m.body).length && basisOf(taskId).withheldDone !== m.id ? { id: m.id, parts: withheldParts(m.body) } : null
}

/** Those changes: kept with the answer, or (answers from before that) read from the turn's log. */
export async function withheldChanges(taskId: number, msgId: number): Promise<NonNullable<AgentResult['withheld']> | null> {
  const held = lastWithheld(taskId)
  const m = held?.id === msgId ? listMessages(taskId).find((x) => x.id === msgId) : undefined
  if (!held || !m) return null
  const saved = parseResult(m.result)?.withheld
  if (saved) return saved
  const out = m.logPath ? parseAgentResult(lastResult(await readLog(m.logPath))?.structured_output) : null
  return out ? { parts: out.parts.filter((p) => held.parts.includes(p.title)), edits: out.edits.filter((x) => held.parts.includes(x.part)) } : null
}

/**
 * Parts of a document the user wrote by hand (since it was last written as a
 * whole): the review ↔ fix loop does not rewrite them — what the reviewer
 * finds there goes to the user as a suggestion (doc-findings `ask`).
 */
export function userPartsOf(taskId: number): string[] {
  try {
    const u = (JSON.parse(getTaskRow(taskId)?.basis || '{}') as { userParts?: unknown }).userParts
    return Array.isArray(u) ? u.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

function addUserParts(taskId: number, titles: string[]) {
  const mine = userPartsOf(taskId)
  const more = titles.filter((t) => !mine.includes(t))
  if (more.length) patchBasis(taskId, { userParts: [...mine, ...more] })
}

/* ── each part's review state (part-state, basis.parts) ─────────────── */

function basisOf(taskId: number): Record<string, unknown> {
  try {
    return (JSON.parse(getTaskRow(taskId)?.basis || '{}') as Record<string, unknown>) ?? {}
  } catch {
    return {}
  }
}

/** The parts an agent turn changed (its `parts` and `edits`, as stored when it finished). */
function turnParts(m: MessageRow): string[] {
  if (m.role !== 'agent' || m.state !== 'done' || !m.result) return []
  try {
    const out = parseAgentResult(JSON.parse(m.result))
    return [...new Set([...(out?.parts ?? []).map((x) => x.title), ...(out?.edits ?? []).map((x) => x.part)])]
  } catch {
    return []
  }
}

/** A task's messages as part talk (point-talks): who said what, when, and the parts each agent turn changed. */
function talkRows(msgs: MessageRow[]) {
  return msgs.map((m) => ({ role: m.role, state: m.state, body: m.role === 'agent' ? m.body || m.message : m.body, at: m.createdAt, parts: turnParts(m) }))
}

/**
 * The user messages agent turn `msgs[i]` answered (those since the agent / the reviewer last spoke), and — for an
 * app retry among them — the kind of the real ask before them it carries on from.
 */
function turnAsksOf(msgs: MessageRow[], i: number): { asks: Array<{ title?: string; text: string }>; inherit: 'request' | 'points' | 'none' } {
  const asks: Array<{ title?: string; text: string }> = []
  let from = i
  for (let j = i - 1; j >= 0; j--) {
    const u = msgs[j]!
    if (u.role === 'agent' || u.role === 'review') break
    from = j
    if (u.role !== 'user' || u.state === 'cancelled' || !u.body.trim()) continue
    const sec = parseSectionMessage(u.body)
    asks.unshift(sec ? { title: sec.title, text: sec.text } : { text: u.body })
  }
  const earlier = msgs.slice(0, from).filter((x) => x.role === 'user' && x.state !== 'cancelled' && x.body.trim())
  return { asks, inherit: lastAskKind(earlier.map((x) => parseSectionMessage(x.body)?.text ?? x.body)) }
}

/** What an agent turn's asks make its change of `title`: the user's own (a new ask, or beyond the parts asked about), a fix of the reviewer's points, or the agent's own. */
function turnKind(msgs: MessageRow[], i: number, title: string): 'request' | 'points' | 'none' {
  const { asks, inherit } = turnAsksOf(msgs, i)
  const kinds = asks.map((a) => ({ a, k: askKind(a.text) === 'retry' ? inherit : askKind(a.text) }))
  if (kinds.some((x) => x.k === 'request' && (!x.a.title || x.a.title === title))) return 'request'
  if (kinds.some((x) => x.k === 'points' && x.a.title === title)) return 'points'
  return kinds.some((x) => x.k !== 'none') ? 'request' : 'none'
}

/**
 * The task's per-part review states (part-state). A task reviewed before they existed gets them once, from what
 * the old marks said — the text staged by "Góp ý phần này", the changes since (whose), the fixes asked for points
 * and answered by a turn that rewrote the part —, then they are written at each event only. `doc`: the document now.
 */
export function partStatesOf(taskId: number, doc: string): PartStates {
  const b = basisOf(taskId)
  if (b.parts && typeof b.parts === 'object') return b.parts as PartStates
  const parts = splitSections(stripFrontMatter(doc).trim())
  if (!taskId || !parts.length) return {}
  const msgs = listMessages(taskId)
  const threads = partThreads(talkRows(msgs), parseSectionMessage)
  const staged = (b.staged && typeof b.staged === 'object' ? b.staged : {}) as Record<string, { body: string; hash: string; at: number }>
  const hands = (Array.isArray(b.manualEdits) ? b.manualEdits : []) as Array<{ title: string; at: string }>
  const rv = docFindingsOf(taskId)
  const fixed: Record<string, Record<string, { at: number; parts: string[] }>> = {}
  for (const p of parts) {
    const talks = talksByPoint(threads.get(p.title) ?? [], p.title)
    for (const x of rv?.items ?? [])
      if (x.part === p.title && x.status !== 'fixed' && x.status !== 'resolved') {
        const t = talks.get(x.id)
        if (t?.fixed) (fixed[p.title] ??= {})[x.id] = { at: t.fixedAt ?? 0, parts: t.fixedParts ?? [p.title] }
      }
  }
  const since = (title: string, at: number) => {
    let own = false
    let by: 'hand' | 'request' | 'ai' | undefined
    let last = 0
    msgs.forEach((m, i) => {
      if (m.createdAt < at || !turnParts(m).includes(title)) return
      const k = turnKind(msgs, i, title)
      own ||= k === 'request'
      by = k === 'none' ? 'ai' : 'request'
      last = m.createdAt
    })
    const hand = hands.find((e) => e.title === title)
    const handAt = hand ? Date.parse(hand.at) / 1000 : 0
    if (hand && handAt >= at) {
      own = true
      if (handAt >= last) by = 'hand'
    }
    return { own, by }
  }
  const states = migrate(parts, { at: Math.floor(Date.now() / 1000), staged, since, fixed })
  patchBasis(taskId, { parts: states })
  return states
}

/** The part states changed and written back (read again first: nothing written since is lost). */
export function updatePartStates(taskId: number, doc: string, fn: (s: PartStates) => PartStates): PartStates {
  if (!taskId) return {}
  const cur = partStatesOf(taskId, doc)
  const next = fn(cur)
  // Nothing tracked and nothing to track (no document yet): not written, so the first document still migrates.
  if (!Object.keys(next).length && !Object.keys(cur).length) return next
  patchBasis(taskId, { parts: next })
  return next
}

/** A finished agent turn (`before` → `after`: the document around it): each part's state follows it (part-state applyTurn). */
function recordTurn(taskId: number, m: MessageRow, before: string, after: string, settled: string[]) {
  const msgs = listMessages(taskId)
  const i = msgs.findIndex((x) => x.id === m.id)
  if (i < 0) return
  const { asks, inherit } = turnAsksOf(msgs, i)
  const bodies = (t: string) => Object.fromEntries(splitSections(stripFrontMatter(t).trim()).map((p) => [p.title, p.body]))
  const items = docFindingsOf(taskId)?.items ?? []
  updatePartStates(taskId, before, (s) =>
    applyTurn(s, { from: m.createdAt, at: Math.floor(Date.now() / 1000), asks, inherit, before: bodies(before), after: bodies(after), settled }, (id) => items.find((x) => x.id === id)?.part),
  )
}

/** A review round folded in: each part's record of its points follows the reviewer's word; a new batch starts them afresh. */
function recordReview(taskId: number, round: number, previous: Array<{ id: string; status: string }>, rv: DocFindings, at: number) {
  // A new batch numbers its points from R1 again: talks about an R17 of an older batch are not about this one.
  if (round <= 1) patchBasis(taskId, { rvSince: at })
  const b = basisOf(taskId)
  if (!b.parts || typeof b.parts !== 'object') return
  let s = b.parts as PartStates
  if (round <= 1) s = freshBatch(s)
  else
    for (const p of previous) {
      const title = rv.items.find((x) => x.id === p.id)?.part
      if (title && s[title]) s = { ...s, [title]: nextPart(s[title]!, { type: 'reviewed', id: p.id, verdict: p.status, at: Math.floor(Date.now() / 1000) }) }
    }
  patchBasis(taskId, { parts: s })
}

/** A clean "Review & xác nhận" of the whole document: every part's changes so far count as reviewed (part-state `confirmed`). */
function confirmParts(taskId: number) {
  const b = basisOf(taskId)
  if (!b.parts || typeof b.parts !== 'object') return
  const at = Math.floor(Date.now() / 1000)
  patchBasis(taskId, { parts: Object.fromEntries(Object.entries(b.parts as PartStates).map(([t, s]) => [t, nextPart(s, { type: 'confirmed', at })])) })
}

/** The parts the user's feedback names in the messages the agent turn `beforeId` answers. */
function askedParts(taskId: number, beforeId: number): string[] {
  const msgs = listMessages(taskId).filter((x) => x.id < beforeId)
  const titles: string[] = []
  for (let j = msgs.length - 1; j >= 0; j--) {
    const u = msgs[j]!
    if (u.role === 'agent' || u.role === 'review') break
    const sec = u.role === 'user' && u.state !== 'cancelled' ? parseSectionMessage(u.body) : null
    if (sec) titles.push(sec.title)
  }
  return titles
}

/** Messages that change a document part by part — its self-review points carry over them. */
const keepsFindings = (b: string) => b === REVIEW_MARK || b.startsWith(REVIEW_FIX_TAG) || b.startsWith(CHAIN_TAG) || b.startsWith(MANUAL_TAG) || Boolean(parseSectionMessage(b))

/**
 * The round of a document's self-review points, for the review `beforeId`:
 * the batch goes on over the user's feedback on parts and their hand edits
 * (the loop's count, reviewsSinceUser, starts again there); only a message
 * asking the whole document again starts a new batch at round 1.
 */
function docRound(taskId: number, beforeId: number): number {
  const msgs = listMessages(taskId).filter((m) => m.id < beforeId)
  const last = msgs.map((m) => m.role === 'review' && m.state === 'done').lastIndexOf(true)
  if (last < 0) return 1
  const fresh = msgs.slice(last + 1).some((m) => m.role === 'user' && m.state !== 'cancelled' && !keepsFindings(m.body))
  return fresh ? 1 : roundsOf(docFindingsOf(taskId)) + 1
}

/** For a document review: the team's writing rules, and how much breaking each one weighs. */
async function reviewStyleRules(task: { docKind?: string }): Promise<string> {
  const rules = await writingRules(task)
  if (!rules) return ''
  return [
    '',
    '## Cách viết của team — soát thêm',
    rules,
    '',
    isSpec(task)
      ? 'Mức độ: chi tiết kỹ thuật trong tài liệu (tên hàm, tên file, tên tầng, mã HTTP / mã lỗi, code block — mục "Luôn cắt" 7) → **major**. Lệch khung mẫu → **major**: mục / mục con / khối mẫu không có (vd "Màn hình", "Ngoài phạm vi", bảng thuật ngữ), chi tiết đặt sai mục (chi tiết màn / kịch bản ở phần tổng quan thay vì AC), phần 2 trỏ số AC / BR, ghi tình trạng code hay ghi chú công việc — `comment` nói rõ chuyển nội dung đó về đâu hoặc cắt. Các mục "Luôn cắt" khác và văn phong → **minor**, gom vào ít điểm (một điểm cho một loại lỗi, kèm vài chỗ ví dụ). Vẫn soát đủ case lỗi / biên / quyền / offline như trên — viết thành hành vi user thấy được.'
      : 'Mức độ: vi phạm "Luôn cắt" và văn phong → **minor**, gom vào ít điểm (một điểm cho một loại lỗi, kèm vài chỗ ví dụ). Code block, mục rỗng / "Không áp dụng" còn sót → minor. Mục của mẫu bị xoá vì không áp dụng cho việc này (vd không đụng SDK) KHÔNG phải "thiếu mục". Lệch khung mục thay đổi theo tầng / theo crate → **major**, gom một điểm cho mỗi loại kèm vài file ví dụ: file xếp sai tầng (đường dẫn thuộc tầng khác), một file xuất hiện ở nhiều tầng, ô «Thay đổi» dài quá hai câu (chép hành vi, edge case, lý do vào ô — chỗ của nó là mục edge case / bảng con của mẫu), thiếu bảng con mà mẫu bắt buộc cho tầng đó. KHÔNG đòi thêm chi tiết vào ô «Thay đổi» — điểm cần chi tiết thì chỉ mục / bảng con của mẫu dành cho nó. Đối chiếu với TDD của repo khác trong việc này (\`docs/tdd-*.md\` trong thư mục dùng chung) và code của repo đó nếu đọc được → **major**: câu hỏi / rủi ro ở phần câu hỏi cần chốt mà TDD hay code repo kia đã trả lời (\`comment\` dẫn chỗ trả lời, nói ghi thành nội dung); chỗ hai bên gặp nhau (API, kiểu, mã lỗi / cách map, ai xử lý gì, luồng) ghi khác TDD kia. Câu hỏi cho repo kia mà TDD kia chưa trả lời: nêu là cần hỏi qua \`peer_asks\`, không phải để trong tài liệu.',
  ].join('\n')
}

/** For a document review: each point names its part; the parts the user wrote by hand are said. */
async function partsLine(feature: NonNullable<ReturnType<typeof getFeature>>, task: NonNullable<ReturnType<typeof getTaskRow>>, mine: string[]): Promise<string> {
  const { raw } = await docFile(feature, task, 'doc').catch(() => ({ raw: '' }))
  const titles = splitSections(stripFrontMatter(raw).trim()).map((p) => p.title)
  if (!titles.length) return ''
  return [
    '',
    '## Phần của tài liệu',
    'Mỗi điểm trong `findings`: `file` = tên phần nó nói tới, đúng như dưới đây (nhiều phần thì phần chính).',
    ...titles.map((t) => `- «${t}»${mine.includes(t) ? ' — của NGƯỜI DÙNG (họ sửa / nhờ sửa theo ý họ)' : ''}`),
    mine.length ? 'Phần đánh dấu là của người dùng (họ tự sửa, hoặc nhờ sửa theo ý họ) vẫn review như mọi phần: có vấn đề thì cứ nêu — điểm đó thành câu HỎI LẠI người dùng, agent không tự sửa. `comment` hỏi thẳng họ, đúng dạng ở mục "Cách viết `comment`".' : '',
  ]
    .filter(Boolean)
    .join('\n')
}

/** Titles of the parts the agent changed since the last review (its turns' `parts`). */
function changedSinceReview(taskId: number): string[] {
  const msgs = listMessages(taskId)
  const last = msgs.map((m) => m.role === 'review' && m.state === 'done').lastIndexOf(true)
  const titles = new Set<string>()
  for (const m of msgs.slice(last + 1)) {
    if (m.role !== 'agent' || m.state !== 'done' || !m.result) continue
    try {
      for (const p of parseAgentResult(JSON.parse(m.result))?.parts ?? []) titles.add(p.title)
    } catch {}
  }
  return [...titles]
}

/** A round the loop runs by itself: what it looks at besides the open points. */
function scopeOfRound(taskId: number): string {
  const changed = changedSinceReview(taskId)
  return [
    '',
    '## Phạm vi vòng này: phần vừa đổi',
    changed.length ? `Các phần người viết vừa sửa: ${changed.map((t) => `«${t}»`).join(', ')}.` : 'Người viết không đổi phần nào kể từ vòng trước.',
    'Với các phần đó: đúng chưa, và có còn KHỚP với phần còn lại của tài liệu không — thuật ngữ, US / AC, BR, tiêu chí hoàn thành, câu hỏi cần xác nhận, chỗ trỏ tới số mục / số câu hỏi / số BR. Lệch → nêu, kể cả khi chỗ lệch nằm ở phần không đổi.',
    'Vấn đề khác ở phần KHÔNG đổi và không liên quan tới chỗ vừa sửa: chỉ nêu là minor, ghi đầu `comment` "(ngoài phần vừa đổi)". Vòng tổng thể sau (khi người dùng bấm review lại) sẽ xét.',
  ].join('\n')
}

/**
 * A document's review rounds converge: each round sees what the earlier ones
 * asked and what the writer answered, checks those first, and raises a new
 * blocker / major only for a real defect — not a fresh reading's taste. From
 * round 3 only a blocker keeps the loop going.
 */
function previousReviews(taskId: number, round: number, loop: number, final = false): string {
  // The final review grades the points waiting for the user too (they may have fixed them since).
  const open = round >= 2 ? (final ? (docFindingsOf(taskId)?.items ?? []).filter((x) => isBlocking(x) || x.status === 'ask') : openFindings(taskId)) : []
  // A round the loop runs by itself (not the first after the user pressed review / wrote): the overview was
  // done at the loop's first round — this one checks the fixes, not the whole document again.
  const scoped = loop >= 2
  if (!open.length) return scoped ? scopeOfRound(taskId) : ''
  // What the writer answered since the last review (agrees / disagrees, per point).
  const msgs = listMessages(taskId)
  const lastReview = msgs.map((m) => m.role === 'review' && m.state === 'done').lastIndexOf(true)
  const replies = msgs
    .slice(lastReview + 1)
    .filter((m) => m.role === 'agent' && m.state === 'done')
    .map((m) => {
      try {
        const r = JSON.parse(m.result || '{}') as { reply?: string; summary?: string }
        return r.reply || r.summary || m.body
      } catch {
        return m.body
      }
    })
    .join('\n')
    .replace(/\s+/g, ' ')
    .slice(0, 3000)
  return [
    '',
    `## Các điểm còn mở từ vòng trước (vòng ${round})`,
    ...open.map((x) => `- **${x.id}** [${x.severity}] ${x.title} — ${x.comment.replace(/\s+/g, ' ').slice(0, 500)}${x.status === 'partial' ? ` (vòng trước: sửa một phần — ${x.note})` : x.status === 'ask' ? ' (đang chờ người dùng xác nhận — họ có thể đã sửa)' : ''}`),
    replies ? `\nNgười viết trả lời sau vòng trước: ${replies}` : '',
    '',
    '## Cách review vòng này (như Code review chấm một PR qua các vòng)',
    '1. Với MỖI id ở trên, đọc tài liệu hiện tại và trả vào `previous`: fixed / partial / not_fixed / dropped kèm một câu. Người viết không đồng ý và có lý do hợp lý (theo quyết định đã chốt, theo UI thật của app) → `dropped`.',
    scoped
      ? '2. KHÔNG rà lại cả tài liệu (vòng đầu của lượt này đã rà tổng thể). Chỉ xem các phần vừa đổi — mục dưới.'
      : '2. Rồi rà lại một lượt tìm điều vòng trước BỎ SÓT. Đưa vào `findings` CHỈ vấn đề mới, không lặp lại id nào ở trên; ghi đầu `comment` là "(bỏ sót vòng trước)".',
    '3. Vấn đề mới chỉ là blocker / major khi là lỗi thật: sai yêu cầu / quyết định đã chốt, mâu thuẫn giữa các mục, thiếu case / kết quả mơ hồ làm QC kiểm sai, mô tả sai hành vi so với code. Câu chữ, trình bày, thêm chi tiết cho đẹp → minor / nit.',
    loop >= 3 ? '4. Từ vòng này chỉ BLOCKER mới còn được tính phải sửa; major mới chỉ là đề xuất.' : '',
    docFindingsOf(taskId)?.settle
      ? '**VÒNG CHỐT**: mỗi id ở trên CHỈ được chấm `fixed` hoặc `dropped` — không `partial` / `not_fixed`. Đã sửa đúng ý (kể cả cách khác reviewer đề xuất) → fixed; đã chuyển thành câu hỏi rõ ràng trong "Câu hỏi cần xác nhận" → fixed; người viết dẫn chứng hợp lý → dropped. Chỉ để `not_fixed` khi tài liệu vẫn SAI rõ ràng (sai yêu cầu / quyết định đã chốt) mà không được đưa thành câu hỏi. Vòng này không thêm điểm phải sửa mới (mọi điểm mới chỉ là góp ý nhỏ).'
      : '',
    scoped ? scopeOfRound(taskId) : '',
  ]
    .filter(Boolean)
    .join('\n')
}

/**
 * A review of one part, after the user changed it (by hand or by asking the agent): that part read closely,
 * with how it fits the rest; the open points about it graded again — the others stay as they are.
 */
function partReview(taskId: number, round: number, part: string): string {
  // Must-fix points of this part, and those left to the user (a settled batch): both graded again here.
  const open = round >= 2 ? (docFindingsOf(taskId)?.items ?? []).filter((x) => x.part === part && (isBlocking(x) || x.status === 'ask')) : []
  // What the user and the writer said about the points since the last review (disagreements, answers).
  const msgs = listMessages(taskId)
  const last = msgs.map((m) => m.role === 'review' && m.state === 'done').lastIndexOf(true)
  const talk: string[] = []
  let on = false
  for (const m of msgs.slice(last + 1)) {
    if (m.role === 'user') {
      const t = parseSectionMessage(m.body)
      const id = t && t.title === part ? pointIdsOf(t.text).join(', ') : ''
      on = Boolean(id)
      const said = t && isContinuation(t.text) ? t.text.replace(/^\([^\n]*\)\n?/, '') : (/\nÝ của tôi: ([\s\S]*?)\n\(/.exec(t?.text ?? '')?.[1] ?? 'nhờ sửa theo đề xuất')
      if (id && t) talk.push(`- ${id} — người dùng: ${said.replace(/\s+/g, ' ').trim()}`)
    } else if (m.role === 'agent' && on && m.state === 'done') {
      talk.push(`  người viết trả lời: ${(m.body || '').replace(/\s+/g, ' ').slice(0, 600)}`)
      on = false
    }
  }
  return [
    '',
    `## Phạm vi lượt này: CHỈ phần «${part}»`,
    'Người dùng vừa chỉnh sửa phần này (tự sửa hoặc nhờ agent sửa) và muốn góp ý riêng cho nó — không review cả tài liệu.',
    'Đọc kỹ phần này: đúng yêu cầu / quyết định đã chốt chưa, rõ chưa, đúng khung mẫu và cách viết của team chưa, còn KHỚP với phần khác không (thuật ngữ, US / AC, BR, tiêu chí hoàn thành, câu hỏi cần xác nhận, chỗ trỏ số mục / số BR). Lệch với phần khác → nêu, `file` vẫn là «' + part + '».',
    'KHÔNG nêu vấn đề nằm hẳn ở phần khác mà không liên quan tới phần này. Mọi điểm: `file` = «' + part + '».',
    'Rồi soát ẢNH HƯỞNG NGƯỢC của lần sửa: phần KHÁC nào giờ mâu thuẫn với nội dung mới của phần này, không còn cần nữa (vì phần này vừa bỏ / đổi điều nó nói tới), hoặc phải cập nhật theo. Có → nêu một điểm, `title` bắt đầu bằng "Ảnh hưởng tới «<tên phần khác>»: ", nói rõ chỗ nào; `file` vẫn là «' + part + '». Mâu thuẫn thật → major; chỉ thừa / nên gọn → minor.',
    'Vấn đề chỉ là blocker / major khi là lỗi thật (sai yêu cầu, mâu thuẫn, thiếu case / kết quả mơ hồ làm QC kiểm sai, lệch khung mẫu theo mức độ ở dưới). Câu chữ, trình bày → minor / nit.',
    ...(open.length
      ? [
          '',
          '## Điểm còn mở của phần này',
          ...open.map((x) => `- **${x.id}** [${x.severity}] ${x.title} — ${x.comment.replace(/\s+/g, ' ').slice(0, 500)}`),
          'Với MỖI id ở trên, trả vào `previous`: fixed / partial / not_fixed / dropped kèm một câu. Đưa vào `findings` CHỈ vấn đề mới.',
        ]
      : []),
    ...(talk.length
      ? [
          '',
          '## Trao đổi về các góp ý từ lần review trước',
          ...talk.slice(-30),
          'Người dùng / người viết không đồng ý và có lý do hợp lý (theo quyết định đã chốt, theo UI thật) → điểm đó `dropped`, và KHÔNG nêu lại dưới dạng khác.',
        ]
      : []),
  ].join('\n')
}

/** The points still open in this batch of self-reviews (task.basis.rv). */
function openFindings(taskId: number): DocFinding[] {
  return (docFindingsOf(taskId)?.items ?? []).filter(isBlocking)
}

function docFindingsOf(taskId: number): DocFindings | null {
  try {
    const rv = (JSON.parse(getTaskRow(taskId)?.basis || '{}') as { rv?: DocFindings }).rv
    return rv && Array.isArray(rv.items) ? rv : null
  } catch {
    return null
  }
}

/**
 * What a UI mockup review checks the code against: the app's functional description (FRD, the spec doc) with
 * the pictures in it, the designs chosen per screen, the rules settled while mocking up and the document
 * changes decided meanwhile but not written yet.
 */
async function mockupReviewBasis(feature: NonNullable<ReturnType<typeof getFeature>>, task: NonNullable<ReturnType<typeof getTaskRow>>, base: string, repoName: string): Promise<string> {
  const spec = specFileFor(repoName)
  const screens = listTasks(feature.id).find((t) => t.mode === 'doc' && t.docKind === 'spec' && t.repoId === task.repoId)?.result?.screens ?? []
  return [
    '## Task này là Code UI mockup — review bám tài liệu',
    `Màn dựng để chọn phương án, chưa có logic thật, và thường đã commit: review CẢ nhánh — \`git diff ${base}...HEAD\` cộng thay đổi chưa commit. Hướng dẫn công đoạn: \`${KIT}/stages/ui-mockup.md\`.`,
    `Chuẩn để so là TÀI LIỆU, không phải ý bạn: mô tả chức năng (FRD) của app này \`${spec}\` trong thư mục dùng chung — đọc hết các US / AC / BR của từng màn — và ẢNH MOCKUP trong tài liệu đó (các ảnh \`docs/mockups/…\` nó chèn: mở bằng Read).`,
    screens.length ? `Các màn trong FRD: ${screens.map((x) => `«${x.name}»`).join(', ')}.` : '',
    'Ảnh code mockup chụp ra (\`.mockups/\` trong worktree, hoặc \`docs/mockups/<slug màn>…png\`) — mở đối chiếu với ảnh mockup trong FRD.',
    'Soát từng màn:',
    '- Có đủ màn và đủ trạng thái FRD nêu (lỗi, trống, đang tải, hộp thoại…); thiếu là `major`.',
    '- Bố cục, thứ tự, chữ (đúng từng chữ của FRD / ảnh), nút và hành vi bấm khớp FRD và ảnh mockup đã chốt; lệch là `major`, trừ khi quyết định đã chốt (decisions/, mục dưới) nói khác.',
    '- Thứ code có mà FRD không có (màn, nút, trạng thái thừa): nêu `minor`, hỏi có nên ghi vào FRD không.',
    '- Dùng component sẵn có của app; code đủ sạch để task code sau dùng lại (`minor` / `nit`).',
    'Mỗi finding nói rõ chỗ trong FRD (US / AC / mục) hoặc ảnh nào bị lệch. Mockup không cần test — đừng nêu thiếu test. Đừng bắt lỗi logic thật (chưa có).',
    ownSketchBlock(task, ''),
    mockupRulesText(feature.id, task.id, task.repoId),
    await heldText(feature.folder),
  ]
    .filter(Boolean)
    .join('\n')
}

/**
 * A separate Claude session, read-only, reviews the task's uncommitted change
 * with the same rules Code review uses for this repo (global rules, repo
 * rules, saved lessons). It is not the coding session, so it does not grade
 * its own work.
 */
/**
 * A review round. `part`: only that part of a document, after the user changed it (by hand or by asking the
 * agent) — its points join the batch, nothing is fixed by itself, and it does not count as the document's clean review.
 */
/** `ask`: the user's final review — every point still to fix goes to them to confirm, nothing is fixed by itself. */
export async function startReview(taskId: number, o: { part?: string; ask?: boolean } = {}): Promise<Started> {
  const task = getTaskRow(taskId)
  const feature = task ? getFeature(task.featureId) : undefined
  if (!task || !feature || !task.worktree) return { ok: false, message: 'Task chưa có worktree.' }
  const blocked = await agentBlocked(task.id)
  if (blocked) return { ok: false, message: blocked }
  if (preparing.has(taskId) || listMessages(taskId).some((m) => (m.role === 'agent' || m.role === 'review') && m.state === 'running')) return { ok: false, message: 'Agent đang chạy.' }
  const cfg = getCodingConfig()
  if (isPaused()) {
    if (o.part || o.ask) return { ok: false, message: 'App đang tạm dừng — bấm «Chạy lại» rồi thử lại.' }
    if (!queuedMessages(taskId).some((q) => q.body === REVIEW_MARK)) insertMessage({ taskId, role: 'user', body: REVIEW_MARK, state: 'queued' })
    return { ok: true, queued: true, message: PAUSED_MSG }
  }
  if (runningAgents().length + preparing.size >= Math.max(1, cfg.concurrency)) {
    if (o.part || o.ask) return { ok: false, message: `Đang chạy đủ ${cfg.concurrency} agent — thử lại sau.` }
    // Full: the review waits in line (a marker the queue drain turns back into a review).
    if (!queuedMessages(taskId).some((q) => q.body === REVIEW_MARK)) insertMessage({ taskId, role: 'user', body: REVIEW_MARK, state: 'queued' })
    return { ok: true, queued: true, message: `Đang chạy đủ ${cfg.concurrency} agent — vòng tự review đã xếp hàng.` }
  }
  // Claimed before awaiting, like a turn: a message sent meanwhile waits instead of starting beside it.
  preparing.add(taskId)
  let replyId: number
  let claude: Awaited<ReturnType<typeof checkClaude>>
  try {
    claude = await checkClaude()
    if (!claude.ok) return { ok: false, message: claude.problem }
    replyId = insertMessage({ taskId, role: 'review', state: 'running', bootAt: await bootTime() })
  } finally {
    preparing.delete(taskId)
  }
  // Which review is the user's final one (its points are theirs to confirm).
  patchBasis(taskId, { askReview: o.ask ? replyId : 0 })
  const scope = taskScope(task, feature)
  const reviewCfg = getReviewConfig()
  // The user's final review reads the whole document again, like the first round of a press.
  const loop = o.ask ? 1 : reviewsSinceUser(taskId, replyId) + 1
  patchTask(taskId, { state: 'reviewing' })
  try {
    const lessons = scope.repo ? listLessons(scope.repo.id).slice(0, LESSONS_IN_PROMPT).map((l) => `- ${l.text}`) : []
    const result = parseAgentResult(task.result ? JSON.parse(task.result) : null)
    const isDoc = modeOf(task, feature) === 'doc'
    // The reviewer reads the code as it will be committed: blank-line indents put back first.
    if (!isDoc) await fixBlankIndent(taskId, task.worktree, scope.base)
    // A document's round runs on over the user's part edits; the loop's own count is `loop`.
    const round = isDoc ? docRound(taskId, replyId) : loop
    const templates = isDoc ? (isSpec(task) ? specTemplates() : templatesFor(feature, scope.repo?.id ?? '')) : []
    const docPrompt = [
      `# Review tài liệu ${isSpec(task) ? 'mô tả chức năng (US–AC)' : 'TDD'} — ${task.title} (vòng ${round})`,
      '',
      isSpec(task)
        ? `Bạn là reviewer tài liệu khó tính của team (góc nhìn PO + QC). Tài liệu cần review: \`${docPath(feature, task)}\` — mô tả chức năng dạng User Story – Acceptance Criteria cho app **${scope.repo?.name ?? ''}** (bám UI của app này; app khác có tài liệu riêng). Code ở thư mục hiện tại là của app này, chỉ để đối chiếu hành vi / UI hiện có. Bạn chỉ đọc, không sửa gì. Soát thêm: mỗi story đúng dạng "Là … tôi muốn … để …"; AC cụ thể, kiểm tra được (tình huống rõ + kết quả user thấy được, đối chiếu đúng / sai được), có case lỗi / biên / quyền / offline. KHÔNG đòi cách tái hiện / điều kiện test / các bước dựng tình huống — dựng tình huống thế nào là việc của QC, không phải của tài liệu; tài liệu có phần đó (cột "Cách tái hiện", dòng "Điều kiện test"…) thì nêu nên bỏ (minor), và điểm cũ kiểu "QC không dựng được tình huống" → \`dropped\`; khác biệt giữa nền tảng nêu rõ; đủ yêu cầu trong docs/refs. Người đọc là KHÁCH HÀNG và QC: bắt lỗi mọi chỗ dùng từ ngữ code (tên class, hàm, biến, API, enum, flag, "nil", "callback", "state"…) hoặc mô tả logic code — phải diễn đạt bằng hành vi người dùng thấy; thuật ngữ tiếng Anh quen thuộc với người dùng / ngành (vd folder, filter, chat, push notification) thì giữ. Tài liệu phải viết bằng ${getCodingConfig().specLang === 'en' ? 'tiếng Anh' : 'tiếng Việt'}. Ảnh chèn (![…](mockups/…)) phải có trong docs/mockups/ và đúng màn được nói tới. Tài liệu sẽ đăng Confluence như bản yêu cầu chính thức: đối chiếu với mẫu (thứ tự mục, kiểu mở đầu, kiểu bảng, cách dùng khối Info / Note / Warning) và bắt lỗi mọi chỗ ghi tình trạng làm việc thay vì nghiệp vụ — "trạng thái hình đã đủ", "đã chèn ảnh…", "chờ BA chốt", "người duyệt / ngày duyệt sẽ ghi…", "đã duyệt", lịch sử thay đổi, ghi chú cho dev / agent, quy ước đặt tên khác chữ app rồi giải thích, chỗ trỏ tới file làm việc của module ("docs/analysis.md", "docs/spec-*.md", "docs/tdd-*.md", "docs/refs/", "decisions/", tên file, mã CR) thay vì tên + link Confluence; mục / dòng mẫu không có (tự chế thêm); chỗ dài dòng / lặp ý — tài liệu phải ngắn gọn, đủ ý.`
        : `Bạn là reviewer tài liệu khó tính của team. Tài liệu cần review: \`${docPath(feature, task)}\` (TDD cho repo **${scope.repo?.name ?? ''}**). Code repo ở thư mục hiện tại (chỉ đọc, bản mới nhất của \`${scope.base}\`). Bạn chỉ đọc, không sửa gì. Tài liệu sẽ đăng Confluence: bắt lỗi mọi chỗ trỏ tới file làm việc của module ("docs/analysis.md", "docs/spec-*.md", "docs/tdd-*.md", "docs/refs/", "decisions/", tên file mockup, mã CR) — tài liệu khác phải dẫn bằng tên + link Confluence. Đối chiếu với mẫu: bắt lỗi mục / bảng / dòng mẫu không có (tự chế thêm), trình bày khác mẫu, chỗ dài dòng / lặp ý — tài liệu phải ngắn gọn, đủ ý — và mọi chỗ ghi chép công việc thay vì nội dung: «đã chốt», «không còn là câu hỏi», «quyết định khi duyệt», «người duyệt», «theo trao đổi», «đã thống nhất với BE». Bảng câu hỏi / rủi ro chỉ giữ câu mà người NGOÀI nhóm làm (BE, PO, khách, Web, Design…) phải trả lời: dòng có «Người trả lời» là SDK, iOS, tên thành viên hay «người làm» → nêu (major), đề xuất chuyển nội dung vào mục thiết kế liên quan rồi xoá dòng; đừng tự đề xuất thêm dòng kiểu đó. Câu người ngoài đã trả lời, có điền cột «Trả lời», là ĐÚNG; bảng không có cột «Nếu phán đoán sai thì sao» cũng là ĐÚNG, kể cả khi mẫu có cột đó.`,
      `Đối chiếu với: mẫu tài liệu của team (${templates.map((t) => `${t.name}: ${t.files.map((f) => f.path).join(', ')}`).join('; ') || 'không có mẫu'}), bản phân tích \`docs/analysis.md\`, tài liệu / ghi chú trong \`docs/refs/\`, quyết định trong \`decisions/\` (thư mục ${feature.folder}), và code thật.`,
      isSpec(task) ? '' : await notesLine([scope.repo?.name ?? '']),
      // Pictures come after the text: the tool's Mockup step makes them and puts them where the notes are.
      'Ảnh mockup làm SAU ở bước Mockup của tool (sau khi tài liệu chữ xong), rồi app tự chèn vào đúng chỗ ghi chú `<!-- hình: <màn> — … -->`. Vì vậy ghi chú hình chưa có ảnh là ĐÚNG quy trình — KHÔNG nêu "thiếu ảnh / chỉ có comment HTML". Chỉ nêu (minor) khi một màn cần hình mà chưa có ghi chú hình, hoặc ghi chú không nói rõ màn / trạng thái nào. Điểm cũ về thiếu ảnh mockup → `dropped`.',
      workScope(feature),
      templates.some((t) => t.note) ? `## Yêu cầu của mẫu\n${templates.map((t) => t.note).filter(Boolean).join('\n')}` : '',
      reviewCfg.globalRules ? `## Quy tắc review chung\n${reviewCfg.globalRules}` : '',
      '',
      'Nêu vấn đề trong TÀI LIỆU: thiếu mục của mẫu, sai với yêu cầu / quyết định đã chốt, mô tả lệch với code (tên class, API, luồng), thiếu case / lỗi / migration, chỗ mơ hồ dev không làm theo được. `file` = đường dẫn tài liệu, `line` = 0, `title` nói rõ mục nào.',
      'Mức độ: blocker = sai yêu cầu / sai kỹ thuật nghiêm trọng; major = thiếu mục bắt buộc, thiếu case quan trọng, lệch code; minor = trình bày; nit = vặt. `verdict` = "fix" khi có blocker hoặc major.',
      o.part ? partReview(taskId, round, o.part) : previousReviews(taskId, round, loop, Boolean(o.ask)),
      // The final review: the document is nearly done (reviewed, fixed, read and approved part by part) — a lighter read for conflicts.
      isDoc && o.ask
        ? [
            '',
            '## Lượt này: REVIEW CUỐI — tài liệu gần như hoàn chỉnh',
            'Tài liệu đã qua các vòng tự review & sửa, người dùng đã đọc, sửa và duyệt từng phần. Đọc lại TOÀN BỘ một lượt, nhưng mục tiêu là tìm chỗ các mục KHÔNG KHỚP nhau, không phải chấm lại từ đầu:',
            '- Cùng một hành vi / con số / quy tắc / thuật ngữ mà hai mục nói khác nhau.',
            '- Chỗ trỏ số mục / US / AC / BR / câu hỏi bị sai hoặc trỏ tới thứ đã bỏ.',
            '- Mục (hoặc đoạn) thừa vì điều nó nói tới đã bị bỏ / đổi ở mục khác; chỗ khác nhắc tới một mục không còn.',
            '- Sai với yêu cầu / quyết định đã chốt (vẫn nêu).',
            'KHÔNG nêu lại chuyện văn phong, trình bày, câu dài, thêm chi tiết, "có thể rõ hơn" — người dùng đã duyệt cách viết; bỏ qua hẳn, kể cả dạng minor.',
            'Chỉ blocker / major khi là mâu thuẫn hoặc sai thật. Ít điểm mà đúng hơn nhiều điểm. Không có gì → `findings` rỗng, `verdict` = "ok".',
            'Mọi điểm sẽ được đưa người dùng xác nhận (không ai tự sửa): `comment` đúng dạng ở mục "Cách viết `comment`" — câu hỏi nêu hai chỗ lệch nhau, dòng "Đề xuất" nói sửa thế nào.',
          ].join('\n')
        : '',
      // Upstream's hash scope narrows every review; here the first round of each press is a full overview and
      // later rounds are scoped by previousReviews — reviewScope only keeps its part hashes up to date.
      isDoc && !o.part ? await reviewScope(feature, task).then(() => '') : '',
      isDoc ? await partsLine(feature, task, userPartsOf(taskId)) : '',
      // The user reads every point (and answers many): question first, short.
      isDoc ? `\n## Cách viết \`comment\`\n${DOC_COMMENT_RULE}` : '',
      isDoc ? await reviewStyleRules(task) : '',
      // The user's own way of writing (learnt from their edits): a document that goes against it needs fixing.
      await docLessonsText(isSpec(task) ? 'spec' : 'tdd').catch(() => ''),
    ]
      .filter(Boolean)
      .join('\n')
    const peer = isDoc ? { text: '', dirs: [] as string[] } : await peerApps(feature, task).catch(() => ({ text: '', dirs: [] as string[] }))
    const prompt = isDoc ? docPrompt : [
      `# Tự review task ${task.jiraKey} · ${task.title} (vòng ${round})`,
      '',
      `Bạn là reviewer khó tính của team. Thư mục hiện tại là worktree của task — repo **${scope.repo?.name ?? ''}**, nhánh \`${task.branch}\` tách từ \`${scope.base}\`. Thay đổi CHƯA commit: xem bằng \`git status\` và \`git diff HEAD\` (file mới thì đọc trực tiếp). Mỗi lần gọi Bash một lệnh.`,
      // A mockup is reviewed when the user asks, often after it was committed and pushed: the whole branch.
      // A mockup is reviewed against what it shows: the app's functional description (FRD) and the pictures in it.
      task.uiMockup ? await mockupReviewBasis(feature, task, scope.base, scope.repo?.name ?? '') : '',
      'Bạn chỉ đọc, không sửa gì. Chỉ nêu vấn đề nằm trong phần thay đổi (hoặc do thay đổi gây ra) — không bắt lỗi code cũ không liên quan.',
      '',
      `Mục tiêu task: ${task.note || task.title}`,
      result?.summary ? `Agent code báo: ${result.summary}` : '',
      result?.tests ? `Agent báo test: ${result.tests.passed} qua, ${result.tests.failed} lỗi (${result.tests.command})${result.tests.failed && (await rerunSettled(task.id, task.worktree, scope.base)) ? ' — sau đó app đã chạy lại full test trên code hiện tại, pass hết (lỗi lúc agent chạy do môi trường); không coi là lỗi' : ''}` : '',
      '',
      await notesLine([scope.repo?.name ?? '']),
      peer.text ? `${peer.text}\n- Reviewer: lệch logic dùng chung giữa hai app là lỗi \`major\` trở lên.` : '',
      workScope(feature),
      task.uiMockup ? '' : await heldText(feature.folder),
      `Quy tắc team: ${KIT}/team/ (đọc git-rules.md, conventions.md). Thư mục dùng chung của việc: ${feature.folder} (decisions/ là điều đã chốt — đừng nêu ngược lại).`,
      reviewCfg.globalRules ? `## Quy tắc review chung\n${reviewCfg.globalRules}` : '',
      scope.repo?.rules ? `## Quy tắc review của repo ${scope.repo.name}\n${scope.repo.rules}` : '',
      lessons.length ? `## Bài học từ các lần review trước của repo này\n${lessons.join('\n')}` : '',
      '',
      `Mức độ: blocker = sai logic / crash / mất dữ liệu / lỗ bảo mật; major = sai yêu cầu, thiếu xử lý case quan trọng${task.uiMockup ? '' : ', thiếu test cho hành vi mới'}; minor = chất lượng code; nit = vặt. \`verdict\` = "fix" khi có blocker hoặc major. Mỗi finding nói rõ vì sao và sửa thế nào.`,
        ]
          .filter(Boolean)
          .join('\n')
    await fs.mkdir(LOG_DIR, { recursive: true })
    const logPath = path.join(LOG_DIR, `t${taskId}-r${replyId}.jsonl`)
    await fs.writeFile(logPath, '')
    await fs.rm(`${logPath}.status`, { force: true })
    const accountGone = Boolean(reviewCfg.claudeAccount) && !findAccount(reviewCfg.claudeAccount)
    // The text this review looks at: a clean review of exactly this text unlocks publishing.
    // One part reviewed: not the document's clean review — the message says which part instead.
    if (isDoc && o.part) updateMessage(replyId, { body: `part:${o.part}` })
    else if (isDoc) {
      const text = await fs.readFile(docPath(feature, task), 'utf8').catch(() => '')
      updateMessage(replyId, { body: `hash:${await docFingerprint(feature.folder, stripFrontMatter(text).trim())}` })
    }
    const args = [
      '-p',
      prompt,
      '--output-format',
      'stream-json',
      '--verbose',
      '--json-schema',
      // A document after round 1: each open point gets its verdict too.
      JSON.stringify(isDoc && round >= 2 && openFindings(taskId).length ? { ...DOC_REVIEW_SCHEMA, properties: { ...DOC_REVIEW_SCHEMA.properties, previous: DOC_REVIEW_PREVIOUS }, required: [...DOC_REVIEW_SCHEMA.required, 'previous'] } : isDoc ? DOC_REVIEW_SCHEMA : REVIEW_SCHEMA),
      '--allowedTools',
      INVESTIGATE_ALLOWED_TOOLS.join(','),
      '--disallowedTools',
      INVESTIGATE_DISALLOWED_TOOLS.join(','),
      ...AGENT_FLAGS,
      ...pickArgs(getCodingConfig(), isDoc ? 'docReview' : 'codeReview'),
      ...[feature.folder, KIT, ...peer.dirs, ...templates.flatMap((t) => t.files.map((f) => path.dirname(f.path)))].filter((d, i, a) => d && a.indexOf(d) === i).flatMap((d) => ['--add-dir', d]),
    ]
    const child = spawn(process.execPath, [SUPERVISOR, logPath, `${logPath}.status`, claude.bin, ...args], {
      cwd: task.worktree,
      detached: true,
      stdio: 'ignore',
      env: { ...withAccount(agentEnv(process.env), accountGone ? '' : runAccount()), ...xcodeEnv(getCodingConfig(), task.repoId) },
    })
    child.unref()
    updateMessage(replyId, { pid: child.pid ?? 0, logPath, workdir: task.worktree })
    return { ok: true, message: 'Đang tự review.' }
  } catch (err) {
    finishMessage(replyId, 'failed', { message: `Không chạy được agent review: ${(err as Error).message}` })
    patchTask(taskId, { state: 'ready' })
    return { ok: false, message: `Không chạy được agent review: ${(err as Error).message}` }
  }
}

async function finalizeReview(m: MessageRow) {
  const log = await readLog(m.logPath)
  const res = lastResult(log)
  let out = parseReviewResult(res?.structured_output)
  const cost = res?.total_cost_usd ?? 0
  const task = getTaskRow(m.taskId)
  if (!task) return
  const reviewOf = getFeature(task.featureId)
  noteModelSeen(reviewOf && modeOf(task, reviewOf) === 'doc' ? 'docReview' : 'codeReview', log)
  if (!res || res.is_error || !out) {
    const why = res?.errors?.join(' ') || res?.result || strayLines(log) || 'reviewer dừng mà không trả kết quả.'
    if (isQuotaError(String(why)) && markAccountExhausted(getReviewConfig().claudeAccount)) {
      if (finishMessage(m.id, 'failed', { message: 'Account hết credit / hạn mức — tự chuyển sang account default và review lại.', costUsd: cost })) {
        patchTask(task.id, { state: 'ready', costUsd: task.costUsd + cost })
        await startReview(task.id)
      }
      return
    }
    if (finishMessage(m.id, 'failed', { message: String(why).slice(0, 600), costUsd: cost })) patchTask(task.id, { state: 'ready', costUsd: task.costUsd + cost })
    return
  }
  const reviewedHash = /^hash:(\w+)$/.exec(m.body)?.[1] ?? ''
  // A review of one part (its points are feedback: nothing is fixed by itself).
  const onePart = /^part:([\s\S]+)$/.exec(m.body)?.[1] ?? ''
  const feature = getFeature(task.featureId)
  const isDoc = feature ? modeOf(task, feature) === 'doc' : false
  let tally = ''
  // A one-part review says what it raised on that part (a settled batch turns new majors into the user's calls).
  let partTally = ''
  if (isDoc) {
    // Points followed across rounds: the open ones are what is left to fix.
    const round = docRound(task.id, m.id)
    const raw = (res?.structured_output ?? {}) as { previous?: Array<{ id: string; status: string; note: string }> }
    let askAll = false
    try {
      askAll = (JSON.parse(task.basis || '{}') as { askReview?: number }).askReview === m.id
    } catch {}
    const previous = Array.isArray(raw.previous) ? raw.previous : []
    const f = foldRound(docFindingsOf(task.id), round, out, previous, askAll ? 1 : reviewsSinceUser(task.id, m.id) + 1, userPartsOf(task.id), DOC_ROUND_LIMIT, askAll)
    patchBasis(task.id, { rv: f.state })
    recordReview(task.id, round, previous, f.state, m.createdAt)
    if (onePart) {
      const mine = f.state.items.filter((x) => x.round === round && x.part === onePart)
      const must = mine.filter((x) => x.status === 'open' || x.status === 'partial' || x.status === 'ask').length
      const minor = mine.filter((x) => x.status === 'minor').length
      partTally = must || minor ? [must ? `${must} điểm nên sửa${f.state.closed ? ' (bạn quyết — đợt review đã chốt)' : ''}` : '', minor ? `${minor} góp ý nhỏ` : ''].filter(Boolean).join(', ') : 'Không có gì phải sửa'
    }
    const open = f.state.items.filter(isBlocking).length
    tally = round > 1 ? ` (vòng ${round}: ${f.fixed} điểm đã sửa, ${f.added} điểm mới, còn mở ${open})` : ''
    if (askAll) {
      const ask = f.state.items.filter((x) => x.status === 'ask').length
      tally += ask ? ` · review cuối: ${ask} điểm chờ bạn xác nhận` : ''
    }
    if (f.state.settle) tally += ' · vòng tiếp theo là vòng chốt: agent phải xử lý xong từng điểm'
    if (f.state.closed) {
      const left = f.state.items.filter((x) => x.status === 'ask' && /Vòng chốt/.test(x.note)).length
      tally += left ? ` · vòng chốt xong, còn ${left} điểm chưa xử lý được — cần bạn xem` : ' · vòng chốt xong'
    }
    out = asReview(f.state, out.summary)
  }
  const fix = mustFix(out)
  if (isDoc && !fix.length && reviewedHash) {
    const prev = parsePublish(task.publish)
    patchTask(task.id, { publish: JSON.stringify({ pageId: '', url: '', title: '', version: 0, hash: '', at: '', ...prev, reviewedHash }) })
    // Reviewed and confirmed as a whole: no part still asks for "Góp ý phần này".
    confirmParts(task.id)
    void import('./doc-stage').then((x) => x.refreshDocStage(task.id)).catch(() => {})
  }
  const body = onePart ? `Góp ý phần «${onePart}»: ${partTally} — ${out.summary}` : `${fix.length ? `${fix.length} điểm cần sửa${out.findings.length > fix.length ? `, ${out.findings.length - fix.length} góp ý nhỏ` : ''}` : `Không có gì phải sửa${out.findings.length ? ` (${out.findings.length} góp ý nhỏ)` : ''}`}${tally} — ${out.summary}`
  if (!finishMessage(m.id, 'done', { body, result: JSON.stringify(out), costUsd: cost })) return
  // The parts this review read (as they were): the next one reads only what changed after.
  if (isDoc) {
    let b: { reviewingParts?: Record<string, string> } = {}
    try {
      b = JSON.parse(getTaskRow(task.id)?.basis || '{}')
    } catch {}
    if (b.reviewingParts && !onePart) patchBasis(task.id, { reviewedParts: b.reviewingParts })
  }
  patchTask(task.id, { state: 'ready', costUsd: task.costUsd + cost })
  // A new review: its points are sent to the fix turns from the first batch again.
  if (isDoc) patchBasis(task.id, { fixSent: [] })
  // The user wrote meanwhile: their words go first.
  if (queuedMessages(task.id).length) {
    await startTurn(task.id)
    return
  }
  if (!fix.length || onePart) return
  const cfg = getCodingConfig()
  // The last allowed review stops the loop: what is left goes to the user.
  if (reviewsSinceUser(task.id) >= reviewCap(feature ? modeOf(task, feature) : 'code')) return
  const r = await startTurn(task.id, await reviewFixText(task, out))
  // Refused (cost limit, too many agents…): say so where the user looks, and leave the fix to a button.
  if (!r.ok) insertMessage({ taskId: task.id, role: 'app', body: `Không tự sửa theo review được: ${r.message}`, state: 'done' })
}

/** Must-fix points of a document sent to the fix turns at once: more and the answer (every part rewritten) gets cut off. */
const FIX_BATCH = 5
const findingId = (f: { title: string }) => f.title.split(' · ')[0]

/** Ids of the last review's points already sent to a fix turn (task.basis.fixSent; emptied when a review ends). */
function fixSentOf(taskId: number): string[] {
  try {
    const v = (JSON.parse(getTaskRow(taskId)?.basis || '{}') as { fixSent?: unknown }).fixSent
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

/** The next points to fix: the review's must-fix ones not sent yet, a batch at a time. */
function nextFixBatch(taskId: number, out: ReviewResult) {
  const sent = fixSentOf(taskId)
  return mustFix(out).filter((f) => !sent.includes(findingId(f))).slice(0, FIX_BATCH)
}

/** The last done review's result (what the fix turns since are working through). */
function lastReviewResult(taskId: number): ReviewResult | null {
  const m = listMessages(taskId).filter((x) => x.role === 'review' && x.state === 'done').at(-1)
  try {
    return m?.result ? parseReviewResult(JSON.parse(m.result)) : null
  } catch {
    return null
  }
}

/** The fix turn after a review: what the reviewer found that must change, for the task's agent. */
async function reviewFixText(task: NonNullable<ReturnType<typeof getTaskRow>>, out: ReviewResult): Promise<string> {
  const feature = getFeature(task.featureId)
  const isDoc = feature ? modeOf(task, feature) === 'doc' : false
  const list = mustFix(out)
    .map((f, i) => `${i + 1}. [${f.severity}] ${f.file ? `\`${f.file}${f.line ? `:${f.line}` : ''}\`` : '(chung)'} — ${f.title}\n   ${f.comment.replace(/\n/g, '\n   ')}`)
    .join('\n')
  // A document: a light, fresh session that returns only the parts it changes (see reviewFixPrompt) —
  // a few points a turn, so its answer is not cut off (the rest go in the next turn, before the next review).
  if (isDoc) {
    const batch = nextFixBatch(task.id, out)
    patchBasis(task.id, { fixSent: [...fixSentOf(task.id), ...batch.map(findingId)] })
    return `${REVIEW_FIX_TAG}\n${batch.map((f) => `- ${f.title} [${f.severity}]: ${f.comment.replace(/\n/g, ' ')}`).join('\n')}`
  }
  return `Reviewer (một phiên Claude khác, chỉ đọc) vừa review thay đổi chưa commit của bạn và nêu các điểm cần sửa:\n\n${list}\n\nSửa những điểm bạn đồng ý (kèm test nếu là hành vi), chạy lại test. Điểm nào bạn KHÔNG đồng ý thì không sửa, giải thích ngắn có dẫn chứng (file:dòng) trong summary. Kết thúc như thường lệ: commits phủ toàn bộ thay đổi chưa commit.`
}

/** Titles of the parts of a doc task's document the user approved as they read now. */
async function approvedParts(feature: NonNullable<ReturnType<typeof getFeature>>, task: NonNullable<ReturnType<typeof getTaskRow>>): Promise<string[]> {
  // Approved here or by a teammate (their status file), on this very text.
  const reviews = await reviewsFor(feature, `doc:${task.id}`, sharedDocKey(feature, docPath(feature, task)))
  if (!Object.keys(reviews).length) return []
  const text = stripFrontMatter(await fs.readFile(docPath(feature, task), 'utf8').catch(() => ''))
  return splitSections(text)
    .filter((p) => sectionState(p, reviews[p.id]) === 'ok')
    .map((p) => p.title)
}

/**
 * The last review's must-fix points, when no agent turn has dealt with them
 * yet (the automatic fix was refused, or the loop hit its round limit).
 */
export function pendingReview(taskId: number): ReviewResult | null {
  // A fix turn that failed or was stopped did not deal with the points: they are still waiting.
  const msgs = listMessages(taskId).filter((x) => x.role === 'review' || (x.role === 'agent' && x.state !== 'failed' && x.state !== 'cancelled'))
  const last = msgs[msgs.length - 1]
  if (!last || last.role !== 'review' || last.state !== 'done') return null
  try {
    const r = parseReviewResult(JSON.parse(last.result))
    return r && mustFix(r).length ? r : null
  } catch {
    return null
  }
}

/**
 * The review points the user is asked to have fixed now — none while the task
 * still has asks in line (the agent goes on by itself), or while its document
 * is no longer the text that was reviewed (being written / edited since).
 */
export async function reviewToFix(taskId: number): Promise<ReviewResult | null> {
  const r = pendingReview(taskId)
  const task = getTaskRow(taskId)
  if (!r || !task) return null
  if (queuedMessages(taskId).length) return null
  const feature = getFeature(task.featureId)
  if (feature?.folder && modeOf(task, feature) === 'doc') {
    const review = listMessages(taskId).filter((x) => x.role === 'review' && x.state === 'done').at(-1)
    const seen = /^hash:(\w+)$/.exec(review?.body ?? '')?.[1] ?? ''
    const text = await fs.readFile(docPath(feature, task), 'utf8').catch(() => '')
    if (seen && text && (await docFingerprint(feature.folder, stripFrontMatter(text).trim())) !== seen) return null
  }
  return r
}

/** "Cho agent sửa theo review": the fix turn the loop would have started. */
export async function fixFromReview(taskId: number): Promise<Started> {
  const task = getTaskRow(taskId)
  const r = pendingReview(taskId)
  if (!task || !r) return { ok: false, message: 'Không có điểm review nào đang chờ sửa.' }
  // From the first batch: an earlier fix turn may have been refused after its points were marked sent.
  patchBasis(taskId, { fixSent: [] })
  return startTurn(taskId, await reviewFixText(task, r))
}

/** The investigation report, as this member's own file in the shared folder. */
async function saveReport(feature: NonNullable<ReturnType<typeof getFeature>>, task: NonNullable<ReturnType<typeof getTaskRow>>, report: string, draft = '') {
  const cfg = getCodingConfig()
  if (!feature.folder || !cfg.member || !(await folderExists(feature.folder))) return
  const d = new Date()
  const p2 = (n: number) => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`
  const member = memberSlug(cfg.member)
  const key = task.jiraKey || feature.jiraKey
  const request = feature.kind === 'request'
  const head = ['---', `owner: ${member}`, `type: ${request ? 'request' : 'investigation'}`, `feature: ${feature.jiraKey}`, `ticket: ${key}`, `created: ${d.toISOString().slice(0, 16).replace('T', ' ')}`, `branch: ${task.baseRef || feature.baseRef}`, '---', ''].join('\n')
  const dir = path.join(feature.folder, request ? 'requests' : 'investigations')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${stamp}-${member}-${key}.md`), `${head}${report}\n${request && draft ? `\n## Tin phản hồi (bản nháp)\n\n${draft}\n` : ''}`)
}

/** The document's path on this machine (shared folder), for the task's repo. */
export function docPath(feature: NonNullable<ReturnType<typeof getFeature>>, task: Pick<NonNullable<ReturnType<typeof getTaskRow>>, 'repoId' | 'baseRef' | 'docKind'>): string {
  const name = taskScope(task, feature).repo?.name ?? 'repo'
  if (task.docKind === 'spec') return path.join(feature.folder, specFileFor(name))
  return path.join(feature.folder, docFileFor(name))
}

/** The impact report, as this member's note in docs/refs/ — later agents of this work read it. */
async function saveImpact(feature: NonNullable<ReturnType<typeof getFeature>>, task: NonNullable<ReturnType<typeof getTaskRow>>, report: string) {
  const cfg = getCodingConfig()
  if (!feature.folder || !cfg.member || !(await folderExists(feature.folder))) return
  const d = new Date()
  const p2 = (n: number) => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`
  const repo = slugify(taskScope(task, feature).repo?.name ?? 'repo', 30)
  const head = ['---', `owner: ${memberSlug(cfg.member)}`, 'type: impact', `feature: ${feature.jiraKey}`, `created: ${d.toISOString().slice(0, 16).replace('T', ' ')}`, '---', '', '# Ảnh hưởng của code mới trên master', ''].join('\n')
  await fs.mkdir(path.join(feature.folder, 'docs', 'refs'), { recursive: true })
  const name = `${stamp}-${memberSlug(cfg.member)}-impact-${repo}.md`
  await fs.writeFile(path.join(feature.folder, 'docs', 'refs', name), `${head}${report}\n`)
  patchBasis(task.id, { report: `docs/refs/${name}` })
}

/** A task's `basis` JSON with some fields set (impact scans keep their report file, decisions written, change request made). */
export function patchBasis(taskId: number, patch: Record<string, unknown>) {
  let b: Record<string, unknown> = {}
  try {
    b = JSON.parse(getTaskRow(taskId)?.basis || '{}')
  } catch {}
  patchTask(taskId, { basis: JSON.stringify({ src: {}, ...b, ...patch }) })
}

async function saveImpactDecisions(feature: NonNullable<ReturnType<typeof getFeature>>, task: NonNullable<ReturnType<typeof getTaskRow>>, decisions: Array<{ title: string; text: string }>) {
  const cfg = getCodingConfig()
  if (!feature.folder || !cfg.member || !(await folderExists(feature.folder))) return
  let done: string[] = []
  try {
    done = (JSON.parse(getTaskRow(task.id)?.basis || '{}') as { decisions?: string[] }).decisions ?? []
  } catch {}
  const d = new Date()
  const p2 = (n: number) => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`
  await fs.mkdir(path.join(feature.folder, 'decisions'), { recursive: true })
  for (const x of decisions) {
    const key = docHash(x.text)
    if (done.includes(key)) continue
    const head = ['---', `owner: ${memberSlug(cfg.member)}`, 'type: decision', `feature: ${feature.jiraKey}`, `source: ${task.title}`, `created: ${d.toISOString().slice(0, 16).replace('T', ' ')}`, '---', ''].join('\n')
    await fs.writeFile(path.join(feature.folder, 'decisions', `${stamp}-${memberSlug(cfg.member)}-${slugify(x.title, 40) || 'quyet-dinh'}.md`), `${head}# ${x.title}\n\n${x.text}\n`)
    done.push(key)
  }
  patchBasis(task.id, { decisions: done })
}

/**
 * The agent's Jira breakdown as a Task board batch (Tasks → Subtasks), where
 * the user reviews prefixes, points, epic and sprint and creates them. Rows
 * already created on Jira are never touched: a new plan after that goes to a
 * new batch.
 */
async function savePlan(feature: NonNullable<ReturnType<typeof getFeature>>, plan: NonNullable<AgentResult['jiraPlan']>, summary: string) {
  const steps = parseSteps(feature.steps)
  const prev = steps.jiraPlan ? getBatch(steps.jiraPlan.batchId) : null
  const subs = plan.tasks.flatMap((t) => t.subtasks)
  // Who waits for whom, as item ids: each subtask's `after` refs → those subtasks' items.
  const waits = (idOf: Map<string, string>) => {
    const out: Record<string, string[]> = {}
    for (const sub of subs) {
      const me = idOf.get(sub.ref)
      const after = sub.after.map((r) => idOf.get(r)).filter((x): x is string => Boolean(x) && x !== me)
      if (me && after.length) out[me] = [...new Set(after)]
    }
    return out
  }
  // Already created on Jira, and the agent only re-ordered the same subtasks (asked for the dependencies): keep the batch, update who waits for whom.
  const norm = (x: string) => x.trim().toLowerCase().replace(/\s+/g, ' ')
  if (prev && steps.jiraPlan && prev.items.some((i) => i.key)) {
    const byTitle = new Map(prev.items.filter((i) => i.parentId !== null).map((i) => [norm(i.title), i.id]))
    if (subs.length && subs.every((x) => byTitle.has(norm(x.title)))) {
      const idOf = new Map(subs.filter((x) => x.ref).map((x) => [x.ref, byTitle.get(norm(x.title))!]))
      patchFeature(feature.id, { steps: JSON.stringify({ ...steps, jiraPlan: { ...steps.jiraPlan, waitByItem: waits(idOf) } }) })
      return
    }
  }
  // Already on Jira: a later plan (a requirement change…) only proposes what changed. The batch stays as it is;
  // a subtask already created gets the new content as a proposed edit (the user applies it on Jira), a new one
  // is added to the batch to be created. The batch is never replaced by the changed part alone.
  if (prev && steps.jiraPlan && prev.items.some((i) => i.key)) {
    const plan0 = steps.jiraPlan
    const words = (x: string) => new Set(norm(x).replace(/[^\p{L}\p{N} ]/gu, ' ').split(' ').filter((w) => w.length > 1))
    const like = (a: string, b: string) => {
      const A = words(a)
      const B = words(b)
      const both = [...A].filter((w) => B.has(w)).length
      return both / Math.max(1, Math.min(A.size, B.size))
    }
    const created = prev.items.filter((i) => i.parentId !== null && i.key)
    const items = [...prev.items]
    const edits = { ...(plan0.edits ?? {}) }
    const repoByItem = { ...plan0.repoByItem }
    const idOf = new Map<string, string>()
    const at = Date.now()
    for (const t of plan.tasks) {
      const parentItem = prev.items.find((i) => i.parentId === null && ((t.existingKey && (i.existingKey === t.existingKey || i.key === t.existingKey)) || (t.title && norm(i.title) === norm(t.title))))
      for (const sub of t.subtasks) {
        const same =
          created.find((i) => sub.key && i.key === sub.key) ??
          created
            .filter((i) => !sub.repo || !plan0.repoByItem[i.id] || plan0.repoByItem[i.id] === sub.repo)
            .map((i) => ({ i, s: like(i.title, sub.title) }))
            .filter((x) => x.s >= 0.6)
            .sort((x, y) => y.s - x.s)[0]?.i
        if (same) {
          if (sub.ref) idOf.set(sub.ref, same.id)
          const changed = norm(same.title) !== norm(sub.title) || norm(same.description) !== norm(sub.description) || norm(same.dod ?? '') !== norm(sub.dod) || (sub.points !== null && same.points !== sub.points)
          if (changed) edits[same.id] = { title: sub.title, description: sub.description, dod: sub.dod, points: sub.points, why: summary, at }
          continue
        }
        // Proposed by an earlier split and not created on Jira yet: that row takes the new content (its tick kept) —
        // not a second copy of it on every split.
        const pending = items
          .filter((i) => i.parentId !== null && !i.key && (!sub.repo || !repoByItem[i.id] || repoByItem[i.id] === sub.repo))
          .map((i) => ({ i, s: norm(i.title) === norm(sub.title) ? 1 : like(i.title, sub.title) }))
          .filter((x) => x.s >= 0.8)
          .sort((x, y) => y.s - x.s)[0]?.i
        if (pending) {
          items[items.indexOf(pending)] = { ...pending, title: sub.title, description: sub.description, dod: sub.dod, points: sub.points ?? pending.points }
          if (sub.repo) repoByItem[pending.id] = sub.repo
          if (sub.ref) idOf.set(sub.ref, pending.id)
          continue
        }
        let parent = parentItem ?? items.find((i) => i.parentId === null && t.title && norm(i.title) === norm(t.title))
        if (!parent) {
          parent = blankItem(null, { title: t.existingKey ? '' : t.title, existingKey: t.existingKey || null, description: t.description, dod: t.dod, source: t.title })
          items.push(parent)
        }
        const child = blankItem(parent.id, { title: sub.title, description: sub.description, dod: sub.dod, points: sub.points, source: sub.title })
        // Under its own task in the list (rows show in this order), not at the end below another task.
        const pid = parent.id
        const last = items.reduce((n, i, k) => (i.id === pid || i.parentId === pid ? k : n), -1)
        if (last >= 0) items.splice(last + 1, 0, child)
        else items.push(child)
        if (sub.repo) repoByItem[child.id] = sub.repo
        if (sub.ref) idOf.set(sub.ref, child.id)
      }
    }
    if (items.length !== prev.items.length || items.some((i, k) => i !== prev.items[k])) saveBatch({ id: prev.id, name: prev.name, source: prev.source, items, settings: prev.settings })
    const waitByItem = { ...(plan0.waitByItem ?? {}) }
    for (const [k, v] of Object.entries(waits(idOf))) if (!prev.items.some((i) => i.id === k)) waitByItem[k] = v
    patchFeature(feature.id, { steps: JSON.stringify({ ...steps, jiraPlan: { ...plan0, repoByItem, waitByItem, edits } }) })
    return
  }
  const reuse = prev && !prev.items.some((i) => i.key) ? prev.id : undefined
  const items: ReturnType<typeof blankItem>[] = []
  const repoByItem: Record<string, string> = {}
  const idOf = new Map<string, string>()
  for (const t of plan.tasks) {
    const parent = blankItem(null, { title: t.existingKey ? '' : t.title, existingKey: t.existingKey || null, description: t.description, dod: t.dod, source: t.title })
    items.push(parent)
    for (const sub of t.subtasks) {
      const child = blankItem(parent.id, { title: sub.title, description: sub.description, dod: sub.dod, points: sub.points, source: sub.title })
      items.push(child)
      if (sub.repo) repoByItem[child.id] = sub.repo
      if (sub.ref) idOf.set(sub.ref, child.id)
    }
  }
  const id = saveBatch({
    id: reuse,
    name: `${feature.jiraKey} · ${feature.title}`,
    source: `Chia task từ module Coding.\n\n${summary}`,
    items,
    // Sprint and prefixes are filled with this sprint's defaults on the batch screen.
    settings: { epicKey: plan.epicKey || prev?.settings.epicKey || null, sprintId: null, prefixes: [], assignToMe: true },
  })
  patchFeature(feature.id, { steps: JSON.stringify({ ...steps, jiraPlan: { batchId: id, repoByItem, waitByItem: waits(idOf) } }) })
}

/**
 * A UI-mockup task's images (.mockups/ at the worktree root: HTML the agent
 * rebuilt from its code, rendered here; or a test's screenshots) moved into the shared folder's docs/mockups/, so the
 * functional description can use them; the worktree keeps no trace of them.
 */
const MOCKUP_SIZE_TAG = '[Mockup khổ]'

export async function collectMockups(feature: NonNullable<ReturnType<typeof getFeature>>, task: NonNullable<ReturnType<typeof getTaskRow>>): Promise<number> {
  if (!task.worktree || !feature.folder || !(await folderExists(feature.folder))) return 0
  const src = path.join(task.worktree, '.mockups')
  // The images for the documents are HTML the agent rebuilt from its code: rendered here as one iPhone screen each.
  const { renderHtmlMockups, pngSize, isIphoneFrame } = await import('./mockup-render')
  const html = (await fs.readdir(src).catch(() => [] as string[])).filter((n) => /\.html?$/i.test(n))
  const render = await renderHtmlMockups(src)
  const names = (await fs.readdir(src).catch(() => [] as string[])).filter((n) => /\.(png|jpe?g)$/i.test(n))
  const dst = path.join(feature.folder, 'docs', 'mockups')
  // The agent's own snapshots (to compare with its HTML): kept on the shared drive too, apart — never in the repo.
  const shots = (await fs.readdir(path.join(src, 'snapshot')).catch(() => [] as string[])).filter((n) => /\.(png|jpe?g)$/i.test(n))
  if (shots.length) {
    await fs.mkdir(path.join(dst, 'snapshot'), { recursive: true })
    for (const n of shots) await fs.copyFile(path.join(src, 'snapshot', n), path.join(dst, 'snapshot', n))
  }
  if (!names.length && !render.failed.length) {
    if (shots.length) await fs.rm(src, { recursive: true, force: true })
    return 0
  }
  await fs.mkdir(path.join(dst, 'html'), { recursive: true })
  for (const n of names) await fs.copyFile(path.join(src, n), path.join(dst, n))
  // The HTML is kept: the next round edits it instead of starting over.
  for (const n of html) await fs.copyFile(path.join(src, n), path.join(dst, 'html', n))
  // Images live on the shared drive only: nothing of them is left in the worktree (nor committed).
  await fs.rm(src, { recursive: true, force: true })
  const wrong: string[] = []
  for (const n of names) {
    const sz = await pngSize(path.join(dst, n))
    if (sz && !isIphoneFrame(sz)) wrong.push(`${n} (${sz.w}×${sz.h})`)
  }
  insertMessage({
    taskId: task.id,
    role: 'app',
    // Images counted by screen by hand: Map.groupBy needs Node 21+ (the app runs on 20 — it threw here, after the copy).
    body: [
      names.length
        ? `Đã lấy ${names.length} ảnh mockup vào docs/mockups/${render.rendered.length ? ` (${render.rendered.length} ảnh dựng từ HTML, khổ iPhone 390×844 @3x)` : ''}:\n${Object.entries(names.reduce<Record<string, number>>((acc, n) => { const sl = n.replace(/\.(png|jpe?g)$/i, '').split(/--|_/)[0]; acc[sl] = (acc[sl] ?? 0) + 1; return acc }, {})).map(([sl, k]) => `- ${sl}: ${k} ảnh`).join('\n')}`
        : '',
      render.failed.length ? `⚠ Không dựng được ảnh từ HTML: ${render.failed.map((f) => `${f.name} — ${f.why}`).join('; ')}` : '',
      wrong.length ? `⚠ Sai khổ màn iPhone (390×844): ${wrong.join(', ')}` : '',
    ]
      .filter(Boolean)
      .join('\n'),
    state: 'done',
  })
  // Wrong size / not rendered: the agent redoes those once (not again if that redo itself fails).
  const lastAsk = listMessages(task.id).filter((x) => x.role === 'user').at(-1)?.body ?? ''
  if ((wrong.length || render.failed.length) && !lastAsk.startsWith(MOCKUP_SIZE_TAG))
    await talkToAgent(
      task.id,
      `${MOCKUP_SIZE_TAG} Các ảnh sau chưa dùng được cho tài liệu:\n${[...wrong.map((w) => `- ${w}: phải đúng một màn iPhone 390×844 pt`), ...render.failed.map((f) => `- ${f.name}: không dựng được (${f.why})`)].join('\n')}\n\nLàm lại đúng các ảnh này theo \`stages/ui-mockup.md\` (ảnh cho tài liệu = HTML khổ 390×844, nội dung dài thì cắt theo màn và thêm ảnh trạng thái đã cuộn). Không đổi code UI.`,
    ).catch(() => {})
  // Final images of a chosen design (no "--<option>"): the options of that screen go, and the description takes them.
  const finals = names.filter((n) => !n.includes('--'))
  const slugs = [...new Set(finals.map((n) => n.replace(/\.(png|jpe?g)$/i, '').split('_')[0]))]
  if (slugs.length) {
    for (const n of await fs.readdir(dst).catch(() => [] as string[])) if (slugs.some((sl) => n.startsWith(`${sl}--`))) await fs.rm(path.join(dst, n), { force: true })
    for (const n of await fs.readdir(path.join(dst, 'html')).catch(() => [] as string[])) if (slugs.some((sl) => n.startsWith(`${sl}--`))) await fs.rm(path.join(dst, 'html', n), { force: true })
    const fresh = getTaskRow(task.id)
    let opts: AgentResult['mockupOptions'] = []
    try {
      opts = parseAgentResult(JSON.parse(fresh?.result ?? ''))?.mockupOptions ?? []
    } catch {}
    for (const sl of slugs) {
      const screen = opts.find((o) => o.slug === sl)?.screen ?? (mapOfScreens(fresh?.basis ?? '')[sl] || sl)
      await placeScreenMockups(feature.id, task.repoId, screen, finals.filter((n) => n.replace(/\.(png|jpe?g)$/i, '').split('_')[0] === sl)).catch(() => {})
    }
  }
  return names.length
}

/**
 * A screen's final mockup images into its functional description, by the app: replaces the
 * screen's older images or its `<!-- hình: … -->` note. No agent turn, no review again (a clean
 * review stays clean — only images changed). Nowhere to put them, or the description's agent
 * busy: its agent is asked, as before.
 */
export async function placeScreenMockups(featureId: number, repoId: string, screen: string, files: string[]): Promise<{ ok: boolean; byApp: boolean; message: string }> {
  const feature = getFeature(featureId)
  const spec = listTasks(featureId).find((t) => t.mode === 'doc' && t.docKind === 'spec' && t.repoId === repoId)
  if (!feature?.folder || !spec || !files.length) return { ok: false, byApp: false, message: 'Chưa có task mô tả chức năng cho app này.' }
  const ask = () =>
    talkToAgent(
      spec.id,
      `[Mockup chốt] Ảnh UI thật đã chốt (docs/mockups/):\n- Màn «${screen}»: ${files.map((n) => `mockups/${n}`).join(', ')}\n\nChèn đúng các ảnh này vào chỗ ghi chú hình / mục của màn đó trong tài liệu (\`![<màn — trạng thái>](mockups/<file>)\`), thay wireframe hoặc ảnh cũ của màn đó; giữ nguyên mọi phần khác. Trả lại TOÀN BỘ tài liệu trong \`doc\`.`,
    ).then((r) => ({ ok: r.ok, byApp: false, message: r.ok ? 'App không tìm được chỗ chèn — đã nhờ agent mô tả chức năng chèn ảnh.' : r.message }))
  const row = getTaskRow(spec.id)
  const busy = listMessages(spec.id).some((m) => (m.role === 'agent' || m.role === 'review') && m.state === 'running') || queuedMessages(spec.id).length > 0
  if (!row || busy) return ask()
  const file = docPath(feature, row)
  const raw = await fs.readFile(file, 'utf8').catch(() => '')
  if (!raw) return ask()
  const body = stripFrontMatter(raw).trim()
  const slug = files[0].replace(/\.(png|jpe?g)$/i, '').split('_')[0]
  // Captions: the state titles the mockup agent gave, else the screen and the state key in words.
  const mock = listTasks(featureId).find((t) => t.uiMockup && t.repoId === repoId)
  const opts = mock?.result?.mockupOptions ?? []
  const states = opts.find((o) => o.slug === slug)?.states ?? []
  const images = files.map((n) => {
    const k = n.replace(/\.(png|jpe?g)$/i, '').slice(slug.length + 1)
    return { file: n, alt: states.find((x) => x.key === k)?.title ? `${screen} — ${states.find((x) => x.key === k)!.title}` : `${screen}${k ? ` — ${k.replace(/-/g, ' ')}` : ''}` }
  })
  const { placeMockupImages } = await import('./mockup-place')
  const r = placeMockupImages(body, screen, slug, images)
  // Shots not in the document yet (a new state of a screen already pictured): its agent puts them where they belong.
  const askRest = (rest: typeof images) =>
    talkToAgent(
      spec.id,
      `[Mockup chốt] Màn «${screen}» có thêm ảnh UI thật đã chốt (docs/mockups/): ${rest.map((x) => `mockups/${x.file}`).join(', ')}\n\nChèn mỗi ảnh vào đúng chỗ của trạng thái đó trong tài liệu (\`![${screen} — <trạng thái>](mockups/<file>)\`), cạnh tiêu chí / quy tắc nói về trạng thái đó. Giữ nguyên các ảnh khác của màn và mọi nội dung khác.`,
    ).catch(() => null)
  if (!r.placed) {
    if (r.how !== 'kept') return ask()
    if (r.rest?.length) await askRest(r.rest)
    return { ok: true, byApp: !r.rest?.length, message: r.rest?.length ? 'Đã nhờ agent mô tả chức năng chèn ảnh trạng thái mới.' : 'Ảnh của màn đã có sẵn trong mô tả chức năng.' }
  }
  const before = await docFingerprint(feature.folder, body)
  const title = /^title:\s*(.+)$/m.exec(raw.match(/^---\n[\s\S]*?\n---/)?.[0] ?? '')?.[1]?.trim() ?? ''
  await saveDoc(feature, row, r.text, title)
  const after = await docFingerprint(feature.folder, stripFrontMatter(await fs.readFile(file, 'utf8')).trim())
  // Reviewed clean before: still is — the app only put the chosen images in.
  const pub = parsePublish(row.publish)
  if (pub && pub.reviewedHash === before) patchTask(spec.id, { publish: JSON.stringify({ ...pub, reviewedHash: after }) })
  insertMessage({ taskId: spec.id, role: 'app', body: `App đã tự chèn ${files.length} ảnh mockup đã chốt của màn «${screen}» vào tài liệu (${r.how === 'replaced' ? 'thay ảnh cũ của màn' : r.how === 'kept' ? 'bỏ phác thảo / ảnh phương án, giữ ảnh đã có' : 'vào chỗ ghi chú hình'}) — không cần agent, không phải review lại.`, state: 'done' })
  // After the save: the agent reads the document as the app left it.
  if (r.rest?.length) await askRest(r.rest)
  await refreshStatus(featureId)
  return { ok: true, byApp: true, message: `Đã chèn ${files.length} ảnh vào mô tả chức năng.` }
}

/** Wireframes the agent drew, cleaned of anything active, as docs/mockups/<name>.svg. */
async function saveMockups(feature: NonNullable<ReturnType<typeof getFeature>>, mockups: AgentResult['mockups']) {
  if (!feature.folder || !(await folderExists(feature.folder))) return
  const dir = path.join(feature.folder, 'docs', 'mockups')
  await fs.mkdir(dir, { recursive: true })
  // A name sent as `mockups/x.svg` or `x.svg` is the same file `x.svg` — never a path out of docs/mockups/.
  for (const m of mockups) await fs.writeFile(path.join(dir, `${path.basename(m.name).replace(/\.svg$/i, '')}.svg`), cleanSvg(m.svg))
}

/** The TDD draft as this member's write of docs/tdd-<repo>.md; the page title rides in the front matter. */
export async function saveDoc(feature: NonNullable<ReturnType<typeof getFeature>>, task: NonNullable<ReturnType<typeof getTaskRow>>, doc: string, title: string) {
  const cfg = getCodingConfig()
  // No change log in a document, whoever / whatever template put it there.
  doc = dropChangeLog(doc)
  // A list typed with real line breaks inside a table cell breaks the table: joined back with <br>.
  doc = joinBrokenTableRows(doc)
  // The app writes the front matter: any the agent sent (once or more) goes, so it is never doubled.
  while (/^\s*---\n(?:[\w-]+:.*\n)+---\n?/.test(doc)) doc = doc.replace(/^\s*---\n(?:[\w-]+:.*\n)+---\n?/, '')
  doc = doc.replace(/^\s+/, '')
  if (!feature.folder || !(await folderExists(feature.folder))) return
  const head = ['---', `owner: ${memberSlug(cfg.member)}`, `type: ${task.docKind === 'spec' ? 'spec' : 'tdd'}`, `feature: ${feature.jiraKey}`, `title: ${(title || task.title).replace(/\n/g, ' ')}`, `updated: ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`, '---', ''].join('\n')
  const file = docPath(feature, task)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await snapshot(feature, file, doc).catch(() => {})
  await fs.writeFile(file, `${head}${doc}\n`)
  void import('./doc-stage').then((x) => x.refreshDocStage(task.id)).catch(() => {})
}

/** docs/analysis.md in the shared folder — the latest analysis, with who wrote it. */
export async function saveAnalysis(feature: NonNullable<ReturnType<typeof getFeature>>, analysis: string) {
  const cfg = getCodingConfig()
  if (!feature.folder || !(await folderExists(feature.folder))) return
  const head = ['---', `owner: ${memberSlug(cfg.member)}`, 'type: analysis', `feature: ${feature.jiraKey}`, `updated: ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`, '---', ''].join('\n')
  await fs.mkdir(path.join(feature.folder, 'docs'), { recursive: true })
  await snapshot(feature, path.join(feature.folder, 'docs', 'analysis.md'), analysis).catch(() => {})
  await fs.writeFile(path.join(feature.folder, 'docs', 'analysis.md'), `${head}${analysis}\n`)
}

/** status/<member>.md in the feature folder, from this machine's tasks. */
export async function refreshStatus(featureId: number) {
  const f = getFeature(featureId)
  const cfg = getCodingConfig()
  if (!f?.folder || !cfg.member) return
  await writeStatus(
    f.folder,
    memberSlug(cfg.member),
    f.jiraKey,
    listTasks(featureId).map((t) => ({ jiraKey: t.jiraKey, title: t.title, branch: t.branch, state: t.state, mode: t.mode, uiMockup: t.uiMockup, summary: t.result?.summary ?? '' })),
  ).catch((err) => console.error('[coding] status', err))
  // The same, machine-readable, so teammates' apps show this member's tasks, approvals and reviews.
  await writeTeamFile(featureId, (feat, t) => docPath(feat, t)).catch((err) => console.error('[coding] team file', err))
  shareTestingSoon(featureId)
}

export async function stopAgent(taskId: number, message = 'Bạn đã dừng agent.') {
  for (const m of listMessages(taskId).filter((x) => (x.role === 'agent' || x.role === 'review') && x.state === 'running')) {
    if (m.pid) {
      try {
        process.kill(-m.pid, 'SIGTERM')
      } catch {}
    }
    finishMessage(m.id, 'cancelled', { message })
  }
  // Stopped while only rewriting cases: the code is as it was, so is the task.
  const prev = casesPrevOf(getTaskRow(taskId)?.basis)
  if (prev) patchBasis(taskId, { casesPrev: '' })
  patchTask(taskId, { state: (prev || 'stopped') as TaskState })
}

/** A task's running turn stopped and put back in line (`carryOn`: what it is told then). True when it was a self-review. */
export async function pauseTask(id: number, message: string, carryOn: string): Promise<boolean> {
  const msgs = listMessages(id)
  const review = msgs.some((m) => m.role === 'review' && m.state === 'running')
  const casesOnly = casesPrevOf(getTaskRow(id)?.basis) ? msgs.filter((x) => x.role === 'user' && isNoCodeAsk(x.body)).at(-1)?.body : ''
  await stopAgent(id, message)
  if (review) {
    if (!queuedMessages(id).some((q) => q.body === REVIEW_MARK)) insertMessage({ taskId: id, role: 'user', body: REVIEW_MARK, state: 'queued' })
  } else insertMessage({ taskId: id, role: 'user', body: casesOnly || carryOn, state: 'queued' })
  return review
}

/**
 * The app paused: every agent / self-review turn running is stopped and put back in line — a turn carries on from
 * where the worktree and the shared folder are (same session), a review runs again. Returns what was stopped.
 */
export async function pauseCodingAgents(): Promise<string[]> {
  const out: string[] = []
  const taskIds = [...new Set(runningAgents().map((m) => m.taskId))]
  for (const id of taskIds) {
    const task = getTaskRow(id)
    if (!task) continue
    const review = await pauseTask(
      id,
      'Tạm dừng (tắt / sleep máy) — tự chạy tiếp khi bấm «Chạy lại».',
      'Lượt trước bị tạm dừng giữa chừng (tắt / sleep máy). Làm tiếp đúng việc đang dở từ trạng thái hiện tại của worktree và thư mục chung — không làm lại phần đã xong; build / test đang chạy dở thì chạy lại.',
    )
    out.push(`${task.jiraKey || task.title}${review ? ' (tự review)' : ''}`)
  }
  return out
}

export interface TurnView {
  id: number
  role: 'user' | 'agent' | 'app' | 'review'
  /** A self-review turn's findings. */
  review: ReviewResult | null
  body: string
  state: string
  message: string
  result: AgentResult | null
  costUsd: number
  createdAt: number
  activity: LogLine[]
  /** A running turn: when its log last grew (epoch seconds) — quiet for long means it is writing its answer. */
  lastLogAt?: number
  /** The parts it changed that the app held back: «Áp dụng các chỗ sửa này». */
  withheld?: string[]
}

export async function listTurns(taskId: number): Promise<TurnView[]> {
  // Line-keeping markers (an empty start, a review waiting) are not something anyone said.
  const rows = listMessages(taskId).filter((m) => !(m.role === 'user' && (m.body === REVIEW_MARK || !m.body.trim())))
  const held = lastWithheld(taskId)
  return Promise.all(
    rows.map(async (m) => {
      let result: AgentResult | null = null
      try {
        result = m.result ? parseAgentResult(JSON.parse(m.result)) : null
      } catch {}
      // The chat never shows the document a turn wrote (the document panel reads the file): sent whole on
      // every poll it made the task page megabytes. What the turn changed stays — part titles, edit places.
      if (result) result = { ...result, withheld: undefined, doc: '', parts: result.parts.map((x) => ({ ...x, markdown: '' })), edits: result.edits.map((x) => ({ part: x.part, find: '', replace: '' })) }
      return {
        id: m.id,
        role: (m.role === 'agent' || m.role === 'app' || m.role === 'review' ? m.role : 'user') as TurnView['role'],
        body: m.body,
        state: m.state,
        message: m.message,
        result,
        ...(held?.id === m.id ? { withheld: held.parts } : {}),
        costUsd: m.costUsd,
        createdAt: m.createdAt,
        review: m.role === 'review' && m.result ? (() => { try { return parseReviewResult(JSON.parse(m.result)) } catch { return null } })() : null,
        activity: (m.role === 'agent' || m.role === 'review') && m.logPath ? parseLog(await readLog(m.logPath), m.workdir, m.state === 'running' ? 60 : 200) : [],
        ...(m.state === 'running' && m.logPath ? { lastLogAt: await fs.stat(m.logPath).then((x) => Math.floor(x.mtimeMs / 1000)).catch(() => undefined) } : {}),
      }
    }),
  )
}

/** The agent's failing tests were settled by a later full run of the app on the current code (SDK worktrees). */
async function rerunSettled(taskId: number, worktree: string | null | undefined, base: string): Promise<boolean> {
  const { isRustSdk, sdkLocalView } = await import('./sdk-local')
  if (!worktree || !isRustSdk(worktree)) return false
  return fullSuitePassed(await sdkLocalView(taskId, worktree, base).catch(() => null))
}
