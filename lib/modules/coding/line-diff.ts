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

/** One place two versions differ, line by line: the lines it had (`old`), the lines it has now (`now`). */
export interface Hunk {
  old: string[]
  now: string[]
}

/** The places `after` differs from `before` (runs of changed lines), in order. */
export function hunks(before: string, after: string): Hunk[] {
  const a = before.split('\n')
  const b = after.split('\n')
  const out: Hunk[] = []
  let cur: Hunk | null = null
  walk(a, b, lcsTable(a, b), (k, t) => {
    if (k === ' ') {
      cur = null
      return
    }
    if (!cur) out.push((cur = { old: [], now: [] }))
    ;(k === '-' ? cur.old : cur.now).push(t)
  })
  // Blank-line-only changes are spacing, not an edit to show.
  return out.filter((h) => [...h.old, ...h.now].some((l) => l.trim()))
}
/** `after` with the places numbered in `ids` (as `hunks` lists them) put back as they were in `before`. */
export function revertHunks(before: string, after: string, ids: number[]): string {
  const want = new Set(ids)
  const a = before.split('\n')
  const b = after.split('\n')
  const out: string[] = []
  let n = -1
  let run: Hunk | null = null
  const flush = () => {
    if (!run) return
    // Same numbering as hunks(): runs of blank lines only are not counted.
    const real = [...run.old, ...run.now].some((l) => l.trim())
    if (real) n++
    out.push(...(real && want.has(n) ? run.old : run.now))
    run = null
  }
  walk(a, b, lcsTable(a, b), (k, t) => {
    if (k === ' ') {
      flush()
      out.push(t)
      return
    }
    if (!run) run = { old: [], now: [] }
    ;(k === '-' ? run.old : run.now).push(t)
  })
  flush()
  return out.join('\n')
}

export const revertHunk = (before: string, after: string, i: number) => revertHunks(before, after, [i])

/**
 * The text as it reads now, cut where it changed — for showing the changes in place (like an editor's
 * inline diff). A table with a changed row is one place (with its unchanged rows) so it still draws as a
 * table; `ids` are the `hunks` numbers inside.
 */
export type Segment = { k: 'same'; lines: string[] } | { k: 'hunk'; ids: number[]; old: string[]; now: string[] }

export function segments(before: string, after: string): Segment[] {
  const a = before.split('\n')
  const b = after.split('\n')
  const raw: Array<{ k: DiffMark; t: string }> = []
  walk(a, b, lcsTable(a, b), (k, t) => raw.push({ k, t }))
  // Number the real places; a run of blank lines only is spacing: read as it is now.
  const flat: Array<{ k: DiffMark; t: string; id: number }> = []
  let n = -1
  for (let i = 0; i < raw.length; ) {
    if (raw[i].k === ' ') {
      flat.push({ ...raw[i++], id: -1 })
      continue
    }
    let j = i
    while (j < raw.length && raw[j].k !== ' ') j++
    const run = raw.slice(i, j)
    if (run.some((x) => x.t.trim())) {
      n++
      for (const x of run) flat.push({ ...x, id: n })
    } else for (const x of run) if (x.k === '+') flat.push({ k: ' ', t: x.t, id: -1 })
    i = j
  }
  const out: Segment[] = []
  const same = (lines: string[]) => {
    const last = out[out.length - 1]
    if (last?.k === 'same') last.lines.push(...lines)
    else out.push({ k: 'same', lines: [...lines] })
  }
  const isRow = (t: string) => /^\s*\|/.test(t)
  for (let i = 0; i < flat.length; ) {
    let j = i + 1
    if (isRow(flat[i].t)) {
      // A table reads as one block now even where removed text (notes, an old header) sat between its rows.
      for (;;) {
        while (j < flat.length && isRow(flat[j].t)) j++
        let k = j
        while (k < flat.length && flat[k].k === '-' && !isRow(flat[k].t)) k++
        if (k === j || k >= flat.length || !isRow(flat[k].t)) break
        j = k
      }
    } else if (flat[i].k === ' ') {
      while (j < flat.length && flat[j].k === ' ' && !isRow(flat[j].t)) j++
    } else {
      while (j < flat.length && flat[j].id === flat[i].id && !isRow(flat[j].t)) j++
    }
    const g = flat.slice(i, j)
    if (g.every((x) => x.k === ' ')) same(g.map((x) => x.t))
    else out.push({ k: 'hunk', ids: [...new Set(g.filter((x) => x.id >= 0).map((x) => x.id))], old: g.filter((x) => x.k !== '+').map((x) => x.t), now: g.filter((x) => x.k !== '-').map((x) => x.t) })
    i = j
  }
  return out
}
