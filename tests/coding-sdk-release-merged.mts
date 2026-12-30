/**
 * Once the SDK task is merged, a release of the parent branch holds its code — by a merge commit or a squash — and
 * one built before the merge, or of a shared branch, does not count.
 *
 * Run: npx tsx --conditions=react-server tests/coding-sdk-release-merged.mts
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { holdsMergedTask } from '@/lib/modules/coding/sdk-pin'

const dir = mkdtempSync(path.join(os.tmpdir(), 'sdk-rel-'))
const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' }).toString().trim()
const commit = (file: string, text: string) => {
  writeFileSync(path.join(dir, file), text)
  git('add', '-A')
  git('commit', '-qm', `${file} ${text}`)
  return git('rev-parse', 'HEAD')
}
const at = (branch: string) => git('update-ref', `refs/remotes/origin/${branch}`, 'HEAD')
const parent = 'ctalk/feature/VT-1_x'
try {
  git('init', '-q', '-b', 'master')
  git('config', 'user.email', 't@t')
  git('config', 'user.name', 't')
  commit('a', '0')
  at('master')
  for (const how of ['--squash', '--no-ff']) {
    git('checkout', '-q', '-B', 'parent', 'master')
    const before = commit('other', '1')
    git('checkout', '-q', '-B', 'task', 'master')
    commit('a', '1')
    const head = commit('a', '2')
    git('checkout', '-q', 'parent')
    git('merge', '-q', how, 'task', ...(how === '--no-ff' ? ['-m', 'merge'] : []))
    if (how === '--squash') git('commit', '-qm', 'squash')
    const merged = git('rev-parse', 'HEAD')
    const later = commit('a', '3')
    at(parent)
    assert.equal(await holdsMergedTask(dir, parent, head, merged), true, how)
    assert.equal(await holdsMergedTask(dir, parent, head, later), true, `${how}, changed again later`)
    assert.equal(await holdsMergedTask(dir, parent, head, before), false, `${how}, built before the merge`)
    assert.equal(await holdsMergedTask(dir, 'master', head, merged), false, 'a shared branch')
  }
  console.log('coding-sdk-release-merged ok')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
