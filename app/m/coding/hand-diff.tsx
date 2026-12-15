'use client'

import { useState } from 'react'

import { Markdown } from '../code-review/ui'
import { DocDiff, IMAGE, ImageChange } from './doc-diff'
import { Help } from './help'
import { segments } from '@/lib/modules/coding/line-diff'

/**
 * A part the user edited by hand, read as it is now with each change marked in place — like an editor's
 * inline diff: a bar in the margin (green added, blue changed, red removed); clicking it opens the change
 * (before → now) right there, with ↶ to put that one back and ↑ ↓ to go to the others.
 */
export function HandDiff({
  before,
  after,
  imageBase,
  disabled,
  onRevert,
  who = 'bạn sửa tay',
  confirm,
}: {
  before: string
  after: string
  imageBase?: string
  disabled?: boolean
  /** Absent: changes shown to read only (no ↶). */
  onRevert?: (ids: number[]) => void
  /** Who made the changes, as the marks name them ("bạn sửa tay", "AI đổi theo yêu cầu"). */
  who?: string
  /** Asked before undoing a place: shown inside that place's box (not elsewhere on the page). */
  confirm?: (ids: number[], close: () => void) => React.ReactNode
}) {
  const segs = segments(before, after)
  const changes = segs.flatMap((s, i) => (s.k === 'hunk' ? [i] : []))
  const [open, setOpen] = useState<number | null>(null)
  const [asking, setAsking] = useState<number | null>(null)
  return (
    <div className="flex flex-col gap-1">
      {segs.map((s, i) => {
        // Unchanged text keeps the margin too, so it lines up with the marked places.
        if (s.k === 'same')
          return (
            <div key={i} className="pl-3">
              <Markdown text={s.lines.join('\n')} doc imageBase={imageBase} />
            </div>
          )
        const removed = !s.now.some((l) => l.trim())
        const added = !s.old.some((l) => l.trim())
        const bar = removed ? 'border-crit' : added ? 'border-good' : 'border-blue'
        const at = changes.indexOf(i)
        if (open !== i)
          return (
            <div key={i} data-change className="relative rounded pl-3 transition-colors">
              {/* The margin bar is the handle (the text stays selectable, to ask the agent about it). */}
              <button
                type="button"
                title={`Chỗ ${who} — bấm để xem trước / sau và hoàn tác`}
                aria-label={`Chỗ ${who} ${at + 1}: xem trước / sau và hoàn tác`}
                className={'absolute inset-y-0 left-0 w-2 cursor-pointer border-l-[3px] hover:w-2.5 hover:bg-surface-2 ' + bar}
                onClick={() => setOpen(i)}
              />
              {/* Only an image changed (same name, new picture): the line reads the same, so both pictures show. */}
              {imageOnly(s.old, s.now) ? (
                <ImageChange old={s.old.find((l) => l.trim())!} now={s.now.find((l) => l.trim())!} imageBase={imageBase} />
              ) : removed ? (
                <button type="button" className="text-[11.5px] text-crit hover:underline" onClick={() => setOpen(i)}>
                  ▸ đã xoá {s.old.filter((l) => l.trim()).length} dòng
                </button>
              ) : (
                <Markdown text={s.now.join('\n')} doc imageBase={imageBase} />
              )}
            </div>
          )
        return (
          <div key={i} data-change className="my-1 overflow-hidden rounded-md border border-blue/50">
            <div className="flex items-center gap-1 border-b border-blue/40 bg-blue-soft px-2 py-1 text-[12px]">
              <span className="min-w-0 flex-1 font-semibold">
                Chỗ {who} {at + 1} / {changes.length}
              </span>
              {onRevert && (
                <>
                <button
                  type="button"
                  className="rounded px-1.5 py-0.5 hover:bg-surface disabled:opacity-50"
                  disabled={disabled}
                  title="Hoàn tác chỗ này — các chỗ khác giữ nguyên"
                  onClick={() => {
                    if (confirm) return setAsking(i)
                    setOpen(null)
                    onRevert(s.ids)
                  }}
                >
                  ↶ Hoàn tác
                </button>
                <Help text="Đưa riêng chỗ này về như trước khi sửa và ghi lại vào tài liệu — các chỗ khác giữ nguyên. Không chạy agent." />
                </>
              )}
              <button type="button" className="rounded px-1.5 py-0.5 hover:bg-surface disabled:opacity-40" disabled={at <= 0} aria-label="Chỗ sửa trước" onClick={() => setOpen(changes[at - 1])}>
                ↑
              </button>
              <button type="button" className="rounded px-1.5 py-0.5 hover:bg-surface disabled:opacity-40" disabled={at >= changes.length - 1} aria-label="Chỗ sửa sau" onClick={() => setOpen(changes[at + 1])}>
                ↓
              </button>
              <button type="button" className="rounded px-1.5 py-0.5 hover:bg-surface" aria-label="Đóng" onClick={() => setOpen(null)}>
                ✕
              </button>
            </div>
            {confirm && asking === i && <div className="border-b border-blue/40 p-2">{confirm(s.ids, () => setAsking(null))}</div>}
            <div className="px-2 py-1.5">
              <DocDiff before={s.old.join('\n')} after={s.now.join('\n')} imageBase={imageBase} />
            </div>
          </div>
        )
      })}
    </div>
  )
}

/** A place where one image line became another (the same image redrawn, its old copy kept), and nothing else. */
function imageOnly(old: string[], now: string[]): boolean {
  const a = old.filter((l) => l.trim())
  const b = now.filter((l) => l.trim())
  return a.length === 1 && b.length === 1 && IMAGE.test(a[0]) && IMAGE.test(b[0])
}
