/*
 * What the agent said must change in the documents (`docChange` of its replies) and the user has not settled yet:
 * neither held, made a change request, nor skipped. Pure.
 */

/** `docCrs` id of a suggestion the user skipped. */
export const DOC_SKIPPED = 'SKIP'

export interface DocAsk {
  /** The agent message it came with; `msg:<id>` is its key in the task's `docCrs`. */
  id: number
  at: number
  text: string
  /** The agent says it changes the direction: the code has to stop for it. */
  global?: boolean
}

/** Oldest first. The same text said again counts once (its newest message), and is settled with it. */
export function openDocAsks(turns: Array<{ id: number; role: string; state: string; createdAt: number; result?: { docChange?: string; docScope?: string } | null }>, docCrs: Record<string, unknown>): DocAsk[] {
  const seen = new Set<string>()
  const out: DocAsk[] = []
  for (const m of [...turns].sort((a, b) => b.id - a.id)) {
    const text = m.role === 'agent' && m.state === 'done' ? (m.result?.docChange ?? '').trim() : ''
    if (!text || seen.has(text)) continue
    seen.add(text)
    if (!docCrs[`msg:${m.id}`]) out.push({ id: m.id, at: m.createdAt, text, ...(m.result?.docScope === 'global' ? { global: true } : {}) })
  }
  return out.reverse()
}
