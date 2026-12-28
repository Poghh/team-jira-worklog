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

/**
 * Small edits inside parts: each `find` (verbatim text of the part, found exactly once there) becomes `replace`.
 * Cheaper than sending a whole part back for a sentence or an AC. An edit that does not match once, or that
 * would drop a part heading, is not applied and comes back in `failed`.
 */
/** Character bigrams of a text (spaces folded): for a rough "how alike" of two passages. */
function bigrams(t: string): Map<string, number> {
  const s = t.toLowerCase().replace(/\s+/g, ' ').trim()
  const m = new Map<string, number>()
  for (let i = 0; i < s.length - 1; i++) m.set(s.slice(i, i + 2), (m.get(s.slice(i, i + 2)) ?? 0) + 1)
  return m
}

function alike(a: string, b: string): number {
  const x = bigrams(a)
  const y = bigrams(b)
  let both = 0
  let all = 0
  for (const [k, n] of x) {
    both += Math.min(n, y.get(k) ?? 0)
    all += n
  }
  for (const n of y.values()) all += n
  return all ? (2 * both) / all : 0
}

/**
 * The passage of `own` the agent meant when its `find` is not word for word (it wrote a comma for "và", dropped a
 * word): the run of as many lines that reads most like it — only when clearly alike and clearly the one.
 */
export function nearestPassage(own: string, find: string): { at: number; text: string } | null {
  const lines = own.split('\n')
  const want = find.replace(/\n+$/, '').split('\n')
  const n = want.length
  const offs: number[] = []
  let o = 0
  for (const l of lines) {
    offs.push(o)
    o += l.length + 1
  }
  // Line by line: every line alike (a blank one blank), so a long line cannot carry a short one that differs.
  const scoreAt = (i: number) => {
    let low = 1
    let sum = 0
    for (let k = 0; k < n; k++) {
      const a = lines[i + k]!
      const b = want[k]!
      const sc = !a.trim() || !b.trim() ? (!a.trim() && !b.trim() ? 1 : 0) : a === b ? 1 : alike(a, b)
      low = Math.min(low, sc)
      sum += sc
    }
    return { low, avg: sum / n }
  }
  const good: Array<{ i: number; avg: number }> = []
  for (let i = 0; i + n <= lines.length; i++) {
    const { low, avg } = scoreAt(i)
    if (low >= 0.8 && avg >= 0.9) good.push({ i, avg })
  }
  // Exactly one such place: two alike blocks (the same dialog under three criteria) is a guess — left to the agent.
  if (good.length !== 1) return null
  const i = good[0]!.i
  return { at: offs[i]!, text: lines.slice(i, i + n).join('\n') }
}

/**
 * The agent's change (`find` → `replace`) made on `near` — the passage it meant but misquoted: only what differs
 * between `find` and `replace` is changed, so the words it misquoted stay as the document has them. Null when the
 * changed words cannot be placed for sure.
 */
export function patchNear(near: string, find: string, replace: string): string | null {
  let p = 0
  while (p < find.length && p < replace.length && find[p] === replace[p]) p++
  let s = 0
  while (s < find.length - p && s < replace.length - p && find[find.length - 1 - s] === replace[replace.length - 1 - s]) s++
  const old = find.slice(p, find.length - s)
  const neu = replace.slice(p, replace.length - s)
  const once = (t: string) => (t && near.indexOf(t) >= 0 && near.indexOf(t) === near.lastIndexOf(t) ? near.indexOf(t) : -1)
  if (old) {
    const i = once(old)
    return i < 0 ? null : near.slice(0, i) + neu + near.slice(i + old.length)
  }
  // Only added words: placed after the words before them (or before the words after them).
  if (!s) return near + neu
  if (!p) return neu + near
  for (const k of [40, 24, 12]) {
    const left = find.slice(Math.max(0, p - k), p)
    const i = left.length >= 8 ? once(left) : -1
    if (i >= 0) return near.slice(0, i + left.length) + neu + near.slice(i + left.length)
    const right = find.slice(find.length - s, find.length - s + k)
    const j = right.length >= 8 ? once(right) : -1
    if (j >= 0) return near.slice(0, j) + neu + near.slice(j)
  }
  return null
}

export function applyEdits(md: string, edits: Array<{ part: string; find: string; replace: string }>): { text: string; failed: Array<{ part: string; find: string; replace: string; why: string; near?: string }>; touched: string[]; applied: Array<{ part: string; find: string; replace: string }> } {
  let text = stripFrontMatter(md).replace(/\r/g, '').trim()
  const failed: Array<{ part: string; find: string; replace: string; why: string; near?: string }> = []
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
    let at = own.indexOf(find)
    let replace = e.replace
    let len = find.length
    if (at >= 0 && own.indexOf(find, at + 1) >= 0) {
      failed.push({ ...e, why: 'đoạn này có nhiều chỗ trong phần — chép dài hơn cho đủ phân biệt' })
      continue
    }
    if (at < 0) {
      // Misquoted by a word or a comma: the passage it clearly meant, changed only where find and replace differ.
      const near = nearestPassage(own, find)
      // Already reads like the change (sent again after it went in): nothing to do twice.
      if (near && alike(near.text, e.replace) > alike(near.text, find)) {
        failed.push({ ...e, why: 'đoạn này có vẻ đã được sửa rồi — kiểm tra lại', near: near.text })
        continue
      }
      const patched = near ? patchNear(near.text, find, e.replace) : null
      if (!near || patched === null) {
        failed.push({ ...e, why: 'không thấy nguyên văn đoạn này trong phần', ...(near ? { near: near.text } : {}) })
        continue
      }
      at = near.at
      replace = patched
      len = near.text.length
    }
    const heads = (t: string) => t.split('\n').filter((l) => /^##\s/.test(l))
    if (heads(own.slice(at, at + len)).some((h) => !heads(replace).includes(h))) {
      failed.push({ ...e, why: 'sửa làm mất tiêu đề phần — gửi lại cả phần trong `parts`' })
      continue
    }
    // A paragraph taken out leaves the blank lines around it behind: one blank line where the seams meet, not a gap.
    const seam = (x: string, y: string) => (/\n*$/.exec(x)![0].length + /^\n*/.exec(y)![0].length > 2 ? `${x.replace(/\n+$/, '')}\n\n${y.replace(/^\n+/, '')}` : x + y)
    const next = seam(seam(own.slice(0, at), replace), own.slice(at + len))
    text = [...lines.slice(0, p.start), ...next.split('\n'), ...lines.slice(p.end)].join('\n').trim()
    if (!touched.includes(p.title)) touched.push(p.title)
    applied.push({ part: p.title, find: own.slice(at, at + len), replace })
  }
  return { text, failed, touched, applied }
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

type ImpactAskItem = { kind: 'conflict' | 'unneeded' | 'update'; from: string[]; why: string }

/** " sau khi sửa «A», «B»" — nothing when the turn that raised the warning changed no part. */
const afterEdit = (from: string[], lead: string) => (from.length ? `${lead} «${from.join('», «')}»` : '')

/**
 * What «Cập nhật đồng bộ» asks of one part: each of its impact warnings word for word, so the fix clears just
 * those (impactAsked) — the others on the part still stand.
 */
export function impactAsk(items: ImpactAskItem[]): string {
  const end = 'Xem lại và sửa cho khớp (bỏ nếu thật sự không còn cần).'
  if (items.length === 1) {
    const [x] = items
    return `${x.kind === 'unneeded' ? 'Phần này có thể không còn cần' : 'Phần này cần sửa cho khớp'}${afterEdit(x.from, ' sau khi sửa')}: ${x.why}\n${end}`
  }
  const lines = items.map((x, i) => `${i + 1}. ${x.kind === 'unneeded' ? '(có thể không còn cần) ' : ''}${x.from.length ? `${afterEdit(x.from, 'do sửa')}: ` : ''}${x.why}`)
  return [`Phần này cần sửa cho khớp sau khi sửa các phần khác — xử lý cả ${items.length} điểm trong một lần:`, ...lines, end].join('\n')
}

/** Whether an ask was made by impactAsk (the warnings it names are those whose words it quotes). */
export function impactAsked(text: string): boolean {
  return /^Phần này (?:cần sửa cho khớp|có thể không còn cần)(?: sau khi sửa |: )/.test(text)
}

/** Feedback on one part, as the message the agent reads; the prefix marks which part a thread belongs to. */
export const SECTION_TAG = (title: string) => `[Phần «${title}»]`

/**
 * `wide`: the message is about the reviewer's points — fixing one may change every part it touches (approved ones
 * too), so the note does not hold the agent to this part (it refused the other parts R6 needed changed). The same
 * for a sync of the parts out of step (impactAsk): held to one part, each fix put another part out of step.
 */
export function sectionMessage(title: string, text: string, approved: string[], wide: boolean | 'chat' = false): string {
  const note = impactAsked(text)
    ? `(Đồng bộ tài liệu: sửa mọi phần cần đổi để cả tài liệu khớp nhau, kể cả phần đã duyệt — nói rõ đã sửa phần nào. Trả lời ngắn trong \`reply\`.)`
    : wide === 'chat'
    ? `(Nhắn từ khung chat: sửa mọi chỗ tin này nói tới, kể cả ở phần khác và phần đã duyệt — nói rõ đã sửa phần nào; chỗ không liên quan giữ nguyên văn. Trả lời ngắn trong \`reply\`.)`
    : wide
    ? `(Góp ý của reviewer: sửa mọi phần mà góp ý cần đổi, kể cả phần đã duyệt — nói rõ đã sửa phần nào. Trả lời ngắn trong \`reply\`.)`
    : `(Chỉ sửa phần «${title}»; các phần khác giữ nguyên văn${approved.length ? ` — đã duyệt: ${approved.map((t) => `«${t}»`).join(', ')}` : ''}. Trả lời ngắn trong \`reply\`.)`
  return [`${SECTION_TAG(title)} ${text.trim()}`, '', note].join('\n')
}

/** Which part a user message is feedback on, and the text without the app's note. */
export function parseSectionMessage(body: string): { title: string; text: string } | null {
  const m = /^\[Phần «(.+?)»\]\s*([\s\S]*)$/.exec(body)
  if (!m) return null
  return { title: m[1], text: m[2].replace(/\n*\((Chỉ sửa phần «|Góp ý của reviewer: sửa mọi phần|Đồng bộ tài liệu: sửa mọi phần|Nhắn từ khung chat: sửa mọi chỗ)[\s\S]*$/, '').trim() }
}

/**
 * What the app did not put into the document of an agent's answer, said under that answer — the agent's `reply`
 * reads as if every edit went in ("Chưa áp dụng vào «X»: lý do"), one line per part.
 */
export function notApplied(items: Array<{ part: string; why: string }>): string {
  const per = new Map<string, string[]>()
  for (const x of items) {
    const list = per.get(x.part) ?? []
    if (!list.includes(x.why)) list.push(x.why)
    per.set(x.part, list)
  }
  return per.size ? `\n\n${[...per].map(([part, why]) => `Chưa áp dụng vào «${part}»: ${why.join('; ')}.`).join('\n')}` : ''
}

const NOT_ASKED = 'phần của bạn (bạn tự sửa / nhờ sửa theo ý bạn) mà lượt này không hỏi tới'

/** Changes the agent made to parts that are the user's own, not asked about: held back, put in by one click (withheldParts). */
export const withheldNote = (titles: string[]): string => `**App chưa ghi vào tài liệu**: ${titles.map((t) => `«${t}»`).join(', ')} là phần của bạn mà lượt này không hỏi tới. Bấm «Áp dụng các chỗ sửa này» bên dưới nếu bạn muốn đổi.\n\n`

/** The parts whose changes an answer held back, read off its text (answers from before `withheldNote` too). */
export function withheldParts(body: string): string[] {
  const now = /^\*\*App chưa ghi vào tài liệu\*\*: (.+?) là phần của bạn/.exec(body)
  if (now) return [...now[1].matchAll(/«(.+?)»(?=, «|$)/g)].map((x) => x[1])
  return [...body.matchAll(/^Chưa áp dụng vào «(.+)»: (.*)$/gm)].filter((x) => x[2].includes(NOT_ASKED)).map((x) => x[1])
}
