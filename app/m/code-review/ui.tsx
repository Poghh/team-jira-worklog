'use client'

import { useEffect, useRef, useState, useTransition } from 'react'

import type { ClaudeCheck } from '@/lib/modules/code-review/claude'
import {
  type FindingStatus,
  FINDING_STATUS_LABEL,
  ROUND_LABEL,
  type RoundState,
  SEVERITY_LABEL,
  type Severity,
} from '@/lib/modules/code-review/model'

import { useNow } from '@/lib/use-now'

import { claudeStatusAction, setClaudeAccountAction } from './actions'

export const CARD = 'rounded-[9px] border border-line bg-surface p-[17px]'
export const CTITLE = 'font-mono text-[10.5px] uppercase tracking-[0.09em] text-ink-3'
export const BTN =
  'rounded-md border border-line-strong bg-surface px-2.5 py-1 text-[12.5px] hover:bg-surface-2 disabled:opacity-50'
export const BTN_PRI =
  'rounded-md bg-accent px-3 py-1 text-[12.5px] font-medium text-white hover:bg-accent-2 disabled:opacity-50'
export const INPUT = 'w-full rounded-md border border-line bg-ground px-2.5 py-1.5 text-[13px]'

export function TabBtn({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={
        'border-l border-line px-3.5 py-[5px] first:border-l-0 ' +
        (on ? 'bg-accent-soft font-semibold text-accent-ink' : 'bg-surface text-ink-2 hover:bg-surface-2')
      }
    >
      {children}
    </button>
  )
}

export function CopyButton({ text, label = 'Copy', className }: { text: string; label?: string; className?: string }) {
  const [done, setDone] = useState(false)
  return (
    <button
      type="button"
      disabled={!text.trim()}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          setDone(true)
          setTimeout(() => setDone(false), 1500)
        } catch {}
      }}
      className={className ?? BTN}
    >
      {done ? '✓ Đã copy' : label}
    </button>
  )
}

const SEVERITY_CLS: Record<Severity, string> = {
  blocker: 'bg-crit-soft text-crit',
  major: 'bg-orange-soft text-orange',
  minor: 'bg-blue-soft text-blue-ink',
  nit: 'bg-surface-2 text-ink-3',
}

export function SeverityPill({ s }: { s: Severity }) {
  return (
    <span className={`whitespace-nowrap rounded px-1.5 py-[1px] text-[11px] font-semibold ${SEVERITY_CLS[s]}`}>
      {SEVERITY_LABEL[s]}
    </span>
  )
}

const STATUS_CLS: Record<FindingStatus, string> = {
  open: 'bg-accent-soft text-accent-ink',
  fixed: 'bg-good-soft text-good',
  partial: 'bg-warn-soft text-warn',
  not_fixed: 'bg-crit-soft text-crit',
  dismissed: 'bg-surface-2 text-ink-3',
}

export function StatusPill({ s }: { s: FindingStatus }) {
  return <span className={`rounded px-1.5 py-[1px] text-[11px] font-medium ${STATUS_CLS[s]}`}>{FINDING_STATUS_LABEL[s]}</span>
}

const ROUND_CLS: Record<RoundState, string> = {
  queued: 'bg-surface-2 text-ink-2',
  preparing: 'bg-blue-soft text-blue-ink',
  running: 'bg-blue-soft text-blue-ink',
  finalizing: 'bg-blue-soft text-blue-ink',
  done: 'bg-good-soft text-good',
  failed: 'bg-crit-soft text-crit',
  cancelled: 'bg-surface-2 text-ink-3',
  lost: 'bg-warn-soft text-warn',
}

export function RoundPill({ s }: { s: RoundState }) {
  const live = s === 'running' || s === 'preparing' || s === 'finalizing'
  return (
    <span className={`inline-flex items-center gap-1 rounded px-1.5 py-[1px] text-[11px] font-medium ${ROUND_CLS[s]}`}>
      {live && <span className="size-1.5 animate-pulse rounded-full bg-current" />}
      {ROUND_LABEL[s]}
    </span>
  )
}

/**
 * The gate every review passes: is the Claude Code CLI here and signed in?
 * Shown at the top of every screen of the module, green or red.
 */
export function ClaudeBanner({ check: c, onChange }: { check: ClaudeCheck; onChange: (c: ClaudeCheck) => void }) {
  const [busy, start] = useTransition()
  const [msg, setMsg] = useState('')
  const recheck = () => start(async () => onChange(await claudeStatusAction(true)))
  const pick = (name: string) =>
    start(async () => {
      const r = await setClaudeAccountAction(name)
      setMsg(r.ok ? '' : r.message)
      if (r.claude) onChange(r.claude)
    })
  // Shown once cca has accounts besides default, or one was picked already.
  const picker = (c.profiles.length > 1 || c.profile) && (
    <label className="flex items-center gap-1.5 text-ink-2" title="Tài khoản Claude (cca) dùng cho các review và chat mới">
      Tài khoản
      <select
        value={c.profile || 'default'}
        disabled={busy}
        onChange={(e) => pick(e.target.value)}
        className="rounded border border-line bg-ground px-1.5 py-0.5 font-mono text-[11.5px] text-ink"
      >
        {!c.profiles.some((p) => p.name === (c.profile || 'default')) && <option value={c.profile}>{c.profile} (đã xoá)</option>}
        {c.profiles.map((p) => (
          <option key={p.name} value={p.name}>
            {p.label || p.name}
            {p.email ? ` — ${p.email}` : ' — chưa đăng nhập'}
          </option>
        ))}
      </select>
      {msg && <span className="text-crit">{msg}</span>}
    </label>
  )

  if (c.ok) {
    return (
      <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-line bg-surface px-3 py-2 text-[12px] text-ink-2">
        <span className="font-medium text-good">● Claude Code CLI sẵn sàng</span>
        <span className="font-mono text-ink-3">{c.version}</span>
        {c.account && <span>· {c.account}</span>}
        {picker}
        <button type="button" onClick={recheck} disabled={busy} className="ml-auto text-ink-3 hover:text-ink">
          {busy ? 'Đang kiểm tra…' : 'Kiểm tra lại'}
        </button>
      </div>
    )
  }
  return (
    <div className="mb-4 rounded-md border border-crit bg-crit-soft px-3 py-2.5 text-[12.5px] text-crit">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">✗ Chưa review được — Claude Code CLI chưa sẵn sàng</span>
        <button type="button" onClick={recheck} disabled={busy} className={BTN + ' ml-auto text-ink'}>
          {busy ? 'Đang kiểm tra…' : 'Kiểm tra lại'}
        </button>
      </div>
      <p className="mt-1 text-ink-2">{c.problem}</p>
      {picker && <div className="mt-1.5 text-[12px]">{picker}</div>}
      {c.bin && <p className="mt-0.5 font-mono text-[11px] text-ink-3">{c.bin}</p>}
    </div>
  )
}

export function timeAgo(epoch: number | null | undefined, now: number): string {
  if (!epoch) return ''
  const s = Math.max(0, now - epoch)
  if (s < 60) return 'vừa xong'
  if (s < 3600) return `${Math.floor(s / 60)} phút trước`
  if (s < 86400) return `${Math.floor(s / 3600)} giờ trước`
  return `${Math.floor(s / 86400)} ngày trước`
}

export function duration(from: number | null, to: number): string {
  if (!from) return ''
  const s = Math.max(0, to - from)
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`
}

/** "3 phút trước" — rendered only once in the browser (see useNow). */
export function Ago({ epoch, prefix = '' }: { epoch: number | null | undefined; prefix?: string }) {
  const now = useNow(30)
  if (!epoch || now === null) return null
  return (
    <>
      {prefix}
      {timeAgo(epoch, now)}
    </>
  )
}

/** Elapsed time; ticks every second while `to` is still open. */
export function Elapsed({ from, to }: { from: number | null; to: number | null }) {
  const now = useNow(1)
  if (!from) return null
  if (to !== null) return <>{duration(from, to)}</>
  return now === null ? null : <>{duration(from, now)}</>
}

/**
 * Drop several files at once, or click to pick them. `extensions` filters
 * what is accepted; anything else is named and skipped, the rest still added.
 *
 * While mounted it also stops the browser from opening a file dropped just
 * outside the zone — which would navigate away and lose whatever was typed.
 */
export function DropZone({
  extensions,
  onFiles,
  disabled,
  hint,
}: {
  /** Lower-case, with the dot: ['.pdf'] or ['.pdf', '.md', '.txt']. */
  extensions: string[]
  onFiles: (files: File[]) => void
  disabled?: boolean
  hint?: string
}) {
  const [over, setOver] = useState(false)
  const [skipped, setSkipped] = useState('')
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const stop = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault()
    }
    window.addEventListener('dragover', stop)
    window.addEventListener('drop', stop)
    return () => {
      window.removeEventListener('dragover', stop)
      window.removeEventListener('drop', stop)
    }
  }, [])

  const take = (list: FileList | null) => {
    const all = [...(list ?? [])]
    const ok = all.filter((f) => extensions.some((ext) => f.name.toLowerCase().endsWith(ext)))
    const bad = all.filter((f) => !ok.includes(f))
    setSkipped(bad.length ? `Bỏ qua ${bad.map((f) => f.name).join(', ')} — chỉ nhận ${extensions.join(', ')}.` : '')
    if (ok.length) onFiles(ok)
  }

  return (
    <div>
      <div
        role="button"
        tabIndex={0}
        aria-disabled={disabled}
        onClick={() => !disabled && input.current?.click()}
        onKeyDown={(e) => {
          if (!disabled && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault()
            input.current?.click()
          }
        }}
        onDragEnter={(e) => {
          e.preventDefault()
          if (!disabled) setOver(true)
        }}
        onDragOver={(e) => {
          e.preventDefault()
          e.dataTransfer.dropEffect = disabled ? 'none' : 'copy'
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false)
        }}
        onDrop={(e) => {
          e.preventDefault()
          setOver(false)
          if (!disabled) take(e.dataTransfer.files)
        }}
        className={
          'flex cursor-pointer flex-col items-center justify-center gap-0.5 rounded-md border-2 border-dashed px-3 py-4 text-center text-[12.5px] transition-colors ' +
          (disabled
            ? 'cursor-not-allowed border-line text-ink-3 opacity-60'
            : over
              ? 'border-accent bg-accent-soft text-accent-ink'
              : 'border-line-strong text-ink-2 hover:border-accent hover:bg-surface-2')
        }
      >
        <span className="font-medium">{over ? 'Thả file vào đây' : '📂 Kéo thả nhiều file vào đây, hoặc bấm để chọn'}</span>
        <span className="text-[11.5px] text-ink-3">{hint ?? `Nhận ${extensions.join(', ')} — chọn được nhiều file một lần`}</span>
      </div>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept={extensions.join(',')}
        onChange={(e) => {
          take(e.target.files)
          e.target.value = ''
        }}
      />
      {skipped && <p className="mt-1 text-[12px] text-warn">{skipped}</p>}
    </div>
  )
}
