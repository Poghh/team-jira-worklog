/*
 * What is still to do on the task's PR review, from three sides: the threads on GitHub, the Code review points still
 * open, and what the task's agent already said about each (`replies` of its result). Pure.
 */

export type ReplyAction = 'fixed' | 'wontfix' | 'question'

export interface PrLeft {
  /** Unresolved threads already answered on GitHub: only «Resolve» is left there. */
  answered: number
  /** Unresolved threads the agent handled, whose answer is not on GitHub yet. */
  drafted: number
  /** Unresolved threads nobody handled. */
  fresh: number
  /** Open Code review points the agent has not looked at / has. */
  freshFindings: number
  handledFindings: number
}

/** The agent's verdict on a Code review point: known by -id, or by its GitHub comment once posted. */
export function findingAction(x: { id: number; ghCommentId: number | null }, said: Map<number, ReplyAction>): ReplyAction | '' {
  return said.get(-x.id) ?? (x.ghCommentId ? said.get(x.ghCommentId) : undefined) ?? ''
}

export function prLeft(threads: Array<{ commentId: number; answered: boolean }>, findings: Array<{ id: number; ghCommentId: number | null }>, said: Map<number, ReplyAction>): PrLeft {
  const open = threads.filter((th) => !th.answered)
  const drafted = open.filter((th) => said.has(th.commentId)).length
  const handledFindings = findings.filter((x) => findingAction(x, said)).length
  return { answered: threads.length - open.length, drafted, fresh: open.length - drafted, freshFindings: findings.length - handledFindings, handledFindings }
}
