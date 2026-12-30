/** The part of a CI job's log that says why it failed: what an agent needs, not the thousands of lines before it. */

const FAIL = /\bpanicked at\b|^\s*(FAIL|SIGABRT|TIMEOUT)\b|^error(\[E\d+\])?:|: error:|##\[error\]|^\s*Summary \[|test result: FAILED|✖|\*\* (BUILD|TEST) FAILED \*\*/

export function ciExcerpt(log: string, cap = 12_000): string {
  const lines = log
    .replace(/\u001b\[[0-9;]*m/g, '')
    .split('\n')
    // `gh run view --log` puts «job<TAB>step<TAB>» first; the API's own log starts at the time.
    .map((l) => l.replace(/\r$/, '').replace(/^(?:[^\t]*\t[^\t]*\t)?\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, ''))
  const keep = new Set<number>()
  lines.forEach((l, i) => {
    if (FAIL.test(l)) for (let k = i - 2; k <= i + 8; k++) if (lines[k]?.trim() && !/^\s*PASS\b/.test(lines[k]!)) keep.add(k)
  })
  if (!keep.size) return lines.filter((l) => l.trim()).slice(-80).join('\n').slice(-cap)
  const out: string[] = []
  // A retried test prints the same block each time: once is enough.
  const seen = new Set<string>()
  let last = -1
  for (const i of [...keep].sort((a, b) => a - b)) {
    const l = lines[i]!.slice(0, 500)
    const kind = l.replace(/\d+/g, '#').trim()
    if (kind.length > 12 && seen.has(kind)) continue
    seen.add(kind)
    if (last >= 0 && i > last + 1) out.push('…')
    out.push(l)
    last = i
  }
  const text = out.join('\n')
  // The first failure and the end (the summary) are what matter.
  return text.length <= cap ? text : `${text.slice(0, Math.floor(cap * 0.7))}\n…\n${text.slice(-Math.floor(cap * 0.3))}`
}

export interface CiState {
  state: 'ok' | 'fail' | 'run'
  /** Jobs that failed, with where to read them. */
  failed: Array<{ id: number; name: string; url: string }>
  sha: string
}

/** A commit's check runs as one state: a job already failed counts at once, whatever still runs. Null = no CI on it. */
export function ciStateOf(sha: string, runs: Array<{ id: number; name: string; status: string; conclusion: string | null; html_url: string }>): CiState | null {
  if (!runs.length) return null
  const failed = runs.filter((r) => ['failure', 'timed_out', 'startup_failure'].includes(r.conclusion ?? '')).map((r) => ({ id: r.id, name: r.name, url: r.html_url }))
  return { sha, failed, state: failed.length ? 'fail' : runs.some((r) => r.status !== 'completed') ? 'run' : 'ok' }
}
