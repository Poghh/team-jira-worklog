'use client'

import { LoadingPanel } from '@/app/skeleton'
import { useCallback, useEffect, useRef, useState, useTransition } from 'react'

import type { SdkJobKind, SdkJobView, SdkLocalView } from '@/lib/modules/coding/sdk-local'

import { BTN, BTN_GHOST, BTN_PRI, CARD, CopyButton } from '../../../code-review/ui'
import { sdkCleanAction, sdkJobAction, sdkLocalAction } from '../../actions'
import { ConfirmDialog } from '../../confirm'
import { BusyNote } from '../../busy-view'
import { Help } from '../../help'

const gb = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.round(n / 1024 ** 2)} MB`)
const clock = (s: number) => (s ? new Date(s * 1000).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) : '')
const took = (j: SdkJobView) => {
  const sec = (j.endedAt || Math.floor(Date.now() / 1000)) - j.startedAt
  return sec >= 60 ? `${Math.floor(sec / 60)} phút ${sec % 60}s` : `${sec}s`
}

/**
 * The Rust SDK worktree, worked by the app (no agent): tests with their log,
 * the iOS XCFramework built locally for iOS Lite, and clearing the build
 * output. Renders nothing for a worktree that is not the Rust SDK.
 */
export function SdkLocalPanel({ taskId, agentRunning, casesWait = 0, onView }: { taskId: number; agentRunning: boolean; /** Auto cases waiting on a test run here: the full run is then the main button. */ casesWait?: number; onView?: (v: SdkLocalView) => void }) {
  const [v, setV] = useState<SdkLocalView | null>(null)
  const [msg, setMsg] = useState('')
  /** A run held because another build is going: the user may still start it. */
  const [busyAsk, setBusyAsk] = useState<SdkJobKind | null>(null)
  const [open, setOpen] = useState<SdkJobKind | null>(null)
  const [clean, setClean] = useState<'' | 'light' | 'all'>('')
  /** Run the trybuild tests too (off: they fail on a rustc / OS other than CI's, not on the code). */
  const [withTb, setWithTb] = useState(false)
  /** What the local build is for: the simulator only (one slice, faster), a real iPhone, or both. Remembered. */
  const [target, setTarget] = useState<'sim' | 'device' | 'both'>('sim')
  useEffect(() => {
    const x = localStorage.getItem('coding.sdkTarget')
    if (x === 'sim' || x === 'device' || x === 'both') setTarget(x)
  }, [])
  const pickTarget = (x: 'sim' | 'device' | 'both') => {
    setTarget(x)
    try {
      localStorage.setItem('coding.sdkTarget', x)
    } catch {}
  }
  const [busy, start] = useTransition()
  /** Said in the section a job belongs to: it started, or it just ended (a fast incremental build is over in seconds). */
  const [notice, setNotice] = useState<{ kind: SdkJobKind; text: string; tone: 'run' | 'good' | 'crit' } | null>(null)
  const load = useCallback(async (sizes = false) => {
    const r = await sdkLocalAction(taskId, sizes)
    if (r.view) {
      setV((old) => {
        for (const k of ['test', 'testAll', 'build'] as const) {
          const was = old?.jobs[k]
          const now = r.view!.jobs[k]
          if (was?.state === 'running' && now && now.state !== 'running' && now.startedAt === was.startedAt) {
            const ok = now.state === 'ok'
            setNotice({ kind: k, tone: ok ? 'good' : 'crit', text: `${ok ? '✓' : '✗'} ${JOB_TITLE[k]} vừa ${ok ? 'xong' : 'dừng / lỗi'} lúc ${clock(now.endedAt)} — mất ${took(now)}` })
          }
        }
        return sizes || !old ? r.view! : { ...r.view!, sizes: old.sizes }
      })
    } else setMsg(r.message)
  }, [taskId])
  useEffect(() => {
    void load(true)
  }, [load])
  useEffect(() => {
    if (v) onView?.(v)
  }, [v, onView])
  const anyRunning = !!v && Object.values(v.jobs).some((j) => j?.state === 'running')
  const wasRunning = useRef(false)
  useEffect(() => {
    if (!anyRunning) {
      // A job just ended: sizes changed (build output grew).
      if (wasRunning.current) void load(true)
      wasRunning.current = false
      return
    }
    wasRunning.current = true
    const id = setInterval(() => void load(), 3000)
    return () => clearInterval(id)
  }, [anyRunning, load])

  if (!v) return <LoadingPanel title="SDK local — test, build cho iOS" lines={4} note="Đang đọc trạng thái test / build SDK…" />
  if (!v.supported) return null
  const act = (fn: () => Promise<{ ok: boolean; message: string }>, sizes = false) =>
    start(async () => {
      const r = await fn()
      setMsg(r.ok ? r.message : r.message)
      await load(sizes)
    })
  const run = (kind: SdkJobKind, force = false) => {
    setOpen(kind)
    setNotice({ kind, tone: 'run', text: `Đã bấm ${JOB_TITLE[kind]} lúc ${clock(Math.floor(Date.now() / 1000))} — đang chạy…` })
    act(async () => {
      const r = await sdkJobAction(taskId, kind, false, kind !== 'build' && withTb, target, force)
      if (r.busy) setBusyAsk(kind)
      if (!r.ok) setNotice({ kind, tone: 'crit', text: r.message })
      return { ok: r.ok, message: r.ok ? '' : r.message }
    })
  }
  const noticeFor = (kinds: SdkJobKind[]) =>
    notice && kinds.includes(notice.kind) ? (
      <div
        className={
          'flex items-center gap-2 rounded-md px-2.5 py-1.5 text-[12.5px] font-medium ' +
          (notice.tone === 'good' ? 'bg-good-soft text-good' : notice.tone === 'crit' ? 'bg-crit-soft text-crit' : 'bg-accent-soft text-accent-ink')
        }
      >
        {notice.tone === 'run' && <span className="size-1.5 animate-pulse rounded-full bg-accent" />}
        <span className="min-w-0 flex-1">{notice.text}</span>
        <button type="button" className="text-[12px] opacity-70 hover:opacity-100" onClick={() => setNotice(null)} aria-label="Ẩn thông báo">
          ✕
        </button>
      </div>
    ) : null
  const total = v.sizes.reduce((a, s) => a + s.bytes, 0)
  const block = agentRunning ? 'Agent đang làm trong worktree này' : anyRunning ? 'Đang có lần chạy khác' : ''
  const yml = `  MatrixRustSDK:\n    path: ${v.packagePath}`

  return (
    <section aria-labelledby="sdk-h" className={CARD + ' flex flex-col gap-3'}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="sdk-h" className="text-[14px] font-semibold">
          SDK local — test, build cho iOS, dọn
        </h2>
        <span className="text-[12px] text-ink-3">app tự chạy trong worktree, không tốn token agent</span>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
        <span className="text-ink-3">Worktree</span>
        <span className="min-w-0 truncate font-mono text-[12px]">{v.worktree}</span>
        <CopyButton text={v.worktree} />
      </div>
      <BusyNote own={v.worktree.split('/').pop()} />
      {busyAsk && (
        <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
          <span className="text-ink-2">Chưa chạy {JOB_TITLE[busyAsk]} vì đang có build khác.</span>
          <button type="button" className={BTN + ' !py-0.5 text-[12px]'} onClick={() => { const k = busyAsk; setBusyAsk(null); run(k, true) }}>
            Vẫn chạy
          </button>
          <button type="button" className="text-[12px] text-ink-3 hover:text-ink" onClick={() => setBusyAsk(null)}>
            Thôi, chờ
          </button>
        </div>
      )}

      {/* 1 · tests */}
      <div id="step-sdk-test" className="scroll-mt-24 flex flex-col gap-2 rounded-md border border-line p-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[13px] font-medium">1 · Unit test</span>
          <Help align="left" text="Chạy cargo test ngay trong worktree của task — app tự chạy, không tốn token agent. Có log đầy đủ, kết quả tách theo crate, và báo khi code đã sửa sau lần chạy." />
          <span className="min-w-0 flex-1 truncate text-[12px] text-ink-3" title={v.crates.map((c) => `${c.workspace}: ${c.name}`).join('\n')}>
            Crate nhánh này đổi: {v.crates.map((c) => c.name).join(', ') || '—'}
          </span>
          <button type="button" className={casesWait ? BTN : BTN_PRI} disabled={busy || !!block || !v.crates.length} title={block || 'cargo test riêng các crate nhánh đã đổi (nhanh)'} onClick={() => run('test')}>
            Test crate đã đổi
          </button>
          <Help align="right" text="Chỉ test các crate mà nhánh này sửa (so với nhánh feature). Nhanh — thường 1–3 phút. Dùng hằng ngày sau mỗi lượt agent code." />
          <button type="button" className={casesWait ? BTN_PRI : BTN} disabled={busy || !!block} title={block || 'cargo test toàn workspace matrix-rust-sdk (như agent chạy) + các crate ruma đã đổi — lâu'} onClick={() => run('testAll')}>
            Test toàn bộ{casesWait > 0 && ` · ${casesWait} case đang chờ`}
          </button>
          <Help align="right" text="Test cả workspace matrix-rust-sdk (giống lệnh agent chạy) cộng các crate ruma đã đổi. Lâu hơn nhiều (10–30 phút) — dùng trước khi duyệt commit / tạo PR để chắc không làm hỏng chỗ khác." />
        </div>
        {v.trybuild.length > 0 && (
          <div className="flex items-center gap-2 text-[12px] text-ink-3">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={withTb} onChange={(e) => setWithTb(e.target.checked)} />
              Chạy cả {v.trybuild.length} test trybuild (mặc định bỏ qua)
            </label>
            <Help
              align="left"
              text={`Test trybuild so nguyên văn thông báo lỗi của trình biên dịch với bản mẫu, nên lệch khi phiên bản Rust / hệ điều hành trên máy khác CI — không phải do code. Mặc định bỏ qua; CI vẫn chạy chúng. Gồm: ${v.trybuild.join(', ')}.`}
            />
          </div>
        )}
        {v.busyPorts.length > 0 && (
          <div className="flex items-start gap-2 text-[12px] text-warn">
            <span className="min-w-0 flex-1">
              Lần chạy tới sẽ bỏ qua {v.busyPorts.length} test vì cổng nó cần đang bận:{' '}
              {v.busyPorts.map((b) => (
                <span key={b.test} className="mr-2 inline-block">
                  <span className="font-mono">{b.test.split('::').pop()}</span> — cổng {b.port} ({b.by})
                </span>
              ))}
            </span>
            <Help
              align="right"
              text="Vài test của SDK ghi cứng số cổng (vd 3000) ngay trong code gốc, nên cổng đó bị chương trình khác chiếm là test lỗi dù code đúng. App kiểm tra trước mỗi lần chạy và chỉ bỏ qua đúng test có cổng đang bận. Muốn chạy cả test đó: tắt chương trình đang giữ cổng (app không tự tắt chương trình của bạn) rồi chạy lại."
            />
          </div>
        )}
        {noticeFor(['test', 'testAll'])}
        {(['test', 'testAll'] as const).map((k) => v.jobs[k] && <JobRow key={k} job={v.jobs[k]!} open={open === k} onToggle={() => setOpen(open === k ? null : k)} onStop={() => act(() => sdkJobAction(taskId, k, true))} onRerun={block ? undefined : () => run(k)} codeChangedAt={v.codeChangedAt} busyNow={v.busyPorts.map((b) => b.test)} coveredBy={k === 'test' && fullCovers(v.jobs.testAll, v.jobs.test!, v.codeChangedAt) ? v.jobs.testAll : undefined} />)}
      </div>

      {/* 2 · local build for iOS */}
      <div className="flex flex-col gap-2 rounded-md border border-line p-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[13px] font-medium">2 · Build SDK local cho iOS</span>
          <Help align="left" text="Build MatrixSDKFFI.xcframework + Swift bindings từ code của nhánh, để gắn vào iOS Lite và thử trên app thật trước khi release gói SDK. Build xong hiện đường dẫn package và đoạn project.yml để copy." />
          <span className="min-w-0 flex-1 truncate text-[12px] text-ink-3">xtask swift build-framework · dev · iOS 17.5 — nên test pass trước</span>
          <div role="radiogroup" aria-label="Build cho" className="flex overflow-hidden rounded-md border border-line text-[12px]">
            {(
              [
                ['sim', 'Simulator', 'Chỉ aarch64-apple-ios-sim — nhanh nhất, chạy trên simulator (Mac Apple Silicon)'],
                ['device', 'iPhone thật', 'Chỉ aarch64-apple-ios — cài lên máy thật'],
                ['both', 'Cả hai', 'Cả simulator và iPhone thật — lâu gần gấp đôi'],
              ] as const
            ).map(([id, label, tip]) => (
              <button key={id} type="button" role="radio" aria-checked={target === id} title={tip} onClick={() => pickTarget(id)} className={'px-2.5 py-1 ' + (target === id ? 'bg-accent-soft font-medium text-accent-ink' : 'text-ink-2 hover:bg-surface-2')}>
                {label}
              </button>
            ))}
          </div>
          <Help align="right" text="Simulator: chỉ build cho simulator trên Mac — nhanh nhất, đủ để thử trên simulator. iPhone thật: chỉ build cho máy thật. Cả hai: cả hai loại, lâu gần gấp đôi. Bản chỉ simulator thì không cài lên iPhone thật được." />
          <button type="button" className={BTN_PRI} disabled={busy || !!block} title={block || 'Build MatrixSDKFFI.xcframework + Swift bindings, tạo Package.swift ở thư mục matrix-rust-sdk'} onClick={() => run('build')}>
            {v.packageReady ? 'Build lại' : 'Build SDK local'}
          </button>
          <Help align="right" text="Chạy xtask swift build-framework (profile dev, iOS 17.5) trong worktree. Lần đầu lâu (10–20 phút), các lần sau chỉ biên dịch phần code đổi nên thường vài giây tới vài phút. Bản build mới thay bản cũ." />
        </div>
        {noticeFor(['build'])}
        {v.jobs.build && <JobRow job={v.jobs.build} open={open === 'build'} onToggle={() => setOpen(open === 'build' ? null : 'build')} onStop={() => act(() => sdkJobAction(taskId, 'build', true))} onRerun={block ? undefined : () => run('build')} codeChangedAt={v.codeChangedAt} />}
        {v.packageReady ? (
          <div className="flex flex-col gap-1.5 rounded-md bg-good-soft/40 px-3 py-2 text-[12.5px]">
            {v.jobs.build && v.codeChangedAt > v.jobs.build.startedAt && (
              <div className="text-warn">⚠ Bản build này có trước lần sửa code lúc {clock(v.codeChangedAt)} — bấm «Build lại» để iOS Lite chạy đúng code mới.</div>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <span>Package SDK local:</span>
              <span className="font-mono text-[12px]">{v.packagePath}</span>
              <CopyButton text={v.packagePath} />
            </div>
            <div className="text-ink-2">
              Gắn vào iOS Lite (tự làm): trong <span className="font-mono">project.yml</span>, mục <span className="font-mono">packages → MatrixRustSDK</span>, thay <span className="font-mono">url</span> + <span className="font-mono">exactVersion</span> bằng <span className="font-mono">path</span> rồi chạy <span className="font-mono">xcodegen</span>. Hoặc kéo thư mục trên vào project trong Xcode (package local cùng tên sẽ thay bản trên GitHub). Nhớ trả lại <span className="font-mono">url</span> trước khi commit iOS Lite.
            </div>
            <div className="flex items-start gap-2">
              <pre className="min-w-0 flex-1 overflow-x-auto rounded bg-surface-2 px-2 py-1 font-mono text-[11.5px]">{yml}</pre>
              <CopyButton text={yml} />
            </div>
          </div>
        ) : (
          <span className="text-[12px] text-ink-3">Chưa có bản build — build xong sẽ hiện đường dẫn để gắn vào iOS Lite.</span>
        )}
      </div>

      {/* 3 · disk */}
      <div className="flex flex-col gap-2 rounded-md border border-line p-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[13px] font-medium">3 · Dung lượng build</span>
          <Help align="left" text="Thư mục build của Rust (target/) phình rất nhanh — vài chục GB mỗi worktree — và cargo không tự dọn. Chỉ xoá đồ cargo / xtask sinh ra, không đụng code hay git." />
          <span className="min-w-0 flex-1 truncate text-[12px] text-ink-3">
            {v.sizes.length ? `${gb(total)} — ` + v.sizes.filter((s) => s.bytes).map((s) => `${s.rel} ${gb(s.bytes)}`).join(' · ') : 'Đang đo…'}
          </span>
          <button type="button" className={BTN_GHOST + ' text-[12px]'} disabled={busy} onClick={() => act(async () => ({ ok: true, message: '' }), true)}>
            Đo lại
          </button>
          <button type="button" className={BTN} disabled={busy || !!block} title={block || 'Xoá cache incremental + framework đã build; giữ deps đã biên dịch nên lần sau vẫn nhanh'} onClick={() => setClean('light')}>
            Dọn nhẹ
          </button>
          <Help align="right" text="Xoá cache tăng dần (incremental) của cargo và bản framework đã build — phần to nhất nhưng ít giá trị. Giữ thư viện phụ thuộc đã biên dịch nên lần test / build sau vẫn nhanh. Dùng thường xuyên khi task còn đang làm." />
          <button type="button" className={BTN + ' border-crit/50 text-crit'} disabled={busy || !!block} title={block || 'Xoá hết thư mục build (target/, framework) — lần test / build sau biên dịch lại từ đầu'} onClick={() => setClean('all')}>
            Xoá hết build
          </button>
          <Help align="right" text="Xoá toàn bộ target/ của matrix-rust-sdk và ruma cùng framework. Giải phóng tối đa, nhưng lần test / build sau biên dịch lại từ đầu (20–40 phút). Dùng khi task đã xong / đã merge hoặc máy rất cần chỗ." />
        </div>
      </div>
      {msg && <span className="text-[12.5px] text-ink-2">{msg}</span>}

      {clean && (
        <ConfirmDialog
          title={clean === 'all' ? 'Xoá hết thư mục build?' : 'Dọn nhẹ thư mục build?'}
          intro="Chỉ xoá đồ cargo / xtask sinh ra, không đụng code hay git. Bản SDK local đang gắn vào iOS Lite (nếu có) sẽ mất — build lại khi cần."
          rows={(clean === 'all'
            ? ['matrix-rust-sdk/target', 'ruma/target', 'matrix-rust-sdk/bindings/apple/generated', 'matrix-rust-sdk/bindings/apple/.build', 'matrix-rust-sdk/Package.swift']
            : ['matrix-rust-sdk/target/debug/incremental', 'matrix-rust-sdk/target/aarch64-apple-ios*/debug/incremental', 'ruma/target/debug/incremental', 'matrix-rust-sdk/bindings/apple/generated', 'matrix-rust-sdk/Package.swift']
          ).map((p, i) => ({ label: i ? '' : 'Xoá', value: p, mono: true }))}
          notes={clean === 'all' ? ['Lần test / build sau biên dịch lại từ đầu (lâu, có thể 20–40 phút).'] : ['Giữ deps đã biên dịch — lần sau vẫn nhanh.']}
          busy={busy}
          onClose={() => setClean('')}
          actions={[
            { label: 'Huỷ', onClick: () => setClean('') },
            {
              label: clean === 'all' ? 'Xoá hết build' : 'Dọn nhẹ',
              primary: true,
              onClick: () => {
                const level = clean
                setClean('')
                act(() => sdkCleanAction(taskId, level as 'light' | 'all'), true)
              },
            },
          ]}
        />
      )}
    </section>
  )
}

const JOB_TITLE: Record<SdkJobKind, string> = { test: 'Test crate đã đổi', testAll: 'Test toàn bộ', build: 'Build SDK local' }

const ago = (sec: number) => {
  const d = Math.floor(Date.now() / 1000) - sec
  return d < 60 ? 'vài giây trước' : d < 3600 ? `${Math.floor(d / 60)} phút trước` : d < 86400 ? `${Math.floor(d / 3600)} giờ trước` : `${Math.floor(d / 86400)} ngày trước`
}

const TRYBUILD_NOTE = 'Test trybuild: so nguyên văn thông báo lỗi của trình biên dịch với bản mẫu — khác phiên bản Rust (rustc trên máy ≠ bản CI dùng) hoặc macOS ≠ Linux là lệch, thường không do code nhánh. Xem log (EXPECTED vs ACTUAL); xác nhận bằng ./scripts/ci-local.sh hoặc gắn label CI.'

/** A later full run that passed on the current code: it covers the changed-crates run, nothing to rerun there. */
function fullCovers(full: SdkJobView | undefined, crates: SdkJobView, codeChangedAt: number): boolean {
  return !!full && full.state === 'ok' && !!full.tests && full.tests.failed === 0 && full.startedAt > crates.startedAt && codeChangedAt <= full.startedAt
}

function JobRow({ job: j, open, onToggle, onStop, onRerun, codeChangedAt = 0, busyNow = [], coveredBy }: { job: SdkJobView; open: boolean; onToggle: () => void; onStop: () => void; onRerun?: () => void; codeChangedAt?: number; busyNow?: string[]; /** A newer full run that passed on the current code. */ coveredBy?: SdkJobView }) {
  const box = useRef<HTMLPreElement>(null)
  useEffect(() => {
    if (open && j.state === 'running' && box.current) box.current.scrollTop = box.current.scrollHeight
  }, [open, j.log, j.state])
  const t = j.tests
  const stale = j.state !== 'running' && codeChangedAt > j.startedAt && !coveredBy
  // The verdict in words: passed or not, and why — not just counts.
  const verdict: { text: string; cls: string } =
    j.state === 'running'
      ? { text: t ? `Đang chạy… đã xong ${t.passed + t.failed} test${t.failed ? `, ${t.failed} lỗi` : ''}` : 'Đang chạy…', cls: 'border-accent/40 bg-accent-soft/50' }
      : j.kind === 'build'
        ? j.state === 'ok'
          ? { text: '✓ Build xong', cls: 'border-good/40 bg-good-soft/50' }
          : { text: j.state === 'lost' ? '? Mất dấu lần build này (server / máy khởi động lại)' : '✗ Build lỗi hoặc bị dừng — xem log', cls: 'border-crit/40 bg-crit-soft/50' }
        : t && t.failed === 0 && j.state === 'ok'
          ? j.skipped.some((x) => x.reason === 'port')
            ? { text: `✓ ${t.passed} test pass — nhưng ${j.skipped.length} test chưa chạy (xem dưới)`, cls: 'border-warn/50 bg-warn-soft/50' }
            : { text: `✓ Pass hết — ${t.passed} test${j.skipped.length ? ` · ${j.skipped.length} test trybuild không chạy` : ''}`, cls: 'border-good/40 bg-good-soft/50' }
          : t && t.failed > 0
            ? { text: `✗ Chưa pass — ${t.failed} test lỗi / ${t.passed + t.failed} test đã chạy`, cls: 'border-crit/40 bg-crit-soft/50' }
            : { text: j.state === 'lost' ? '? Mất dấu lần chạy này (server / máy khởi động lại)' : '✗ Không chạy được test (lỗi biên dịch hoặc bị dừng) — xem log', cls: 'border-crit/40 bg-crit-soft/50' }
  return (
    <div className={'flex flex-col gap-2 rounded-md border px-3 py-2 ' + verdict.cls}>
      <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
        <span className="font-medium">{verdict.text}</span>
        <span className="text-[11.5px] text-ink-3">
          · {JOB_TITLE[j.kind]} · bắt đầu {clock(j.startedAt)} ({ago(j.startedAt)}) · {j.state === 'running' ? `đã chạy ${took(j)}` : `mất ${took(j)}`}
        </span>
        {j.commit && (
          <span className="text-[11.5px] text-ink-3" title={j.commit.guessed ? 'Lần chạy cũ không ghi commit: đây là commit cuối của nhánh trước lúc chạy' : 'Commit của worktree lúc chạy'}>
            · trên commit <span className="font-mono text-ink-2">{j.commit.sha.slice(0, 9)}</span> «{j.commit.title}»{j.commit.dirty ? ' + thay đổi chưa commit' : ''}
            {j.commit.guessed ? ' (ước đoán)' : ''}
          </span>
        )}
        <span className="ml-auto" />
        {j.state === 'running' && (
          <button type="button" className={BTN_GHOST + ' text-[12px] text-crit'} onClick={onStop}>
            Dừng
          </button>
        )}
        <button type="button" className={BTN_GHOST + ' text-[12px]'} onClick={onToggle}>
          {open ? 'Ẩn log' : 'Xem log'}
        </button>
      </div>
      {j.kind !== 'build' && j.skipped.length > 0 && (
        <div className="flex flex-col gap-0.5 rounded bg-surface/60 px-2 py-1.5 text-[12px]">
          <span className="font-medium text-ink-2">Lần chạy này không chạy {j.skipped.length} test:</span>
          {j.skipped
            .filter((x) => x.reason === 'port')
            .map((x) => (
              <span key={x.test} className="text-warn">
                • <span className="font-mono">{x.test.split('::').pop()}</span> ({x.crate}) — lúc chạy cổng {x.port} đang bận ({x.by}).{' '}
                {busyNow.includes(x.test) ? (
                  `Cổng vẫn bận — tắt chương trình đó rồi bấm «${JOB_TITLE[j.kind]}» ở trên.`
                ) : (
                  <>
                    <b>Giờ cổng đã trống.</b>{' '}
                    {onRerun && (
                      <button type="button" className={BTN_PRI + ' !px-2 !py-0.5 text-[12px]'} onClick={onRerun}>
                        Chạy lại «{JOB_TITLE[j.kind]}»
                      </button>
                    )}
                  </>
                )}
              </span>
            ))}
          {j.skipped.some((x) => x.reason === 'trybuild') && (
            <span className="text-ink-3">
              • {j.skipped.filter((x) => x.reason === 'trybuild').length} test trybuild, mặc định bỏ qua (lệch theo bản Rust / OS, CI vẫn chạy):{' '}
              <span className="font-mono">{j.skipped.filter((x) => x.reason === 'trybuild').map((x) => `${x.crate} ${x.test}`).join(', ')}</span>
            </span>
          )}
        </div>
      )}
      {coveredBy && codeChangedAt > j.startedAt && <div className="text-[12px] text-ink-3">Lần chạy cũ — đã có «Test toàn bộ» lúc {clock(coveredBy.startedAt)} chạy trên code mới nhất và pass hết, không cần chạy lại.</div>}
      {stale && (
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-warn">
          <span>⚠ Code của nhánh đã sửa sau lần chạy này (lúc {clock(codeChangedAt)}) — kết quả có thể đã cũ.</span>
          {onRerun ? (
            <button type="button" className={BTN_PRI + ' !px-2 !py-0.5 text-[12px]'} onClick={onRerun}>
              {j.kind === 'build' ? 'Build lại' : `Chạy lại «${JOB_TITLE[j.kind]}»`}
            </button>
          ) : (
            <span>Bấm «{j.kind === 'build' ? 'Build lại' : JOB_TITLE[j.kind]}» ở trên.</span>
          )}
        </div>
      )}
      {t && t.crates.length > 0 && (
        <table className="w-full text-[12px]">
          <thead>
            <tr className="text-left text-[11px] text-ink-3">
              <th className="py-0.5 font-normal">Crate</th>
              <th className="w-16 py-0.5 text-right font-normal">Pass</th>
              <th className="w-16 py-0.5 text-right font-normal">Lỗi</th>
              <th className="w-24 py-0.5 text-right font-normal">
                Tắt sẵn <Help text="Test có #[ignore] trong code: người viết đã tắt sẵn (cần mạng, server thật, chạy lâu…). cargo không chạy chúng — không phải lỗi." />
              </th>
            </tr>
          </thead>
          <tbody>
            {t.crates.map((c) => (
              <tr key={c.crate} className="border-t border-line/60 align-top">
                <td className="py-1">
                  <span className="font-mono">{c.crate}</span> {c.failed ? <span className="text-crit">✗</span> : <span className="text-good">✓</span>}
                  {c.failures.map((f) => (
                    <div key={f} className="mt-0.5 pl-3">
                      <span className="font-mono text-crit">✗ {f}</span>
                      {/(^|::)ui$/.test(f) && <div className="text-[11.5px] text-ink-3">{TRYBUILD_NOTE}</div>}
                    </div>
                  ))}
                </td>
                <td className="py-1 text-right font-mono">{c.passed}</td>
                <td className={'py-1 text-right font-mono ' + (c.failed ? 'text-crit' : 'text-ink-3')}>{c.failed}</td>
                <td className="py-1 text-right font-mono text-ink-3">{c.ignored || ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <span className="truncate font-mono text-[11px] text-ink-3" title={j.command}>
        $ {j.command}
      </span>
      {open && (
        <pre ref={box} className="max-h-[420px] overflow-auto rounded-md bg-surface-2 p-2 font-mono text-[11.5px] leading-[1.45] whitespace-pre-wrap text-ink-2">
          {j.log || '(chưa có output)'}
        </pre>
      )}
    </div>
  )
}

