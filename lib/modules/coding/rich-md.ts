/**
 * Markdown of a document part as blocks to edit in place (the "Sửa tay"
 * editor): each block drawn as HTML, and the blank lines around it kept, so a
 * block the user did not touch goes back word for word — only the blocks they
 * changed are written again from what they see.
 *
 * Pure (no DOM): the way back from HTML to markdown lives in the editor.
 */

export type RichBlockKind = 'heading' | 'para' | 'list' | 'table' | 'fence' | 'quote' | 'image' | 'hr'

export interface RichBlock {
  kind: RichBlockKind
  /** The block's lines exactly as in the markdown. */
  lines: string[]
  /** Blank lines just before it. */
  gap: number
}

export interface RichDoc {
  blocks: RichBlock[]
  /** Blank lines after the last block. */
  tail: number
}

const LIST = /^(\s*)([-*+]|\d+[.)])\s+/
const HEADING = /^(#{1,6})\s+(.*)$/
const IMAGE = /^\s*!\[([^\]]*)\]\(([^)\s]+)\)\s*$/
const HR = /^\s*([-*_])(\s*\1){2,}\s*$/
const FENCE = /^\s*(```|~~~)/
const blank = (l: string) => !l.trim()

export function splitRich(md: string): RichDoc {
  const lines = md.split('\n')
  const blocks: RichBlock[] = []
  let gap = 0
  let i = 0
  const push = (kind: RichBlockKind, from: number, to: number) => {
    blocks.push({ kind, lines: lines.slice(from, to), gap })
    gap = 0
  }
  while (i < lines.length) {
    const l = lines[i]
    if (blank(l)) {
      gap++
      i++
      continue
    }
    const start = i
    const fence = FENCE.exec(l)
    if (fence) {
      i++
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) i++
      push('fence', start, Math.min(i + 1, lines.length))
      i = Math.min(i + 1, lines.length)
      continue
    }
    if (HEADING.test(l)) {
      push('heading', start, ++i)
      continue
    }
    if (IMAGE.test(l)) {
      push('image', start, ++i)
      continue
    }
    if (HR.test(l) && !LIST.test(l)) {
      push('hr', start, ++i)
      continue
    }
    if (l.trimStart().startsWith('|')) {
      while (i < lines.length && lines[i].trimStart().startsWith('|')) i++
      push('table', start, i)
      continue
    }
    if (l.trimStart().startsWith('>')) {
      while (i < lines.length && lines[i].trimStart().startsWith('>')) i++
      push('quote', start, i)
      continue
    }
    if (LIST.test(l)) {
      i++
      // Further items, and lines indented under an item (its continuation or a nested list).
      while (i < lines.length && !blank(lines[i]) && (LIST.test(lines[i]) || /^\s+\S/.test(lines[i]))) i++
      push('list', start, i)
      continue
    }
    i++
    while (i < lines.length && !blank(lines[i]) && !FENCE.test(lines[i]) && !HEADING.test(lines[i]) && !LIST.test(lines[i]) && !lines[i].trimStart().startsWith('|') && !IMAGE.test(lines[i])) i++
    push('para', start, i)
  }
  return { blocks, tail: gap }
}

/** The markdown back from blocks (the inverse of splitRich when nothing changed). */
export function joinRich(doc: RichDoc): string {
  // Only blank lines: n of them are n - 1 newlines.
  if (!doc.blocks.length) return '\n'.repeat(Math.max(0, doc.tail - 1))
  let out = ''
  doc.blocks.forEach((b, i) => {
    out += (i === 0 ? '' : '\n') + '\n'.repeat(b.gap) + b.lines.join('\n')
  })
  return out + '\n'.repeat(doc.tail)
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const attr = (s: string) => esc(s).replace(/"/g, '&quot;')

/** Inline markdown → HTML: code spans, images, links, bold, italic, strikethrough. */
export function inlineHtml(text: string, imageBase = ''): string {
  const held: string[] = []
  let s = marks(text, imageBase, held)
  // Held pieces may hold others (a link's text with code in it): put back until none is left.
  while (/\u0000\d+\u0000/.test(s)) s = s.replace(/\u0000(\d+)\u0000/g, (_, k: string) => held[Number(k)] ?? '')
  return s
}

/** `held`: pieces already turned to HTML, left in the text as placeholders (shared with a link's own text). */
function marks(text: string, imageBase: string, held: string[]): string {
  const hold = (html: string) => {
    held.push(html)
    return `\u0000${held.length - 1}\u0000`
  }
  // Code spans, images and links first (from the raw text), so nothing inside them is read as markup.
  let s = text.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_, _t, code: string) => hold(`<code>${esc(code)}</code>`))
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt: string, src: string) => hold(imgHtml(alt, src, imageBase)))
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, t: string, href: string) => hold(`<a href="${attr(href)}">${marks(t, imageBase, held)}</a>`))
  s = esc(s)
  s = s.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>')
  s = s.replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?!\w)/g, '$1<strong>$2</strong>')
  s = s.replace(/(^|[^*\w])\*(?=\S)([^*]*?\S)\*(?![*\w])/g, '$1<em>$2</em>')
  s = s.replace(/(^|[^\w])_(?=\S)([^_]*?\S)_(?!\w)/g, '$1<em>$2</em>')
  return s.replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<s>$1</s>')
}

function imgHtml(alt: string, src: string, imageBase: string): string {
  const url = /^(https?:|data:|\/)/.test(src) ? src : `${imageBase}${encodeURIComponent(src)}`
  return `<img src="${attr(url)}" alt="${attr(alt)}" data-src="${attr(src)}">`
}

interface Item {
  indent: number
  ordered: boolean
  lines: string[]
}

function listItems(lines: string[]): Item[] {
  const items: Item[] = []
  for (const l of lines) {
    const m = LIST.exec(l)
    if (m) items.push({ indent: m[1].length, ordered: /\d/.test(m[2]), lines: [l.slice(m[0].length)] })
    else if (items.length) items[items.length - 1].lines.push(l.trim())
  }
  return items
}

function listHtml(items: Item[], imageBase: string): string {
  let out = ''
  const stack: Array<{ indent: number; tag: string }> = []
  for (const it of items) {
    while (stack.length && it.indent < stack[stack.length - 1].indent) out += `</li></${stack.pop()!.tag}>`
    const top = stack[stack.length - 1]
    if (!top || it.indent > top.indent) {
      const tag = it.ordered ? 'ol' : 'ul'
      out += `<${tag}>`
      stack.push({ indent: it.indent, tag })
    } else out += '</li>'
    out += `<li>${it.lines.map((x) => inlineHtml(x, imageBase)).join('<br>')}`
  }
  while (stack.length) out += `</li></${stack.pop()!.tag}>`
  return out
}

/** A table row's cells — `|` inside a code span or escaped `\|` stays in the cell. */
function cells(row: string): string[] {
  const s = row.trim().replace(/^\|/, '').replace(/\|$/, '')
  const out: string[] = []
  let cur = ''
  let tick = false
  for (let k = 0; k < s.length; k++) {
    const c = s[k]
    if (c === '\\' && s[k + 1] === '|') {
      cur += '\\|'
      k++
    } else if (c === '`') {
      tick = !tick
      cur += c
    } else if (c === '|' && !tick) {
      out.push(cur.trim())
      cur = ''
    } else cur += c
  }
  out.push(cur.trim())
  return out
}

const isSep = (row: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(row)

/** One block as HTML, its top element marked `data-b` with the block's index. */
export function blockHtml(b: RichBlock, index: number, imageBase = ''): string {
  const d = `data-b="${index}"`
  switch (b.kind) {
    case 'heading': {
      const m = HEADING.exec(b.lines[0])!
      return `<h${m[1].length} ${d}>${inlineHtml(m[2], imageBase)}</h${m[1].length}>`
    }
    case 'image': {
      const m = IMAGE.exec(b.lines[0])!
      return `<p ${d}>${imgHtml(m[1], m[2], imageBase)}</p>`
    }
    case 'hr':
      return `<hr ${d}>`
    case 'fence': {
      const lang = FENCE.exec(b.lines[0]) ? b.lines[0].trim().replace(/^(```|~~~)/, '') : ''
      const body = b.lines.slice(1, b.lines.length > 1 && FENCE.test(b.lines[b.lines.length - 1]) ? -1 : undefined)
      return `<pre ${d} data-lang="${attr(lang)}">${esc(body.join('\n'))}</pre>`
    }
    case 'quote':
      return `<blockquote ${d}>${b.lines.map((l) => inlineHtml(l.trimStart().replace(/^>\s?/, ''), imageBase)).join('<br>')}</blockquote>`
    case 'list':
      return listHtml(listItems(b.lines), imageBase).replace(/^<(ul|ol)>/, `<$1 ${d}>`)
    case 'table': {
      const sep = b.lines.findIndex(isSep)
      const head = sep === 1 ? [b.lines[0]] : []
      const body = b.lines.filter((_, k) => k !== sep && !(sep === 1 && k === 0))
      const row = (r: string, tag: 'th' | 'td') => `<tr>${cells(r).map((c) => `<${tag}>${inlineHtml(c.replace(/<br\s*\/?>/gi, '\n'), imageBase).replace(/\n/g, '<br>')}</${tag}>`).join('')}</tr>`
      return `<table ${d}${sep >= 0 ? ` data-sep="${attr(b.lines[sep])}"` : ''}>${head.length ? `<thead>${head.map((r) => row(r, 'th')).join('')}</thead>` : ''}<tbody>${body.map((r) => row(r, 'td')).join('')}</tbody></table>`
    }
    default:
      return `<p ${d}>${b.lines.map((l) => inlineHtml(l, imageBase)).join('<br>')}</p>`
  }
}

export function docHtml(doc: RichDoc, imageBase = ''): string {
  return doc.blocks.map((b, i) => blockHtml(b, i, imageBase)).join('')
}
