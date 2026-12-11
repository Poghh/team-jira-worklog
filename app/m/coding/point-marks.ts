'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

/** A reviewer point to mark on the document: the words it is about. `open` must be dealt with, `minor` is a suggestion. */
export interface PointMark {
  id: string
  /** The words it is about, as the reviewer copied them. */
  quote?: string
  /** Else the story / acceptance criterion it names ("US 3.7 AC10"): that heading is marked. */
  anchor?: { story: string; ac?: string }
  tone: 'open' | 'minor'
}

/**
 * The first "US 3.7 AC10" (or "US 3.7") a point's title names. Not its comment: a general point lists examples
 * there, and marking the first one would read as if the point were about it alone.
 */
export function anchorOf(title: string): PointMark['anchor'] {
  const m = /\bUS\s*(\d+\.\d+)(?:\s*(AC\s*\d+))?/i.exec(title)
  return m ? { story: m[1]!, ...(m[2] ? { ac: m[2].replace(/\s+/g, '').toUpperCase() } : {}) } : undefined
}

/**
 * The lines of the drawn text under `root`, in order: the document view draws each heading, paragraph and list item
 * as its own block (a `div`, not h3 / p / li), so a line is the nearest block around a piece of text.
 */
function linesOf(root: HTMLElement): Array<{ el: Element; text: string }> {
  const out: Array<{ el: Element; text: string }> = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const parent = n.parentElement
    if (!parent || parent.closest('button,[data-no-mark]')) continue
    const el = parent.closest(BLOCK)
    if (!el || !root.contains(el)) continue
    if (out.at(-1)?.el !== el) out.push({ el, text: '' })
    out.at(-1)!.text += n.data
  }
  for (const l of out) l.text = l.text.replace(/^[\s•]+/, '').replace(/\s+/g, ' ').trim()
  return out
}

/** The line of the story ("3.7 User Story…") / acceptance criterion ("AC10. …") under `root` that a point names. */
export function locateAnchor(root: HTMLElement, a: NonNullable<PointMark['anchor']>): Range | null {
  let story = ''
  let storyEl: Element | null = null
  const ac = a.ac ? new RegExp(`^${a.ac}\\b`, 'i') : null
  for (const l of linesOf(root)) {
    const m = /^(\d+\.\d+)\s/.exec(l.text)
    if (m) {
      story = m[1]!
      if (story === a.story && !storyEl) storyEl = l.el
      continue
    }
    if (story === a.story && ac?.test(l.text.replace(/\s+/g, ''))) {
      const r = document.createRange()
      r.selectNodeContents(l.el)
      return r
    }
  }
  if (storyEl && !a.ac) {
    const r = document.createRange()
    r.selectNodeContents(storyEl)
    return r
  }
  return null
}

const BLOCK = 'div,p,li,h1,h2,h3,h4,h5,h6,td,th,blockquote,pre,figcaption,dt,dd'
// Markdown signs the reviewer may copy along with the words: not in the text as drawn.
const SKIP = /[*_`#•]/

/** One character as compared: quotes of any kind alike, letters in lower case. */
function fold(c: string): string {
  if (/[“”«»"]/.test(c)) return '"'
  if (/[‘’]/.test(c)) return "'"
  const l = c.toLowerCase()
  return l.length === 1 ? l : c
}

/** The quote as compared: no markdown signs or list bullets, one space between words. */
export function foldQuote(q: string): string {
  let out = ''
  for (const c of q.replace(/^\s*(?:[-•+]|\d+\.)\s+/gm, '')) {
    if (SKIP.test(c)) continue
    if (/\s/.test(c)) {
      if (out && !out.endsWith(' ')) out += ' '
      continue
    }
    out += fold(c)
  }
  return out.trim()
}

/** Where the quote reads in the drawn text under `root` (the whole of it, else its start), as a DOM range. */
export function locate(root: HTMLElement, quote: string): Range | null {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let text = ''
  const at: Array<[Text, number]> = []
  let block: Element | null = null
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const parent = n.parentElement
    if (!parent || parent.closest('button,[data-no-mark]')) continue
    // Two blocks (list items, cells) read as separate words even with nothing between them in the DOM.
    const b = parent.closest(BLOCK)
    if (b !== block && text && !text.endsWith(' ')) {
      text += ' '
      at.push(at[at.length - 1]!)
    }
    block = b
    const v = n.data
    for (let i = 0; i < v.length; i++) {
      const c = v[i]!
      if (SKIP.test(c)) continue
      if (/\s/.test(c)) {
        if (!text || text.endsWith(' ')) continue
        text += ' '
      } else text += fold(c)
      at.push([n, i])
    }
  }
  const q = foldQuote(quote)
  const cut = (n: number) => {
    if (q.length <= n) return q
    const s = q.slice(0, n)
    return s.slice(0, Math.max(s.lastIndexOf(' '), Math.floor(n / 2))).trim()
  }
  for (const t of [q, cut(80), cut(40)]) {
    if (t.length < 12) continue
    const i = text.indexOf(t)
    if (i < 0) continue
    const [sn, so] = at[i]!
    const [en, eo] = at[i + t.length - 1]!
    const r = document.createRange()
    r.setStart(sn, so)
    r.setEnd(en, eo + 1)
    return r
  }
  return null
}

type Mark = { add: (r: Range) => void; delete: (r: Range) => void }
type Registry = Map<string, Mark>

function registry(): Registry | null {
  const css = typeof CSS !== 'undefined' ? (CSS as unknown as { highlights?: Registry }) : null
  return css?.highlights && typeof window !== 'undefined' && 'Highlight' in window ? css.highlights : null
}

function highlight(reg: Registry, name: string) {
  if (!reg.has(name)) reg.set(name, new (window as unknown as { Highlight: new () => Mark }).Highlight())
  return reg.get(name)!
}

/**
 * The points' words marked on the text under `root` (CSS highlights: the DOM React draws is not touched), kept as
 * the text redraws. Returns how many were found, and which point a click at (x, y) landed on.
 */
export function usePointMarks(el: HTMLElement | null, marks: PointMark[]) {
  const placed = useRef<Array<{ id: string; range: Range }>>([])
  // Every point's place, general ones (on the first line) too.
  const rects = useRef<Array<{ id: string; range: Range }>>([])
  const [found, setFound] = useState<string[]>([])
  // Where each placed point starts, from the top of `el`: its badge in the margin sits on that line.
  const [tops, setTops] = useState<Array<{ id: string; top: number }>>([])
  const key = marks.map((m) => `${m.id}\u0001${m.tone}\u0001${m.quote ?? ''}\u0001${m.anchor ? `${m.anchor.story} ${m.anchor.ac ?? ''}` : ''}`).join('\u0002')
  useEffect(() => {
    const reg = registry()
    if (!el || !reg || !key) {
      placed.current = []
      setFound([])
      setTops([])
      return
    }
    const list = key.split('\u0002').map((s) => {
      const [id, tone, quote, anchor] = s.split('\u0001')
      const [story, ac] = (anchor ?? '').split(' ')
      return { id: id!, tone: tone as PointMark['tone'], quote: quote!, anchor: story ? { story, ...(ac ? { ac } : {}) } : undefined }
    })
    // `loose`: a general point (no words, no story named — or not found any more): its badge sits on the part's first
    // line, like a comment on a whole file, and nothing is tinted.
    let mine: Array<{ id: string; tone: PointMark['tone']; range: Range; loose?: boolean }> = []
    const clear = () => {
      for (const x of mine) if (!x.loose) highlight(reg, `rp-${x.tone}`).delete(x.range)
      mine = []
    }
    const mark = () => {
      clear()
      const first = linesOf(el)[0]?.el
      for (const m of list) {
        const range = (m.quote ? locate(el, m.quote) : null) ?? (m.anchor ? locateAnchor(el, m.anchor) : null)
        if (range) {
          mine.push({ id: m.id, tone: m.tone, range })
          highlight(reg, `rp-${m.tone}`).add(range)
        } else if (first) {
          const r = document.createRange()
          r.selectNodeContents(first)
          mine.push({ id: m.id, tone: m.tone, range: r, loose: true })
        }
      }
      placed.current = mine.filter((x) => !x.loose).map((x) => ({ id: x.id, range: x.range }))
      rects.current = mine.map((x) => ({ id: x.id, range: x.range }))
      const ids = mine.map((x) => x.id)
      setFound((cur) => (cur.join() === ids.join() ? cur : ids))
      place()
    }
    // Badges follow the text: one per line at most (points on the same line share it, side by side).
    const place = () => {
      const base = el.getBoundingClientRect().top
      const next = mine.map((x) => ({ id: x.id, top: Math.round((x.range.getClientRects()[0] ?? x.range.getBoundingClientRect()).top - base) }))
      setTops((cur) => (JSON.stringify(cur) === JSON.stringify(next) ? cur : next))
    }
    mark()
    const ro = new ResizeObserver(() => place())
    ro.observe(el)
    // The text redrawn (diff shown, part reloaded): marked again on the new text.
    let frame = 0
    const mo = new MutationObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(mark)
    })
    mo.observe(el, { subtree: true, childList: true, characterData: true })
    return () => {
      ro.disconnect()
      mo.disconnect()
      cancelAnimationFrame(frame)
      clear()
      placed.current = []
      rects.current = []
    }
  }, [el, key])
  const hit = useCallback((x: number, y: number): string | null => {
    const d = document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null }
    const pos = d.caretPositionFromPoint?.(x, y)
    const r = pos ? null : document.caretRangeFromPoint?.(x, y)
    const node = pos?.offsetNode ?? r?.startContainer
    const off = pos?.offset ?? r?.startOffset ?? 0
    if (!node) return null
    for (const p of placed.current) {
      try {
        if (p.range.isPointInRange(node, off)) return p.id
      } catch {}
    }
    return null
  }, [])
  /** Where a placed point's words are on screen now (to scroll to them, or open the point there). */
  const rectOf = useCallback((id: string): DOMRect | null => rects.current.find((p) => p.id === id)?.range.getBoundingClientRect() ?? null, [])
  return { found, hit, rectOf, tops }
}
