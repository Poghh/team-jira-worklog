'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useState, useTransition } from 'react'

import { BTN, BTN_GHOST, BTN_PRI, INPUT } from '../code-review/ui'
import { docChangeAction, dropHeldAction, heldChangesAction, holdChangeAction, sendHeldAction } from './actions'
import { Help } from './help'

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
  // Kept for one change request once the mockups are done (held-changes.ts): the turns meanwhile follow it.
  const hold = (body: string) =>
    start(async () => {
      const r = await holdChangeAction(taskId, source, body)
      if (!r.ok) return setMsg(r.message)
      setOpen(false)
      router.refresh()
    })
  if (done?.id === 'HELD')
    return (
      <div className="flex flex-wrap items-center gap-2 self-start rounded-md border border-blue/40 bg-blue-soft px-2.5 py-1 text-[12px] text-blue-ink">
        <span>⏸ Đã ghi lại — chờ gửi gộp với các thay đổi khác. Agent mockup đã làm theo thay đổi này.</span>
        <Link href={`/m/coding/${featureId}#held-changes`} className="underline-offset-2 hover:underline">
          Danh sách chờ gửi →
        </Link>
      </div>
    )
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
        <button type="button" className={BTN + ' !py-1 text-[12px]'} disabled={busy || text.trim().length < 10} onClick={() => hold(text)} title="Chưa sửa tài liệu ngay: ghi vào danh sách chờ, gửi gộp một yêu cầu thay đổi khi xong mockup. Agent mockup làm theo ngay.">
          Ghi lại, gửi sau
        </button>
        <Help text="Chưa tạo yêu cầu thay đổi: ghi thay đổi này vào danh sách chờ gửi (thư mục chung), agent mockup làm theo ngay. Xong mockup thì gửi gộp một lần — một lượt sửa tài liệu, một lượt duyệt. Tài liệu chưa sửa nên chưa xuất bản Confluence / chia task được tới khi gửi." />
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
        <Help text="Tạo ngay yêu cầu thay đổi (ghi vào thư mục chung, kèm trao đổi gần nhất) và chạy agent thay đổi tìm mọi chỗ phải sửa: phân tích, mô tả chức năng, TDD, task — bạn duyệt từng phần. Dùng khi thay đổi cần làm luôn, không đợi gộp." />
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
      {/* Text over the buttons: side by side, a narrow chat panel squeezed the text to one letter per line. */}
      <div className="flex flex-col gap-2">
        <span className="min-w-0 text-warn">
          <b>⚠ Tài liệu cần sửa theo trao đổi này:</b> <span className="whitespace-pre-wrap text-ink">{suggestion}</span>
        </span>
        {!open && (
          <div className="flex flex-wrap items-center gap-1.5">
            <button type="button" className={BTN_PRI + ' !py-1 text-[12px]'} disabled={busy} onClick={() => hold(suggestion)} title="Chưa sửa tài liệu ngay: ghi vào danh sách chờ, gửi gộp một yêu cầu thay đổi khi xong mockup. Agent mockup làm theo ngay.">
              Ghi lại, gửi sau
            </button>
            <Help text="Chưa tạo yêu cầu thay đổi: ghi thay đổi này vào danh sách chờ gửi (thư mục chung), agent mockup làm theo ngay. Xong mockup thì gửi gộp một lần — một lượt sửa tài liệu, một lượt duyệt. Tài liệu chưa sửa nên chưa xuất bản Confluence / chia task được tới khi gửi." />
            <button type="button" className={BTN + ' !py-1 text-[12px]'} onClick={() => setOpen(true)}>
              Tạo yêu cầu thay đổi ngay
            </button>
          </div>
        )}
      </div>
      {msg && !open && <span className="text-[12px] text-crit">{msg}</span>}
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
        <Help text="Gửi câu trả lời cho agent và bàn tiếp — agent trả lời, chưa vẽ lại (một lượt agent, tốn token). Dùng khi còn điểm chưa thống nhất." />
        <button type="button" className={BTN_PRI + ' !py-1 text-[12px]'} disabled={busy || sending} onClick={() => void send('redraw')}>
          {sending ? 'Đang gửi…' : redrawLabel}
        </button>
        <Help text="Gửi câu trả lời làm góp ý và để agent vẽ lại phác thảo theo đó (một lượt agent, tốn token). Ô để trống = đồng ý theo gợi ý của agent. Dùng khi đã thống nhất." />
      </div>
    </div>
  )
}

/**
 * Document changes held while mocking up, to be sent as ONE change request
 * once the screens are done. Shown on the work page (and above a screen's
 * mockup page); nothing when there are none.
 */
export function HeldChanges({ featureId, compact = false }: { featureId: number; compact?: boolean }) {
  const router = useRouter()
  const [held, setHeld] = useState<Awaited<ReturnType<typeof heldChangesAction>>['held']>([])
  const [me, setMe] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const load = () =>
    heldChangesAction(featureId).then((r) => {
      setHeld(r.held ?? [])
      setMe(r.me ?? '')
    })
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [featureId])
  if (!held?.length) return null
  const mine = held.filter((h) => h.member === me)
  return (
    <section id="held-changes" aria-label="Thay đổi chờ gửi" className="flex scroll-mt-4 flex-col gap-2 rounded-lg border-2 border-blue/50 bg-blue-soft px-4 py-3 text-[12.5px]">
      <div className="flex flex-wrap items-center gap-2">
        <b className="text-[13.5px] text-blue-ink">⏸ {held.length} thay đổi tài liệu chờ gửi</b>
        <span className="min-w-0 grow basis-64 text-ink-2">
          Chốt trong lúc làm mockup, agent mockup đã làm theo. Tài liệu chưa sửa: chưa xuất bản Confluence / chia task Jira được cho tới khi gửi. Xong mockup thì gửi gộp — chỉ một lượt sửa tài liệu, một lượt duyệt.
        </span>
        {mine.length > 0 && (
          <span className="inline-flex items-center gap-1.5">
          <button
            type="button"
            className={BTN_PRI}
            disabled={busy}
            onClick={() =>
              start(async () => {
                const r = await sendHeldAction(featureId)
                setMsg(r.message)
                if (r.ok && (r.base || r.id)) router.push(`/m/coding/${featureId}/changes/${r.base || r.id}`)
              })
            }
          >
            {busy ? 'Đang gửi…' : `Gửi gộp ${mine.length} thay đổi thành 1 yêu cầu thay đổi`}
          </button>
          <Help text="Gộp các thay đổi chờ gửi của bạn thành MỘT yêu cầu thay đổi (thư mục chung) và chạy agent thay đổi sửa tài liệu — một lượt sửa, một lượt duyệt. Chỉ gửi thay đổi của bạn; của member khác giữ nguyên. Dùng khi đã xong mockup." />
          </span>
        )}
      </div>
      {!compact && (
        <ol className="ml-5 list-decimal">
          {held.map((h) => (
            <li key={h.id} className="py-1">
              <div className="flex flex-wrap items-start gap-2">
                <span className="min-w-0 grow basis-48">
                  <b>{h.app}</b>
                  {h.screen ? ` · màn «${h.screen}»` : ''}
                  {h.member !== me ? <span className="text-ink-3"> · của {h.member}</span> : ''}
                  <span className="mt-0.5 block whitespace-pre-wrap text-ink-2">{h.text}</span>
                </span>
                {h.member === me && (
                  <span className="inline-flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    className={BTN + ' shrink-0 !py-0.5 text-[11.5px]'}
                    disabled={busy}
                    onClick={() =>
                      start(async () => {
                        const r = await dropHeldAction(featureId, h.id)
                        setMsg(r.ok ? '' : r.message)
                        await load()
                        router.refresh()
                      })
                    }
                  >
                    Bỏ
                  </button>
                  <Help text="Xoá thay đổi này khỏi danh sách chờ gửi — nó sẽ không vào yêu cầu thay đổi gộp. Những gì agent mockup đã làm theo không tự quay lại." />
                  </span>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
      {compact && (
        <Link href={`/m/coding/${featureId}#held-changes`} className="self-start text-blue-ink underline-offset-2 hover:underline">
          Xem danh sách →
        </Link>
      )}
      {msg && <span className="text-[12px] text-crit">{msg}</span>}
    </section>
  )
}
