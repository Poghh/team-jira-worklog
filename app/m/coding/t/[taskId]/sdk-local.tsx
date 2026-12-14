'use client'

import { useCallback, useEffect, useRef, useState, useTransition } from 'react'

import type { SdkJobKind, SdkJobView, SdkLocalView } from '@/lib/modules/coding/sdk-local'

import { BTN, BTN_GHOST, BTN_PRI, CARD, CopyButton } from '../../../code-review/ui'
import { sdkCleanAction, sdkJobAction, sdkLocalAction } from '../../actions'
import { ConfirmDialog } from '../../confirm'

const gb = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.round(n / 1024 ** 2)} MB`)
const clock = (s: number) => (s ? new Date(s * 1000).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) : '')
const took = (j: SdkJobView) => {
  const sec = (j.endedAt || Math.floor(Date.now() / 1000)) - j.startedAt
  return sec >= 60 ? `${Math.floor(sec / 60)} phút ${sec % 60}s` : `${sec}s`
}

const STATE: Record<SdkJobView['state'], { text: string; cls: string }> = {
  none: { text: '', cls: '' },
  running: { text: 'Đang chạy', cls: 'bg-accent-soft text-accent-ink' },
  ok: { text: 'Xong', cls: 'bg-good-soft text-good' },
  failed: { text: 'Lỗi', cls: 'bg-crit-soft text-crit' },
  lost: { text: 'Mất dấu (server / máy khởi động lại?)', cls: 'bg-warn-soft text-warn' },
}

/**
 * The Rust SDK worktree, worked by the app (no agent): tests with their log,
 * the iOS XCFramework built locally for iOS Lite, and clearing the build
 * output. Renders nothing for a worktree that is not the Rust SDK.
 */
export function SdkLocalPanel({ taskId, agentRunning, onView }: { taskId: number; agentRunning: boolean; onView?: (v: SdkLocalView) => void }) {
  const [v, setV] = useState<SdkLocalView | null>(null)
  const [msg, setMsg] = useState('')
  const [open, setOpen] = useState<SdkJobKind | null>(null)
  const [clean, setClean] = useState<'' | 'light' | 'all'>('')
  const [busy, start] = useTransition()
  const load = useCallback(async (sizes = false) => {
    const r = await sdkLocalAction(taskId, sizes)
    if (r.view) setV((old) => (sizes || !old ? r.view! : { ...r.view!, sizes: old.sizes }))
    else setMsg(r.message)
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

  if (!v?.supported) return null
  const act = (fn: () => Promise<{ ok: boolean; message: string }>, sizes = false) =>
    start(async () => {
      const r = await fn()
      setMsg(r.ok ? r.message : r.message)
      await load(sizes)
    })
  const run = (kind: SdkJobKind) => {
    setOpen(kind)
    act(() => sdkJobAction(taskId, kind))
  }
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

      {/* 1 · tests */}
      <div className="flex flex-col gap-2 rounded-md border border-line p-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[13px] font-medium">1 · Unit test</span>
          <span className="min-w-0 flex-1 truncate text-[12px] text-ink-3" title={v.crates.map((c) => `${c.workspace}: ${c.name}`).join('\n')}>
            Crate nhánh này đổi: {v.crates.map((c) => c.name).join(', ') || '—'}
          </span>
          <button type="button" className={BTN_PRI} disabled={busy || !!block || !v.crates.length} title={block || 'cargo test riêng các crate nhánh đã đổi (nhanh)'} onClick={() => run('test')}>
            Test crate đã đổi
          </button>
          <button type="button" className={BTN} disabled={busy || !!block} title={block || 'cargo test toàn workspace matrix-rust-sdk (như agent chạy) + các crate ruma đã đổi — lâu'} onClick={() => run('testAll')}>
            Test toàn bộ
          </button>
        </div>
        {(['test', 'testAll'] as const).map((k) => v.jobs[k] && <JobRow key={k} job={v.jobs[k]!} open={open === k} onToggle={() => setOpen(open === k ? null : k)} onStop={() => act(() => sdkJobAction(taskId, k, true))} />)}
      </div>

      {/* 2 · local build for iOS */}
      <div className="flex flex-col gap-2 rounded-md border border-line p-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[13px] font-medium">2 · Build SDK local cho iOS</span>
          <span className="min-w-0 flex-1 truncate text-[12px] text-ink-3">xtask swift build-framework · iPhone + simulator (arm64) · dev · iOS 17.5 — nên test pass trước</span>
          <button type="button" className={BTN_PRI} disabled={busy || !!block} title={block || 'Build MatrixSDKFFI.xcframework + Swift bindings, tạo Package.swift ở thư mục matrix-rust-sdk'} onClick={() => run('build')}>
            {v.packageReady ? 'Build lại' : 'Build SDK local'}
          </button>
        </div>
        {v.jobs.build && <JobRow job={v.jobs.build} open={open === 'build'} onToggle={() => setOpen(open === 'build' ? null : 'build')} onStop={() => act(() => sdkJobAction(taskId, 'build', true))} />}
        {v.packageReady ? (
          <div className="flex flex-col gap-1.5 rounded-md bg-good-soft/40 px-3 py-2 text-[12.5px]">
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
          <span className="min-w-0 flex-1 truncate text-[12px] text-ink-3">
            {v.sizes.length ? `${gb(total)} — ` + v.sizes.filter((s) => s.bytes).map((s) => `${s.rel} ${gb(s.bytes)}`).join(' · ') : 'Đang đo…'}
          </span>
          <button type="button" className={BTN_GHOST + ' text-[12px]'} disabled={busy} onClick={() => act(async () => ({ ok: true, message: '' }), true)}>
            Đo lại
          </button>
          <button type="button" className={BTN} disabled={busy || !!block} title={block || 'Xoá cache incremental + framework đã build; giữ deps đã biên dịch nên lần sau vẫn nhanh'} onClick={() => setClean('light')}>
            Dọn nhẹ
          </button>
          <button type="button" className={BTN + ' border-crit/50 text-crit'} disabled={busy || !!block} title={block || 'Xoá hết thư mục build (target/, framework) — lần test / build sau biên dịch lại từ đầu'} onClick={() => setClean('all')}>
            Xoá hết build
          </button>
        </div>
      </div>
      {msg && <span className="text-[12.5px] text-ink-2">{msg}</span>}

      {clean && (
        <ConfirmDialog
          title={clean === 'all' ? 'Xoá hết thư mục build?' : 'Dọn nhẹ thư mục build?'}
          intro="Chỉ xoá đồ cargo / xtask sinh ra, không đụng code hay git. Bản SDK local đang gắn vào iOS Lite (nếu có) sẽ mất — build lại khi cần."
          rows={(clean === 'all'
            ? ['matrix-rust-sdk/target', 'ruma/target', 'matrix-rust-sdk/bindings/apple/generated', 'matrix-rust-sdk/bindings/apple/.build', 'matrix-rust-sdk/Package.swift']
            : ['matrix-rust-sdk/target/debug/incremental', 'ruma/target/debug/incremental', 'matrix-rust-sdk/bindings/apple/generated', 'matrix-rust-sdk/Package.swift']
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

function JobRow({ job: j, open, onToggle, onStop }: { job: SdkJobView; open: boolean; onToggle: () => void; onStop: () => void }) {
  const box = useRef<HTMLPreElement>(null)
  useEffect(() => {
    if (open && j.state === 'running' && box.current) box.current.scrollTop = box.current.scrollHeight
  }, [open, j.log, j.state])
  const s = STATE[j.state]
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
        <span className={'inline-flex items-center gap-1.5 rounded-full px-2 py-[1px] text-[12px] ' + s.cls}>
          {j.state === 'running' && <span className="size-1.5 animate-pulse rounded-full bg-accent" />}
          {s.text}
        </span>
        {j.tests && (
          <span className={'rounded-full px-2 py-[1px] text-[12px] ' + (j.tests.failed ? 'bg-crit-soft text-crit' : 'bg-good-soft text-good')}>
            {j.tests.passed} pass · {j.tests.failed} fail{j.tests.ignored ? ` · ${j.tests.ignored} bỏ qua` : ''}
          </span>
        )}
        <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-ink-3" title={j.command}>
          {j.command}
        </span>
        <span className="text-[11.5px] text-ink-3">
          {clock(j.startedAt)} · {took(j)}
        </span>
        {j.state === 'running' && (
          <button type="button" className={BTN_GHOST + ' text-[12px] text-crit'} onClick={onStop}>
            Dừng
          </button>
        )}
        <button type="button" className={BTN_GHOST + ' text-[12px]'} onClick={onToggle}>
          {open ? 'Ẩn log' : 'Xem log'}
        </button>
      </div>
      {j.tests && j.tests.failures.length > 0 && (
        <div className="flex flex-col gap-0.5 text-[12px]">
          {j.tests.failures.map((f) => (
            <span key={f} className="font-mono text-crit">
              ✗ {f}
              {/(^|::)ui$/.test(f) && <span className="ml-2 font-sans text-ink-3">test trybuild (so lỗi biên dịch với bản mẫu) — trên macOS hay lệch với CI Linux, xem log; xác nhận bằng ./scripts/ci-local.sh hoặc CI label</span>}
            </span>
          ))}
        </div>
      )}
      {open && (
        <pre ref={box} className="max-h-[420px] overflow-auto rounded-md bg-surface-2 p-2 font-mono text-[11.5px] leading-[1.45] whitespace-pre-wrap text-ink-2">
          {j.log || '(chưa có output)'}
        </pre>
      )}
    </div>
  )
}
