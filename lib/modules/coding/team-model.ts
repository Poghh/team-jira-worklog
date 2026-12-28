/**
 * What each member's app shares about a work, so a teammate's app shows the
 * same picture: status/<member>.json in the work's shared folder, written only
 * by that member's app (one writer per file), read by everyone else. Repos go
 * by name (each machine has its own repo ids); documents by their path in the
 * folder; reviews keep the hash of the text they approved. Pure.
 */

import type { MateAnswer } from './model'
import { type MateRequest, parseRequests } from './mate-testing-model'
import type { SectionReview } from './sections'

export const TEAM_VERSION = 1

export interface TeamTask {
  /** The task's id on that member's machine. */
  id: number
  mode: string
  docKind: string
  uiMockup: boolean
  bug: boolean
  repo: string
  jiraKey: string
  title: string
  note: string
  branch: string
  baseRef: string
  state: string
  summary: string
  /** Doc tasks: the document's path in the shared folder; published = this version is on Confluence. */
  doc: string
  published: boolean
  /** Doc tasks on Confluence: the fingerprint of the version published — a teammate who takes the document over
   *  sees its parts changed since as waiting to be approved again (older files: absent). */
  publishHash?: string
  /** …and the Confluence page it is on (older files: absent). */
  publishPage?: { url: string; title: string; version: number }
  /** Doc tasks: this version passed self review and part approval, not on Confluence yet (older files: absent). */
  approved?: boolean
  costUsd: number
  updatedAt: number
  /** "<member>:<id>" when this task was taken over from someone. */
  fromTeam: string
  /** Taken over, then given back to its owner (ISO time): no longer this member's — the owner carries on. */
  handedBack?: string
  /** The owner's own task: taken back from whoever carried it (ISO) — their copy stops by itself. */
  reclaimedAt?: string
  /** A taken-over task: when this member took it (or took it again, ISO) — the owner's copy stops after that. */
  takenAt?: string
  /** The agent's open question (state question): teammates can answer it from their machine. `at`: the asking turn (epoch s). */
  ask?: { text: string; options: string[]; at: number }
  /** Code tasks: every Jira key it does (one task can do several subtasks together). */
  keys?: string[]
  /** Recent turns, short — enough to carry on. */
  recent: Array<{ role: string; text: string; at: number }>
  /** Code tasks: the test cases and where each stands (pass / fail / skip / todo) — for teammates to see. */
  cases?: Array<{ title: string; kind: string; status: string }>
  /** Investigations / requests: the last report (markdown, cut). */
  report?: string
}

export interface TeamFile {
  version: number
  member: string
  feature: string
  kind: string
  title: string
  /** The work's status on that member's machine: active / released / archived. */
  status?: string
  updatedAt: string
  repos: Array<{ name: string; baseRef: string; scope?: string }>
  approvedAnalysis?: { at: string; by: string }
  skipped?: Record<string, { reason: string; at: string; by: string }>
  noMockup?: Record<string, string[]>
  noTdd?: Record<string, { reason: string; at: string; by: string }>
  noSpec?: Record<string, { reason: string; at: string; by: string }>
  /** The Jira breakdown of the work as it stands on this member's machine (who split it), keys once created. */
  jiraPlan?: { rows: PlanRow[]; /** Created subtasks the breakdown agent proposes to rewrite, not applied / dropped yet (older files: absent). */ edits?: PlanEdit[] }
  /** This member left the work (helped, done): when, and their handover note. Their tasks stay listed for the others to take on. */
  left?: { at: string; note: string }
  /** Answers this member gave to teammates' agent questions: each machine runs its own agent with the ones for it. */
  mateAnswers?: MateAnswer[]
  /** What this member pressed on teammates' step Testing (mate-testing-model.ts). */
  mateRequests?: MateRequest[]
  /** Subtasks this member picked to do: Jira key → when. */
  picks?: Record<string, { at: string }>
  /** Breakdown proposals this member decided (FeatureSteps.planDone). */
  planDone?: Record<string, { apply: boolean; at: string; by: string }>
  /** Shared document key ('analysis' or the doc's path) → part id → review. */
  reviews: Record<string, Record<string, SectionReview>>
  tasks: TeamTask[]
  /** One branch per parent task (FeatureSteps.split), branches by repo name; an empty list = turned off. The newest wins. */
  split?: { parents: Array<{ key: string; title: string; kind: 'feature' | 'bugfix'; branches: Record<string, string> }>; at: string; by: string }
}

function parseSplit(v: unknown): TeamFile['split'] {
  const x = v as TeamFile['split']
  if (!x || typeof x !== 'object' || !Array.isArray(x.parents) || typeof x.at !== 'string') return undefined
  return {
    at: x.at,
    by: String(x.by ?? ''),
    parents: x.parents
      .filter((p) => p && typeof p.key === 'string' && p.branches && typeof p.branches === 'object')
      .map((p) => ({ key: p.key, title: String(p.title ?? ''), kind: p.kind === 'feature' ? 'feature' : 'bugfix', branches: Object.fromEntries(Object.entries(p.branches).filter(([, b]) => typeof b === 'string' && b)) })),
  }
}

export function parseTeamFile(raw: string): TeamFile | null {
  try {
    const v = JSON.parse(raw) as Partial<TeamFile>
    if (!v || typeof v !== 'object' || typeof v.member !== 'string' || !v.member) return null
    return {
      version: Number(v.version) || 1,
      member: v.member,
      feature: String(v.feature ?? ''),
      kind: String(v.kind ?? ''),
      title: String(v.title ?? ''),
      status: typeof v.status === 'string' ? v.status : undefined,
      updatedAt: String(v.updatedAt ?? ''),
      repos: Array.isArray(v.repos) ? v.repos.filter((r) => r && typeof r.name === 'string').map((r) => ({ name: r.name, baseRef: String(r.baseRef ?? ''), ...(r.scope ? { scope: String(r.scope) } : {}) })) : [],
      approvedAnalysis: v.approvedAnalysis,
      skipped: v.skipped && typeof v.skipped === 'object' ? v.skipped : undefined,
      noMockup: v.noMockup && typeof v.noMockup === 'object' ? v.noMockup : undefined,
      noTdd: v.noTdd && typeof v.noTdd === 'object' ? v.noTdd : undefined,
      noSpec: v.noSpec && typeof v.noSpec === 'object' ? v.noSpec : undefined,
      jiraPlan: v.jiraPlan && Array.isArray(v.jiraPlan.rows) ? { rows: v.jiraPlan.rows.filter((r) => r && typeof r.id === 'string'), edits: Array.isArray(v.jiraPlan.edits) ? v.jiraPlan.edits.filter((e) => e && typeof e.itemId === 'string' && e.now && e.next).map((e) => ({ ...e, at: Number(e.at) || 0 })) : [] } : undefined,
      picks: v.picks && typeof v.picks === 'object' ? v.picks : undefined,
      planDone: v.planDone && typeof v.planDone === 'object' ? v.planDone : undefined,
      reviews: v.reviews && typeof v.reviews === 'object' ? v.reviews : {},
      tasks: Array.isArray(v.tasks) ? v.tasks.filter((t) => t && typeof t.id === 'number') : [],
      split: parseSplit(v.split),
      // Kept, not dropped: who left (banner, holders, agents stopped) and answers given for a teammate's agent.
      ...(v.left && typeof v.left === 'object' && typeof v.left.at === 'string' ? { left: { at: v.left.at, note: String(v.left.note ?? '') } } : {}),
      ...(Array.isArray(v.mateAnswers) ? { mateAnswers: v.mateAnswers.filter((a) => a && typeof a.member === 'string' && typeof a.taskId === 'number' && typeof a.text === 'string') } : {}),
      ...(Array.isArray(v.mateRequests) ? { mateRequests: parseRequests(v.mateRequests) } : {}),
    }
  } catch {
    return null
  }
}

/** Every member's reviews of one document merged: per part, the latest wins (an approval, or feedback sent since). */
export function mergeReviews(...all: Array<Record<string, SectionReview> | undefined>): Record<string, SectionReview> {
  const out: Record<string, SectionReview> = {}
  for (const set of all) {
    for (const [id, r] of Object.entries(set ?? {})) {
      if (!r) continue
      if (!out[id] || (r.at || '') > (out[id].at || '')) out[id] = r
    }
  }
  return out
}

/**
 * A teammate's open agent question: from their file's `ask`, or — files from apps before it — the agent's last turn.
 * undefined when the task is not waiting on one.
 */
export function askOf(t: Pick<TeamTask, 'state' | 'ask' | 'recent'>): { text: string; options: string[]; at: number } | undefined {
  if (t.state !== 'question') return undefined
  if (t.ask) return t.ask
  const last = t.recent.findLast((r) => r.role === 'agent')
  return last ? { text: last.text, options: [], at: last.at } : undefined
}

/** Teammates' tasks still theirs: not taken over by this machine, nor by anyone else whose file shows it. */
export function openTeamTasks(team: TeamFile[], takenHere: string[]): Array<TeamTask & { member: string }> {
  const taken = new Set([...takenHere, ...team.flatMap((m) => m.tasks.filter((t) => !t.handedBack).map((t) => t.fromTeam).filter(Boolean))])
  // A copy given back to its owner is the owner's task again: shown there, not as this member's.
  return team.flatMap((m) => m.tasks.filter((t) => !t.handedBack && !taken.has(`${m.member}:${t.id}`)).map((t) => ({ ...t, member: m.member })))
}

/**
 * Every teammate's task with its latest state from their file, taken over or not: the owner's status keeps
 * showing on the machine that took it (or saw someone else take it). `takenBy`: who took it over — `''` for
 * this machine, the member's name for someone else; absent when nobody did.
 */
/** `fileAt`: when the member's status file was last written (epoch s) — an old one means their changes are not reaching the shared folder. */
export function teamTaskViews(team: TeamFile[], takenHere: string[]): Array<TeamTask & { member: string; fileAt: number; takenBy?: string; left?: string }> {
  const here = new Set(takenHere)
  const by = new Map(team.flatMap((m) => m.tasks.filter((t) => t.fromTeam && !t.handedBack).map((t) => [t.fromTeam, m.member] as const)))
  return team.flatMap((m) =>
    m.tasks.filter((t) => !t.handedBack).map((t) => {
      const key = `${m.member}:${t.id}`
      const takenBy = here.has(key) ? '' : by.get(key)
      return { ...t, member: m.member, fileAt: Math.floor(Date.parse(m.updatedAt) / 1000) || 0, ...(takenBy !== undefined ? { takenBy } : {}), ...(m.left ? { left: m.left.at } : {}) }
    }),
  )
}

/**
 * A task of a member who left, with nothing in it left to take over: someone carries it on already, it was taken from
 * someone (it went back to them), it never started, or it is merged. Off the list of teammates' tasks.
 */
export function settledOfLeft(t: { left?: string; takenBy?: string; fromTeam?: string; state: string }): boolean {
  return Boolean(t.left) && (t.takenBy !== undefined || Boolean(t.fromTeam) || t.state === 'new' || t.state === 'merged')
}

/** One row of a Jira breakdown (a parent task or a subtask), as the step shows it and the team file carries it. */
export interface PlanRow {
  id: string
  parent: boolean
  title: string
  existingKey: string | null
  points: number | null
  key: string | null
  url: string | null
  repo: string
  include: boolean
  description: string
  /** Item ids of the subtasks this one waits for (merged first), from the breakdown. */
  after: string[]
  /** A subtask's parent task (item id); absent in files written before it — then the parent row above it. */
  parentOf?: string | null
}

/**
 * Per Jira key of the breakdown: its parent task (item id) and the keys it waits for. Rows from older team files have
 * no `parentOf`: a subtask hangs off the last parent row above it (the batch lists each task, then its subtasks).
 */
export function planGraph(rows: PlanRow[]): Map<string, { parent: string; after: string[] }> {
  const out = new Map<string, { parent: string; after: string[] }>()
  const keyOf = new Map(rows.map((r) => [r.id, r.key ?? r.existingKey ?? '']))
  let last = ''
  for (const r of rows) {
    if (r.parent) last = r.id
    const key = r.key ?? r.existingKey
    if (!key) continue
    out.set(key, { parent: r.parent ? r.id : (r.parentOf ?? last), after: r.after.map((id) => keyOf.get(id) ?? '').filter(Boolean) })
  }
  return out
}

/** A created subtask the breakdown agent proposes to rewrite after a requirement change: Jira now vs proposed. */
export interface PlanEdit {
  itemId: string
  key: string
  url: string | null
  repo: string
  now: { title: string; description: string; dod: string; points: number | null }
  next: { title: string; description: string; dod: string; points: number | null }
  why: string
  /** When the agent proposed it (epoch ms): a later proposal for the same subtask is a new one. */
  at: number
}

/** A proposal's id across machines (planDone). */
export const planEditKey = (e: { itemId: string; at: number }) => `${e.itemId}@${e.at}`

/** Rows that count for the step: included, and not a parent that already exists on Jira. Created: those with a key. */
export function planCounts(rows: PlanRow[]): { total: number; created: number } {
  const live = rows.filter((r) => r.include && !(r.parent && r.existingKey))
  return { total: live.length, created: live.filter((r) => r.key).length }
}

/** The breakdown a teammate made, when this machine has none: the first file that carries one. */
export function teamPlan(team: TeamFile[]): { member: string; rows: PlanRow[]; edits: PlanEdit[] } | null {
  const m = team.find((x) => x.jiraPlan?.rows.length)
  return m ? { member: m.member, rows: m.jiraPlan!.rows, edits: m.jiraPlan!.edits ?? [] } : null
}

/**
 * Who holds each subtask among teammates: a code task doing it (their file), else their pick. Taken-over tasks
 * count for whoever has them now.
 */
export function subtaskHolders(team: TeamFile[]): Record<string, { member: string; state?: string; taskId?: number; left?: string }> {
  const out: Record<string, { member: string; state?: string; taskId?: number; left?: string }> = {}
  // `left`: the holder left the work — their agent no longer runs; the state is where they stopped.
  const left = (m: TeamFile) => (m.left ? { left: m.left.at } : {})
  for (const m of team) for (const [k] of Object.entries(m.picks ?? {})) out[k] ??= { member: m.member, ...left(m) }
  for (const m of team)
    for (const t of m.tasks)
      if (t.mode === 'code' && !t.uiMockup && !t.handedBack) for (const k of new Set([t.jiraKey, ...(t.keys ?? [])].filter(Boolean))) out[k] = { member: m.member, state: t.state, taskId: t.id, ...left(m) }
  return out
}
