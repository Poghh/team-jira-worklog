'use client'

import { useState, useTransition } from 'react'

import type { ChatMessage } from '@/lib/modules/code-review/chat'
import { type FindingView, STANCE_LABEL, where } from '@/lib/modules/code-review/model'

import { applyChatAction, cancelChatAction, sendChatAction } from '../actions'
import { BTN, BTN_PRI, INPUT } from '../ui'
import { Proposal, type RoundChat } from './chat'

const STANCE_TONE = { agree: 'bg-good-soft text-good', partly: 'bg-warn-soft text-warn', hold: 'bg-crit-soft text-crit' } as const

/**
 * Self review: the Claude fixing the code disagrees with a finding. The
 * reviewer pastes its rebuttal here; the review session answers in this
 * thread — concedes (with a change to apply) or holds, with the code to back
 * it — and the answer is copied back to the fixer. Nothing changes until
 * "Áp dụng". The next round reads the thread.
 */
export function Debate({
  f,
  roundId,
  chat,
  canRun,
  onApplied,
}: {
  f: FindingView
  roundId: number
  chat: RoundChat
  canRun: boolean
  onApplied: () => void
}) {
  const turns = chat.messages.filter((m) => m.findingId === f.id)
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [msg, setMsg] = useState('')
  const [copied, setCopied] = useState(false)
  const [busy, start] = useTransition()
  const shown = open || turns.length > 0
  const mine = turns.some((m) => m.state === 'running')
  // Sent in a batch from the agent's file: the answer arrives with the round chat's turn.
  const batch = !mine && chat.running && turns.at(-1)?.role === 'user'
  const last = [...turns].reverse().find((m) => m.role === 'assistant' && m.state === 'done')

  const send = () =>
    start(async () => {
      const r = await sendChatAction(roundId, text, f.id)
      setMsg(r.ok ? '' : r.message)
      if (r.ok) setText('')
      await chat.load()
    })

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(forFixer(f, turns))
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      setMsg('Không copy được — trình duyệt chặn clipboard.')
    }
  }

  if (!shown) {
    return (
      <button type="button" className={BTN} title="Claude sửa code không đồng ý điểm này? Dán phản biện để Claude review trả lời" onClick={() => setOpen(true)}>
        Phản biện
      </button>
    )
  }

  return (
    <div className="mt-2 w-full rounded-md border border-line bg-surface-2/60 px-2.5 py-2">
      <div className="mb-1.5 flex flex-wrap items-center gap-2 text-[12px]">
        <span className="font-semibold">Phản biện</span>
        <span className="text-ink-3">Claude fix ↔ Claude review · thay đổi chỉ áp dụng khi bạn bấm</span>
        <button type="button" className={BTN + ' ml-auto'} onClick={copy} title="Finding + trao đổi tới giờ, để dán cho Claude đang sửa code">
          {copied ? '✓ Đã copy' : last ? 'Copy trả lời cho Claude fix' : 'Copy finding cho Claude fix'}
        </button>
      </div>

      <div className="flex flex-col gap-1.5">
        {turns.map((m) =>
          m.role === 'user' ? (
            <div key={m.id} className="rounded-md border-l-2 border-accent bg-surface px-2.5 py-1.5 text-[12.5px]">
              <div className="mb-0.5 text-[11px] font-medium text-accent-ink">Claude fix</div>
              <div className="whitespace-pre-wrap">{m.body}</div>
            </div>
          ) : (
            <div key={m.id} className="rounded-md border-l-2 border-line-strong bg-surface px-2.5 py-1.5 text-[12.5px]">
              <div className="mb-0.5 flex items-center gap-1.5 text-[11px] font-medium text-ink-2">
                Claude review
                {m.stance && <span className={'rounded px-1.5 py-px ' + STANCE_TONE[m.stance]}>{STANCE_LABEL[m.stance]}</span>}
              </div>
              {m.state === 'running' ? (
                <div className="text-ink-2">
                  <span className="animate-pulse">Đang đọc lại code…</span>
                  {m.activity.map((a, i) => (
                    <div key={i} className="truncate font-mono text-[11px] text-ink-3">
                      {a.text}
                    </div>
                  ))}
                  <button type="button" className="mt-1 text-[11.5px] text-ink-3 hover:text-crit" onClick={() => void cancelChatAction(m.id).then(chat.load)}>
                    Huỷ
                  </button>
                </div>
              ) : m.state === 'done' ? (
                <>
                  <div className="whitespace-pre-wrap leading-relaxed">{m.body}</div>
                  {m.changes && (
                    <Proposal
                      changes={m.changes}
                      applied={m.applied}
                      byId={new Map([[f.id, f]])}
                      onApply={async () => {
                        const r = await applyChatAction(m.id)
                        setMsg(r.message)
                        await chat.load()
                        if (r.ok) onApplied()
                      }}
                    />
                  )}
                </>
              ) : (
                <div className="text-crit">{m.message || 'Không có câu trả lời.'}</div>
              )}
            </div>
          ),
        )}
      </div>

      {batch && <div className="mt-1.5 animate-pulse text-[12px] text-ink-2">Claude review đang trả lời cả lô phản hồi…</div>}

      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && text.trim() && !chat.running) {
            e.preventDefault()
            send()
          }
        }}
        rows={3}
        className={INPUT + ' mt-2'}
        placeholder="Dán phản biện của Claude fix… (⌘ + Enter để gửi)"
      />
      <div className="mt-1.5 flex flex-wrap items-center gap-2">
        <button type="button" className={BTN_PRI} disabled={busy || chat.running || !canRun || !text.trim()} onClick={send}>
          {mine ? 'Claude review đang trả lời…' : chat.running ? 'Đợi lượt chat đang chạy…' : 'Gửi cho Claude review'}
        </button>
        {!turns.length && (
          <button type="button" className="text-[12px] text-ink-3 hover:text-ink" onClick={() => setOpen(false)}>
            Đóng
          </button>
        )}
        {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
      </div>
    </div>
  )
}

/**
 * What the Claude fixing the code reads: the finding, the exchange so far,
 * and what is expected back — fix it, or answer with a short rebuttal.
 */
function forFixer(f: FindingView, turns: ChatMessage[]): string {
  const done = turns.filter((m) => m.state === 'done' && m.body.trim())
  const thread = done
    .map((m) =>
      m.role === 'user'
        ? `Bạn (Claude fix) đã phản biện:\n${m.body.trim()}`
        : `Claude review trả lời${m.stance ? ` (${STANCE_LABEL[m.stance]})` : ''}:\n${m.body.trim()}`,
    )
    .join('\n\n')
  return [
    `Finding [${f.severity}] ${where(f) || 'comment chung'} — ${f.title}`,
    f.body.trim(),
    thread && `--- Trao đổi ---\n${thread}`,
    'Nếu đồng ý với Claude review thì sửa code theo đó. Nếu vẫn thấy finding / câu trả lời không đúng, viết phản biện ngắn gọn, có dẫn chứng từ code (file:dòng) để mình dán lại cho Claude review.',
  ]
    .filter(Boolean)
    .join('\n\n')
}
