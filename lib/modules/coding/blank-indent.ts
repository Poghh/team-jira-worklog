import 'server-only'

import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const git = async (cwd: string, ...args: string[]) => (await run('git', args, { cwd, maxBuffer: 64 * 1024 * 1024 })).stdout

/** Source files whose blank lines may carry the scope's indent (Xcode keeps it; the team's rule forbids stripping it). */
const SOURCE = /\.(swift|m|mm|h|c|cc|cpp|kt|java)$/i
const WS_ONLY = /^[ \t]+$/m
const indentOf = (l: string) => /^[ \t]*/.exec(l)![0]

/**
 * Lines that are only spaces keep their indent in repos that write them so (Xcode): the agent's Edit / Write
 * drop trailing spaces, and the team rejects a PR that strips them. For each file the branch changed (against
 * where it left `base`, uncommitted included) in such a repo:
 * - a run of lines that differs from the base only by trailing spaces gets the base lines back, exactly;
 * - any other blank line the branch added gets the indent of its scope (the next line's, or the line above's
 *   before a closing bracket).
 * Files of a repo without the convention (none of the base's lines is only spaces) are left alone.
 * Returns the files rewritten.
 */
export async function restoreBlankIndent(worktree: string, base: string, o: { dryRun?: boolean } = {}): Promise<string[]> {
  // The feature branch may exist only on origin in the worktree.
  const mb = (await git(worktree, 'merge-base', base, 'HEAD').catch(() => git(worktree, 'merge-base', `origin/${base}`, 'HEAD')).catch(() => '')).trim()
  if (!mb) return []
  const tracked = (await git(worktree, 'diff', '--name-only', mb).catch(() => '')).split('\n')
  const fresh = (await git(worktree, 'ls-files', '--others', '--exclude-standard').catch(() => '')).split('\n')
  const files = [...new Set([...tracked, ...fresh])].filter((f) => f && SOURCE.test(f))
  const dirConvention = new Map<string, boolean>()
  const fixed: string[] = []
  for (const file of files) {
    const abs = path.join(worktree, file)
    const text = await fs.readFile(abs, 'utf8').catch(() => null)
    if (text === null) continue
    const baseText = await git(worktree, 'show', `${mb}:${file}`).catch(() => null)
    const convention = baseText !== null ? WS_ONLY.test(baseText) : await siblingsUseIt(worktree, mb, path.dirname(file), dirConvention)
    if (!convention) continue
    const lines = text.split('\n')
    const added = baseText === null ? lines.map((_, i) => i) : await addedLines(worktree, mb, file, lines)
    let changed = false
    for (const i of added) {
      if (lines[i] !== '') continue
      const want = scopeIndent(lines, i)
      if (want) {
        lines[i] = want
        changed = true
      }
    }
    // Runs that only lost trailing spaces: the base text back, exactly (out-of-scope files end up unchanged).
    if (baseText !== null) changed = (await restoreStripped(worktree, mb, file, lines)) || changed
    if (!changed) continue
    if (!o.dryRun) await fs.writeFile(abs, lines.join('\n'))
    fixed.push(file)
  }
  return fixed
}

/** Hunks of the working file against `mb`, zero context. */
async function hunks(worktree: string, mb: string, file: string) {
  const diff = await git(worktree, 'diff', '-U0', '--no-color', mb, '--', file).catch(() => '')
  const out: Array<{ start: number; removed: string[]; added: string[] }> = []
  for (const l of diff.split('\n')) {
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(l)
    if (h) {
      // 1-based; a pure deletion (no line added) never uses it.
      out.push({ start: Number(h[1]) - 1, removed: [], added: [] })
      continue
    }
    const cur = out.at(-1)
    if (!cur || l.startsWith('+++') || l.startsWith('---')) continue
    if (l.startsWith('-')) cur.removed.push(l.slice(1))
    else if (l.startsWith('+')) cur.added.push(l.slice(1))
  }
  return out
}

/** Indexes (0-based) of the lines the branch added or changed. */
async function addedLines(worktree: string, mb: string, file: string, lines: string[]): Promise<number[]> {
  const out: number[] = []
  for (const h of await hunks(worktree, mb, file)) for (let k = 0; k < h.added.length; k++) if (h.start + k < lines.length) out.push(h.start + k)
  return out
}

async function restoreStripped(worktree: string, mb: string, file: string, lines: string[]): Promise<boolean> {
  let changed = false
  for (const h of await hunks(worktree, mb, file)) {
    if (!h.added.length || h.added.length !== h.removed.length) continue
    // Compared with what is in `lines` now (the indent pass may already have filled some of them).
    const now = lines.slice(h.start, h.start + h.added.length)
    // Only spaces the branch LOST come back: a blank line it indented (swiftformat --indent-blank-lines…) stays.
    if (!now.every((l, k) => l === h.removed[k] || l === h.removed[k].trimEnd())) continue
    for (let k = 0; k < now.length; k++)
      if (lines[h.start + k] !== h.removed[k]) {
        lines[h.start + k] = h.removed[k]
        changed = true
      }
  }
  return changed
}

/** The indent Xcode gives a blank line: the next line's, or — before a closing bracket — the line above's. */
function scopeIndent(lines: string[], i: number): string {
  let p = i - 1
  while (p >= 0 && !lines[p].trim()) p--
  let n = i + 1
  while (n < lines.length && !lines[n].trim()) n++
  if (n >= lines.length) return ''
  const next = lines[n]
  if (/^[\s]*[}\])]/.test(next)) {
    if (p < 0) return ''
    const prev = lines[p]
    return /[{([]\s*$/.test(prev) ? indentOf(next) : indentOf(prev)
  }
  return indentOf(next)
}

/** A new file follows its folder: some file there (at the base) keeps indented blank lines. */
async function siblingsUseIt(worktree: string, mb: string, dir: string, seen: Map<string, boolean>): Promise<boolean> {
  if (seen.has(dir)) return seen.get(dir)!
  const names = (await git(worktree, 'ls-tree', '--name-only', mb, `${dir === '.' ? '' : `${dir}/`}`).catch(() => ''))
    .split('\n')
    .filter((f) => SOURCE.test(f))
    .slice(0, 6)
  let yes = false
  for (const f of names) if (WS_ONLY.test(await git(worktree, 'show', `${mb}:${f}`).catch(() => ''))) {
    yes = true
    break
  }
  seen.set(dir, yes)
  return yes
}
