'use client'

import { useEffect, useId, useRef, useState, useTransition } from 'react'

import type { ClaudeCheck } from '@/lib/modules/code-review/claude'
import {
  type FindingStatus,
  FINDING_STATUS_LABEL,
  LIVE_STATES,
  ROUND_LABEL,
  type RoundState,
  type RoundView,
  SEVERITY_LABEL,
  type Severity,
  VERDICT_LABEL,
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
/** Header-size buttons (34px), for a page's main actions. */
export const BTN_LG =
  'inline-flex h-[34px] items-center gap-1.5 whitespace-nowrap rounded-md border border-line-strong bg-surface px-3 text-[12.5px] hover:bg-surface-2 disabled:opacity-50'
export const BTN_LG_PRI =
  'inline-flex h-[34px] items-center gap-1.5 whitespace-nowrap rounded-md bg-accent px-3.5 text-[12.5px] font-semibold text-white hover:bg-accent-2 disabled:opacity-50'
/** Square "⋯" button. */
export const BTN_ICON =
  'inline-flex size-[30px] items-center justify-center rounded-md border border-line text-ink-2 hover:bg-surface-2 hover:text-ink disabled:opacity-50'
/** A muted text button: "Bỏ qua", "Thu gọn". */
export const BTN_GHOST = 'rounded-md px-2 py-1 text-[12.5px] text-ink-2 hover:bg-surface-2 hover:text-ink disabled:opacity-50'
/** Section label inside a card: "VÒNG 1", "THÔNG TIN". */
export const SLABEL = 'font-mono text-[10.5px] uppercase tracking-[0.09em] text-ink-3'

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
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded px-1.5 py-[1px] text-[11px] font-semibold ${SEVERITY_CLS[s]}`}>
      <SevShape s={s} size={9} />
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
  done: 'bg-surface-2 text-ink-2',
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

/** Which Claude account the module's new reviews and chats run under (cca profiles). */
function AccountPicker({ check: c, onChange }: { check: ClaudeCheck; onChange: (c: ClaudeCheck) => void }) {
  const [busy, start] = useTransition()
  const [msg, setMsg] = useState('')
  // Shown once cca has accounts besides default, or one was picked already.
  if (!(c.profiles.length > 1 || c.profile)) return null
  const pick = (name: string) =>
    start(async () => {
      const r = await setClaudeAccountAction(name)
      setMsg(r.ok ? '' : r.message)
      if (r.claude) onChange(r.claude)
    })
  return (
    <label className="flex flex-col gap-1 text-ink-2" title="Tài khoản Claude (cca) dùng cho các review và chat mới">
      <span className="text-[11.5px] text-ink-3">Tài khoản</span>
      <select
        value={c.profile || 'default'}
        disabled={busy}
        onChange={(e) => pick(e.target.value)}
        className="rounded-md border border-line bg-ground px-2 py-1 font-mono text-[11.5px] text-ink"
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
}

/**
 * The gate every review passes, as a small chip in the page header: green and
 * quiet while the Claude Code CLI is ready (click for version, account and a
 * re-check), red when it is not — `ClaudeBanner` then explains under the header.
 */
export function ClaudeChip({ check: c, onChange }: { check: ClaudeCheck; onChange: (c: ClaudeCheck) => void }) {
  const [open, setOpen] = useState(false)
  const [busy, start] = useTransition()
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    window.addEventListener('mousedown', close)
    return () => window.removeEventListener('mousedown', close)
  }, [open])
  const recheck = () => start(async () => onChange(await claudeStatusAction(true)))
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className={
          'flex h-[34px] items-center gap-1.5 rounded-full border px-3 text-[12px] ' +
          (c.ok ? 'border-line bg-surface text-ink-2 hover:border-line-strong' : 'border-crit bg-crit-soft font-medium text-crit')
        }
      >
        <span className={'size-[7px] rounded-full ' + (c.ok ? 'bg-good' : 'bg-crit')} />
        {c.ok ? `Claude sẵn sàng${c.fallback ? ' · default (tạm)' : c.profile ? ` · ${c.profile}` : ''}` : 'Claude chưa sẵn sàng'}
        <Icon name="chevron" size={12} />
      </button>
      {open && (
        <div className="absolute right-0 top-[40px] z-30 flex w-[300px] flex-col gap-2.5 rounded-[10px] border border-line-strong bg-surface p-3.5 text-[12px] shadow-lg">
          <div className="flex items-center gap-1.5">
            <span className={'font-medium ' + (c.ok ? 'text-good' : 'text-crit')}>{c.ok ? '● Claude Code CLI sẵn sàng' : '✗ Chưa sẵn sàng'}</span>
          </div>
          {c.version && <div className="font-mono text-[11.5px] text-ink-3">{c.version}</div>}
          {c.account && <div className="text-ink-2">{c.account}</div>}
          {!c.ok && c.problem && <p className="text-ink-2">{c.problem}</p>}
          {c.fallback && (
            <p className="rounded-md bg-warn-soft px-2 py-1.5 text-ink">
              Account “{c.fallback.from}” hết credit / hạn mức — đang tạm chạy bằng account default tới {new Date(c.fallback.until * 1000).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}. Chọn lại account bên dưới để dùng lại ngay.
            </p>
          )}
          <AccountPicker check={c} onChange={onChange} />
          <button type="button" onClick={recheck} disabled={busy} className={BTN + ' self-start'}>
            {busy ? 'Đang kiểm tra…' : 'Kiểm tra lại'}
          </button>
        </div>
      )}
    </div>
  )
}

/** Only when the CLI is not usable: what is wrong, under the page header. Nothing when it is ready. */
export function ClaudeBanner({ check: c, onChange }: { check: ClaudeCheck; onChange: (c: ClaudeCheck) => void }) {
  const [busy, start] = useTransition()
  if (c.ok) return null
  const recheck = () => start(async () => onChange(await claudeStatusAction(true)))
  return (
    <div className="mb-4 rounded-[10px] border border-crit bg-crit-soft px-3.5 py-2.5 text-[12.5px] text-crit">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">✗ Chưa review được — Claude Code CLI chưa sẵn sàng</span>
        <button type="button" onClick={recheck} disabled={busy} className={BTN + ' ml-auto text-ink'}>
          {busy ? 'Đang kiểm tra…' : 'Kiểm tra lại'}
        </button>
      </div>
      <p className="mt-1 text-ink-2">{c.problem}</p>
      <div className="mt-1.5 max-w-[320px] text-[12px]">
        <AccountPicker check={c} onChange={onChange} />
      </div>
      {c.bin && <p className="mt-0.5 font-mono text-[11px] text-ink-3">{c.bin}</p>}
    </div>
  )
}

/* ── icons: thin strokes in the text colour, in place of emoji labels ───── */

const ICONS = {
  pr: 'M6 8.5v7M18 15.5V9a3 3 0 0 0-3-3h-4M13 3.5 10.5 6 13 8.5',
  branch: 'M6 7.5v9M18 10.5a6 6 0 0 1-6 6H8.5',
  doc: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h6',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  plus: 'M12 5v14M5 12h14',
  chevron: 'm6 9 6 6 6-6',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-3.5-3.5',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  back: 'M15 18l-6-6 6-6',
  info: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 16v-4M12 8h.01',
  external: 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
} as const

const ICON_DOTS: Partial<Record<keyof typeof ICONS, [number, number][]>> = {
  pr: [
    [6, 6],
    [6, 18],
    [18, 18],
  ],
  branch: [
    [6, 5],
    [6, 19],
    [18, 8],
  ],
}

export function Icon({ name, size = 14, className }: { name: keyof typeof ICONS; size?: number; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === 'more' ? 3 : 2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={'shrink-0 ' + (className ?? '')}
    >
      <path d={ICONS[name]} />
      {ICON_DOTS[name]?.map(([x, y]) => <circle key={`${x}-${y}`} cx={x} cy={y} r={2.5} />)}
    </svg>
  )
}

/* ── severity as shape + colour, so it reads without telling colours apart ─ */

const SEV_COLOR: Record<Severity, string> = { blocker: 'text-crit', major: 'text-orange', minor: 'text-blue', nit: 'text-ink-3' }

export function SevShape({ s, size = 11 }: { s: Severity; size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className="shrink-0">
      {s === 'blocker' ? (
        <rect x="3" y="3" width="18" height="18" rx="2" />
      ) : s === 'major' ? (
        <path d="M12 2 23 21H1z" />
      ) : s === 'minor' ? (
        <circle cx="12" cy="12" r="10" />
      ) : (
        <circle cx="12" cy="12" r="6" />
      )}
    </svg>
  )
}

/** "⬣ 1  ▲ 5  ● 4": one fixed slot per severity, '–' for none, so a column of rows lines up. */
export function SevCounts({ counts }: { counts: Record<Severity, number> }) {
  const shown: Severity[] = ['blocker', 'major', 'minor']
  const title = shown.map((s) => `${counts[s]} ${SEVERITY_LABEL[s].toLowerCase()}`).join(' · ') + (counts.nit ? ` · ${counts.nit} góp ý vặt` : '')
  return (
    <span title={title} aria-label={title} className="grid grid-cols-[repeat(3,40px)] items-center font-mono text-[12.5px]">
      {shown.map((s) => (
        <span key={s} className={'flex items-center gap-1 ' + (counts[s] ? SEV_COLOR[s] + ' font-medium' : 'text-line-strong')}>
          <SevShape s={s} />
          {counts[s] || '–'}
        </span>
      ))}
    </span>
  )
}

export function SevLegend() {
  return (
    <span aria-hidden="true" className="flex gap-2.5 text-[11.5px] text-ink-3">
      {(['blocker', 'major', 'minor'] as Severity[]).map((s) => (
        <span key={s} className="flex items-center gap-1">
          <span className={SEV_COLOR[s]}>
            <SevShape s={s} size={10} />
          </span>
          {s === 'blocker' ? 'chặn' : SEVERITY_LABEL[s].toLowerCase()}
        </span>
      ))}
    </span>
  )
}

/* ── verdict: what the review concluded, the one status worth colouring ─── */

export function VerdictPill({ round }: { round: Pick<RoundView, 'state' | 'verdict'> | null }) {
  if (!round) return <span className="text-[12px] text-ink-3">Chưa chạy</span>
  const live = LIVE_STATES.includes(round.state)
  const [cls, label] = live
    ? ['bg-warn-soft text-warn', ROUND_LABEL[round.state]]
    : round.state !== 'done'
      ? [round.state === 'failed' ? 'bg-crit-soft text-crit' : 'bg-surface-2 text-ink-2', ROUND_LABEL[round.state]]
      : round.verdict === 'approve'
        ? ['bg-good-soft text-good', 'Ổn']
        : round.verdict === 'request_changes'
          ? ['bg-crit-soft text-crit', 'Cần sửa']
          : ['bg-blue-soft text-blue-ink', round.verdict ? VERDICT_LABEL[round.verdict] : 'Xong']
  return (
    <span className={`inline-flex items-center gap-1 self-start whitespace-nowrap rounded-[5px] px-2 py-[2px] text-[12px] font-semibold ${cls}`}>
      {live && <span className="size-1.5 animate-pulse rounded-full bg-current" />}
      {label}
    </span>
  )
}

/* ── small building blocks shared by every screen ───────────────────────── */

/** Rounded filter chip: "Còn mở 6". */
export function Chip({ on, onClick, children, tone }: { on: boolean; onClick: () => void; children: React.ReactNode; tone?: string }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={
        'h-[30px] whitespace-nowrap rounded-full border px-3 text-[12.5px] ' +
        (on ? tone ?? 'border-accent bg-accent-soft font-semibold text-accent-ink' : 'border-line text-ink-2 hover:border-line-strong')
      }
    >
      {children}
    </button>
  )
}

/** Underlined page tabs under a header. */
export function PageTabs<T extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: { id: T; label: React.ReactNode; count?: React.ReactNode; hidden?: boolean }[]
  value: T
  onChange: (t: T) => void
}) {
  return (
    <div role="tablist" className="-mb-px flex gap-0.5 overflow-x-auto">
      {tabs
        .filter((t) => !t.hidden)
        .map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={t.id === value}
            onClick={() => onChange(t.id)}
            className={
              'whitespace-nowrap border-b-2 px-3.5 py-2.5 text-[13px] ' +
              (t.id === value ? 'border-accent font-semibold text-ink' : 'border-transparent text-ink-2 hover:text-ink')
            }
          >
            {t.label}
            {t.count !== undefined && t.count !== null && t.count !== '' && (
              <span className={'ml-1.5 font-mono text-[11.5px] ' + (t.id === value ? 'text-accent-ink' : 'text-ink-3')}>{t.count}</span>
            )}
          </button>
        ))}
    </div>
  )
}

/** A button that opens a small list of actions; closes on pick or outside click. */
export function Menu({
  label,
  items,
  className,
  align = 'right',
  ariaLabel,
}: {
  label: React.ReactNode
  items: ({ label: React.ReactNode; onClick?: () => void; href?: string; hint?: string; danger?: boolean; disabled?: boolean } | null | false | undefined | '')[]
  className?: string
  align?: 'left' | 'right'
  ariaLabel?: string
}) {
  // Fixed to the viewport, so a row inside a scrolling or clipping box never cuts it off.
  const [pos, setPos] = useState<React.CSSProperties | null>(null)
  const open = pos !== null
  const box = useRef<HTMLDivElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  const setOpen = (on: boolean) => {
    if (!on) return setPos(null)
    const r = box.current?.getBoundingClientRect()
    if (!r) return
    const below = window.innerHeight - r.bottom > 220
    setPos({
      position: 'fixed',
      ...(below ? { top: r.bottom + 4 } : { bottom: window.innerHeight - r.top + 4 }),
      ...(align === 'right' ? { right: window.innerWidth - r.right } : { left: r.left }),
    })
  }
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node) && !pop.current?.contains(e.target as Node)) setPos(null)
    }
    const away = () => setPos(null)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setPos(null)
    window.addEventListener('keydown', esc)
    window.addEventListener('mousedown', close)
    window.addEventListener('scroll', away, true)
    window.addEventListener('resize', away)
    return () => {
      window.removeEventListener('keydown', esc)
      window.removeEventListener('mousedown', close)
      window.removeEventListener('scroll', away, true)
      window.removeEventListener('resize', away)
    }
  }, [open])
  const list = items.filter(Boolean) as Exclude<(typeof items)[number], null | false | undefined | ''>[]
  return (
    <div ref={box} className="relative">
      <button type="button" aria-label={ariaLabel} aria-expanded={open} className={className ?? BTN_ICON} onClick={() => setOpen(!open)}>
        {label}
      </button>
      {open && (
        <div ref={pop} role="menu" style={pos ?? undefined} className="z-50 flex min-w-[220px] flex-col rounded-[10px] border border-line-strong bg-surface p-1 text-[12.5px] shadow-lg">
          {list.map((it, i) => {
            const cls =
              'flex flex-col items-start rounded-md px-2.5 py-1.5 text-left hover:bg-surface-2 disabled:opacity-50 ' + (it.danger ? 'text-crit' : 'text-ink')
            const body = (
              <>
                <span>{it.label}</span>
                {it.hint && <span className="text-[11.5px] text-ink-3">{it.hint}</span>}
              </>
            )
            return it.href ? (
              <a key={i} role="menuitem" href={it.href} target={it.href.startsWith('http') ? '_blank' : undefined} rel="noreferrer" className={cls} onClick={() => setOpen(false)}>
                {body}
              </a>
            ) : (
              <button
                key={i}
                type="button"
                role="menuitem"
                disabled={it.disabled}
                className={cls}
                onClick={() => {
                  setOpen(false)
                  it.onClick?.()
                }}
              >
                {body}
              </button>
            )
          })}
        </div>
      )}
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
        <span className="font-medium">{over ? 'Thả file vào đây' : 'Kéo thả nhiều file vào đây, hoặc bấm để chọn'}</span>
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

/* ── comment bodies: the little markdown Claude writes ──────────────────── */

// Code, **bold** (an *italic* inside it allowed), ~~struck~~, then *italic* / _italic_. An italic must hug its
// words (`*Tiếp tục*`, not `a * b`), so a stray star or a list marker stays as written.
const INLINE = /(`[^`\n]+`|\*\*(?:[^*\n]|\*[^*\s\n](?:[^*\n]*[^*\s\n])?\*)+?\*\*|~~[^~\n]+~~|(?<![\p{L}\p{N}*])\*[^*\s\n](?:[^*\n]*[^*\s\n])?\*(?![\p{L}\p{N}*])|(?<![\p{L}\p{N}_])_[^_\s\n](?:[^_\n]*[^_\s\n])?_(?![\p{L}\p{N}_]))/gu

export function Inline({ text }: { text: string }) {
  return (
    <>
      {text.split(INLINE).map((part, i) =>
        part.startsWith('`') && part.endsWith('`') && part.length > 1 ? (
          <code key={i} className="rounded bg-surface-2 px-1 py-[1px] font-mono text-[0.92em]">
            {part.slice(1, -1)}
          </code>
        ) : part.startsWith('**') && part.endsWith('**') && part.length > 4 ? (
          <b key={i} className="font-semibold">
            <Inline text={part.slice(2, -2)} />
          </b>
        ) : part.startsWith('~~') && part.endsWith('~~') && part.length > 4 ? (
          // Struck through: a question settled, an option dropped — kept readable, marked as no longer current.
          <s key={i} className="text-ink-3">
            {part.slice(2, -2)}
          </s>
        ) : part.length > 2 && ((part.startsWith('*') && part.endsWith('*')) || (part.startsWith('_') && part.endsWith('_'))) ? (
          <i key={i}>{part.slice(1, -1)}</i>
        ) : (
          part
        ),
      )}
    </>
  )
}

/**
 * Fenced code as a code block, `code` and **bold** inline; everything else as
 * written, line breaks kept. Not a full markdown renderer: comments are plain
 * text with code in them, and are posted to GitHub as they are.
 */
export function Markdown({
  text,
  doc,
  imageBase,
}: {
  text: string
  /** A document (analysis, report): headings and bullet lists drawn too. */
  doc?: boolean
  /** Documents with images: `![alt](rel)` lines are drawn from `${imageBase}${rel}`. */
  imageBase?: string
}) {
  const Body = doc ? (p: { text: string }) => <DocProse text={p.text} imageBase={imageBase} /> : Prose
  const out: React.ReactNode[] = []
  let rest = text
  let key = 0
  const fence = /^```[^\n]*\n([\s\S]*?)\n?^```[ \t]*$/m
  for (;;) {
    const m = fence.exec(rest)
    if (!m) break
    const before = rest.slice(0, m.index)
    if (before.trim()) out.push(<Body key={key++} text={before} />)
    out.push(
      <pre key={key++} className="my-2 overflow-x-auto rounded-md border border-line bg-ground px-3 py-2 font-mono text-[12px] leading-[1.6]">
        {m[1]}
      </pre>,
    )
    rest = rest.slice(m.index + m[0].length)
  }
  if (rest.trim() || !out.length) out.push(<Body key={key++} text={rest} />)
  return <>{out}</>
}

const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/
const cellsOf = (l: string) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim())

function DocProse({ text, imageBase }: { text: string; imageBase?: string }) {
  // Tables first: a header line followed by a |---| rule, then its rows.
  const lines = text.replace(/^\n+|\n+$/g, '').split('\n')
  const blocks: Array<{ table: string[][] } | { line: string }> = []
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes('|') && TABLE_RULE.test(lines[i + 1] ?? '')) {
      const raw = [lines[i]]
      i += 2
      while (i < lines.length && lines[i].trim() && (lines[i].includes('|') || /^\s*<br\s*\/?>/i.test(lines[i]))) {
        // A cell broken onto the next line (`<br>- …`): still the row above.
        if (/^\s*<br\s*\/?>/i.test(lines[i]) && raw.length > 1) raw[raw.length - 1] += lines[i++].trim()
        else raw.push(lines[i++])
      }
      const rows = raw.map(cellsOf)
      i--
      blocks.push({ table: rows })
    } else blocks.push({ line: lines[i] })
  }
  return (
    // One base size for the whole document: headings step up from it, never below it.
    <div className="flex flex-col gap-1 text-[13.5px] leading-relaxed">
      {blocks.map((b, i) =>
        'table' in b ? (
          <div key={i} className="my-1 overflow-x-auto">
            <table className="w-full border-collapse text-[13px]">
              <thead>
                <tr>
                  {b.table[0].map((c, k) => (
                    <th key={k} className="border border-line bg-surface-2 px-2 py-1 text-left font-semibold">
                      <CellText text={c} />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {b.table.slice(1).map((r, j) => (
                  <tr key={j}>
                    {b.table[0].map((_, k) => (
                      <td key={k} className="border border-line px-2 py-1 align-top">
                        <CellText text={r[k] ?? ''} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <DocLine key={i} line={b.line} imageBase={imageBase} />
        ),
      )}
    </div>
  )
}

/** A table cell: `<br>` breaks the line, as on Confluence. */
function CellText({ text }: { text: string }) {
  const parts = text.split(/<br\s*\/?>/i)
  return (
    <>
      {parts.map((p, i) => (
        <span key={i}>
          {i > 0 && <br />}
          <Inline text={p} />
        </span>
      ))}
    </>
  )
}

/** Which document images are wider than tall, by src (see DocImg). */
const WIDE = new Map<string, boolean>()

/**
 * A document's image. A phone screenshot (much taller than wide) is held by height and stays narrow; anything else
 * (a flow, a sequence diagram, a table drawn as SVG — its text drawn small) takes the whole width of the document.
 */
function DocImg({ src, alt }: { src: string; alt: string }) {
  // Remembered per image: the document is redrawn every few seconds while the agent works, and an image measured
  // again from narrow each time flickered.
  // The same image fetched again after a redraw (`v=`) keeps the size it had.
  const key = src.replace(/([?&])v=\d+&/, '$1')
  const [wide, setWide] = useState(() => WIDE.get(key) ?? false)
  const ref = useRef<HTMLImageElement>(null)
  const measure = (x: HTMLImageElement | null) => {
    if (!x || x.naturalWidth <= 0) return
    // A phone screen is about twice as tall as wide (390×844); a diagram — a flow, a sequence diagram — may be a
    // little taller than wide and still needs the width to be read.
    const w = x.naturalHeight < x.naturalWidth * 1.6
    WIDE.set(key, w)
    setWide(w)
  }
  // Loaded from cache before React listened: onLoad never comes.
  useEffect(() => {
    if (ref.current?.complete) measure(ref.current)
  }, [src])
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      ref={ref}
      src={src}
      alt={alt}
      onLoad={(e) => measure(e.currentTarget)}
      className={(wide ? 'w-full max-w-[1400px]' : 'max-h-[640px] max-w-full') + ' rounded-md border border-line bg-white'}
    />
  )
}

function DocLine({ line, imageBase }: { line: string; imageBase?: string }) {
  const img = imageBase ? /^\s*!\[([^\]]*)\]\(([^)\s]+)\)\s*$/.exec(line) : null
  if (img) {
    return (
      <figure className="my-1.5 flex flex-col items-start gap-1">
        <DocImg src={`${imageBase}${encodeURIComponent(img[2])}`} alt={img[1]} />
        {img[1] && <figcaption className="text-[11.5px] text-ink-3">{img[1]}</figcaption>}
      </figure>
    )
  }
  const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line)
  if (h) {
    const size = h[1].length === 1 ? 'mt-3 text-[18px]' : h[1].length === 2 ? 'mt-3 text-[16px]' : h[1].length === 3 ? 'mt-2 text-[14.5px]' : 'mt-1.5 text-[13.5px]'
    return (
      <div className={'font-semibold ' + size}>
        <Inline text={h[2]} />
      </div>
    )
  }
  const quote = /^\s*>\s?(.*)$/.exec(line)
  if (quote) {
    return quote[1].trim() ? (
      <div className="border-l-2 border-line-strong pl-3 text-ink-2">
        <Inline text={quote[1]} />
      </div>
    ) : null
  }
  if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) return <hr className="my-2 border-line" />
  const li = /^(\s*)([-*]|\d+[.)])\s+(.*)$/.exec(line)
  if (li) {
    return (
      <div className="flex gap-2" style={{ paddingLeft: `${Math.min(4, Math.floor(li[1].length / 2)) * 14}px` }}>
        <span className="text-ink-3">{/\d/.test(li[2]) ? li[2] : '•'}</span>
        <span className="min-w-0">
          <Inline text={li[3]} />
        </span>
      </div>
    )
  }
  return line.trim() ? (
    <div className="whitespace-pre-wrap">
      <Inline text={line} />
    </div>
  ) : (
    <div className="h-1" />
  )
}

function Prose({ text }: { text: string }) {
  return (
    <div className="whitespace-pre-wrap">
      <Inline text={text.replace(/^\n+|\n+$/g, '')} />
    </div>
  )
}

/* ── forms: numbered steps and a footer that stays in view ──────────────── */

/** One step of a form: "1  Chọn PR", what it is for, then its fields. */
export function Step({
  n,
  title,
  hint,
  optional,
  aside,
  children,
}: {
  n: number
  title: string
  hint?: React.ReactNode
  optional?: boolean
  aside?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <section className={CARD + ' flex flex-col gap-3'}>
      <header className="flex flex-wrap items-center gap-2.5">
        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[12px] font-semibold text-accent-ink">{n}</span>
        <h2 className="text-[14px] font-semibold">{title}</h2>
        {optional && <span className="rounded-full bg-surface-2 px-2 py-[1px] text-[11.5px] text-ink-3">không bắt buộc</span>}
        {aside && <div className="ml-auto flex items-center gap-2">{aside}</div>}
      </header>
      {hint && <p className="-mt-1.5 text-[12px] leading-relaxed text-ink-3">{hint}</p>}
      {children}
    </section>
  )
}

/** The form's submit row, pinned to the bottom of the window while the form is longer than it. */
export function ActionBar({ children }: { children: React.ReactNode }) {
  return (
    <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-2.5 rounded-t-[10px] border border-b-0 border-line-strong bg-surface/95 px-4 py-3 shadow-[0_-8px_24px_rgba(0,0,0,0.18)] backdrop-blur">
      {children}
    </div>
  )
}

/** The way back to the list, at the top of every other screen — a button, not a small caption. */
export const BACK_BTN =
  'inline-flex h-8 w-fit items-center gap-1.5 rounded-md border border-line-strong bg-surface px-2.5 text-[12.5px] font-medium text-ink hover:border-accent hover:bg-accent-soft hover:text-accent-ink'

/* ── branch picker: type to narrow the list, pick with mouse or keys ───── */

/** The branches people pick most, first when nothing is typed yet. */
const COMMON_BRANCHES = ['ctalk/develop', 'develop', 'staging', 'master']
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function Marked({ text, tokens }: { text: string; tokens: string[] }) {
  if (!tokens.length) return <>{text}</>
  const re = new RegExp(`(${tokens.map(escapeRe).join('|')})`, 'gi')
  return (
    <>
      {text.split(re).map((part, i) =>
        i % 2 ? (
          <b key={i} className="font-semibold text-accent-ink">
            {part}
          </b>
        ) : (
          part
        ),
      )}
    </>
  )
}

/**
 * A text field for a branch name with a filtering list under it: every word
 * typed must appear in the name ("vt 2451 us-10"), best matches first. Free
 * text still works for a branch the list does not know yet.
 */
export function BranchPicker({
  value,
  onChange,
  options,
  placeholder,
  ariaLabel,
  loading,
  prefix,
}: {
  value: string
  onChange: (v: string) => void
  options: string[]
  placeholder?: string
  ariaLabel?: string
  loading?: boolean
  /** A word shown inside the field before the value, as GitHub's compare bar does ("base:", "compare:"). */
  prefix?: string
}) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const id = useId()
  /** What was typed since the field got focus; null = nothing yet, so the whole list shows. */
  const [query, setQuery] = useState<string | null>(null)
  const q = (query ?? '').toLowerCase().trim()
  const tokens = q.split(/\s+/).filter(Boolean)

  const all = tokens.length
    ? options
        .filter((o) => tokens.every((t) => o.toLowerCase().includes(t)))
        .map((o) => {
          const l = o.toLowerCase()
          const score = l === q ? 0 : l.startsWith(q) ? 1 : l.split('/').some((seg) => seg.startsWith(tokens[0])) ? 2 : 3
          return { o, score }
        })
        .sort((a, b) => a.score - b.score || a.o.length - b.o.length)
        .map((x) => x.o)
    : [...COMMON_BRANCHES.filter((b) => options.includes(b)), ...options.filter((o) => !COMMON_BRANCHES.includes(o))]
  // The selected branch stays reachable even far down an unfiltered list.
  const shown = all.slice(0, Math.max(60, all.indexOf(value) + 1))

  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    window.addEventListener('mousedown', close)
    return () => window.removeEventListener('mousedown', close)
  }, [open])
  useEffect(() => {
    list.current?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const pick = (v: string) => {
    onChange(v)
    setOpen(false)
  }

  return (
    <div ref={box} className="relative">
      <div className="relative">
        <input
          role="combobox"
          aria-label={ariaLabel}
          aria-expanded={open}
          aria-controls={`${id}-list`}
          aria-activedescendant={open && shown[active] ? `${id}-${active}` : undefined}
          aria-autocomplete="list"
          autoComplete="off"
          spellCheck={false}
          value={value}
          placeholder={placeholder}
          onFocus={(e) => {
            setQuery(null)
            setOpen(true)
            const at = all.indexOf(value)
            setActive(at >= 0 ? at : 0)
            e.currentTarget.select()
          }}
          onChange={(e) => {
            onChange(e.target.value)
            setQuery(e.target.value)
            setOpen(true)
            setActive(0)
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              setOpen(true)
              setActive((a) => Math.min(a + 1, shown.length - 1))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setActive((a) => Math.max(a - 1, 0))
            } else if (e.key === 'Enter' && open && shown[active]) {
              e.preventDefault()
              pick(shown[active])
            } else if (e.key === 'Escape') {
              setOpen(false)
            } else if (e.key === 'Tab') {
              setOpen(false)
            }
          }}
          className={INPUT + ' pr-14 font-mono text-[12.5px]'}
          style={prefix ? { paddingLeft: `${prefix.length * 0.5 + 1.1}rem` } : undefined}
        />
        {prefix && <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[12.5px] text-ink-3">{prefix}</span>}
        <span className="pointer-events-none absolute right-8 top-1/2 flex -translate-y-1/2 items-center gap-1 text-ink-3">
          {loading && <span className="size-3 animate-spin rounded-full border-2 border-accent border-t-transparent" />}
        </span>
        {value && (
          <button
            type="button"
            aria-label="Xoá"
            className="absolute right-2 top-1/2 -translate-y-1/2 rounded px-1 text-ink-3 hover:text-ink"
            onClick={() => {
              onChange('')
              setQuery('')
              setOpen(true)
              setActive(0)
            }}
          >
            ✕
          </button>
        )}
      </div>
      {open && (
        <div className="absolute left-0 right-0 top-[calc(100%+4px)] z-30 overflow-hidden rounded-[10px] border border-line-strong bg-surface shadow-lg">
          {shown.length ? (
            <ul ref={list} id={`${id}-list`} role="listbox" className="max-h-[280px] overflow-y-auto py-1">
              {shown.map((o, i) => (
                <li
                  key={o}
                  id={`${id}-${i}`}
                  data-i={i}
                  role="option"
                  aria-selected={i === active}
                  onMouseDown={(e) => {
                    e.preventDefault()
                    pick(o)
                  }}
                  onMouseEnter={() => setActive(i)}
                  className={'cursor-pointer truncate px-3 py-1.5 font-mono text-[12.5px] ' + (i === active ? 'bg-accent-soft text-ink' : 'text-ink-2')}
                  title={o}
                >
                  <Marked text={o} tokens={tokens} />
                  {o === value && <span className="ml-2 text-good">✓</span>}
                </li>
              ))}
            </ul>
          ) : (
            <div className="px-3 py-2.5 text-[12px] text-ink-3">
              {loading ? 'Đang tải danh sách nhánh…' : options.length ? 'Không có nhánh nào khớp — vẫn dùng được tên vừa gõ.' : 'Chưa có danh sách nhánh — gõ tên nhánh, hoặc bấm git fetch.'}
            </div>
          )}
          <div className="border-t border-line px-3 py-1.5 text-[11px] text-ink-3">
            {tokens.length ? `${all.length} nhánh khớp` : `${options.length} nhánh`}
            {all.length > shown.length && ` · hiện ${shown.length} — gõ thêm để lọc`} · ↑↓ chọn, Enter
          </div>
        </div>
      )}
    </div>
  )
}
