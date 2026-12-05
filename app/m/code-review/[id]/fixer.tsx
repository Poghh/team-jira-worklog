'use client'

import { useMemo, useState, useTransition } from 'react'

import { FIXER_STATUS_LABEL, type ThreadTurn, checkFixerEntry, fixerMarkdown, parseFixerMd } from '@/lib/modules/code-review/fixer-md'
import type { FindingView, ItemView, RoundView } from '@/lib/modules/code-review/model'

import { applyManyAction, fixerReplyAction } from '../actions'
import { BTN, BTN_GHOST, BTN_PRI, CARD, INPUT } from '../ui'
import type { RoundChat } from './chat'

const STATUS_TONE = {
  fixed: 'bg-good-soft text-good',
  partly: 'bg-warn-soft text-warn',
  wontfix: 'bg-crit-soft text-crit',
  question: 'bg-blue-soft text-blue-ink',
} as const

/**
 * Self review, by file: the open findings go to the agent fixing the code as
 * markdown with a reply frame each; its filled-in file comes back here, is
 * previewed, and the replies go to Claude review in one turn. The next file
 * carries Claude review's answers.
 */
export function FixerBar({
  item,
  round,
  findings,
  chat,
  canRun,
  onChanged,
}: {
  item: ItemView
  round: RoundView
  findings: FindingView[]
  chat: RoundChat
  canRun: boolean
  onChanged: () => void
}) {
  const [importing, setImporting] = useState(false)
  const [md, setMd] = useState('')
  const [skip, setSkip] = useState<Set<number>>(new Set())
  const [msg, setMsg] = useState('')
  const [copied, setCopied] = useState(false)
  const [busy, start] = useTransition()

  const threads = useMemo(() => {
    const m = new Map<number, ThreadTurn[]>()
    for (const t of chat.messages) {
      if (!t.findingId || t.state !== 'done') continue
      m.set(t.findingId, [...(m.get(t.findingId) ?? []), { role: t.role, body: t.body, stance: t.stance }])
    }
    return m
  }, [chat.messages])
  const open = findings.filter((f) => f.status !== 'dismissed' && f.status !== 'fixed')
  const file = () => fixerMarkdown({ roundId: round.id, round: round.round, title: item.title, head: item.headRef, base: item.baseRef, findings, threads })
  const answered = chat.messages.some((m) => m.findingId && m.role === 'assistant' && m.state === 'done')
  const pending = chat.messages.filter((m) => m.findingId && m.role === 'assistant' && m.state === 'done' && m.changes && !m.applied)
  const batchRunning = chat.messages.some((m) => !m.findingId && m.state === 'running')

  const byId = useMemo(() => new Map(findings.map((f) => [f.id, f])), [findings])
  const parsed = useMemo(() => (md.trim() ? parseFixerMd(md) : null), [md])
  const rows = (parsed?.entries ?? []).map((e) => ({ e, f: byId.get(e.id), ...checkFixerEntry(e, byId.get(e.id)) }))
  const sendable = rows.filter((r) => !r.errors.length && !skip.has(r.e.id))
  const toClaude = sendable.filter((r) => r.e.status !== 'fixed').length

  const download = () => {
    const blob = new Blob([file()], { type: 'text/markdown;charset=utf-8' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `review-${item.prNumber ? `pr${item.prNumber}` : item.headRef.replace(/[^\w.-]+/g, '_')}-vong${round.round}.md`
    a.click()
    URL.revokeObjectURL(a.href)
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(file())
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      setMsg('Không copy được — trình duyệt chặn clipboard.')
    }
  }
  const readFile = async (f: File | undefined) => {
    if (!f) return
    setMd(await f.text())
    setSkip(new Set())
  }
  const send = () =>
    start(async () => {
      const r = await fixerReplyAction(round.id, md, sendable.map((x) => x.e.id))
      setMsg(r.message)
      if (r.ok) {
        setMd('')
        setImporting(false)
      }
      await chat.load()
      onChanged()
    })
  const applyAll = () =>
    start(async () => {
      const r = await applyManyAction(pending.map((m) => m.id))
      setMsg(r.message)
      await chat.load()
      onChanged()
    })

  return (
    <div className={CARD + ' flex flex-col gap-2.5'}>
      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-auto min-w-0">
          <div className="text-[13px] font-semibold">Trao đổi với agent sửa code</div>
          <div className="text-[12px] text-ink-3">
            {open.length} finding còn mở · tải file md cho agent sửa code điền phản hồi, rồi nhập lại file đó ở đây
            {answered ? ' · file tải về đã kèm trả lời của Claude review' : ''}
          </div>
        </div>
        <button type="button" className={BTN_PRI} disabled={!open.length} onClick={download}>
          Tải file cho agent fix
        </button>
        <button type="button" className={BTN} disabled={!open.length} onClick={copy}>
          {copied ? '✓ Đã copy' : 'Copy'}
        </button>
        <button type="button" className={BTN} aria-expanded={importing} onClick={() => setImporting((v) => !v)}>
          Nhập phản hồi
        </button>
      </div>

      {(batchRunning || pending.length > 0) && (
        <div className="flex flex-wrap items-center gap-2 rounded-md bg-surface-2 px-2.5 py-1.5 text-[12.5px]">
          {batchRunning ? (
            <span className="animate-pulse text-ink-2">Claude review đang đọc lại code để trả lời phản hồi…</span>
          ) : (
            <>
              <span className="text-ink-2">{pending.length} đề xuất sửa bản review (nhận phản hồi đúng) đang chờ — xem trong từng finding.</span>
              <button type="button" className={BTN} disabled={busy} onClick={applyAll}>
                Áp dụng tất cả
              </button>
            </>
          )}
        </div>
      )}

      {importing && (
        <div
          className="flex flex-col gap-2"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault()
            void readFile(e.dataTransfer.files[0])
          }}
        >
          <textarea
            value={md}
            onChange={(e) => {
              setMd(e.target.value)
              setSkip(new Set())
            }}
            rows={md ? 5 : 4}
            className={INPUT + ' font-mono text-[12px]'}
            placeholder="Dán nội dung file md agent đã điền, hoặc kéo thả file vào đây…"
          />
          <div className="flex flex-wrap items-center gap-2 text-[12px] text-ink-3">
            <label className={BTN_GHOST + ' cursor-pointer'}>
              Chọn file .md
              <input type="file" accept=".md,.markdown,.txt,text/markdown,text/plain" className="hidden" onChange={(e) => void readFile(e.target.files?.[0])} />
            </label>
            {parsed && parsed.round !== null && parsed.round !== round.id && <span className="text-warn">File này tải từ một vòng review khác — chỉ finding còn trong vòng này được nhận.</span>}
            {parsed && parsed.duplicates.length > 0 && <span className="text-warn">F-{parsed.duplicates.join(', F-')} có nhiều khung trả lời — lấy khung cuối.</span>}
          </div>

          {parsed && (
            <>
              {parsed.general && (
                <div className="rounded-md bg-surface-2 px-2.5 py-1.5 text-[12.5px]">
                  <span className="font-medium">Ghi chú chung:</span> <span className="whitespace-pre-wrap text-ink-2">{parsed.general}</span>
                  {!toClaude && <div className="text-[11.5px] text-ink-3">Chỉ gửi kèm khi có finding cần Claude review trả lời.</div>}
                </div>
              )}
              {rows.length === 0 ? (
                <div className="text-[12.5px] text-ink-2">Chưa thấy khung trả lời nào được điền (dòng `&gt; Trạng thái:` dưới `### F-…`).</div>
              ) : (
                <div className="overflow-x-auto rounded-md border border-line">
                  <table className="w-full min-w-[720px] text-[12.5px]">
                    <thead className="bg-surface-2 text-left text-[11.5px] text-ink-3">
                      <tr>
                        <th className="w-8 px-2 py-1.5" />
                        <th className="px-2 py-1.5 font-medium">Finding</th>
                        <th className="w-32 px-2 py-1.5 font-medium">Trạng thái</th>
                        <th className="px-2 py-1.5 font-medium">Phản hồi</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map(({ e, f, errors, warnings }) => (
                        <tr key={e.id} className={'border-t border-line align-top ' + (errors.length ? 'bg-crit-soft/40' : '')}>
                          <td className="px-2 py-1.5">
                            <input
                              type="checkbox"
                              aria-label={`Gửi F-${e.id}`}
                              disabled={errors.length > 0}
                              checked={!errors.length && !skip.has(e.id)}
                              onChange={() =>
                                setSkip((s) => {
                                  const n = new Set(s)
                                  if (n.has(e.id)) n.delete(e.id)
                                  else n.add(e.id)
                                  return n
                                })
                              }
                            />
                          </td>
                          <td className="px-2 py-1.5">
                            <span className="font-mono text-ink-3">F-{e.id}</span> {f?.title ?? <span className="text-ink-3">—</span>}
                          </td>
                          <td className="px-2 py-1.5">
                            {e.status ? <span className={'rounded px-1.5 py-px font-medium ' + STATUS_TONE[e.status]}>{FIXER_STATUS_LABEL[e.status]}</span> : <span className="text-ink-3">{e.rawStatus || '—'}</span>}
                            {e.commits.length > 0 && <div className="mt-0.5 font-mono text-[11px] text-ink-3">{e.commits.join(', ')}</div>}
                          </td>
                          <td className="px-2 py-1.5">
                            {e.note && <div className="line-clamp-3 whitespace-pre-wrap text-ink-2">{e.note}</div>}
                            {errors.map((x) => (
                              <div key={x} className="text-crit">
                                {x}
                              </div>
                            ))}
                            {warnings.map((x) => (
                              <div key={x} className="text-warn">
                                {x}
                              </div>
                            ))}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className={BTN_PRI} disabled={busy || !sendable.length || !canRun || chat.running} onClick={send}>
                  {chat.running ? 'Đợi lượt chat đang chạy…' : `Gửi ${sendable.length} phản hồi`}
                </button>
                <span className="text-[12px] text-ink-3">
                  {toClaude ? `Claude review đọc lại code và trả lời ${toClaude} điểm; ` : ''}
                  {sendable.length - toClaude ? `${sendable.length - toClaude} "đã sửa" chờ vòng sau kiểm tra.` : ''}
                </span>
              </div>
            </>
          )}
        </div>
      )}
      {msg && <div className="text-[12px] text-ink-2">{msg}</div>}
    </div>
  )
}
