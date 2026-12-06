import type { ReviewFinding, ReviewResult } from './model'

/**
 * A document's self-review points, followed across rounds the way the Code
 * review module follows a PR's: each point has an id (R1, R2…) and a status;
 * every round says per open point fixed / partial / not fixed, then adds only
 * what earlier rounds missed. The loop ends when no blocker / major is open.
 * Kept in the task's `basis.rv`, one batch at a time (a new batch starts when
 * the user writes, like the round count).
 */
export interface DocFinding {
  id: string
  round: number
  severity: ReviewFinding['severity']
  title: string
  comment: string
  /** open: to fix · partial: fixed in part · fixed · minor: a suggestion, not blocking */
  status: 'open' | 'partial' | 'fixed' | 'minor'
  /** The reviewer's word on it in the latest round. */
  note: string
}

export interface DocFindings {
  items: DocFinding[]
}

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

/**
 * One round folded in. `round` 1 starts afresh. From round 3 a new major is
 * only a suggestion — only a new blocker keeps the loop going.
 */
export function foldRound(prev: DocFindings | null, round: number, out: ReviewResult, previous: Array<{ id: string; status: string; note: string }>): { state: DocFindings; fixed: number; added: number } {
  const items = round <= 1 || !prev ? [] : prev.items.map((x) => ({ ...x }))
  let fixed = 0
  for (const p of previous) {
    const it = items.find((x) => x.id === p.id)
    if (!it || it.status === 'fixed' || it.status === 'minor') continue
    it.note = String(p.note ?? '').trim()
    if (p.status === 'fixed' || p.status === 'dropped') {
      it.status = p.status === 'fixed' ? 'fixed' : 'minor'
      fixed++
    } else if (p.status === 'partial') it.status = 'partial'
  }
  let n = items.length
  let added = 0
  for (const f of out.findings) {
    const must = f.severity === 'blocker' || (f.severity === 'major' && round < 3)
    items.push({ id: `R${++n}`, round, severity: f.severity === 'major' && !must ? 'minor' : f.severity, title: f.title, comment: f.comment, status: must ? 'open' : 'minor', note: '' })
    if (must) added++
  }
  return { state: { items }, fixed, added }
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
