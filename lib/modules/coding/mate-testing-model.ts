import type { CaseResult, CaseView, TaskTesting } from './testing'

/*
 * Step «Testing» of a teammate, on this machine: `testing/<member>.json` in the work's shared folder is their own list
 * (one writer per file), shown here by the same screen. What is pressed here goes in this member's status file as a
 * request; their machine carries it out and says so in its file (`seen`). Pure, client-safe.
 */

/** What a teammate asks the task's own machine to do: the buttons of step Testing. */
export interface MateRequest {
  /** Whose task. */
  member: string
  taskId: number
  /** ISO time; with the sender's name it identifies the request. */
  at: string
  op: MateOp
}

export type MateOp =
  /** A result by hand; status null = clear it. */
  | { kind: 'set'; caseId: string; status: CaseResult['status'] | null; note: string }
  /** A turn of the task's agent about a case, or about the list. */
  | { kind: 'agent'; caseId: string; ask: 'log' | 'debug' | 'detail' | 'guide' | 'rewrite'; to?: number; note: string }
  /** Write a test tool for these cases, or fix one (`slug`). */
  | { kind: 'tool'; caseIds: string[]; note: string; slug: string }
  | { kind: 'retest' }
  | { kind: 'sdkTest' }
  | { kind: 'debugOff' }

export interface MateTestingFile {
  version: 1
  member: string
  updatedAt: string
  tasks: TaskTesting[]
  /** Requests carried out or refused here, by requestKey. */
  seen: Record<string, { ok: boolean; message: string }>
}

/** One teammate's list as shown here. */
export interface MateTesting {
  member: string
  updatedAt: string
  tasks: TaskTesting[]
  /** Requests sent from here their machine has not taken yet. */
  waiting: number
  /** …and the last ones it refused, with why. */
  refused: string[]
}

export const requestKey = (from: string, r: Pick<MateRequest, 'at'>) => `${from}@${r.at}`

const str = (v: unknown, max = 4000) => (typeof v === 'string' ? v.slice(0, max) : '')
const ASKS = ['log', 'debug', 'detail', 'guide', 'rewrite'] as const

/** What another machine wrote, checked: only the known requests, nothing else gets through. */
export function parseRequests(raw: unknown): MateRequest[] {
  return (Array.isArray(raw) ? raw : []).flatMap((x): MateRequest[] => {
    const r = (x ?? {}) as { member?: unknown; taskId?: unknown; at?: unknown; op?: Record<string, unknown> }
    const o = r.op
    if (typeof r.member !== 'string' || !Number.isInteger(r.taskId) || typeof r.at !== 'string' || !Date.parse(r.at) || !o) return []
    const op = parseOp(o)
    return op ? [{ member: r.member, taskId: r.taskId as number, at: r.at, op }] : []
  })
}

export function parseOp(o: Record<string, unknown>): MateOp | null {
  const caseId = str(o.caseId, 80)
  const note = str(o.note)
  if (o.kind === 'set') {
    const status = o.status
    return caseId && (status === null || status === 'pass' || status === 'fail' || status === 'skip') ? { kind: 'set', caseId, status, note } : null
  }
  if (o.kind === 'agent') {
    const ask = ASKS.find((a) => a === o.ask)
    return ask ? { kind: 'agent', caseId, ask, note, ...(Number.isInteger(o.to) ? { to: o.to as number } : {}) } : null
  }
  if (o.kind === 'tool') return { kind: 'tool', caseIds: (Array.isArray(o.caseIds) ? o.caseIds : []).map((x) => str(x, 80)).filter(Boolean).slice(0, 200), note, slug: str(o.slug, 41) }
  if (o.kind === 'retest' || o.kind === 'sdkTest' || o.kind === 'debugOff') return { kind: o.kind }
  return null
}

export function parseTestingFile(raw: string): MateTestingFile | null {
  try {
    const v = JSON.parse(raw) as Partial<MateTestingFile>
    if (!v || typeof v.member !== 'string' || !Array.isArray(v.tasks)) return null
    const tasks = v.tasks.filter((t) => t && typeof t.taskId === 'number' && Array.isArray(t.cases) && Array.isArray(t.foreign) && Array.isArray(t.keys))
    return { version: 1, member: v.member, updatedAt: str(v.updatedAt), tasks, seen: v.seen && typeof v.seen === 'object' ? v.seen : {} }
  } catch {
    return null
  }
}

/** A list as it leaves this machine: without the logs recorded here (paths and text of this Mac). */
export function forTeam(tasks: TaskTesting[]): TaskTesting[] {
  const bare = (c: CaseView): CaseView => ({ ...c, log: null })
  return tasks.map((t) => ({ ...t, cases: t.cases.map(bare), foreign: t.foreign.map(bare) }))
}

/**
 * A teammate's list with what this member pressed on top, until their machine has it: the press shows at once here.
 * `skip`: their tasks someone else (or this machine) carries on now, shown there instead.
 */
export function withRequests(file: MateTestingFile, me: string, sent: MateRequest[], skip: Set<number> = new Set()): MateTesting {
  const mine = sent.filter((r) => r.member === file.member)
  const waiting = mine.filter((r) => !file.seen[requestKey(me, r)])
  const last = new Map<string, MateRequest>()
  for (const r of waiting) if ('caseId' in r.op && r.op.caseId) last.set(`${r.taskId}:${r.op.caseId}:${r.op.kind}`, r)
  const show = (c: CaseView): CaseView => {
    const set = last.get(`${c.taskId}:${c.id}:set`)
    const ask = last.get(`${c.taskId}:${c.id}:agent`)
    let out = c
    if (set?.op.kind === 'set') {
      const { status, note } = set.op
      const at = Math.floor(Date.parse(set.at) / 1000)
      out = { ...out, state: status ?? 'todo', result: status ? { status, note, at, by: me, codeAt: at } : null, detail: [...out.detail, `Đã gửi kết quả, chờ máy ${file.member} nhận.`] }
    }
    if (ask) out = { ...out, detail: [...out.detail, `Đã gửi yêu cầu cho agent, chờ máy ${file.member} nhận.`] }
    return out
  }
  return {
    member: file.member,
    updatedAt: file.updatedAt,
    tasks: file.tasks.filter((t) => !skip.has(t.taskId)).map((t) => ({ ...t, cases: t.cases.map(show), foreign: t.foreign.map(show) })),
    waiting: waiting.length,
    refused: mine
      .slice(-5)
      .map((r) => file.seen[requestKey(me, r)])
      .filter((x) => x && !x.ok)
      .map((x) => x.message),
  }
}
