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

interface Ranged extends DocSection {
  /** Line range [start, end) in the document without its front matter. */
  start: number
  end: number
}

function splitRanged(md: string): { lines: string[]; parts: Ranged[] } {
  const lines = stripFrontMatter(md).replace(/\r/g, '').split('\n')
  const raw: Array<{ id: string; title: string; start: number; end: number }> = []
  let cur = { id: 'mo-dau', title: 'Mở đầu', start: 0, end: 0 }
  let h2: { id: string; title: string; split: boolean } | null = null
  let fence = false
  lines.forEach((l, i) => {
    if (/^```/.test(l)) fence = !fence
    const m = fence ? null : H.exec(l)
    if (m && m[1] === '##') {
      raw.push({ ...cur, end: i })
      const title = plain(m[2])
      h2 = { id: slugify(title, 40) || 'phan', title, split: PER_REPO.test(title) }
      cur = { id: h2.id, title, start: i, end: 0 }
      return
    }
    if (m && m[1] === '###' && h2?.split) {
      raw.push({ ...cur, end: i })
      const sub = plain(m[2])
      cur = { id: `${h2.id}/${slugify(sub, 40) || 'phan'}`, title: `${h2.title} › ${sub}`, start: i, end: 0 }
    }
  })
  raw.push({ ...cur, end: lines.length })
  const seen = new Map<string, number>()
  const parts: Ranged[] = []
  for (const s of raw) {
    const own = lines.slice(s.start, s.end)
    const body = own.join('\n').trim()
    // A heading with nothing under it (the `##` before its `###` parts) is not a part to review.
    if (!body || (own.filter((x) => x.trim()).length <= 1 && H.test(own[0] ?? ''))) continue
    // Before the first section only the page title (`# …`): the page's own title on Confluence, not a part.
    if (s.id === 'mo-dau' && own.every((x) => !x.trim() || /^#\s/.test(x))) continue
    const n = seen.get(s.id) ?? 0
    seen.set(s.id, n + 1)
    parts.push({ id: n ? `${s.id}-${n + 1}` : s.id, title: s.title, body, hash: docHash(body), start: s.start, end: s.end })
  }
  return { lines, parts }
}

export function splitSections(md: string): DocSection[] {
  return splitRanged(md).parts.map(({ start: _s, end: _e, ...p }) => p)
}

/**
 * The document with some parts rewritten (by title), everything else byte
 * for byte as it was — so parts nobody touched keep their approval.
 * Returns the new text (without front matter) and the titles it could not place.
 */
export function replaceParts(md: string, repl: Array<{ title: string; markdown: string }>): { text: string; missed: string[]; cut: Array<{ title: string; lost: string[] }> } {
  const { lines, parts } = splitRanged(md)
  const missed: string[] = []
  const cut: Array<{ title: string; lost: string[] }> = []
  const edits: Array<{ start: number; end: number; text: string }> = []
  for (const r of repl) {
    const p = parts.find((x) => x.title === r.title.trim()) ?? parts.find((x) => plain(x.title).toLowerCase() === plain(r.title).toLowerCase())
    if (!p || edits.some((e) => e.start === p.start)) {
      missed.push(r.title)
      continue
    }
    // A part sent back without some of its sub-headings (an agent that rewrote only the story it was asked about):
    // not placed — the old part stays whole rather than losing what it left out.
    const lost = subHeadings(p.body).filter((h) => !subHeadings(r.markdown).includes(h))
    if (lost.length) {
      cut.push({ title: p.title, lost })
      continue
    }
    // Keep the blank lines that separated the part from the next one.
    const own = lines.slice(p.start, p.end)
    let tail = 0
    while (tail < own.length && !own[own.length - 1 - tail].trim()) tail++
    edits.push({ start: p.start, end: p.end, text: `${r.markdown.trim()}${'\n'.repeat(tail)}` })
  }
  const out = [...lines]
  for (const e of edits.sort((a, b) => b.start - a.start)) out.splice(e.start, e.end - e.start, ...e.text.split('\n'))
  return { text: out.join('\n').trim(), missed, cut }
}

/**
 * Small edits inside parts: each `find` (verbatim text of the part, found exactly once there) becomes `replace`.
 * Cheaper than sending a whole part back for a sentence or an AC. An edit that does not match once, or that
 * would drop a part heading, is not applied and comes back in `failed`.
 */
export function applyEdits(md: string, edits: Array<{ part: string; find: string; replace: string }>): { text: string; failed: Array<{ part: string; find: string; why: string }>; touched: string[]; applied: Array<{ part: string; find: string; replace: string }> } {
  let text = stripFrontMatter(md).replace(/\r/g, '').trim()
  const failed: Array<{ part: string; find: string; why: string }> = []
  const touched: string[] = []
  const applied: Array<{ part: string; find: string; replace: string }> = []
  for (const e of edits) {
    const find = e.find.replace(/\r/g, '')
    if (!find.trim()) {
      failed.push({ ...e, why: 'đoạn cần thay trống' })
      continue
    }
    const { lines, parts } = splitRanged(text)
    const p = parts.find((x) => x.title === e.part.trim()) ?? parts.find((x) => plain(x.title).toLowerCase() === plain(e.part).toLowerCase())
    if (!p) {
      failed.push({ ...e, why: 'không thấy phần này' })
      continue
    }
    const own = lines.slice(p.start, p.end).join('\n')
    const at = own.indexOf(find)
    if (at < 0 || own.indexOf(find, at + 1) >= 0) {
      failed.push({ ...e, why: at < 0 ? 'không thấy nguyên văn đoạn này trong phần' : 'đoạn này có nhiều chỗ trong phần — chép dài hơn cho đủ phân biệt' })
      continue
    }
    const heads = (t: string) => t.split('\n').filter((l) => /^##\s/.test(l))
    if (heads(find).some((h) => !heads(e.replace).includes(h))) {
      failed.push({ ...e, why: 'sửa làm mất tiêu đề phần — gửi lại cả phần trong `parts`' })
      continue
    }
    const next = own.slice(0, at) + e.replace + own.slice(at + find.length)
    text = [...lines.slice(0, p.start), ...next.split('\n'), ...lines.slice(p.end)].join('\n').trim()
    if (!touched.includes(p.title)) touched.push(p.title)
    applied.push({ ...e, part: p.title })
  }
  return { text, failed, touched, applied }
}

/**
 * The part a name points at, as Claude writes it in a talk: the part's title, or a heading inside a part
 * («2.4 Feature Scope» sits in «Requirement Specification») — then `sub` is that heading.
 */
export function partNamed<T extends { title: string; body: string }>(parts: T[], name: string): { part: T; sub: string } | null {
  const raw = name.replace(/^#+\s*/, '').replace(/[`*_]/g, '').trim().toLowerCase()
  const want = plain(raw)
  if (!want) return null
  const same = parts.find((p) => p.title.trim().toLowerCase() === raw) ?? parts.find((p) => plain(p.title).toLowerCase() === want)
  if (same) return { part: same, sub: '' }
  const heads = parts.flatMap((part) => {
    let fence = false
    return part.body.split('\n').flatMap((l) => {
      if (/^```/.test(l)) fence = !fence
      const m = fence ? null : /^#{3,6}\s+(.*?)\s*#*\s*$/.exec(l)
      return m ? [{ part, sub: m[1].replace(/[`*_]/g, '').trim() }] : []
    })
  })
  // With its number first: two parts can each have a heading of the same name.
  const exact = heads.find((h) => h.sub.toLowerCase() === raw)
  if (exact) return exact
  const named = heads.filter((h) => plain(h.sub).toLowerCase() === want)
  if (named.length === 1) return named[0]!
  const near = parts.find((p) => p.title.toLowerCase().includes(want) || want.includes(p.title.trim().toLowerCase()))
  return near ? { part: near, sub: '' } : null
}

/** The ### headings inside a part (outside code), compared without numbering / emphasis. */
function subHeadings(md: string): string[] {
  let fence = false
  const out: string[] = []
  for (const l of md.replace(/\r/g, '').split('\n')) {
    if (/^```/.test(l)) fence = !fence
    const m = fence ? null : /^###\s+(.*?)\s*#*\s*$/.exec(l)
    if (m) out.push(plain(m[1]).toLowerCase())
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

/** Changes the agent made to parts that are the user's own, not asked about: held back, put in by one click (withheldParts). */
export const withheldNote = (titles: string[]): string => `**App chưa ghi vào tài liệu**: ${titles.map((t) => `«${t}»`).join(', ')} là phần của bạn mà lượt này không hỏi tới. Bấm «Áp dụng các chỗ sửa này» bên dưới nếu bạn muốn đổi.\n\n`

/** The parts whose changes an answer held back, read off its text (answers from before `withheldNote` too). */
export function withheldParts(body: string): string[] {
  const said = /^\*\*App chưa ghi vào tài liệu\*\*: (.+?) là phần của bạn/.exec(body) ?? /^Giữ nguyên phần của bạn: (.+) — agent đề xuất đổi/m.exec(body)
  return said ? [...said[1].matchAll(/«(.+?)»(?=, «|$)/g)].map((x) => x[1]) : []
}
