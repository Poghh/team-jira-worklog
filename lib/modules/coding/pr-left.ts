/*
 * What is still to do on the task's PR review, from three sides: the threads on GitHub, the Code review points still
 * open, and what the task's agent already said about each (`replies` of its result). Pure.
 */

/** `later`: agreed to be done, not done yet (waits on another task, or is the user's own to do). Not a refusal. */
export type ReplyAction = 'fixed' | 'wontfix' | 'later' | 'question'

/** The action of a reply as read. Before `later` existed the agent had to say `wontfix`, with «CHƯA làm» in its note. */
export function replyAction(action: unknown, note: string): ReplyAction {
  if (action === 'later' || action === 'question') return action
  if (action === 'wontfix') return /(^|[.:]\s+)CHƯA làm/.test(note.trim()) ? 'later' : 'wontfix'
  return 'fixed'
}

/** A review point about code format only: the formatter settles it (run by the user's click), not an agent. */
export const isFormatPoint = (text: string) => /swiftformat|cargo fmt/i.test(text)

export interface PrLeft {
  /** Unresolved threads already answered on GitHub: only «Resolve» is left there. */
  answered: number
  /** Unresolved threads the agent handled, whose answer is not on GitHub yet. */
  drafted: number
  /** Unresolved threads the agent only gave its suggestion on (or asked about): the user decides. */
  asked: number
  /** Unresolved threads nobody handled. */
  fresh: number
  /** Open Code review points the agent has not looked at / has. */
  freshFindings: number
  handledFindings: number
  /** Of those handled: fixed in the code, only the next round's check is left. */
  fixedFindings: number
}

/** The agent's verdict on a Code review point: known by -id, or by its GitHub comment once posted. */
export function findingAction(x: { id: number; ghCommentId: number | null }, said: Map<number, ReplyAction>): ReplyAction | '' {
  return said.get(-x.id) ?? (x.ghCommentId ? said.get(x.ghCommentId) : undefined) ?? ''
}

export function prLeft(threads: Array<{ commentId: number; answered: boolean }>, findings: Array<{ id: number; ghCommentId: number | null }>, said: Map<number, ReplyAction>): PrLeft {
  const open = threads.filter((th) => !th.answered)
  const asked = open.filter((th) => said.get(th.commentId) === 'question').length
  const drafted = open.filter((th) => said.has(th.commentId)).length - asked
  const handledFindings = findings.filter((x) => findingAction(x, said)).length
  return { answered: threads.length - open.length, drafted, asked, fresh: open.length - drafted - asked, freshFindings: findings.length - handledFindings, handledFindings, fixedFindings: findings.filter((x) => findingAction(x, said) === 'fixed').length }
}

/** The user's decision leaves the code as it is: «Không sửa», or a lettered choice that says so. */
export const keepsCode = (d: { choice: 'agent' | 'skip' | 'other'; note: string }) => d.choice === 'skip' || /^Phương án [A-H]: Không sửa/i.test(d.note.trim())

/**
 * Where a PR thread stands by who spoke last. `ours`: the accounts answering for the PR (this user, its author).
 * `doneAt` (epoch s, 0 = never): when the point was last dealt with here, by the agent's reply or the user's own hand.
 * A reviewer who writes again after that opens the point again.
 */
export function threadTurn(comments: Array<{ id: number; author: string; createdAt: string }>, ours: Set<string>, doneAt: number): { answered: boolean; reopened: boolean; lastId: number } {
  const last = comments[comments.length - 1]
  if (!last) return { answered: false, reopened: false, lastId: 0 }
  const mine = ours.has(last.author)
  const more = comments.length > 1
  return { answered: more && mine, reopened: more && !mine && doneAt > 0 && Date.parse(last.createdAt) / 1000 > doneAt, lastId: last.id }
}

/** How many times the same thing goes to the agent by itself: a turn can fail, or leave a point out. */
export const AUTO_TRIES = 3

/** `tried`: every id handed over so far, once per time. */
export const autoTryLeft = (tried: number[], id: number) => tried.filter((x) => x === id).length < AUTO_TRIES
