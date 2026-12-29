import 'server-only'

import * as GH from '../code-review/github'
import type { CommitRow, Discussion, GithubAccess, InlineComment, PostedComment, PullComment, PullDetail, PullSummary, ReviewEvent } from '../code-review/github'
import type { RepoPreset } from '../code-review/model'
import * as GL from './gitlab'
import { forgeOf } from '.'

/**
 * The Code review module's reads and writes on a PR / MR, per repo: GitHub or GitLab (Cấu hình → Repo → «PR / MR ở
 * đâu»). Same shapes either way, so the module's screens and prompts do not care which. Writes stay what each guard
 * allows: comments, threads, replies, (un)resolve — no approve, no merge.
 */

type Repo = Pick<RepoPreset, 'githubRepo' | 'forge' | 'gitlabProject'>

function pick(repo: Repo): { gl: string } | { gh: string } {
  const f = forgeOf(repo)
  if (f === 'gitlab') return { gl: repo.gitlabProject! }
  if (f === 'github') return { gh: repo.githubRepo }
  throw new Error(repo.forge === 'gitlab' ? 'Repo chưa điền GitLab project (group/name) trong Cấu hình.' : 'Repo chưa điền owner/name GitHub trong Cấu hình.')
}

export const listOpenPulls = (r: Repo): Promise<PullSummary[]> => {
  const p = pick(r)
  return 'gl' in p ? GL.listOpenMergeRequests(p.gl) : GH.listOpenPulls(p.gh)
}
export const getPull = (r: Repo, n: number): Promise<PullDetail> => {
  const p = pick(r)
  return 'gl' in p ? GL.getMergeRequest(p.gl, n) : GH.getPull(p.gh, n)
}
export const pullState = (r: Repo, n: number): Promise<{ open: boolean; mergedAt: string | null }> => {
  const p = pick(r)
  return 'gl' in p ? GL.mergeRequestState(p.gl, n) : GH.pullState(p.gh, n)
}
export const listPullCommits = (r: Repo, n: number): Promise<CommitRow[]> => {
  const p = pick(r)
  return 'gl' in p ? GL.mergeRequestCommits(p.gl, n) : GH.listPullCommits(p.gh, n)
}
export const compareCommits = (r: Repo, base: string, head: string): Promise<CommitRow[]> => {
  const p = pick(r)
  return 'gl' in p ? GL.compareBranches(p.gl, base, head) : GH.compareCommits(p.gh, base, head)
}
export const listPullComments = (r: Repo, n: number): Promise<PullComment[]> => {
  const p = pick(r)
  return 'gl' in p ? GL.mergeRequestComments(p.gl, n) : GH.listPullComments(p.gh, n)
}
export const getDiscussion = (r: Repo, n: number): Promise<Discussion> => {
  const p = pick(r)
  return 'gl' in p ? GL.mergeRequestDiscussion(p.gl, n) : GH.getDiscussion(p.gh, n)
}
export const postInlineComment = (r: Repo, n: number, commitId: string, c: InlineComment): Promise<PostedComment> => {
  const p = pick(r)
  return 'gl' in p ? GL.postMergeRequestLine(p.gl, n, commitId, c) : GH.postInlineComment(p.gh, n, commitId, c)
}
export const postIssueComment = (r: Repo, n: number, body: string): Promise<PostedComment> => {
  const p = pick(r)
  return 'gl' in p ? GL.postMergeRequestNote(p.gl, n, body) : GH.postIssueComment(p.gh, n, body)
}
export const replyToComment = (r: Repo, n: number, commentId: number, body: string): Promise<PostedComment> => {
  const p = pick(r)
  return 'gl' in p ? GL.replyInMergeRequest(p.gl, n, commentId, body) : GH.replyToComment(p.gh, n, commentId, body)
}
export const submitReview = (r: Repo, n: number, input: { commitId: string; body: string; event: ReviewEvent; comments: InlineComment[] }) => {
  const p = pick(r)
  return 'gl' in p ? GL.submitMergeRequestReview(p.gl, n, input) : GH.submitReview(p.gh, n, input)
}
export const setThreadResolved = (r: Repo, threadId: string, resolved: boolean): Promise<unknown> => {
  const p = pick(r)
  return 'gl' in p ? GL.setMergeRequestThreadResolved(p.gl, threadId, resolved) : GH.setThreadResolved(threadId, resolved)
}
export const repliesSince = (r: Repo, since: string, viewer: string): Promise<Map<number, string[]>> => {
  const p = pick(r)
  return 'gl' in p ? GL.mergeRequestRepliesSince(p.gl, since, viewer) : GH.repliesSince(p.gh, since, viewer)
}
export const checkAccess = (r: Repo, prNumber: number | null, force = false): Promise<GithubAccess> => {
  const p = pick(r)
  return 'gl' in p ? GL.gitlabAccess(p.gl, force) : GH.checkAccess(p.gh, prNumber, force)
}
/** Who the token of the repo's forge belongs to. */
export const viewerLogin = (r: Repo): Promise<string> => {
  const p = pick(r)
  return 'gl' in p ? GL.gitlabViewer() : GH.viewerLogin()
}

/**
 * The repo's web address for links the screens build (`<web>/blob/<sha>/<file>`, `/tree/…`, `/commit/…`, `/pull/…`):
 * `owner/name` on GitHub (the screens add https://github.com/), the full `https://…/group/name/-` on GitLab.
 */
export function webRepo(r: Repo): string {
  const f = forgeOf(r)
  return f === 'gitlab' ? GL.gitlabWeb(r.gitlabProject!) : f === 'github' ? r.githubRepo : ''
}
