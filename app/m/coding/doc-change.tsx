'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useState, useTransition } from 'react'

import { Ago, BTN, BTN_GHOST, BTN_PRI, INPUT } from '../code-review/ui'
import { DOC_SKIPPED, type DocAsk } from '@/lib/modules/coding/doc-asks'

import { docChangeAction, dropHeldAction, heldChangesAction, holdChangeAction, holdDocAsksAction, sendHeldAction, skipDocAsksAction, stopForDocAsksAction } from './actions'
import { Help } from './help'

const CODE_HOLD = 'Chỉ cần ghi lại vào tài liệu, hướng làm giữ nguyên: đưa vào danh sách chờ, agent code tiếp theo thay đổi này. Mọi task code xong thì sửa tài liệu một lần.'
const CODE_STOP = 'Thay đổi ảnh hưởng toàn cục, phải phân tích lại: tạo yêu cầu thay đổi và dừng mọi agent code của việc này. Tài liệu review sạch và bạn duyệt hết thì app tự cho code chạy tiếp theo bản mới.'

/**
 * A talk with an agent that means the documents must change: one click makes
 * it a change request (the talk is attached by the server), and the documents
 * go back through the change flow. With `suggestion` (the agent said so) it is
 * a warning line; without, a quiet button for the user to start one.
 */
export function DocChange({ featureId, taskId, source, suggestion, done, mockup = true, code = false, scope = '' }: { featureId: number; taskId: number; source: string; suggestion?: string; done?: { id: string; base: string }; /** A mockup / sketch talk (its agent follows held changes at once); false = a code task's talk. */ mockup?: boolean; /** A code task: held until the code is done, or the code stops for the documents now. */ code?: boolean; /** What the agent said of it: only to write down, or a change of direction. */ scope?: 'doc' | 'global' | '' }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  /** Which the form leads with: remember for later (gather several), or a change request now. */
  const [mode, setMode] = useState<'hold' | 'now'>('hold')
  const holdLabel = code ? 'Gom lại, sửa khi code xong' : 'Ghi nhớ, gửi sau'
  const nowLabel = code ? 'Dừng code & sửa tài liệu' : 'Tạo yêu cầu thay đổi'
  const global = code && scope === 'global'
  const holdTitle = code ? CODE_HOLD : mockup ? 'Chưa sửa tài liệu ngay: ghi vào danh sách chờ, gửi gộp một yêu cầu thay đổi khi xong mockup. Agent mockup làm theo ngay.' : 'Chưa sửa tài liệu ngay: ghi nhớ vào danh sách chờ gửi, gom với các thay đổi khác rồi gửi một yêu cầu thay đổi sau.'
  const holdHelp = code ? CODE_HOLD : mockup
    ? 'Chưa tạo yêu cầu thay đổi: ghi thay đổi này vào danh sách chờ gửi (thư mục chung), agent mockup làm theo ngay. Xong mockup thì gửi gộp một lần — một lượt sửa tài liệu, một lượt duyệt. Tài liệu chưa sửa nên chưa xuất bản Confluence / chia task được tới khi gửi.'
    : 'Chưa tạo yêu cầu thay đổi: ghi nhớ thay đổi này vào danh sách chờ gửi (thư mục chung, khung «thay đổi tài liệu chờ gửi» ở trang việc và trang task). Gom đủ các thay đổi (vd nhiều điểm lúc sửa review) rồi bấm «Gửi gộp» — một yêu cầu thay đổi, một lượt sửa tài liệu, một lượt duyệt. Không chạy agent nào lúc ghi nhớ.'
  const [text, setText] = useState(suggestion ?? '')
  const [msg, setMsg] = useState('')
  const [kept, setDone] = useState('')
  const [busy, start] = useTransition()
  // Kept for one change request once the mockups are done (held-changes.ts): the turns meanwhile follow it.
  const hold = (body: string) =>
    start(async () => {
      const r = await holdChangeAction(taskId, source, body)
      if (!r.ok) return setMsg(r.message)
      // The held list on the page reads again; a new note from the quiet button says it was kept.
      window.dispatchEvent(new Event('held-changed'))
      setMsg('')
      setDone(r.message)
      if (!suggestion) setText('')
      setOpen(false)
      router.refresh()
    })
  if (done?.id === 'HELD')
    return (
      <div className="flex flex-wrap items-center gap-2 self-start rounded-md border border-blue/40 bg-blue-soft px-2.5 py-1 text-[12px] text-blue-ink">
        <span>{code ? '⏸ Đã gom — sửa vào tài liệu một lần khi code xong.' : '⏸ Đã ghi nhớ — chờ gửi gộp với các thay đổi khác.'}{mockup ? ' Agent mockup đã làm theo thay đổi này.' : ''}</span>
        <Link href={`/m/coding/${featureId}#held-changes`} className="underline-offset-2 hover:underline">
          Danh sách chờ gửi →
        </Link>
      </div>
    )
  if (done?.id === DOC_SKIPPED)
    return (
      <span className="flex flex-wrap items-center gap-1.5 self-start text-[12px] text-ink-3">
        Bạn đã bỏ qua đề xuất sửa tài liệu này.
        <button type="button" className={BTN_GHOST + ' !px-1 text-[12px]'} disabled={busy} onClick={() => start(async () => { await skipDocAsksAction(taskId, [Number(source.slice(4))], true); window.dispatchEvent(new Event('held-changed')) })}>
          Mở lại
        </button>
      </span>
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
        <button type="button" className={(mode === 'hold' ? BTN_PRI : BTN) + ' !py-1 text-[12px]'} disabled={busy || text.trim().length < 10} onClick={() => hold(text)} title={holdTitle}>
          {holdLabel}
        </button>
        <Help text={holdHelp} />
        <button
          type="button"
          className={(mode === 'now' ? BTN_PRI : BTN) + ' !py-1 text-[12px]'}
          disabled={busy || text.trim().length < 10}
          onClick={() =>
            start(async () => {
              const r = await docChangeAction(taskId, source, text, code)
              if (!r.ok || !r.id) return setMsg(r.message)
              router.push(`/m/coding/${featureId}/changes/${r.base || r.id}`)
            })
          }
        >
          {busy ? 'Đang tạo…' : nowLabel}
        </button>
        <Help text={code ? CODE_STOP : "Tạo ngay yêu cầu thay đổi (ghi vào thư mục chung, kèm trao đổi gần nhất) và chạy agent thay đổi tìm mọi chỗ phải sửa: phân tích, mô tả chức năng, TDD, task — bạn duyệt từng phần. Dùng khi thay đổi cần làm luôn, không đợi gộp."} />
      </div>
    </div>
  )
  if (!suggestion)
    return open ? (
      form
    ) : (
      <span className="flex flex-wrap items-center gap-1 self-start">
        {kept && <span className="text-[12px] text-blue-ink">⏸ {kept}</span>}
        <button type="button" className={BTN_GHOST + ' !px-1 text-[12px]'} onClick={() => (setMode('hold'), setDone(''), setOpen(true))} title={holdTitle}>
          {code ? '+ Gom thay đổi tài liệu…' : '+ Ghi nhớ thay đổi tài liệu…'}
        </button>
        <Help text={holdHelp} />
        <button type="button" className={BTN_GHOST + ' !px-1 text-[12px]'} onClick={() => (setMode('now'), setOpen(true))} title={code ? CODE_STOP : "Trao đổi ở đây làm tài liệu phải đổi: tạo yêu cầu thay đổi ngay, quay lại bước cập nhật tài liệu"}>
          {code ? '+ Dừng code & sửa tài liệu…' : '+ Tạo yêu cầu thay đổi ngay…'}
        </button>
      </span>
    )
  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-warn/40 bg-warn-soft px-3 py-2 text-[12.5px]">
      {/* Text over the buttons: side by side, a narrow chat panel squeezed the text to one letter per line. */}
      <div className="flex flex-col gap-2">
        <span className="min-w-0 text-warn">
          <b>{global ? '⚠ Ảnh hưởng toàn cục, cần phân tích lại:' : '⚠ Tài liệu cần sửa theo trao đổi này:'}</b> <span className="whitespace-pre-wrap text-ink">{suggestion}</span>
        </span>
        {!open && (
          <div className="flex flex-wrap items-center gap-1.5">
            <button type="button" className={(global ? BTN : BTN_PRI) + ' !py-1 text-[12px]'} disabled={busy} onClick={() => hold(suggestion)} title={holdTitle}>
              {holdLabel}
            </button>
            <Help text={holdHelp} />
            <button type="button" className={(global ? BTN_PRI : BTN) + ' !py-1 text-[12px]'} onClick={() => (setMode('now'), setOpen(true))} title={code ? CODE_STOP : undefined}>
              {code ? nowLabel : 'Tạo yêu cầu thay đổi ngay'}
            </button>
          </div>
        )}
      </div>
      {msg && !open && <span className="text-[12px] text-crit">{msg}</span>}
      {open && form}
    </div>
  )
}

/**
 * The document changes the agent suggested in its replies and the user has not settled, on the task's page: in the
 * chat alone they scroll away under the next turns. Folded to one line; the held ones wait right below it.
 */
export function DocAsks({ taskId, featureId, asks, code, onChanged }: { /** A code task (not a mockup, not an investigation). */ code: boolean; taskId: number; featureId: number; asks: DocAsk[]; onChanged: () => Promise<void> }) {
  const [open, setOpen] = useState(false)
  /** Unticked ones: a suggestion that comes in meanwhile starts ticked, as the rest. */
  const [off, setOff] = useState<Set<number>>(new Set())
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, start] = useTransition()
  useEffect(() => {
    // Held, dropped or put back elsewhere on the page (chat, held list): what waits changes too.
    const again = () => void onChanged()
    window.addEventListener('held-changed', again)
    return () => window.removeEventListener('held-changed', again)
  }, [onChanged])
  const router = useRouter()
  const picked = asks.filter((a) => !off.has(a.id)).map((a) => a.id)
  const act = (fn: () => Promise<{ ok: boolean; message: string }>) =>
    start(async () => {
      const r = await fn()
      setMsg({ ok: r.ok, text: r.message })
      // Reads the held list again, and this list (above).
      window.dispatchEvent(new Event('held-changed'))
    })
  return (
    <>
      {asks.length > 0 && (
        <section aria-label="Đề xuất sửa tài liệu" className="flex flex-col gap-2 rounded-md border border-warn/40 bg-warn-soft px-3 py-2 text-[12.5px]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1">
              📄 <b>Agent đề xuất sửa tài liệu: {asks.length} đề xuất chưa xử lý.</b> Tài liệu chưa được sửa theo các đề xuất này.
            </span>
            <button type="button" className={open ? BTN : BTN_PRI} aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? 'Thu gọn' : 'Xem & xử lý'}
            </button>
          </div>
          {open && (
            <>
              <ol className="flex max-h-[50vh] flex-col gap-1.5 overflow-y-auto">
                {asks.map((a) => (
                  <li key={a.id} className="flex items-start gap-2 rounded-md border border-line bg-surface px-3 py-2">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={!off.has(a.id)}
                      onChange={() => setOff((x) => (x.has(a.id) ? new Set([...x].filter((y) => y !== a.id)) : new Set([...x, a.id])))}
                      aria-label={`Chọn đề xuất: ${a.text.slice(0, 60)}`}
                    />
                    <div className="min-w-0 flex-1">
                      <span className="text-[11.5px] text-ink-3">
                        <Ago epoch={a.at} />
                        {a.global && <b className="text-warn"> · Ảnh hưởng toàn cục, cần phân tích lại</b>}
                      </span>
                      <div className="whitespace-pre-wrap break-words text-ink-2">{a.text}</div>
                    </div>
                  </li>
                ))}
              </ol>
              <div className="flex flex-wrap items-center gap-1.5">
                <button type="button" className={BTN_PRI} disabled={busy || !picked.length} onClick={() => act(() => holdDocAsksAction(taskId, picked))}>
                  {busy ? 'Đang ghi…' : code ? `Gom ${picked.length} đề xuất, sửa khi code xong` : `Ghi nhớ ${picked.length} đề xuất`}
                </button>
                <Help align="left" text={code ? CODE_HOLD : 'Đưa các đề xuất đã chọn vào danh sách thay đổi chờ gửi, chưa chạy agent. Sau đó bấm «Gửi gộp» ở khung chờ gửi: một yêu cầu thay đổi, một lượt sửa tài liệu, một lượt duyệt.'} />
                {code && (
                  <>
                    <button
                      type="button"
                      className={BTN}
                      disabled={busy || !picked.length}
                      onClick={() =>
                        start(async () => {
                          const r = await stopForDocAsksAction(taskId, picked)
                          if (r.ok && (r.base || r.id)) return router.push(`/m/coding/${featureId}/changes/${r.base || r.id}`)
                          setMsg({ ok: r.ok, text: r.message })
                        })
                      }
                    >
                      Dừng code & sửa tài liệu
                    </button>
                    <Help align="left" text={CODE_STOP} />
                  </>
                )}
                <button type="button" className={BTN} disabled={busy || !picked.length} onClick={() => act(() => skipDocAsksAction(taskId, picked))}>
                  Bỏ qua {picked.length} đề xuất
                </button>
                <Help align="left" text="Tài liệu không cần sửa theo các đề xuất đã chọn (vd đã sửa rồi, hoặc có đề xuất mới hơn thay). Mở lại được ở tin nhắn của agent trong khung chat." />
                <button type="button" className={BTN_GHOST} onClick={() => setOff(picked.length ? new Set(asks.map((a) => a.id)) : new Set())}>
                  {picked.length ? 'Bỏ chọn hết' : 'Chọn hết'}
                </button>
              </div>
            </>
          )}
        </section>
      )}
      {msg && <span className={'text-[12px] ' + (msg.ok ? 'text-good' : 'text-crit')}>{msg.text}</span>}
      <HeldChanges featureId={featureId} compact />
    </>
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
 * Document changes held (while mocking up, or while fixing code / a review), to be sent as ONE change request
 * once gathered. Shown on the work page (and above a screen's
 * mockup page); nothing when there are none.
 */
export function HeldChanges({ featureId, compact = false, mockup = false }: { featureId: number; compact?: boolean; /** On a mockup page: nothing when all of them came from the code phase (they wait for the code, not for the mockup). */ mockup?: boolean }) {
  const router = useRouter()
  const [held, setHeld] = useState<Awaited<ReturnType<typeof heldChangesAction>>['held']>([])
  const [me, setMe] = useState('')
  const [left, setLeft] = useState<string[]>([])
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const load = () =>
    heldChangesAction(featureId).then((r) => {
      setHeld(r.held ?? [])
      setMe(r.me ?? '')
      setLeft(r.codeLeft ?? [])
    })
  useEffect(() => {
    void load()
    // A change just held on this page (DocChange): read the list again.
    const again = () => void load()
    window.addEventListener('held-changed', again)
    return () => window.removeEventListener('held-changed', again)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [featureId])
  if (!held?.length || (mockup && held.every((h) => h.code))) return null
  const mine = held.filter((h) => h.member === me)
  const send = () =>
    start(async () => {
      const r = await sendHeldAction(featureId, left.length > 0)
      setMsg(r.message)
      if (r.ok && (r.base || r.id)) router.push(`/m/coding/${featureId}/changes/${r.base || r.id}`)
    })
  return (
    <section id="held-changes" aria-label="Thay đổi chờ gửi" className="flex scroll-mt-4 flex-col gap-2 rounded-lg border-2 border-blue/50 bg-blue-soft px-4 py-3 text-[12.5px]">
      <div className="flex flex-wrap items-center gap-2">
        <b className="text-[13.5px] text-blue-ink">⏸ {held.length} thay đổi tài liệu chờ gửi</b>
        <span className={'min-w-0 grow basis-64 text-ink-2' + (compact ? ' hidden' : '')}>
          {held.some((h) => !h.code) ? 'Tài liệu chưa sửa: chưa xuất bản Confluence / chia task Jira được cho tới khi gửi.' : 'Agent code đã làm theo các thay đổi này; tài liệu được sửa một lần khi mọi task code xong.'}
        </span>
        {left.length > 0 && <span className="text-ink-2">Chờ code xong: {left.join(', ')}</span>}
        {mine.length > 0 && (
          <span className="inline-flex items-center gap-1.5">
          <button
            type="button"
            className={left.length ? BTN : BTN_PRI}
            disabled={busy}
            onClick={() => {
              if (left.length && !window.confirm(`Code chưa xong: ${left.join(', ')}. Sửa tài liệu bây giờ thì thay đổi phát hiện sau sẽ phải sửa thêm lần nữa. Vẫn sửa ngay?`)) return
              send()
            }}
          >
            {busy ? 'Đang gửi…' : left.length ? 'Sửa ngay, không chờ' : `Sửa tài liệu một lần (${mine.length} thay đổi)`}
          </button>
          <Help text="Gộp các thay đổi chờ gửi của bạn thành MỘT yêu cầu thay đổi (thư mục chung) và chạy agent thay đổi sửa tài liệu — một lượt sửa, một lượt duyệt. Chỉ gửi thay đổi của bạn; của member khác giữ nguyên. Dùng khi đã gom đủ (xong mockup / xong lượt sửa review)." />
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
                  <Help text="Xoá thay đổi này khỏi danh sách chờ gửi — nó sẽ không vào yêu cầu thay đổi gộp. Những gì agent đã làm theo không tự quay lại." />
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
