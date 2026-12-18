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
export function OpenButtons({ taskId, openers: o, compact = false, className = BTN, single = false }: { taskId: number; openers: Openers; compact?: boolean; className?: string; single?: boolean }) {
  const [busy, start] = useTransition()
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [menu, setMenu] = useState(false)
  const box = useRef<HTMLSpanElement>(null)
  // The single menu floats over everything (a table that scrolls sideways would cut it): placed at the button, up
  // when there is no room below; closed on a click outside or a scroll.
  const [at, setAt] = useState<React.CSSProperties>({})
  const toggle = (e: React.MouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const right = window.innerWidth - r.right
    setAt(r.bottom + 300 > window.innerHeight ? { position: 'fixed', bottom: window.innerHeight - r.top + 4, right } : { position: 'fixed', top: r.bottom + 4, right })
    setMenu((x) => !x)
  }
  useEffect(() => {
    if (!menu) return
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setMenu(false)
    const off = () => setMenu(false)
    window.addEventListener('mousedown', close)
    window.addEventListener('scroll', off, true)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('scroll', off, true)
    }
  }, [menu])
  const xcode = o.xcode.includes(taskId)
  const session = o.session.includes(taskId)
  const open = (app: 'editor' | 'xcode') =>
    start(async () => {
      if (app === 'xcode') setMsg({ ok: true, text: 'Đang chạy xcodegen rồi mở Xcode…' })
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
  // One «Mở bằng ▾» button holding them all (a row of a table: room for the title).
  if (single)
    return (
      <span ref={box} className="relative inline-flex flex-col items-end">
        <button type="button" className={className} disabled={busy} aria-expanded={menu} title="Mở worktree của task bằng trình sửa code, Xcode hoặc Claude" onClick={toggle}>
          Mở bằng ▾
        </button>
        {menu && (
          <span style={at} className="z-[70] flex w-[280px] flex-col rounded-md border border-line bg-surface py-1 shadow-lg">
            {o.editor && (
              <button type="button" className={item} onClick={() => (setMenu(false), open('editor'))}>
                <b>⌨ {o.editor}</b>
              </button>
            )}
            {xcode && (
              <button type="button" className={item} onClick={() => (setMenu(false), open('xcode'))}>
                <b>Xcode</b> <span className="text-[11.5px] text-ink-3">— bản Xcode của repo, mở workspace / project</span>
              </button>
            )}
            <span className="my-1 border-t border-line" />
            {session && (
              <button type="button" className={item} onClick={() => claude('fork')}>
                <b>✳ Claude · tiếp phiên của agent</b>
                <span className="block text-[11.5px] text-ink-3">Terminal, bản sao phiên agent — nhớ toàn bộ trao đổi</span>
              </button>
            )}
            <button type="button" className={item} onClick={() => claude('terminal')}>
              <b>✳ Claude · phiên mới</b>
              <span className="block text-[11.5px] text-ink-3">Terminal, có sẵn ngữ cảnh task + tài liệu</span>
            </button>
            {o.desktop && (
              <button type="button" className={item} onClick={() => claude('desktop')}>
                <b>✳ Claude desktop</b>
                <span className="block text-[11.5px] text-ink-3">Chép ngữ cảnh task để dán</span>
              </button>
            )}
          </span>
        )}
        {msg && <span className={'mt-1 max-w-[260px] text-right text-[11.5px] ' + (msg.ok ? 'text-ink-2' : 'text-crit')}>{msg.text}</span>}
      </span>
    )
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
