/**
 * The team's PR rules (Git & Task Management Rules v6): kind, prefix, label,
 * merge method and size of a head → base pair, and the title they make.
 *
 * Run: npx tsx tests/pr-rules.mts
 */
import { mergedPrNumbers, planPr, prBody, prTitle, resolveAdvice, sizeOf, subjectText, taskKeys } from '@/lib/modules/code-review/pr-rules'

let n = 0
let bad = 0
function eq(a: unknown, b: unknown, m: string) {
  n++
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    bad++
    console.log('FAIL', m, '\n  got: ', JSON.stringify(a), '\n  want:', JSON.stringify(b))
  }
}

{
  const p = planPr('ctalk/bugfix/VT-245', 'ctalk/develop')
  eq([p.kind, p.prefix, p.label, p.merge, p.keyRequired], ['work', '[CTalk]', 'type: bugfix', 'Squash and merge', true], 'bugfix → ctalk/develop')
  eq(prTitle(p, 'Fix avatar not updating', ['VT-245']), '[CTalk] Fix avatar not updating (VT-245)', 'work title')
}
eq(planPr('ctalk/feature/VT-100_video-call', 'ctalk/develop').merge, 'Merge commit', 'feature merges with a merge commit')
eq(planPr('ctalk/task/VT-311', 'ctalk/develop').label, 'type: improve', 'task → improve label')
{
  const p = planPr('ctalk/task/VT-101', 'ctalk/feature/VT-100_video-call')
  eq([p.kind, p.prefix, p.label, p.keyRequired], ['subtask', '[Feature]', '', false], 'subtask into feature')
}
eq(planPr('ctalk/task/VT-1', 'ctalk/task/VT-2_parent').prefix, '[Improve]', 'subtask into improve')
{
  const p = planPr('ctalk/hotfix/VT-301', 'staging')
  eq([p.kind, p.prefix, p.label], ['hotfix', '[Staging][Hotfix]', 'type: hotfix'], 'hotfix → staging')
}
{
  const p = planPr('ctalk/develop', 'develop')
  eq([p.kind, p.prefix, p.label, p.merge, p.warnings.length], ['env', '[Develop]', '', 'Merge commit', 0], 'ctalk/develop → develop')
  eq(prTitle(p, 'Sync CTalk sprint 45', ['VT-1']), '[Develop] Sync CTalk sprint 45', 'env title carries no keys')
}
eq(planPr('develop', 'staging').prefix, '[Staging]', 'develop → staging')
eq(planPr('cxp/bugfix/VT-5995_merge_develop', 'develop').warnings.length, 1, 'a work branch straight into develop is flagged')
{
  const p = planPr('ctalk/resolve/VT-245_ctalk-develop', 'ctalk/develop')
  eq([p.kind, p.prefix, p.warnings.length], ['resolve', '[CTalk]', 1], 'resolve into its target')
  eq(planPr('ctalk/resolve/VT-245_staging', 'ctalk/develop').warnings.length, 2, 'resolve into the wrong target is flagged')
}
eq(planPr('feature/x', 'ctalk/develop').warnings.some((w) => w.includes('không đúng mẫu')), true, 'bad branch name')

eq(taskKeys('ctalk/bugfix/VT-245', 'fix: a\nRef: VT-245, VT-246'), ['VT-245', 'VT-246'], 'keys from branch and Ref')
eq(taskKeys('ctalk/task/VT-2451_simplify-securitykey_us-10'), ['VT-2451'], 'key before an underscore')
eq(subjectText('fix(chat): fix avatar not updating'), 'Fix avatar not updating', 'commit subject')
eq(mergedPrNumbers(['Merge pull request #2062 from a/b', '[CTalk] Fix x (VT-1) (#2070)', 'chore: y']), [2062, 2070], 'merged PRs')
eq(prTitle(planPr('ctalk/task/VT-2', 'ctalk/feature/VT-1_x'), '[CTALK] Simplify backup', ['VT-2']), '[Feature] Simplify backup (VT-2)', 'own tags replaced')
eq(prTitle(planPr('ctalk/bugfix/VT-1', 'ctalk/develop'), 'Fix x (VT-1)', ['VT-1']), '[CTalk] Fix x (VT-1)', 'keys not doubled')

eq(sizeOf([{ path: 'a.swift', added: 300, removed: 50 }, { path: 'App.xcodeproj/project.pbxproj', added: 900, removed: 0 }]).level, 'Bình thường', 'pbxproj not counted')
eq(sizeOf([{ path: 'a.swift', added: 500, removed: 0 }]).level, 'Lớn', '401–800 lines is large')
eq(sizeOf(Array.from({ length: 31 }, (_, i) => ({ path: `f${i}.swift`, added: 1, removed: 0 }))).level, 'Quá lớn', 'over 30 files')
eq(sizeOf([{ path: 'Assets.xcassets/a.imageset/a.png', added: 0, removed: 0 }, { path: 'Generated/Strings.swift', added: 2000, removed: 0 }]).lines, 0, 'assets and generated code not counted')

{
  const r = resolveAdvice('ctalk/bugfix/VT-245', 'ctalk/develop', [])
  eq(r.kind === 'branch' && r.branch, 'ctalk/resolve/VT-245_ctalk-develop', 'resolve branch into ctalk/develop')
  eq(r.kind === 'branch' && r.commands.split('\n')[1], 'git checkout -b ctalk/resolve/VT-245_ctalk-develop origin/ctalk/bugfix/VT-245', 'cut from the work branch')
  const f = resolveAdvice('hir/feature/VT-400_profile', 'ctalk/develop', [])
  eq(f.kind === 'branch' && f.branch, 'hir/resolve/VT-400_ctalk-develop', 'feature: key only, team kept')
  const h = resolveAdvice('ctalk/hotfix/VT-301', 'staging', [])
  eq(h.kind === 'branch' && h.branch, 'ctalk/resolve/VT-301_staging', 'hotfix into staging')
  eq(resolveAdvice('ctalk/task/VT-101', 'ctalk/feature/VT-100_x', []).kind, 'none', 'subtask vs parent: rebase, no resolve branch')
  eq(resolveAdvice('ctalk/bugfix/VT-1', 'master', []).kind, 'none', 'master: sync, no resolve branch')
  eq(resolveAdvice('ctalk/develop', 'develop', []).kind, 'none', 'env PR: Tech Lead')
}

{
  const env = prBody({ plan: planPr('ctalk/develop', 'develop'), tickets: [], changes: [], size: null, carried: [{ number: 1, title: 'x', url: 'u' }], uiTouched: false, oldPr: '', lang: 'en' })
  eq(env.includes('## Tasks') && env.includes('## Pull requests included') && !/Danh sách|được đưa/.test(env), true, 'env body in English')
  const work = prBody({ plan: planPr('ctalk/hotfix/VT-1', 'staging'), tickets: [], changes: ['Fix x'], size: null, carried: [], uiTouched: true, oldPr: '', lang: 'en' })
  eq(/[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i.test(work), false, 'hotfix body has no Vietnamese')
  eq(prBody({ plan: planPr('ctalk/bugfix/VT-1', 'ctalk/develop'), tickets: [], changes: [], size: null, carried: [], uiTouched: false, oldPr: '' }).includes('## Thay đổi'), true, 'Vietnamese by default')
}

console.log(bad ? `${bad}/${n} failed` : `pr rules: ${n} ok`)
process.exit(bad ? 1 : 0)
