import type { ReviewFinding, ReviewResult } from './model'

/**
 * A document's self-review points, followed across rounds the way the Code
 * review module follows a PR's: each point has an id (R1, R2…) and a status;
 * every round says per open point fixed / partial / not fixed, then adds only
 * what earlier rounds missed. The loop ends when no blocker / major is open.
 * Kept in the task's `basis.rv`, one batch at a time: the user's feedback on
 * parts and their hand edits keep the batch going; a new batch starts when the
 * document is written again as a whole.
 */
export interface DocFinding {
  id: string
  round: number
  severity: ReviewFinding['severity']
  title: string
  comment: string
  /**
   * open: to fix · partial: fixed in part · fixed · minor: a suggestion, not blocking ·
   * ask: a point on a part the user wrote by hand — theirs to decide, the agent does not touch it
   */
  status: 'open' | 'partial' | 'fixed' | 'minor' | 'ask'
  /** The part it is about (the reviewer's `file` for a document), when it said. */
  part?: string
  /** The reviewer's word on it in the latest round. */
  note: string
}

export interface DocFindings {
  items: DocFinding[]
  /** Reviews in this batch — rounds that added no point count too. Missing in batches stored before it was kept. */
  round?: number
  /** The round the limit counts from: 1 for a batch started under it, the first round after it came for an older one. */
  start?: number
  /** The batch reached its round limit: what was still open went to the user (`ask`), nothing blocks any more. */
  closed?: boolean
}

/** Self-review rounds a document's batch gets in all (over every press of review); then it is settled and the user decides. */
export const DOC_ROUND_LIMIT = 5

/** The batch's round count (older batches: the latest round that raised a point). */
export const roundsOf = (f: DocFindings | null): number => f?.round ?? Math.max(0, ...(f?.items ?? []).map((x) => x.round))

export const isBlocking = (f: DocFinding) => (f.status === 'open' || f.status === 'partial') && (f.severity === 'blocker' || f.severity === 'major')

export const DOC_REVIEW_PREVIOUS = {
  type: 'array',
  description: 'Đánh giá lại TỪNG điểm còn mở của vòng trước (theo id R… đã cho).',
  items: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      status: { type: 'string', enum: ['fixed', 'partial', 'not_fixed', 'dropped'], description: 'dropped = rút lại (người viết giải thích hợp lý, hoặc không còn đúng).' },
      note: { type: 'string', description: 'Một câu: đã sửa ở đâu / còn thiếu gì / vì sao rút.' },
    },
    required: ['id', 'status', 'note'],
  },
} as const

/** The part a document finding names (`file`: «Tên phần» or the bare name). */
export const partOf = (file: string) => file.trim().replace(/^«(.*)»$/, '$1').trim()

/**
 * One round folded in. `round` 1 starts afresh. A must-fix point on a part in
 * `userParts` (written by the user's own hand) goes to them as a suggestion. `loop` is the round of the
 * review ↔ fix loop running by itself (it starts again when the user writes,
 * the batch does not): from its round 3 a new major is only a suggestion —
 * only a new blocker keeps the loop going.
 */
export function foldRound(prev: DocFindings | null, round: number, out: ReviewResult, previous: Array<{ id: string; status: string; note: string }>, loop = round, userParts: string[] = [], limit = Infinity): { state: DocFindings; fixed: number; added: number } {
  const fresh = round <= 1 || !prev
  const items = fresh ? [] : prev.items.map((x) => ({ ...x }))
  const start = fresh ? round : prev.start ?? round
  // The batch's last allowed round (or past it): the points still open are the user's to decide.
  const closing = round - start + 1 >= limit
  let fixed = 0
  for (const p of previous) {
    const it = items.find((x) => x.id === p.id)
    if (!it || it.status === 'fixed' || it.status === 'minor' || it.status === 'ask') continue
    it.note = String(p.note ?? '').trim()
    if (p.status === 'fixed' || p.status === 'dropped') {
      it.status = p.status === 'fixed' ? 'fixed' : 'minor'
      fixed++
    } else if (p.status === 'partial') it.status = 'partial'
  }
  let n = items.length
  let added = 0
  for (const f of out.findings) {
    const must = f.severity === 'blocker' || (f.severity === 'major' && loop < 3)
    const part = partOf(f.file)
    const theirs = must && ((Boolean(part) && userParts.includes(part)) || closing)
    items.push({ id: `R${++n}`, round, severity: f.severity === 'major' && !must ? 'minor' : f.severity, title: f.title, comment: f.comment, status: theirs ? 'ask' : must ? 'open' : 'minor', note: '', ...(part ? { part } : {}) })
    if (must && !theirs) added++
  }
  if (closing)
    for (const it of items)
      if (it.status === 'open' || it.status === 'partial') {
        it.status = 'ask'
        it.note = [it.note, `Chốt sau ${limit} vòng — bạn quyết.`].filter(Boolean).join(' ')
      }
  return { state: { items, round, start, ...(closing ? { closed: true } : {}) }, fixed, added }
}

/** The open points as a review result (what the fix turn and the page count). */
export function asReview(state: DocFindings, summary: string): ReviewResult {
  const open = state.items.filter(isBlocking)
  return {
    verdict: open.length ? 'fix' : 'ok',
    summary,
    findings: [
      ...open.map((x) => ({ severity: x.severity, file: '', line: 0, title: `${x.id} · ${x.title}`, comment: `${x.comment}${x.note ? `\n(Vòng này: ${x.note})` : ''}` })),
      ...state.items.filter((x) => x.status === 'minor' && x.round === Math.max(...state.items.map((y) => y.round))).map((x) => ({ severity: 'minor' as const, file: '', line: 0, title: `${x.id} · ${x.title}`, comment: x.comment })),
    ],
  }
}
