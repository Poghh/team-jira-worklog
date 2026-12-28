import 'server-only'

import { SETTING_KEYS, getSetting } from '@/lib/settings'

import { REVIEW_EVENTS, assertGithubRequest, assertGraphql } from './guard'
import { isCopilot, plainBotBody } from './model'

/**
 * The part of GitHub this module talks to: reading PRs and their discussion,
 * and — only ever on an explicit click by the reviewer — posting review
 * comments, replies and thread resolutions as the token's owner.
 *
 * The token is the core `github_token` setting. A public repo reads without
 * one, at 60 requests an hour; a private one, and every write, needs it —
 * with "Pull requests: read and write" for the writes.
 */

export interface PullSummary {
  number: number
  title: string
  author: string
  headRef: string
  headSha: string
  baseRef: string
  url: string
  draft: boolean
  updatedAt: string
  /** Chỉ có ở danh sách PR đã đóng: merge rồi hay đóng bỏ. */
  closedAs?: 'merged' | 'closed'
  /**
   * Đỉnh nhánh đích lúc PR còn mở. PR đã merge bằng merge commit thì head đã
   * nằm trong nhánh đích, nên merge-base với đích hiện tại ra chính head —
   * diff rỗng. Đo từ đỉnh cũ này mới ra đúng phần PR mang vào.
   */
  baseSha?: string
}

export interface PullDetail extends PullSummary {
  body: string
}

export interface PullComment {
  id: number
  author: string
  body: string
  /** File path for an inline comment, '' for a conversation comment. */
  path: string
  line: number | null
  createdAt: string
  url: string
  /** inline: on a code line · conversation: the PR's Conversation tab · review: a submitted review's summary. */
  kind: 'inline' | 'conversation' | 'review'
  /** Inline replies: the comment this one answers (its thread's first comment, on GitHub). */
  replyTo: number | null
  /** Review summaries: APPROVED / CHANGES_REQUESTED / COMMENTED. */
  state?: string
}

export class GithubError extends Error {}

/**
 * Why GitHub refused a read (403 / 429), from what it says: out of rate limit (no token: 60 calls an hour for the
 * whole machine, soon spent by the Coding / Code review pages), the token not authorized for the org's SSO, or an
 * org that blocks this kind of token. Its own message is kept so the reason is never guessed.
 */
function refused(res: Response, detail: string, hasToken: boolean): string {
  const left = res.headers.get('x-ratelimit-remaining')
  const reset = Number(res.headers.get('x-ratelimit-reset') ?? 0)
  const at = reset ? new Date(reset * 1000).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) : ''
  const said = detail ? ` (GitHub: ${detail})` : ''
  if (left === '0' || /rate limit/i.test(detail))
    return hasToken
      ? `GitHub: token đã hết lượt gọi API${at ? `, mở lại lúc ${at}` : ''}.${said}`
      : `GitHub: chưa có GitHub token nên chỉ được 60 lượt gọi / giờ và đã hết${at ? ` (mở lại lúc ${at})` : ''} — thêm token trong Settings → GitHub token (quyền đọc repo, Pull requests).${said}`
  if (/SAML|SSO/i.test(detail) || res.headers.get('x-github-sso'))
    return `GitHub: token chưa được cấp quyền vào organization (SSO) — vào GitHub → Settings → Personal access tokens, chọn token, bấm «Configure SSO» → «Authorize» cho org.${said}`
  if (/fine-grained|personal access token|forbids access via/i.test(detail))
    return `GitHub: organization không cho loại token này đọc repo (chính sách token của org, hoặc token chưa được admin duyệt) — nhờ admin duyệt, hoặc dùng token loại khác.${said}`
  return hasToken
    ? `GitHub từ chối (403) — token chưa có quyền đọc repo / Pull requests này.${said}`
    : `GitHub từ chối (403) — thêm GitHub token trong Settings.${said}`
}

/**
 * Every call made to GitHub in this process (last hour): to see what spends the API quota (5000 / hour with a token).
 * The path is kept without query values that name a branch, so calls of one kind count together.
 */
const ghLog = ((globalThis as { __ghCalls?: Array<{ at: number; what: string }> }).__ghCalls ??= [])
function noteCall(what: string) {
  const now = Date.now()
  // Who asked: the nearest app frames outside this file (dev builds keep the source names).
  const from = (new Error().stack ?? '')
    .split('\n')
    .slice(2)
    .map((l) => l.trim().replace(/^at /, ''))
    .filter((l) => !l.includes('github.ts') && !l.includes('node_modules') && !l.includes('node:'))
    .slice(0, 3)
    .map((l) => l.replace(/\(.*[/\\]([^/\\]+:\d+):\d+\)$/, '($1)').replace(/^.*[/\\]([^/\\]+:\d+):\d+$/, '$1'))
    .join(' ← ')
  ghLog.push({ at: now, what: what.replace(/\?.*$/, '').replace(/\/\d+(?=\/|$)/g, '/:n') + (from ? `  ⟵ ${from}` : '') })
  while (ghLog.length && ghLog[0].at < now - 3_600_000) ghLog.shift()
}
export function githubCallStats(): { total: number; byKind: Array<{ what: string; n: number }>; lastMinute: number } {
  const now = Date.now()
  const by = new Map<string, number>()
  for (const c of ghLog) by.set(c.what, (by.get(c.what) ?? 0) + 1)
  return { total: ghLog.length, lastMinute: ghLog.filter((c) => c.at > now - 60_000).length, byKind: [...by].map(([what, n]) => ({ what, n })).sort((a, b) => b.n - a.n) }
}

/**
 * Reads are kept a short while and shared while in flight: the Coding pages ask the same PR list / comments for many
 * tasks on every refresh, which spent a token's whole 5000 calls an hour. Any write drops them all (a reply posted
 * is seen at once). The token is part of the key — another token reads afresh.
 */
const READ_TTL = 45_000
const ghCache = ((globalThis as { __ghCache?: Map<string, { at: number; p: Promise<unknown> }> }).__ghCache ??= new Map())
function cachedRead<T>(key: string, load: () => Promise<T>): Promise<T> {
  const now = Date.now()
  const hit = ghCache.get(key)
  if (hit && now - hit.at < READ_TTL) return hit.p as Promise<T>
  const p = load()
  ghCache.set(key, { at: now, p })
  p.catch(() => ghCache.delete(key))
  if (ghCache.size > 500) for (const [k, v] of ghCache) if (now - v.at >= READ_TTL) ghCache.delete(k)
  return p
}
/** After a write, or when the user asks to read again («Tải lại»). */
export function dropGithubCache() {
  ghCache.clear()
}

async function gh<T>(pathname: string, init?: { method: 'POST'; body: unknown }): Promise<T> {
  if (init) ghCache.clear()
  else return cachedRead(`${getSetting(SETTING_KEYS.githubToken)?.trim() ?? ''}|GET ${pathname}`, () => ghFetch<T>(pathname))
  return ghFetch<T>(pathname, init)
}

async function ghFetch<T>(pathname: string, init?: { method: 'POST'; body: unknown }): Promise<T> {
  noteCall(`${init?.method ?? 'GET'} ${pathname.replace(/^\/repos\/[^/]+\/[^/]+/, '/repos/:repo')}`)
  // Before anything leaves the machine: only the comment / review endpoints
  // may be written to, whatever the token itself is allowed to do.
  assertGithubRequest(init?.method ?? 'GET', pathname, init?.body)
  const token = getSetting(SETTING_KEYS.githubToken)?.trim()
  if (init && !token) throw new GithubError('Cần GitHub token (Settings) có quyền ghi Pull requests để gửi comment.')
  const res = await fetch(`https://api.github.com${pathname}`, {
    method: init?.method ?? 'GET',
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(init ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: init ? JSON.stringify(init.body) : undefined,
    cache: 'no-store',
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok) {
    // GitHub explains a refused write in `message` / `errors` — e.g. "line
    // must be part of the diff", "Can not approve your own pull request".
    let detail = ''
    try {
      const j = (await res.json()) as { message?: string; errors?: Array<string | { message?: string }> }
      detail = [j.message, ...(j.errors ?? []).map((e) => (typeof e === 'string' ? e : e.message ?? ''))]
        .filter(Boolean)
        .join(' · ')
    } catch {}
    if (init && (res.status === 403 || res.status === 404)) {
      throw new GithubError(`GitHub từ chối ghi (${res.status}) — token cần quyền "Pull requests: Read and write" cho repo này.${detail ? ` (${detail})` : ''}`)
    }
    if (init && res.status === 422) throw new GithubError(`GitHub không nhận: ${detail || 'dữ liệu không hợp lệ'}`)
    const hint =
      res.status === 401
        ? 'GitHub token sai hoặc hết hạn (Settings → GitHub token).'
        : res.status === 404
          ? token
            ? 'Không thấy repo — kiểm tra owner/name, hoặc token chưa có quyền đọc repo này.'
            : 'Không thấy repo — repo private cần GitHub token trong Settings.'
          : res.status === 403 || res.status === 429
            ? refused(res, detail, !!token)
            : `GitHub trả ${res.status}.${detail ? ` (${detail})` : ''}`
    throw new GithubError(hint)
  }
  return (await res.json()) as T
}

interface RawPull {
  number: number
  title: string
  user: { login: string } | null
  head: { ref: string; sha: string }
  base: { ref: string; sha: string }
  html_url: string
  merged_at?: string | null
  state?: string
  draft?: boolean
  updated_at: string
  body: string | null
}

const toSummary = (p: RawPull): PullSummary => ({
  number: p.number,
  title: p.title,
  author: p.user?.login ?? '',
  headRef: p.head.ref,
  headSha: p.head.sha,
  baseRef: p.base.ref,
  url: p.html_url,
  draft: Boolean(p.draft),
  updatedAt: p.updated_at,
})

export async function listOpenPulls(repo: string): Promise<PullSummary[]> {
  const rows = await gh<RawPull[]>(`/repos/${repo}/pulls?state=open&per_page=50&sort=updated&direction=desc`)
  return rows.map(toSummary)
}

/** PR đã đóng hoặc đã merge, mới cập nhật trước — để liên kết làm bối cảnh. */
export async function listClosedPulls(repo: string): Promise<PullSummary[]> {
  const rows = await gh<RawPull[]>(`/repos/${repo}/pulls?state=closed&per_page=50&sort=updated&direction=desc`)
  return rows.map((p) => ({ ...toSummary(p), closedAs: p.merged_at ? 'merged' : 'closed', baseSha: p.base.sha }))
}

/**
 * PR mọi trạng thái (mở, đóng, đã merge), mới cập nhật trước, tối đa `pages` trang 100 PR — để gom các PR của
 * cùng một việc kể cả những PR cũ (PR task vào feature từ tuần trước). Chỉ đọc.
 */
export async function listAllPulls(repo: string, pages = 3): Promise<PullSummary[]> {
  const out: PullSummary[] = []
  for (let page = 1; page <= pages; page++) {
    const rows = await gh<RawPull[]>(`/repos/${repo}/pulls?state=all&per_page=100&page=${page}&sort=updated&direction=desc`)
    out.push(...rows.map((p) => (p.state === 'open' ? toSummary(p) : { ...toSummary(p), closedAs: (p.merged_at ? 'merged' : 'closed') as 'merged' | 'closed', baseSha: p.base.sha })))
    if (rows.length < 100) break
  }
  return out
}

/** PR đã merge vào `base` (task → feature…), mới cập nhật trước. Chỉ đọc. */
export async function listMergedInto(repo: string, base: string): Promise<PullSummary[]> {
  const rows = await gh<RawPull[]>(`/repos/${repo}/pulls?state=closed&base=${encodeURIComponent(base)}&per_page=100&sort=updated&direction=desc`)
  return rows.filter((p) => p.merged_at).map((p) => ({ ...toSummary(p), closedAs: 'merged' as const, baseSha: p.base.sha }))
}

export async function getPull(repo: string, number: number): Promise<PullDetail> {
  const p = await gh<RawPull>(`/repos/${repo}/pulls/${number}`)
  return { ...toSummary(p), body: p.body ?? '' }
}

export interface CommitRow {
  sha: string
  /** First line of the message. */
  title: string
  /** The rest of the message, trimmed. */
  body: string
  author: string
  /** Author date, epoch seconds. */
  date: number
  url: string
}

interface RawCommit {
  sha: string
  html_url: string
  author: { login: string } | null
  commit: { message: string; author: { name: string; date: string } | null }
}

const toCommit = (c: RawCommit): CommitRow => {
  const [title, ...rest] = c.commit.message.split('\n')
  return {
    sha: c.sha,
    title,
    body: rest.join('\n').trim(),
    author: c.author?.login ?? c.commit.author?.name ?? '',
    date: c.commit.author?.date ? Math.floor(Date.parse(c.commit.author.date) / 1000) : 0,
    url: c.html_url,
  }
}

/** A PR's commits, oldest first, as GitHub's Commits tab lists them (GitHub stops at 250). */
export async function listPullCommits(repo: string, number: number): Promise<CommitRow[]> {
  const out: CommitRow[] = []
  for (let page = 1; page <= 3; page++) {
    const rows = await gh<RawCommit[]>(`/repos/${repo}/pulls/${number}/commits?per_page=100&page=${page}`)
    out.push(...rows.map(toCommit))
    if (rows.length < 100) break
  }
  return out
}

/** Commits on `head` not on `base`, oldest first — for a branch pair with no PR. */
export async function compareCommits(repo: string, base: string, head: string): Promise<CommitRow[]> {
  const enc = (r: string) => r.split('/').map(encodeURIComponent).join('/')
  const res = await gh<{ commits: RawCommit[] }>(`/repos/${repo}/compare/${enc(base)}...${enc(head)}?per_page=250`)
  return res.commits.map(toCommit)
}

/**
 * Files changed on `head` against `base`, for keeping only the settled points
 * a PR's diff can be commented on. `null` when GitHub cut the list (it stops at
 * 300 files): a partial list would drop points that still apply.
 */
export async function compareFiles(repo: string, base: string, head: string): Promise<string[] | null> {
  const enc = (r: string) => r.split('/').map(encodeURIComponent).join('/')
  const res = await gh<{ files?: Array<{ filename: string; previous_filename?: string }> }>(`/repos/${repo}/compare/${enc(base)}...${enc(head)}?per_page=1`)
  const files = res.files ?? []
  if (files.length >= 300) return null
  return files.flatMap((f) => (f.previous_filename ? [f.filename, f.previous_filename] : [f.filename]))
}

/**
 * What people have already said on the PR, so the review does not repeat it:
 * comments on code lines, comments in the Conversation tab, and the summary
 * of every submitted review. Bots (CI, coverage…) are left out — they raise
 * nothing a reviewer would. Up to 300 of each kind, oldest first.
 * Best-effort: a failure here costs context, not the review.
 */
export async function listPullComments(repo: string, number: number): Promise<PullComment[]> {
  type User = { login: string; type?: string } | null
  const human = (u: User) => Boolean(u?.login) && u!.type !== 'Bot' && !u!.login.endsWith('[bot]')
  // Copilot's review is the one bot that raises what a reviewer would.
  const counts = (u: User) => human(u) || isCopilot(u?.login ?? '')
  const author = (u: User) => (isCopilot(u!.login) ? 'Copilot' : u!.login)
  const pages = async <T,>(path: string): Promise<T[]> => {
    const out: T[] = []
    for (let page = 1; page <= 3; page++) {
      const rows = await gh<T[]>(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`)
      out.push(...rows)
      if (rows.length < 100) break
    }
    return out
  }
  const safe = <T,>(p: Promise<T[]>) => p.catch(() => [] as T[])
  const [inline, convo, reviews] = await Promise.all([
    safe(
      pages<{ id: number; user: User; body: string; path: string; line: number | null; original_line: number | null; created_at: string; html_url: string; in_reply_to_id?: number }>(
        `/repos/${repo}/pulls/${number}/comments`,
      ),
    ),
    safe(pages<{ id: number; user: User; body: string; created_at: string; html_url: string }>(`/repos/${repo}/issues/${number}/comments`)),
    safe(pages<{ id: number; user: User; body: string | null; state: string; submitted_at: string | null; html_url: string }>(`/repos/${repo}/pulls/${number}/reviews`)),
  ])
  return [
    ...inline.filter((c) => counts(c.user)).map((c) => ({
      id: c.id,
      author: author(c.user),
      body: c.body,
      path: c.path,
      line: c.line ?? c.original_line,
      createdAt: c.created_at,
      url: c.html_url,
      kind: 'inline' as const,
      replyTo: c.in_reply_to_id ?? null,
    })),
    ...convo.filter((c) => human(c.user)).map((c) => ({
      id: c.id,
      author: c.user!.login,
      body: c.body,
      path: '',
      line: null,
      createdAt: c.created_at,
      url: c.html_url,
      kind: 'conversation' as const,
      replyTo: null,
    })),
    // A review with no summary is just the wrapper of its inline comments.
    ...reviews.filter((r) => counts(r.user) && r.body?.trim()).map((r) => ({
      id: r.id,
      author: author(r.user),
      body: isCopilot(r.user!.login) ? plainBotBody(r.body!) : r.body!,
      path: '',
      line: null,
      createdAt: r.submitted_at ?? '',
      url: r.html_url,
      kind: 'review' as const,
      replyTo: null,
      state: r.state,
    })),
  ].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}

/* ── writing ─────────────────────────────────────────────────────────────── */

export interface InlineComment {
  path: string
  line: number
  /** First line of a multi-line comment. */
  startLine?: number
  body: string
}

export interface PostedComment {
  id: number
  url: string
}

/** One inline comment, posted on its own (notifies immediately). */
export async function postInlineComment(
  repo: string,
  number: number,
  commitId: string,
  c: InlineComment,
): Promise<PostedComment> {
  const r = await gh<{ id: number; html_url: string }>(`/repos/${repo}/pulls/${number}/comments`, {
    method: 'POST',
    body: {
      body: c.body,
      commit_id: commitId,
      path: c.path,
      line: c.line,
      side: 'RIGHT',
      ...(c.startLine && c.startLine < c.line ? { start_line: c.startLine, start_side: 'RIGHT' } : {}),
    },
  })
  return { id: r.id, url: r.html_url }
}

/** A conversation comment on the PR (not tied to a line). */
export async function postIssueComment(repo: string, number: number, body: string): Promise<PostedComment> {
  const r = await gh<{ id: number; html_url: string }>(`/repos/${repo}/issues/${number}/comments`, {
    method: 'POST',
    body: { body },
  })
  return { id: r.id, url: r.html_url }
}

export async function replyToComment(repo: string, number: number, commentId: number, body: string): Promise<PostedComment> {
  const r = await gh<{ id: number; html_url: string }>(`/repos/${repo}/pulls/${number}/comments/${commentId}/replies`, {
    method: 'POST',
    body: { body },
  })
  return { id: r.id, url: r.html_url }
}

export type ReviewEvent = (typeof REVIEW_EVENTS)[number]

/**
 * A whole review in one go — summary, verdict and inline comments — so the
 * author gets one notification instead of one per comment. Returns the inline
 * comments GitHub created, in the order they were sent.
 */
export async function submitReview(
  repo: string,
  number: number,
  input: { commitId: string; body: string; event: ReviewEvent; comments: InlineComment[] },
): Promise<{ url: string; comments: PostedComment[] }> {
  const review = await gh<{ id: number; html_url: string }>(`/repos/${repo}/pulls/${number}/reviews`, {
    method: 'POST',
    body: {
      commit_id: input.commitId,
      body: input.body,
      event: input.event,
      comments: input.comments.map((c) => ({
        path: c.path,
        line: c.line,
        side: 'RIGHT',
        body: c.body,
        ...(c.startLine && c.startLine < c.line ? { start_line: c.startLine, start_side: 'RIGHT' } : {}),
      })),
    },
  })
  let posted: PostedComment[] = []
  if (input.comments.length) {
    const rows = await gh<Array<{ id: number; html_url: string; path: string; body: string }>>(
      `/repos/${repo}/pulls/${number}/reviews/${review.id}/comments?per_page=100`,
    ).catch(() => [])
    // Matched by path + body rather than trusting order alone.
    const pool = [...rows]
    posted = input.comments.map((c) => {
      const i = pool.findIndex((r) => r.path === c.path && r.body.trim() === c.body.trim())
      const hit = i >= 0 ? pool.splice(i, 1)[0] : null
      return hit ? { id: hit.id, url: hit.html_url } : { id: 0, url: review.html_url }
    })
  }
  return { url: review.html_url, comments: posted }
}

/* ── discussion (GraphQL: threads carry resolved state REST does not) ─────── */

export interface GhComment {
  id: number
  author: string
  /** Posted by an app (Copilot, CI…), not a person. */
  bot: boolean
  avatar: string
  body: string
  createdAt: string
  url: string
}

export interface GhThread {
  /** GraphQL node id, for resolve / unresolve. */
  id: string
  path: string
  line: number | null
  isResolved: boolean
  isOutdated: boolean
  comments: GhComment[]
}

export interface GhReview {
  id: number
  author: string
  /** Commit the review was made on (short sha); '' if unknown. */
  commit: string
  state: string
  body: string
  submittedAt: string
  url: string
}

export interface Discussion {
  viewer: string
  threads: GhThread[]
  comments: GhComment[]
  reviews: GhReview[]
}

async function graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
  if (/^\s*mutation\b/.test(query)) {
    ghCache.clear()
    return graphqlFetch<T>(query, variables)
  }
  return cachedRead(`${getSetting(SETTING_KEYS.githubToken)?.trim() ?? ''}|GQL ${query}|${JSON.stringify(variables)}`, () => graphqlFetch<T>(query, variables))
}

async function graphqlFetch<T>(query: string, variables: Record<string, unknown>): Promise<T> {
  assertGraphql(query)
  noteCall(`GRAPHQL ${query.match(/\b(query|mutation)\s+(\w+)/)?.[2] ?? query.replace(/\s+/g, ' ').slice(0, 40)}`)
  const token = getSetting(SETTING_KEYS.githubToken)?.trim()
  if (!token) throw new GithubError('Cần GitHub token trong Settings để xem thảo luận trên PR.')
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
    cache: 'no-store',
    signal: AbortSignal.timeout(30_000),
  })
  const j = (await res.json().catch(() => ({}))) as { data?: T; errors?: Array<{ message: string }>; message?: string }
  if (!res.ok || j.errors?.length) {
    throw new GithubError(`GitHub: ${j.errors?.map((e) => e.message).join(' · ') || j.message || res.status}`)
  }
  return j.data as T
}

const COMMENT_FIELDS = 'databaseId author { __typename login avatarUrl } body createdAt url'

interface RawComment {
  databaseId: number
  author: { __typename?: string; login: string; avatarUrl: string } | null
  body: string
  createdAt: string
  url: string
}

const toComment = (c: RawComment): GhComment => ({
  id: c.databaseId,
  author: c.author?.login ?? 'ghost',
  bot: c.author?.__typename === 'Bot',
  avatar: c.author?.avatarUrl ?? '',
  body: c.body,
  createdAt: c.createdAt,
  url: c.url,
})

interface RawThreads {
  pageInfo: { hasNextPage: boolean; endCursor: string | null }
  nodes: Array<{
    id: string
    path: string
    line: number | null
    originalLine: number | null
    isResolved: boolean
    isOutdated: boolean
    comments: { nodes: RawComment[] }
  }>
}

const THREAD_FIELDS = `pageInfo { hasNextPage endCursor }
            nodes { id path line originalLine isResolved isOutdated comments(first: 100) { nodes { ${COMMENT_FIELDS} } } }`

/** The threads after the first 100, oldest first: the newest comments of a long PR are there. One more call per 100. */
async function moreThreads(owner: string, name: string, number: number, first: RawThreads): Promise<RawThreads['nodes']> {
  const out: RawThreads['nodes'] = []
  for (let at = first.pageInfo, page = 0; at.hasNextPage && at.endCursor && page < 9; page++) {
    const d = await graphql<{ repository: { pullRequest: { reviewThreads: RawThreads } | null } }>(
      `query($owner: String!, $name: String!, $number: Int!, $after: String!) {
      repository(owner: $owner, name: $name) {
        pullRequest(number: $number) {
          reviewThreads(first: 100, after: $after) {
            ${THREAD_FIELDS}
          }
        }
      }
    }`,
      { owner, name, number, after: at.endCursor },
    )
    const next = d.repository.pullRequest?.reviewThreads
    if (!next) break
    out.push(...next.nodes)
    at = next.pageInfo
  }
  return out
}

export async function getDiscussion(repo: string, number: number): Promise<Discussion> {
  const [owner, name] = repo.split('/')
  const data = await graphql<{
    viewer: { login: string }
    repository: {
      pullRequest: {
        reviewThreads: RawThreads
        comments: { nodes: RawComment[] }
        reviews: {
          nodes: Array<{ databaseId: number; author: { login: string } | null; state: string; body: string; submittedAt: string; url: string; commit: { oid: string } | null }>
        }
      } | null
    }
  }>(
    `query($owner: String!, $name: String!, $number: Int!) {
      viewer { login }
      repository(owner: $owner, name: $name) {
        pullRequest(number: $number) {
          reviewThreads(first: 100) {
            ${THREAD_FIELDS}
          }
          comments(last: 100) { nodes { ${COMMENT_FIELDS} } }
          reviews(last: 50) { nodes { databaseId author { login } state body submittedAt url commit { oid } } }
        }
      }
    }`,
    { owner, name, number },
  )
  const pr = data.repository.pullRequest
  if (!pr) throw new GithubError('Không thấy PR này trên GitHub.')
  const threads = [...pr.reviewThreads.nodes, ...(await moreThreads(owner, name, number, pr.reviewThreads))]
  return {
    viewer: data.viewer.login,
    threads: threads.map((t) => ({
      id: t.id,
      path: t.path,
      line: t.line ?? t.originalLine,
      isResolved: t.isResolved,
      isOutdated: t.isOutdated,
      comments: t.comments.nodes.map(toComment),
    })),
    comments: pr.comments.nodes.map(toComment),
    reviews: pr.reviews.nodes
      .filter((r) => r.body.trim() || r.state !== 'COMMENTED')
      .map((r) => ({
        id: r.databaseId,
        author: r.author?.login ?? 'ghost',
        commit: r.commit?.oid ?? '',
        state: r.state,
        body: r.body,
        submittedAt: r.submittedAt,
        url: r.url,
      })),
  }
}

export async function setThreadResolved(threadId: string, resolved: boolean) {
  const m = resolved ? 'resolveReviewThread' : 'unresolveReviewThread'
  await graphql(`mutation($id: ID!) { ${m}(input: { threadId: $id }) { thread { id isResolved } } }`, { id: threadId })
}

/**
 * When anyone but `viewer` commented on each PR of a repo since `since` —
 * the "phản hồi mới" badge. Two calls per repo, however many PRs are tracked;
 * the caller compares each PR's timestamps with when it was last read.
 */
export async function repliesSince(repo: string, since: string, viewer: string): Promise<Map<number, string[]>> {
  const out = new Map<number, string[]>()
  const [inline, convo] = await Promise.all([
    gh<Array<{ user: { login: string } | null; pull_request_url: string; created_at: string }>>(
      `/repos/${repo}/pulls/comments?since=${encodeURIComponent(since)}&per_page=100&sort=created&direction=desc`,
    ),
    gh<Array<{ user: { login: string } | null; issue_url: string; created_at: string }>>(
      `/repos/${repo}/issues/comments?since=${encodeURIComponent(since)}&per_page=100&sort=created&direction=desc`,
    ),
  ])
  const add = (url: string, who: string | undefined, at: string) => {
    if (!who || who === viewer) return
    const n = Number(url.split('/').pop())
    if (n) out.set(n, [...(out.get(n) ?? []), at])
  }
  for (const c of inline) add(c.pull_request_url, c.user?.login, c.created_at)
  for (const c of convo) add(c.issue_url, c.user?.login, c.created_at)
  return out
}

const g = globalThis as unknown as {
  __crViewer?: { token: string; login: string }
  __crAccess?: Map<string, GithubAccess & { at: number }>
}

export interface GithubAccess {
  /** Token present and the repo readable — the discussion can be shown. */
  read: boolean
  /** Token may create PR comments / reviews — the send buttons can be shown. */
  write: boolean
  /** Why not, in the reviewer's words, when either is false. */
  reason: string
}

const ACCESS_TTL = 10 * 60_000

/**
 * Whether the token can comment on this repo's PRs. Decides which UI the
 * reviewer gets: send / reply / resolve, or Copy only.
 *
 * A classic token says what it may do in `X-OAuth-Scopes` — `repo` (or
 * `public_repo` on a public repo) — so a GET answers it. A fine-grained token
 * says nothing about itself, so it is asked the only way GitHub allows: a
 * comment POST with an empty body, which cannot create anything. 403 means no
 * write permission; 422 ("body is missing") or 404 means the permission check
 * passed.
 */
export async function checkAccess(repo: string, prNumber: number | null, force = false): Promise<GithubAccess> {
  const token = getSetting(SETTING_KEYS.githubToken)?.trim() ?? ''
  const key = `${token.slice(-6)}|${repo}`
  const cache = (g.__crAccess ??= new Map())
  const hit = cache.get(key)
  if (!force && hit && Date.now() - hit.at < ACCESS_TTL) return hit

  const result = await probeAccess(repo, prNumber, token)
  cache.set(key, { ...result, at: Date.now() })
  return result
}

async function probeAccess(repo: string, prNumber: number | null, token: string): Promise<GithubAccess> {
  if (!token) return { read: false, write: false, reason: 'Chưa có GitHub token trong Settings — chỉ Copy được.' }
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    Authorization: `Bearer ${token}`,
  }
  let res: Response
  try {
    res = await fetch(`https://api.github.com/repos/${repo}`, { headers, cache: 'no-store', signal: AbortSignal.timeout(20_000) })
  } catch {
    return { read: false, write: false, reason: 'Không kết nối được GitHub để kiểm tra quyền token.' }
  }
  if (!res.ok) {
    return { read: false, write: false, reason: res.status === 401 ? 'GitHub token sai hoặc hết hạn.' : 'Token không đọc được repo này — chỉ Copy được.' }
  }
  const info = (await res.json().catch(() => ({}))) as { private?: boolean }

  const scopesHeader = res.headers.get('x-oauth-scopes')
  if (scopesHeader !== null) {
    const scopes = scopesHeader.split(',').map((s) => s.trim())
    const write = scopes.includes('repo') || (!info.private && scopes.includes('public_repo'))
    return {
      read: true,
      write,
      reason: write ? '' : `Token (classic) thiếu scope \`${info.private ? 'repo' : 'public_repo'}\` — chỉ xem được thảo luận, comment thì Copy rồi dán trên GitHub.`,
    }
  }

  const path = `/repos/${repo}/pulls/${prNumber ?? 0}/comments`
  assertGithubRequest('POST', path, {})
  try {
    const probe = await fetch(`https://api.github.com${path}`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      // Deliberately empty: missing `body`, `path` and `commit_id`, so even
      // with every permission GitHub can only refuse it.
      body: '{}',
      cache: 'no-store',
      signal: AbortSignal.timeout(20_000),
    })
    const write = probe.status === 422 || probe.status === 404
    return {
      read: true,
      write,
      reason: write ? '' : 'Token (fine-grained) chưa có quyền "Pull requests: Read and write" — chỉ xem được thảo luận, comment thì Copy rồi dán trên GitHub.',
    }
  } catch {
    return { read: true, write: false, reason: 'Không kiểm tra được quyền ghi — tạm chỉ cho Copy.' }
  }
}

/** Who the token belongs to — cached per token, it does not change. */
export async function viewerLogin(): Promise<string> {
  const token = getSetting(SETTING_KEYS.githubToken)?.trim() ?? ''
  if (g.__crViewer?.token === token) return g.__crViewer.login
  const login = (await gh<{ login: string }>('/user')).login
  g.__crViewer = { token, login }
  return login
}

/** Whether a PR is still open / was merged (and when) — GET only, cached like every read. */
export async function pullState(repo: string, number: number): Promise<{ open: boolean; mergedAt: string | null }> {
  const p = await gh<{ state: 'open' | 'closed'; merged_at: string | null }>(`/repos/${repo}/pulls/${number}`)
  return { open: p.state === 'open', mergedAt: p.merged_at }
}

/** PRs from one branch into another (any state) — GET only; used by the Coding module to know a task was merged. */
export async function pullsForHead(repo: string, head: string, base: string): Promise<Array<{ number: number; url: string; title: string; state: 'open' | 'closed'; merged: boolean; mergedAt: string | null; draft: boolean; author: string }>> {
  const owner = repo.split('/')[0]
  const rows = await gh<Array<RawPull & { state: 'open' | 'closed'; merged_at: string | null; draft?: boolean }>>(
    `/repos/${repo}/pulls?state=all&per_page=20&head=${encodeURIComponent(`${owner}:${head}`)}&base=${encodeURIComponent(base)}`,
  )
  return rows.map((p) => ({ number: p.number, url: p.html_url, title: p.title, state: p.state, merged: Boolean(p.merged_at), mergedAt: p.merged_at, draft: Boolean(p.draft), author: p.user?.login ?? '' }))
}

export interface GithubRelease {
  tag: string
  /** Created (ms). */
  at: number
  body: string
  draft: boolean
  prerelease: boolean
}

/** The newest releases of a repository (one call; cached like every read). */
export async function listReleases(repo: string, perPage = 30): Promise<GithubRelease[]> {
  const rows = await gh<Array<{ tag_name: string; created_at: string; body: string | null; draft: boolean; prerelease: boolean }>>(`/repos/${repo}/releases?per_page=${perPage}`)
  return rows.map((r) => ({ tag: r.tag_name, at: Date.parse(r.created_at), body: r.body ?? '', draft: r.draft, prerelease: r.prerelease }))
}

/** Whether a release with this tag exists (one call, on the user's click). */
export async function releaseExists(repo: string, tag: string): Promise<boolean> {
  try {
    await gh(`/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`)
    return true
  } catch (err) {
    if (err instanceof GithubError && /404|Not Found/i.test(err.message)) return false
    throw err
  }
}
