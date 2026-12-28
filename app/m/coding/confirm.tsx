'use client'

import { useEffect, useRef } from 'react'

import { BTN, BTN_PRI } from '../code-review/ui'

export interface ConfirmRow {
  label: string
  value: React.ReactNode
  mono?: boolean
}

/**
 * "This is exactly what will happen" before anything touches git or the
 * shared folder: each row a fact (branch, base, folder, message…), warnings
 * above the buttons, nothing runs until a button is pressed. Esc or the
 * backdrop closes it.
 */
export function ConfirmDialog({
  title,
  intro,
  rows,
  notes = [],
  warnings = [],
  actions,
  busy,
  error,
  onClose,
  children,
}: {
  title: string
  intro?: React.ReactNode
  rows: ConfirmRow[]
  notes?: string[]
  warnings?: string[]
  actions: Array<{ label: string; /** Shown on it while it runs. */ busyLabel?: string; primary?: boolean; onClick: () => void; disabled?: boolean }>
  busy?: boolean
  error?: string
  onClose: () => void
  children?: React.ReactNode
}) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose()
    window.addEventListener('keydown', onKey)
    // Keep focus on a field inside the dialog that took it (autoFocus); otherwise the dialog itself.
    if (!box.current?.contains(document.activeElement)) box.current?.focus()
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="confirm-h" className="flex max-h-[90vh] w-full max-w-[640px] flex-col gap-3 overflow-y-auto rounded-[12px] border border-line-strong bg-surface p-5 shadow-2xl outline-none">
        <h2 id="confirm-h" className="text-[16px] font-semibold">
          {title}
        </h2>
        {intro && <div className="text-[13px] text-ink-2">{intro}</div>}
        {rows.length > 0 && (
        <dl className="grid grid-cols-[140px_minmax(0,1fr)] gap-x-3 gap-y-2 rounded-md bg-surface-2 px-3 py-2.5 text-[12.5px]">
          {rows.map((r) => (
            <div key={r.label} className="contents">
              <dt className="text-ink-3">{r.label}</dt>
              <dd className={'min-w-0 break-words ' + (r.mono ? 'whitespace-pre-wrap font-mono text-[12px]' : '')}>{r.value}</dd>
            </div>
          ))}
        </dl>
        )}
        {children}
        {notes.map((n) => (
          <p key={n} className="text-[12px] text-ink-3">
            {n}
          </p>
        ))}
        {warnings.map((w) => (
          <p key={w} className="rounded-md border border-warn/40 bg-warn-soft px-2.5 py-1.5 text-[12.5px] text-ink">
            {w}
          </p>
        ))}
        {error && <p className="text-[12.5px] text-crit">{error}</p>}
        <div className="mt-1 flex flex-wrap justify-end gap-2">
          <button type="button" className={BTN} disabled={busy} onClick={onClose}>
            Huỷ
          </button>
          {actions.map((a) => (
            <button key={a.label} type="button" className={a.primary ? BTN_PRI : BTN} disabled={busy || a.disabled} onClick={a.onClick}>
              {busy && a.primary ? (a.busyLabel ?? 'Đang làm…') : a.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
