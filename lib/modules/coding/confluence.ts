import 'server-only'

import { readCreds } from '@/lib/jira/client'

import { assertCodingConfluence } from './guard'

/**
 * Confluence for the Coding module's documents: read a page's current state,
 * create a page, or update one — the last two only with the user's
 * confirmation, and an update always names the version it replaces, so a
 * page someone edited meanwhile is never overwritten (Confluence answers 409).
 */

export class DocPublishError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

function site() {
  const c = readCreds()
  if (!c) throw new DocPublishError('Chưa cấu hình tài khoản Atlassian (Cài đặt → Jira: URL, email, API token).', 0)
  const u = new URL(c.baseUrl)
  return { origin: u.origin, host: u.host, auth: 'Basic ' + Buffer.from(`${c.email}:${c.apiToken}`).toString('base64') }
}

/** A dropped connection (fetch's bare "fetch failed"), told with its cause. */
function netError(err: unknown, what: string): DocPublishError {
  const c = (err as { cause?: { code?: string; message?: string } })?.cause
  const why = c?.code || c?.message || (err as Error)?.message || String(err)
  return new DocPublishError(`Mất kết nối tới Confluence khi ${what} (${why}). Thử lại — phần đã xong được giữ, không làm lại.`, 0)
}

/**
 * fetch, tried again on a dropped connection (Atlassian closes idle sockets
 * mid-publish now and then) — only for calls safe to repeat.
 */
async function send(url: URL, init: RequestInit, what: string, retry: boolean): Promise<Response> {
  for (let i = 0; ; i++) {
    try {
      return await fetch(url, init)
    } catch (err) {
      if (!retry || i >= 2 || !(err instanceof TypeError)) throw netError(err, what)
      await new Promise((r) => setTimeout(r, 1000 * (i + 1)))
    }
  }
}

async function call<T>(method: 'GET' | 'POST' | 'PUT', pathname: string, body?: unknown, approved?: { create?: boolean; update?: string }): Promise<T> {
  const s = site()
  const url = new URL(pathname, s.origin)
  if (url.origin !== s.origin) throw new DocPublishError('Chặn: link không thuộc site Atlassian đã cấu hình.', 0)
  assertCodingConfluence(method, url.pathname, approved)
  const res = await send(
    url,
    {
      method,
      headers: { Authorization: s.auth, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      cache: 'no-store',
    },
    method === 'GET' ? 'đọc trang' : method === 'POST' ? 'tạo trang' : 'cập nhật trang',
    method === 'GET',
  )
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    let msg = ''
    try {
      const j = JSON.parse(text)
      msg = j?.errors?.[0]?.title ?? j?.message ?? ''
    } catch {}
    if (res.status === 409) throw new DocPublishError('Trang vừa được người khác sửa (Confluence báo xung đột phiên bản) — không ghi đè.', 409)
    if (res.status === 403) throw new DocPublishError('Tài khoản không có quyền sửa / tạo trang ở đây (403).', 403)
    if (res.status === 404) throw new DocPublishError('Không thấy trang, hoặc tài khoản không có quyền xem (404).', 404)
    throw new DocPublishError(`Confluence trả lỗi ${res.status}${msg ? `: ${String(msg).slice(0, 300)}` : ''}.`, res.status)
  }
  return (await res.json()) as T
}

export interface PageState {
  id: string
  title: string
  spaceId: string
  version: number
  editedBy: string
  editedAt: string
  url: string
}

interface PageJson {
  id: string
  title: string
  spaceId: string
  version?: { number?: number; authorId?: string; createdAt?: string }
  _links?: { webui?: string; base?: string }
}

/** A person's name does not change: asked once per process (ref-watch asks it for every page every 10 min). */
const names = ((globalThis as { __cfNames?: Map<string, string> }).__cfNames ??= new Map())
async function userName(accountId: string): Promise<string> {
  if (!accountId) return ''
  const known = names.get(accountId)
  if (known) return known
  try {
    const u = await call<{ displayName?: string; publicName?: string }>('GET', `/wiki/rest/api/user?accountId=${encodeURIComponent(accountId)}`)
    const name = u.displayName || u.publicName || accountId
    names.set(accountId, name)
    return name
  } catch {
    return accountId
  }
}

export async function pageState(pageId: string): Promise<PageState> {
  const p = await call<PageJson>('GET', `/wiki/api/v2/pages/${encodeURIComponent(pageId)}`)
  const s = site()
  return {
    id: p.id,
    title: p.title,
    spaceId: p.spaceId,
    version: p.version?.number ?? 0,
    editedBy: await userName(p.version?.authorId ?? ''),
    editedAt: p.version?.createdAt ?? '',
    url: p._links?.webui ? `${s.origin}/wiki${p._links.webui}` : '',
  }
}

/** Confirmed by the user: a new page under `parentId`. */
export async function createPage(input: { spaceId: string; parentId: string; title: string; storage: string }): Promise<PageState> {
  const p = await call<PageJson>(
    'POST',
    '/wiki/api/v2/pages',
    { spaceId: input.spaceId, status: 'current', title: input.title, parentId: input.parentId, body: { representation: 'storage', value: input.storage } },
    { create: true },
  )
  return pageState(p.id)
}

/** Confirmed by the user: replace the body of `pageId`, which must still be at version `expected`. */
export async function updatePage(input: { pageId: string; title: string; storage: string; expected: number; message: string }): Promise<PageState> {
  try {
    await call<PageJson>(
      'PUT',
      `/wiki/api/v2/pages/${encodeURIComponent(input.pageId)}`,
      { id: input.pageId, status: 'current', title: input.title, body: { representation: 'storage', value: input.storage }, version: { number: input.expected + 1, message: input.message } },
      { update: input.pageId },
    )
  } catch (err) {
    // The connection dropped after Confluence may have taken the update: it went through if the page is now at the version this call wrote.
    if (!(err instanceof DocPublishError) || err.status !== 0) throw err
    const now = await pageState(input.pageId).catch(() => null)
    if (now?.version === input.expected + 1) return now
    throw err
  }
  return pageState(input.pageId)
}

/**
 * API v2: v1's list (GET …/child/attachment) is gone, it answers 410; attaching a file is still v1's.
 * The page's attachments by file name: the content hash this app recorded when it attached them ('' if unknown), and where to download it.
 */
export async function pageAttachments(pageId: string): Promise<Map<string, { sha1: string; download: string }>> {
  const out = new Map<string, { sha1: string; download: string }>()
  let next: string | undefined = `/wiki/api/v2/pages/${encodeURIComponent(pageId)}/attachments?limit=100`
  while (next) {
    const j: { results?: Array<{ title?: string; comment?: string; downloadLink?: string }>; _links?: { next?: string } } = await call('GET', next)
    for (const a of j.results ?? [])
      if (a.title) {
        const dl = a.downloadLink ?? ''
        out.set(a.title, { sha1: /^sha1:([0-9a-f]{40})$/.exec(a.comment ?? '')?.[1] ?? '', download: dl && !dl.startsWith('/wiki') ? `/wiki${dl}` : dl })
      }
    next = j._links?.next ? (j._links.next.startsWith('/wiki/') ? j._links.next : `/wiki${j._links.next}`) : undefined
  }
  return out
}

/** The page's attachments by file name → the content hash this app recorded when it attached them ('' if unknown). */
export async function attachmentHashes(pageId: string): Promise<Map<string, string>> {
  return new Map([...(await pageAttachments(pageId))].map(([k, v]) => [k, v.sha1]))
}

/** Confirmed with the page's publish: one image of the document, attached (or replaced by file name). */
export async function attachFile(pageId: string, filename: string, bytes: Buffer, contentType: string, sha1 = ''): Promise<void> {
  const s = site()
  const url = new URL(`/wiki/rest/api/content/${encodeURIComponent(pageId)}/child/attachment`, s.origin)
  assertCodingConfluence('PUT', url.pathname, { update: pageId })
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(bytes)], { type: contentType }), filename)
  form.append('minorEdit', 'true')
  // Recorded so the next publish skips an image that did not change.
  if (sha1) form.append('comment', `sha1:${sha1}`)
  // Attaching by name is a create-or-replace: safe to send again if the connection drops.
  const res = await send(url, { method: 'PUT', headers: { Authorization: s.auth, 'X-Atlassian-Token': 'no-check' }, body: form, redirect: 'error', cache: 'no-store' }, `đính kèm ảnh "${filename}"`, true)
  if (!res.ok) throw new DocPublishError(`Không đính kèm được "${filename}" (Confluence ${res.status}).`, res.status)
}
