import 'server-only'

import { SETTING_KEYS, getSetting } from '@/lib/settings'

/**
 * GitLab's REST API (v4), read only for now: the merge requests of a branch. Same rules as GitHub (AGENTS.md): reads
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

async function glFetch<T>(pathname: string): Promise<T> {
  noteCall(`GET ${pathname}`)
  const t = token()
  const res = await fetch(`${gitlabBase()}/api/v4${pathname}`, {
    headers: { Accept: 'application/json', ...(t ? { 'PRIVATE-TOKEN': t } : {}) },
    cache: 'no-store',
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok) {
    let detail = ''
    try {
      const j = (await res.json()) as { message?: unknown; error?: unknown }
      detail = String(typeof j.message === 'string' ? j.message : j.error ?? '')
    } catch {}
    const said = detail ? ` (GitLab: ${detail})` : ''
    if (res.status === 401) throw new GitlabError(`GitLab token sai hoặc hết hạn (Settings → GitLab).${said}`)
    if (res.status === 403) throw new GitlabError(`GitLab từ chối (403) — token cần scope read_api cho project này.${said}`)
    if (res.status === 404) throw new GitlabError(t ? `Không thấy project trên ${gitlabBase()} — kiểm tra group/name, hoặc token chưa có quyền.${said}` : `Không thấy project — project private cần GitLab token trong Settings.${said}`)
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
