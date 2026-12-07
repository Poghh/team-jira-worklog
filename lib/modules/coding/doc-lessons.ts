import 'server-only'

import fs from 'node:fs/promises'
import path from 'node:path'

/**
 * How the user wants documents written, learnt from their own edits ("bỏ phần
 * dư thừa", "viết AC theo hành vi"…): kept on this machine, read by every
 * document agent and reviewer from then on.
 */
export interface DocLesson {
  id: string
  /** spec / tdd / analysis */
  kind: string
  text: string
  why: string
  feature: string
  at: string
}

const FILE = path.join(process.cwd(), 'data', 'coding', 'doc-lessons.json')

export async function listDocLessons(): Promise<DocLesson[]> {
  try {
    const v = JSON.parse(await fs.readFile(FILE, 'utf8')) as DocLesson[]
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}

export async function addDocLessons(kind: string, feature: string, items: Array<{ text: string; why?: string }>): Promise<number> {
  const all = await listDocLessons()
  let n = 0
  for (const x of items) {
    const text = x.text.trim()
    if (!text || all.some((l) => l.text.toLowerCase() === text.toLowerCase())) continue
    all.push({ id: `${Date.now().toString(36)}${n}`, kind, text, why: (x.why ?? '').trim(), feature, at: new Date().toISOString() })
    n++
  }
  await fs.mkdir(path.dirname(FILE), { recursive: true })
  await fs.writeFile(FILE, JSON.stringify(all, null, 2))
  return n
}

export async function removeDocLesson(id: string): Promise<void> {
  const all = await listDocLessons()
  await fs.writeFile(FILE, JSON.stringify(all.filter((l) => l.id !== id), null, 2))
}

/** The lessons for a kind of document, as a block for a prompt ('' when none). */
export async function docLessonsText(kind: string): Promise<string> {
  const list = (await listDocLessons()).filter((l) => l.kind === kind || (kind !== 'analysis' && l.kind === 'doc'))
  if (!list.length) return ''
  return ['', '## Người dùng muốn tài liệu được viết thế này (rút từ chỉnh sửa tay của họ — làm theo)', ...list.slice(-30).map((l) => `- ${l.text}`)].join('\n')
}
