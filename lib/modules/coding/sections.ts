/**
 * A long document (analysis, later spec / TDD) as parts to review one by one:
 * split at `##`, and a part about the repos / platforms split again at `###`
 * so each repo gets its own card. A part's id comes from its heading (stable
 * across rewrites); its hash says whether it changed since it was approved.
 * Pure — client components and tests share it.
 */

import { docHash, stripFrontMatter } from './doc-storage'
import { slugify } from './model'

export interface DocSection {
  id: string
  title: string
  body: string
  hash: string
}

export interface SectionReview {
  hash: string
  state: 'ok' | 'fix'
  at: string
  by: string
}

/** todo = not looked at · ok = approved as it is · fix = feedback sent · changed = approved, then rewritten. */
export type SectionState = 'todo' | 'ok' | 'fix' | 'changed'

const H = /^(#{2,3})\s+(.*?)\s*#*\s*$/
const plain = (t: string) => t.replace(/^\d+(\.\d+)*\.?\s+/, '').replace(/[`*_]/g, '').trim()
/** A part split per repo / platform. */
const PER_REPO = /repo|nền tảng|nen tang|platform/i

export function splitSections(md: string): DocSection[] {
  const lines = stripFrontMatter(md).replace(/\r/g, '').split('\n')
  const raw: Array<{ id: string; title: string; lines: string[] }> = []
  let cur: (typeof raw)[number] = { id: 'mo-dau', title: 'Mở đầu', lines: [] }
  let h2: { id: string; title: string; split: boolean } | null = null
  let fence = false
  for (const l of lines) {
    if (/^```/.test(l)) fence = !fence
    const m = fence ? null : H.exec(l)
    if (m && m[1] === '##') {
      raw.push(cur)
      const title = plain(m[2])
      h2 = { id: slugify(title, 40) || 'phan', title, split: PER_REPO.test(title) }
      cur = { id: h2.id, title, lines: [l] }
      continue
    }
    if (m && m[1] === '###' && h2?.split) {
      raw.push(cur)
      const sub = plain(m[2])
      cur = { id: `${h2.id}/${slugify(sub, 40) || 'phan'}`, title: `${h2.title} › ${sub}`, lines: [l] }
      continue
    }
    cur.lines.push(l)
  }
  raw.push(cur)
  const seen = new Map<string, number>()
  const out: DocSection[] = []
  for (const s of raw) {
    const body = s.lines.join('\n').trim()
    // A heading with nothing under it (the `##` before its `###` parts) is not a part to review.
    if (!body || (s.lines.filter((x) => x.trim()).length <= 1 && H.test(s.lines[0] ?? ''))) continue
    const n = seen.get(s.id) ?? 0
    seen.set(s.id, n + 1)
    out.push({ id: n ? `${s.id}-${n + 1}` : s.id, title: s.title, body, hash: docHash(body) })
  }
  return out
}

export function sectionState(s: DocSection, r: SectionReview | undefined): SectionState {
  if (!r) return 'todo'
  if (r.state === 'fix') return r.hash === s.hash ? 'fix' : 'todo'
  return r.hash === s.hash ? 'ok' : 'changed'
}

/** Feedback on one part, as the message the agent reads; the prefix marks which part a thread belongs to. */
export const SECTION_TAG = (title: string) => `[Phần «${title}»]`

export function sectionMessage(title: string, text: string, approved: string[]): string {
  return [`${SECTION_TAG(title)} ${text.trim()}`, '', `(Chỉ sửa phần «${title}»; các phần khác giữ nguyên văn${approved.length ? ` — đã duyệt: ${approved.map((t) => `«${t}»`).join(', ')}` : ''}. Trả lời ngắn trong \`reply\`.)`].join('\n')
}

/** Which part a user message is feedback on, and the text without the app's note. */
export function parseSectionMessage(body: string): { title: string; text: string } | null {
  const m = /^\[Phần «(.+?)»\]\s*([\s\S]*)$/.exec(body)
  if (!m) return null
  return { title: m[1], text: m[2].replace(/\n*\(Chỉ sửa phần «[\s\S]*$/, '').trim() }
}
