import 'server-only'

import fs from 'node:fs/promises'
import path from 'node:path'

import { fetchPages } from '../code-review/confluence'
import type { ConfluenceRef } from '../code-review/model'
import { lineDiff } from './chain'
import { newChange, saveChange } from './changes'
import { getCodingConfig, memberSlug } from './config'
import { pageState } from './confluence'
import { folderExists } from './drive'
import { type SourceRef, featureRepos, featureSources } from './model'
import { getFeature, insertTask, listFeatures, listTasks, patchFeature } from './store'

type Feature = NonNullable<ReturnType<typeof getFeature>>

/** How often the pages a work reads (docs/refs/confluence-*.md) are checked against Confluence. */
const EVERY_MS = 10 * 60 * 1000

const g = globalThis as unknown as { __refWatchAt?: number; __refWatching?: boolean }

/**
 * A Confluence page saved into the work's shared folder (docs/refs/confluence-<id>.md, its images beside it), with
 * the version it was saved at. GET only.
 */
export async function savePageToRefs(f: Feature, info: { url: string; pageId: string; title: string }): Promise<SourceRef> {
  // fetchPages saves under data/code-review/docs/<id>/…; a scratch id, moved into the shared folder, then removed.
  const scratch = 900_000_000 + f.id
  try {
    const docs = await fetchPages(scratch, [{ url: info.url, pageId: info.pageId, title: info.title, children: false, role: 'other', templateId: '' } as ConfluenceRef])
    const doc = docs[0]
    if (!doc) throw new Error('Không đọc được trang.')
    const refs = path.join(f.folder, 'docs', 'refs')
    await fs.mkdir(refs, { recursive: true })
    const filesDir = path.join(path.dirname(doc.path), `${info.pageId}-files`)
    const outFiles = `confluence-${info.pageId}-files`
    const md = (await fs.readFile(doc.path, 'utf8')).split(`${filesDir}/`).join(`${outFiles}/`)
    await fs.writeFile(path.join(refs, `confluence-${info.pageId}.md`), md)
    if (await folderExists(filesDir)) await fs.cp(filesDir, path.join(refs, outFiles), { recursive: true })
    const state = await pageState(info.pageId).catch(() => null)
    return { url: info.url, pageId: info.pageId, title: state?.title || info.title, file: `docs/refs/confluence-${info.pageId}.md`, version: state?.version, editedAt: state?.editedAt }
  } finally {
    await fs.rm(path.join(process.cwd(), 'data', 'code-review', 'docs', String(scratch)), { recursive: true, force: true })
  }
}

/** The tick's share: at most every EVERY_MS, in the background (a slow Confluence never holds the tick). */
export function tickRefWatch() {
  if (g.__refWatching || Date.now() - (g.__refWatchAt ?? 0) < EVERY_MS) return
  g.__refWatching = true
  g.__refWatchAt = Date.now()
  void checkAll()
    .catch((err) => console.error('[coding] ref watch', err))
    .finally(() => {
      g.__refWatching = false
    })
}

async function checkAll() {
  if (!getCodingConfig().member) return
  for (const f of listFeatures('active')) {
    if (!f.folder || !featureSources(f).length || !(await folderExists(f.folder))) continue
    await checkFeature(f).catch((err) => console.error(`[coding] ref watch ${f.jiraKey}`, err))
  }
}

/**
 * Who handled which version of a page, in the shared folder: every member's app watches the same pages, the first to
 * see a new version saves it and records the change request — the others see it handled and only catch up.
 */
type Handled = Record<string, { version: number; by: string; at: string; cr?: string }>
const handledFile = (f: Feature) => path.join(f.folder, 'docs', 'refs', '.versions.json')
async function readHandled(f: Feature): Promise<Handled> {
  try {
    return JSON.parse(await fs.readFile(handledFile(f), 'utf8')) as Handled
  } catch {
    return {}
  }
}

async function checkFeature(f: Feature) {
  // Pages this work publishes itself (its spec / TDD on Confluence) are not sources that change under it.
  const own = new Set(listTasks(f.id).map((t) => t.publish?.pageId).filter(Boolean))
  const sources = featureSources(f)
  let list = sources
  for (const s of sources) {
    if (!s.pageId || own.has(s.pageId)) continue
    const now = await pageState(s.pageId).catch(() => null)
    if (!now?.version) continue
    const handled = (await readHandled(f))[s.pageId]
    let known = s.version ?? handled?.version
    if (!known) {
      // Saved before versions were kept: edited on Confluence after the copy was written means a change.
      const saved = await fs.stat(path.join(f.folder, s.file)).then((x) => x.mtimeMs, () => 0)
      const edited = Date.parse(now.editedAt) || 0
      if (!saved || edited <= saved) {
        list = list.map((x) => (x.pageId === s.pageId ? { ...x, version: now.version, editedAt: now.editedAt } : x))
        continue
      }
      known = 0
    }
    if (now.version <= known) continue
    // Another member's app already took this version in: the copy in the shared folder is new — just catch up.
    if (handled && handled.version >= now.version) {
      list = list.map((x) => (x.pageId === s.pageId ? { ...x, version: handled.version } : x))
      continue
    }
    const cr = await takeNewVersion(f, s, known, now)
    list = list.map((x) => (x.pageId === s.pageId ? { ...x, version: now.version, editedAt: now.editedAt, title: now.title || x.title } : x))
    const all = await readHandled(f)
    all[s.pageId] = { version: now.version, by: memberSlug(getCodingConfig().member), at: new Date().toISOString(), ...(cr ? { cr } : {}) }
    await fs.writeFile(handledFile(f), JSON.stringify(all, null, 2))
  }
  if (JSON.stringify(list) !== JSON.stringify(sources)) patchFeature(f.id, { sources: JSON.stringify(list) })
}

/**
 * A page the work reads has a new version: the old copy goes to docs/history/refs/, the new one takes its place, and
 * a change request with what changed starts the agent that finds what the work's documents / code must follow.
 */
async function takeNewVersion(f: Feature, s: SourceRef, known: number, now: { version: number; editedBy: string; editedAt: string; title: string }): Promise<string | undefined> {
  const file = path.join(f.folder, s.file)
  const old = await fs.readFile(file, 'utf8').catch(() => '')
  const d = new Date()
  const p2 = (n: number) => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`
  const keep = path.join(f.folder, 'docs', 'history', 'refs', `confluence-${s.pageId}`)
  if (old) {
    await fs.mkdir(keep, { recursive: true })
    await fs.writeFile(path.join(keep, `${stamp}-v${known || 'cu'}.md`), old)
  }
  await savePageToRefs(f, s)
  const next = await fs.readFile(file, 'utf8').catch(() => '')
  if (old.trim() === next.trim()) return undefined
  const fr = featureRepos(f)[0]
  if (!fr) return undefined
  const title = now.title || s.title
  const when = now.editedAt ? new Date(now.editedAt).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }) : ''
  const diff = lineDiff(old, next, 12000)
  const text = [
    `Trang Confluence «${title}» mà việc này dựa vào vừa được ${now.editedBy || 'người khác'} sửa${known ? ` (bản ${known} → ${now.version})` : ` (bản ${now.version})`}${when ? ` lúc ${when}` : ''}. App tự phát hiện và đã lưu bản mới vào \`${s.file}\`${old ? `; bản cũ ở \`docs/history/refs/confluence-${s.pageId}/${stamp}-v${known || 'cu'}.md\`` : ''}.`,
    'Đọc chỗ đổi, tìm mọi chỗ trong phân tích, mô tả chức năng, TDD và code của việc này phải sửa theo. Chỗ đổi chỉ là trình bày / chính tả, không đổi hành vi hay hợp đồng API thì nói rõ là không cần sửa gì.',
    diff ? `Chỗ đổi:\n\`\`\`diff\n${diff}\n\`\`\`` : 'Trang đổi nhiều — so cả hai bản.',
  ].join('\n\n')
  const cr = await newChange(f.folder, { title: `«${title}» đổi${known ? ` (bản ${known} → ${now.version})` : ''}`, text, attachments: [{ label: title, rel: s.file }] })
  const taskId = insertTask({ featureId: f.id, jiraKey: f.jiraKey, title: `${cr.id} · ${cr.title}`, mode: 'change', repoId: fr.repoId, baseRef: fr.baseRef, note: `${cr.id}: ${text}\n\nTài liệu đính kèm (đọc trước khi đánh giá):\n- ${title}: \`${s.file}\` trong thư mục chung` })
  await saveChange(f.folder, { ...cr, taskId })
  const { talkToAgent } = await import('./runner')
  await talkToAgent(taskId, '').catch(() => {})
  return cr.id
}
