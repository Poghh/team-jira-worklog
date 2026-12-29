import 'server-only'

import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import type { WorkBranch } from './model'
import { assertGitArgs } from './guard'

const run = promisify(execFile)

/**
 * Git against the reviewer's dedicated clones.
 *
 * The clones exist for reviewing and nothing else, so fetching into them is
 * fine — but nothing is ever checked out *in* them, and nothing is ever
 * pushed: every command passes `assertGitArgs` first. Each round gets its own
 * detached worktree, which is what lets three PRs of the same repo be reviewed
 * at the same time: one checkout can only stand on one commit.
 *
 * Worktrees live under the OS temp dir, not under `data/`. Claude Code reads
 * `CLAUDE.md` from every parent directory of where it runs, and a worktree
 * inside this app would hand the review this app's own instructions.
 */

export const WORKTREE_ROOT = path.join(os.tmpdir(), 'jira-logwork-review')

async function git(cwd: string, args: string[], timeout = 30_000): Promise<string> {
  // Reads, local fetches and temp worktrees only — never push/commit/reset.
  assertGitArgs(args)
  const { stdout } = await run('git', ['-C', cwd, ...args], {
    timeout,
    maxBuffer: 64 * 1024 * 1024,
    // A fetch that wants a password must fail, not hang the queue on a prompt
    // nobody can see.
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  })
  return stdout
}

export function gitSays(err: unknown): string {
  const raw =
    typeof (err as { stderr?: unknown })?.stderr === 'string'
      ? (err as { stderr: string }).stderr
      : err instanceof Error
        ? err.message
        : String(err)
  const text = raw
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('Command failed:'))
    .join(' ')
  return (text.length > 400 ? `${text.slice(0, 400)}…` : text) || 'git không nói lý do'
}

/**
 * Serialises git writes per clone. Two fetches into one repository race on
 * `.git/*.lock`; worktree creation touches the same admin files. Everything
 * after — the review itself — runs in parallel.
 */
const g = globalThis as unknown as { __codeReviewGitLocks?: Map<string, Promise<unknown>> }
const locks = (g.__codeReviewGitLocks ??= new Map())

export function withRepoLock<T>(repoPath: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(repoPath) ?? Promise.resolve()
  const next = prev.catch(() => {}).then(fn)
  locks.set(repoPath, next.catch(() => {}))
  return next
}

export async function isRepo(dir: string): Promise<boolean> {
  try {
    await git(dir, ['rev-parse', '--git-dir'], 10_000)
    return true
  } catch {
    return false
  }
}

export async function listRemoteBranches(repoPath: string): Promise<string[]> {
  const out = await git(repoPath, [
    'for-each-ref',
    '--sort=-committerdate',
    '--format=%(refname:short)',
    'refs/remotes/origin',
  ])
  return out
    .split('\n')
    .map((l) => l.trim().replace(/^origin\//, ''))
    .filter((b) => b && b !== 'HEAD' && b !== 'origin')
}

/**
 * Nhánh trong clone làm việc: cả `refs/heads` lẫn `refs/remotes/origin`.
 *
 * Khác {@link listRemoteBranches}, vốn chỉ đọc origin vì nó phục vụ review PR
 * của người khác — thứ nhất định đã được push. Self review thì ngược lại: nhánh
 * đáng soi nhất là nhánh chưa push, và một danh sách chỉ-origin sẽ không có nó.
 *
 * Nhánh dưới máy đứng trước, mới nhất trước: đó là nhánh bạn vừa làm.
 */
export async function listWorkBranches(repoPath: string): Promise<WorkBranch[]> {
  const read = async (ref: string) =>
    (await git(repoPath, ['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', ref]))
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)

  const local = await read('refs/heads')
  const remote = (await read('refs/remotes/origin'))
    .map((b) => b.replace(/^origin\//, ''))
    .filter((b) => b && b !== 'HEAD')

  const onRemote = new Set(remote)
  const seen = new Set<string>()
  const out: WorkBranch[] = []
  for (const name of [...local, ...remote]) {
    if (seen.has(name)) continue
    seen.add(name)
    out.push({ name, onRemote: onRemote.has(name) })
  }
  return out
}

/** Nhánh đang checkout trong clone làm việc — '' khi detached HEAD. */
export async function currentBranch(repoPath: string): Promise<string> {
  // `rev-parse --abbrev-ref` chứ không phải `git branch --show-current`: danh
  // sách lệnh cho phép cố ý không có `branch`, và câu hỏi này không cần tới nó.
  const out = (await git(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()
  return out === 'HEAD' ? '' : out
}

/**
 * Bao nhiêu file **đã theo dõi** đang có thay đổi chưa commit.
 *
 * `diff --name-only HEAD` chứ không phải `git status`: danh sách lệnh cho phép
 * cố ý không có `status`, và ở đây nó lại là con số đúng hơn — nó đếm chính xác
 * thứ {@link snapshotUncommitted} chụp được. File chưa từng `git add` không
 * nằm trong cả hai, nên hai con số không bao giờ lệch nhau.
 */
export async function countDirty(repoPath: string): Promise<number> {
  const out = await git(repoPath, ['diff', '--name-only', 'HEAD'])
  return out.split('\n').filter((l) => l.trim()).length
}

/**
 * Ảnh chụp việc chưa commit, dưới dạng một commit lơ lửng — hoặc '' nếu cây sạch.
 *
 * `git stash create` **không** đụng cây làm việc, không đụng index, không thêm
 * mục nào vào `git stash list`. Đo trên repo nháp: cây vẫn bẩn đúng 2 file như
 * trước, stash list vẫn rỗng. Nó chỉ ghi một object lơ lửng vào `.git/objects`,
 * thứ `git gc` tự dọn.
 *
 * Gom cả staged lẫn unstaged. Không gom file **chưa từng `git add`** — `create`
 * không có `--include-untracked`. Người gọi phải nói ra điều đó, không được im.
 */
export async function snapshotUncommitted(repoPath: string): Promise<string> {
  return (await git(repoPath, ['stash', 'create'])).trim()
}

/**
 * Kéo một ref hoặc một sha từ clone làm việc sang clone review.
 *
 * Git nhận một đường dẫn làm remote, và đường truyền local cho phép xin thẳng
 * một sha — đã thử: fetch được đúng commit lơ lửng của `stash create`, không
 * cần `uploadpack.allowAnySHA1InWant`.
 *
 * Chỉ đọc ở phía clone làm việc. Mọi thứ ghi ra đều nằm ở clone review.
 */
export async function fetchFromWork(
  repoPath: string,
  workPath: string,
  ref: string,
  /** Tên ref đích trong `refs/review/` — mỗi lượt một cái, để hai lượt không giẫm nhau. */
  name: string,
): Promise<string> {
  // Refspec tường minh, đổ vào `refs/review/`: danh sách lệnh bắt mọi fetch của
  // module phải hạ cánh ở đó, và FETCH_HEAD trần thì không nói được nó đi đâu.
  const dst = `refs/review/${name}`
  await git(repoPath, ['fetch', '--no-tags', workPath, `+${ref}:${dst}`], 180_000)
  return (await git(repoPath, ['rev-parse', `${dst}^{commit}`])).trim()
}

/**
 * File conflict nếu merge `origin/<head>` vào `origin/<base>` — `[]` là merge
 * sạch. Kéo hai nhánh về rồi `git merge-tree --write-tree`: merge thử hoàn toàn
 * trong kho object, không checkout, không đổi ref nào. Cần git ≥ 2.38.
 */
export async function conflictFiles(repoPath: string, baseRef: string, headRef: string): Promise<string[]> {
  await git(
    repoPath,
    ['fetch', 'origin', `+refs/heads/${baseRef}:refs/remotes/origin/${baseRef}`, `+refs/heads/${headRef}:refs/remotes/origin/${headRef}`],
    180_000,
  )
  try {
    await git(repoPath, ['merge-tree', '--write-tree', '--name-only', '--no-messages', `origin/${baseRef}`, `origin/${headRef}`], 120_000)
    return []
  } catch (err) {
    // Mã 1 là "có conflict": dòng đầu là tree, các dòng sau là file conflict.
    const e = err as { code?: number; stdout?: string }
    if (e.code === 1 && typeof e.stdout === 'string')
      return [...new Set(e.stdout.split('\n').slice(1).map((l) => l.trim()).filter(Boolean))]
    throw err
  }
}

export async function fetchAll(repoPath: string) {
  await git(repoPath, ['fetch', 'origin', '+refs/heads/*:refs/remotes/origin/*'], 180_000)
}

/**
 * Fetches a PR's head (GitLab: an MR's) into a private ref; returns its sha. `headRef`: the PR's branch — GitHub moves `pull/N/head` a
 * few seconds after a push, so a round queued right then would read the code from before it. When the branch on
 * origin is already ahead of the pull ref, the branch is the PR's code. (A PR from a fork has no such branch here.)
 */
export async function fetchPull(repoPath: string, number: number, baseRef: string, headRef = '', forge: 'github' | 'gitlab' | null = 'github'): Promise<string> {
  const ref = `refs/review/pr-${number}`
  const src = forge === 'gitlab' ? `refs/merge-requests/${number}/head` : `refs/pull/${number}/head`
  await git(
    repoPath,
    ['fetch', 'origin', `+${src}:${ref}`, `+refs/heads/${baseRef}:refs/remotes/origin/${baseRef}`],
    180_000,
  )
  const head = (await git(repoPath, ['rev-parse', ref])).trim()
  if (!headRef) return head
  try {
    await git(repoPath, ['fetch', 'origin', `+refs/heads/${headRef}:${ref}-branch`], 180_000)
    const tip = (await git(repoPath, ['rev-parse', `${ref}-branch`])).trim()
    return tip !== head && (await isAncestor(repoPath, head, tip)) ? tip : head
  } catch {
    return head
  }
}

export async function revParse(repoPath: string, rev: string): Promise<string> {
  return (await git(repoPath, ['rev-parse', '--verify', `${rev}^{commit}`])).trim()
}

export async function mergeBase(repoPath: string, a: string, b: string): Promise<string> {
  return (await git(repoPath, ['merge-base', a, b])).trim()
}

export async function isAncestor(repoPath: string, a: string, b: string): Promise<boolean> {
  try {
    await git(repoPath, ['merge-base', '--is-ancestor', a, b])
    return true
  } catch {
    return false
  }
}

export async function commitExists(repoPath: string, sha: string): Promise<boolean> {
  if (!sha) return false
  try {
    await git(repoPath, ['cat-file', '-e', `${sha}^{commit}`])
    return true
  } catch {
    return false
  }
}

export async function addWorktree(repoPath: string, name: string, sha: string): Promise<string> {
  await fs.mkdir(WORKTREE_ROOT, { recursive: true })
  const dir = path.join(WORKTREE_ROOT, name)
  // A leftover from a crashed round would make `worktree add` refuse.
  await removeWorktree(repoPath, dir)
  await git(repoPath, ['worktree', 'prune'])
  await git(repoPath, ['worktree', 'add', '--detach', '--force', dir, sha], 180_000)
  // macOS's temp dir is a symlink (/var → /private/var) and Claude reports
  // paths resolved, so hand back the real path or nothing will match it.
  return fs.realpath(dir)
}

export async function removeWorktree(repoPath: string, dir: string) {
  if (!dir || !(dir.startsWith(WORKTREE_ROOT) || dir.includes('/jira-logwork-review/'))) return
  try {
    await git(repoPath, ['worktree', 'remove', '--force', dir], 60_000)
  } catch {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
    await git(repoPath, ['worktree', 'prune']).catch(() => {})
  }
}

/** The whole diff as text — handed to Claude as a file when it is another repo's PR. */
export async function diffText(repoPath: string, from: string, to: string): Promise<string> {
  return git(repoPath, ['diff', '--no-color', '--no-ext-diff', from, to], 120_000)
}

/** Paths that differ between two commits — which files a later round's push touched. */
export async function changedPaths(repoPath: string, from: string, to: string): Promise<string[]> {
  // -z: raw paths, not C-quoted, so they match the parsed diff's.
  const out = await git(repoPath, ['diff', '--name-only', '-z', from, to], 60_000)
  return out.split('\0').filter(Boolean)
}

export async function diffStat(repoPath: string, from: string, to: string): Promise<string> {
  return (await git(repoPath, ['diff', '--stat=120', from, to])).trim()
}

/**
 * New-side line ranges GitHub shows for each file of `from..to` — the lines a
 * review comment may be anchored to. Context lines count: GitHub accepts a
 * comment on any line inside a hunk, not only on changed ones.
 */
export async function diffRanges(
  repoPath: string,
  from: string,
  to: string,
): Promise<Map<string, Array<[number, number]>>> {
  const out = await git(repoPath, ['diff', '-U3', '--no-color', '--no-ext-diff', from, to])
  const ranges = new Map<string, Array<[number, number]>>()
  let file = ''
  for (const line of out.split('\n')) {
    if (line.startsWith('+++ ')) {
      file = line.startsWith('+++ b/') ? line.slice(6) : ''
      continue
    }
    const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (m && file) {
      const start = Number(m[1])
      const len = m[2] === undefined ? 1 : Number(m[2])
      if (len > 0) ranges.set(file, [...(ranges.get(file) ?? []), [start, start + len - 1]])
    }
  }
  return ranges
}

/** A few lines of `file` at `sha`, around `line`. */
export async function snippetAt(
  repoPath: string,
  sha: string,
  file: string,
  line: number,
  endLine: number | null,
): Promise<{ text: string; start: number }> {
  try {
    const content = await git(repoPath, ['show', `${sha}:${file}`])
    const lines = content.split('\n')
    const last = Math.min(endLine && endLine >= line ? endLine : line, line + 30)
    const start = Math.max(1, line - 2)
    const end = Math.min(lines.length, last + 2)
    return { text: lines.slice(start - 1, end).join('\n'), start }
  } catch {
    return { text: '', start: 0 }
  }
}

/** Lines added / removed per file of `from...to` (three dots: since they forked). Binary files count 0. */
export async function numstat(repoPath: string, from: string, to: string): Promise<{ path: string; added: number; removed: number }[]> {
  const out = await git(repoPath, ['diff', '--numstat', '-z', `${from}...${to}`], 60_000)
  const rows: { path: string; added: number; removed: number }[] = []
  // -z: "<a>\t<r>\t<path>\0", or for a rename "<a>\t<r>\t\0<old>\0<new>\0".
  const parts = out.split('\0')
  for (let i = 0; i < parts.length; i++) {
    const m = parts[i].match(/^(-|\d+)\t(-|\d+)\t(.*)$/)
    if (!m) continue
    let p = m[3]
    if (!p) {
      p = parts[i + 2] ?? ''
      i += 2
    }
    rows.push({ path: p, added: m[1] === '-' ? 0 : Number(m[1]), removed: m[2] === '-' ? 0 : Number(m[2]) })
  }
  return rows
}

/** A file's text at a ref, or '' when it is not there. */
export async function fileAt(repoPath: string, ref: string, file: string): Promise<string> {
  try {
    return await git(repoPath, ['show', `${ref}:${file}`])
  } catch {
    return ''
  }
}

/** A hunk of `-U0` diff: the old-side lines it replaces ([n+1, n] for an insertion after n) and its text. */
interface Hunk {
  range: [number, number]
  text: string
}

/** Each file's hunks in `from..to` with no context lines. */
async function touchedRanges(repoPath: string, from: string, to: string, files: string[]): Promise<Map<string, Hunk[]>> {
  const out = new Map<string, Hunk[]>()
  if (!files.length) return out
  const text = await git(repoPath, ['diff', '--no-color', '--no-ext-diff', '-U0', from, to, '--', ...files], 120_000)
  let file = ''
  let cur: Hunk | null = null
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      file = ''
      cur = null
      continue
    }
    const f = line.match(/^--- a\/(.+)$/) ?? line.match(/^\+\+\+ b\/(.+)$/)
    if (f && !file) {
      file = f[1]
      continue
    }
    const h = line.match(/^@@ -(\d+)(?:,(\d+))? /)
    if (h && file) {
      const start = Number(h[1])
      const count = h[2] === undefined ? 1 : Number(h[2])
      cur = { range: count === 0 ? [start + 1, start] : [start, start + count - 1], text: '' }
      out.set(file, [...(out.get(file) ?? []), cur])
      continue
    }
    if (cur && (line.startsWith('+') || line.startsWith('-')) && !line.startsWith('+++') && !line.startsWith('---')) cur.text += line + '\n'
  }
  return out
}

/** Whether lines next to each other (not overlapping) count as a clash — git's own merge decides; see tests. */
const ADJACENT = false

/**
 * Two old-side ranges [start, end] (inclusive; an insertion after line n is
 * [n+1, n]) clash when they share a line, when both insert at the same point,
 * or when one inserts strictly inside the other's changed lines.
 */
function clashes([s1, e1]: [number, number], [s2, e2]: [number, number], adjacent: boolean): boolean {
  const ins1 = e1 < s1
  const ins2 = e2 < s2
  if (ins1 && ins2) return s1 === s2
  if (ins1) return s1 > s2 && s1 <= e2 + (adjacent ? 1 : 0)
  if (ins2) return s2 > s1 && s2 <= e1 + (adjacent ? 1 : 0)
  return adjacent ? s1 <= e2 + 1 && s2 <= e1 + 1 : s1 <= e2 && s2 <= e1
}

/**
 * Would merging `head` into `base` conflict? Predicted with read-only diffs:
 * the files both sides changed since they forked, and in each, whether their
 * changed lines overlap or touch — which is when git stops at a conflict.
 * Binary files changed on both sides count as conflicting. A prediction, not
 * a merge: a rename on one side, or two identical edits, can make it differ.
 */
export async function predictConflicts(repoPath: string, base: string, head: string): Promise<{ files: string[]; maybe: string[] }> {
  const mb = await mergeBase(repoPath, base, head)
  const [ours, theirs] = await Promise.all([changedPaths(repoPath, mb, base), changedPaths(repoPath, mb, head)])
  const changedBoth = ours.filter((p) => theirs.includes(p))
  // The same change on both sides (both took the same commit) merges cleanly: only files that still differ count.
  const differ = changedBoth.length ? new Set(await changedPaths(repoPath, base, head)) : new Set<string>()
  const both = changedBoth.filter((p) => differ.has(p))
  if (!both.length) return { files: [], maybe: [] }
  const [a, b] = await Promise.all([touchedRanges(repoPath, mb, base, both), touchedRanges(repoPath, mb, head, both)])
  const files: string[] = []
  const maybe: string[] = []
  for (const p of both) {
    const ra = a.get(p)
    const rb = b.get(p)
    // No text hunks on a side: binary (or mode-only) — git cannot merge two binary changes.
    if (!ra || !rb) {
      files.push(p)
      continue
    }
    // The same hunk on both sides (both took the same commit) is not a conflict.
    const clash = ra.some((x) => rb.some((y) => clashes(x.range, y.range, ADJACENT) && !(x.range[0] === y.range[0] && x.range[1] === y.range[1] && x.text === y.text)))
    if (clash) files.push(p)
    else maybe.push(p)
  }
  return { files, maybe }
}
