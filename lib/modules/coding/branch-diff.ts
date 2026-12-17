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
  /** Newest first; `at` = commit time, epoch s. */
  commits: Array<{ sha: string; subject: string; at?: number }>
  /** What the files show, when not the whole branch: one commit, or from a commit to now. */
  range?: DiffRange
  /** The commit HEAD was at when the last self-review ran (to show what came after it). */
  reviewSha?: string
  reviewAt?: number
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
 * Part of a branch to read: `commit` = that commit alone; `since` = from that commit (excluded) to the worktree now,
 * uncommitted included; `uncommitted` = only what is not committed yet.
 */
export type DiffRange = { kind: 'commit'; sha: string } | { kind: 'since'; sha: string } | { kind: 'uncommitted' }

const SHA = /^[0-9a-f]{4,40}$/i

/**
 * Everything the task branch changes against its base, for reading: commits of
 * the branch and what is still uncommitted, together, file by file — or one part
 * of it (`range`): a commit, what came after a commit, what is not committed yet.
 */
export async function branchDiff(dir: string, baseRef: string, range?: DiffRange, reviewAt = 0): Promise<BranchDiff> {
  const mb = (await git(dir, ['merge-base', 'HEAD', `origin/${baseRef}`]).catch(() => '')).trim() || (await git(dir, ['merge-base', 'HEAD', baseRef]).catch(() => '')).trim() || 'HEAD'
  const commits = (await git(dir, ['log', '--format=%h%x09%ct%x09%s', `${mb}..HEAD`]))
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [sha, at, ...s] = l.split('\t')
      return { sha, at: Number(at) || 0, subject: s.join('\t') }
    })
  // Where HEAD was when the last self-review ran: the newest commit of the branch made before it.
  const reviewSha = reviewAt ? (commits.find((c) => c.at && c.at <= reviewAt)?.sha ?? (commits.length ? mb.slice(0, 9) : '')) : ''
  if (range && range.kind !== 'uncommitted' && !SHA.test(range.sha)) throw new Error('Commit không hợp lệ.')
  // The two ends of the diff; no `to` = the worktree as it is (uncommitted and new files included).
  const from = !range ? mb : range.kind === 'commit' ? `${range.sha}~1` : range.kind === 'since' ? range.sha : 'HEAD'
  const to = range?.kind === 'commit' ? range.sha : ''
  const ends = to ? [from, to] : [from]
  const dirty = new Set((await git(dir, ['diff', '--name-only', 'HEAD'])).split('\n').filter(Boolean))
  const untracked = to ? [] : (await git(dir, ['ls-files', '--others', '--exclude-standard'])).split('\n').filter(Boolean)
  const status = new Map<string, string>()
  for (const l of (await git(dir, ['diff', '--name-status', '-M', ...ends])).split('\n').filter(Boolean)) {
    const [k, ...p] = l.split('\t')
    status.set(p[p.length - 1], k[0])
  }
  const nums = new Map<string, [number, number]>()
  for (const l of (await git(dir, ['diff', '--numstat', '-M', ...ends])).split('\n').filter(Boolean)) {
    const [a, r, ...p] = l.split('\t')
    const name = p.join('\t').replace(/^(.*)\{(.*) => (.*)\}(.*)$/, '$1$3$4').replace(/^.* => /, '')
    nums.set(name, [Number(a) || 0, Number(r) || 0])
  }
  let cut = false
  const files: DiffFile[] = []
  for (const [p, k] of status) {
    let d = await git(dir, ['diff', '--no-color', '--no-ext-diff', '-M', ...ends, '--', p])
    if (d.length > PER_FILE) {
      d = d.slice(0, PER_FILE)
      cut = true
    }
    const [added, removed] = nums.get(p) ?? [0, 0]
    files.push({ path: p, kind: k, added, removed, uncommitted: !to && dirty.has(p), diff: d })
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
  return { base: baseRef, commits, files, cut, ...(range ? { range } : {}), ...(reviewSha ? { reviewSha, reviewAt } : {}) }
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
