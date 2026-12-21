/**
 * One branch per parent task (a batch of unrelated fixes): which branch each task hangs off, the rows per branch,
 * the names suggested, and the team file carrying the choice.
 *
 * Run: npx tsx tests/coding-split.mts
 */
import { parentBranchName, parentOfBranch, parentRule, suggestBranch, taskMoveFrom, workBranches, type SplitBranches } from '@/lib/modules/coding/model'
import { parseTeamFile } from '@/lib/modules/coding/team-model'

let n = 0
let bad = 0
function eq(a: unknown, b: unknown, m: string) {
  n++
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    bad++
    console.log('FAIL', m, '\n  got: ', JSON.stringify(a), '\n  want:', JSON.stringify(b))
  }
}

const split: SplitBranches = {
  at: '2026-12-21T00:00:00Z',
  by: 'a',
  parents: [
    { key: 'VT-100', title: 'Crash khi mở chat', kind: 'bugfix', branches: { lite: 'ctalk/bugfix/VT-100' } },
    { key: 'VT-200', title: 'Crash gửi ảnh', kind: 'feature', branches: { lite: 'ctalk/feature/VT-200_crash-gui-anh', sdk: 'ctalk/feature/VT-200_crash-gui-anh' } },
  ],
}
const f = (s?: SplitBranches) => ({ repoId: 'lite', baseRef: 'ctalk/bugfix/VT-1', repos: JSON.stringify([{ repoId: 'lite', baseRef: 'ctalk/bugfix/VT-1' }, { repoId: 'sdk', baseRef: 'ctalk/bugfix/VT-1' }]), steps: JSON.stringify(s ? { split: s } : {}) })

// Not split: one row per repo, as before.
eq(workBranches(f()).map((w) => `${w.repoId} ${w.baseRef}`), ['lite ctalk/bugfix/VT-1', 'sdk ctalk/bugfix/VT-1'], 'no split: repo branches')
// Turned off (empty list kept with its time): same as not split.
eq(workBranches(f({ ...split, parents: [] })).length, 2, 'off: repo branches')
// Split: each parent task's branch per repo it touches, then the repo's shared branch.
eq(
  workBranches(f(split)).map((w) => `${w.repoId} ${w.baseRef} ${w.parent?.key ?? '-'}`),
  ['lite ctalk/bugfix/VT-100 VT-100', 'lite ctalk/feature/VT-200_crash-gui-anh VT-200', 'lite ctalk/bugfix/VT-1 -', 'sdk ctalk/feature/VT-200_crash-gui-anh VT-200', 'sdk ctalk/bugfix/VT-1 -'],
  'split: rows per parent and repo',
)

eq(parentOfBranch(split, 'lite', 'ctalk/bugfix/VT-100')?.key, 'VT-100', 'parent of its branch')
eq(parentOfBranch(split, 'sdk', 'ctalk/bugfix/VT-100'), undefined, 'branch of another repo is not this repo’s parent')
eq(parentOfBranch(split, 'lite', 'ctalk/bugfix/VT-1'), undefined, 'shared branch: no parent')
eq(parentOfBranch(split, 'lite', ''), undefined, 'empty base')
eq(parentOfBranch(undefined, 'lite', 'ctalk/bugfix/VT-100'), undefined, 'not split')

// Names follow the team's rules (and the repo's prefix), and pass the parent-branch check.
eq(parentBranchName('bugfix', 'VT-100', 'Crash khi mở chat'), 'ctalk/bugfix/VT-100', 'bugfix name')
eq(parentBranchName('feature', 'VT-200', 'Crash gửi ảnh'), 'ctalk/feature/VT-200_crash-gui-anh', 'feature name')
eq(parentBranchName('bugfix', 'VT-100', '', ''), 'bugfix/VT-100', 'no-prefix repo (iOS Classic)')
eq(parentRule('bugfix').matches(parentBranchName('bugfix', 'VT-100', 'x')), true, 'bugfix name passes the rule')
eq(parentRule('feature').matches(parentBranchName('feature', 'VT-200', 'Crash gửi ảnh')), true, 'feature name passes the rule')
eq(parentRule('feature').matches('ctalk/bugfix/VT-100'), false, 'bugfix branch is not a feature branch')

// A subtask of the parent task: its own task branch; the parent task done in one task: named after the parent.
eq(suggestBranch('ctalk/bugfix/VT-100', 'VT-101', 'Sửa'), 'ctalk/task/VT-101', 'subtask branch')
eq(suggestBranch('ctalk/bugfix/VT-100', 'VT-100', 'Sửa crash'), 'ctalk/task/VT-100_sua-crash', 'parent key: with description')

eq(taskMoveFrom(JSON.stringify({ src: {}, moveFrom: 'ctalk/bugfix/VT-1' })), 'ctalk/bugfix/VT-1', 'moved task: old base')
eq(taskMoveFrom(JSON.stringify({ src: {} })), '', 'not moved')
eq(taskMoveFrom('not json'), '', 'bad basis')

// Team file: carried by repo name; bad entries dropped; absent stays absent.
const team = parseTeamFile(JSON.stringify({ member: 'b', split: { at: 'x', by: 'b', parents: [{ key: 'VT-100', title: 't', kind: 'weird', branches: { 'iOS Lite': 'ctalk/bugfix/VT-100', SDK: 3 } }, { title: 'no key' }] } }))
eq(team?.split, { at: 'x', by: 'b', parents: [{ key: 'VT-100', title: 't', kind: 'bugfix', branches: { 'iOS Lite': 'ctalk/bugfix/VT-100' } }] }, 'team split parsed')
eq(parseTeamFile(JSON.stringify({ member: 'b' }))?.split, undefined, 'no split in file')

console.log(bad ? `${bad}/${n} FAILED` : `ok ${n}`)
if (bad) process.exit(1)
