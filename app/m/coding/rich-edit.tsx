'use client'

import { type ReactNode, type RefObject, useEffect, useMemo, useRef } from 'react'

import { type RichBlock, docHtml, splitRich } from '@/lib/modules/coding/rich-md'

/**
 * A document part edited as it reads (tables as tables, bold as bold) instead
 * of as markdown. Saving gives markdown back: a block the user did not touch
 * is returned word for word from the original text; only changed or new
 * blocks are written again from what is on screen.
 */
export function RichEdit({ markdown, imageBase, read, label }: { markdown: string; imageBase?: string; read: RefObject<(() => string) | null>; label: string }) {
  const doc = useMemo(() => splitRich(markdown), [markdown])
  const html = useMemo(() => docHtml(doc, imageBase), [doc, imageBase])
  const box = useRef<HTMLDivElement>(null)
  const snap = useRef<string[]>([])

  useEffect(() => {
    const el = box.current
    if (!el) return
    // The blocks as the browser drew them: a block still equal to this is unchanged.
    snap.current = []
    for (const c of Array.from(el.children)) {
      const i = Number((c as HTMLElement).dataset.b)
      if (Number.isInteger(i)) snap.current[i] = c.outerHTML
    }
    read.current = () => toMarkdown(el, doc.blocks, snap.current, doc.tail)
    return () => {
      read.current = null
    }
  }, [doc, html, read])

  const cmd = (name: string, value?: string) => {
    box.current?.focus()
    document.execCommand(name, false, value)
  }
  const code = () => {
    const sel = window.getSelection()
    if (!sel || !sel.rangeCount || sel.isCollapsed) return
    const t = sel.toString()
    cmd('insertHTML', `<code>${t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</code>&#8203;`)
  }
  const tool = 'rounded border border-line bg-surface px-2 py-0.5 text-[12px] hover:bg-surface-2'
  // onMouseDown + preventDefault: the toolbar does not take the selection away from the text.
  const btn = (title: string, text: ReactNode, run: () => void) => (
    <button
      type="button"
      title={title}
      className={tool}
      onMouseDown={(e) => {
        e.preventDefault()
        run()
      }}
    >
      {text}
    </button>
  )

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-1">
        {btn('Đậm (⌘B)', <b>B</b>, () => cmd('bold'))}
        {btn('Nghiêng (⌘I)', <i>I</i>, () => cmd('italic'))}
        {btn('Gạch ngang', <s>S</s>, () => cmd('strikeThrough'))}
        {btn('Code — bôi đen chữ rồi bấm', <code className="font-mono">{'</>'}</code>, code)}
        {btn('Danh sách gạch đầu dòng', '• Danh sách', () => cmd('insertUnorderedList'))}
        {btn('Danh sách đánh số', '1. Danh sách', () => cmd('insertOrderedList'))}
        {btn('Bỏ định dạng của chữ đang chọn', 'Bỏ định dạng', () => cmd('removeFormat'))}
      </div>
      <div
        ref={box}
        role="textbox"
        aria-multiline
        aria-label={label}
        contentEditable
        suppressContentEditableWarning
        spellCheck={false}
        className={EDITOR}
        onPaste={(e) => {
          // Plain text only: formatting pasted from elsewhere (styles, fonts) has no place in the document.
          e.preventDefault()
          document.execCommand('insertText', false, e.clipboardData.getData('text/plain'))
        }}
        onKeyDown={(e) => {
          if (e.key === 'Tab') {
            // Tab indents a list item (nested list); outside a list it moves focus as usual.
            const li = window.getSelection()?.anchorNode?.parentElement?.closest('li')
            if (li) {
              e.preventDefault()
              document.execCommand(e.shiftKey ? 'outdent' : 'indent')
            }
          }
        }}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  )
}

const EDITOR = [
  'min-h-[160px] max-h-[70vh] overflow-y-auto rounded-md border border-line-strong bg-surface px-3 py-2 text-[13.5px] leading-relaxed outline-none focus:border-ink-3',
  '[&_h1]:my-1 [&_h1]:text-[17px] [&_h1]:font-semibold [&_h2]:my-1 [&_h2]:text-[15.5px] [&_h2]:font-semibold [&_h3]:my-1 [&_h3]:text-[14.5px] [&_h3]:font-semibold [&_h4]:my-1 [&_h4]:font-semibold [&_h5]:font-semibold [&_h6]:font-semibold',
  '[&_p]:my-1 [&_ul]:my-1 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:my-1 [&_ol]:list-decimal [&_ol]:pl-5 [&_li]:my-0.5',
  '[&_table]:my-1 [&_table]:w-full [&_table]:border-collapse [&_table]:text-[13px] [&_td]:border [&_td]:border-line [&_td]:px-2 [&_td]:py-1 [&_td]:align-top [&_th]:border [&_th]:border-line [&_th]:bg-surface-2 [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_th]:font-semibold',
  '[&_code]:rounded [&_code]:bg-surface-2 [&_code]:px-1 [&_code]:font-mono [&_code]:text-[12.5px]',
  '[&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:border [&_pre]:border-line [&_pre]:bg-ground [&_pre]:px-3 [&_pre]:py-2 [&_pre]:font-mono [&_pre]:text-[12px]',
  '[&_blockquote]:border-l-2 [&_blockquote]:border-line-strong [&_blockquote]:pl-3 [&_blockquote]:text-ink-2 [&_a]:underline [&_hr]:my-2 [&_hr]:border-line',
  '[&_img]:max-h-[520px] [&_img]:max-w-[320px] [&_img]:rounded-md [&_img]:border [&_img]:border-line [&_img]:bg-white',
].join(' ')

/* ── on screen → markdown ─────────────────────────────────────────────── */

function toMarkdown(root: HTMLElement, blocks: RichBlock[], snap: string[], tail: number): string {
  const out: Array<{ text: string; gap: number }> = []
  const used = new Set<number>()
  for (const node of Array.from(root.childNodes)) {
    const el = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : null
    const i = el ? Number(el.dataset.b) : NaN
    const known = Number.isInteger(i) && i >= 0 && i < blocks.length && !used.has(i)
    if (known && el!.outerHTML === snap[i]) {
      used.add(i)
      out.push({ text: blocks[i].lines.join('\n'), gap: blocks[i].gap })
      continue
    }
    const text = blockMd(node)
    if (text === null || !text.trim()) continue
    // A changed block keeps its place's spacing; a new one is a paragraph of its own.
    if (known) used.add(i)
    out.push({ text, gap: known ? blocks[i].gap : out.length ? 1 : 0 })
  }
  return out.map((b, k) => (k === 0 ? '' : '\n') + '\n'.repeat(b.gap) + b.text).join('') + '\n'.repeat(tail)
}

function blockMd(node: Node): string | null {
  if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? '').replace(/ /g, ' ').trim() || null
  if (node.nodeType !== Node.ELEMENT_NODE) return null
  const el = node as HTMLElement
  const tag = el.tagName
  if (/^H[1-6]$/.test(tag)) return `${'#'.repeat(Number(tag[1]))} ${oneLine(inline(el))}`
  if (tag === 'UL' || tag === 'OL') return listMd(el, '').join('\n')
  if (tag === 'TABLE') return tableMd(el)
  if (tag === 'PRE') return `\`\`\`${el.dataset.lang ?? ''}\n${(el.textContent ?? '').replace(/\n$/, '')}\n\`\`\``
  if (tag === 'HR') return '---'
  if (tag === 'BLOCKQUOTE') return lines(inline(el)).map((l) => `> ${l}`).join('\n')
  if (tag === 'BR') return null
  // P, DIV and anything else: a paragraph — lines kept as the user broke them.
  return lines(inline(el)).join('\n') || null
}

const lines = (s: string) =>
  s
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/^\n+|\n+$/g, '')
    .split('\n')
    .filter((l, k, all) => l || (k > 0 && all[k - 1]))

const oneLine = (s: string) => s.replace(/\s*\n\s*/g, ' ').trim()

/** Inline content → markdown. `cell`: inside a table cell, where a line break is `<br>`. */
function inline(el: Node, cell = false): string {
  let s = ''
  for (const n of Array.from(el.childNodes)) {
    if (n.nodeType === Node.TEXT_NODE) {
      s += (n.textContent ?? '').replace(/ /g, ' ').replace(/​/g, '')
      continue
    }
    if (n.nodeType !== Node.ELEMENT_NODE) continue
    const c = n as HTMLElement
    switch (c.tagName) {
      case 'BR':
        s += cell ? '<br>' : '\n'
        break
      case 'STRONG':
      case 'B':
        s += wrap(inline(c, cell), '**')
        break
      case 'EM':
      case 'I':
        s += wrap(inline(c, cell), '*')
        break
      case 'S':
      case 'STRIKE':
      case 'DEL':
        s += wrap(inline(c, cell), '~~')
        break
      case 'CODE': {
        const t = (c.textContent ?? '').replace(/​/g, '')
        s += t ? (t.includes('`') ? `\`\` ${t} \`\`` : `\`${t}\``) : ''
        break
      }
      case 'A':
        s += `[${inline(c, cell)}](${c.getAttribute('href') ?? ''})`
        break
      case 'IMG':
        s += `![${c.getAttribute('alt') ?? ''}](${c.dataset.src || c.getAttribute('src') || ''})`
        break
      case 'UL':
      case 'OL':
        s += '\n' + listMd(c, '').join('\n')
        break
      case 'DIV':
      case 'P':
        // A line the browser wrapped in its own block (Enter inside a cell or paragraph).
        s += (s && !s.endsWith('\n') ? (cell ? '<br>' : '\n') : '') + inline(c, cell)
        break
      default:
        s += inline(c, cell)
    }
  }
  return s
}

/** Markers hug the text: `**word** ` not `**word **`. */
function wrap(inner: string, mark: string): string {
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner)!
  return m[2] ? `${m[1]}${mark}${m[2]}${mark}${m[3]}` : inner
}

function listMd(list: HTMLElement, indent: string): string[] {
  const out: string[] = []
  let n = 0
  for (const li of Array.from(list.children)) {
    if (li.tagName === 'UL' || li.tagName === 'OL') {
      // A list nested straight in a list (what "indent" makes): under the item before it.
      out.push(...listMd(li as HTMLElement, indent + (list.tagName === 'OL' ? '   ' : '  ')))
      continue
    }
    if (li.tagName !== 'LI') continue
    n++
    const marker = list.tagName === 'OL' ? `${n}. ` : '- '
    const pad = indent + ' '.repeat(marker.length)
    const own = document.createElement('div')
    const nested: HTMLElement[] = []
    for (const c of Array.from(li.childNodes)) {
      if (c.nodeType === Node.ELEMENT_NODE && ((c as HTMLElement).tagName === 'UL' || (c as HTMLElement).tagName === 'OL')) nested.push(c as HTMLElement)
      else own.appendChild(c.cloneNode(true))
    }
    const text = lines(inline(own))
    out.push(`${indent}${marker}${text[0] ?? ''}`, ...text.slice(1).map((l) => `${pad}${l}`))
    for (const sub of nested) out.push(...listMd(sub, pad))
  }
  return out
}

function tableMd(table: HTMLElement): string {
  const rows = Array.from(table.querySelectorAll('tr')).map((tr) =>
    Array.from(tr.children)
      .filter((c) => c.tagName === 'TD' || c.tagName === 'TH')
      .map((c) => inline(c, true).replace(/\n/g, '<br>').trim()),
  )
  if (!rows.length) return ''
  const width = Math.max(...rows.map((r) => r.length))
  const row = (r: string[]) => `| ${[...r, ...Array(width - r.length).fill('')].join(' | ')} |`
  const kept = table.dataset.sep
  // The original separator row (column alignment) while the column count is the same.
  const sep = kept && kept.split('|').filter((x) => x.trim()).length === width ? kept : `|${' --- |'.repeat(width)}`
  // Markdown tables always have a header row: the first row is it.
  return [row(rows[0]), sep, ...rows.slice(1).map(row)].join('\n')
}
