/**
 * The code-review module may review and comment — nothing else.
 *
 * Run: npx tsx tests/code-review-guard.mts
 *
 * The GitHub token it uses can usually merge, push and delete branches, and
 * the code it hands to Claude was written by someone else. These assertions
 * pin the allowlists in lib/modules/code-review/guard.ts so that widening one
 * is a deliberate, visible change.
 */
import {
  DISALLOWED_TOOLS,
  ISOLATION_FLAGS,
  assertConfluenceRequest,
  assertJiraRequest,
  assertGitArgs,
  assertGithubRequest,
  assertGitlabRequest,
  assertGraphql,
  reviewEnv,
} from '@/lib/modules/code-review/guard'

let n = 0
let bad = 0
const ok = (fn: () => void, m: string) => {
  n++
  try {
    fn()
  } catch (e) {
    bad++
    console.log('FAIL (threw)', m, '—', (e as Error).message)
  }
}
const no = (fn: () => void, m: string) => {
  n++
  try {
    fn()
    bad++
    console.log('FAIL (allowed)', m)
  } catch {}
}
const R = '/repos/atthetalk/viptalk-ios-x'

// GitHub: reads pass, only the four comment/review endpoints may be written.
ok(() => assertGithubRequest('GET', `${R}/pulls?state=open`), 'list PRs')
ok(() => assertGithubRequest('POST', `${R}/pulls/12/comments`, { body: 'x' }), 'inline comment')
ok(() => assertGithubRequest('POST', `${R}/pulls/12/comments/99/replies`, { body: 'x' }), 'reply')
ok(() => assertGithubRequest('POST', `${R}/issues/12/comments`, { body: 'x' }), 'PR conversation comment')
ok(() => assertGithubRequest('POST', `${R}/pulls/12/reviews`, { event: 'COMMENT' }), 'review: comment')
ok(() => assertGithubRequest('POST', `${R}/pulls/12/reviews`, { event: 'REQUEST_CHANGES' }), 'review: request changes')
no(() => assertGithubRequest('POST', `${R}/pulls/12/reviews`, { event: 'APPROVE' }), 'review: approve (can trigger auto-merge)')
no(() => assertGithubRequest('POST', `${R}/pulls/12/reviews`, {}), 'review without event (= pending/unknown)')
no(() => assertGithubRequest('PUT', `${R}/pulls/12/merge`), 'merge PR')
no(() => assertGithubRequest('PATCH', `${R}/pulls/12`, { state: 'closed' }), 'close PR')
no(() => assertGithubRequest('DELETE', `${R}/git/refs/heads/feature`), 'delete branch')
no(() => assertGithubRequest('POST', `${R}/git/refs`, {}), 'create ref')
no(() => assertGithubRequest('PUT', `${R}/contents/a.swift`, {}), 'commit a file')
no(() => assertGithubRequest('POST', `${R}/merges`, {}), 'merge branches')
no(() => assertGithubRequest('POST', `${R}/pulls/12/update-branch`, {}), 'update PR branch')
no(() => assertGithubRequest('PATCH', `${R}/pulls/comments/99`, {}), 'edit someone\'s comment')
no(() => assertGithubRequest('DELETE', `${R}/pulls/comments/99`), 'delete a comment')
no(() => assertGithubRequest('POST', `${R}/pulls/12/comments/../../merge`, {}), 'path trick')

ok(() => assertGraphql('query($o: String!) { viewer { login } }'), 'graphql query')
ok(() => assertGraphql('mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { id } } }'), 'resolve thread')
ok(() => assertGraphql('mutation($id: ID!) { unresolveReviewThread(input: { threadId: $id }) { thread { id } } }'), 'unresolve thread')
no(() => assertGraphql('mutation { mergePullRequest(input: { pullRequestId: "x" }) { clientMutationId } }'), 'graphql merge')
no(() => assertGraphql('mutation { enablePullRequestAutoMerge(input: { pullRequestId: "x" }) { clientMutationId } }'), 'graphql auto-merge')
no(() => assertGraphql('mutation { deleteRef(input: { refId: "x" }) { clientMutationId } }'), 'graphql delete ref')
no(() => assertGraphql('mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { id } } mergePullRequest(input: { pullRequestId: "x" }) { clientMutationId } }'), 'graphql smuggled second mutation')

// Git run by the app.
ok(() => assertGitArgs(['fetch', 'origin', '+refs/heads/*:refs/remotes/origin/*']), 'fetch all')
ok(() => assertGitArgs(['fetch', 'origin', '+refs/pull/7/head:refs/review/pr-7', '+refs/heads/main:refs/remotes/origin/main']), 'fetch PR')
ok(() => assertGitArgs(['worktree', 'add', '--detach', '--force', '/tmp/x', 'abc']), 'worktree add')
ok(() => assertGitArgs(['diff', '-U3', 'a', 'b']), 'diff')
for (const cmd of ['push', 'commit', 'reset', 'checkout', 'merge', 'rebase', 'branch', 'tag', 'remote', 'config', 'update-ref', 'pull', 'clean']) {
  no(() => assertGitArgs([cmd, 'origin']), `git ${cmd}`)
}
no(() => assertGitArgs(['fetch', 'origin', 'feature:main']), 'fetch into a local branch')
no(() => assertGitArgs(['fetch', 'origin', '+refs/heads/x:refs/heads/x']), 'fetch into refs/heads')
no(() => assertGitArgs(['worktree', 'move', 'a', 'b']), 'worktree move')

/* ── tự review: hai khe vừa nới, và mọi thứ quanh chúng vẫn đóng ────────── */
//
// Nới một rào an toàn thì phải test đúng cái khe đã nới, không thì lần sau
// không ai biết khe ấy rộng tới đâu.

// `stash create` là dạng stash duy nhất không đổi gì của người dùng: không
// nhánh, không index, không cây làm việc, không thêm mục vào `git stash list`.
ok(() => assertGitArgs(['stash', 'create']), 'stash create')
for (const sub of ['push', 'pop', 'apply', 'drop', 'clear', 'store', 'save', 'branch']) {
  no(() => assertGitArgs(['stash', sub]), `git stash ${sub}`)
}
no(() => assertGitArgs(['stash']), 'stash trần, không nói rõ làm gì')

// Nguồn fetch được phép là một đường dẫn tuyệt đối — clone làm việc của chính
// người dùng. Fetch chỉ đọc ở phía nguồn.
ok(
  () => assertGitArgs(['fetch', '--no-tags', '/Volumes/Wind/Repo/ios-x', '+ctalk/feature/x:refs/review/self-1-head']),
  'fetch từ clone làm việc',
)
ok(
  () => assertGitArgs(['fetch', '--no-tags', '/Volumes/Wind/Repo/ios-x', '+abc123:refs/review/self-1-head']),
  'fetch thẳng một sha từ clone làm việc',
)
// Nhưng đích đến vẫn siết đúng như cũ: nới nguồn không nới đích.
no(
  () => assertGitArgs(['fetch', '/Volumes/Wind/Repo/ios-x', '+refs/heads/x:refs/heads/x']),
  'fetch từ clone làm việc vào refs/heads',
)
no(
  () => assertGitArgs(['fetch', '/Volumes/Wind/Repo/ios-x', 'feature:main']),
  'fetch từ clone làm việc vào một nhánh cục bộ',
)
// Và một nguồn không phải đường dẫn tuyệt đối vẫn phải mang refspec hợp lệ.
no(() => assertGitArgs(['fetch', 'https://github.com/x/y', 'main']), 'fetch từ URL lạ, không refspec')

// Claude on untrusted code.
for (const c of ['git push', 'git commit', 'git reset', 'gh', 'curl', 'rm']) {
  n++
  if (!DISALLOWED_TOOLS.includes(`Bash(${c}:*)`)) {
    bad++
    console.log('FAIL not denied:', c)
  }
}
n++
if (!ISOLATION_FLAGS.join(' ').includes('--setting-sources user') || !ISOLATION_FLAGS.includes('--strict-mcp-config') || !ISOLATION_FLAGS.includes('dontAsk')) {
  bad++
  console.log('FAIL isolation flags', ISOLATION_FLAGS)
}
const env = reviewEnv({ PATH: '/bin', GITHUB_TOKEN: 't', GH_TOKEN: 't', SSH_AUTH_SOCK: '/s', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'x' } as unknown as NodeJS.ProcessEnv)
n++
if (env.GITHUB_TOKEN || env.GH_TOKEN || env.SSH_AUTH_SOCK || env.PATH !== '/bin') {
  bad++
  console.log('FAIL env still carries secrets', env)
}
const cfg = Object.fromEntries(
  Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (_, i) => [env[`GIT_CONFIG_KEY_${i}`], env[`GIT_CONFIG_VALUE_${i}`]]),
)
n++
if (cfg['protocol.allow'] !== 'never' || cfg['credential.helper'] !== '' || cfg.x) {
  bad++
  console.log('FAIL git config in review env', cfg)
}

// Confluence: read pages, add comments — never edit, move or delete anything.
ok(() => assertConfluenceRequest('GET', '/wiki/api/v2/pages/123?body-format=storage'), 'read a page')
ok(() => assertConfluenceRequest('GET', '/wiki/download/attachments/123/a.png'), 'download an image')
ok(() => assertConfluenceRequest('POST', '/wiki/api/v2/footer-comments'), 'footer comment / reply')
ok(() => assertConfluenceRequest('POST', '/wiki/api/v2/inline-comments'), 'inline comment / reply')
no(() => assertConfluenceRequest('PUT', '/wiki/api/v2/pages/123'), 'edit a page')
no(() => assertConfluenceRequest('DELETE', '/wiki/api/v2/pages/123'), 'delete a page')
no(() => assertConfluenceRequest('POST', '/wiki/api/v2/pages'), 'create a page')
no(() => assertConfluenceRequest('POST', '/wiki/api/v2/pages/123/labels'), 'label a page')
no(() => assertConfluenceRequest('PUT', '/wiki/api/v2/footer-comments/9'), 'edit a comment')
no(() => assertConfluenceRequest('DELETE', '/wiki/api/v2/inline-comments/9'), 'delete a comment')
no(() => assertConfluenceRequest('POST', '/wiki/rest/api/content/123/child/attachment'), 'upload an attachment')
no(() => assertConfluenceRequest('POST', '/wiki/api/v2/footer-comments/../pages'), 'path trick')
no(() => assertConfluenceRequest('GET', '/rest/api/3/issue/X-1'), 'not Confluence')

// Jira: read one ticket and its links — never edit, transition, log work or comment.
ok(() => assertJiraRequest('GET', '/rest/api/3/issue/VTL-286?fields=summary'), 'read a ticket')
ok(() => assertJiraRequest('GET', '/rest/api/3/issue/VTL-286/remotelink'), 'read its links')
no(() => assertJiraRequest('PUT', '/rest/api/3/issue/VTL-286'), 'edit a ticket')
no(() => assertJiraRequest('POST', '/rest/api/3/issue/VTL-286/transitions'), 'move a card')
no(() => assertJiraRequest('POST', '/rest/api/3/issue/VTL-286/worklog'), 'log work')
no(() => assertJiraRequest('POST', '/rest/api/3/issue/VTL-286/comment'), 'comment')
no(() => assertJiraRequest('DELETE', '/rest/api/3/issue/VTL-286'), 'delete')
no(() => assertJiraRequest('GET', '/rest/api/3/search/jql'), 'search everything')
no(() => assertJiraRequest('GET', '/rest/api/3/issue/VTL-286/../../myself'), 'path trick')

// GitLab: comments, threads, replies, resolve — nothing else.
const M = '/projects/mobile%2Fios-lite/merge_requests/12'
ok(() => assertGitlabRequest('GET', `${M}/discussions?per_page=100`), 'gitlab read')
ok(() => assertGitlabRequest('POST', `${M}/notes`, { body: 'x' }), 'gitlab MR note')
ok(() => assertGitlabRequest('POST', `${M}/discussions`, { body: 'x', position: {} }), 'gitlab new thread')
ok(() => assertGitlabRequest('POST', `${M}/discussions/6a9c1750b37d513a43987b574953fceb50b03ce7/notes`, { body: 'x' }), 'gitlab reply')
ok(() => assertGitlabRequest('PUT', `${M}/discussions/6a9c1750b37d513a43987b574953fceb50b03ce7`, { resolved: true }), 'gitlab resolve')
no(() => assertGitlabRequest('PUT', `${M}/discussions/6a9c17`, { resolved: true, body: 'x' }), 'gitlab resolve with more fields')
no(() => assertGitlabRequest('PUT', `${M}/merge`, {}), 'gitlab merge')
no(() => assertGitlabRequest('POST', `${M}/approve`, {}), 'gitlab approve')
no(() => assertGitlabRequest('PUT', M, { state_event: 'close' }), 'gitlab close MR')
no(() => assertGitlabRequest('DELETE', `${M}/notes/5`), 'gitlab delete note')
no(() => assertGitlabRequest('POST', '/projects/1/repository/branches', { branch: 'x' }), 'gitlab create branch')
no(() => assertGitlabRequest('POST', `${M}/notes/../../merge`, {}), 'gitlab path trick')

console.log(bad ? `${bad}/${n} failed` : `code-review guard: ${n} ok`)
process.exit(bad ? 1 : 0)
