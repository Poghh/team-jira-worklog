/**
 * A merge's combined diff (`git diff` during a merge, `git show --cc` of a merge commit) read line by line as where
 * each line of the result came from: kept from the work's branch, kept from the environment, written new while
 * resolving, or dropped from one side. Column 1 compares with the first parent (HEAD: the work's branch), column 2
 * with the second (the environment merged in). A plain two-way diff reads as new / dropped. Pure.
 */

export type MergeLineKind = 'ctx' | 'work' | 'env' | 'new' | 'dropWork' | 'dropEnv' | 'dropBoth'

export interface MergeLine {
  kind: MergeLineKind
  text: string
  /** Line number in the result (null for dropped lines). */
  n: number | null
}

export interface MergeHunk {
  /** First and last line of the result the hunk covers. */
  from: number
  to: number
  /** The code around (function / class) git names in the hunk header. */
  scope: string
  lines: MergeLine[]
}

export interface MergeDiff {
  combined: boolean
  hunks: MergeHunk[]
  counts: Record<MergeLineKind, number>
  /** git says the file is binary. */
  binary: boolean
}

const zero = (): Record<MergeLineKind, number> => ({ ctx: 0, work: 0, env: 0, new: 0, dropWork: 0, dropEnv: 0, dropBoth: 0 })

function kindOf(head: string, combined: boolean): MergeLineKind {
  if (!combined) return head === '+' ? 'new' : head === '-' ? 'dropBoth' : 'ctx'
  const [a, b] = [head[0], head[1]]
  if (a === '+' && b === '+') return 'new'
  if (a === ' ' && b === '+') return 'work'
  if (a === '+' && b === ' ') return 'env'
  if (a === '-' && b === '-') return 'dropBoth'
  if (a === '-') return 'dropWork'
  if (b === '-') return 'dropEnv'
  return 'ctx'
}

export function parseMergeDiff(text: string): MergeDiff {
  const out: MergeDiff = { combined: /^diff --cc /m.test(text) || /^@@@ /m.test(text), hunks: [], counts: zero(), binary: /^Binary files /m.test(text) }
  const width = out.combined ? 2 : 1
  let hunk: MergeHunk | null = null
  let n = 0
  for (const l of text.split('\n')) {
    const h = /^@@@? (?:-\d+(?:,\d+)? )+\+(\d+)(?:,(\d+))? @@@?\s?(.*)$/.exec(l)
    if (h) {
      n = Number(h[1])
      hunk = { from: n, to: n + Math.max(0, Number(h[2] ?? 1) - 1), scope: h[3].trim(), lines: [] }
      out.hunks.push(hunk)
      continue
    }
    if (!hunk || l.startsWith('\\')) continue
    if (l.length < width && l !== '') continue
    const kind = kindOf(l.slice(0, width).padEnd(width, ' '), out.combined)
    const dropped = kind === 'dropWork' || kind === 'dropEnv' || kind === 'dropBoth'
    hunk.lines.push({ kind, text: l.slice(width), n: dropped ? null : n })
    if (!dropped) n++
    out.counts[kind]++
  }
  // A trailing empty line split off the text is not part of the last hunk.
  const last = out.hunks.at(-1)
  if (last && last.lines.at(-1)?.text === '' && last.lines.at(-1)?.kind === 'ctx' && text.endsWith('\n')) {
    last.lines.pop()
    out.counts.ctx--
  }
  return out
}

/**
 * What resolving really did in a file: lines written / dropped, not counting blank lines, lines only moved (the
 * same text dropped in one place and present in another — a sorted list), nor lines of the common base `base` one
 * side changed or removed and the result followed (`followed`: the normal way a conflict is settled).
 */
export function resolveCounts(d: MergeDiff, base = '', sides = ''): { work: number; env: number; written: number; dropped: number; moved: number; followed: number } {
  const key = (t: string) => t.trim()
  const lines = d.hunks.flatMap((h) => h.lines).filter((l) => key(l.text))
  const isDrop = (k: MergeLineKind) => k === 'dropWork' || k === 'dropEnv' || k === 'dropBoth'
  const kept = new Map<string, number>()
  for (const l of lines) if (!isDrop(l.kind)) kept.set(key(l.text), (kept.get(key(l.text)) ?? 0) + 1)
  // Lines the common base had: one side changed / removed them, the result took that change — not dropped by the resolve.
  const inBase = new Map<string, number>()
  for (const t of base.split('\n')) if (key(t)) inBase.set(key(t), (inBase.get(key(t)) ?? 0) + 1)
  let moved = 0
  let drops = 0
  let followed = 0
  for (const l of lines.filter((x) => isDrop(x.kind))) {
    const k = key(l.text)
    if ((kept.get(k) ?? 0) > 0) {
      kept.set(k, kept.get(k)! - 1)
      moved++
    } else if ((inBase.get(k) ?? 0) > 0) {
      inBase.set(k, inBase.get(k)! - 1)
      followed++
    } else {
      drops++
    }
  }
  // A line "written" whose text a side had (dropped here, moved there) is a move too.
  const dropText = new Map<string, number>()
  for (const l of lines.filter((x) => isDrop(x.kind))) dropText.set(key(l.text), (dropText.get(key(l.text)) ?? 0) + 1)
  // …and so is a line either side has elsewhere in the file (`sides`: both sides whole), copied to its new place.
  const onSide = new Set(sides.split('\n').map(key).filter(Boolean))
  let written = 0
  for (const l of lines.filter((x) => x.kind === 'new')) {
    const k = key(l.text)
    if ((dropText.get(k) ?? 0) > 0) dropText.set(k, dropText.get(k)! - 1)
    else if (onSide.has(k)) moved++
    else written++
  }
  return { work: lines.filter((l) => l.kind === 'work').length, env: lines.filter((l) => l.kind === 'env').length, written, dropped: drops, moved, followed }
}
