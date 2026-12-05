import 'server-only'

import fs from 'node:fs/promises'
import path from 'node:path'

import { getCodingConfig, memberSlug } from './config'
import { folderExists } from './drive'
import type { ChangeItemOut } from './model'

/**
 * Change requests: the requirement changed after the analysis (or while /
 * after coding). Each one is changes/CR-<n>-<stamp>-<member>.{json,md} in the
 * shared folder — the JSON for apps, the markdown for people and agents —
 * written only by the member who raised it. A read-only agent works out what
 * it touches; the items are then applied one by one and ticked off.
 */

export interface ChangeItem extends ChangeItemOut {
  n: number
  state: 'todo' | 'done' | 'skipped'
  why: string
  at: string
}

/** A document attached to a change request: a file / Confluence page saved in docs/refs/, or a plain link. */
export interface ChangeAttachment {
  label: string
  /** Saved in the shared folder (agents read it there). */
  rel?: string
  /** A link the app could not save (Figma, web…): passed on as it is. */
  url?: string
}

export interface ChangeRequest {
  id: string
  /** File name without extension: CR-03-20261205-1530-callmechick */
  base: string
  owner: string
  created: string
  title: string
  text: string
  attachments?: ChangeAttachment[]
  /** The scan agent's task on the owner's machine. */
  taskId: number
  status: 'scanning' | 'ready' | 'failed'
  summary: string
  report: string
  items: ChangeItem[]
}

const dirOf = (folder: string) => path.join(folder, 'changes')

export async function listChanges(folder: string): Promise<ChangeRequest[]> {
  if (!folder) return []
  let names: string[] = []
  try {
    names = (await fs.readdir(dirOf(folder))).filter((n) => /^CR-\d+-.*\.json$/.test(n))
  } catch {
    return []
  }
  const out: ChangeRequest[] = []
  for (const n of names) {
    try {
      const v = JSON.parse(await fs.readFile(path.join(dirOf(folder), n), 'utf8')) as ChangeRequest
      if (v && typeof v.id === 'string') out.push({ ...v, base: n.replace(/\.json$/, ''), items: Array.isArray(v.items) ? v.items : [] })
    } catch {}
  }
  return out.sort((a, b) => b.created.localeCompare(a.created))
}

function markdown(cr: ChangeRequest): string {
  const tick = { todo: '[ ]', done: '[x]', skipped: '[-]' } as const
  return [
    '---',
    `owner: ${cr.owner}`,
    'type: change',
    `id: ${cr.id}`,
    `created: ${cr.created}`,
    '---',
    '',
    `# ${cr.id} · ${cr.title}`,
    '',
    cr.text,
    '',
    cr.attachments?.length ? `## Tài liệu đính kèm\n\n${cr.attachments.map((a) => `- ${a.label}${a.rel ? ` — \`${a.rel}\`` : ''}${a.url ? ` — ${a.url}` : ''}`).join('\n')}\n` : '',
    cr.summary ? `## Ảnh hưởng\n\n${cr.summary}\n` : '',
    cr.report ? `${cr.report}\n` : '',
    cr.items.length ? `## Việc cần làm\n\n${cr.items.map((i) => `- ${tick[i.state]} ${i.title}${i.repo ? ` (${i.repo})` : ''}${i.part ? ` — phần «${i.part}»` : ''}${i.task ? ` — task \`${i.task}\`` : ''}${i.state === 'skipped' && i.why ? ` — bỏ qua: ${i.why}` : ''}\n  ${i.note.replace(/\n/g, '\n  ')}`).join('\n')}\n` : '',
  ]
    .filter((x) => x !== '')
    .join('\n')
}

export async function saveChange(folder: string, cr: ChangeRequest) {
  await fs.mkdir(dirOf(folder), { recursive: true })
  const json = path.join(dirOf(folder), `${cr.base}.json`)
  await fs.writeFile(`${json}.tmp`, JSON.stringify(cr, null, 2))
  await fs.rename(`${json}.tmp`, json)
  await fs.writeFile(path.join(dirOf(folder), `${cr.base}.md`), markdown(cr))
}

/** A new change request, numbered after every member's (CR-01, CR-02…). */
export async function newChange(folder: string, input: { title: string; text: string; attachments?: ChangeAttachment[] }): Promise<ChangeRequest> {
  if (!(await folderExists(folder))) throw new Error('Chưa có thư mục chung của việc này.')
  const me = memberSlug(getCodingConfig().member)
  const all = await listChanges(folder)
  const n = all.reduce((m, c) => Math.max(m, Number(/^CR-(\d+)/.exec(c.id)?.[1] ?? 0)), 0) + 1
  const d = new Date()
  const p2 = (x: number) => String(x).padStart(2, '0')
  const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`
  const id = `CR-${p2(n)}`
  const cr: ChangeRequest = { id, base: `${id}-${stamp}-${me}`, owner: me, created: d.toISOString(), title: input.title, text: input.text, attachments: input.attachments ?? [], taskId: 0, status: 'scanning', summary: '', report: '', items: [] }
  await saveChange(folder, cr)
  return cr
}

/** This member's change request scanned by `taskId`. */
export async function changeOfTask(folder: string, taskId: number): Promise<ChangeRequest | null> {
  const me = memberSlug(getCodingConfig().member)
  return (await listChanges(folder)).find((c) => c.taskId === taskId && c.owner === me) ?? null
}
