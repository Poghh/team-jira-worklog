/**
 * A work's branch against an environment, on real git: the conflict told before any merge (in memory), the
 * environment merged into a resolve branch and left for the agent, then the merge committed as the user approves.
 *
 * Run: npx tsx --conditions=react-server tests/coding-resolve-git.mts
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { hasMarkers } from '@/lib/modules/coding/conflict-text'
import { beyondMerge, commitFiles, envMerge, diffFiles, mergeConflicts, mergeEnv, mergeMessage, merging, unmergedFiles, worktreeEdits } from '@/lib/modules/coding/git'

const root = mkdtempSync(path.join(os.tmpdir(), 'resolve-git-'))
const origin = path.join(root, 'origin.git')
const dir = path.join(root, 'work')
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, stdio: 'pipe' }).toString()
try {
  git(root, 'init', '-q', '--bare', origin)
  git(root, 'clone', '-q', origin, dir)
  git(dir, 'config', 'user.email', 't@t')
  git(dir, 'config', 'user.name', 't')
  writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\nthree\n')
  writeFileSync(path.join(dir, 'b.txt'), 'b\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', 'base')
  git(dir, 'branch', '-M', 'master')
  git(dir, 'push', '-q', 'origin', 'master')
  // develop changes line two; the feature changes it differently and adds a file.
  git(dir, 'checkout', '-qb', 'develop')
  writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO-develop\nthree\n')
  git(dir, 'commit', '-qam', 'develop change')
  git(dir, 'push', '-q', 'origin', 'develop')
  git(dir, 'checkout', '-q', 'master')
  git(dir, 'checkout', '-qb', 'ctalk/feature/VT-1_x')
  writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO-feature\nthree\n')
  writeFileSync(path.join(dir, 'c.txt'), 'c\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', 'feature change')
  git(dir, 'push', '-q', 'origin', 'ctalk/feature/VT-1_x')
  git(dir, 'fetch', '-q', 'origin')

  const m = await mergeConflicts(dir, 'refs/remotes/origin/develop', 'refs/remotes/origin/ctalk/feature/VT-1_x')
  assert.deepEqual(m?.files, ['a.txt'], 'conflict told in memory')
  assert.equal(git(dir, 'status', '--porcelain'), '', 'nothing moved by the check')
  const clean = await mergeConflicts(dir, 'refs/remotes/origin/master', 'refs/remotes/origin/ctalk/feature/VT-1_x')
  assert.deepEqual(clean?.files, [], 'no conflict with master')

  // The resolve branch: cut from the work's branch, the environment merged in.
  const br = 'ctalk/resolve/VT-1_develop'
  git(dir, 'checkout', '-qb', br, 'origin/ctalk/feature/VT-1_x')
  const files = await mergeEnv(dir, br, 'develop')
  assert.deepEqual(files, ['a.txt'], 'merge leaves the conflict')
  assert.equal(await merging(dir), true, 'merge in progress')
  assert.deepEqual(await unmergedFiles(dir), ['a.txt'], 'unmerged in the index')
  assert.match(await mergeMessage(dir), /Merge remote-tracking branch 'origin\/develop'/, 'git prepared the message')
  await assert.rejects(mergeEnv(dir, 'ctalk/task/VT-1', 'develop'), /merge/, 'merge on a task branch refused by the guard')

  // The agent settles it (both sides kept) and adds a file.
  writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO-develop\nTWO-feature\nthree\n')
  writeFileSync(path.join(dir, 'd.txt'), 'd\n')
  assert.equal(hasMarkers('one\nTWO-develop\nTWO-feature\nthree\n'), false, 'settled')
  assert.deepEqual((await worktreeEdits(dir)).sort(), ['a.txt', 'd.txt'], 'edits beside what the merge staged')
  assert.match(await diffFiles(dir, ['a.txt']), /diff --cc a.txt/, 'combined diff while merging')

  await commitFiles(dir, ['a.txt', 'd.txt'], "Merge remote-tracking branch 'origin/develop' into ctalk/resolve/VT-1_develop")
  assert.equal(await merging(dir), false, 'merge committed')
  assert.equal(git(dir, 'rev-list', '--parents', '-n', '1', 'HEAD').trim().split(' ').length, 3, 'a merge commit (two parents)')
  assert.equal(git(dir, 'status', '--porcelain'), '', 'nothing left')

  // Changed for the environment outside the conflicts: found in the merge commit itself, amended in, or not committed.
  const m1 = await envMerge(dir, 'develop')
  assert.equal(m1?.sha, git(dir, 'rev-parse', 'HEAD').trim())
  const beyond = async () => (await beyondMerge(dir, m1!.ours, m1!.theirs, ['a.txt'])).map((x) => x.path).sort()
  assert.deepEqual(await beyond(), ['d.txt'], 'the conflicted file is not one of them')
  writeFileSync(path.join(dir, 'b.txt'), 'b2\n')
  writeFileSync(path.join(dir, 'e.txt'), 'e\n')
  assert.deepEqual(await beyond(), ['b.txt', 'd.txt', 'e.txt'], 'not committed yet')
  git(dir, 'add', '.')
  git(dir, 'commit', '-q', '--amend', '--no-edit')
  assert.deepEqual(await beyond(), ['b.txt', 'd.txt', 'e.txt'], 'amended into the merge')
  assert.notEqual((await envMerge(dir, 'develop'))?.sha, m1?.sha, 'the merge found again after an amend')
  console.log('coding resolve git: ok')
} finally {
  rmSync(root, { recursive: true, force: true })
}
