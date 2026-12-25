import 'server-only'

import fs from 'node:fs/promises'
import path from 'node:path'

import { isCoding } from './code-phase'
import { getCodingConfig, memberSlug } from './config'
import { getTaskRow } from './store'

/*
 * Document changes decided while mocking up, held to be sent as ONE change
 * request once the screens are done — instead of a change request (scan,
 * document edit, review, approval, the chain run again) for every decision.
 * Meanwhile every sketch / mockup turn is given the list and follows it.
 *
 * One file per member in the shared folder (changes/held-<member>.json): each
 * member writes only their own; everyone's agents read all of them.
 */

export interface HeldChange {
  id: string
  /** The talk it came from (`sketch:<slug>:<at>`, `msg:<id>`), on task `taskId`. */
  source: string
  taskId: number
  app: string
  /** Screen it was decided on ('' when not from a screen). */
  screen: string
  text: string
  at: string
  member: string
  /** Found while coding: written down once the code is done; does not hold publishing back meanwhile. */
  code?: boolean
}

/** A batch sent as one change request: its document changes need not be sent back to the mockup tasks that followed them. */
export interface HeldBatch {
  cr: string
  base: string
  at: string
  apps: string[]
  held: HeldChange[]
  /** From the code phase: the code already does it, so the documents follow the code and nothing is sent back to change it. */
  code?: boolean
}

interface HeldFile {
  held: HeldChange[]
  batches: HeldBatch[]
}

const dir = (folder: string) => path.join(folder, 'changes')
const fileOf = (folder: string, member: string) => path.join(dir(folder), `held-${member}.json`)

async function readFile(file: string): Promise<HeldFile> {
  try {
    const v = JSON.parse(await fs.readFile(file, 'utf8')) as Partial<HeldFile>
    return { held: Array.isArray(v.held) ? v.held : [], batches: Array.isArray(v.batches) ? v.batches : [] }
  } catch {
    return { held: [], batches: [] }
  }
}

const me = () => memberSlug(getCodingConfig().member)

/** This member's file. Changes held by a code task before they were marked `code` are marked by their task. */
async function readOwn(folder: string): Promise<HeldFile> {
  const v = await readFile(fileOf(folder, me()))
  const fromCode = (h: HeldChange) => {
    const t = getTaskRow(h.taskId)
    return Boolean(t && isCoding(t))
  }
  return { ...v, held: v.held.map((h) => (h.code === undefined && fromCode(h) ? { ...h, code: true } : h)) }
}

async function writeOwn(folder: string, v: HeldFile) {
  await fs.mkdir(dir(folder), { recursive: true })
  await fs.writeFile(fileOf(folder, me()), JSON.stringify(v, null, 2))
}

/** Every member's held changes and sent batches. */
export async function heldOf(folder: string): Promise<HeldFile> {
  if (!folder) return { held: [], batches: [] }
  const names = (await fs.readdir(dir(folder)).catch(() => [] as string[])).filter((n) => /^held-.+\.json$/.test(n))
  const all = await Promise.all(names.map((n) => (n === `held-${me()}.json` ? readOwn(folder) : readFile(path.join(dir(folder), n)))))
  return { held: all.flatMap((x) => x.held).sort((a, b) => a.at.localeCompare(b.at)), batches: all.flatMap((x) => x.batches) }
}

/** The family a source belongs to: a later suggestion in the same sketch talk replaces the earlier one. */
const familyOf = (source: string) => (/^sketch:([^:]+):/.exec(source)?.[1] ? `sketch:${/^sketch:([^:]+):/.exec(source)![1]}` : source)

/** Held: a later one from the same talk replaces the earlier (returned, to clear its mark). */
export async function holdChange(folder: string, input: Omit<HeldChange, 'id' | 'at' | 'member'>): Promise<{ held: HeldChange; replaced: HeldChange[] }> {
  const own = await readOwn(folder)
  const fam = familyOf(input.source)
  const replaced = own.held.filter((h) => h.taskId === input.taskId && familyOf(h.source) === fam && h.source !== input.source)
  // Several held in a row can fall in the same millisecond: each keeps an id of its own.
  let stamp = Date.now()
  while (own.held.some((h) => h.id === `H${stamp.toString(36)}`)) stamp++
  const held: HeldChange = { ...input, id: `H${stamp.toString(36)}`, at: new Date().toISOString(), member: me() }
  own.held = [...own.held.filter((h) => !replaced.includes(h) && !(h.taskId === input.taskId && h.source === input.source)), held]
  await writeOwn(folder, own)
  return { held, replaced }
}

export async function dropHeld(folder: string, id: string): Promise<HeldChange | null> {
  const own = await readOwn(folder)
  const h = own.held.find((x) => x.id === id) ?? null
  if (!h) return null
  own.held = own.held.filter((x) => x.id !== id)
  await writeOwn(folder, own)
  return h
}

/** The own held changes, now sent as change request `cr`: out of the list, kept as a batch. */
export async function markSent(folder: string, cr: { id: string; base: string }): Promise<HeldChange[]> {
  const own = await readOwn(folder)
  const sent = own.held
  if (!sent.length) return []
  own.batches = [...own.batches, { cr: cr.id, base: cr.base, at: new Date().toISOString(), apps: [...new Set(sent.map((h) => h.app).filter(Boolean))], held: sent, ...(sent.some((h) => h.code) ? { code: true } : {}) }]
  own.held = []
  await writeOwn(folder, own)
  return sent
}

/** The change request text for the held changes: one item each, with where it was decided. */
export function batchText(held: HeldChange[]): string {
  return [
    held.some((h) => h.code)
      ? `Gộp ${held.length} thay đổi tài liệu đã chốt trong lúc code (code đã làm theo các thay đổi này). Chỉ GHI LẠI vào tài liệu, không phân tích lại và không đổi hướng.`
      : `Gộp ${held.length} thay đổi tài liệu đã chốt trong lúc làm mockup (agent mockup đã làm theo các thay đổi này).`,
    '',
    ...held.map((h, i) => `### ${i + 1}. ${h.app}${h.screen ? ` · màn «${h.screen}»` : ''}\n${h.text.trim()}\n`),
  ].join('\n')
}

/** For sketch / mockup / code turns and code reviews: decided, not in the documents yet — follow these over the documents. */
export function heldBlock(held: HeldChange[]): string {
  if (!held.length) return ''
  return [
    '## Thay đổi đã chốt, CHƯA vào tài liệu',
    'Các thay đổi dưới đây đã chốt trong lúc làm mockup / code và sẽ ghi gộp vào tài liệu một lần sau. Làm theo các thay đổi này, kể cả khi phân tích / mô tả chức năng / TDD còn ghi khác (hai thay đổi trái nhau thì theo cái sau). Không coi là lệch tài liệu, không nêu lại ở `doc_change`.',
    ...held.map((h) => `- ${h.app}${h.screen ? ` · màn «${h.screen}»` : ''}: ${h.text.trim().replace(/\n+/g, ' ').slice(0, 1500)}`),
  ].join('\n')
}
