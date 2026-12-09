'use client'

import { useEffect, useRef, useState } from 'react'

import { BTN, BTN_PRI, INPUT } from '../code-review/ui'

/** What the user does with the words they selected: ask about them, or have them rewritten. */
export type SelectionKind = 'ask' | 'fix'

/**
 * Text selected inside `children` opens a small box under it: a question about those words, or what to change
 * in them — sent to the agent with the words quoted. Selecting elsewhere / Esc / ✕ closes it.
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
  const [at, setAt] = useState<{ quote: string; x: number; y: number } | null>(null)
  const [text, setText] = useState('')
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  const close = () => {
    setAt(null)
    setOpen(false)
    setText('')
  }

  useEffect(() => {
    if (!at) return
    const key = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [at])

  const pick = () => {
    const sel = window.getSelection()
    const quote = sel?.toString().replace(/\s+/g, ' ').trim() ?? ''
    if (!sel || !quote || !sel.rangeCount || !box.current?.contains(sel.anchorNode) || !box.current.contains(sel.focusNode)) {
      // A click inside the open box (its input) keeps it; anywhere else with nothing selected closes it.
      if (!open) setAt(null)
      return
    }
    const r = sel.getRangeAt(0).getBoundingClientRect()
    const o = box.current.getBoundingClientRect()
    setAt({ quote: quote.slice(0, 1500), x: Math.max(0, Math.min(r.left - o.left, o.width - 320)), y: r.bottom - o.top + 6 })
    setOpen(false)
    setMsg('')
  }

  const send = async (kind: SelectionKind) => {
    if (!at || !text.trim()) return
    setBusy(true)
    const r = await onSend(at.quote, text.trim(), kind)
    setBusy(false)
    setMsg(r.message)
    if (r.ok) close()
  }

  return (
    <div ref={box} className="relative" onMouseUp={pick} onKeyUp={(e) => e.shiftKey && pick()}>
      {children}
      {at && (
        <div
          className="absolute z-20 flex w-[320px] flex-col gap-1.5 rounded-md border border-line-strong bg-surface p-2 text-[12.5px] shadow-lg"
          style={{ left: at.x, top: at.y }}
          onMouseUp={(e) => e.stopPropagation()}
        >
          {!open ? (
            <div className="flex items-center gap-1.5">
              <button type="button" className={BTN_PRI + ' !py-1 text-[12px]'} disabled={disabled} title={disabled ? 'Máy này chưa có task viết tài liệu này' : ''} onClick={() => setOpen(true)}>
                Hỏi agent về đoạn này
              </button>
              <button type="button" className="ml-auto px-1 text-ink-3 hover:text-ink" aria-label="Đóng" onClick={close}>
                ✕
              </button>
            </div>
          ) : (
            <>
              <div className="line-clamp-3 border-l-2 border-line-strong pl-2 text-ink-3">«{at.quote}»</div>
              <textarea
                autoFocus
                rows={2}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void send('ask')
                }}
                className={INPUT + ' text-[12.5px]'}
                placeholder="Hỏi về đoạn này, hoặc muốn đổi gì ở đoạn này"
              />
              <div className="flex items-center gap-1.5">
                <button type="button" className={BTN_PRI + ' !py-1 text-[12px]'} disabled={busy || !text.trim()} title="Agent trả lời, chỉ sửa tài liệu nếu câu trả lời cho thấy đoạn này sai (⌘↵)" onClick={() => void send('ask')}>
                  Hỏi
                </button>
                <button type="button" className={BTN + ' !py-1 text-[12px]'} disabled={busy || !text.trim()} title="Agent sửa đúng đoạn này theo ý bạn" onClick={() => void send('fix')}>
                  Nhờ sửa
                </button>
                <button type="button" className="ml-auto px-1 text-ink-3 hover:text-ink" aria-label="Đóng" onClick={close}>
                  ✕
                </button>
              </div>
            </>
          )}
          {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
        </div>
      )}
    </div>
  )
}
