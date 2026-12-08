/**
 * What changed in a document part, line by line — and word by word inside a
 * line that was only edited. A paragraph is one long markdown line, so a word
 * changed in it would otherwise show the whole paragraph twice (struck, then
 * again), nearly identical; paired here into one line with only the changed
 * words marked.
 */

export type DiffMark = ' ' | '-' | '+'
export type DiffRow = { k: DiffMark; t: string } | { k: '~'; parts: Array<{ k: DiffMark; t: string }> }

/** Two lines this alike (shared words over all words) are the same line edited, not one removed and one added. */
const ALIKE = 0.5
/** Word tables bigger than this are not compared (two very long lines): shown as removed + added. */
const MAX_CELLS = 250_000

function lcsTable<T>(a: T[], b: T[]): number[][] {
  const dp: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  return dp
}

function walk<T>(a: T[], b: T[], dp: number[][], push: (k: DiffMark, x: T) => void) {
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      push(' ', a[i])
      i++
      j++
    } else if (dp[i + 1][j] >= dp[i][j + 1]) push('-', a[i++])
    else push('+', b[j++])
  }
  while (i < a.length) push('-', a[i++])
  while (j < b.length) push('+', b[j++])
}

/**
 * Words with the space after them (and a line's leading indent on its own):
 * spaces are not tokens of their own, or the alignment would match spaces and
 * mark an unchanged word as removed and added again.
 */
const words = (s: string) => s.match(/^\s+|\S+\s*/g) ?? []

/**
 * A word replaced by another ("truy cập " → "vào "): both end with the same
 * space, which did not change — it goes to the unchanged text after them.
 */
function tidy(parts: Array<{ k: DiffMark; t: string }>): Array<{ k: DiffMark; t: string }> {
  const out = parts.map((p) => ({ ...p }))
  for (let i = 0; i < out.length; i++) {
    if (out[i].k === ' ') continue
    let j = i
    while (j < out.length && out[j].k !== ' ') j++
    const run = out.slice(i, j)
    const del = run.filter((p) => p.k === '-').pop()
    const add = run.filter((p) => p.k === '+').pop()
    const ws = del && add ? /\s+$/.exec(del.t)?.[0] : undefined
    if (del && add && ws && add.t.endsWith(ws) && del.t.trim() && add.t.trim()) {
      del.t = del.t.slice(0, -ws.length)
      add.t = add.t.slice(0, -ws.length)
      if (out[j]?.k === ' ') out[j].t = ws + out[j].t
      else out.splice(j, 0, { k: ' ', t: ws })
    }
    i = j
  }
  return out
}

/** Word-level diff of two lines, or null when they are too different to be one line edited. */
export function wordDiff(a: string, b: string): Array<{ k: DiffMark; t: string }> | null {
  const x = words(a)
  const y = words(b)
  if (x.length * y.length > MAX_CELLS) return null
  const dp = lcsTable(x, y)
  const solid = (w: string[]) => w.filter((t) => t.trim()).length
  let shared = 0
  const parts: Array<{ k: DiffMark; t: string }> = []
  walk(x, y, dp, (k, t) => {
    if (k === ' ' && t.trim()) shared++
    const last = parts[parts.length - 1]
    if (last && last.k === k) last.t += t
    else parts.push({ k, t })
  })
  const total = solid(x) + solid(y)
  if (!total || (2 * shared) / total < ALIKE) return null
  return tidy(parts)
}

export function lineDiff(before: string, after: string): DiffRow[] {
  const a = before.split('\n')
  const b = after.split('\n')
  const flat: Array<{ k: DiffMark; t: string }> = []
  walk(a, b, lcsTable(a, b), (k, t) => flat.push({ k, t }))
  const out: DiffRow[] = []
  let i = 0
  while (i < flat.length) {
    if (flat[i].k === ' ') {
      out.push(flat[i++])
      continue
    }
    // A run of changed lines: pair each removed line with the next added line it is an edit of.
    const run: Array<{ k: DiffMark; t: string }> = []
    while (i < flat.length && flat[i].k !== ' ') run.push(flat[i++])
    const dels = run.filter((r) => r.k === '-')
    const adds = run.filter((r) => r.k === '+')
    let next = 0
    for (const d of dels) {
      let paired = false
      for (let j = next; j < adds.length; j++) {
        if (!d.t.trim() || !adds[j].t.trim()) continue
        const parts = wordDiff(d.t, adds[j].t)
        if (!parts) continue
        // Added lines before the pair stay added lines, in order.
        for (; next < j; next++) out.push(adds[next])
        out.push({ k: '~', parts })
        next = j + 1
        paired = true
        break
      }
      if (!paired) out.push(d)
    }
    for (; next < adds.length; next++) out.push(adds[next])
  }
  return out
}
