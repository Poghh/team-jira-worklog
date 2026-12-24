/*
 * The code phase and the documents (the user's rule): what only has to be written down is held and written in one go
 * when the code is done; what changes the direction stops the code (code-stop.ts). Pure.
 */

export const isCoding = (t: { mode: string; uiMockup: boolean | number | null }) => t.mode === 'code' && !t.uiMockup

/** Code tasks not done yet (no PR up). `started`: any code task has begun. */
export function codeLeftOf(tasks: Array<{ mode: string; uiMockup: boolean | number | null; state: string; jiraKey: string; title: string }>): { started: boolean; left: string[] } {
  const code = tasks.filter(isCoding)
  return { started: code.some((t) => t.state !== 'new'), left: code.filter((t) => t.state !== 'pr' && t.state !== 'merged').map((t) => t.jiraKey || t.title) }
}

/** A code task has followed every change of a batch already: its own agent raised it, or a later turn / review ran with it in hand. */
export function followedAll(held: Array<{ member: string; taskId: number; at: string }>, me: string, taskId: number, lastTurnAt: number): boolean {
  return held.length > 0 && held.every((h) => (h.member === me && h.taskId === taskId) || lastTurnAt * 1000 >= Date.parse(h.at))
}

/** Documents of a stopped code phase: the analysis and the description / TDD of each repo with code still to do. */
export function stopKeys(tasks: Array<{ mode: string; uiMockup: boolean | number | null; state: string; repoId: string }>): string[] {
  const repos = new Set(tasks.filter((t) => isCoding(t) && t.state !== 'merged').map((t) => t.repoId))
  return ['analysis', ...[...repos].flatMap((r) => [`spec:${r}`, `tdd:${r}`])]
}
