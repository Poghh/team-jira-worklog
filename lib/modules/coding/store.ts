import { type DocFinding, type DocFindings, roundsOf } from './doc-findings'
import 'server-only'

import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm'

import { db } from '@/lib/db'
import { codingFeatures, codingMessages, codingTasks } from '@/lib/db/schema'

import { type AgentResult, type DocPublish, type DocStage, type TaskMode, type TaskState, isTaskMode, parseAgentResult, parsePublish } from './model'

export type FeatureRow = typeof codingFeatures.$inferSelect
export type TaskRow = typeof codingTasks.$inferSelect
export type MessageRow = typeof codingMessages.$inferSelect

const nowSql = sql`(strftime('%s','now'))`

export interface TaskView {
  id: number
  featureId: number
  jiraKey: string
  title: string
  repoId: string
  mode: TaskMode
  publish: DocPublish | null
  bug: boolean
  docKind: 'tdd' | 'spec'
  uiMockup: boolean
  note: string
  branch: string
  baseRef: string
  worktree: string
  state: TaskState
  result: AgentResult | null
  costUsd: number
  updatedAt: number
  /** "<member>:<id>" when taken over from a teammate. */
  fromTeam: string
  /** Its result was looked at (impact scans: the banner on the work page goes). */
  seen: boolean
  /** Impact scan turned into a change request: its id and file base. */
  impactCr?: { id: string; base: string }
  /** Document self-review points followed across rounds (doc-findings.ts). */
  docFindings: DocFinding[]
  /** Self-review rounds in the points' batch (rounds that added nothing count too). */
  docRounds: number
  /** The batch reached its round limit: what is left is the user's to decide. */
  docClosed: boolean
  /** Change requests made from talks with this task's agent, by where they came from (a message, a sketch talk). */
  docCrs: Record<string, { id: string; base: string }>
  /** Document tasks: where the document is between written and published (doc-stage.ts). */
  docStage: DocStage | null
  /** Published documents: the Code review side — running | clean | open:N | '' (doc-review.ts). */
  docReview: string
  /** Code tasks: the agent is only rewriting the test cases (or failed at it) — where the task stands meanwhile. null = not so. */
  casesPrev: TaskState | null
  /** Code tasks: every Jira issue it does — its own key first, then the subtasks folded into it. */
  keys: string[]
  /** Taken over from a teammate: original subtask key → the like subtask made for this member on Jira. */
  jiraMine?: Record<string, string>
  /** Code tasks: Jira keys of the tasks (any repo) that must be merged before its branch is cut. */
  waitFor: string[]
  /** Code tasks: Jira keys of the tasks it is built and tested with before merging (declared on either side). */
  pairWith: string[]
  /** Taken-over documents not published from here, same text as the teammate published: their page (feature page only). */
  mateDoc?: { by: string; url: string; title: string; version: number }
  /** Taken over from a teammate and given back to them (handBackAction): the agent does not run here until taken again. */
  handedBack?: { to: string; at: string }
  /** The owner took this task back from the teammate carrying it (ISO): their machine stops it on its own. */
  reclaimedAt?: string
  /** This machine's task as a teammate carries it on (their status file): set by the pages that read the team. */
  mateHold?: MateHold
}

/** A teammate's copy of this machine's task (taken over): where it stands, and whether they gave it back. */
export interface MateHold {
  member: string
  state: string
  summary: string
  updatedAt: number
  /** When they gave it back ('' = still theirs). */
  handedBack: string
  /** This machine carried on from that give-back already. */
  resumed: boolean
}

/** basis.handedBack: this task was given back to its owner. */
export function handedBackOf(basis: string | null | undefined): { to: string; at: string } | undefined {
  try {
    const h = (JSON.parse(basis || '{}') as { handedBack?: { to?: string; at?: string } }).handedBack
    return h?.to && h.at ? { to: h.to, at: h.at } : undefined
  } catch {
    return undefined
  }
}

/**
 * Extra Jira keys, the waited-for keys (merged before this branch is cut) and
 * the tasks it goes with (pairWith: code of another repo built and tested
 * together before either merges — an SDK change and the app code using it).
 */
export function taskLinks(basis: string | null | undefined): { extraKeys: string[]; waitFor: string[]; pairWith: string[] } {
  try {
    const b = JSON.parse(basis || '{}') as { extraKeys?: unknown; waitFor?: unknown; pairWith?: unknown }
    const keys = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x).trim().toUpperCase()).filter((x) => /^[A-Z][A-Z0-9]+-\d+$/.test(x)) : [])
    return { extraKeys: keys(b.extraKeys), waitFor: keys(b.waitFor), pairWith: keys(b.pairWith) }
  } catch {
    return { extraKeys: [], waitFor: [], pairWith: [] }
  }
}

/** basis.casesPrev: the task's state before the turn that only rewrites its test cases; '' = no such turn. */
export function casesPrevOf(basis: string | null | undefined): string {
  return /"casesPrev":"(\w+)"/.exec(basis ?? '')?.[1] ?? ''
}

export function toTask(r: TaskRow): TaskView {
  let result: AgentResult | null = null
  try {
    result = r.result ? parseAgentResult(JSON.parse(r.result)) : null
  } catch {}
  return {
    id: r.id,
    featureId: r.featureId,
    jiraKey: r.jiraKey,
    title: r.title,
    repoId: r.repoId,
    mode: isTaskMode(r.mode) ? r.mode : 'code',
    publish: parsePublish(r.publish),
    bug: r.bug,
    docKind: r.docKind === 'spec' ? 'spec' : 'tdd',
    uiMockup: r.uiMockup,
    note: r.note,
    branch: r.branch,
    baseRef: r.baseRef,
    worktree: r.worktree,
    state: r.state as TaskState,
    result,
    costUsd: r.costUsd,
    updatedAt: r.updatedAt,
    fromTeam: r.fromTeam,
    ...(r.fromTeam && r.basis?.includes('"jiraMine"') ? { jiraMine: Object.fromEntries(Object.entries((JSON.parse(r.basis) as { jiraMine?: Record<string, string> }).jiraMine ?? {}).filter(([k, v]) => v && v !== k)) } : {}),
    ...(r.fromTeam && handedBackOf(r.basis) ? { handedBack: handedBackOf(r.basis) } : {}),
    ...(/"reclaimedAt":"([^"]+)"/.exec(r.basis ?? '') ? { reclaimedAt: /"reclaimedAt":"([^"]+)"/.exec(r.basis ?? '')![1] } : {}),
    seen: /"seen":true/.test(r.basis ?? ''),
    docFindings: (() => {
      try {
        const rv = (JSON.parse(r.basis || '{}') as { rv?: { items?: DocFinding[] } }).rv
        return Array.isArray(rv?.items) ? rv.items : []
      } catch {
        return []
      }
    })(),
    docRounds: (() => {
      try {
        const rv = (JSON.parse(r.basis || '{}') as { rv?: DocFindings }).rv
        return rv && Array.isArray(rv.items) ? roundsOf(rv) : 0
      } catch {
        return 0
      }
    })(),
    docClosed: /"closed":true/.test(r.basis ?? ''),
    docStage: (() => {
      const s = /"docStage":"(\w+)"/.exec(r.basis ?? '')?.[1]
      return s === 'review' || s === 'parts' || s === 'publish' || s === 'published' ? s : null
    })(),
    docReview: /"docReview":"([\w:]*)"/.exec(r.basis ?? '')?.[1] ?? '',
    casesPrev: r.state === 'running' || r.state === 'failed' ? ((casesPrevOf(r.basis) || null) as TaskState | null) : null,
    keys: [...new Set([r.jiraKey, ...taskLinks(r.basis).extraKeys].filter(Boolean))],
    waitFor: taskLinks(r.basis).waitFor,
    pairWith: taskLinks(r.basis).pairWith,
    docCrs: (() => {
      try {
        const d = (JSON.parse(r.basis || '{}') as { docCrs?: Record<string, { id: string; base: string }> }).docCrs
        return d && typeof d === 'object' ? d : {}
      } catch {
        return {}
      }
    })(),
    impactCr: (() => {
      const m = /"cr":"([^"]+)"(?:,"crBase":"([^"]*)")?/.exec(r.basis ?? '')
      return m ? { id: m[1], base: m[2] ?? '' } : undefined
    })(),
  }
}

/* ── features ───────────────────────────────────────────────────────────── */

export function listFeatures(status: 'active' | 'released' | 'archived' | 'all' = 'active'): FeatureRow[] {
  const q = db.select().from(codingFeatures)
  return (status === 'all' ? q : q.where(eq(codingFeatures.status, status))).orderBy(desc(codingFeatures.updatedAt)).all()
}

export function getFeature(id: number): FeatureRow | undefined {
  return db.select().from(codingFeatures).where(eq(codingFeatures.id, id)).get()
}

export function insertFeature(row: typeof codingFeatures.$inferInsert): number {
  return db.insert(codingFeatures).values(row).returning({ id: codingFeatures.id }).get().id
}

export function patchFeature(id: number, patch: Partial<Omit<FeatureRow, 'id'>>) {
  db.update(codingFeatures).set({ ...patch, updatedAt: nowSql }).where(eq(codingFeatures.id, id)).run()
}

/* ── tasks ──────────────────────────────────────────────────────────────── */

export function listTasks(featureId: number): TaskView[] {
  return db.select().from(codingTasks).where(eq(codingTasks.featureId, featureId)).orderBy(asc(codingTasks.id)).all().map(toTask)
}

/** Document tasks already reviewed by the Code review module (their publish record names a doc item there). */
export function reviewedDocTasks(): TaskRow[] {
  return db
    .select()
    .from(codingTasks)
    .where(and(eq(codingTasks.mode, 'doc'), sql`${codingTasks.publish} LIKE '%"review"%'`))
    .all()
}

export function listTasksOf(featureIds: number[]): TaskView[] {
  if (!featureIds.length) return []
  return db.select().from(codingTasks).where(inArray(codingTasks.featureId, featureIds)).orderBy(asc(codingTasks.id)).all().map(toTask)
}

export function getTaskRow(id: number): TaskRow | undefined {
  return db.select().from(codingTasks).where(eq(codingTasks.id, id)).get()
}

export function insertTask(row: typeof codingTasks.$inferInsert): number {
  return db.insert(codingTasks).values(row).returning({ id: codingTasks.id }).get().id
}

export function patchTask(id: number, patch: Partial<Omit<TaskRow, 'id'>>) {
  db.update(codingTasks).set({ ...patch, updatedAt: nowSql }).where(eq(codingTasks.id, id)).run()
  const t = getTaskRow(id)
  if (t) db.update(codingFeatures).set({ updatedAt: nowSql }).where(eq(codingFeatures.id, t.featureId)).run()
}

export function featureCost(featureId: number): number {
  return listTasks(featureId).reduce((s, t) => s + t.costUsd, 0)
}

/* ── messages ───────────────────────────────────────────────────────────── */

export function listMessages(taskId: number): MessageRow[] {
  return db.select().from(codingMessages).where(eq(codingMessages.taskId, taskId)).orderBy(asc(codingMessages.id)).all()
}

export function getMessage(id: number): MessageRow | undefined {
  return db.select().from(codingMessages).where(eq(codingMessages.id, id)).get()
}

export function insertMessage(row: typeof codingMessages.$inferInsert): number {
  return db.insert(codingMessages).values(row).returning({ id: codingMessages.id }).get().id
}

export function updateMessage(id: number, patch: Partial<Omit<MessageRow, 'id'>>) {
  db.update(codingMessages).set(patch).where(eq(codingMessages.id, id)).run()
}

/** Ends a running agent turn, only if it is still running (compare-and-set). */
export function finishMessage(id: number, state: 'done' | 'failed' | 'cancelled' | 'lost', patch: Partial<Omit<MessageRow, 'id' | 'state'>> = {}): boolean {
  return (
    db
      .update(codingMessages)
      .set({ ...patch, state, endedAt: nowSql })
      .where(and(eq(codingMessages.id, id), eq(codingMessages.state, 'running')))
      .run().changes > 0
  )
}

export function runningAgents(): MessageRow[] {
  return db.select().from(codingMessages).where(and(inArray(codingMessages.role, ['agent', 'review']), eq(codingMessages.state, 'running'))).all()
}

/** What the user said while the agent was busy, oldest first. */
/** Tasks with something the user said still waiting for an agent turn, oldest first. */
export function tasksWithQueue(): number[] {
  const rows = db
    .select({ taskId: codingMessages.taskId, id: codingMessages.id })
    .from(codingMessages)
    .where(and(eq(codingMessages.role, 'user'), eq(codingMessages.state, 'queued')))
    .orderBy(asc(codingMessages.id))
    .all()
  return [...new Set(rows.map((r) => r.taskId))]
}

export function queuedMessages(taskId: number): MessageRow[] {
  return db
    .select()
    .from(codingMessages)
    .where(and(eq(codingMessages.taskId, taskId), eq(codingMessages.role, 'user'), eq(codingMessages.state, 'queued')))
    .orderBy(asc(codingMessages.id))
    .all()
}
