/**
 * The Coding module's limits: the agent never commits or pushes; the app does
 * only with the user's approval, to the task's own branch, never forced.
 *
 * Run: npx tsx tests/coding-guard.mts
 */
import { type CodingApproval, AGENT_ALLOWED_TOOLS, AGENT_DISALLOWED_TOOLS, ForbiddenAction, assertCodingGit, cleanCommitMessage, isAppBranch, isTaskBranch, resolveEnvOf, secretsIn, taskPrefixes } from '@/lib/modules/coding/guard'
import { folderIssue, isFeatureBranch, parentRule, parentSyncAdvice, parseAgentResult, prTarget, suggestBranch, taskSyncAdvice } from '@/lib/modules/coding/model'
import { INVESTIGATE_ALLOWED_TOOLS } from '@/lib/modules/coding/guard'

let n = 0
let bad = 0
function eq(a: unknown, b: unknown, m: string) {
  n++
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    bad++
    console.log('FAIL', m, '\n  got: ', JSON.stringify(a), '\n  want:', JSON.stringify(b))
  }
}
const blocked = (args: string[], approved?: CodingApproval) => {
  try {
    assertCodingGit(args, approved)
    return false
  } catch (e) {
    return e instanceof ForbiddenAction
  }
}

// Cherry-pick (the user's "Lấy code mockup"): only approved, onto a task branch, only "-x <sha>…" / "--abort".
eq(blocked(['cherry-pick', '-x', 'abc1234']), true, 'cherry-pick without approval')
eq(blocked(['cherry-pick', '-x', 'abc1234', 'def5678'], { commit: 'ctalk/task/VT-1_x' }), false, 'cherry-pick approved')
eq(blocked(['cherry-pick', '--abort'], { commit: 'ctalk/task/VT-1_x' }), false, 'cherry-pick abort')
eq(blocked(['cherry-pick', '-x', 'abc1234'], { commit: 'master' }), true, 'cherry-pick onto master')
eq(blocked(['cherry-pick', '-x', 'HEAD~1'], { commit: 'ctalk/task/VT-1_x' }), true, 'cherry-pick a ref, not a sha')
eq(blocked(['cherry-pick', 'abc1234'], { commit: 'ctalk/task/VT-1_x' }), true, 'cherry-pick without -x')
eq(blocked(['cherry-pick', '-x', '--strategy=ours', 'abc1234'], { commit: 'ctalk/task/VT-1_x' }), true, 'cherry-pick with options')

// Reset (the user's «Đưa worktree về bản origin»): only approved, a task branch, only to its own origin copy.
eq(blocked(['reset', '--hard', 'refs/remotes/origin/ctalk/task/VT-1_x']), true, 'reset without approval')
eq(blocked(['reset', '--hard', 'refs/remotes/origin/ctalk/task/VT-1_x'], { commit: 'ctalk/task/VT-1_x' }), false, 'reset approved')
eq(blocked(['reset', '--hard', 'refs/remotes/origin/master'], { commit: 'ctalk/task/VT-1_x' }), true, 'reset to another branch')
eq(blocked(['reset', '--hard', 'refs/remotes/origin/master'], { commit: 'master' }), true, 'reset master')
eq(blocked(['reset', '--soft', 'refs/remotes/origin/ctalk/task/VT-1_x'], { commit: 'ctalk/task/VT-1_x' }), true, 'reset soft')
eq(blocked(['reset', '--hard', 'HEAD~3'], { commit: 'ctalk/task/VT-1_x' }), true, 'reset to a commit')

// Reads and worktrees pass.
eq(blocked(['status', '--porcelain=v1']), false, 'status')
eq(blocked(['diff', '--no-index', '--', '/dev/null', 'a.swift']), false, 'diff new file')
eq(blocked(['fetch', 'origin', '+refs/heads/*:refs/remotes/origin/*']), false, 'fetch remotes')
eq(blocked(['fetch', 'origin', 'main:main']), true, 'fetch into local branch')
const pull = (ref: string) => ['merge', '--ff-only', `refs/remotes/origin/${ref}`]
eq(blocked(pull('ctalk/task/VT-1_x'), { commit: 'ctalk/task/VT-1_x' }), false, 'pull the task branch forward, on a click')
eq(blocked(pull('ctalk/task/VT-1_x')), true, 'pull without the click')
eq(blocked(['merge', 'refs/remotes/origin/ctalk/task/VT-1_x'], { commit: 'ctalk/task/VT-1_x' }), true, 'a merge that is not forward only')
eq(blocked(pull('ctalk/develop'), { commit: 'ctalk/task/VT-1_x' }), true, 'pull another branch')
eq(blocked(pull('ctalk/develop'), { commit: 'ctalk/develop' }), true, 'pull into a shared branch')
eq(blocked(['worktree', 'add', '-b', 'ctalk/task/VT-1_x', '/w', 'origin/ctalk/feature/VT-0']), false, 'worktree new task branch')
eq(blocked(['worktree', 'add', '-b', 'develop', '/w', 'origin/develop']), true, 'worktree branch develop')
eq(blocked(['worktree', 'add', '-B', 'ctalk/task/VT-1_x', '/w', 'origin/x']), true, 'worktree -B reset')
eq(blocked(['config', '--get', 'user.email']), false, 'read user.email')
eq(blocked(['config', 'user.email', 'x@y']), true, 'set config')

// Commit / push only with the click's approval, and only in shape.
eq(blocked(['add', '--', 'a.swift']), true, 'add without approval')
eq(blocked(['add', '--', 'a.swift'], { commit: 'ctalk/task/VT-1_x' }), false, 'add approved')
eq(blocked(['add', '-A'], { commit: 'ctalk/task/VT-1_x' }), true, 'add -A')
eq(blocked(['commit', '-F', '/tmp/m'], { commit: 'ctalk/task/VT-1_x' }), false, 'commit approved')
eq(blocked(['commit', '-F', '/tmp/m']), true, 'commit without approval')
eq(blocked(['commit', '--amend', '-F', '/tmp/m'], { commit: 'ctalk/task/VT-1_x' }), true, 'amend')
// Folding into the last commit: only when the user chose it (commitFiles checks the commit is on no remote).
eq(blocked(['commit', '--amend', '-F', '/tmp/m'], { commit: 'ctalk/task/VT-1_x', amend: true }), false, 'amend the user chose')
eq(blocked(['commit', '--amend', '-F', '/tmp/m'], { commit: 'ctalk/feature/VT-100_x', amend: true }), true, 'amend on a feature branch')
eq(blocked(['commit', '--amend', '--no-edit'], { commit: 'ctalk/task/VT-1_x', amend: true }), true, 'amend without a message file')
eq(blocked(['push', '-u', 'origin', 'ctalk/task/VT-1_x:refs/heads/ctalk/task/VT-1_x'], { push: 'ctalk/task/VT-1_x' }), false, 'push task branch')
eq(blocked(['push', '-u', 'origin', 'ctalk/task/VT-1_x:refs/heads/ctalk/task/VT-1_x']), true, 'push without approval')
eq(blocked(['push', '-f', 'origin', 'ctalk/task/VT-1_x:refs/heads/ctalk/task/VT-1_x'], { push: 'ctalk/task/VT-1_x' }), true, 'force push')
eq(blocked(['push', '-u', 'origin', 'ctalk/task/VT-1_x:refs/heads/develop'], { push: 'ctalk/task/VT-1_x' }), true, 'push to another ref')
eq(blocked(['push', '-u', 'origin', 'ctalk/develop:refs/heads/ctalk/develop'], { push: 'ctalk/develop' }), true, 'push shared branch')
eq(blocked(['reset', '--hard']), true, 'reset')
eq(blocked(['checkout', 'develop']), true, 'checkout')
eq(blocked(['branch', '-D', 'x']), true, 'branch delete')

eq(isTaskBranch('ctalk/task/VT-2459_rotate-key'), true, 'task branch')
eq(isTaskBranch('ctalk/develop'), false, 'integration branch')
eq(isTaskBranch('ctalk/task/../develop'), false, 'dots')
eq(isTaskBranch('ctalk/task/_man-khoi-phuc'), false, 'no task key')
eq(isTaskBranch('ctalk/resolve/VT-245_ctalk-develop'), false, 'resolve branch not allowed')
eq(isTaskBranch('ctalk/feature/VT-100_video-call'), false, 'feature branch not allowed')
eq(isTaskBranch('hir/task/VT-1'), false, 'other team not allowed')
eq(blocked(['commit', '-F', '/tmp/m'], { commit: 'ctalk/feature/VT-100_x' }), true, 'commit on feature branch')
eq(blocked(['add', '--', 'a'], { commit: 'develop' }), true, 'add on develop')
eq(blocked(['worktree', 'add', '-b', 'ctalk/bugfix/VT-1', '/w', 'origin/master']), true, 'create bugfix branch')
eq(blocked(['push', '-u', 'origin', 'ctalk/bugfix/VT-1:refs/heads/ctalk/bugfix/VT-1'], { push: 'ctalk/bugfix/VT-1' }), true, 'push bugfix branch')
eq(suggestBranch('ctalk/develop', '', 'Màn khôi phục', 'VT-2451'), 'ctalk/task/VT-2451_man-khoi-phuc', 'no key, parent from feature')

// The agent can edit but never commit / push.
eq(AGENT_ALLOWED_TOOLS.some((t) => /git (commit|push|add)/.test(t)), false, 'agent allowed has no commit')
// Simulators: list any, create only its own («Agent …»); never boot / install / erase / delete.
eq(AGENT_ALLOWED_TOOLS.filter((t) => t.includes('simctl') && !t.includes('simctl list')).every((t) => /simctl create ["']Agent:\*\)$/.test(t)), true, 'agent simctl: create Agent only')
eq(AGENT_ALLOWED_TOOLS.some((t) => /simctl (boot|install|erase|delete|launch)/.test(t)), false, 'agent simctl: no boot/install')
eq(['Bash(git commit:*)', 'Bash(git push:*)', 'Bash(git add:*)', 'Bash(git reset:*)'].every((t) => AGENT_DISALLOWED_TOOLS.includes(t)), true, 'agent denied commit/push')

eq(cleanCommitMessage('feat(VT-1): add x\n\nWhy it matters.\n\nCo-Authored-By: Claude <noreply@anthropic.com>\n🤖 Generated with [Claude Code](https://claude.com/claude-code)\n'), 'feat(VT-1): add x\n\nWhy it matters.', 'strip trailers')
eq(cleanCommitMessage('fix(VT-2): handle nil\nSigned-off-by: a <b>'), 'fix(VT-2): handle nil', 'strip sign-off')

eq(secretsIn('+++ b/a.swift\n+let token = "ghp_abcdefghijklmnopqrstuvwxyz0123456789"\n').map((s) => s.kind), ['GitHub token'], 'secret token')
eq(secretsIn('+++ b/a.swift\n+let name = "hello"\n').length, 0, 'no secret')

eq(suggestBranch('ctalk/feature/VT-2451_simplify', 'VT-2460', 'Màn khôi phục mật khẩu'), 'ctalk/task/VT-2460', 'task branch with key')
eq(suggestBranch('ctalk/feature/VT-2451_simplify', '', 'Màn khôi phục mật khẩu'), 'ctalk/task/VT-2451_man-khoi-phuc-mat-khau', 'task branch without key')
eq(cleanCommitMessage('fix(chat): fix avatar not updating\n\nRef: VT-245\nCo-Authored-By: x <y>'), 'fix(chat): fix avatar not updating\n\nRef: VT-245', 'keep Ref, drop co-author')
eq(folderIssue('status/tankadev.md'), '', 'status ok')
eq(folderIssue('status/tankadev (1).md') !== '', true, 'drive duplicate')
eq(folderIssue('decisions/20261205-1407-tankadev-banner-only.md'), '', 'decision ok')
eq(folderIssue('test-tools/het-phien/panel.html'), '', 'a test tool panel is ok')
eq(folderIssue('decisions/banner.md'), 'sai quy ước đặt tên', 'decision bad name')
eq(parseAgentResult({ status: 'done', summary: 'x', commits: [{ message: 'feat: a', files: ['a'] }, { message: '', files: ['b'] }] })?.commits.length, 1, 'drop empty commit')
eq(parseAgentResult({ status: 'nope' }), null, 'bad status')

eq(isFeatureBranch('ctalk/feature/VT-100_video-call'), true, 'feature base ok')
eq(isFeatureBranch('ctalk/develop'), false, 'develop is not a feature base')
eq(isFeatureBranch('ctalk/task/VT-1'), false, 'task is not a feature base')

eq(suggestBranch('ctalk/bugfix/VT-245', 'VT-245', 'Fix avatar'), 'ctalk/task/VT-245_fix-avatar', 'bug task with the bug key gets a description')
eq(suggestBranch('ctalk/bugfix/VT-245', 'VT-250', 'x'), 'ctalk/task/VT-250', 'bug sub-task with its own key')
eq(suggestBranch('', 'VT-300', 'Improve list'), 'ctalk/task/VT-300', 'improve task from master')
eq(parentRule('bugfix').matches('ctalk/bugfix/VT-245'), true, 'bugfix parent')
eq(parentRule('bugfix').matches('ctalk/bugfix/VT-245_x'), false, 'bugfix parent has no description')
eq(parentRule('hotfix').matches('ctalk/hotfix/VT-9'), true, 'hotfix parent')
eq(parentRule('improve').matches('master'), true, 'improve from master')
eq(parentRule('bugfix').suggest('VT-245', 'x'), 'ctalk/bugfix/VT-245', 'suggest bugfix name')
eq(prTarget('improve', 'master'), 'ctalk/develop', 'improve PR target')
eq(prTarget('bugfix', 'ctalk/bugfix/VT-245'), 'ctalk/bugfix/VT-245', 'bug task PR into bugfix branch')
eq(INVESTIGATE_ALLOWED_TOOLS.some((t) => ['Edit', 'Write', 'MultiEdit'].includes(t)), false, 'investigation cannot edit')
eq(folderIssue('investigations/20261205-1430-tankadev-VT-245.md'), '', 'investigation file name')

// Syncing master (rules v6 §2).
eq(parentSyncAdvice({ branch: 'ctalk/feature/VT-1_x', masterAhead: 0, mergedToIntegration: false, openSubtasks: 0 }).action, 'none', 'master not ahead')
eq(parentSyncAdvice({ branch: 'ctalk/feature/VT-1_x', masterAhead: 3, mergedToIntegration: false, openSubtasks: 0 }).action, 'rebase', 'never merged → rebase')
eq(parentSyncAdvice({ branch: 'ctalk/feature/VT-1_x', masterAhead: 3, mergedToIntegration: true, openSubtasks: 2 }).action, 'merge', 'merged to ctalk/develop → merge')
eq(parentSyncAdvice({ branch: 'ctalk/feature/VT-1_x', masterAhead: 3, mergedToIntegration: false, openSubtasks: 1 }).action, 'wait', 'open subtasks → wait')
eq(parentSyncAdvice({ branch: 'b', masterAhead: 1, mergedToIntegration: false, openSubtasks: 0 }).commands.includes('--force-with-lease'), true, 'rebase uses force-with-lease')
eq(parentSyncAdvice({ branch: 'b', masterAhead: 2, mergedToIntegration: true, openSubtasks: 0, from: 'develop', how: 'rebase' }).commands.includes('git rebase origin/develop'), true, 'classic: always rebase develop')
eq(parentSyncAdvice({ branch: 'b', masterAhead: 2, mergedToIntegration: false, openSubtasks: 1, from: 'develop', how: 'rebase' }).action, 'wait', 'classic: open subtasks still wait')
eq(parentSyncAdvice({ branch: 'b', masterAhead: 2, mergedToIntegration: false, openSubtasks: 0, how: 'merge' }).action, 'merge', 'always merge')
eq(taskSyncAdvice({ branch: 'ctalk/task/VT-2', parent: 'ctalk/feature/VT-1_x', parentAhead: 2, parentBehindMaster: 0 }).commands.includes('git rebase origin/ctalk/feature/VT-1_x'), true, 'task rebases from parent')
eq(taskSyncAdvice({ branch: 'ctalk/task/VT-2', parent: 'p', parentAhead: 0, parentBehindMaster: 5 }).action, 'none', 'task up to date with parent')

// Branch prefix per repo (iOS Classic: none).
eq(parentRule('feature', '').matches('feature/VT-4551_fr-per'), true, 'classic: feature/<KEY>_x')
eq(parentRule('feature', '').matches('ctalk/feature/VT-6845_chat'), true, 'classic: ctalk/feature still ok')
eq(parentRule('feature').matches('feature/VT-4551_fr-per'), false, 'default: feature/ without ctalk refused')
eq(parentRule('feature', '').suggest('VT-9', 'Chat folder'), 'feature/VT-9_chat-folder', 'classic suggestion')
eq(parentRule('bugfix', '').matches('bugfix/VT-1'), true, 'classic: bugfix/<KEY>')

// Task branches per repo prefix: Classic (no prefix) may use task/<KEY>, others only ctalk/task/.
eq(isTaskBranch('task/VT-12_x'), false, 'default refuses task/ without ctalk')
eq(isTaskBranch('task/VT-12_x', taskPrefixes('')), true, 'classic: task/<KEY>')
eq(isTaskBranch('ctalk/task/VT-12', taskPrefixes('')), true, 'classic: ctalk/task still ok')
eq(isTaskBranch('feature/VT-12', taskPrefixes('')), false, 'classic: feature/ never')
eq(isTaskBranch('develop', taskPrefixes('')), false, 'classic: develop never')
eq(suggestBranch('feature/VT-1_x', 'VT-2', 't', 'VT-1', ''), 'task/VT-2', 'classic suggestion')
eq(suggestBranch('ctalk/feature/VT-1_x', 'VT-2', 't', 'VT-1'), 'ctalk/task/VT-2', 'default suggestion')
eq(blocked(['commit', '-F', 'm'], { commit: 'task/VT-2' }), true, 'commit task/ without the repo allowing it')
eq(blocked(['commit', '-F', 'm'], { commit: 'task/VT-2', prefixes: taskPrefixes('') }), false, 'classic: commit task/ allowed')
eq(blocked(['push', '-u', 'origin', 'feature/VT-2:refs/heads/feature/VT-2'], { push: 'feature/VT-2', prefixes: taskPrefixes('') }), true, 'classic: push feature/ blocked')
eq(blocked(['push', '-u', 'origin', 'task/VT-2:refs/heads/task/VT-2'], { push: 'task/VT-2', prefixes: taskPrefixes('') }), false, 'classic: push task/ allowed')
eq(blocked(['worktree', 'add', '-b', 'task/VT-2', '/tmp/x', 'origin/feature/VT-1'], { prefixes: taskPrefixes('') }), false, 'classic: new task/ worktree')
eq(blocked(['worktree', 'add', '-b', 'task/VT-2', '/tmp/x', 'origin/feature/VT-1']), true, 'default: task/ worktree blocked')

// Resolve branches (rules §5): <prefix>resolve/<KEY>_<env, / → ->, only for the three environments.
eq(resolveEnvOf('ctalk/resolve/VT-6845_ctalk-develop'), 'ctalk/develop', 'resolve → ctalk/develop')
eq(resolveEnvOf('ctalk/resolve/VT-6845_develop'), 'develop', 'resolve → develop')
eq(resolveEnvOf('ctalk/resolve/VT-6845_staging'), 'staging', 'resolve → staging')
eq(resolveEnvOf('ctalk/resolve/VT-6845_master'), '', 'no resolve branch for master')
eq(resolveEnvOf('ctalk/resolve/tasks-management_develop'), '', 'resolve needs a task key')
eq(resolveEnvOf('resolve/VT-1_develop'), '', 'default: resolve/ without ctalk refused')
eq(resolveEnvOf('resolve/VT-1_develop', taskPrefixes('')), 'develop', 'classic: resolve/<KEY>_<env>')
eq(isAppBranch('ctalk/resolve/VT-1_staging'), true, 'resolve branch is the app\'s')
eq(isTaskBranch('ctalk/resolve/VT-1_staging'), false, 'but not a task branch')
eq(blocked(['worktree', 'add', '-b', 'ctalk/resolve/VT-1_develop', '/tmp/x', 'origin/ctalk/feature/VT-1_x']), false, 'resolve worktree')
eq(blocked(['commit', '-F', 'm'], { commit: 'ctalk/resolve/VT-1_develop' }), false, 'commit on resolve')
eq(blocked(['push', '-u', 'origin', 'ctalk/resolve/VT-1_develop:refs/heads/ctalk/resolve/VT-1_develop'], { push: 'ctalk/resolve/VT-1_develop' }), false, 'push resolve')
eq(blocked(['merge', '--no-commit', '--no-ff', 'refs/remotes/origin/develop'], { commit: 'ctalk/resolve/VT-1_develop' }), false, 'merge its own env')
eq(blocked(['merge', '--abort'], { commit: 'ctalk/resolve/VT-1_develop' }), false, 'merge abort on resolve')
eq(blocked(['merge', '--no-commit', '--no-ff', 'refs/remotes/origin/staging'], { commit: 'ctalk/resolve/VT-1_develop' }), true, 'merge another env blocked')
eq(blocked(['merge', '--no-commit', '--no-ff', 'refs/remotes/origin/develop'], { commit: 'ctalk/task/VT-1' }), true, 'merge on a task branch blocked')
eq(blocked(['merge', '--no-commit', '--no-ff', 'refs/remotes/origin/develop']), true, 'merge without approval blocked')
eq(blocked(['merge', 'refs/remotes/origin/develop'], { commit: 'ctalk/resolve/VT-1_develop' }), true, 'committing merge blocked')
eq(blocked(['merge-tree', '--write-tree', '--name-only', '--no-messages', 'a', 'b']), false, 'merge-tree reads')

// Syncing a work's branch (rules §2): rebase / merge onto origin/<onto>, push HEAD with a lease — nothing else.
const sy = { target: 'ctalk/feature/VT-1_x', onto: 'master' }
const lease = 'a'.repeat(40)
eq(blocked(['rebase', 'refs/remotes/origin/master'], { sync: sy }), false, 'sync rebase onto origin/master')
eq(blocked(['rebase', '--continue'], { sync: sy }), false, 'sync rebase --continue')
eq(blocked(['rebase', '--skip'], { sync: sy }), false, 'sync rebase --skip')
eq(blocked(['rebase', '--abort'], { sync: sy }), false, 'sync rebase --abort')
eq(blocked(['rebase', '-i', 'refs/remotes/origin/master'], { sync: sy }), true, 'interactive rebase blocked')
eq(blocked(['rebase', 'refs/remotes/origin/develop'], { sync: sy }), true, 'rebase onto another branch blocked')
eq(blocked(['rebase', 'refs/remotes/origin/master']), true, 'rebase without the click blocked')
eq(blocked(['merge', '--no-commit', '--no-ff', 'refs/remotes/origin/master'], { sync: sy }), false, 'sync merge')
eq(blocked(['add', '--', 'a.txt'], { sync: sy }), false, 'sync add files')
eq(blocked(['add', '.'], { sync: sy }), true, 'sync add without files blocked')
eq(blocked(['commit', '-F', '/tmp/m'], { sync: sy }), false, 'sync commit -F')
eq(blocked(['push', 'origin', 'HEAD:refs/heads/ctalk/feature/VT-1_x'], { sync: { ...sy, push: true } }), false, 'sync plain push')
eq(blocked(['push', `--force-with-lease=refs/heads/ctalk/feature/VT-1_x:${lease}`, 'origin', 'HEAD:refs/heads/ctalk/feature/VT-1_x'], { sync: { ...sy, push: true, lease } }), false, 'sync push with lease')
eq(blocked(['push', '--force', 'origin', 'HEAD:refs/heads/ctalk/feature/VT-1_x'], { sync: { ...sy, push: true, lease } }), true, 'plain --force blocked')
eq(blocked(['push', `--force-with-lease=refs/heads/ctalk/feature/VT-1_x:${lease}`, 'origin', 'HEAD:refs/heads/ctalk/feature/VT-1_x'], { sync: { ...sy, push: true } }), true, 'lease without approval blocked')
eq(blocked(['push', 'origin', 'HEAD:refs/heads/ctalk/feature/VT-1_x'], { sync: sy }), true, 'sync push without the click blocked')
eq(blocked(['push', 'origin', 'HEAD:refs/heads/master'], { sync: { target: 'master', onto: 'develop', push: true } }), true, 'shared branch never synced')
eq(blocked(['rebase', 'refs/remotes/origin/master'], { sync: { target: 'ctalk/develop', onto: 'master' } }), true, 'ctalk/develop never rebased')
eq(blocked(['reset', '--hard', 'HEAD'], { sync: sy }), true, 'other commands blocked while syncing')

// Deleting a resolve branch whose PR merged (the user's click).
const rb = 'ctalk/resolve/VT-1_ctalk-develop'
eq(blocked(['push', 'origin', '--delete', `refs/heads/${rb}`], { drop: rb }), false, 'drop resolve branch on origin')
eq(blocked(['branch', '-D', rb], { drop: rb }), false, 'drop resolve branch locally')
eq(blocked(['push', 'origin', '--delete', 'refs/heads/ctalk/develop'], { drop: rb }), true, 'drop another branch blocked')
eq(blocked(['branch', '-D', 'ctalk/task/VT-1'], { drop: rb }), true, 'drop a task branch blocked')
eq(blocked(['push', 'origin', '--delete', 'refs/heads/ctalk/task/VT-1'], { drop: 'ctalk/task/VT-1' }), true, 'drop approval only for resolve branches')
eq(blocked(['branch', '-D', rb]), true, 'branch -D without approval blocked')
eq(blocked(['push', 'origin', '--delete', `refs/heads/${rb}`]), true, 'push --delete without approval blocked')

// Moving servers (GitHub → GitLab): list heads of a URL, read origin, re-point origin only with the user's approval.
const gl = 'https://gitlab.example.com/mobile/ios-lite.git'
eq(blocked(['ls-remote', '--heads', gl]), false, 'ls-remote heads of a url')
eq(blocked(['ls-remote', '--heads', '--upload-pack=x']), true, 'ls-remote with an option blocked')
eq(blocked(['ls-remote', '--heads', 'https://u:p@gitlab.com/a/b.git']), true, 'ls-remote with credentials in url blocked')
eq(blocked(['remote', 'get-url', 'origin']), false, 'read origin url')
eq(blocked(['remote', 'set-url', 'origin', gl]), true, 'set-url without approval blocked')
eq(blocked(['remote', 'set-url', 'origin', gl], { remote: gl }), false, 'set-url to the approved url')
eq(blocked(['remote', 'set-url', 'origin', 'git@github.com:a/b.git'], { remote: gl }), true, 'set-url to another url blocked')
eq(blocked(['remote', 'add', 'x', gl], { remote: gl }), true, 'remote add blocked')
eq(blocked(['remote', 'set-url', 'upstream', gl], { remote: gl }), true, 'set-url of another remote blocked')
eq(blocked(['ls-remote', '--heads', 'git@gitlab.com:mobile/ios-lite.git']), false, 'ls-remote ssh url')
eq(blocked(['ls-remote', '--heads', 'https://callme@gitlab.com/mobile/ios-lite.git']), false, 'https url with a user name')

console.log(bad ? `${bad}/${n} FAILED` : `coding guard: ${n} ok`)
if (bad) process.exit(1)
