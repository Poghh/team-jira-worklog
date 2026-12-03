'use client'

import { createContext, useCallback, useContext, useEffect, useState, useTransition } from 'react'

import { type LessonRow, listLessonsAction, saveLessonAction } from '../actions'
import { BTN, BTN_PRI, INPUT } from '../ui'

/**
 * Lessons of this item's repo, by the comment each was learned from — so a
 * finding raised by Copilot or a colleague shows whether its miss is already
 * remembered.
 */
interface LessonsValue {
  repoId: string
  itemId: number
  bySource: Map<string, LessonRow>
  reload: () => void
}

const LessonsContext = createContext<LessonsValue | null>(null)

export function LessonsProvider({ repoId, itemId, children }: { repoId: string; itemId: number; children: React.ReactNode }) {
  const [rows, setRows] = useState<LessonRow[]>([])
  const reload = useCallback(() => {
    if (!repoId) return
    void listLessonsAction(repoId).then((r) => setRows(r.lessons))
  }, [repoId])
  useEffect(reload, [reload])
  const bySource = new Map(rows.filter((l) => l.sourceUrl).map((l) => [l.sourceUrl, l]))
  return <LessonsContext.Provider value={{ repoId, itemId, bySource, reload }}>{children}</LessonsContext.Provider>
}

/**
 * "📚 Lưu thành bài học" on a point someone else caught: one general sentence
 * that every later review of the repo checks for. Pre-filled with Claude's
 * suggestion from the Copilot check when there is one.
 */
export function LessonSaver({ sourceUrl, sourceTitle, suggested }: { sourceUrl: string; sourceTitle: string; suggested?: string }) {
  const ctx = useContext(LessonsContext)
  const saved = ctx?.bySource.get(sourceUrl)
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, start] = useTransition()
  if (!ctx?.repoId || !sourceUrl) return null

  const edit = () => {
    setText(saved?.text ?? suggested ?? '')
    setMsg(null)
    setOpen(true)
  }

  if (!open) {
    return (
      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px]">
        {saved ? (
          <>
            <span className="text-good">📚 Đã thành bài học:</span>
            <span className="text-ink-2">{saved.text}</span>
            <button type="button" className="text-ink-3 underline-offset-2 hover:text-ink hover:underline" onClick={edit}>
              sửa
            </button>
          </>
        ) : (
          <button
            type="button"
            className="text-ink-3 hover:text-accent-ink"
            title="Bản review đã bỏ sót điểm này? Lưu thành một quy tắc chung — các lần review sau của repo này sẽ tự kiểm tra kiểu lỗi đó"
            onClick={edit}
          >
            📚 Lưu thành bài học{suggested ? ' (Claude đã gợi ý)' : ''}
          </button>
        )}
        {msg && <span className={msg.ok ? 'text-good' : 'text-crit'}>{msg.text}</span>}
      </div>
    )
  }

  return (
    <div className="mt-1.5 rounded-md border border-line bg-surface-2/60 p-2 text-[12px]">
      <div className="mb-1 text-ink-2">
        📚 Bài học cho các lần review sau — viết <b>kiểu lỗi tổng quát và dấu hiệu nhận ra</b>, không nhắc tên PR / biến cụ thể.
      </div>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={2}
        className={INPUT + ' text-[12.5px]'}
        placeholder="vd: UIView.animate có thể chạy completion ngay khi animation bị tắt — state gán SAU lời gọi animate sẽ bị completion bỏ lỡ."
      />
      <div className="mt-1.5 flex items-center gap-2">
        <button
          type="button"
          className={BTN_PRI}
          disabled={busy || !text.trim()}
          onClick={() =>
            start(async () => {
              const r = await saveLessonAction({ repoId: ctx.repoId, text, sourceUrl, sourceTitle, itemId: ctx.itemId })
              setMsg({ ok: r.ok, text: r.message })
              if (r.ok) {
                setOpen(false)
                ctx.reload()
              }
            })
          }
        >
          Lưu bài học
        </button>
        <button type="button" className={BTN} onClick={() => setOpen(false)}>
          Huỷ
        </button>
        {msg && !msg.ok && <span className="text-crit">{msg.text}</span>}
      </div>
    </div>
  )
}
