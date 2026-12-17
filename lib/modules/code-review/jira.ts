import 'server-only'

import fs from 'node:fs/promises'
import path from 'node:path'

import { JiraError, jiraFetch, readCreds } from '@/lib/jira/client'

import { parsePageUrl } from './confluence-md'
import { assertJiraRequest } from './guard'
import { type RemoteLink, type TicketJson, ticketToMarkdown } from './jira-md'
import type { DocFile } from './model'
import { DOCS_DIR } from './uploads'

/**
 * Jira tickets as requirements for a PR review — read only.
 *
 * Same Atlassian account as everywhere else in the app, but every request goes
 * through `assertJiraRequest` (guard.ts): GET one issue, GET its remote links.
 * A review never edits, moves, comments on or logs work against a ticket.
 *
 * Each round fetches the tickets afresh and saves them as Markdown under
 * data/code-review/docs/<item>/<stamp>-jira/, next to the round's other docs.
 */

async function get<T>(pathname: string): Promise<T> {
  const c = readCreds()
  if (!c) throw new JiraError('Chưa cấu hình Jira (Cài đặt → Jira: URL, email, API token).', 0, pathname)
  const url = new URL(pathname, c.baseUrl)
  // Checked after URL normalisation, so "../" cannot walk out of the allowlist.
  if (url.origin !== new URL(c.baseUrl).origin) throw new JiraError('Chặn: không phải site Jira đã cấu hình.', 0, pathname)
  assertJiraRequest('GET', url.pathname)
  // Every agent turn's prompt reads its tickets (4 calls each): kept 2 minutes, shared while in flight.
  const key = url.pathname + url.search
  const hit = ticketReads.get(key)
  if (hit && Date.now() - hit.at < 120_000) return hit.p as Promise<T>
  const p = jiraFetch<T>(key, { fresh: true })
  ticketReads.set(key, { at: Date.now(), p })
  p.catch(() => ticketReads.delete(key))
  return p
}
const ticketReads = ((globalThis as { __jiraTicketReads?: Map<string, { at: number; p: Promise<unknown> }> }).__jiraTicketReads ??= new Map())

const browseUrl = (key: string) => `${readCreds()?.baseUrl ?? ''}/browse/${key}`

async function readTicket(key: string): Promise<TicketJson> {
  return get<TicketJson>(`/rest/api/3/issue/${encodeURIComponent(key)}?fields=*all&expand=names`)
}

export interface LinkedPage {
  url: string
  /** As the ticket's link names it; '' when only the URL is known. */
  title: string
}

/** The Confluence pages among a ticket's links, on this Atlassian site — one per page. */
function confluenceLinks(links: string[], remote: RemoteLink[]): LinkedPage[] {
  const c = readCreds()
  if (!c) return []
  const host = new URL(c.baseUrl).host
  const out: LinkedPage[] = []
  const ids = new Set<string>()
  for (const l of links) {
    const id = parsePageUrl(l, host)
    if (id && !ids.has(id)) {
      ids.add(id)
      const title = remote.find((r) => r.object?.url === l)?.object?.title ?? ''
      out.push({ url: l, title: title === 'Wiki Page' ? '' : title })
    }
  }
  return out
}

const remoteLinks = (key: string) => get<RemoteLink[]>(`/rest/api/3/issue/${encodeURIComponent(key)}/remotelink`).catch(() => [] as RemoteLink[])

interface Rendered {
  key: string
  summary: string
  status: string
  type: string
  url: string
  updated: string
  markdown: string
  pages: LinkedPage[]
  parentKey: string
  parentSummary: string
}

const parentReads = ((globalThis as { __jiraParents?: Map<string, { at: number; parent: string }> }).__jiraParents ??= new Map())

/**
 * Each ticket's parent key ('' for none), read with only the `parent` field. A parent seldom changes: kept 6 hours
 * per key, so cutting branches does not read Jira again and again. Unreadable keys are left out.
 */
export async function ticketParents(keys: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  for (const key of [...new Set(keys)]) {
    const hit = parentReads.get(key)
    if (hit && Date.now() - hit.at < 6 * 3600_000) {
      out.set(key, hit.parent)
      continue
    }
    try {
      const t = await get<{ fields: { parent?: { key: string } } }>(`/rest/api/3/issue/${encodeURIComponent(key)}?fields=parent`)
      const parent = t.fields.parent?.key ?? ''
      parentReads.set(key, { at: Date.now(), parent })
      out.set(key, parent)
    } catch {
      /* unknown: not independent */
    }
  }
  return out
}

async function render(key: string): Promise<Rendered> {
  const issue = await readTicket(key)
  const remote = await remoteLinks(issue.key)
  // A subtask's requirement usually lives on the story above it; a bug's
  // epic is where the TDD pages tend to be linked.
  const parentKey = issue.fields.parent?.key
  const parent = parentKey ? await readTicket(parentKey).catch(() => null) : null
  const parentRemote = parent ? await remoteLinks(parent.key) : []
  const url = browseUrl(issue.key)
  const { markdown, links } = ticketToMarkdown({ issue, url, remote, parent, parentRemote })
  return {
    key: issue.key,
    summary: issue.fields.summary ?? '',
    status: issue.fields.status?.name ?? '',
    type: issue.fields.issuetype?.name ?? '',
    url,
    updated: issue.fields.updated ?? '',
    markdown,
    pages: confluenceLinks(links, [...remote, ...parentRemote]),
    parentKey: parent?.key ?? '',
    parentSummary: parent?.fields.summary ?? '',
  }
}

export interface TicketFetch {
  docs: DocFile[]
  /** Pasted tickets that could not be read — said in the prompt, not fatal. */
  problems: string[]
  /** Confluence pages the tickets link to (not read unless also pasted). */
  pages: string[]
}

/**
 * The round's tickets, saved as Markdown. A pasted ticket that cannot be read
 * is reported; one only guessed from the branch / title is dropped quietly —
 * "FOO-1" in a branch name is often not a ticket at all.
 */
export async function fetchTickets(itemId: number, plan: Array<{ key: string; auto: boolean }>): Promise<TicketFetch> {
  const out: TicketFetch = { docs: [], problems: [], pages: [] }
  if (!plan.length) return out
  if (!readCreds()) {
    if (plan.some((p) => !p.auto)) out.problems.push('Chưa cấu hình Jira nên không đọc được ticket nào.')
    return out
  }
  const dir = path.join(DOCS_DIR, String(itemId), `${Date.now()}-jira`)
  for (const p of plan) {
    let t: Rendered
    try {
      t = await render(p.key)
    } catch (err) {
      if (!p.auto) out.problems.push(`${p.key}: ${(err as Error).message}`)
      continue
    }
    if (out.docs.some((d) => d.ticket?.key === t.key)) continue
    await fs.mkdir(dir, { recursive: true })
    const file = path.join(dir, `${t.key}.md`)
    await fs.writeFile(file, t.markdown)
    out.docs.push({
      name: `${t.key} · ${t.summary}`,
      role: 'spec',
      path: file,
      ticket: { key: t.key, url: t.url, updated: t.updated, ...(p.auto ? { auto: true } : {}) },
    })
    for (const pg of t.pages) if (!out.pages.includes(pg.url)) out.pages.push(pg.url)
  }
  return out
}

export interface TicketPreview {
  key: string
  ok: boolean
  error?: string
  summary?: string
  status?: string
  type?: string
  url?: string
  /** Confluence pages linked from the ticket (or its parent) — offered to add as context. */
  pages?: LinkedPage[]
  /** The task above a subtask (its key, its title): a branch for all its subtasks can be named after it. */
  parentKey?: string
  parentSummary?: string
}

/** Pasted keys, read now: proof each one exists, and the Confluence pages it links to. */
export async function previewTickets(keys: string[]): Promise<TicketPreview[]> {
  const out: TicketPreview[] = []
  for (const key of keys.slice(0, 10)) {
    try {
      const t = await render(key)
      out.push({ key: t.key, ok: true, summary: t.summary, status: t.status, type: t.type, url: t.url, pages: t.pages, parentKey: t.parentKey, parentSummary: t.parentSummary })
    } catch (err) {
      out.push({ key, ok: false, error: (err as Error).message })
    }
  }
  return out
}

/** One ticket as markdown (and its parent), read now — for the Coding module's agent prompt. GET only. */
export async function ticketMarkdown(key: string): Promise<{ summary: string; url: string; markdown: string }> {
  const t = await render(key)
  return { summary: t.summary, url: t.url, markdown: t.markdown }
}
