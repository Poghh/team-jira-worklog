/**
 * Where each part of a document stands in its review, kept in ONE place: the task's `basis.parts`, by part title.
 *
 * - `base`: the text the part is read against. Set when the user asks the reviewer about the part ("Góp ý phần
 *   này" — like `git add`), when they approve it ("Duyệt"), or to the text it had when the app first tracked it.
 *   What changed shows from here, always; "Hoàn tác" puts it back.
 * - `ownChange`: the part changed since the base by the user's own hand or at a NEW ask of theirs — not by fixes of
 *   the reviewer's points, an undo, the agent's own loop or the app's retries. "Góp ý phần này" makes sense again.
 * - `points`: what happened to each reviewer point of this part, written when it happened: the agent fixed it in a
 *   turn (with the parts that turn changed), the user resolved or reopened it, the reviewer graded it again.
 *
 * Pure: the server writes it at each event, the page and the tests read it the same way.
 */

import { docHash } from './doc-storage'
import { fixIdsOf, isPointAsk } from './point-talks'
import { impactAsked } from './sections'

export interface PartBase {
  body: string
  hash: string
  /** Unix seconds. */
  at: number
  /** stage = "Góp ý phần này" · approve = "Duyệt" · init = the text when the app first tracked the part. */
  why: 'stage' | 'approve' | 'init'
}

/** A reviewer point's status as the app recorded it (the reviewer's own word is in `basis.rv`). */
export interface PointMark {
  /** fixed = the agent dealt with it in a turn · resolved = the user did ("Đã giải quyết") · open = to deal with again. */
  status: 'fixed' | 'resolved' | 'open'
  at: number
  /** Fixed: the parts the turn changed — "Xem chỗ sửa" goes there. Empty: the turn changed no text. */
  parts?: string[]
  /** Resolved with "Bỏ qua": the user judged it not worth changing (nothing was done). */
  skip?: boolean
}

export interface PartState {
  base: PartBase
  ownChange: boolean
  /** Who changed it last since the base: the user's hand, the agent at an ask of theirs, or the agent's own loop. */
  by?: 'hand' | 'request' | 'ai'
  /** Changed by the agent while it answered about these other parts. */
  along?: string[]
  /** Changed last by a change request (its id, "CR-02"): new code merged from master, a changed requirement. */
  cr?: string
  points: Record<string, PointMark>
}

export type PartStates = Record<string, PartState>

export type PartEvent =
  | { type: 'stage'; body: string; at: number }
  | { type: 'approve'; body: string; at: number }
  | { type: 'handEdit'; body: string; at: number }
  /**
   * The agent changed the part at a new ask (on this part, the whole document, or — `along` — another part).
   * `own`: the user's own words typed in this part's box — the only ask that calls for "Góp ý phần này" (default: not a CR).
   */
  | { type: 'agentOnRequest'; body: string; at: number; along?: string[]; cr?: string; own?: boolean }
  /**
   * A turn about the reviewer's points: `body` when it changed this part (not a change of the user's own);
   * `ids` the points of this part it was asked to fix; `settled` the ones the agent said it dealt with (undefined:
   * it said none — then a fix asked for counts as done once the turn changed any text, `parts`).
   */
  | { type: 'agentOnPoints'; at: number; body?: string; ids: string[]; settled?: string[]; parts: string[] }
  /** The agent's own work (its review-and-fix loop, a changed input, a check of hand edits). */
  | { type: 'agentOwn'; body: string; at: number }
  /** The text put back to the base. */
  | { type: 'undo'; at: number }
  /** Some places put back to the base (like `git checkout -p`): who changed the rest stays as it was. */
  | { type: 'discard'; body: string; at: number }
  | { type: 'resolvePoint'; id: string; at: number; skip?: boolean }
  | { type: 'reopenPoint'; id: string; at: number }
  /** "Review & xác nhận" came back clean on the whole document: every change so far has been read — no part asks for its own review. */
  | { type: 'confirmed'; at: number }
  /** The reviewer graded a point again: fixed / dropped is its word (in `basis.rv`); partial / not fixed reopens it. */
  | { type: 'reviewed'; id: string; verdict: string; at: number }

const hashOf = (body: string) => docHash(body.trim())

export const baseOf = (body: string, at: number, why: PartBase['why']): PartBase => ({ body: body.trim(), hash: hashOf(body), at, why })

export const initState = (body: string, at: number, why: PartBase['why'] = 'init'): PartState => ({ base: baseOf(body, at, why), ownChange: false, points: {} })

/** The part's text is now `body`: back to the base clears who changed it; else the last change and whose it is. */
function changedTo(s: PartState, body: string, by: NonNullable<PartState['by']>, own: boolean, along?: string[], cr?: string): PartState {
  if (hashOf(body) === s.base.hash) return { base: s.base, ownChange: false, points: s.points }
  return { base: s.base, ownChange: own || s.ownChange, by, ...(along?.length ? { along: [...along] } : {}), ...(cr ? { cr } : {}), points: s.points }
}

const keep = (m: PointMark | undefined) => m?.status === 'resolved'

export function next(s: PartState, e: PartEvent): PartState {
  switch (e.type) {
    case 'stage':
    case 'approve':
      return { base: baseOf(e.body, e.at, e.type), ownChange: false, points: s.points }
    case 'handEdit':
      return changedTo(s, e.body, 'hand', true)
    case 'agentOnRequest':
      // A change request ("[CR-04] …") was settled where it was made, and the whole document is reviewed after it:
      // shown as changed (by the CR), not this part's own wording to review again.
      return changedTo(s, e.body, 'request', e.own ?? !e.cr, e.along, e.cr)
    case 'agentOwn':
      return changedTo(s, e.body, 'ai', false)
    case 'confirmed':
      // The diff against the base stays (who changed what); only the call to review this part again goes.
      return { ...s, ownChange: false }
    case 'agentOnPoints': {
      const t = e.body === undefined ? s : changedTo(s, e.body, 'request', false)
      const closed = e.settled ?? (e.parts.length ? e.ids : [])
      const points = { ...t.points }
      // The user's own "Đã giải quyết" stays theirs.
      for (const id of closed) if (!keep(points[id])) points[id] = { status: 'fixed', at: e.at, parts: [...e.parts] }
      // Asked for and not dealt with: open, whatever an older turn said.
      for (const id of e.ids) if (!closed.includes(id) && !keep(points[id])) points[id] = { status: 'open', at: e.at }
      return { ...t, points }
    }
    case 'undo':
      return { base: s.base, ownChange: false, points: s.points }
    case 'discard':
      return changedTo(s, e.body, s.by ?? 'hand', false, s.along)
    case 'resolvePoint':
      return { ...s, points: { ...s.points, [e.id]: { status: 'resolved', at: e.at, ...(e.skip ? { skip: true } : {}) } } }
    case 'reopenPoint':
      return { ...s, points: { ...s.points, [e.id]: { status: 'open', at: e.at } } }
    case 'reviewed': {
      const m = s.points[e.id]
      if (keep(m)) return s
      const points = { ...s.points }
      if (e.verdict === 'partial' || e.verdict === 'not_fixed') points[e.id] = { status: 'open', at: e.at }
      // Fixed / dropped: an "open" kept from before gives way to the reviewer's word (basis.rv); an agent's fix stays shown as fixed.
      else if (m?.status === 'open') delete points[e.id]
      else return s
      return { ...s, points }
    }
  }
}

/** One event on one part. A part not tracked yet starts from `current` (its text before the event). */
export function apply(states: PartStates, title: string, e: PartEvent, current?: string): PartStates {
  const s = states[title] ?? (e.type === 'stage' || e.type === 'approve' ? initState(e.body, e.at) : current !== undefined ? initState(current, e.at) : null)
  return s ? { ...states, [title]: next(s, e) } : states
}

/** "Hoàn tác": the part back to its base — and every fix made since that changed this part is to do again. */
export function undoPart(states: PartStates, title: string, at: number): { states: PartStates; reopened: string[] } {
  const s = states[title]
  if (!s) return { states, reopened: [] }
  const out: PartStates = { ...states, [title]: next(s, { type: 'undo', at }) }
  const reopened: string[] = []
  for (const [t, st] of Object.entries(out)) {
    const ids = Object.entries(st.points)
      .filter(([, m]) => m.status === 'fixed' && m.at >= s.base.at && (m.parts ?? []).includes(title))
      .map(([id]) => id)
    if (!ids.length) continue
    out[t] = ids.reduce((x, id) => next(x, { type: 'reopenPoint', id, at }), st)
    reopened.push(...ids)
  }
  return { states: out, reopened }
}

/** A new review batch (the document written again as a whole): its points start again at R1, old marks mean nothing. */
export function freshBatch(states: PartStates): PartStates {
  return Object.fromEntries(Object.entries(states).map(([t, s]) => [t, { ...s, points: {} }]))
}

/* ── what the page shows ────────────────────────────────────────────── */

/** "Góp ý phần này" again: the part changed since its base by the user's hand, or at an ask they typed in this part's box. */
export const needsReview = (s: PartState | undefined) => Boolean(s?.ownChange)

/** A reviewer point as it stands: the app's record first, then the reviewer's word. */
export function pointStatus(item: { id: string; status: string }, s: PartState | undefined): 'fixed' | 'resolved' | 'open' {
  const m = s?.points[item.id]
  if (m) return m.status
  return item.status === 'fixed' || item.status === 'resolved' ? item.status : 'open'
}

/** The points not dealt with yet (minor ones included): approving the part waits for none to be left. */
export const pointsLeft = <P extends { id: string; status: string }>(items: P[], s: PartState | undefined): P[] => items.filter((x) => pointStatus(x, s) === 'open')

export const canApprove = (s: PartState | undefined, items: Array<{ id: string; status: string }>) => pointsLeft(items, s).length === 0

/* ── the turns that change parts ─────────────────────────────────────── */

/**
 * What a user message asks the agent: a new change (`request`: feedback on a part, a chat message, a change
 * request, a sweep of a rule), a fix of / a talk about the reviewer's points, nothing of the user's own (an undo
 * note, the agent's review-and-fix loop, a changed input, the check of hand edits), or the app's retry of the
 * turn before (it carries on from the ask it retries).
 */
export function askKind(text: string): 'request' | 'points' | 'none' | 'retry' {
  if (/^\[Gửi lại (chỗ sửa|đủ phần)\]/.test(text)) return 'retry'
  // runner REVIEW_FIX_TAG, CHAIN_TAG, MANUAL_TAG, REVIEW_MARK, the Mockup step's "[Mockup chốt]", doc-review's "[Code review — vòng N]" (the published page's review); actions UNDO_TAG; impact fixes.
  // App-made asks: a change they bring (pictures put in) is not the user's own wording to review again.
  if (/^(\[Hoàn tác\]|\[Sửa theo review\]|\[Đầu vào đổi\]|\[Người dùng tự sửa\]|\[\[tự review\]\]|\[Mockup chốt\]|\[Code review — vòng \d+\])/.test(text)) return 'none'
  // "Nhờ AI sửa" on an impact warning: the part follows another one's change — not the user's own wording either.
  if (impactAsked(text)) return 'none'
  return isPointAsk(text) ? 'points' : 'request'
}

/** What an app retry carries on from: the kind of the last real ask (texts in order, the latest last). */
export function lastAskKind(texts: string[]): 'request' | 'points' | 'none' {
  for (let i = texts.length - 1; i >= 0; i--) {
    const k = askKind(texts[i]!)
    if (k !== 'retry') return k
  }
  return 'none'
}

export interface TurnInput {
  /** When the turn started (a part it changes that was not tracked yet starts from its text then). */
  from: number
  /** When it ended. */
  at: number
  /** The user messages it answered: on a part (`title`), or a chat message. */
  asks: Array<{ title?: string; text: string }>
  /** For an app retry: the kind of the ask it retries (lastAskKind). */
  inherit?: 'request' | 'points' | 'none'
  /** The parts before and after the turn: title → text. */
  before: Record<string, string>
  after: Record<string, string>
  /** The reviewer points the agent said it dealt with. */
  settled: string[]
}

/**
 * A finished agent turn: each part it changed gets the event its asks make it (a new ask of the user's → their own
 * change; a fix of the reviewer's points → not, except parts it changed beyond the asked ones; anything else → the
 * agent's own), and the points it dealt with are marked on their own part (`partOfPoint`), with the parts it changed.
 * The first write of a document (no part before) tracks nothing: there is nothing to compare with.
 */
export function applyTurn(states: PartStates, t: TurnInput, partOfPoint: (id: string) => string | undefined): PartStates {
  if (!Object.keys(t.before).length) return states
  const changed = Object.keys(t.after).filter((x) => t.before[x] === undefined || t.before[x]!.trim() !== t.after[x]!.trim())
  const requested = new Set<string>()
  // Parts asked about by a change request ("[CR-02] …"): the change came from it, not from the user's own ask.
  const crOf = new Map<string, string>()
  const pointed = new Set<string>()
  // Parts the user wrote an ask of their own in (typed in the part's box, not a tagged app message): the only change
  // that calls for "Góp ý phần này" besides a hand edit. The chat, CRs, mockups, reviews, impact fixes… do not.
  const own = new Set<string>()
  let chat = false
  const fixAsked: Array<{ id: string; title?: string }> = []
  for (const a of t.asks) {
    const k0 = askKind(a.text)
    const k = k0 === 'retry' ? (t.inherit ?? 'none') : k0
    if (k === 'request') {
      const cr = /\[(CR-\d+)\]/.exec(a.text)?.[1]
      // A CR only when every ask on that part in this turn is one (an ask of the user's own along with it is theirs).
      if (a.title && cr && !(requested.has(a.title) && !crOf.has(a.title))) crOf.set(a.title, cr)
      else if (a.title) crOf.delete(a.title)
      if (a.title) requested.add(a.title)
      else chat = true
      // An app retry carries on the ask it retries (that one was the user's when the kind it inherits is a request).
      if (a.title && (k0 === 'retry' || !/^\[[^\]\n]+\]/.test(a.text))) own.add(a.title)
    } else if (k === 'points') {
      if (a.title) pointed.add(a.title)
      for (const id of fixIdsOf(a.text)) fixAsked.push({ id, title: a.title })
    }
  }
  let out = states
  for (const title of changed) {
    const body = t.after[title]!
    const was = t.before[title] ?? ''
    const e: PartEvent =
      chat || requested.has(title)
        ? { type: 'agentOnRequest', body, at: t.at, own: own.has(title) && !crOf.has(title), ...(crOf.has(title) ? { cr: crOf.get(title) } : {}) }
        : pointed.has(title)
          ? { type: 'agentOnPoints', body, at: t.at, ids: [], settled: [], parts: [] }
          : requested.size || pointed.size
            ? // Changed beyond the parts asked about (a point fixed where it is felt, a part following the one asked):
              // shown as changed (the diff, "along"), not the user's own words — no "Góp ý phần này" for it.
              { type: 'agentOnRequest', body, at: t.at, own: false, along: [...new Set([...requested, ...pointed])] }
            : { type: 'agentOwn', body, at: t.at }
    if (!out[title]) out = { ...out, [title]: initState(was, t.from) }
    out = apply(out, title, e)
  }
  // The points dealt with, each on its own part (a fix asked for without a known part: the part it was asked on).
  const reported = t.settled.length > 0
  const per = new Map<string, { ids: string[]; settled: string[] }>()
  const of = (title: string) => per.get(title) ?? (per.set(title, { ids: [], settled: [] }), per.get(title)!)
  for (const f of fixAsked) {
    const title = partOfPoint(f.id) ?? f.title
    if (title && !of(title).ids.includes(f.id)) of(title).ids.push(f.id)
  }
  for (const id of t.settled) {
    const title = partOfPoint(id)
    if (title && !of(title).settled.includes(id)) of(title).settled.push(id)
  }
  for (const [title, p] of per) out = apply(out, title, { type: 'agentOnPoints', at: t.at, ids: p.ids, settled: reported ? p.settled : undefined, parts: changed }, t.after[title] ?? t.before[title])
  return out
}

/**
 * The parts tracked for the first time on a document reviewed before this state existed: the staged text ("Góp ý
 * phần này" pressed) is the base, else the text as it reads now — no diff until a new change. `fixed`: the points
 * an earlier turn fixed by the old reading (a fix asked for it answered by a turn that rewrote the part).
 */
export function migrate(
  parts: Array<{ title: string; body: string }>,
  o: {
    at: number
    staged: Record<string, { body: string; hash: string; at: number }>
    /** Since `at`: whether the user's own hand or a new ask of theirs changed the part, and who changed it last. */
    since: (title: string, at: number) => { own: boolean; by?: PartState['by'] }
    fixed: Record<string, Record<string, { at: number; parts: string[] }>>
  },
): PartStates {
  const out: PartStates = {}
  for (const p of parts) {
    const st = o.staged[p.title]
    let s = initState(p.body, o.at)
    if (st && st.hash !== hashOf(p.body)) {
      const c = o.since(p.title, st.at)
      s = { base: { body: st.body.trim(), hash: st.hash, at: st.at, why: 'stage' }, ownChange: c.own, ...(c.by ? { by: c.by } : {}), points: {} }
    } else if (st) s = { ...s, base: { ...s.base, at: st.at, why: 'stage' } }
    for (const [id, f] of Object.entries(o.fixed[p.title] ?? {})) s.points[id] = { status: 'fixed', at: f.at, parts: f.parts }
    out[p.title] = s
  }
  return out
}
