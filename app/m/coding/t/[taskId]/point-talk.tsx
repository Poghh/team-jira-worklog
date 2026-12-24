'use client'

import { useCallback, useEffect, useState } from 'react'

import type { DiscussView } from '@/lib/modules/coding/discuss'
import type { PointAsk, PointId } from '@/lib/modules/coding/review-talk'

import { Ago, BTN, BTN_GHOST, INPUT, Markdown } from '../../../code-review/ui'
import { askPointAction, discussStopAction, pointTalksAction } from '../../actions'
import { Help } from '../../help'

export interface PointTalks {
  talks: Record<PointId, Array<PointAsk<DiscussView>>>
  /** One answer at a time per task (it is one talk). */
  running: boolean
  load: () => Promise<void>
  drafts: Record<PointId, string>
  setDraft: (id: PointId, text: string) => void
}

/** What was asked about each review point of the task; read once for a whole list of points. */
export function usePointTalks(taskId: number): PointTalks {
  const [state, setState] = useState<{ talks: PointTalks['talks']; running: boolean }>({ talks: {}, running: false })
  const [drafts, setDrafts] = useState<Record<PointId, string>>({})
  const load = useCallback(async () => setState(await pointTalksAction(taskId)), [taskId])
  useEffect(() => {
    void load().catch(() => {})
  }, [load])
  // This app's own data (no GitHub call), and only while an answer is being written.
  useEffect(() => {
    if (!state.running) return
    const id = setInterval(() => void load().catch(() => {}), 2000)
    return () => clearInterval(id)
  }, [state.running, load])
  return { ...state, load, drafts, setDraft: (id, text) => setDrafts((x) => ({ ...x, [id]: text })) }
}

/** Ask Claude about one review point, right under it. It reads the code and changes nothing; the decision stays above. */
export function PointTalk({ taskId, id, talk }: { taskId: number; id: PointId; talk: PointTalks }) {
  const [msg, setMsg] = useState('')
  const [sending, setSending] = useState(false)
  const [open, setOpen] = useState(false)
  const list = talk.talks[id] ?? []
  const text = talk.drafts[id] ?? ''
  const mine = list.some((x) => x.answer?.state === 'running')
  const send = async () => {
    if (!text.trim() || sending || talk.running) return
    setSending(true)
    setMsg('')
    try {
      const r = await askPointAction(taskId, id, text)
      if (r.ok) talk.setDraft(id, '')
      else setMsg(r.message)
      await talk.load()
    } catch (err) {
      setMsg(`Không gửi được: ${(err as Error).message}`)
    }
    setSending(false)
  }
  if (!open && !list.length && !text)
    return (
      <span className="inline-flex items-center gap-1.5">
        <button type="button" className={BTN + ' !py-0.5 text-[12px]'} onClick={() => setOpen(true)}>
          Trao đổi về điểm này…
        </button>
        <Help align="left" text="Trao đổi với agent về đúng điểm này: agent đọc điểm review và code rồi trả lời, không sửa gì. Hỏi được cả khi agent của task đang chạy. Mỗi câu hỏi là một lượt, tốn token." />
      </span>
    )
  return (
    <div className="flex flex-col gap-2 rounded-md border border-line bg-surface-2/50 px-3 py-2 text-[12.5px]">
      <span className="font-medium text-ink-2">Trao đổi về điểm này</span>
      {list.map((x, i) => (
        <div key={i} className="flex flex-col gap-1.5">
          <div className="ml-8 rounded-md bg-accent-soft px-2.5 py-1.5 whitespace-pre-wrap">{x.ask}</div>
          {x.answer && (
            <div className="mr-8 rounded-md border border-line bg-surface px-2.5 py-1.5">
              {x.answer.state === 'running' ? (
                <span className="animate-pulse text-ink-3">Agent đang đọc và trả lời…{x.answer.activity.at(-1) ? ` ${x.answer.activity.at(-1)!.text.slice(0, 120)}` : ''}</span>
              ) : x.answer.state === 'done' ? (
                <Markdown text={x.answer.body} doc />
              ) : (
                <span className="text-crit">{x.answer.message || 'Lượt này dừng mà không rõ lý do.'}</span>
              )}
              <div className="mt-0.5 text-[11px] text-ink-3">
                <Ago epoch={x.answer.createdAt} />
                {x.answer.costUsd ? ` · $${x.answer.costUsd.toFixed(2)}` : ''}
              </div>
            </div>
          )}
        </div>
      ))}
      <textarea
        rows={2}
        autoFocus={open && !list.length}
        className={INPUT}
        aria-label="Câu hỏi về điểm này"
        placeholder="Hỏi về điểm này… (vd: lỗi này xảy ra khi nào? không sửa thì sao?)"
        value={text}
        onChange={(e) => talk.setDraft(id, e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void send()
          }
        }}
      />
      <div className="flex flex-wrap items-center gap-2">
        {mine ? (
          <button type="button" className={BTN + ' !py-0.5 text-[12px]'} onClick={() => void discussStopAction(taskId).then(talk.load)}>
            ■ Dừng
          </button>
        ) : (
          <button type="button" className={BTN + ' !py-0.5 text-[12px]'} disabled={sending || talk.running || !text.trim()} onClick={() => void send()}>
            {sending ? 'Đang gửi…' : 'Gửi câu hỏi'}
          </button>
        )}
        {!list.length && (
          <button type="button" className={BTN_GHOST + ' !py-0.5 text-[12px]'} onClick={() => (talk.setDraft(id, ''), setOpen(false))}>
            Đóng
          </button>
        )}
        <span className="text-[11.5px] text-ink-3">{talk.running && !mine ? 'Agent đang trả lời câu hỏi khác — đợi xong rồi gửi.' : 'Chỉ hỏi đáp, không sửa code. Enter gửi · Shift+Enter xuống dòng'}</span>
      </div>
      {msg && <span className="text-crit">{msg}</span>}
    </div>
  )
}
