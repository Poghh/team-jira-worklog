/**
 * Conflict markers in a file's text, as git leaves them (`<<<<<<< ours` · `=======` · `>>>>>>> theirs`, with
 * `||||||| base` in diff3 style): to show what collides before anything is merged, and to tell whether a file
 * still holds a conflict nobody settled. Pure.
 */

export interface ConflictHunk {
  /** 1-based line of the `<<<<<<<` marker. */
  line: number
  /** The hunk with a few lines around it, markers included. */
  lines: string[]
  /** Lines of the hunk left out (it was longer than shown). */
  cut: number
}

const OPEN = /^<{7}(?: |$)/
const MID = /^={7}$/
const CLOSE = /^>{7}(?: |$)/

/** Whether a conflict is still there: an opening marker with its separator and closing marker after it. */
export function hasMarkers(text: string): boolean {
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    if (!OPEN.test(lines[i])) continue
    const mid = lines.findIndex((l, j) => j > i && MID.test(l))
    if (mid > i && lines.some((l, j) => j > mid && CLOSE.test(l))) return true
  }
  return false
}

/** The conflicts of a file, each with `context` lines around it, at most `max` of them and `maxLines` lines each. */
export function hunksOf(text: string, o: { context?: number; max?: number; maxLines?: number } = {}): { hunks: ConflictHunk[]; total: number } {
  const context = o.context ?? 3
  const max = o.max ?? 5
  const maxLines = o.maxLines ?? 40
  const lines = text.split('\n')
  const hunks: ConflictHunk[] = []
  let total = 0
  for (let i = 0; i < lines.length; i++) {
    if (!OPEN.test(lines[i])) continue
    const end = lines.findIndex((l, j) => j > i && CLOSE.test(l))
    if (end < 0) break
    total++
    if (hunks.length < max) {
      const from = Math.max(0, i - context)
      const to = Math.min(lines.length, end + 1 + context)
      const all = lines.slice(from, to)
      hunks.push({ line: i + 1, lines: all.slice(0, maxLines), cut: Math.max(0, all.length - maxLines) })
    }
    i = end
  }
  return { hunks, total }
}
