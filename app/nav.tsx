'use client'

import Link, { useLinkStatus } from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useEffect, useState, useTransition } from 'react'

import { useBuildWatch } from './build-watch'
import { type PauseView, pauseAllAction, pauseViewAction, resumeAllAction } from './pause-actions'
import { refreshDataAction } from './refresh-actions'

// Core stays fixed; Settings sits at the end. Enabled modules slot in between,
// under their own heading, via the `modules` prop the server layout supplies.
const CORE = [
  { href: '/', label: 'Task board' },
  { href: '/find', label: 'Tìm & nhận task' },
  { href: '/new', label: 'Task mới' },
  { href: '/report', label: 'Daily report' },
]

export function Nav({
  label,
  modules = [],
}: {
  label?: string
  modules?: Array<{ href: string; label: string }>
}) {
  const pathname = usePathname()

  const isActive = (href: string) =>
    href === '/' ? pathname === '/' : pathname.startsWith(href)

  return (
    <aside className="flex flex-row items-center gap-5 border-b border-line bg-surface px-3 py-4 md:gap-3 md:py-3 md:sticky md:top-0 md:h-screen md:overflow-y-auto md:pb-20 md:flex-col md:items-stretch md:border-b-0 md:border-r">
      <div className="flex items-center gap-1 px-2">
        <div className="min-w-0 flex-1">
          <b className="block truncate whitespace-nowrap text-[14px] font-semibold tracking-tight">Jira Logwork</b>
          {label && (
            <span className="block truncate whitespace-nowrap font-mono text-[10px] text-ink-3" title={label}>
              {label}
            </span>
          )}
        </div>
        {/* Beside the brand rather than pinned to the bottom: with `mt-auto` on a
            full-height column it drifted to the end of a long board, out of reach
            without scrolling back. */}
        <RefreshButton />
        <ThemeToggle />
      </div>

      <nav className="flex flex-1 flex-row gap-px md:flex-none md:flex-col">
        {CORE.map((item) => (
          <NavLink key={item.href} href={item.href} label={item.label} active={isActive(item.href)} />
        ))}

        {modules.length > 0 && (
          <>
            <div className="mt-3 hidden px-[9px] pb-1 font-mono text-[9.5px] uppercase tracking-[0.09em] text-ink-3 md:block">
              Modules
            </div>
            {modules.map((item) => (
              <NavLink
                key={item.href}
                href={item.href}
                label={item.label}
                active={isActive(item.href)}
                badge={<ModuleBadge href={item.href} />}
              />
            ))}
          </>
        )}

        <div className="mt-3 hidden md:block" />
        <NavLink href="/settings" label="Settings" active={pathname === '/settings'} />
        <NavLink href="/settings/storage" label="Dung lượng" active={isActive('/settings/storage')} />
      </nav>
      <StatusBox pathname={pathname} agents={modules.some((m) => m.href.startsWith('/m/coding') || m.href.startsWith('/m/code-review'))} />
    </aside>
  )
}

function NavLink({
  href,
  label,
  active,
  badge,
}: {
  href: string
  label: string
  active: boolean
  /** A module's own unread marker, drawn before the pending spinner. */
  badge?: React.ReactNode
}) {
  const router = useRouter()
  return (
    <Link
      href={href}
      // Auto-prefetch stays off (it would fire Jira requests for every screen).
      // Instead we warm just the one the pointer lands on — an intent signal —
      // so the click feels instant without prefetching the whole nav.
      prefetch={false}
      onMouseEnter={() => router.prefetch(href)}
      onFocus={() => router.prefetch(href)}
      aria-current={active ? 'page' : undefined}
      className={
        'flex items-center justify-between gap-2 rounded-md px-[9px] py-[7px] text-sm transition-colors ' +
        (active
          ? 'bg-accent-soft font-semibold text-accent-ink'
          : 'text-ink-2 hover:bg-surface-2 hover:text-ink')
      }
    >
      {label}
      <span className="flex items-center gap-1.5">
        {badge}
        <LinkSpinner />
      </span>
    </Link>
  )
}

/**
 * How far a module is allowed to reach outside its own page.
 *
 * A dot on its own nav entry, and that is the whole budget. The build strip
 * used to render above every screen in the app, which put one module's news on
 * top of everybody else's work; this says the same thing in the one place that
 * is already about that module, and says nothing at all when the module is off
 * or its watch is switched off.
 */
function ModuleBadge({ href }: { href: string }) {
  const builds = useBuildWatch()
  if (href !== '/m/branches' || !builds?.news.length) return null
  return (
    <span
      title={
        builds.news.length === 1
          ? `Có bản build mới cho ${builds.news[0].branch}`
          : `${builds.news.length} môi trường vừa có bản build`
      }
      className="grid min-w-[15px] place-items-center rounded-full bg-good px-1 font-mono text-[9.5px] font-semibold leading-[15px] text-white"
    >
      {builds.news.length}
    </span>
  )
}

/**
 * Pending indicator for the link that was clicked.
 *
 * Every page here waits on Jira, so a click can sit for a second or two with no
 * feedback. `useLinkStatus` only reports for the Link it is rendered inside, so
 * the spinner appears on the item the user actually chose rather than all of
 * them.
 */
function LinkSpinner() {
  const { pending } = useLinkStatus()
  if (!pending) return null
  return (
    <span
      aria-hidden
      className="inline-block size-3 shrink-0 animate-spin rounded-full border-[1.5px] border-line-strong border-t-accent"
    />
  )
}

/** Drops the short Jira read cache and re-renders — the "give me live data now" button. */
/**
 * Pause every agent before shutting the machine down / putting it to sleep; resume later. Read on each page change
 * (local DB only — no external call).
 */
const GiB = 1024 ** 3
const RESTART_AT = 4 * GiB
const gib = (n: number) => `${(n / GiB).toFixed(n >= 10 * GiB ? 0 : 1)} GB`

/**
 * App-wide: the server (memory, restart now or not) and the agents (pause before shutting the machine down).
 * Local reads only, every 30 s while the tab is visible.
 */
function StatusBox({ pathname, agents }: { pathname: string; agents: boolean }) {
  const router = useRouter()
  const [v, setV] = useState<PauseView | null>(null)
  const [ask, setAsk] = useState(false)
  const [open, setOpen] = useState(false)
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const [op, setOp] = useState<'pause' | 'resume'>('pause')
  useEffect(() => {
    const load = () => void pauseViewAction().then(setV, () => {})
    load()
    const id = setInterval(() => document.visibilityState === 'visible' && load(), 30_000)
    return () => clearInterval(id)
  }, [pathname])
  if (!v) return null
  const run = (fn: typeof pauseAllAction) =>
    start(async () => {
      setOp(fn === resumeAllAction ? 'resume' : 'pause')
      const r = await fn()
      setV(r)
      setMsg(r.message)
      setAsk(false)
      router.refresh()
    })
  const h = v.server
  const heavy = h.memBytes >= RESTART_AT
  const idle = h.busy.length === 0
  const box = 'hidden shrink-0 flex-col gap-1.5 rounded-md border px-2.5 py-1.5 text-[12px] md:flex '

  const server = (
    <>
      <button
        type="button"
        onClick={() => setOpen((x) => !x)}
        aria-expanded={open}
        title={`Server ${gib(h.memBytes)} RAM${heavy ? ' (cao — nên khởi động lại)' : ''} · ${idle ? 'không có việc nào chạy, khởi động lại được ngay' : `${h.busy.length} việc đang chạy`}`}
        className="flex items-center gap-1.5 whitespace-nowrap text-left"
      >
        <span className={'size-2 shrink-0 rounded-full ' + (heavy ? 'bg-warn' : idle ? 'bg-good' : 'bg-accent')} aria-hidden />
        <span className="text-ink-2">Server</span>
        <b className={'font-mono font-medium ' + (heavy ? 'text-warn' : 'text-ink')}>{gib(h.memBytes)}</b>
        <span className="min-w-0 truncate text-ink-3">· {idle ? 'rảnh' : `${h.busy.length} việc`}</span>
        <span className="ml-auto text-[10px] text-ink-3">{open ? '▴' : '▾'}</span>
      </button>
      {open && (
        <div className="flex flex-col gap-1 border-t border-line pt-1.5 text-[11.5px] text-ink-2">
          {idle ? (
            <span className={heavy ? 'text-warn' : 'text-good'}>{heavy ? 'RAM cao — nên khởi động lại' : '✓ Khởi động lại được'}</span>
          ) : (
            <>
              <span className="text-ink-3">Đang chạy{heavy ? ' · RAM cao, khởi động lại khi xong' : ''}:</span>
              {h.busy.map((b, i) => (
                <Link key={i} href={b.href} className="truncate text-accent-ink hover:underline" title={b.label}>
                  {b.label}
                </Link>
              ))}
            </>
          )}
          <span className="text-ink-3" title={h.dev ? 'Ở terminal đang chạy server. Cache .next được dọn lúc này nếu đã hẹn ở Dung lượng.' : 'Ở terminal đang chạy server.'}>
            <code>Ctrl+C</code> → <code>{h.dev ? 'npm run dev' : 'next start'}</code>
          </span>
        </div>
      )}
    </>
  )

  if (agents && v.paused) {
    const at = new Date(v.paused.at)
    return (
      <div role="status" className={box + 'border-warn/50 bg-warn-soft/50'}>
        {server}
        <b className="text-warn">⏸ Agent đang tạm dừng</b>
        {v.paused.reason && <span className="text-ink-2">{v.paused.reason}</span>}
        <span className="text-ink-2">
          từ {at.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })} {at.toLocaleDateString('vi-VN')}
          {v.waiting > 0 ? ` · ${v.waiting} việc chờ chạy lại` : ''}
        </span>
        {v.paused.stopped.length > 0 && <span className="text-ink-3">Đã dừng: {v.paused.stopped.join(', ')}</span>}
        <button type="button" disabled={busy} onClick={() => run(resumeAllAction)} className="rounded-md bg-accent px-2 py-1 font-medium text-white hover:opacity-90 disabled:opacity-60">
          {busy && op === 'resume' ? 'Đang chạy lại…' : busy ? 'Đã tạm dừng…' : '▶ Chạy lại'}
        </button>
        {msg && <span className="text-ink-3">{msg}</span>}
      </div>
    )
  }
  // Nothing running and nothing waiting: pausing would change nothing — say so instead of offering it.
  const nothing = v.running === 0 && v.waiting === 0
  return (
    <div className={box + 'border-line'}>
      {server}
      {agents &&
        (ask ? (
          <>
            <span className="text-ink-2">
              {v.running > 0 ? `Dừng ${v.running} agent / review đang chạy` : `Giữ ${v.waiting} việc đang chờ`} và không cho việc nào tự chạy cho tới khi bấm «Chạy lại». Việc đang dở xếp lại hàng đợi: lượt Coding làm tiếp từ chỗ dở, vòng review chạy lại từ đầu, câu trả lời trao đổi phải gửi lại.
            </span>
            <div className="flex gap-1.5">
              <button type="button" disabled={busy} onClick={() => run(pauseAllAction)} className="rounded-md border border-warn/60 bg-warn-soft px-2 py-1 font-medium text-warn disabled:opacity-60">
                {busy ? 'Đang dừng…' : 'Tạm dừng'}
              </button>
              <button type="button" disabled={busy} onClick={() => setAsk(false)} className="rounded-md border border-line px-2 py-1 text-ink-3 hover:text-ink">
                Thôi
              </button>
            </div>
          </>
        ) : nothing ? (
          open && <span className="text-[11.5px] text-ink-3">Agent: không chạy</span>
        ) : (
          <button type="button" onClick={() => (setMsg(''), setAsk(true))} title="Trước khi tắt / sleep máy: dừng mọi agent, chạy lại sau" className="text-left text-ink-2 hover:text-ink">
            ⏸ {v.running > 0 ? `Tạm dừng ${v.running} agent` : `Giữ ${v.waiting} việc chờ`}
          </button>
        ))}
      {msg && <span className="text-ink-3">{msg}</span>}
    </div>
  )
}

function RefreshButton() {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  function refresh() {
    startTransition(async () => {
      await refreshDataAction()
      router.refresh()
    })
  }

  return (
    <button
      onClick={refresh}
      disabled={pending}
      title="Làm mới dữ liệu Jira"
      aria-label="Làm mới dữ liệu Jira"
      className="grid size-6 shrink-0 place-items-center rounded-md text-ink-3 hover:bg-surface-2 hover:text-ink disabled:opacity-60"
    >
      <span className={'text-[15px] leading-none ' + (pending ? 'inline-block animate-spin' : '')}>↻</span>
    </button>
  )
}

/**
 * Writes data-theme on <html>, which the CSS treats as the highest-priority
 * override so it wins over prefers-color-scheme in both directions.
 *
 * Both glyphs are rendered every time and CSS hides one (.theme-icon-*). The
 * active theme can come from the OS, which the server has no way of knowing, so
 * choosing here — in JS, during render — produced markup that disagreed with
 * the server's on every load under a dark OS, and React reported it as a
 * hydration failure.
 */
function ThemeToggle() {
  useEffect(() => {
    const stored = localStorage.getItem('theme')
    if (stored === 'light' || stored === 'dark') document.documentElement.dataset.theme = stored
  }, [])

  function toggle() {
    const current =
      document.documentElement.dataset.theme ??
      (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    const next = current === 'dark' ? 'light' : 'dark'
    document.documentElement.dataset.theme = next
    localStorage.setItem('theme', next)
  }

  return (
    <button
      onClick={toggle}
      title="Đổi nền sáng / tối"
      aria-label="Đổi nền sáng / tối"
      className="grid size-6 shrink-0 place-items-center rounded-md text-ink-3 hover:bg-surface-2 hover:text-ink"
    >
      {/* sun — shown while the dark theme is on, i.e. "go light" */}
      <svg viewBox="0 0 16 16" aria-hidden className="theme-icon-dark size-[15px]" fill="none" stroke="currentColor" strokeWidth="1.3">
        <circle cx="8" cy="8" r="3.1" />
        <path d="M8 1.4v1.7M8 12.9v1.7M14.6 8h-1.7M3.1 8H1.4M12.67 3.33l-1.2 1.2M4.53 11.47l-1.2 1.2M12.67 12.67l-1.2-1.2M4.53 4.53l-1.2-1.2" strokeLinecap="round" />
      </svg>
      {/* moon — shown while the light theme is on, i.e. "go dark" */}
      <svg viewBox="0 0 16 16" aria-hidden className="theme-icon-light size-[15px]" fill="none" stroke="currentColor" strokeWidth="1.3">
        <path d="M13.5 9.4A5.8 5.8 0 0 1 6.6 2.5a5.8 5.8 0 1 0 6.9 6.9Z" strokeLinejoin="round" />
      </svg>
    </button>
  )
}
