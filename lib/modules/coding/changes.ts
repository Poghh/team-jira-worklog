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
  /** update: held until these document tasks (the code task's own spec / TDD, changed by the same request) are approved again (held-items.ts); empty = only for the code to be let go on (`stopsCode`). */
  waitDocs?: number[]
  /** skipped: the change request whose scan took this item over (change-overlap.ts). */
  mergedInto?: string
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
  /** Messages drafted for other teams (before threads existed; read as threads). */
  drafts?: Array<{ to: string; title: string; body: string; at: string }>
  /** The talk with other teams (web, BE, PO…), one thread per topic, until each is agreed. */
  threads?: TeamThread[]
  /**
   * Hands-off (default on): the agent agrees a thread it finds settled; once
   * every thread is agreed, the items are updated and the document items
   * applied without a click. Off = every step by hand.
   */
  auto?: boolean
  /** Set when the items were updated by the hands-off flow: apply them once that turn is done. */
  applyNext?: boolean
  /** It changes the direction: no code agent runs until the documents it touches are settled (code-stop.ts). */
  stopsCode?: { at: string; by: string }
  /** The agreed outcomes the items were last updated with (outcomesKey): nothing new to fold in while they match. */
  syncedOutcomes?: string
  /** The other open requests its last scan was compared with. */
  checkedWith?: string[]
}

/** What was agreed with the teams, as one comparable string. */
export function outcomesKey(threads: Array<{ id: string; status: string; outcome: string }>): string {
  return threads
    .filter((t) => t.status === 'agreed')
    .map((t) => `${t.id}:${t.outcome}`)
    .join('\n')
}

export interface TeamMessage {
  /** me = what this side sends (drafted by the agent or written by hand) · team = their answer · note = the user's own note · agent = the agent's reading of the thread. */
  from: 'me' | 'team' | 'note' | 'agent'
  text: string
  at: string
  /** Drafted by the agent. */
  agent?: boolean
}

export interface TeamThread {
  id: string
  to: string
  topic: string
  status: 'draft' | 'sent' | 'answered' | 'agreed'
  /** What was agreed, in one or two lines. */
  outcome: string
  /** Agreed by the agent (hands-off), not by the user. */
  byAgent?: boolean
  messages: TeamMessage[]
}

/** A request's threads; old drafts become threads of their own. */
export function threadsOf(cr: ChangeRequest): TeamThread[] {
  if (cr.threads) return cr.threads
  return (cr.drafts ?? []).map((d, i) => ({ id: `T${i + 1}`, to: d.to, topic: d.title, status: 'draft' as const, outcome: '', messages: [{ from: 'me' as const, text: d.body, at: d.at, agent: true }] }))
}

/** The thread a message to the change's agent is about ("[Trao đổi T2 · …"), if any. */
export const threadsOfAsk = (body: string): string[] => (/^\[Trao đổi (T\d+(?:,\s*T\d+)*)\b/.exec(body)?.[1] ?? '').split(/,\s*/).filter(Boolean)

/** Threads with an answer from the other team that the agent has not read yet. */
export function unreadReplies(threads: TeamThread[]): TeamThread[] {
  return threads.filter((t) => {
    const lastTeam = t.messages.map((m) => m.from).lastIndexOf('team')
    const lastAgent = t.messages.map((m) => m.from).lastIndexOf('agent')
    return t.status !== 'agreed' && lastTeam > lastAgent
  })
}

/** Drafts from the agent into the threads: a reply in an existing thread (by id), or a new one. */
export function addDrafts(threads: TeamThread[], drafts: Array<{ to: string; title: string; body: string; thread?: string }>, at: string): TeamThread[] {
  const out = threads.map((t) => ({ ...t, messages: [...t.messages] }))
  for (const d of drafts) {
    const t = d.thread ? out.find((x) => x.id === d.thread) : undefined
    if (t) {
      t.messages.push({ from: 'me', text: d.body, at, agent: true })
      // A new message to send: the thread is open again until it goes out.
      t.status = 'draft'
    } else {
      const n = out.reduce((m, x) => Math.max(m, Number(x.id.slice(1)) || 0), 0) + 1
      out.push({ id: `T${n}`, to: d.to, topic: d.title, status: 'draft', outcome: '', messages: [{ from: 'me', text: d.body, at, agent: true }] })
    }
  }
  return out
}

/** A message to the change's agent that asks it to fold the discussion into the items (otherwise a chat turn only talks). */
export const UPDATE_ITEMS_TAG = '[Cập nhật mục]'

const dirOf = (folder: string) => path.join(folder, 'changes')

export const THREAD_LABEL = { draft: 'nháp', sent: 'đã gửi', answered: 'đã phản hồi', agreed: 'đã chốt' } as const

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
    threadsOf(cr).length
      ? `## Trao đổi với các team\n\n${threadsOf(cr)
          .map((t) => `### ${t.id} · ${t.to} — ${t.topic} (${THREAD_LABEL[t.status]})\n\n${t.messages.map((m) => `- **${m.from === 'me' ? 'Mình' : m.from === 'team' ? t.to : m.from === 'agent' ? 'Agent' : 'Ghi chú'}** (${m.at.slice(0, 16).replace('T', ' ')}): ${m.text.replace(/\n/g, '\n  ')}`).join('\n')}${t.outcome ? `\n\n**Chốt:** ${t.outcome}` : ''}\n`)
          .join('\n')}`
      : '',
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
export async function newChange(folder: string, input: { title: string; text: string; attachments?: ChangeAttachment[]; stopsCode?: boolean }): Promise<ChangeRequest> {
  if (!(await folderExists(folder))) throw new Error('Chưa có thư mục chung của việc này.')
  const me = memberSlug(getCodingConfig().member)
  const all = await listChanges(folder)
  const n = all.reduce((m, c) => Math.max(m, Number(/^CR-(\d+)/.exec(c.id)?.[1] ?? 0)), 0) + 1
  const d = new Date()
  const p2 = (x: number) => String(x).padStart(2, '0')
  const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`
  const id = `CR-${p2(n)}`
  const cr: ChangeRequest = { id, base: `${id}-${stamp}-${me}`, owner: me, created: d.toISOString(), title: input.title, text: input.text, attachments: input.attachments ?? [], taskId: 0, status: 'scanning', summary: '', report: '', items: [], ...(input.stopsCode ? { stopsCode: { at: d.toISOString(), by: me } } : {}) }
  await saveChange(folder, cr)
  return cr
}

/** This member's change request scanned by `taskId`. */
export async function changeOfTask(folder: string, taskId: number): Promise<ChangeRequest | null> {
  const me = memberSlug(getCodingConfig().member)
  return (await listChanges(folder)).find((c) => c.taskId === taskId && c.owner === me) ?? null
}

/* ── undo: the documents as they were before a change request was applied ── */

const backupDir = (folder: string, base: string) => path.join(dirOf(folder), `${base}.before`)
const keyOf = (folder: string, file: string) => path.relative(folder, file).split(path.sep).join('__')

/** Keep a document's text from before this request touched it (once — the first application wins). */
export async function backupDoc(folder: string, base: string, file: string) {
  const dir = backupDir(folder, base)
  const to = path.join(dir, keyOf(folder, file))
  if (await fs.stat(to).then(() => true, () => false)) return
  const raw = await fs.readFile(file, 'utf8').catch(() => null)
  if (raw === null) return
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(to, raw)
}

/** The documents this request has backups of: path in the shared folder → text before. */
export async function backupsOf(folder: string, base: string): Promise<Array<{ file: string; text: string }>> {
  const dir = backupDir(folder, base)
  const names = await fs.readdir(dir).catch(() => [] as string[])
  const out: Array<{ file: string; text: string }> = []
  for (const n of names) out.push({ file: path.join(folder, ...n.split('__')), text: await fs.readFile(path.join(dir, n), 'utf8') })
  return out
}

export async function dropBackups(folder: string, base: string) {
  await fs.rm(backupDir(folder, base), { recursive: true, force: true })
}

/** Asks the change's agent to compare its items with the other open requests (the prompt carries theirs: change-overlap.ts). */
export const dedupeMessage = (ids: string[]): string => `${UPDATE_ITEMS_TAG} Đối chiếu với ${ids.join(', ')} và bỏ phần trùng: gộp các mục trùng vào danh sách của bạn, khai mục đã gộp trong replaces, trả lại đầy đủ items, cập nhật summary và report. Chỗ nào trái nhau thì hỏi tôi.`

/** The message that folds what was agreed with the teams into the items. */
export function updateItemsMessage(cr: ChangeRequest): string {
  const all = threadsOf(cr)
  const agreed = all.filter((t) => t.status === 'agreed')
  const open = all.filter((t) => t.status !== 'agreed')
  return `${UPDATE_ITEMS_TAG} Gộp những gì đã trao đổi / chốt vào danh sách việc: trả lại đầy đủ items (giữ tiêu đề các mục không đổi), cập nhật summary và report.${
    agreed.length ? `\n\nĐã chốt với các team:\n${agreed.map((t) => `- ${t.id} · ${t.to} — ${t.topic}: ${t.outcome}`).join('\n')}` : ''
  }${open.length ? `\n\nChưa chốt (giữ là câu hỏi mở / rủi ro): ${open.map((t) => `${t.id} · ${t.to} — ${t.topic}`).join('; ')}` : ''}`
}

/** decisions/<stamp>-<member>-cr-NN-chot-voi-cac-team.md: what was agreed with each team. */
export async function writeAgreedDecision(folder: string, cr: ChangeRequest, jiraKey: string) {
  const agreed = threadsOf(cr).filter((t) => t.status === 'agreed')
  if (!agreed.length) return
  const me = memberSlug(getCodingConfig().member)
  const d = new Date()
  const p2 = (n: number) => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`
  const head = ['---', `owner: ${me}`, 'type: decision', `feature: ${jiraKey}`, `created: ${d.toISOString().slice(0, 16).replace('T', ' ')}`, '---', ''].join('\n')
  await fs.mkdir(path.join(folder, 'decisions'), { recursive: true })
  await fs.writeFile(
    path.join(folder, 'decisions', `${stamp}-${me}-${cr.id.toLowerCase()}-chot-voi-cac-team.md`),
    `${head}# ${cr.id}: đã chốt với các team\n\n${agreed.map((t) => `- **${t.to} — ${t.topic}**: ${t.outcome}${t.byAgent ? ' _(agent chốt)_' : ''}`).join('\n')}\n`,
  )
}

/** The app side that applies a request's document items (lives with the actions); registered at load. */
let applier: ((featureId: number, base: string) => Promise<{ ok: boolean; message: string }>) | null = null
export function setChangeApplier(fn: typeof applier) {
  applier = fn
}
export function changeApplier() {
  return applier
}
