/**
 * Syncing a work's branch on real git: a detached worktree at origin's sha, `rebase origin/master` stopping at a
 * conflict, settled, carried on, then HEAD pushed back with --force-with-lease — refused when someone pushed meanwhile.
 *
 * Run: npx tsx --conditions=react-server tests/coding-sync-git.mts
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { continueRebase, ensureSyncWorktree, pushSync, rangeDiff, rebaseStep, rebasing, shaOf, skipRebaseStep, startSync, unmergedFiles } from '@/lib/modules/coding/git'

const root = mkdtempSync(path.join(os.tmpdir(), 'sync-git-'))
const origin = path.join(root, 'origin.git')
const dir = path.join(root, 'work')
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, stdio: 'pipe' }).toString()
const feat = 'ctalk/feature/VT-1_x'
const sync = { target: feat, onto: 'master' }
try {
  git(root, 'init', '-q', '--bare', origin)
  git(root, 'clone', '-q', origin, dir)
  git(dir, 'config', 'user.email', 't@t')
  git(dir, 'config', 'user.name', 't')
  writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\nthree\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', 'base')
  git(dir, 'branch', '-M', 'master')
  git(dir, 'push', '-q', 'origin', 'master')
  // The feature: one commit in conflict with master's new code, one clean, one master already has.
  git(dir, 'checkout', '-qb', feat)
  writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO-feature\nthree\n')
  git(dir, 'commit', '-qam', 'feature edits two')
  writeFileSync(path.join(dir, 'c.txt'), 'c\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', 'feature adds c')
  writeFileSync(path.join(dir, 'd.txt'), 'same\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', 'feature adds d')
  git(dir, 'push', '-q', 'origin', feat)
  git(dir, 'checkout', '-q', 'master')
  writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO-master\nthree\n')
  writeFileSync(path.join(dir, 'd.txt'), 'same\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', 'master edits two, adds d')
  git(dir, 'push', '-q', 'origin', 'master')
  git(dir, 'fetch', '-q', 'origin')

  const start = await shaOf(dir, `refs/remotes/origin/${feat}`)
  assert.match(start, /^[0-9a-f]{40}$/)
  const wt = await ensureSyncWorktree(dir, path.join(root, 'wts'), 'sync_feat', start)
  assert.equal(git(wt, 'rev-parse', 'HEAD').trim(), start, 'detached at origin sha')
  assert.equal(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'master', 'the clone untouched')

  await startSync(wt, sync, 'rebase')
  assert.equal(await rebasing(wt), true, 'stopped at the conflict')
  const step = await rebaseStep(wt)
  assert.equal(step?.n, 1)
  assert.equal(step?.subject, 'feature edits two')
  assert.deepEqual(await unmergedFiles(wt), ['a.txt'])

  // The agent settles it (both intents), the app carries on.
  writeFileSync(path.join(wt, 'a.txt'), 'one\nTWO-master+feature\nthree\n')
  await continueRebase(wt, sync, ['a.txt'])
  // "adds d" is the same as master's: empty → git stops or drops it; skip whatever stops with nothing in conflict.
  for (let i = 0; i < 5 && (await rebasing(wt)) && !(await unmergedFiles(wt)).length; i++) await skipRebaseStep(wt, sync)
  assert.equal(await rebasing(wt), false, 'rebase through')
  const log = git(wt, 'log', '--format=%s', 'refs/remotes/origin/master..HEAD').trim().split('\n')
  assert.deepEqual(log, ['feature adds c', 'feature edits two'], 'commits replayed on master, the empty one dropped')

  // The review before the push: each commit before / after — changed by the conflict, kept, dropped.
  const range = await rangeDiff(wt, start, 'refs/remotes/origin/master')
  const by = Object.fromEntries(range.map((e) => [e.subject, e.status]))
  assert.deepEqual(by, { 'feature edits two': '!', 'feature adds c': '=', 'feature adds d': '<' }, JSON.stringify(range))
  assert.match(range.find((e) => e.status === '!')!.body, /TWO-master\+feature/, 'the changed patch shown')

  // Someone pushes to the feature meanwhile: the lease refuses, nothing overwritten.
  git(dir, 'checkout', '-q', feat)
  writeFileSync(path.join(dir, 'e.txt'), 'teammate\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', 'teammate')
  git(dir, 'push', '-q', 'origin', feat)
  await assert.rejects(pushSync(wt, sync, start), 'lease refuses a moved branch')
  assert.equal(git(dir, 'ls-remote', 'origin', `refs/heads/${feat}`).split('\t')[0], git(dir, 'rev-parse', 'HEAD').trim(), 'teammate commit kept')

  // Back to the sha it started from: the lease holds and the rebased history lands.
  git(dir, 'push', '-q', '--force', 'origin', `${start}:refs/heads/${feat}`)
  await pushSync(wt, sync, start)
  assert.equal(git(dir, 'ls-remote', 'origin', `refs/heads/${feat}`).split('\t')[0], git(wt, 'rev-parse', 'HEAD').trim(), 'pushed with lease')
  console.log('coding sync git: ok')
} finally {
  rmSync(root, { recursive: true, force: true })
}
