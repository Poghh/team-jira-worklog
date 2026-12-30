import 'server-only'

import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { withRepoLock } from '../code-review/git'
import { assertCodingGit } from './guard'

const run = promisify(execFile)

/**
 * Git for the Coding module. Every command passes `assertCodingGit`; commit
 * and push pass only with the approval the user's click carries.
 */
async function git(cwd: string, args: string[], opts: { timeout?: number; approved?: import('./guard').CodingApproval; okCodes?: number[] } = {}): Promise<string> {
  assertCodingGit(args, opts.approved)
  // The module moving HEAD (approved commit / cherry-pick): outside commits under it kept, then HEAD noted as the module's.
  const moves = (args[0] === 'commit' || args[0] === 'cherry-pick') && !args.includes('--abort')
  const outside = moves ? await import('@/lib/modules/coding/outside') : null
  if (outside) await outside.beforeAppWrite(cwd).catch(() => {})
  try {
    const { stdout } = await run('git', ['-C', cwd, ...args], {
      timeout: opts.timeout ?? 60_000,
      maxBuffer: 64 * 1024 * 1024,
      // No editor ever opens (rebase --continue keeps the commit's own message).
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true' },
    })
    if (outside) await outside.noteAppHead(cwd).catch(() => {})
    return stdout
  } catch (err) {
    const e = err as { code?: number; stdout?: string }
    if (typeof e.code === 'number' && opts.okCodes?.includes(e.code)) return e.stdout ?? ''
    throw err
  }
}

export { gitSays } from '../code-review/git'

/** The worktree folder on a removable drive that is unplugged: refused (it would be made on the Mac's disk instead). */
async function rootReady(root: string) {
  const { rootProblem } = await import('@/lib/storage')
  const why = rootProblem(root)
  if (why) throw new Error(why)
}

export async function fetchOrigin(repoPath: string) {
  await withRepoLock(repoPath, () => git(repoPath, ['fetch', 'origin', '+refs/heads/*:refs/remotes/origin/*'], { timeout: 180_000 }))
}

/** A file as a ref has it ('' when the ref or the file is not there). Read only. */
export async function fileAt(repoPath: string, ref: string, file: string): Promise<string> {
  return git(repoPath, ['show', `${ref}:${file}`]).catch(() => '')
}

export async function refExists(repoPath: string, ref: string): Promise<boolean> {
  try {
    await git(repoPath, ['rev-parse', '--verify', '--quiet', ref])
    return true
  } catch {
    return false
  }
}

/** Where a branch is checked out, from `git worktree list --porcelain`. */
export const worktreeOf = (list: string, branch: string) =>
  list
    .split('\n\n')
    .find((x) => x.split('\n').includes(`branch refs/heads/${branch}`))
    ?.match(/^worktree (.+)$/m)?.[1] ?? ''

/**
 * The task's worktree on its branch: reused when it is there; otherwise made
 * from the branch (local, or origin's if someone pushed it), or a new branch
 * from origin/<base>.
 */
/** The folder is a worktree of this clone (the repos share branch names: one repo's folder must not serve another). */
async function ofRepo(dir: string, repoPath: string): Promise<boolean> {
  const common = async (d: string) => fs.realpath(path.resolve(d, (await git(d, ['rev-parse', '--git-common-dir'])).trim()))
  return (await common(dir).catch(() => '')) === (await common(repoPath).catch(() => '-'))
}

const otherRepo = (dir: string) => `Thư mục ${dir} là worktree của repo khác (cùng tên nhánh) — dời thư mục đó đi rồi chạy lại.`

export async function ensureWorktree(repoPath: string, root: string, name: string, branch: string, base: string, prefixes?: string[]): Promise<string> {
  await rootReady(root)
  const dir = path.join(root, name)
  try {
    const top = (await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()
    if (!(await ofRepo(dir, repoPath))) throw new Error(otherRepo(dir))
    if (top === branch) return fs.realpath(dir)
    throw new Error(`Thư mục ${dir} đang ở nhánh "${top}", không phải "${branch}" — dời thư mục đó đi rồi chạy lại.`)
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Thư mục')) throw err
  }
  await fs.mkdir(root, { recursive: true })
  await fetchOrigin(repoPath)
  return withRepoLock(repoPath, async () => {
    await git(repoPath, ['worktree', 'prune'])
    // The worktree folder was changed in the settings since: git lets a branch be in one place only, so the old one goes on.
    const old = worktreeOf(await git(repoPath, ['worktree', 'list', '--porcelain']), branch)
    if (old && path.basename(old) === name) return fs.realpath(old)
    if (await refExists(repoPath, `refs/heads/${branch}`)) {
      // An existing local branch may hold commits made by hand: the first check takes HEAD as the module's (outside.ts).
      await git(repoPath, ['worktree', 'add', dir, branch], { timeout: 300_000 })
    } else if (await refExists(repoPath, `refs/remotes/origin/${branch}`)) {
      await git(repoPath, ['worktree', 'add', '-b', branch, dir, `origin/${branch}`], { timeout: 300_000, approved: { prefixes } })
    } else {
      if (!(await refExists(repoPath, `refs/remotes/origin/${base}`))) throw new Error(`origin không có nhánh "${base}".`)
      await git(repoPath, ['worktree', 'add', '-b', branch, dir, `origin/${base}`], { timeout: 300_000, approved: { prefixes } })
    }
    return fs.realpath(dir)
  })
}

/**
 * Which copy of a task branch says where its code stands: the local one (worktree) or origin's. Origin's when the
 * local one is only behind it, or when origin was rewritten elsewhere (rebased on another machine, then
 * force-pushed) — `stale` then lists the subjects of local commits origin no longer has, to tell the user that the
 * app's worktree still holds the old history. The local one when it has commits not pushed yet.
 */
export async function taskBranchRef(repoPath: string, branch: string): Promise<{ ref: string; stale?: string[] }> {
  const local = `refs/heads/${branch}`
  const remote = `refs/remotes/origin/${branch}`
  if (!(await refExists(repoPath, local))) return { ref: remote }
  if (!(await refExists(repoPath, remote))) return { ref: local }
  if (await contains(repoPath, remote, local)) return { ref: remote }
  if (await contains(repoPath, local, remote)) return { ref: local }
  // Diverged: a commit counts as kept when origin has it by content (--cherry-pick) or by subject (a rebase that
  // resolved conflicts changes the patch, not the message).
  const theirs = new Set((await git(repoPath, ['log', '--format=%s', `${local}..${remote}`]).catch(() => '')).split('\n').filter(Boolean))
  const mine = (await git(repoPath, ['log', '--right-only', '--cherry-pick', '--no-merges', '--format=%s', `${remote}...${local}`]).catch(() => '')).split('\n').filter(Boolean)
  const stale = mine.filter((x) => !theirs.has(x))
  return { ref: remote, stale }
}

/** The user's click: the task branch checked out in `dir` moved to origin's copy (rebased elsewhere); uncommitted edits dropped. */
export async function resetToOrigin(dir: string, branch: string, prefixes?: string[]): Promise<void> {
  const at = await currentBranch(dir)
  if (at !== branch) throw new Error(`Worktree đang ở nhánh "${at}", không phải "${branch}".`)
  await git(dir, ['reset', '--hard', `refs/remotes/origin/${branch}`], { approved: { commit: branch, prefixes }, timeout: 180_000 })
}

/** Where the task branch exists already: on this machine, on origin, or nowhere yet. */
export async function branchWhere(repoPath: string, branch: string): Promise<'local' | 'remote' | 'new'> {
  if (await refExists(repoPath, `refs/heads/${branch}`)) return 'local'
  if (await refExists(repoPath, `refs/remotes/origin/${branch}`)) return 'remote'
  return 'new'
}

/** A read-only look at a branch for an investigation: a detached worktree at origin/<ref> (`local`: the branch on this machine), moved to the latest each run. */
export async function ensureDetachedWorktree(repoPath: string, root: string, name: string, ref: string, local = false): Promise<string> {
  await rootReady(root)
  const dir = path.join(root, name)
  await fs.mkdir(root, { recursive: true })
  await fetchOrigin(repoPath)
  return withRepoLock(repoPath, async () => {
    await git(repoPath, ['worktree', 'prune'])
    const at = local ? `refs/heads/${ref}` : `refs/remotes/origin/${ref}`
    if (!(await refExists(repoPath, at))) throw new Error(local ? `Máy này không có nhánh "${ref}".` : `origin không có nhánh "${ref}".`)
    let have = false
    try {
      await git(dir, ['rev-parse', '--git-dir'])
      have = true
    } catch {}
    if (have) await git(repoPath, ['worktree', 'remove', dir], { timeout: 60_000 })
    await git(repoPath, ['worktree', 'add', '--detach', dir, at], { timeout: 300_000 })
    return fs.realpath(dir)
  })
}

export async function currentBranch(dir: string): Promise<string> {
  return (await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()
}

/** A ref's commit and subject ('' when it is missing). */
export async function refLine(dir: string, ref: string): Promise<{ sha: string; subject: string }> {
  const out = (await git(dir, ['log', '-1', '--format=%H%x09%s', ref]).catch(() => '')).trim()
  return { sha: out.split('\t')[0] ?? '', subject: out.split('\t').slice(1).join('\t') }
}

export async function headSha(dir: string): Promise<string> {
  return (await git(dir, ['rev-parse', 'HEAD'])).trim()
}

export interface Change {
  path: string
  /** M modified · A added (untracked) · D deleted · R renamed */
  kind: 'M' | 'A' | 'D' | 'R'
  added: number
  removed: number
}

/** Everything not committed yet in the worktree, untracked files included. */
export async function changes(dir: string): Promise<Change[]> {
  const raw = await git(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])
  const out: Change[] = []
  const parts = raw.split('\0').filter(Boolean)
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]
    const x = p[0]
    const y = p[1]
    const file = p.slice(3)
    if (x === 'R' || y === 'R') {
      i++ // the origin path follows
      out.push({ path: file, kind: 'R', added: 0, removed: 0 })
    } else if (x === '?') out.push({ path: file, kind: 'A', added: 0, removed: 0 })
    else if (x === 'D' || y === 'D') out.push({ path: file, kind: 'D', added: 0, removed: 0 })
    else out.push({ path: file, kind: x === 'A' ? 'A' : 'M', added: 0, removed: 0 })
  }
  // Line counts: tracked against HEAD; untracked counted from the file.
  const num = await git(dir, ['diff', '--numstat', '-z', 'HEAD'])
  const counts = new Map<string, [number, number]>()
  for (const rec of num.split('\0')) {
    const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(rec)
    if (m) counts.set(m[3], [Number(m[1]) || 0, Number(m[2]) || 0])
  }
  for (const c of out) {
    const n = counts.get(c.path)
    if (n) [c.added, c.removed] = n
    else if (c.kind === 'A') {
      const text = await fs.readFile(path.join(dir, c.path), 'utf8').catch(() => '')
      c.added = text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0
    }
  }
  return out
}

/** The uncommitted diff as text, new files included. */
export async function diffAll(dir: string, list?: Change[]): Promise<string> {
  const files = list ?? (await changes(dir))
  let out = await git(dir, ['diff', '--no-color', '--no-ext-diff', 'HEAD'])
  for (const c of files.filter((f) => f.kind === 'A')) {
    out += await git(dir, ['diff', '--no-color', '--no-index', '--', '/dev/null', c.path], { okCodes: [1] })
  }
  return out
}

export async function authorOf(dir: string): Promise<{ name: string; email: string }> {
  const get = async (k: string) => (await git(dir, ['config', '--get', k]).catch(() => '')).trim()
  return { name: await get('user.name'), email: await get('user.email') }
}

/** Approved by the user: stage exactly these files and commit with this message. */
/**
 * `amend`: fold into the branch's last commit (its message becomes `message`) instead of a new one — refused when that
 * commit is on any remote branch already (rewriting it would need a forced push).
 */
export async function commitFiles(dir: string, files: string[], message: string, prefixes?: string[], amend = false): Promise<string> {
  if (amend && (await git(dir, ['for-each-ref', '--contains', 'HEAD', '--format=%(refname)', 'refs/remotes'])).trim())
    throw new Error('Commit trước đã có trên remote — không gộp được, tạo commit mới.')
  const msgFile = path.join(os.tmpdir(), `jira-logwork-commit-${process.pid}-${Date.now()}.txt`)
  await fs.writeFile(msgFile, `${message}\n`)
  try {
    // The branch the worktree really is on — the guard refuses anything but ctalk/task/*.
    const branch = await currentBranch(dir)
    await git(dir, ['add', '--', ...files], { approved: { commit: branch, prefixes } })
    await git(dir, amend ? ['commit', '--amend', '-F', msgFile] : ['commit', '-F', msgFile], { approved: { commit: branch, prefixes, amend }, timeout: 120_000 })
  } finally {
    await fs.rm(msgFile, { force: true })
  }
  return headSha(dir)
}

/** Approved by the user: push the task branch to origin, never forced. */
export async function pushBranch(dir: string, branch: string, prefixes?: string[]): Promise<void> {
  await git(dir, ['push', '-u', 'origin', `${branch}:refs/heads/${branch}`], { approved: { push: branch, prefixes }, timeout: 180_000 })
}

/** Approved by the user, once its PR merged: the resolve branch deleted on origin and on this clone (what is still there). */
export async function dropResolveBranch(repoPath: string, branch: string, prefixes?: string[]): Promise<{ remote: boolean; local: boolean }> {
  await fetchOrigin(repoPath).catch(() => {})
  const remote = await refExists(repoPath, `refs/remotes/origin/${branch}`)
  // GitHub may have deleted it on merge already (the remote-tracking ref is then stale): gone is what we want.
  if (remote) await git(repoPath, ['push', 'origin', '--delete', `refs/heads/${branch}`], { approved: { drop: branch, prefixes }, timeout: 120_000 }).catch((err) => {
    if (!/remote ref does not exist/i.test(String((err as { stderr?: string }).stderr ?? (err as Error).message))) throw err
  })
  const local = await refExists(repoPath, `refs/heads/${branch}`)
  if (local) await git(repoPath, ['branch', '-D', branch], { approved: { drop: branch, prefixes } })
  return { remote, local }
}

/** Commits on the branch not yet on origin (or not on base, before the first push). */
export async function unpushed(dir: string, branch: string, base: string): Promise<string[]> {
  const upstream = (await refExists(dir, `refs/remotes/origin/${branch}`)) ? `origin/${branch}` : `origin/${base}`
  const out = await git(dir, ['log', '--format=%h %s', `${upstream}..HEAD`])
  return out.split('\n').filter(Boolean)
}

/** Whether `a` is already contained in `b` (both refs on this clone): code of a branch reached an environment. */
export async function contains(repoPath: string, b: string, a: string): Promise<boolean | null> {
  try {
    await git(repoPath, ['merge-base', '--is-ancestor', a, b])
    return true
  } catch (err) {
    return (err as { code?: number }).code === 1 ? false : null
  }
}

/**
 * Task branches on origin (ctalk/task/*) that belong to a parent branch: merged
 * into it (and not just carried in from master), or split from it after it
 * left master and not merged yet. For bringing a half-done work in.
 */
export async function taskBranchesOf(repoPath: string, parent: string, mainline: string, prefixes: string[] = ['ctalk/']): Promise<Array<{ branch: string; merged: boolean; subject: string; date: string; ahead: number }>> {
  const fb = `refs/remotes/origin/${parent}`
  const ml = `refs/remotes/origin/${mainline}`
  const mb0 = (await git(repoPath, ['merge-base', fb, ml]).catch(() => '')).trim()
  const rows = (
    await git(repoPath, ['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)%09%(committerdate:short)%09%(subject)', ...prefixes.map((p) => `refs/remotes/origin/${p}task/`)])
  )
    .split('\n')
    .filter(Boolean)
    .slice(0, 400)
  const out: Array<{ branch: string; merged: boolean; subject: string; date: string; ahead: number }> = []
  for (const row of rows) {
    const [ref, date, subject] = row.split('\t')
    const branch = ref.replace(/^origin\//, '')
    const r = `refs/remotes/origin/${branch}`
    const inParent = await contains(repoPath, fb, r)
    const inMain = await contains(repoPath, ml, r)
    if (inParent && !inMain) {
      out.push({ branch, merged: true, subject: subject ?? '', date: date ?? '', ahead: 0 })
      continue
    }
    if (inParent || inMain) continue
    // Split from the parent after it left the mainline: their meeting point is a commit of the parent's own.
    const mb = (await git(repoPath, ['merge-base', r, fb]).catch(() => '')).trim()
    if (!mb || mb === mb0 || (await contains(repoPath, ml, mb))) continue
    out.push({ branch, merged: false, subject: subject ?? '', date: date ?? '', ahead: (await aheadCount(repoPath, fb, r)) ?? 0 })
  }
  return out
}

/** The last commit on a ref: short sha, subject, when (epoch s); null when the ref is not there. */
export async function lastCommit(repoPath: string, ref: string): Promise<{ sha: string; subject: string; at: number } | null> {
  try {
    const [sha, at, ...rest] = (await git(repoPath, ['log', '-1', '--format=%h%x00%ct%x00%s', ref])).trim().split('\0')
    return sha ? { sha, subject: rest.join(' '), at: Number(at) || 0 } : null
  } catch {
    return null
  }
}

/** How many commits `b` has that `a` lacks (both refs on this clone); null when a ref is missing. */
export async function aheadCount(repoPath: string, a: string, b: string): Promise<number | null> {
  try {
    return Number((await git(repoPath, ['rev-list', '--count', `${a}..${b}`])).trim()) || 0
  } catch {
    return null
  }
}

/**
 * Code master has that the branch lacks, by content: files master changed
 * since they split whose master version differs from the branch's. Commit
 * counts mislead when history was merged along another path (the same
 * changes, other commits).
 */
/**
 * Some commit of the branch's own (not on `fromRef`) is on the integration branch: its code reached it — by a PR of
 * its own, or through a resolve branch cut from it (a PR whose head is not the branch). Local refs only.
 */
export async function reachedIntegration(repoPath: string, branchRef: string, fromRef: string, integrationRef: string): Promise<boolean> {
  try {
    const own = Number((await git(repoPath, ['rev-list', '--count', branchRef, `^${fromRef}`])).trim()) || 0
    if (!own) return false
    const outside = Number((await git(repoPath, ['rev-list', '--count', branchRef, `^${fromRef}`, `^${integrationRef}`])).trim()) || 0
    return outside < own
  } catch {
    return false
  }
}

export async function newOnMaster(repoPath: string, branchRef: string, masterRef: string): Promise<{ files: string[]; commits: number } | null> {
  try {
    const mb = (await git(repoPath, ['merge-base', branchRef, masterRef])).trim()
    const changed = (await git(repoPath, ['diff', '--name-only', '--no-renames', mb, masterRef])).split('\n').filter(Boolean)
    if (!changed.length) return { files: [], commits: 0 }
    const differ = new Set((await git(repoPath, ['diff', '--name-only', '--no-renames', branchRef, masterRef])).split('\n').filter(Boolean))
    const files = changed.filter((f) => differ.has(f))
    return { files, commits: files.length ? (await aheadCount(repoPath, branchRef, masterRef)) ?? 0 : 0 }
  } catch {
    return null
  }
}

export async function removeWorktreeDir(repoPath: string, dir: string) {
  await withRepoLock(repoPath, async () => {
    await git(repoPath, ['worktree', 'remove', dir], { timeout: 60_000 })
    await git(repoPath, ['worktree', 'prune'])
  })
}

/** The commit two refs share last (null when one is missing). */
export async function mergeBase(repoPath: string, a: string, b: string): Promise<string | null> {
  try {
    return (await git(repoPath, ['merge-base', a, b])).trim() || null
  } catch {
    return null
  }
}

/**
 * Commits of `theirs` (a UI-mockup branch) whose change is not in `ours` yet, oldest first. In already: a
 * patch-equivalent commit (picked before, then merged), or one of the same subject — a rebase that resolved
 * conflicts, or the task's own code on top, changes the patch and the sha but keeps the message.
 */
export async function commitsToPick(repoPath: string, ours: string, theirs: string): Promise<Array<{ sha: string; subject: string }> | null> {
  try {
    const out = await git(repoPath, ['log', '--no-merges', '--cherry-pick', '--right-only', '--reverse', '--format=%H%x09%s', `${ours}...${theirs}`])
    const have = new Set((await git(repoPath, ['log', '--no-merges', '--left-only', '--format=%s', `${ours}...${theirs}`])).split('\n').filter(Boolean))
    return out
      .split('\n')
      .filter(Boolean)
      .map((l) => ({ sha: l.split('\t')[0], subject: l.split('\t').slice(1).join('\t') }))
      .filter((c) => !have.has(c.subject))
  } catch {
    return null
  }
}

/**
 * Approved by the user: those commits onto the task branch checked out in
 * `dir`. A conflict is undone at once (the branch stays as it was) and the
 * conflicting files are told.
 */
export async function cherryPick(dir: string, shas: string[], prefixes?: string[]): Promise<{ ok: true } | { ok: false; files: string[]; error: string }> {
  const branch = await currentBranch(dir)
  try {
    await git(dir, ['cherry-pick', '-x', ...shas], { approved: { commit: branch, prefixes }, timeout: 180_000 })
    return { ok: true }
  } catch (err) {
    const files = (await git(dir, ['diff', '--name-only', '--diff-filter=U']).catch(() => '')).split('\n').filter(Boolean)
    await git(dir, ['cherry-pick', '--abort'], { approved: { commit: branch, prefixes } }).catch(() => '')
    return { ok: false, files, error: String((err as { stderr?: string }).stderr || (err as Error).message).slice(-400) }
  }
}

/** Commits in from..to (newest first): how many, and the first `max` subjects. */
export async function commitsIn(repoPath: string, from: string, to: string, max = 20): Promise<{ count: number; subjects: string[] } | null> {
  try {
    const count = Number((await git(repoPath, ['rev-list', '--count', `${from}..${to}`])).trim()) || 0
    const subjects = count ? (await git(repoPath, ['log', '--no-merges', `--max-count=${max}`, '--format=%h %s', `${from}..${to}`])).split('\n').filter(Boolean) : []
    return { count, subjects }
  } catch {
    return null
  }
}

/** Commits in from..to, oldest first, each with the files it touched (the newest `max`). */
/** The whole change between two commits, as a patch (read only) — for an agent that cannot run git in that folder. */
export async function rangePatch(repoPath: string, from: string, to: string): Promise<string> {
  return git(repoPath, ['diff', '--stat', '--patch', from, to], { timeout: 120_000 })
}

export async function commitsWithFiles(repoPath: string, from: string, to: string, max = 60): Promise<Array<{ sha: string; date: string; subject: string; files: string[] }>> {
  const out = await git(repoPath, ['log', '--no-merges', `--max-count=${max}`, '--name-only', '--format=%x1e%h%x09%ad%x09%s', '--date=short', `${from}..${to}`]).catch(() => '')
  return out
    .split('\x1e')
    .map((c) => c.trim())
    .filter(Boolean)
    .map((c) => {
      const [head, ...files] = c.split('\n')
      const [sha, date, subject] = head.split('\t')
      return { sha, date: date ?? '', subject: subject ?? '', files: files.map((f) => f.trim()).filter(Boolean) }
    })
    .reverse()
}

/** Subjects of the branch's own commits not yet in `base` (origin), oldest first — what a squash merge folds into one. */
export async function branchSubjects(repoPath: string, branch: string, base: string): Promise<string[]> {
  const head = (await refExists(repoPath, `refs/heads/${branch}`)) ? `refs/heads/${branch}` : `refs/remotes/origin/${branch}`
  const out = await git(repoPath, ['log', '--no-merges', '--reverse', '--format=%s', `refs/remotes/origin/${base}..${head}`])
  return out.split('\n').filter(Boolean)
}

/** Files changed between two commits (renames followed), for telling where branches overlap. */
export async function changedFiles(repoPath: string, from: string, to: string): Promise<string[]> {
  return (await git(repoPath, ['diff', '--name-only', '-M', from, to])).split('\n').filter(Boolean)
}

/** The blob of a file at a commit ('' = not there): two branches with the same blob merge it cleanly. */
export async function blobOf(repoPath: string, ref: string, file: string): Promise<string> {
  return (await git(repoPath, ['rev-parse', '--verify', '--quiet', `${ref}:${file}`], { okCodes: [1] }).catch(() => '')).trim()
}

/* ── an environment's conflict (rules §5: a resolve branch) ─────────────── */

/**
 * What merging `theirs` into `ours` would collide on, tried in memory (`git merge-tree`, no file or ref moves): the
 * files left with conflicts and the merged tree (conflicted files hold their markers there). null = git could not tell.
 */
export async function mergeConflicts(repoPath: string, ours: string, theirs: string): Promise<{ tree: string; files: string[] } | null> {
  try {
    const out = await git(repoPath, ['merge-tree', '--write-tree', '--name-only', '--no-messages', ours, theirs], { okCodes: [1], timeout: 120_000 })
    const [tree, ...files] = out.split('\n').map((x) => x.trim()).filter(Boolean)
    return tree ? { tree, files: [...new Set(files)] } : null
  } catch {
    return null
  }
}

/** A file of a tree as text ('' when missing or binary). */
export async function blobText(repoPath: string, tree: string, file: string): Promise<string> {
  const out = await git(repoPath, ['cat-file', '-p', `${tree}:${file}`]).catch(() => '')
  return out.includes('\0') ? '' : out
}

/** Whether the worktree is in the middle of a merge (MERGE_HEAD set). */
export async function merging(dir: string): Promise<boolean> {
  return refExists(dir, 'MERGE_HEAD')
}

/** Paths git still marks as unmerged in the index. */
export async function unmergedFiles(dir: string): Promise<string[]> {
  return (await git(dir, ['diff', '--name-only', '--diff-filter=U']).catch(() => '')).split('\n').filter(Boolean)
}

/** The user's click (a resolve task started): the environment merged into the resolve branch, nothing committed. Returns the conflicted files. */
export async function mergeEnv(dir: string, branch: string, env: string, prefixes?: string[]): Promise<string[]> {
  await git(dir, ['merge', '--no-commit', '--no-ff', `refs/remotes/origin/${env}`], { approved: { commit: branch, prefixes }, okCodes: [1], timeout: 300_000 })
  return unmergedFiles(dir)
}

/** The message git prepared for the merge in progress («Merge remote-tracking branch …»), comments dropped. */
export async function mergeMessage(dir: string): Promise<string> {
  const p = (await git(dir, ['rev-parse', '--git-path', 'MERGE_MSG'])).trim()
  const text = await fs.readFile(path.isAbsolute(p) ? p : path.join(dir, p), 'utf8').catch(() => '')
  // «'refs/remotes/origin/develop'» as the team writes it: «'origin/develop'».
  return text.split('\n').filter((l) => !l.startsWith('#')).join('\n').trim().replace(/'refs\/remotes\/(origin\/[^']+)'/g, "'$1'")
}

/** The worktree's diff of these files: during a merge, the combined diff (both sides against the result). */
export async function diffFiles(dir: string, files: string[]): Promise<string> {
  if (!files.length) return ''
  return git(dir, ['diff', '--no-color', '--no-ext-diff', '--', ...files]).catch(() => '')
}

/** Files edited in the worktree and not staged (beside what a merge staged by itself), new untracked files included. */
export async function worktreeEdits(dir: string): Promise<string[]> {
  const edited = (await git(dir, ['diff', '--name-only']).catch(() => '')).split('\n')
  const added = (await git(dir, ['ls-files', '--others', '--exclude-standard']).catch(() => '')).split('\n')
  return [...new Set([...edited, ...added].filter(Boolean))]
}

/**
 * The merge that brought `env` into the branch checked out here: the one in progress, else the last merge commit on
 * the branch whose second parent is in `env` (found again each time: the user may amend it). Null: none.
 */
export async function envMerge(dir: string, env: string): Promise<{ sha: string; ours: string; theirs: string } | null> {
  if (await merging(dir)) return { sha: '', ours: await shaOf(dir, 'HEAD'), theirs: await shaOf(dir, 'MERGE_HEAD') }
  const sha = (await git(dir, ['rev-list', '--merges', '--first-parent', '-1', 'HEAD']).catch(() => '')).trim()
  if (!sha) return null
  const [ours, theirs] = [await shaOf(dir, `${sha}^1`), await shaOf(dir, `${sha}^2`)]
  return theirs && (await contains(dir, `refs/remotes/origin/${env}`, theirs)) ? { sha, ours, theirs } : null
}

/**
 * What was written on top of the merge: the worktree against the tree git makes of the two sides by itself, but for
 * the files that conflicted. Wherever it was put — the merge commit itself, a later commit, not committed yet.
 */
export async function beyondMerge(dir: string, ours: string, theirs: string, conflicted: string[]): Promise<Array<{ path: string; diff: string }>> {
  const m = await mergeConflicts(dir, ours, theirs)
  if (!m) return []
  const skip = new Set([...m.files, ...conflicted])
  const files = (await git(dir, ['diff', '--name-only', '--no-renames', m.tree]).catch(() => '')).split('\n').filter((f) => f && !skip.has(f))
  const out: Array<{ path: string; diff: string }> = []
  for (const f of files.slice(0, 60)) out.push({ path: f, diff: await git(dir, ['diff', '--no-color', '--no-ext-diff', '--no-renames', m.tree, '--', f]).catch(() => '') })
  // New files not in git yet.
  for (const f of (await git(dir, ['ls-files', '--others', '--exclude-standard']).catch(() => '')).split('\n').filter(Boolean).slice(0, 20)) {
    const lines = (await fs.readFile(path.join(dir, f), 'utf8').catch(() => '')).split('\n')
    out.push({ path: f, diff: `@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join('\n')}` })
  }
  return out
}

/** A file as a merge commit settled it: the combined diff against both parents. */
export async function mergeCommitDiff(dir: string, sha: string, file: string): Promise<string> {
  return git(dir, ['show', '--no-color', '--format=', '--cc', sha, '--', file]).catch(() => '')
}

/** A file as it was at the merge's common base: stage 1 during the merge, else the merge-base of the merge commit's parents. */
export async function mergeBaseText(dir: string, file: string, sha?: string): Promise<string> {
  if (!sha) return git(dir, ['show', `:1:${file}`]).catch(() => '')
  const base = (await git(dir, ['merge-base', `${sha}^1`, `${sha}^2`]).catch(() => '')).trim()
  return base ? git(dir, ['show', `${base}:${file}`]).catch(() => '') : ''
}

/** Both sides of a merge, whole (ours = the work's branch, theirs = the environment): stages 2 / 3 during it, else the merge commit's parents. */
export async function mergeSidesText(dir: string, file: string, sha?: string): Promise<string> {
  const [a, b] = sha ? [`${sha}^1:${file}`, `${sha}^2:${file}`] : [`:2:${file}`, `:3:${file}`]
  return `${await git(dir, ['show', a]).catch(() => '')}\n${await git(dir, ['show', b]).catch(() => '')}`
}

/* ── syncing a work's branch (rebase / merge the new code in) ───────────── */

/**
 * A detached worktree at `startSha` for syncing a branch: never the branch itself checked out, so it does not clash
 * with a task worktree on it (or the user's clone), and nothing moves on the branch until the push. Reused when there.
 */
export async function ensureSyncWorktree(repoPath: string, root: string, name: string, startSha: string): Promise<string> {
  await rootReady(root)
  const dir = path.join(root, name)
  if (await fs.stat(path.join(dir, '.git')).then(() => true).catch(() => false)) {
    if (!(await ofRepo(dir, repoPath))) throw new Error(otherRepo(dir))
    return fs.realpath(dir)
  }
  await fs.mkdir(root, { recursive: true })
  return withRepoLock(repoPath, async () => {
    await git(repoPath, ['worktree', 'prune'])
    await git(repoPath, ['worktree', 'add', '--detach', dir, startSha], { timeout: 300_000 })
    return fs.realpath(dir)
  })
}

async function gitPath(dir: string, name: string): Promise<string> {
  const p = (await git(dir, ['rev-parse', '--git-path', name])).trim()
  return path.isAbsolute(p) ? p : path.join(dir, p)
}

/** A rebase stopped in `dir` (conflict, or not continued yet). */
export async function rebasing(dir: string): Promise<boolean> {
  for (const n of ['rebase-merge', 'rebase-apply']) if (await fs.stat(await gitPath(dir, n)).then(() => true).catch(() => false)) return true
  return false
}

/** Where a stopped rebase is: commit n of total, the commit being replayed. */
export async function rebaseStep(dir: string): Promise<{ n: number; total: number; sha: string; subject: string } | null> {
  const base = await gitPath(dir, 'rebase-merge')
  const read = (f: string) => fs.readFile(path.join(base, f), 'utf8').then((x) => x.trim()).catch(() => '')
  const n = Number(await read('msgnum'))
  if (!n) return null
  const sha = (await read('stopped-sha')) || (await read('done')).split('\n').filter(Boolean).at(-1)?.split(/\s+/)[1] || ''
  const subject = sha ? (await git(dir, ['log', '-1', '--format=%s', sha]).catch(() => '')).trim() : ''
  return { n, total: Number(await read('end')) || n, sha, subject }
}

const SYNC_TIMEOUT = 300_000

/** Starts the sync: rebase onto / merge `origin/<onto>`. Stops at a conflict (left for the agent) — not an error. */
export async function startSync(dir: string, sync: { target: string; onto: string }, op: 'rebase' | 'merge'): Promise<void> {
  const from = `refs/remotes/origin/${sync.onto}`
  await git(dir, op === 'rebase' ? ['rebase', from] : ['merge', '--no-commit', '--no-ff', from], { approved: { sync }, okCodes: [1], timeout: SYNC_TIMEOUT })
}

/** The settled files staged and the rebase carried on to the next commit (stops again at the next conflict). */
export async function continueRebase(dir: string, sync: { target: string; onto: string }, files: string[]): Promise<void> {
  if (files.length) await git(dir, ['add', '--', ...files], { approved: { sync } })
  await git(dir, ['rebase', '--continue'], { approved: { sync }, okCodes: [1], timeout: SYNC_TIMEOUT })
}

/** A replayed commit left empty once settled (the branch already had it): dropped, the rebase carried on. */
export async function skipRebaseStep(dir: string, sync: { target: string; onto: string }): Promise<void> {
  await git(dir, ['rebase', '--skip'], { approved: { sync }, okCodes: [1], timeout: SYNC_TIMEOUT })
}

export async function abortSync(dir: string, sync: { target: string; onto: string }, op: 'rebase' | 'merge'): Promise<void> {
  await git(dir, [op, '--abort'], { approved: { sync } })
}

/** The merge of a sync committed (git's own message), as the user. */
export async function commitSyncMerge(dir: string, sync: { target: string; onto: string }, files: string[], message: string): Promise<string> {
  const msgFile = path.join(os.tmpdir(), `jira-logwork-sync-${process.pid}-${Date.now()}.txt`)
  await fs.writeFile(msgFile, `${message}\n`)
  try {
    if (files.length) await git(dir, ['add', '--', ...files], { approved: { sync } })
    await git(dir, ['commit', '-F', msgFile], { approved: { sync }, timeout: 120_000 })
  } finally {
    await fs.rm(msgFile, { force: true })
  }
  return headSha(dir)
}

/** Approved by the user: HEAD pushed to the branch — with a lease on the sha it started from when rewritten (rebase). */
export async function pushSync(dir: string, sync: { target: string; onto: string }, lease?: string): Promise<void> {
  const ref = `HEAD:refs/heads/${sync.target}`
  await git(dir, lease ? ['push', `--force-with-lease=refs/heads/${sync.target}:${lease}`, 'origin', ref] : ['push', 'origin', ref], { approved: { sync: { ...sync, lease, push: true } }, timeout: 180_000 })
}

/** A ref's sha on this clone ('' when it is not there). */
export async function shaOf(repoPath: string, ref: string): Promise<string> {
  return (await git(repoPath, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).catch(() => '')).trim()
}

export interface RangeEntry {
  /** = same patch · ! changed while replayed · < dropped (the new code had it) · > new. */
  status: '=' | '!' | '<' | '>'
  old: string
  new: string
  subject: string
  /** For a changed commit: the diff between its old and new patch. */
  body: string
}

/** The branch's commits before (`base..start`) and after the rebase (`onto..HEAD`), patch against patch. */
export async function rangeDiff(dir: string, start: string, onto: string): Promise<RangeEntry[]> {
  const base = (await git(dir, ['merge-base', start, onto]).catch(() => '')).trim()
  if (!base) return []
  const out = await git(dir, ['range-diff', '--no-color', '--creation-factor=95', `${base}..${start}`, `${onto}..HEAD`], { timeout: 120_000 }).catch(() => '')
  const entries: RangeEntry[] = []
  for (const line of out.split('\n')) {
    const m = /^\s*(?:-|\d+):\s+(-+|[0-9a-f]+)\s+([=!<>])\s+(?:-|\d+):\s+(-+|[0-9a-f]+)\s?(.*)$/.exec(line)
    if (m) entries.push({ status: m[2] as RangeEntry['status'], old: /^-+$/.test(m[1]) ? '' : m[1], new: /^-+$/.test(m[3]) ? '' : m[3], subject: m[4], body: '' })
    else if (entries.length) entries[entries.length - 1].body += line + '\n'
  }
  for (const e of entries) e.body = e.body.replace(/\s+$/, '')
  // A commit the conflict changed a lot is told as dropped + new: one entry, with its patch after the rebase.
  const merged: RangeEntry[] = []
  for (const e of entries) {
    const twin = e.status === '>' ? merged.find((x) => x.status === '<' && x.subject === e.subject) : undefined
    if (twin) Object.assign(twin, { status: '!', new: e.new, body: `(nội dung đổi nhiều — patch sau rebase)\n${(await git(dir, ['show', '--no-color', '--format=', e.new]).catch(() => '')).trim()}` })
    else merged.push(e)
  }
  return merged
}

/* ── moving servers (GitHub → GitLab and back) ───────────────────────────── */

/** Where origin points ('' when there is none). */
export async function originUrl(repoPath: string): Promise<string> {
  return (await git(repoPath, ['remote', 'get-url', 'origin']).catch(() => '')).trim()
}

/** The branches a URL has, name → sha (network read; the user's git credentials). */
export async function lsRemoteHeads(repoPath: string, url: string): Promise<Map<string, string>> {
  const out = await git(repoPath, ['ls-remote', '--heads', url], { timeout: 120_000 })
  const m = new Map<string, string>()
  for (const l of out.split('\n')) {
    const [sha, ref] = l.trim().split(/\s+/)
    if (sha && ref?.startsWith('refs/heads/')) m.set(ref.slice('refs/heads/'.length), sha)
  }
  return m
}

/** origin pointed at `url` — the user's click, after every branch was checked there. */
export async function setOriginUrl(repoPath: string, url: string): Promise<void> {
  await git(repoPath, ['remote', 'set-url', 'origin', url], { approved: { remote: url } })
}

/** Local branches with commits origin does not have (no upstream copy, or ahead of it): what a move would lose. */
export async function unpushedBranches(repoPath: string): Promise<Array<{ branch: string; ahead: number; noRemote: boolean }>> {
  const out = await git(repoPath, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])
  const rows: Array<{ branch: string; ahead: number; noRemote: boolean }> = []
  for (const b of out.split('\n').map((x) => x.trim()).filter(Boolean)) {
    const remote = `refs/remotes/origin/${b}`
    if (await refExists(repoPath, remote)) {
      const ahead = Number((await git(repoPath, ['rev-list', '--count', `${remote}..refs/heads/${b}`]).catch(() => '0')).trim()) || 0
      if (ahead) rows.push({ branch: b, ahead, noRemote: false })
    } else {
      // Not on origin at all: only worth saying when it has commits of its own (not just a copy of a shared branch).
      const own = Number((await git(repoPath, ['rev-list', '--count', `refs/heads/${b}`, '--not', '--remotes=origin']).catch(() => '0')).trim()) || 0
      if (own) rows.push({ branch: b, ahead: own, noRemote: true })
    }
  }
  return rows
}
