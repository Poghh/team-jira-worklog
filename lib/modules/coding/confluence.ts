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

async function call<T>(method: 'GET' | 'POST' | 'PUT', pathname: string, body?: unknown, approved?: { create?: boolean; update?: string }): Promise<T> {
  const s = site()
  const url = new URL(pathname, s.origin)
  if (url.origin !== s.origin) throw new DocPublishError('Chặn: link không thuộc site Atlassian đã cấu hình.', 0)
  assertCodingConfluence(method, url.pathname, approved)
  const res = await fetch(url, {
    method,
    headers: { Authorization: s.auth, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'error',
    cache: 'no-store',
  })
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

async function userName(accountId: string): Promise<string> {
  if (!accountId) return ''
  try {
    const u = await call<{ displayName?: string; publicName?: string }>('GET', `/wiki/rest/api/user?accountId=${encodeURIComponent(accountId)}`)
    return u.displayName || u.publicName || accountId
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
  await call<PageJson>(
    'PUT',
    `/wiki/api/v2/pages/${encodeURIComponent(input.pageId)}`,
    { id: input.pageId, status: 'current', title: input.title, body: { representation: 'storage', value: input.storage }, version: { number: input.expected + 1, message: input.message } },
    { update: input.pageId },
  )
  return pageState(input.pageId)
}

/** Confirmed with the page's publish: one image of the document, attached (or replaced by file name). */
export async function attachFile(pageId: string, filename: string, bytes: Buffer, contentType: string): Promise<void> {
  const s = site()
  const url = new URL(`/wiki/rest/api/content/${encodeURIComponent(pageId)}/child/attachment`, s.origin)
  assertCodingConfluence('PUT', url.pathname, { update: pageId })
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(bytes)], { type: contentType }), filename)
  form.append('minorEdit', 'true')
  const res = await fetch(url, { method: 'PUT', headers: { Authorization: s.auth, 'X-Atlassian-Token': 'no-check' }, body: form, redirect: 'error', cache: 'no-store' })
  if (!res.ok) throw new DocPublishError(`Không đính kèm được "${filename}" (Confluence ${res.status}).`, res.status)
}
