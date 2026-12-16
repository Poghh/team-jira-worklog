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
        // A line break inside a table cell.
        .replace(/&lt;br\s*\/?&gt;/gi, '<br />')
        // Images from the document's own folder become page attachments (uploaded on publish).
        .replace(/!\[([^\]]*)\]\((?:mockups|refs)\/([^)\s/]+\.(?:png|jpe?g|svg))\)/gi, '<ac:image ac:alt="$1" ac:width="420"><ri:attachment ri:filename="$2" /></ac:image>')
        // Bold may hold italics: **… *Phiên*** (the italic closes right before the bold does).
        .replace(/\*\*((?:[^*]|\*[^*\s][^*]*\*)+?)\*\*(?!\*)/g, '<strong>$1</strong>')
        .replace(/~~([^~]+)~~/g, '<s>$1</s>')
        .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
        .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>')
    })
    .join('')
}

/** A line that only goes on the table cell above it. */
const BR_LINE = /^\s*<br\s*\/?>/i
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

/** A line that is only an image of the document's own folder. */
const IMG_LINE = /^\s*!\[([^\]]*)\]\((?:mockups|refs)\/([^)\s/]+\.(?:png|jpe?g|svg))\)\s*$/i
/** Screens side by side on a Confluence page (a phone screen at this width stays readable; click opens it full size). */
const GALLERY_COLS = 3
const SHOT_WIDTH = 220

/**
 * Images standing on their own lines (with only blank lines between): one row of screens with a caption under
 * each (its alt text), instead of one big image after another down the left edge.
 */
function gallery(shots: Array<{ alt: string; file: string }>): string {
  // White screens on a white page: each sits on a grey cell with a thin border, so where one ends is clear.
  const img = (x: { alt: string; file: string }, w: number) => `<p style="text-align: center;"><ac:image ac:align="center" ac:border="true" ac:width="${w}" ac:alt="${esc(x.alt)}"><ri:attachment ri:filename="${esc(x.file)}" /></ac:image></p>`
  const cap = (x: { alt: string }) => (x.alt ? `<p style="text-align: center;"><sub>${inline(x.alt)}</sub></p>` : '')
  const cell = (x: { alt: string; file: string }, w: number) => `<td class="highlight-grey" data-highlight-colour="grey" style="text-align: center; vertical-align: top;">${img(x, w)}${cap(x)}</td>`
  if (shots.length === 1) return `<table data-layout="default"><tbody><tr>${cell(shots[0], SHOT_WIDTH + 40)}</tr></tbody></table>`
  const rows: string[] = []
  for (let k = 0; k < shots.length; k += GALLERY_COLS) {
    const row = shots.slice(k, k + GALLERY_COLS)
    rows.push(`<tr>${row.map((x) => cell(x, SHOT_WIDTH)).join('')}${'<td></td>'.repeat(shots.length > GALLERY_COLS ? GALLERY_COLS - row.length : 0)}</tr>`)
  }
  return `<table data-layout="default"><tbody>${rows.join('')}</tbody></table>`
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
      const raw: string[] = []
      while (i < lines.length && lines[i].trim() && (lines[i].includes('|') || BR_LINE.test(lines[i]))) {
        // A cell broken onto the next line (`<br>- …`): still the row above.
        if (BR_LINE.test(lines[i]) && raw.length) raw[raw.length - 1] += lines[i++].trim()
        else raw.push(lines[i++])
      }
      rows.push(...raw.map(cells))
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
    if (IMG_LINE.test(l)) {
      const shots: Array<{ alt: string; file: string }> = []
      while (i < lines.length && (IMG_LINE.test(lines[i]) || (!lines[i].trim() && lines.slice(i).find((x) => x.trim()) !== undefined && IMG_LINE.test(lines.slice(i).find((x) => x.trim())!)))) {
        const m = IMG_LINE.exec(lines[i])
        if (m) shots.push({ alt: m[1].trim(), file: m[2] })
        i++
      }
      out.push(gallery(shots))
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
      !IMG_LINE.test(lines[i]) &&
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

/**
 * A table row broken over several markdown lines (a list typed with real line breaks inside a cell) cuts the
 * table there: the rest of the row shows under it. A row opened (`| …`, no closing `|`) and closed a few lines
 * on (a line ending in `|`), with no blank line or heading between, is joined back with `<br>`.
 */
export function joinBrokenTableRows(md: string): string {
  const lines = md.split('\n')
  const out: string[] = []
  let fence = false
  let inTable = false
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    if (/^\s*(```|~~~)/.test(l)) fence = !fence
    const t = l.trim()
    if (fence || !t.startsWith('|')) {
      inTable = false
      out.push(l)
      continue
    }
    if (!inTable) inTable = i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])
    if (inTable && !t.endsWith('|') && !TABLE_SEP.test(l)) {
      let j = i + 1
      while (j < lines.length && j - i <= 60 && lines[j].trim() && !/^\s*(#{1,6}\s|```|~~~)/.test(lines[j]) && !lines[j].trim().endsWith('|')) j++
      if (j < lines.length && j - i <= 60 && lines[j].trim().endsWith('|') && !lines[j].trim().startsWith('|')) {
        out.push([t, ...lines.slice(i + 1, j + 1).map((x) => x.trim())].join('<br>'))
        i = j
        continue
      }
    }
    out.push(l)
  }
  return out.join('\n')
}
