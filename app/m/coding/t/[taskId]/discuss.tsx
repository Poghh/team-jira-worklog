'use client'

import { useCallback, useEffect, useRef, useState, useTransition } from 'react'

import type { DiscussAction, DiscussView } from '@/lib/modules/coding/discuss'
import { modelLabel } from '@/lib/modules/coding/stages'

import { Ago, BTN, BTN_GHOST, BTN_PRI, Markdown } from '../../../code-review/ui'
import { discussAction, discussNewAction, discussRunAction, discussStopAction } from '../../actions'

const KIND_TAG: Record<DiscussAction['kind'], string> = {
  assign: 'Giao agent',
  doc_part: 'Sửa phần tài liệu',
  pick_mockup: 'Lấy code mockup',
  sdk_test: 'Chạy test SDK',
  self_review: 'Tự review',
  stop: 'Dừng agent',
  open_tab: 'Mở tab',
}

const fileUrl = (taskId: number, file: string) => `/api/coding/discuss?task=${taskId}&file=${encodeURIComponent(file)}`
const kb = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)

/**
 * «Trao đổi»: talk with Claude about the task like in Claude desktop — it reads (code, documents, what you attach)
 * and changes nothing. When the talk settles on something to do, its answer carries buttons; each runs the module's
 * own action on your click. Floats at the bottom right like the work chat; `switcher` flips between the two.
 */
export function Discuss({
  taskId,
  switcher,
  onFold,
  onTab,
  onNeedsBranch,
  agentRunning = false,
  onRan,
}: {
  taskId: number
  switcher: React.ReactNode
  onFold: () => void
  onTab: (tab: string) => void
  onNeedsBranch: (text: string) => void
  /** The task's agent is at work (or waiting in line): a proposal it would carry out waits until it is done. */
  agentRunning?: boolean
  onRan: () => Promise<void>
}) {
  const [list, setList] = useState<DiscussView[] | null>(null)
  const [text, setText] = useState('')
  const [files, setFiles] = useState<Array<{ file: File; url: string }>>([])
  const [deep, setDeep] = useState(false)
  const [drag, setDrag] = useState(false)
  const [msg, setMsg] = useState('')
  /** Why a proposed action did not run, said under its own button. */
  const [failed, setFailed] = useState<{ key: string; text: string } | null>(null)
  const [sending, setSending] = useState(false)
  const [busy, start] = useTransition()
  const box = useRef<HTMLTextAreaElement>(null)
  const pickRef = useRef<HTMLInputElement>(null)
  const end = useRef<HTMLDivElement>(null)

  const load = useCallback(async () => setList(await discussAction(taskId)), [taskId])
  useEffect(() => {
    void load()
    setTimeout(() => box.current?.focus(), 50)
  }, [load])
  const running = !!list?.some((m) => m.state === 'running')
  useEffect(() => {
    if (!running) return
    const id = setInterval(() => void load(), 1500)
    return () => clearInterval(id)
  }, [running, load])
  const last = list?.at(-1)
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' })
  }, [list?.length, last?.state, last?.activity.length])
  // Thumbnails of files not sent yet: freed when they go.
  useEffect(() => () => files.forEach((f) => URL.revokeObjectURL(f.url)), [files])

  const add = (picked: FileList | File[]) => {
    const arr = Array.from(picked).filter((f) => f.size > 0)
    if (!arr.length) return
    setFiles((cur) => [...cur, ...arr.map((file) => ({ file, url: file.type.startsWith('image/') ? URL.createObjectURL(file) : '' }))])
  }

  const send = async () => {
    if (sending || running || (!text.trim() && !files.length)) return
    setSending(true)
    setMsg('')
    const form = new FormData()
    form.set('taskId', String(taskId))
    form.set('text', text)
    if (deep) form.set('deep', '1')
    // A pasted screenshot has no name: give it one.
    files.forEach(({ file }, i) => form.append('files', file, file.name && file.name !== 'image.png' ? file.name : `anh-dan-${i + 1}.${file.type.split('/')[1] || 'png'}`))
    try {
      const r = (await (await fetch('/api/coding/discuss', { method: 'POST', body: form })).json()) as { ok: boolean; message: string }
      if (r.ok) {
        setText('')
        setFiles([])
        setDeep(false)
      } else setMsg(r.message)
    } catch (err) {
      setMsg(`Không gửi được: ${(err as Error).message}`)
    }
    setSending(false)
    await load()
  }

  const run = (m: DiscussView, i: number, a: DiscussAction) => {
    if (a.kind === 'open_tab') {
      onTab(a.tab ?? 'result')
      return
    }
    setFailed(null)
    setMsg('')
    start(async () => {
      const r = await discussRunAction(m.id, i)
      if (r.needsBranch) onNeedsBranch(r.text ?? '')
      if (r.ok) setMsg(r.message)
      else if (!r.needsBranch) setFailed({ key: `${m.id}:${i}`, text: r.message })
      await load()
      await onRan()
    })
  }

  return (
    <section
      aria-labelledby="discuss-h"
      onKeyDown={(e) => e.key === 'Escape' && onFold()}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setDrag(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrag(false)
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return
        e.preventDefault()
        setDrag(false)
        add(e.dataTransfer.files)
      }}
      className={
        'fixed right-5 bottom-5 z-40 flex h-[min(720px,calc(100vh-2.5rem))] w-[min(480px,calc(100vw-2.5rem))] flex-col overflow-hidden rounded-[14px] border bg-surface shadow-2xl ' +
        (drag ? 'border-accent ring-2 ring-accent/40' : 'border-line-strong')
      }
    >
      <div className="flex items-start gap-2 border-b border-line bg-surface-2 px-4 py-2.5">
        <div className="min-w-0 flex-1">
          <h2 id="discuss-h" className="sr-only">
            Trao đổi với Claude
          </h2>
          {switcher}
          <p className="mt-1 text-[11.5px] text-ink-3">Claude đọc code, tài liệu, file bạn gửi — không sửa gì. Chốt được việc thì có nút để bạn bấm chạy.</p>
        </div>
        <button
          type="button"
          className={BTN_GHOST + ' !px-2 text-[12px]'}
          disabled={busy || !list?.length}
          title="Bắt đầu cuộc trò chuyện mới (Claude quên cuộc này)"
          onClick={() =>
            start(async () => {
              await discussNewAction(taskId)
              await load()
            })
          }
        >
          ＋ Mới
        </button>
        <button type="button" onClick={onFold} className={BTN_GHOST + ' !px-2 text-[16px] leading-none'} title="Thu nhỏ (Esc)" aria-label="Thu nhỏ khung chat">
          ⌄
        </button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-x-hidden overflow-y-auto px-4 py-3 break-words [&_code]:break-all [&_pre]:whitespace-pre-wrap">
        {list === null ? (
          <span className="text-[12.5px] text-ink-3">Đang tải…</span>
        ) : list.length === 0 ? (
          <div className="flex flex-col gap-1.5 text-[12.5px] text-ink-3">
            <span>Hỏi gì về task này cũng được — Claude đọc code và tài liệu để trả lời. Ví dụ:</span>
            {['Agent đã làm những gì, còn thiếu gì so với TDD?', 'Màn này lệch gì so với mockup? (dán ảnh chụp)', 'Log test này lỗi vì sao? (kéo file log vào)'].map((x) => (
              <button key={x} type="button" className="w-fit rounded-md border border-line px-2 py-1 text-left text-ink-2 hover:border-accent" onClick={() => setText(x)}>
                {x}
              </button>
            ))}
          </div>
        ) : (
          list.map((m) =>
            m.role === 'user' ? (
              <div key={m.id} className="ml-8 flex flex-col gap-1.5 rounded-[10px] bg-accent-soft px-3 py-2 text-[12.5px]">
                <div className="text-[11px] text-accent-ink">
                  Bạn · <Ago epoch={m.createdAt} />
                </div>
                {m.files.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {m.files.map((f) =>
                      f.image ? (
                        <a key={f.file} href={fileUrl(taskId, f.file)} target="_blank" rel="noreferrer" title={f.name}>
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={fileUrl(taskId, f.file)} alt={f.name} className="h-20 max-w-[160px] rounded border border-line object-cover" />
                        </a>
                      ) : (
                        <a key={f.file} href={fileUrl(taskId, f.file)} target="_blank" rel="noreferrer" className="flex items-center gap-1 rounded border border-line bg-surface px-2 py-1 text-[11.5px]">
                          📄 <span className="max-w-[180px] truncate">{f.name}</span> <span className="text-ink-3">{kb(f.size)}</span>
                        </a>
                      ),
                    )}
                  </div>
                )}
                {m.body && <div className="whitespace-pre-wrap">{m.body}</div>}
              </div>
            ) : (
              <div key={m.id} className="mr-6 flex flex-col gap-1.5 rounded-[10px] bg-surface-2 px-3 py-2 text-[12.5px]">
                <div className="text-[11px] text-ink-3">
                  Claude{m.model ? ` · ${modelLabel(m.model)}` : ''} · <Ago epoch={m.createdAt} />
                  {m.costUsd ? ` · $${m.costUsd.toFixed(2)}` : ''}
                </div>
                {m.state === 'running' ? (
                  <div className="flex flex-col gap-0.5 text-ink-2">
                    <span className="animate-pulse">Đang đọc và nghĩ…</span>
                    {m.activity.map((a, i) => (
                      <span key={i} className="truncate font-mono text-[11px] text-ink-3">
                        {a.text}
                      </span>
                    ))}
                  </div>
                ) : m.state === 'done' ? (
                  <Markdown text={m.body} doc />
                ) : (
                  <span className="text-crit">{m.message || 'Lượt này dừng mà không rõ lý do.'}</span>
                )}
                {m.actions.length > 0 && (
                  <div className="flex flex-col gap-1.5 border-t border-line pt-2">
                    {m.actions.map((a, i) => {
                      const done = m.done[String(i)]
                      return (
                        <div key={i} className="flex flex-col gap-1 rounded-md border border-line bg-surface px-2.5 py-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="rounded bg-blue-soft px-1.5 text-[11px] font-medium text-blue-ink">{KIND_TAG[a.kind]}</span>
                            {a.part && <span className="text-[11.5px] text-ink-3">phần «{a.part}»</span>}
                            <button type="button" className={(done ? BTN : BTN_PRI) + ' ml-auto !py-1 text-[12px]'} disabled={busy || agentRunning} title={agentRunning ? 'Agent đang làm — chờ xong lượt.' : undefined} onClick={() => run(m, i, a)}>
                              {done ? '↻ ' : ''}
                              {a.label}
                            </button>
                          </div>
                          {a.text && (
                            <details className="text-[12px] text-ink-2">
                              <summary className="cursor-pointer text-ink-3">Nội dung sẽ gửi</summary>
                              <div className="mt-1 whitespace-pre-wrap">{a.text}</div>
                            </details>
                          )}
                          {done && <span className="text-[11.5px] text-good">✓ {done}</span>}
                          {failed?.key === `${m.id}:${i}` && <span className="text-[12px] text-crit">Chưa chạy được: {failed.text}</span>}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            ),
          )
        )}
        <div ref={end} />
      </div>

      <div className="flex flex-col gap-2 border-t border-line px-3 py-2.5">
        {files.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {files.map((f, i) => (
              <span key={i} className="relative flex items-center gap-1 rounded-md border border-line bg-surface-2 p-1 text-[11.5px]">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {f.url ? <img src={f.url} alt={f.file.name} className="h-12 w-12 rounded object-cover" /> : <span className="px-1">📄</span>}
                {!f.url && <span className="max-w-[140px] truncate">{f.file.name}</span>}
                <button type="button" className="ml-0.5 rounded px-1 text-ink-3 hover:text-crit" aria-label={`Bỏ ${f.file.name}`} onClick={() => setFiles((cur) => cur.filter((_, j) => j !== i))}>
                  ✕
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="flex flex-col rounded-[10px] border border-line-strong bg-surface focus-within:border-accent">
          <textarea
            ref={box}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onPaste={(e) => {
              const imgs = Array.from(e.clipboardData.files)
              if (imgs.length) {
                e.preventDefault()
                add(imgs)
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void send()
              }
            }}
            rows={3}
            className="resize-none rounded-[10px] bg-transparent px-3 py-2 text-[13px] outline-none"
            placeholder={drag ? 'Thả file vào đây…' : 'Hỏi Claude về task này… (dán ảnh, kéo file vào được)'}
          />
          <div className="flex items-center gap-2 px-2 pb-2">
            <input ref={pickRef} type="file" multiple hidden onChange={(e) => (e.target.files && add(e.target.files), (e.target.value = ''))} />
            <button type="button" className={BTN_GHOST + ' !px-2 text-[15px]'} title="Đính kèm file / ảnh" aria-label="Đính kèm file" onClick={() => pickRef.current?.click()}>
              📎
            </button>
            <label className="flex items-center gap-1 text-[11.5px] text-ink-2" title="Lượt này dùng Opus (mạnh hơn, đắt hơn) — cho câu khó: thiết kế, logic Lite / Classic…">
              <input type="checkbox" checked={deep} onChange={(e) => setDeep(e.target.checked)} />
              Hỏi kỹ (Opus)
            </label>
            <span className="ml-auto text-[11px] text-ink-3">Enter gửi · Shift+Enter xuống dòng</span>
            {running ? (
              <button
                type="button"
                className={BTN + ' !py-1 text-[12px]'}
                onClick={() =>
                  start(async () => {
                    await discussStopAction(taskId)
                    await load()
                  })
                }
              >
                ■ Dừng
              </button>
            ) : (
              <button type="button" className={BTN_PRI + ' !py-1 text-[12px]'} disabled={sending || (!text.trim() && !files.length)} onClick={() => void send()}>
                {sending ? 'Đang gửi…' : 'Gửi'}
              </button>
            )}
          </div>
        </div>
        {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
      </div>
    </section>
  )
}
