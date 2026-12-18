'use client'

import { useEffect, useRef, useState, useTransition } from 'react'

import { BTN } from '../code-review/ui'
import { openAction, openClaudeAction } from './actions'

export interface Openers {
  editor: string | null
  xcode: number[]
  desktop: boolean
  session: number[]
}

export const NO_OPENERS: Openers = { editor: null, xcode: [], desktop: false, session: [] }

/**
 * «Open in» buttons for a task's worktree: the code editor (VS Code, or the one in Settings), the repo's own Xcode
 * for an Xcode project, and Claude (Code in Terminal — fresh or carrying on the module agent's session — or desktop).
 * Only opens a window; commits made there show on the task as outside changes.
 */
export function OpenButtons({ taskId, openers: o, compact = false, className = BTN }: { taskId: number; openers: Openers; compact?: boolean; className?: string }) {
  const [busy, start] = useTransition()
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [menu, setMenu] = useState(false)
  const box = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!menu) return
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setMenu(false)
    window.addEventListener('mousedown', close)
    return () => window.removeEventListener('mousedown', close)
  }, [menu])
  const xcode = o.xcode.includes(taskId)
  const session = o.session.includes(taskId)
  const open = (app: 'editor' | 'xcode') =>
    start(async () => {
      const r = await openAction(taskId, app)
      setMsg(r.ok ? null : { ok: false, text: r.message })
    })
  const claude = (where: 'terminal' | 'fork' | 'desktop') =>
    start(async () => {
      setMenu(false)
      const r = await openClaudeAction(taskId, where)
      setMsg({ ok: r.ok, text: r.message })
    })
  const item = 'block w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-surface-2'
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {o.editor && (
        <button type="button" className={className} disabled={busy} title={`Mở worktree của task bằng ${o.editor}`} onClick={() => open('editor')}>
          {compact ? '⌨ Code' : `Mở trong ${o.editor}`}
        </button>
      )}
      {xcode && (
        <button type="button" className={className} disabled={busy} title="Mở project / workspace của worktree bằng Xcode đã cấu hình cho repo" onClick={() => open('xcode')}>
          {compact ? 'Xcode' : 'Mở trong Xcode'}
        </button>
      )}
      <span ref={box} className="relative">
        <button type="button" className={className} disabled={busy} aria-expanded={menu} title="Mở Claude trên worktree của task (ngoài module)" onClick={() => setMenu((x) => !x)}>
          {compact ? '✳ Claude' : '✳ Mở Claude'} ▾
        </button>
        {menu && (
          <span className="absolute right-0 z-[70] mt-1 flex w-[300px] flex-col rounded-md border border-line bg-surface py-1 shadow-lg">
            {session && (
              <button type="button" className={item} onClick={() => claude('fork')}>
                <b>Terminal · tiếp phiên của agent</b>
                <span className="block text-[11.5px] text-ink-3">Claude Code nhớ toàn bộ trao đổi của agent task này (bản sao — phiên của module không đổi)</span>
              </button>
            )}
            <button type="button" className={item} onClick={() => claude('terminal')}>
              <b>Terminal · phiên mới</b>
              <span className="block text-[11.5px] text-ink-3">Claude Code trong worktree, có sẵn ngữ cảnh task và thư mục tài liệu của việc</span>
            </button>
            {o.desktop && (
              <button type="button" className={item} onClick={() => claude('desktop')}>
                <b>Claude desktop</b>
                <span className="block text-[11.5px] text-ink-3">Mở app, chép ngữ cảnh task vào clipboard — tạo phiên Claude Code ở thư mục worktree rồi dán</span>
              </button>
            )}
          </span>
        )}
      </span>
      {msg && <span className={'basis-full text-[11.5px] ' + (msg.ok ? 'text-ink-2' : 'text-crit')}>{msg.text}</span>}
    </span>
  )
}
