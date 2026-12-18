import 'server-only'

import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

/*
 * Debug logs the agent adds only for a test: every such line ends with the
 * marker `DEBUG-TEMP` (one statement per line). They never get committed — the
 * app refuses a commit that still has one — and «Gỡ log debug» deletes exactly
 * those lines, no agent needed.
 */

export const DEBUG_MARK = 'DEBUG-TEMP'
const run = promisify(execFile)

export interface DebugLine {
  file: string
  line: number
  text: string
}

/** Marked lines in the worktree (tracked and new files; not ignored ones). */
export async function findDebugTemp(worktree: string): Promise<DebugLine[]> {
  const out = await run('git', ['-C', worktree, 'grep', '-n', '-I', '--untracked', '-F', DEBUG_MARK, '--', '.', ':(exclude)coding-kit'], { maxBuffer: 16 << 20 })
    .then((r) => r.stdout)
    .catch(() => '')
  return out
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const m = /^(.+?):(\d+):(.*)$/.exec(l)
      return m ? { file: m[1], line: Number(m[2]), text: m[3].trim().slice(0, 200) } : null
    })
    .filter((x): x is DebugLine => !!x)
}

/** Deletes every marked line; returns how many, per file. */
export async function removeDebugTemp(worktree: string): Promise<{ lines: number; files: string[] }> {
  const found = await findDebugTemp(worktree)
  const files = [...new Set(found.map((f) => f.file))]
  let lines = 0
  for (const f of files) {
    const p = path.join(worktree, f)
    const text = await fs.readFile(p, 'utf8')
    const kept = text.split('\n').filter((l) => !l.includes(DEBUG_MARK))
    lines += text.split('\n').length - kept.length
    await fs.writeFile(p, kept.join('\n'))
    await import('./outside').then((m) => m.noteTree(worktree)).catch(() => {})
  }
  return { lines, files }
}
