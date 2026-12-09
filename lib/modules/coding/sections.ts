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
export function replaceParts(md: string, repl: Array<{ title: string; markdown: string; removed?: string[]; exact?: boolean }>): { text: string; missed: string[]; cut: Array<{ title: string; lost: string[] }> } {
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
    // Sub-headings dropped on purpose pass: those the agent names in `removed`, or every one when the part was
    // built by the app from the current text (`exact`: small edits applied — nothing could be left out by accident).
    const meant = (r.removed ?? []).map((h) => plain(h.replace(/^#+\s*/, '')).toLowerCase())
    const lost = r.exact ? [] : subHeadings(p.body).filter((h) => !subHeadings(r.markdown).includes(h) && !meant.includes(h))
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

/** A small change in a part: `old` word for word as the part has it now, `new` in its place. */
export interface PartEdit {
  title: string
  old: string
  new: string
}

/**
 * Small changes to parts turned into the parts rewritten whole (on top of the
 * parts already rewritten in `parts`), so a fix of a few sentences in a long
 * part does not have to send the whole part back. An edit whose `old` is not
 * in its part exactly once is not applied — returned in `missed`.
 */
export function applyEdits<P extends { title: string; markdown: string }>(md: string, parts: P[], edits: PartEdit[]): { parts: Array<P | { title: string; markdown: string; exact: true }>; missed: PartEdit[] } {
  const all = splitSections(md)
  const same = (a: string, b: string) => a.trim() === b.trim() || plain(a).toLowerCase() === plain(b).toLowerCase()
  const out: Array<P | { title: string; markdown: string; exact: true }> = parts.map((p) => ({ ...p }))
  const missed: PartEdit[] = []
  for (const e of edits) {
    let target = out.find((p) => same(p.title, e.title))
    if (!target) {
      const doc = all.find((p) => same(p.title, e.title))
      if (!doc) {
        missed.push(e)
        continue
      }
      // Taken from the document as it is: what the edits leave out of it, they removed on purpose.
      target = { title: doc.title, markdown: doc.body, exact: true as const }
      out.push(target)
    }
    const old = target.markdown.split(e.old).length === 2 ? e.old : target.markdown.split(e.old.trim()).length === 2 && e.old.trim() ? e.old.trim() : ''
    if (!old) {
      missed.push(e)
      continue
    }
    target.markdown = target.markdown.replace(old, () => (old === e.old ? e.new : e.new.trim()))
  }
  // A part named only by edits that all missed is not rewritten.
  return { parts: out.filter((p) => parts.some((x) => same(x.title, p.title)) || edits.some((e) => same(e.title, p.title) && !missed.includes(e))), missed }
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
