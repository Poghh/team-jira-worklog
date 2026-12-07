/**
 * A whole document (TDD, spec) in markdown → Confluence storage XHTML:
 * headings, paragraphs, bullet / numbered lists (nested by indent), tables,
 * code blocks, quotes, rules, and inline code / bold / italic / links. Pure,
 * so tests/coding-doc.mts can pin it.
 */

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export function inline(s: string): string {
  return s
    .split(/(`[^`]+`)/g)
    .map((p) => {
      if (/^`[^`]+`$/.test(p)) return `<code>${esc(p.slice(1, -1))}</code>`
      return esc(p)
        // Images from the document's own folder become page attachments (uploaded on publish).
        .replace(/!\[([^\]]*)\]\((?:mockups|refs)\/([^)\s/]+\.(?:png|jpe?g|svg))\)/gi, '<ac:image ac:alt="$1" ac:width="420"><ri:attachment ri:filename="$2" /></ac:image>')
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/~~([^~]+)~~/g, '<s>$1</s>')
        .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
        .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>')
    })
    .join('')
}

const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/

function cells(line: string): string[] {
  const t = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return t.split('|').map((c) => c.trim())
}

function list(lines: string[], start: number): { html: string; next: number } {
  // Items at the first line's indent; deeper lines nest under the item before them.
  const base = (LIST.exec(lines[start])?.[1] ?? '').length
  const ordered = /^\d/.test(LIST.exec(lines[start])?.[2] ?? '')
  const items: string[] = []
  let i = start
  while (i < lines.length) {
    const m = LIST.exec(lines[i])
    if (!m) {
      // A wrapped continuation line of the item before.
      if (lines[i].trim() && /^\s+/.test(lines[i]) && items.length && !LIST.test(lines[i])) {
        items[items.length - 1] += ` ${inline(lines[i].trim())}`
        i++
        continue
      }
      break
    }
    const indent = m[1].length
    if (indent < base) break
    if (indent > base) {
      const sub = list(lines, i)
      if (items.length) items[items.length - 1] += sub.html
      else items.push(sub.html)
      i = sub.next
      continue
    }
    items.push(inline(m[3]))
    i++
  }
  const tag = ordered ? 'ol' : 'ul'
  return { html: `<${tag}>${items.map((x) => `<li>${x}</li>`).join('')}</${tag}>`, next: i }
}

export function markdownToStorageDoc(md: string): string {
  const lines = md.replace(/\r/g, '').split('\n')
  const out: string[] = []
  let i = 0
  while (i < lines.length) {
    const l = lines[i]
    const fence = /^```\s*([\w+-]*)\s*$/.exec(l)
    if (fence) {
      const body: string[] = []
      i++
      while (i < lines.length && !/^```\s*$/.test(lines[i])) body.push(lines[i++])
      i++
      const lang = fence[1] ? `<ac:parameter ac:name="language">${esc(fence[1])}</ac:parameter>` : ''
      out.push(`<ac:structured-macro ac:name="code">${lang}<ac:plain-text-body><![CDATA[${body.join('\n').replace(/]]>/g, ']]]]><![CDATA[>')}]]></ac:plain-text-body></ac:structured-macro>`)
      continue
    }
    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(l)
    if (h) {
      out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`)
      i++
      continue
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) {
      out.push('<hr />')
      i++
      continue
    }
    if (l.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
      const head = cells(l)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]))
      out.push(
        `<table><tbody><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr>${rows.map((r) => `<tr>${head.map((_, k) => `<td>${inline(r[k] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table>`,
      )
      continue
    }
    if (LIST.test(l)) {
      const r = list(lines, i)
      out.push(r.html)
      i = r.next
      continue
    }
    if (/^>\s?/.test(l)) {
      const q: string[] = []
      while (i < lines.length && /^>\s?/.test(lines[i])) q.push(lines[i++].replace(/^>\s?/, ''))
      out.push(`<blockquote><p>${q.map(inline).join('<br />')}</p></blockquote>`)
      continue
    }
    if (!l.trim() || /^<!--.*-->\s*$/.test(l)) {
      i++
      continue
    }
    const para: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^```/.test(lines[i]) &&
      !/^#{1,6}\s/.test(lines[i]) &&
      !LIST.test(lines[i]) &&
      !/^>\s?/.test(lines[i]) &&
      !(lines[i].includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]))
    ) {
      para.push(lines[i++])
    }
    out.push(`<p>${para.map(inline).join('<br />')}</p>`)
  }
  return out.join('')
}

/** A document without its YAML front matter (owner / type lines the shared folder keeps). */
export function stripFrontMatter(md: string): string {
  return md.replace(/^---\n[\s\S]*?\n---\n?/, '')
}

/** Short stable fingerprint of a document — which version was reviewed / published. */
export function docHash(text: string): string {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(16).padStart(8, '0') + text.length.toString(16)
}

/**
 * A document without a change log section ("Lịch sử thay đổi", "Version
 * history"…): documents state how things are now; history lives in the app
 * (change requests, decisions/, docs/history/). Whatever a template brought in.
 */
export function dropChangeLog(md: string): string {
  const lines = md.split('\n')
  const out: string[] = []
  let skip = 0
  for (const l of lines) {
    const h = /^(#{1,6})\s+(.*)$/.exec(l)
    if (h) {
      if (skip && h[1].length <= skip) skip = 0
      if (!skip && /^(lịch sử (thay đổi|cập nhật|chỉnh sửa)|version history|revision history|change ?log|history of changes)\b/i.test(h[2].replace(/[*_`]/g, '').trim())) {
        skip = h[1].length
        continue
      }
    }
    if (!skip) out.push(l)
  }
  return out.join('\n').replace(/\n{3,}$/, '\n').trimEnd()
}
