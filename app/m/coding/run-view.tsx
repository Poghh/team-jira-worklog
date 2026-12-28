'use client'

import type { AppRunView, EmbeddedSdk, RunDest } from '@/lib/modules/coding/ios-run'
import Link from 'next/link'
import { useCallback, useEffect, useRef, useState, useTransition } from 'react'

import { BTN, BTN_GHOST, BTN_PRI, INPUT } from '../code-review/ui'
import { appLogAction, appLogTargetsAction, appRunAction, openAction, reopenAppAction, runDestinationsAction, startAppRunAction, stopAppRunAction } from './actions'
import { BusyNote } from './busy-view'
import { Help } from './help'

const KEY_DEST = 'coding.runDest'
const keyScheme = (repoId: string) => `coding.runScheme.${repoId}`
const read = (k: string) => {
  try {
    return localStorage.getItem(k) ?? ''
  } catch {
    return ''
  }
}
const write = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v)
  } catch {}
}

const STEP_OK = 'Đã mở app'

type LogOf = { kind: 'sim' | 'device'; id: string; name: string; bundleId: string }

/** The app's own log, followed while it is tested: read again a few seconds after the last read ended, only while the page is looked at. */
function LiveLog({ targets, start, onPick, onStop }: { targets: LogOf[]; start: number; onPick: (bundleId: string) => void; onStop: () => void }) {
  const t = targets[0]!
  const [lines, setLines] = useState<string[] | null>(null)
  const [total, setTotal] = useState(0)
  const [err, setErr] = useState('')
  const [find, setFind] = useState('')
  const [bad, setBad] = useState(false)
  const [held, setHeld] = useState(false)
  const box = useRef<HTMLPreElement>(null)
  useEffect(() => {
    if (held) return
    let off = false
    let timer: ReturnType<typeof setTimeout>
    const read = async () => {
      if (document.visibilityState === 'visible') {
        const r = await appLogAction(t, start).catch(() => null)
        if (off) return
        setErr(!r ? 'Không đọc được log, đang thử lại.' : r.ok ? '' : r.message)
        if (r?.ok) {
          setLines(r.lines ?? [])
          setTotal(r.total ?? 0)
        }
      }
      // A real device: the whole hour's file is copied each time.
      timer = setTimeout(() => void read(), t.kind === 'sim' ? 3000 : 15_000)
    }
    void read()
    return () => {
      off = true
      clearTimeout(timer)
    }
  }, [t, start, held])
  const shown = (lines ?? []).filter((l) => (!bad || /\b(ERROR|WARN)\b|panicked/.test(l)) && (!find.trim() || l.toLowerCase().includes(find.trim().toLowerCase())))
  useEffect(() => {
    if (!held && box.current) box.current.scrollTop = box.current.scrollHeight
  }, [shown.length, held])
  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-accent/50 px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <b className="text-accent-ink">{held ? '❚❚ Tạm dừng' : '● Đang đọc log'}</b>
        {targets.length > 1 ? (
          <select className={INPUT + ' !w-auto !py-0.5 text-[12px]'} value={t.bundleId} onChange={(e) => onPick(e.target.value)} aria-label="App đọc log">
            {targets.map((x) => (
              <option key={x.bundleId}>{x.bundleId}</option>
            ))}
          </select>
        ) : (
          <span className="text-ink-2">{t.bundleId}</span>
        )}
        <span className="text-ink-3">
          {t.name} · từ {new Date(start * 1000).toLocaleTimeString('vi-VN')} · {total} dòng{lines && total > lines.length ? ` (hiện ${lines.length} dòng cuối)` : ''}
        </span>
        <span className="ml-auto flex items-center gap-1.5">
          <button type="button" className={BTN_GHOST + ' !py-0.5 text-[12px]'} onClick={() => setHeld((x) => !x)}>
            {held ? 'Đọc tiếp' : 'Tạm dừng'}
          </button>
          <button type="button" className={BTN + ' !py-0.5 text-[12px]'} onClick={onStop}>
            Đóng log
          </button>
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <input className={INPUT + ' max-w-[320px] !py-0.5 text-[12px]'} value={find} onChange={(e) => setFind(e.target.value)} placeholder="Lọc theo chữ, vd: refresh" aria-label="Lọc log" />
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={bad} onChange={(e) => setBad(e.target.checked)} />
          Chỉ ERROR / WARN
        </label>
      </div>
      {err && <div className="text-crit">{err}</div>}
      <pre ref={box} className="max-h-[360px] min-h-[80px] overflow-auto rounded bg-surface-2 p-2 font-mono text-[11px] leading-snug break-all whitespace-pre-wrap">
        {lines === null ? 'Đang lấy log từ máy…' : shown.length ? shown.join('\n') : lines.length ? 'Không có dòng nào khớp bộ lọc.' : 'Chưa có dòng log nào từ lúc bắt đầu. Dùng app trên máy, log sẽ hiện ở đây.'}
      </pre>
    </div>
  )
}

/**
 * Build the task's iOS app (its worktree as it is — with the local SDK if one
 * is embedded) and open it on a simulator the user picks (any iPhone / iPad
 * simulator on this Mac) or a connected iPhone / iPad.
 */
export function RunApp({ taskId, repoId, worktreeName }: { taskId: number; repoId: string; worktreeName: string }) {
  const [busyAsk, setBusyAsk] = useState(false)
  const [dests, setDests] = useState<RunDest[] | null>(null)
  const [xcode, setXcode] = useState('')
  const [sdk, setSdk] = useState<EmbeddedSdk | null>(null)
  const [schemes, setSchemes] = useState<string[] | null>(null)
  const [dest, setDest] = useState('')
  const [scheme, setScheme] = useState('')
  const [run, setRun] = useState<AppRunView | null>(null)
  const [msg, setMsg] = useState('')
  const [showLog, setShowLog] = useState(false)
  const [live, setLive] = useState<{ targets: LogOf[]; start: number } | null>(null)
  const [busy, start] = useTransition()

  const scannedAt = useRef(0)
  const scan = useCallback(() => {
    scannedAt.current = Date.now()
    void runDestinationsAction(repoId, taskId).then((r) => {
      const ds = r.dests ?? []
      setSdk(r.sdk ?? null)
      setDests(ds)
      setXcode(r.xcode ?? '')
      const saved = read(KEY_DEST)
      setDest((cur) => (ds.some((d) => d.id === cur && d.usable) ? cur : ds.some((d) => d.id === saved && d.usable) ? saved : (ds.find((d) => d.usable && d.on) ?? ds.find((d) => d.usable))?.id ?? ''))
    })
  }, [repoId, taskId])
  const poll = useCallback(async (withSchemes = false) => {
    const r = await appRunAction(taskId, withSchemes)
    setRun(r.run ?? null)
    if (withSchemes) {
      setSchemes(r.schemes ?? [])
      if (!r.ok) setMsg(r.message)
      const saved = read(keyScheme(repoId))
      setScheme((cur) => cur || ((r.schemes ?? []).includes(saved) ? saved : (r.schemes ?? [])[0] ?? ''))
    }
    return r.run ?? null
  }, [taskId, repoId])
  useEffect(() => {
    scan()
    void poll(true)
  }, [scan, poll])
  // An iPhone plugged in (or a simulator started) after the page opened: looked for again on coming back to the page
  // and on reaching for the list. This Mac's own tools only, at most every 5 s.
  const rescan = useCallback(() => {
    if (document.visibilityState === 'visible' && Date.now() - scannedAt.current > 5000) scan()
  }, [scan])
  useEffect(() => {
    window.addEventListener('focus', rescan)
    document.addEventListener('visibilitychange', rescan)
    return () => {
      window.removeEventListener('focus', rescan)
      document.removeEventListener('visibilitychange', rescan)
    }
  }, [rescan])
  // While building: follow the job; when the app opened, the log box defaults to it.
  useEffect(() => {
    if (run?.state !== 'running') return
    const id = setInterval(() => {
      void poll().then((v) => {
        if (v && v.state !== 'running' && v.state === 'ok' && v.bundleId) write('coding.logTarget', `${v.dest.kind}|${v.dest.id}|${v.bundleId}`)
      })
    }, 3000)
    return () => clearInterval(id)
  }, [run?.state, poll])
  // The app opened on a simulator: follow whether it is still up (closed / crashed → the Stop button goes away).
  useEffect(() => {
    if (run?.state !== 'ok' || run.appAlive !== true) return
    const id = setInterval(() => void poll(), 5000)
    return () => clearInterval(id)
  }, [run?.state, run?.appAlive, poll])

  const go = (force = false) =>
    start(async () => {
      write(KEY_DEST, dest)
      write(keyScheme(repoId), scheme)
      const r = await startAppRunAction(taskId, dest, scheme, force)
      setBusyAsk(!!r.busy)
      setMsg(r.ok || r.busy ? '' : r.message)
      await poll()
    })
  // Nothing is built: the app already on the device. `reopen`: closed and opened again (it takes a proxy only when it opens).
  const follow = (reopen: boolean) =>
    start(async () => {
      write(KEY_DEST, dest)
      const since = Math.floor(Date.now() / 1000)
      setMsg('')
      const r = await (reopen ? reopenAppAction(taskId, dest) : appLogTargetsAction(taskId, dest))
      if (!r.ok || !r.targets) return setMsg(r.message)
      setLive({ targets: r.targets, start: since })
      if (reopen) await poll()
    })
  const openXcode = () =>
    start(async () => {
      setMsg('Đang chạy xcodegen rồi mở Xcode…')
      const r = await openAction(taskId, 'xcode')
      setMsg(r.message)
    })
  const stop = () =>
    start(async () => {
      const r = await stopAppRunAction(taskId)
      setMsg(r.message)
      await poll()
    })

  const pick = dests?.find((d) => d.id === dest)
  const groups: Array<[string, RunDest[]]> = dests
    ? [
        ['Máy thật', dests.filter((d) => d.kind === 'device')],
        ...[...new Set(dests.filter((d) => d.kind === 'sim').map((d) => d.os))].map((os) => [`Simulator · iOS ${os}`, dests.filter((d) => d.kind === 'sim' && d.os === os)] as [string, RunDest[]]),
      ].filter(([, l]) => l.length > 0) as Array<[string, RunDest[]]>
    : []
  const running = run?.state === 'running'
  const appUp = run?.state === 'ok' && run.appAlive !== false
  return (
    <section aria-label="Chạy app trên máy" className="flex flex-col gap-2 rounded-md border border-line bg-surface-2/40 px-3 py-2 text-[12.5px]">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">Chạy app trên máy</span>
        <Help
          align="left"
          text={`Build app trong worktree của task (đúng code nhánh, kèm SDK local nếu đang nhúng) bằng ${xcode || 'Xcode của repo'}, cài và mở trên máy chọn. Chọn được mọi simulator iOS trên máy Mac (iPhone, iPad — tạo thêm trong Xcode › Window › Devices and Simulators rồi bấm «Tìm lại máy») và iPhone / iPad thật đang cắm cáp hoặc cùng mạng. Simulator có iOS mới hơn Xcode của repo không chạy được nên bị khoá. Máy thật cần đã tin cậy Mac, bật Developer Mode, và project ký được (team / profile) — lỗi ký sẽ hiện trong log. App mở xong thì khung «Log khi test» chọn sẵn máy / app này. App đã cài rồi thì không cần build lại: «Mở lại app & đọc log» tắt rồi mở lại bản đang có, «Chỉ đọc log» không đụng tới app. Hai nút này dùng được cả khi proxy đang bật làm build lỗi.`}
        />
        <button type="button" className="ml-auto text-[12px] text-ink-3 hover:text-ink" onClick={() => (setMsg(''), scan())} disabled={busy}>
          Tìm lại máy
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <select value={dest} onPointerEnter={rescan} onFocus={rescan} onChange={(e) => setDest(e.target.value)} className={INPUT + ' max-w-[420px] text-[12.5px]'} aria-label="Máy chạy app" disabled={!dests || running}>
          {!dests && <option>Đang tìm máy…</option>}
          {dests && !dests.length && <option value="">Không thấy simulator / máy nào</option>}
          {groups.map(([label, list]) => (
            <optgroup key={label} label={label}>
              {list.map((d) => (
                <option key={d.id} value={d.id} disabled={!d.usable}>
                  {d.family === 'iPad' ? '▭ ' : ''}
                  {d.name}
                  {d.kind === 'device' && d.os ? ` · iOS ${d.os}` : ''}
                  {d.on ? (d.kind === 'sim' ? ' · đang bật' : ' · đang kết nối') : ''}
                  {d.note ? ` — ${d.note}` : ''}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <select value={scheme} onChange={(e) => setScheme(e.target.value)} className={INPUT + ' max-w-[240px] text-[12.5px]'} aria-label="Scheme" disabled={!schemes || running}>
          {!schemes && <option>Đang đọc scheme…</option>}
          {schemes?.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        {running ? (
          <button type="button" className={BTN + ' !py-0.5 text-[12px]'} onClick={stop} disabled={busy} title="Dừng build / cài app đang chạy">
            ■ Dừng build
          </button>
        ) : (
          <>
            <button type="button" className={BTN_PRI + ' !py-0.5 text-[12px]'} onClick={() => go()} disabled={busy || !pick?.usable || !scheme} title={appUp ? 'Build lại, cài và mở lại app (app đang chạy sẽ bị tắt trước — như Run của Xcode)' : undefined}>
              {appUp ? '▶ Build & chạy lại' : pick?.kind === 'device' ? '▶ Build & chạy trên máy thật' : '▶ Build & chạy'}
            </button>
            <button type="button" className={BTN + ' !py-0.5 text-[12px]'} onClick={() => follow(true)} disabled={busy || !pick?.usable} title="Tắt rồi mở lại bản app đang có trên máy và đọc log của nó. Không build, không cài lại.">
              ↻ Mở lại app & đọc log
            </button>
            <button type="button" className={BTN + ' !py-0.5 text-[12px]'} onClick={() => follow(false)} disabled={busy || !pick?.usable} title="Đọc log của app đang chạy trên máy từ lúc này. Không đụng tới app.">
              Chỉ đọc log
            </button>
            {appUp && (
              <button type="button" className={BTN + ' !py-0.5 text-[12px]'} onClick={stop} disabled={busy} title={`Tắt app ${run?.bundleId} trên ${run?.dest.name} (như Stop của Xcode)`}>
                ■ Dừng app
              </button>
            )}
          </>
        )}
        <span className="inline-flex items-center gap-2 whitespace-nowrap text-ink-3">
          hoặc
          <button type="button" className={BTN + ' !py-0.5 text-[12px]'} onClick={openXcode} disabled={busy || running} title={running ? 'Đang build ở đây — đợi xong rồi mở Xcode' : 'Mở project của task bằng đúng bản Xcode của repo, rồi tự chọn scheme, máy và Run (⌘R)'}>
            Mở trong Xcode
          </button>
        </span>
      </div>
      {sdk && (
        <div className={'rounded-md border px-3 py-1.5 ' + (sdk.target === 'both' ? 'border-line text-ink-2' : 'border-warn/50 bg-warn-soft/40 text-ink')}>
          {sdk.target === 'sim' ? (
            <>
              <b className="text-warn">⚠ SDK local của {sdk.label} chỉ build cho simulator</b> — app này chỉ build / test được trên máy ảo; máy thật bị khoá trong danh sách.{' '}
            </>
          ) : sdk.target === 'device' ? (
            <>
              <b className="text-warn">⚠ SDK local của {sdk.label} chỉ build cho máy thật</b> — simulator bị khoá trong danh sách.{' '}
            </>
          ) : sdk.target === 'both' ? (
            <>Đang dùng SDK local của {sdk.label} (build cho cả máy thật và simulator). </>
          ) : (
            <>
              <b className="text-warn">⚠ Không rõ bản build SDK local của {sdk.label}</b> (chưa build hoặc lần build gần nhất lỗi) — app có thể không build được.{' '}
            </>
          )}
          {sdk.target !== 'both' && (
            <Link href={`/m/coding/t/${sdk.sdkTaskId}?tab=test`} className="text-accent-ink hover:underline">
              Build lại SDK «iPhone thật + simulator» ở {sdk.label} →
            </Link>
          )}
        </div>
      )}
      {pick?.note && pick.usable && <div className="text-warn">{pick.note}</div>}
      <BusyNote own={worktreeName} />
      {busyAsk && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-ink-2">Chưa build vì đang có build khác (xem khung vàng).</span>
          <button type="button" className={BTN + ' !py-0.5 text-[12px]'} disabled={busy} onClick={() => go(true)}>
            Vẫn chạy
          </button>
          <button type="button" className="text-[12px] text-ink-3 hover:text-ink" onClick={() => setBusyAsk(false)}>
            Thôi, chờ
          </button>
        </div>
      )}
      {run && (
        <div className="flex flex-wrap items-center gap-2">
          <span className={run.state === 'ok' ? 'text-good' : run.state === 'failed' || run.state === 'lost' ? 'text-crit' : 'text-ink-2'}>
            {run.state === 'running'
              ? `● ${run.step || 'Bắt đầu'}… (${run.scheme} → ${run.dest.name})`
              : run.state === 'ok'
                ? run.appAlive === false
                  ? `○ ${run.bundleId || run.scheme} đã tắt trên ${run.dest.name} (bị dừng / crash — crash thì xem log thiết bị)`
                  : `● ${run.bundleId || run.scheme} đang chạy trên ${run.dest.name}${run.appAlive === null ? ' (máy thật — không theo dõi được khi app tự tắt)' : ''}`
                : run.state === 'lost'
                  ? 'Lần chạy bị ngắt (máy Mac khởi động lại / tiến trình mất).'
                  : `✗ Lỗi ở bước «${run.step || 'Build'}» — ${run.dest.name}`}
          </span>
          <span className="text-ink-3">{new Date(run.startedAt * 1000).toLocaleTimeString('vi-VN')}</span>
          <button type="button" className={BTN_GHOST + ' !py-0.5 text-[12px]'} onClick={() => setShowLog((x) => !x)}>
            {showLog ? 'Ẩn log build' : 'Xem log build'}
          </button>
          {run.state === 'ok' && run.step !== STEP_OK && <span className="text-warn">Không thấy bước mở app — xem log.</span>}
        </div>
      )}
      {showLog && run && <pre className="max-h-[320px] overflow-auto rounded bg-surface-2 p-2 font-mono text-[11.5px] whitespace-pre-wrap">{run.log || '(chưa có log)'}</pre>}
      {msg && <div className="text-ink-2">{msg}</div>}
      {live && (
        <LiveLog
          key={`${live.targets[0]!.id}|${live.targets[0]!.bundleId}|${live.start}`}
          targets={live.targets}
          start={live.start}
          onPick={(b) => setLive((x) => x && { ...x, targets: [...x.targets].sort((p, n) => Number(n.bundleId === b) - Number(p.bundleId === b)) })}
          onStop={() => setLive(null)}
        />
      )}
    </section>
  )
}
