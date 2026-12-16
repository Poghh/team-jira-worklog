import 'server-only'

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

export interface DiffFile {
  path: string
  /** M modified · A added · D deleted · R renamed */
  kind: string
  added: number
  removed: number
  /** Uncommitted in the worktree (vs only in commits of the branch). */
  uncommitted: boolean
  diff: string
}

export interface BranchDiff {
  base: string
  commits: Array<{ sha: string; subject: string }>
  files: DiffFile[]
  /** Some file diffs were cut (too long to show). */
  cut: boolean
}

const PER_FILE = 120_000

async function git(dir: string, args: string[], okCodes = [0]): Promise<string> {
  try {
    return (await run('git', ['-C', dir, ...args], { maxBuffer: 64 * 1024 * 1024 })).stdout
  } catch (err) {
    const e = err as { code?: number; stdout?: string }
    if (typeof e.code === 'number' && okCodes.includes(e.code)) return e.stdout ?? ''
    throw err
  }
}

/**
 * Everything the task branch changes against its base, for reading: commits of
 * the branch and what is still uncommitted, together, file by file.
 */
export async function branchDiff(dir: string, baseRef: string): Promise<BranchDiff> {
  const mb = (await git(dir, ['merge-base', 'HEAD', `origin/${baseRef}`]).catch(() => '')).trim() || (await git(dir, ['merge-base', 'HEAD', baseRef]).catch(() => '')).trim() || 'HEAD'
  const commits = (await git(dir, ['log', '--format=%h%x09%s', `${mb}..HEAD`]))
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [sha, ...s] = l.split('\t')
      return { sha, subject: s.join('\t') }
    })
  const dirty = new Set((await git(dir, ['diff', '--name-only', 'HEAD'])).split('\n').filter(Boolean))
  const untracked = (await git(dir, ['ls-files', '--others', '--exclude-standard'])).split('\n').filter(Boolean)
  const status = new Map<string, string>()
  for (const l of (await git(dir, ['diff', '--name-status', '-M', mb])).split('\n').filter(Boolean)) {
    const [k, ...p] = l.split('\t')
    status.set(p[p.length - 1], k[0])
  }
  const nums = new Map<string, [number, number]>()
  for (const l of (await git(dir, ['diff', '--numstat', '-M', mb])).split('\n').filter(Boolean)) {
    const [a, r, ...p] = l.split('\t')
    const name = p.join('\t').replace(/^(.*)\{(.*) => (.*)\}(.*)$/, '$1$3$4').replace(/^.* => /, '')
    nums.set(name, [Number(a) || 0, Number(r) || 0])
  }
  let cut = false
  const files: DiffFile[] = []
  for (const [p, k] of status) {
    let d = await git(dir, ['diff', '--no-color', '--no-ext-diff', '-M', mb, '--', p])
    if (d.length > PER_FILE) {
      d = d.slice(0, PER_FILE)
      cut = true
    }
    const [added, removed] = nums.get(p) ?? [0, 0]
    files.push({ path: p, kind: k, added, removed, uncommitted: dirty.has(p), diff: d })
  }
  for (const p of untracked) {
    let d = await git(dir, ['diff', '--no-color', '--no-index', '--', '/dev/null', p], [1])
    if (d.length > PER_FILE) {
      d = d.slice(0, PER_FILE)
      cut = true
    }
    files.push({ path: p, kind: 'A', added: d.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).length, removed: 0, uncommitted: true, diff: d })
  }
  files.sort((a, b) => a.path.localeCompare(b.path))
  return { base: baseRef, commits, files, cut }
}

/**
 * A branch as it is on origin against its base (a teammate's task: their
 * worktree is on their machine, so only what they pushed), read-only — no
 * checkout, only refs of the local clone (fetched by the caller).
 */
export async function refDiff(dir: string, baseRef: string, branch: string): Promise<BranchDiff> {
  const head = `origin/${branch}`
  const mb = (await git(dir, ['merge-base', head, `origin/${baseRef}`]).catch(() => '')).trim()
  if (!mb) throw new Error(`Không tìm được điểm tách của ${branch} so với ${baseRef}.`)
  const commits = (await git(dir, ['log', '--format=%h%x09%s', `${mb}..${head}`]))
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [sha, ...s] = l.split('\t')
      return { sha, subject: s.join('\t') }
    })
  const status = new Map<string, string>()
  for (const l of (await git(dir, ['diff', '--name-status', '-M', mb, head])).split('\n').filter(Boolean)) {
    const [k, ...p] = l.split('\t')
    status.set(p[p.length - 1], k[0])
  }
  const nums = new Map<string, [number, number]>()
  for (const l of (await git(dir, ['diff', '--numstat', '-M', mb, head])).split('\n').filter(Boolean)) {
    const [a, r, ...p] = l.split('\t')
    const name = p.join('\t').replace(/^(.*)\{(.*) => (.*)\}(.*)$/, '$1$3$4').replace(/^.* => /, '')
    nums.set(name, [Number(a) || 0, Number(r) || 0])
  }
  let cut = false
  const files: DiffFile[] = []
  for (const [p, k] of status) {
    let d = await git(dir, ['diff', '--no-color', '--no-ext-diff', '-M', mb, head, '--', p])
    if (d.length > PER_FILE) {
      d = d.slice(0, PER_FILE)
      cut = true
    }
    const [added, removed] = nums.get(p) ?? [0, 0]
    files.push({ path: p, kind: k, added, removed, uncommitted: false, diff: d })
  }
  files.sort((a, b) => a.path.localeCompare(b.path))
  return { base: baseRef, commits, files, cut }
}
