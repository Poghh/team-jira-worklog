'use client'

import { useEffect, useRef, useState } from 'react'

import { BTN_PRI, INPUT } from '../code-review/ui'
import { Help } from './help'

/** What the user does with the words they selected: ask about them, or have them rewritten. */
export type SelectionKind = 'ask' | 'fix'

const BAR_H = 30
const BOX_W = 340

/**
 * Text selected inside `children` shows a small bar just above it (below when there is no room): ask the agent
 * about those words, or have them changed. Picking one opens a box under the selection to write the question /
 * the change — sent with the words quoted. Esc, ✕ or a click elsewhere closes it (a box with text typed stays).
 */
export function AskSelection({
  children,
  disabled,
  onSend,
}: {
  children: React.ReactNode
  disabled?: boolean
  onSend: (quote: string, text: string, kind: SelectionKind) => Promise<{ ok: boolean; message: string }>
}) {
  const box = useRef<HTMLDivElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  // Where the selection is, relative to the wrapper: its left edge, top and bottom.
  const [at, setAt] = useState<{ quote: string; x: number; top: number; bottom: number; below: boolean; w: number } | null>(null)
  const [mode, setMode] = useState<SelectionKind | null>(null)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  const close = () => {
    setAt(null)
    setMode(null)
    setText('')
    setMsg('')
  }

  useEffect(() => {
    if (!at) return
    const key = (e: KeyboardEvent) => e.key === 'Escape' && close()
    // A click outside the bar / box closes it — but not a box the user has started writing in.
    const down = (e: MouseEvent) => {
      if (pop.current?.contains(e.target as Node)) return
      if (mode && text.trim()) return
      if (!box.current?.contains(e.target as Node)) close()
    }
    window.addEventListener('keydown', key)
    document.addEventListener('mousedown', down)
    return () => {
      window.removeEventListener('keydown', key)
      document.removeEventListener('mousedown', down)
    }
  }, [at, mode, text])

  const pick = () => {
    const sel = window.getSelection()
    const quote = sel?.toString().replace(/\s+/g, ' ').trim() ?? ''
    if (!sel || !quote || !sel.rangeCount || !box.current?.contains(sel.anchorNode) || !box.current.contains(sel.focusNode)) {
      // Nothing selected: a click in the text closes the bar, not a box being written in.
      if (!mode) setAt(null)
      return
    }
    const r = sel.getRangeAt(0).getBoundingClientRect()
    const o = box.current.getBoundingClientRect()
    setAt({
      quote: quote.slice(0, 1500),
      x: Math.max(0, r.left - o.left),
      top: r.top - o.top,
      bottom: r.bottom - o.top,
      // No room above it in the window (under a sticky header): the bar goes under the selection.
      below: r.top < BAR_H + 56,
      w: o.width,
    })
    setMode(null)
    setText('')
    setMsg('')
  }

  const send = async () => {
    if (!at || !mode || !text.trim()) return
    setBusy(true)
    const r = await onSend(at.quote, text.trim(), mode)
    setBusy(false)
    setMsg(r.message)
    if (r.ok) close()
  }

  // Kept inside the wrapper: a selection near the right edge pulls the bar / box left.
  const left = (w: number) => Math.max(0, Math.min(at?.x ?? 0, (at?.w ?? w) - w))

  return (
    <div ref={box} className="relative" onMouseUp={pick} onKeyUp={(e) => e.shiftKey && pick()}>
      {children}
      {at && !mode && (
        <div
          ref={pop}
          role="toolbar"
          aria-label="Đoạn đã chọn"
          className="absolute z-20 flex items-center overflow-hidden rounded-md border border-line-strong bg-surface text-[12px] shadow-md"
          style={{ left: left(200), top: at.below ? at.bottom + 6 : at.top - BAR_H - 6, height: BAR_H }}
          onMouseUp={(e) => e.stopPropagation()}
          // Keep the selection (and its highlight) while a button is pressed.
          onMouseDown={(e) => e.preventDefault()}
        >
          <button
            type="button"
            className="h-full px-2.5 font-medium text-accent-ink hover:bg-surface-2 disabled:opacity-50"
            disabled={disabled}
            title={disabled ? 'Máy này chưa có task viết tài liệu này' : 'Hỏi agent về đoạn đã chọn'}
            onClick={() => setMode('ask')}
          >
            ✦ Hỏi agent
          </button>
          <span className="h-4 w-px bg-line" aria-hidden />
          <button
            type="button"
            className="h-full px-2.5 text-ink-2 hover:bg-surface-2 disabled:opacity-50"
            disabled={disabled}
            title={disabled ? 'Máy này chưa có task viết tài liệu này' : 'Nhờ agent sửa đoạn đã chọn'}
            onClick={() => setMode('fix')}
          >
            Nhờ sửa
          </button>
        </div>
      )}
      {at && mode && (
        <div
          ref={pop}
          className="absolute z-20 flex flex-col gap-1.5 rounded-md border border-line-strong bg-surface p-2 text-[12.5px] shadow-lg"
          style={{ left: left(BOX_W), top: at.bottom + 6, width: BOX_W }}
          onMouseUp={(e) => e.stopPropagation()}
        >
          <div className="flex items-center gap-1 text-[12px]">
            {(['ask', 'fix'] as const).map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={mode === k}
                className={'rounded px-2 py-0.5 ' + (mode === k ? 'bg-surface-2 font-semibold text-ink' : 'text-ink-3 hover:text-ink')}
                onClick={() => setMode(k)}
              >
                {k === 'ask' ? 'Hỏi agent' : 'Nhờ sửa'}
              </button>
            ))}
            <button type="button" className="ml-auto px-1 text-ink-3 hover:text-ink" aria-label="Đóng" onClick={close}>
              ✕
            </button>
          </div>
          <p className="text-[11px] text-ink-3">
            {mode === 'ask'
              ? 'Agent trả lời câu hỏi; chỉ sửa đoạn này khi câu trả lời cho thấy nó sai / thiếu.'
              : 'Agent sửa đúng đoạn này theo yêu cầu (và chỗ khác bắt buộc phải đổi theo).'}
          </p>
          <div className="line-clamp-2 border-l-2 border-line-strong pl-2 text-[12px] text-ink-3">«{at.quote}»</div>
          <textarea
            autoFocus
            rows={2}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void send()
            }}
            className={INPUT + ' text-[12.5px]'}
            placeholder={mode === 'ask' ? 'Câu hỏi về đoạn này' : 'Muốn đổi gì ở đoạn này'}
          />
          <div className="flex items-center gap-2">
            {msg ? <span className="min-w-0 flex-1 text-[12px] text-ink-2">{msg}</span> : <span className="flex-1 text-[11px] text-ink-3">⌘↵ để gửi</span>}
            <button
              type="button"
              className={BTN_PRI + ' !py-1 text-[12px]'}
              disabled={busy || !text.trim()}
              title={mode === 'ask' ? 'Agent trả lời, chỉ sửa tài liệu nếu câu trả lời cho thấy đoạn này sai' : 'Agent sửa đúng đoạn này theo ý bạn'}
              onClick={() => void send()}
            >
              {busy ? 'Đang gửi…' : mode === 'ask' ? 'Hỏi' : 'Gửi yêu cầu sửa'}
            </button>
            <Help
              text={
                mode === 'ask'
                  ? 'Gửi câu hỏi kèm đoạn đã chọn cho agent viết tài liệu này (một lượt agent, tốn token). Agent trả lời; chỉ sửa phần này khi câu trả lời cho thấy đoạn đó sai / thiếu.'
                  : 'Gửi yêu cầu kèm đoạn đã chọn cho agent viết tài liệu này (một lượt agent, tốn token). Agent sửa đúng đoạn đó và chỗ khác bắt buộc phải đổi theo, giữ nguyên phần còn lại.'
              }
            />
          </div>
        </div>
      )}
    </div>
  )
}
