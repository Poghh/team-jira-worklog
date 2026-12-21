'use client'

import { useEffect, useMemo, useState } from 'react'

import type { Change } from '@/lib/modules/coding/git'
import { parseUnifiedDiff } from '@/lib/modules/sdk-release/model'

/** Same look as the SDK build's change screen (app/m/sdk-release/console.tsx `DiffScreen`): one diff style in the app. */
const LINE_BG: Record<string, string> = {
  add: 'bg-accent-soft',
  del: 'bg-crit-soft',
  hunk: 'bg-surface-2 text-ink-3',
  ctx: '',
}
const FILE_TONE: Record<string, string> = { A: 'text-accent', M: 'text-ink-3', D: 'text-crit', R: 'text-warn' }

/** One combined `git diff` cut into its files, keyed by the new path. */
function splitByFile(raw: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const part of raw.split(/^(?=diff --git )/m)) {
    const head = /^diff --git a\/(.+?) b\/(.+)$/m.exec(part)
    const plus = /^\+\+\+ b\/(.+)$/m.exec(part)
    const key = plus?.[1] ?? head?.[2]
    if (key) out.set(key.trim(), part)
  }
  return out
}

/** The worktree's changes over the whole screen: files on the left, the picked file's diff with line numbers on the right. */
export function DiffScreen({ title, files, diff, cut, onClose }: { title: string; files: Change[]; diff: string; cut: boolean; onClose: () => void }) {
  const [pick, setPick] = useState(files[0]?.path ?? '')
  const byFile = useMemo(() => splitByFile(diff), [diff])
  const lines = useMemo(() => parseUnifiedDiff(byFile.get(pick) ?? ''), [byFile, pick])
  const added = files.reduce((n, f) => n + f.added, 0)
  const removed = files.reduce((n, f) => n + f.removed, 0)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-ground">
      <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-4 py-2.5">
        <div className="min-w-0 flex-1">
          <p title={title} className="truncate text-[13px] font-semibold text-ink">
            {title}
          </p>
          <p className="text-[11px] text-ink-3">{files.length} file chưa commit</p>
        </div>
        <span className="shrink-0 font-mono text-[12px]">
          <span className="text-accent">+{added}</span> <span className="text-crit">−{removed}</span>
        </span>
        <button type="button" onClick={onClose} className="shrink-0 rounded-md border border-line px-2.5 py-1 text-[12px] text-ink-2 hover:bg-surface-2">
          Đóng (Esc)
        </button>
      </header>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <nav className="shrink-0 overflow-y-auto border-line max-lg:max-h-48 max-lg:border-b lg:w-[380px] lg:border-r">
          {files.map((f) => (
            <button
              key={f.path}
              type="button"
              onClick={() => setPick(f.path)}
              className={'flex w-full items-baseline gap-2 border-b border-line px-3 py-1.5 text-left ' + (f.path === pick ? 'bg-accent-soft' : 'hover:bg-surface-2')}
            >
              <span className={`w-3 shrink-0 font-mono text-[11px] ${FILE_TONE[f.kind] ?? 'text-ink-3'}`}>{f.kind}</span>
              <span className="min-w-0 flex-1">
                <span className="block break-all font-mono text-[11.5px] font-semibold text-ink">{f.path.slice(f.path.lastIndexOf('/') + 1)}</span>
                {f.path.includes('/') && <span className="block break-all font-mono text-[10px] leading-snug text-ink-3">{f.path.slice(0, f.path.lastIndexOf('/'))}</span>}
              </span>
              <span className="flex shrink-0 gap-1 font-mono text-[10.5px]">
                {f.added > 0 && <span className="text-accent">+{f.added}</span>}
                {f.removed > 0 && <span className="text-crit">−{f.removed}</span>}
                {f.added === 0 && f.removed === 0 && <span className="text-ink-3">—</span>}
              </span>
            </button>
          ))}
        </nav>

        <section className="min-w-0 flex-1 overflow-auto">
          <p className="sticky top-0 z-10 border-b border-line bg-surface-2 px-3 py-1.5 font-mono text-[11.5px] text-ink-2">{pick || '—'}</p>
          {lines.length === 0 ? (
            <p className="px-3 py-2 text-[12px] text-ink-3">{byFile.has(pick) ? 'Không có thay đổi dạng chữ trong file này (file nhị phân, hoặc chỉ đổi quyền / tên).' : cut ? 'Diff quá dài, đã cắt trước file này — mở trong Xcode / Terminal để xem.' : 'Không có thay đổi dạng chữ trong file này.'}</p>
          ) : (
            <table className="w-full border-collapse font-mono text-[11.5px]">
              <tbody>
                {lines.map((l, i) => (
                  <tr key={i} className={LINE_BG[l.kind]}>
                    <td className="w-11 select-none border-r border-line px-1.5 text-right align-top text-ink-3">{l.old ?? ''}</td>
                    <td className="w-11 select-none border-r border-line px-1.5 text-right align-top text-ink-3">{l.new ?? ''}</td>
                    <td className="w-4 select-none px-1 align-top text-ink-3">{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ''}</td>
                    <td className="whitespace-pre-wrap break-all px-1 align-top text-ink">{l.text}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {cut && lines.length > 0 && pick === [...byFile.keys()].pop() && <p className="px-3 py-2 text-[12px] text-warn">Diff quá dài, đã cắt bớt phần cuối.</p>}
        </section>
      </div>
    </div>
  )
}
