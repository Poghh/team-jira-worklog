import 'server-only'

import { SETTING_KEYS, getSetting } from '@/lib/settings'

import { assertGitlabRequest } from '../code-review/guard'
import type { CommitRow, Discussion, GhComment, GhThread, GithubAccess, InlineComment, PostedComment, PullComment, PullDetail, PullSummary, ReviewEvent } from '../code-review/github'

/**
 * GitLab's REST API (v4): merge requests read for Coding and Code review, comments / threads written on the user's
 * click (guard: assertGitlabRequest). Same rules as GitHub (AGENTS.md): reads
 * cached 45 s and shared while in flight, every call counted (`gitlabCallStats`) so a page that loops shows up.
 * The server is the user's setting (gitlab.com or the company's own), the token theirs (PRIVATE-TOKEN).
 */

export class GitlabError extends Error {}

export const gitlabBase = () => (getSetting(SETTING_KEYS.gitlabUrl)?.trim() || 'https://gitlab.com').replace(/\/+$/, '')
const token = () => getSetting(SETTING_KEYS.gitlabToken)?.trim() ?? ''

const g = globalThis as { __glCache?: Map<string, { at: number; p: Promise<unknown> }>; __glCalls?: Array<{ at: number; what: string }> }
const READ_TTL = 45_000
const cache = (g.__glCache ??= new Map())
const calls = (g.__glCalls ??= [])

function noteCall(what: string) {
  const now = Date.now()
  calls.push({ at: now, what: what.replace(/\?.*$/, '').replace(/\/projects\/[^/]+/, '/projects/:p').replace(/\/\d+(?=\/|$)/g, '/:n') })
  while (calls.length && calls[0].at < now - 3_600_000) calls.shift()
}

/** The GitLab calls of the last hour, by kind (GET /api/debug/github lists them beside GitHub's). */
export function gitlabCallStats(): { total: number; byKind: Array<{ what: string; n: number }>; lastMinute: number } {
  const now = Date.now()
  const by = new Map<string, number>()
  for (const c of calls) by.set(c.what, (by.get(c.what) ?? 0) + 1)
  return { total: calls.length, byKind: [...by].map(([what, n]) => ({ what, n })).sort((a, b) => b.n - a.n), lastMinute: calls.filter((c) => c.at > now - 60_000).length }
}

async function glFetch<T>(pathname: string, init?: { method: 'POST' | 'PUT'; body: unknown }): Promise<T> {
  const method = init?.method ?? 'GET'
  noteCall(`${method} ${pathname}`)
  // Before anything leaves the machine: only comments / threads / resolve may be written, whatever the token can do.
  assertGitlabRequest(method, pathname, init?.body)
  const t = token()
  if (init && !t) throw new GitlabError('Cần GitLab token (Settings → GitLab) có scope api để gửi comment.')
  const res = await fetch(`${gitlabBase()}/api/v4${pathname}`, {
    method,
    headers: { Accept: 'application/json', ...(init ? { 'Content-Type': 'application/json' } : {}), ...(t ? { 'PRIVATE-TOKEN': t } : {}) },
    body: init ? JSON.stringify(init.body) : undefined,
    cache: 'no-store',
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok) {
    let detail = ''
    try {
      const j = (await res.json()) as { message?: unknown; error?: unknown }
      detail = typeof j.message === 'string' ? j.message : j.message ? JSON.stringify(j.message) : String(j.error ?? '')
    } catch {}
    const said = detail ? ` (GitLab: ${detail})` : ''
    if (res.status === 401) throw new GitlabError(`GitLab token sai hoặc hết hạn (Settings → GitLab).${said}`)
    if (init && (res.status === 403 || res.status === 404)) throw new GitlabError(`GitLab từ chối ghi (${res.status}) — token cần scope api và quyền comment trên project này.${said}`)
    if (init && (res.status === 400 || res.status === 422)) throw new GitlabError(`GitLab không nhận: ${detail || 'dữ liệu không hợp lệ'}`)
    if (res.status === 403) throw new GitlabError(`GitLab từ chối (403) — token cần scope read_api cho project này.${said}`)
    if (res.status === 404) throw new GitlabError(t ? `Không thấy project / MR trên ${gitlabBase()} — kiểm tra group/name, hoặc token chưa có quyền.${said}` : `Không thấy project — project private cần GitLab token trong Settings.${said}`)
    if (res.status === 429) throw new GitlabError(`GitLab: hết lượt gọi API, thử lại sau ít phút.${said}`)
    throw new GitlabError(`GitLab trả ${res.status}.${said}`)
  }
  return (await res.json()) as T
}

function gl<T>(pathname: string): Promise<T> {
  const key = `${gitlabBase()}|${token()}|${pathname}`
  const now = Date.now()
  const hit = cache.get(key)
  if (hit && now - hit.at < READ_TTL) return hit.p as Promise<T>
  const p = glFetch<T>(pathname)
  cache.set(key, { at: now, p })
  p.catch(() => cache.delete(key))
  if (cache.size > 500) for (const [k, v] of cache) if (now - v.at >= READ_TTL) cache.delete(k)
  return p
}

/** A write: the read cache dropped (what was read is stale now). */
function glWrite<T>(pathname: string, method: 'POST' | 'PUT', body: unknown): Promise<T> {
  cache.clear()
  return glFetch<T>(pathname, { method, body })
}

const project = (path: string) => encodeURIComponent(path)

interface RawMr {
  iid: number
  title: string
  web_url: string
  state: 'opened' | 'closed' | 'merged' | 'locked'
  merged_at: string | null
  draft?: boolean
  work_in_progress?: boolean
  author?: { username?: string } | null
}

/** Merge requests from one branch into another (any state) — the same shape as GitHub's pullsForHead. */
export async function mergeRequestsFor(path: string, source: string, target: string) {
  const rows = await gl<RawMr[]>(`/projects/${project(path)}/merge_requests?state=all&per_page=20&source_branch=${encodeURIComponent(source)}&target_branch=${encodeURIComponent(target)}`)
  return rows.map((m) => ({
    number: m.iid,
    url: m.web_url,
    title: m.title,
    state: (m.state === 'opened' || m.state === 'locked' ? 'open' : 'closed') as 'open' | 'closed',
    merged: m.state === 'merged',
    mergedAt: m.merged_at,
    draft: Boolean(m.draft ?? m.work_in_progress),
    author: m.author?.username ?? '',
  }))
}

/** The page that opens a new merge request with both branches filled in (the app never creates one). */
export const newMergeRequestUrl = (path: string, source: string, target: string) =>
  `${gitlabBase()}/${path}/-/merge_requests/new?${new URLSearchParams({ 'merge_request[source_branch]': source, 'merge_request[target_branch]': target })}`

/* ── Code review: merge requests in the shapes the module already uses for GitHub PRs ──────────────── */

interface RawMrFull extends RawMr {
  source_branch: string
  target_branch: string
  sha: string
  updated_at: string
  description: string | null
  diff_refs?: { base_sha: string; head_sha: string; start_sha: string } | null
}

const toSummary = (m: RawMrFull): PullSummary => ({
  number: m.iid,
  title: m.title,
  author: m.author?.username ?? '',
  headRef: m.source_branch,
  headSha: m.sha,
  baseRef: m.target_branch,
  url: m.web_url,
  draft: Boolean(m.draft ?? m.work_in_progress),
  updatedAt: m.updated_at,
})

const mrPath = (path: string, iid: number) => `/projects/${project(path)}/merge_requests/${iid}`

export async function listOpenMergeRequests(path: string): Promise<PullSummary[]> {
  return (await gl<RawMrFull[]>(`/projects/${project(path)}/merge_requests?state=opened&per_page=50&order_by=updated_at&sort=desc`)).map(toSummary)
}

export async function getMergeRequest(path: string, iid: number): Promise<PullDetail> {
  const m = await gl<RawMrFull>(mrPath(path, iid))
  return { ...toSummary(m), body: m.description ?? '' }
}

export async function mergeRequestState(path: string, iid: number): Promise<{ open: boolean; mergedAt: string | null }> {
  const m = await gl<RawMrFull>(mrPath(path, iid))
  return { open: m.state === 'opened' || m.state === 'locked', mergedAt: m.merged_at }
}

interface RawGlCommit {
  id: string
  title: string
  message: string
  author_name: string
  authored_date: string
  web_url?: string
}

const toCommit = (path: string, c: RawGlCommit): CommitRow => ({
  sha: c.id,
  title: c.title,
  body: c.message.split('\n').slice(1).join('\n').trim(),
  author: c.author_name,
  date: Math.floor(Date.parse(c.authored_date) / 1000) || 0,
  url: c.web_url ?? `${gitlabBase()}/${path}/-/commit/${c.id}`,
})

/** An MR's commits, oldest first (GitLab lists newest first). */
export async function mergeRequestCommits(path: string, iid: number): Promise<CommitRow[]> {
  const out: CommitRow[] = []
  for (let page = 1; page <= 3; page++) {
    const rows = await gl<RawGlCommit[]>(`${mrPath(path, iid)}/commits?per_page=100&page=${page}`)
    out.push(...rows.map((c) => toCommit(path, c)))
    if (rows.length < 100) break
  }
  return out.reverse()
}

/** Commits on `head` not on `base`, oldest first — a branch pair with no MR. */
export async function compareBranches(path: string, base: string, head: string): Promise<CommitRow[]> {
  const r = await gl<{ commits: RawGlCommit[] }>(`/projects/${project(path)}/repository/compare?from=${encodeURIComponent(base)}&to=${encodeURIComponent(head)}&straight=false`)
  return r.commits.map((c) => toCommit(path, c))
}

interface RawNote {
  id: number
  type: 'DiffNote' | 'DiscussionNote' | null
  body: string
  author: { username: string; avatar_url?: string | null; bot?: boolean } | null
  created_at: string
  system: boolean
  resolvable?: boolean
  resolved?: boolean
  position?: { new_path?: string | null; old_path?: string | null; new_line?: number | null; old_line?: number | null; head_sha?: string } | null
}

interface RawDiscussion {
  id: string
  individual_note: boolean
  notes: RawNote[]
}

async function discussionsOf(path: string, iid: number): Promise<RawDiscussion[]> {
  const out: RawDiscussion[] = []
  for (let page = 1; page <= 5; page++) {
    const rows = await gl<RawDiscussion[]>(`${mrPath(path, iid)}/discussions?per_page=100&page=${page}`)
    out.push(...rows)
    if (rows.length < 100) break
  }
  return out
}

const isBot = (a: RawNote['author']) => Boolean(a?.bot) || /(^|[-_])bot$|_bot_/.test(a?.username ?? '')
const noteUrl = (mrUrl: string, id: number) => `${mrUrl}#note_${id}`

/** A thread id the module can hand back to resolve it: the MR and GitLab's discussion id. */
const threadId = (iid: number, did: string) => `gl:${iid}:${did}`
const parseThreadId = (id: string) => /^gl:(\d+):([0-9a-f]+)$/.exec(id)

/** The MR's threads and comments in the GitHub shapes (no reviews: GitLab has approvals, not review bodies). */
export async function mergeRequestDiscussion(path: string, iid: number): Promise<Discussion> {
  const [mr, list, viewer] = await Promise.all([gl<RawMrFull>(mrPath(path, iid)), discussionsOf(path, iid), gitlabViewer().catch(() => '')])
  const toComment = (n: RawNote): GhComment => ({
    id: n.id,
    author: n.author?.username ?? 'ghost',
    bot: isBot(n.author),
    avatar: n.author?.avatar_url ?? '',
    body: n.body,
    createdAt: n.created_at,
    url: noteUrl(mr.web_url, n.id),
  })
  const threads: GhThread[] = []
  const comments: GhComment[] = []
  for (const d of list) {
    const notes = d.notes.filter((n) => !n.system)
    if (!notes.length) continue
    const first = notes[0]
    if (d.individual_note || !first.resolvable) {
      comments.push(...notes.map(toComment))
      continue
    }
    const pos = first.position
    threads.push({
      id: threadId(iid, d.id),
      path: pos?.new_path ?? pos?.old_path ?? '',
      line: pos?.new_line ?? pos?.old_line ?? null,
      isResolved: notes.filter((n) => n.resolvable).every((n) => n.resolved),
      // Made on an older version of the MR (the head moved since).
      isOutdated: Boolean(pos?.head_sha && pos.head_sha !== mr.sha),
      comments: notes.map(toComment),
    })
  }
  return { viewer, threads, comments, reviews: [] }
}

/** What people already said on the MR, for the review prompt (bots left out). Oldest first. */
export async function mergeRequestComments(path: string, iid: number): Promise<PullComment[]> {
  const [mr, list] = await Promise.all([gl<RawMrFull>(mrPath(path, iid)), discussionsOf(path, iid).catch(() => [] as RawDiscussion[])])
  const out: PullComment[] = []
  for (const d of list) {
    const notes = d.notes.filter((n) => !n.system && !isBot(n.author))
    const head = d.notes.find((n) => !n.system)
    for (const n of notes) {
      const diff = n.type === 'DiffNote' || Boolean(head?.position)
      out.push({
        id: n.id,
        author: n.author?.username ?? '',
        body: n.body,
        path: diff ? (head?.position?.new_path ?? head?.position?.old_path ?? '') : '',
        line: diff ? (head?.position?.new_line ?? head?.position?.old_line ?? null) : null,
        createdAt: n.created_at,
        url: noteUrl(mr.web_url, n.id),
        kind: diff ? 'inline' : 'conversation',
        replyTo: diff && head && head.id !== n.id ? head.id : null,
      })
    }
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}

/** A comment on the MR's Overview (not tied to a line). */
export async function postMergeRequestNote(path: string, iid: number, body: string): Promise<PostedComment> {
  const mr = await gl<RawMrFull>(mrPath(path, iid))
  const n = await glWrite<{ id: number }>(`${mrPath(path, iid)}/notes`, 'POST', { body })
  return { id: n.id, url: noteUrl(mr.web_url, n.id) }
}

/** A new thread on a line of the MR's diff (the new side). `headSha` must be the MR's current head. */
export async function postMergeRequestLine(path: string, iid: number, headSha: string, c: InlineComment): Promise<PostedComment> {
  const mr = await gl<RawMrFull>(mrPath(path, iid))
  const refs = mr.diff_refs
  if (!refs) throw new GitlabError('GitLab chưa có diff của MR này — thử lại sau.')
  if (headSha && refs.head_sha !== headSha) throw new GitlabError('MR đã có commit mới sau vòng review này — chạy vòng mới rồi gửi.')
  const d = await glWrite<{ id: string; notes: Array<{ id: number }> }>(`${mrPath(path, iid)}/discussions`, 'POST', {
    body: c.body,
    position: { position_type: 'text', base_sha: refs.base_sha, start_sha: refs.start_sha, head_sha: refs.head_sha, new_path: c.path, old_path: c.path, new_line: c.line },
  })
  const id = d.notes[0]?.id ?? 0
  return { id, url: noteUrl(mr.web_url, id) }
}

/** A reply in the thread that holds note `noteId`. */
export async function replyInMergeRequest(path: string, iid: number, noteId: number, body: string): Promise<PostedComment> {
  const [mr, list] = await Promise.all([gl<RawMrFull>(mrPath(path, iid)), discussionsOf(path, iid)])
  const d = list.find((x) => x.notes.some((n) => n.id === noteId))
  if (!d) throw new GitlabError('Không thấy thread của comment này trên MR (có thể đã bị xoá).')
  const n = await glWrite<{ id: number }>(`${mrPath(path, iid)}/discussions/${d.id}/notes`, 'POST', { body })
  return { id: n.id, url: noteUrl(mr.web_url, n.id) }
}

/** A whole review in one go: each point a thread on its line, then the summary as one comment. No approval, ever. */
export async function submitMergeRequestReview(
  path: string,
  iid: number,
  input: { commitId: string; body: string; event: ReviewEvent; comments: InlineComment[] },
): Promise<{ url: string; comments: PostedComment[] }> {
  const posted: PostedComment[] = []
  for (const c of input.comments) posted.push(await postMergeRequestLine(path, iid, input.commitId, c))
  const head = input.event === 'REQUEST_CHANGES' ? '**Cần sửa trước khi merge.**' : ''
  const text = [head, input.body.trim()].filter(Boolean).join('\n\n')
  const summary = text ? await postMergeRequestNote(path, iid, text) : null
  return { url: summary?.url ?? posted[0]?.url ?? (await gl<RawMrFull>(mrPath(path, iid))).web_url, comments: posted }
}

export async function setMergeRequestThreadResolved(path: string, id: string, resolved: boolean) {
  const m = parseThreadId(id)
  if (!m) throw new GitlabError('Thread không phải của GitLab.')
  await glWrite(`${mrPath(path, Number(m[1]))}/discussions/${m[2]}`, 'PUT', { resolved })
}

/** Who the token belongs to (cached per token). */
export async function gitlabViewer(): Promise<string> {
  const t = token()
  const gv = globalThis as { __glViewer?: { key: string; login: string } }
  const key = `${gitlabBase()}|${t}`
  if (gv.__glViewer?.key === key) return gv.__glViewer.login
  const login = (await gl<{ username: string }>('/user')).username
  gv.__glViewer = { key, login }
  return login
}

/**
 * When anyone but `viewer` commented on each MR of a project since `since` — the "phản hồi mới" badge. One call per
 * project (its comment events), however many MRs are tracked.
 */
export async function mergeRequestRepliesSince(path: string, since: string, viewer: string): Promise<Map<number, string[]>> {
  const day = new Date(Date.parse(since) - 86_400_000).toISOString().slice(0, 10)
  const rows = await gl<Array<{ created_at: string; author?: { username?: string } | null; note?: { noteable_type?: string; noteable_iid?: number | null; system?: boolean } | null }>>(
    `/projects/${project(path)}/events?action=commented&after=${day}&per_page=100`,
  )
  const out = new Map<number, string[]>()
  for (const e of rows) {
    const n = e.note
    if (!n || n.system || n.noteable_type !== 'MergeRequest' || !n.noteable_iid) continue
    if (!e.author?.username || e.author.username === viewer || e.created_at < since) continue
    out.set(n.noteable_iid, [...(out.get(n.noteable_iid) ?? []), e.created_at])
  }
  return out
}

const ACCESS_TTL = 10 * 60_000

/** Whether the token can read the project and comment on its MRs: scope api (write) or read_api (read). */
export async function gitlabAccess(path: string, force = false): Promise<GithubAccess> {
  const t = token()
  const ga = globalThis as { __glAccess?: Map<string, GithubAccess & { at: number }> }
  const map = (ga.__glAccess ??= new Map())
  const key = `${gitlabBase()}|${t.slice(-6)}|${path}`
  const hit = map.get(key)
  if (!force && hit && Date.now() - hit.at < ACCESS_TTL) return hit
  let res: GithubAccess
  if (!t) res = { read: false, write: false, reason: 'Chưa có GitLab token trong Settings — chỉ Copy được.' }
  else {
    try {
      await gl(`/projects/${project(path)}`)
      const self = await gl<{ scopes?: string[] }>('/personal_access_tokens/self').catch(() => ({ scopes: undefined }))
      const write = self.scopes ? self.scopes.includes('api') : true
      res = { read: true, write, reason: write ? '' : 'GitLab token chỉ có quyền đọc (read_api) — chỉ xem được thảo luận, comment thì Copy rồi dán trên GitLab.' }
    } catch (err) {
      res = { read: false, write: false, reason: `${(err as Error).message} — chỉ Copy được.` }
    }
  }
  map.set(key, { ...res, at: Date.now() })
  return res
}

/** The project's web address prefix for files / commits / branches (`…/group/name/-`). */
export const gitlabWeb = (path: string) => `${gitlabBase()}/${path}/-`
