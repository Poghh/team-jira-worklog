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
   * ask: a point on a part the user wrote by hand — theirs to decide, the agent does not touch it ·
   * resolved: the user said it is dealt with (their way) — closed like fixed, reopened by them only
   */
  status: 'open' | 'partial' | 'fixed' | 'minor' | 'ask' | 'resolved'
  /** Before the user marked it resolved (or an agent's fix marked it fixed): where it goes back to when reopened / undone. */
  was?: 'open' | 'partial' | 'minor' | 'ask'
  /** The part it is about (the reviewer's `file` for a document), when it said. */
  part?: string
  /** The reviewer's word on it in the latest round. */
  note: string
  /** The words of the document it is about (marked on the document). */
  quote?: string
}

export interface DocFindings {
  items: DocFinding[]
  /** Reviews in this batch — rounds that added no point count too. Missing in batches stored before it was kept. */
  round?: number
  /** The round the limit counts from: 1 for a batch started under it, the first round after it came for an older one. */
  start?: number
  /** The last normal round left points open: the next fix must settle every one, the next review grades them fixed or dropped. */
  settle?: boolean
  /** The settling round is done: anything still open (rare) went to the user (`ask`), nothing blocks any more. */
  closed?: boolean
}

/** Normal self-review rounds a document's batch gets (over every press of review); then one settling round finishes it. */
export const DOC_ROUND_LIMIT = 5

/** The batch's round count (older batches: the latest round that raised a point). */
export const roundsOf = (f: DocFindings | null): number => f?.round ?? Math.max(0, ...(f?.items ?? []).map((x) => x.round))

/** The user's word on a point: dealt with (closed), or back to where it was — a fixed one too (they say it is not). */
export function resolvePoint(state: DocFindings, id: string, resolved: boolean): DocFindings | null {
  const it = state.items.find((x) => x.id === id)
  if (!it) return null
  if (resolved) {
    if (it.status === 'fixed' || it.status === 'resolved') return state
    return { ...state, items: state.items.map((x) => (x === it ? { ...x, status: 'resolved' as const, was: it.status as DocFinding['was'] } : x)) }
  }
  if (it.status !== 'resolved' && it.status !== 'fixed') return state
  return { ...state, items: state.items.map((x) => (x === it ? { ...x, status: it.was ?? 'open', was: undefined } : x)) }
}

/** Points an agent's fix had closed, open again (the fix was undone): back to where they were. The reviewer's own "fixed" stays. */
export function reopenFixed(state: DocFindings, ids: string[]): DocFindings {
  return { ...state, items: state.items.map((x) => (ids.includes(x.id) && x.status === 'fixed' && x.was ? { ...x, status: x.was, was: undefined } : x)) }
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

/** The part a document finding names (`file`: «Tên phần» or the bare name). */
export const partOf = (file: string) => file.trim().replace(/^«(.*)»$/, '$1').trim()

/**
 * One round folded in. `round` 1 starts afresh. A must-fix point on a part in
 * `userParts` (written by the user's own hand) goes to them as a suggestion. `loop` is the round of the
 * review ↔ fix loop running by itself (it starts again when the user writes,
 * the batch does not): from its round 3 a new major is only a suggestion —
 * only a new blocker keeps the loop going. `askAll` (the user's final review):
 * nothing is fixed by itself — every point still to fix goes to the user to confirm.
 */
export function foldRound(prev: DocFindings | null, round: number, out: ReviewResult, previous: Array<{ id: string; status: string; note: string }>, loop = round, userParts: string[] = [], limit = Infinity, askAll = false): { state: DocFindings; fixed: number; added: number } {
  const fresh = round <= 1 || !prev
  const items = fresh ? [] : prev.items.map((x) => ({ ...x }))
  const start = fresh ? round : prev.start ?? round
  // After the last normal round comes one settling round (the fix had to deal with every point, the reviewer grades
  // them fixed or dropped): it adds nothing to fix, and only what it still could not settle goes to the user.
  const closing = round - start + 1 >= limit + 1
  let fixed = 0
  for (const p of previous) {
    const it = items.find((x) => x.id === p.id)
    if (!it || it.status === 'fixed' || it.status === 'minor' || it.status === 'resolved') continue
    // The user's call (a hand-edited part, a settled batch): it leaves only once fixed or dropped.
    if (it.status === 'ask') {
      if (p.status !== 'fixed' && p.status !== 'dropped') continue
      it.note = String(p.note ?? '').trim()
      it.status = p.status === 'fixed' ? 'fixed' : 'minor'
      fixed++
      continue
    }
    it.note = String(p.note ?? '').trim()
    if (p.status === 'fixed' || p.status === 'dropped') {
      it.status = p.status === 'fixed' ? 'fixed' : 'minor'
      fixed++
    } else if (p.status === 'partial') it.status = 'partial'
  }
  let n = items.length
  let added = 0
  for (const f of out.findings) {
    const must = !closing && (f.severity === 'blocker' || (f.severity === 'major' && loop < 3))
    const part = partOf(f.file)
    const theirs = must && (askAll || (Boolean(part) && userParts.includes(part)))
    items.push({ id: `R${++n}`, round, severity: f.severity === 'major' && !must ? 'minor' : f.severity, title: f.title, comment: f.comment, status: theirs ? 'ask' : must ? 'open' : 'minor', note: '', ...(part ? { part } : {}), ...(f.quote ? { quote: f.quote } : {}) })
    if (must && !theirs) added++
  }
  if (closing || askAll)
    for (const it of items)
      if (it.status === 'open' || it.status === 'partial') {
        it.status = 'ask'
        it.note = [it.note, closing ? `Vòng chốt (sau ${limit} vòng) vẫn chưa xử lý được — bạn quyết.` : 'Review cuối — bạn xác nhận.'].filter(Boolean).join(' ')
      }
  // The last normal round with points still open: the next fix and review settle them.
  const settle = !closing && !askAll && round - start + 1 >= limit && items.some(isBlocking)
  return { state: { items, round, start, ...(settle ? { settle: true } : {}), ...(closing ? { closed: true } : {}) }, fixed, added }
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
