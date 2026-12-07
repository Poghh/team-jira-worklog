'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'

import { BTN, BTN_GHOST, BTN_PRI, INPUT } from '../code-review/ui'
import { docChangeAction } from './actions'

/**
 * A talk with an agent that means the documents must change: one click makes
 * it a change request (the talk is attached by the server), and the documents
 * go back through the change flow. With `suggestion` (the agent said so) it is
 * a warning line; without, a quiet button for the user to start one.
 */
export function DocChange({ featureId, taskId, source, suggestion, done }: { featureId: number; taskId: number; source: string; suggestion?: string; done?: { id: string; base: string } }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [text, setText] = useState(suggestion ?? '')
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  if (done)
    return (
      <Link href={`/m/coding/${featureId}/changes/${done.base || done.id}`} className="self-start text-[12px] text-accent-ink hover:underline">
        ✓ Đã tạo yêu cầu thay đổi {done.id} →
      </Link>
    )
  const form = (
    <div className="flex flex-col gap-1.5 rounded-md border border-line bg-surface px-3 py-2">
      <span className="text-[12px] text-ink-3">Mô tả thay đổi tài liệu (đổi gì, vì sao). Trao đổi với agent ở đây được đính kèm tự động; agent thay đổi sẽ tìm mọi chỗ phải sửa (phân tích, mô tả chức năng, TDD, task) để bạn duyệt từng phần.</span>
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} className={INPUT + ' text-[12.5px]'} aria-label="Mô tả thay đổi tài liệu" />
      <div className="flex items-center justify-end gap-2">
        {msg && <span className="mr-auto text-[12px] text-crit">{msg}</span>}
        <button type="button" className={BTN + ' !py-1 text-[12px]'} onClick={() => setOpen(false)}>
          Huỷ
        </button>
        <button
          type="button"
          className={BTN_PRI + ' !py-1 text-[12px]'}
          disabled={busy || text.trim().length < 10}
          onClick={() =>
            start(async () => {
              const r = await docChangeAction(taskId, source, text)
              if (!r.ok || !r.id) return setMsg(r.message)
              router.push(`/m/coding/${featureId}/changes/${r.base || r.id}`)
            })
          }
        >
          {busy ? 'Đang tạo…' : 'Tạo yêu cầu thay đổi'}
        </button>
      </div>
    </div>
  )
  if (!suggestion)
    return open ? (
      form
    ) : (
      <button type="button" className={BTN_GHOST + ' self-start !px-1 text-[12px]'} onClick={() => setOpen(true)} title="Trao đổi ở đây làm tài liệu phải đổi: tạo yêu cầu thay đổi, quay lại bước cập nhật tài liệu">
        + Tạo yêu cầu thay đổi tài liệu…
      </button>
    )
  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-warn/40 bg-warn-soft px-3 py-2 text-[12.5px]">
      <div className="flex flex-wrap items-start gap-2">
        <span className="min-w-0 flex-1 text-warn">
          <b>⚠ Tài liệu cần sửa theo trao đổi này:</b> <span className="whitespace-pre-wrap text-ink">{suggestion}</span>
        </span>
        {!open && (
          <button type="button" className={BTN_PRI + ' shrink-0 !py-1 text-[12px]'} onClick={() => setOpen(true)}>
            Tạo yêu cầu thay đổi tài liệu
          </button>
        )}
      </div>
      {open && form}
    </div>
  )
}

/** The points an agent asked the user to confirm, one answer box each; sent as one reply. */
export function AnswerQuestions({ questions, busy, onSend, redrawLabel = 'Trả lời & vẽ lại' }: { questions: string[]; busy: boolean; onSend: (kind: 'ask' | 'redraw', text: string) => Promise<boolean>; redrawLabel?: string }) {
  const [answers, setAnswers] = useState<string[]>(() => questions.map(() => ''))
  const [note, setNote] = useState('')
  const [sending, setSending] = useState(false)
  const text = () => ['Trả lời các điểm bạn hỏi:', ...questions.map((q, i) => `${i + 1}. ${q}\n   → ${answers[i]?.trim() || 'theo gợi ý của bạn'}`), note.trim() ? `\nThêm: ${note.trim()}` : ''].filter(Boolean).join('\n')
  const send = async (kind: 'ask' | 'redraw') => {
    setSending(true)
    try {
      if (await onSend(kind, text())) {
        setAnswers(questions.map(() => ''))
        setNote('')
      }
    } finally {
      setSending(false)
    }
  }
  return (
    <div className="flex flex-col gap-2 rounded-md border border-accent/40 bg-accent-soft/40 px-3 py-2.5">
      <span className="text-[12.5px] font-semibold">Agent cần bạn xác nhận {questions.length} điểm</span>
      {questions.map((q, i) => (
        <label key={q} className="flex flex-col gap-1 text-[12.5px]">
          <span>
            {i + 1}. {q}
          </span>
          <input value={answers[i] ?? ''} onChange={(e) => setAnswers((cur) => cur.map((x, j) => (j === i ? e.target.value : x)))} className={INPUT + ' text-[12.5px]'} placeholder="Để trống = đồng ý theo gợi ý của agent" />
        </label>
      ))}
      <input value={note} onChange={(e) => setNote(e.target.value)} className={INPUT + ' text-[12.5px]'} placeholder="Ghi thêm (không bắt buộc)" aria-label="Ghi thêm" />
      <div className="flex flex-wrap items-center justify-end gap-2">
        <span className="mr-auto text-[11.5px] text-ink-3">Còn muốn bàn tiếp → «Trả lời — trao đổi tiếp». Đã thống nhất → «{redrawLabel}».</span>
        <button type="button" className={BTN + ' !py-1 text-[12px]'} disabled={busy || sending} onClick={() => void send('ask')}>
          Trả lời — trao đổi tiếp
        </button>
        <button type="button" className={BTN_PRI + ' !py-1 text-[12px]'} disabled={busy || sending} onClick={() => void send('redraw')}>
          {sending ? 'Đang gửi…' : redrawLabel}
        </button>
      </div>
    </div>
  )
}
