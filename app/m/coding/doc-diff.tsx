'use client'

import { createContext, useContext } from 'react'

import { Inline, Markdown } from '../code-review/ui'
import { type DiffMark, type DiffRow, lineDiff, wordDiff } from '@/lib/modules/coding/line-diff'

/**
 * What changed in a document part, drawn as the document reads (headings, bold, tables, images):
 * added blocks green, removed ones red and struck, a line only edited once with its changed words marked.
 * Unchanged text stays as it reads, so the change is seen in place.
 */

type Word = { k: DiffMark; t: string }
type Line = { k: ' ' | '+' | '-'; t: string } | { k: '~'; old: string; now: string; parts: Word[] }

const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/
const cellsOf = (l: string) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim())
const isRow = (l: string) => /^\s*\|/.test(l)
const textOf = (l: Line) => (l.k === '~' ? l.now : l.t)

function toLine(r: DiffRow): Line {
  if (r.k !== '~') return r
  return { k: '~', old: r.parts.filter((p) => p.k !== '+').map((p) => p.t).join(''), now: r.parts.filter((p) => p.k !== '-').map((p) => p.t).join(''), parts: r.parts }
}

/** A word run cut through a **bold** span would show its stars: such a run loses them (the bold), not its words. */
const clean = (t: string) => ((t.match(/\*\*/g)?.length ?? 0) % 2 ? t.replace(/\*\*/g, '') : t)

function Words({ parts }: { parts: Word[] }) {
  return (
    <>
      {parts.map((w, i) =>
        w.k === '-' ? (
          <del key={i} className="rounded-sm bg-crit-soft text-ink-2">
            <Inline text={clean(w.t)} />
          </del>
        ) : w.k === '+' ? (
          <ins key={i} className="rounded-sm bg-good-soft no-underline">
            <Inline text={clean(w.t)} />
          </ins>
        ) : (
          <Inline key={i} text={clean(w.t)} />
        ),
      )}
    </>
  )
}

const BLOCK = /^(\s*)(#{1,6}\s+|[-*]\s+|\d+[.)]\s+|>\s?)?/
export const IMAGE = /^\s*!\[[^\]]*\]\([^)\s]+\)\s*$/

/** One line edited: drawn as its kind of line (heading, bullet, quote, text) with the changed words marked. */
function EditedLine({ old, now }: { old: string; now: string }) {
  const mOld = BLOCK.exec(old)!
  const mNow = BLOCK.exec(now)!
  const lead = mNow[2] ?? ''
  const parts = wordDiff(old.slice(mOld[0].length), now.slice(mNow[0].length)) ?? [
    { k: '-' as const, t: old.slice(mOld[0].length) },
    { k: '+' as const, t: ` ${now.slice(mNow[0].length)}` },
  ]
  const body = <Words parts={parts} />
  const h = /^#{1,6}/.exec(lead)?.[0].length
  if (h) {
    const size = h === 1 ? 'mt-3 text-[18px]' : h === 2 ? 'mt-3 text-[16px]' : h === 3 ? 'mt-2 text-[14.5px]' : 'mt-1.5 text-[13.5px]'
    return <div className={'font-semibold ' + size}>{body}</div>
  }
  if (lead.startsWith('>')) return <div className="border-l-2 border-line-strong pl-3 text-ink-2">{body}</div>
  if (lead.trim()) {
    const n = lead.trim()
    return (
      <div className="flex gap-2" style={{ paddingLeft: `${Math.min(4, Math.floor(mNow[1].length / 2)) * 14}px` }}>
        <span className="text-ink-3">{/\d/.test(n) ? n : '•'}</span>
        <span className="min-w-0">{body}</span>
      </div>
    )
  }
  return <div className="whitespace-pre-wrap">{body}</div>
}

/** A table with a changed row: every row drawn, the changed ones marked (an edited row cell by cell). */
function DiffTable({ rows }: { rows: Line[] }) {
  const body = rows.filter((r) => !TABLE_RULE.test(textOf(r)))
  // The header as it reads now (a removed header only when there is no other).
  const head = body.find((r) => r.k !== '-') ?? body[0]
  if (!head) return null
  const cols = cellsOf(textOf(head)).length
  const tone = (k: Line['k']) => (k === '+' ? 'bg-good-soft' : k === '-' ? 'bg-crit-soft text-ink-2 line-through' : '')
  const cells = (r: Line, Tag: 'th' | 'td') => {
    const now = cellsOf(textOf(r))
    const old = r.k === '~' ? cellsOf(r.old) : now
    return Array.from({ length: cols }, (_, k) => {
      const a = old[k] ?? ''
      const b = now[k] ?? ''
      const parts = r.k === '~' && a !== b ? (wordDiff(a, b) ?? [{ k: '-' as const, t: a }, { k: '+' as const, t: ` ${b}` }]) : null
      return (
        <Tag key={k} className={'border border-line px-2 py-1 text-left align-top ' + (Tag === 'th' ? 'bg-surface-2 font-semibold ' : '') + (parts ? 'bg-warn-soft/40' : '')}>
          {parts ? <Words parts={parts} /> : <Inline text={b} />}
        </Tag>
      )
    })
  }
  return (
    <div data-change className="my-1 overflow-x-auto">
      <table className="w-full border-collapse text-[13px]">
        <thead>
          <tr className={tone(head.k)}>{cells(head, 'th')}</tr>
        </thead>
        <tbody>
          {body
            .filter((r) => r !== head)
            .map((r, j) => (
              <tr key={j} className={tone(r.k)}>
                {cells(r, 'td')}
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  )
}

export function DocDiff({ before, after, imageBase }: { before: string; after: string; imageBase?: string }) {
  const lines = lineDiff(before, after).map(toLine)
  const out: React.ReactNode[] = []
  let same: string[] = []
  const flush = () => {
    if (same.length) out.push(<Markdown key={out.length} text={same.join('\n')} doc imageBase={imageBase} />)
    same = []
  }
  for (let i = 0; i < lines.length; ) {
    // A table (rows, old and new, back to back): drawn whole when any row of it changed.
    if (isRow(textOf(lines[i]))) {
      let j = i
      while (j < lines.length && isRow(textOf(lines[j]))) j++
      const rows = lines.slice(i, j)
      if (rows.some((r) => r.k !== ' ')) {
        flush()
        out.push(<DiffTable key={out.length} rows={rows} />)
      } else same.push(...rows.map(textOf))
      i = j
      continue
    }
    const l = lines[i++]
    if (l.k === ' ') {
      same.push(l.t)
      continue
    }
    flush()
    // An image line pointing at another file (an image redrawn under the same name, its old copy kept): the two
    // images, old struck and new — not their markdown compared word by word.
    if (l.k === '~' && IMAGE.test(l.old) && IMAGE.test(l.now)) {
      out.push(<ImageChange key={out.length} old={l.old} now={l.now} imageBase={imageBase} />)
      continue
    }
    if (l.k === '~') {
      out.push(
        <div key={out.length} data-change className="rounded-sm bg-warn-soft/40 text-[13.5px] leading-relaxed">
          <EditedLine old={l.old} now={l.now} />
        </div>,
      )
    } else if (l.t.trim()) {
      out.push(
        <div key={out.length} data-change className={'rounded-sm border-l-2 pl-2 ' + (l.k === '+' ? 'border-good bg-good-soft' : 'border-crit bg-crit-soft text-ink-2 line-through')}>
          <Markdown text={l.t} doc imageBase={imageBase} />
        </div>,
      )
    }
  }
  flush()
  return <div className="flex flex-col gap-1">{out}</div>
}

/**
 * The pictures images showed before, for a file redrawn under the same name (its markdown alone cannot tell): the
 * part whose diff this is knows the drawing it was approved with.
 */
export const OldImages = createContext<(src: string) => string | undefined>(() => undefined)

/** An image line changed: before and after side by side, as changes are marked here (blue) — with what its caption became. */
export function ImageChange({ old, now, imageBase }: { old: string; now: string; imageBase?: string }) {
  const oldOf = useContext(OldImages)
  const ref = (l: string) => /!\[([^\]]*)\]\(([^)\s]+)\)/.exec(l)
  const a = ref(old)
  const b = ref(now)
  const caption = a && b && a[1] !== b[1] ? (
    <span className="text-[11.5px] text-ink-3">
      Chú thích đổi: <s>{a[1]}</s> → <span className="text-blue-ink">{b[1]}</span>
    </span>
  ) : null
  const same = Boolean(a && b && a[2] === b[2])
  // Same file: its old picture only if the part kept it (a redrawn drawing); else the image once, the caption change under it.
  const was = same ? oldOf(b![2]) : undefined
  if (same && !was)
    return (
      <div data-change className="flex flex-col gap-1 rounded-md border border-blue/50 bg-blue-soft/40 p-2">
        <Markdown text={now} doc imageBase={imageBase} />
        {caption}
      </div>
    )
  return (
    <div data-change className="flex flex-col gap-1.5 rounded-md border border-blue/50 bg-blue-soft/40 p-2">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-[11.5px] font-semibold text-ink-3">Trước</span>
          {/* eslint-disable-next-line @next/next/no-img-element -- the drawing as it was, kept by the part */}
          {was ? <img src={was} alt={`${a![1]} — trước`} className="w-full bg-white" /> : <Markdown text={old} doc imageBase={imageBase} />}
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-[11.5px] font-semibold text-blue-ink">Sau</span>
          <Markdown text={now} doc imageBase={imageBase} />
        </div>
      </div>
      {caption}
    </div>
  )
}
