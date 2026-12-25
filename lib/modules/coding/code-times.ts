import 'server-only'

import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

/*
 * When each changed file of a worktree last got NEW CONTENT. The file's own time is not enough: xcodegen, a resave
 * or a git checkout write the same bytes again, and every test result would look older than the code. Kept per
 * worktree (path → file time, content hash, when that content was first seen) in data/, so a restart keeps it.
 */

type Seen = { m: number; h: string; at: number }
type Times = Record<string, Seen>

const DIR = path.join(process.cwd(), 'data', 'coding', 'code-times')
const mem = ((globalThis as { __codeTimes?: Map<string, Times> }).__codeTimes ??= new Map())
const fileOf = (worktree: string) => path.join(DIR, `${path.basename(worktree)}-${createHash('sha1').update(worktree).digest('hex').slice(0, 8)}.json`)

async function readTimes(worktree: string): Promise<Times> {
  const hit = mem.get(worktree)
  if (hit) return hit
  return fs
    .readFile(fileOf(worktree), 'utf8')
    .then((s) => JSON.parse(s) as Times)
    .catch(() => ({}))
}

/** Seconds of the newest content change among `names` (paths in the worktree); 0 = none of them exists. `read`: what of a file counts. */
export async function newestContentChange(worktree: string, names: string[], read: (name: string, b: Buffer) => string | Buffer = (_, b) => b): Promise<number> {
  const before = await readTimes(worktree)
  const now: Times = {}
  let newest = 0
  let changed = false
  for (const n of new Set(names)) {
    const full = path.join(worktree, n)
    const st = await fs.stat(full).catch(() => null)
    if (!st) continue
    const mtime = Math.floor(st.mtimeMs / 1000)
    const old = before[n]
    // A folder (a nested repo) has no content to compare: its own time.
    if (!st.isFile()) {
      newest = Math.max(newest, mtime)
      continue
    }
    if (old && old.m === st.mtimeMs) now[n] = old
    else {
      const h = await fs.readFile(full).then((b) => createHash('sha1').update(read(n, b)).digest('hex')).catch(() => '')
      now[n] = { m: st.mtimeMs, h, at: old && h && old.h === h ? old.at : mtime }
      changed = true
    }
    newest = Math.max(newest, now[n].at)
  }
  mem.set(worktree, now)
  if (changed || Object.keys(before).length !== Object.keys(now).length) {
    const file = fileOf(worktree)
    const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
    await fs
      .mkdir(DIR, { recursive: true })
      .then(() => fs.writeFile(tmp, JSON.stringify(now)))
      .then(() => fs.rename(tmp, file))
      .catch((err) => console.error('[coding] code times', err))
  }
  return newest
}
