'use client'

import { useEffect, useState, useTransition } from 'react'

import { type CarryCandidate, carryoverAction, carryoverCandidatesAction } from '../actions'
import { BTN, BTN_PRI, CARD, CopyButton, INPUT, SLABEL } from '../ui'

/**
 * For a PR that carries already-reviewed code to another branch (ctalk/develop
 * → develop → staging): a description section listing what was settled on the
 * earlier PR, to copy and paste on GitHub. The app reads; it never edits the PR.
 */
export function CarryoverCard({ itemId }: { itemId: number }) {
  const [open, setOpen] = useState(false)
  const [cands, setCands] = useState<CarryCandidate[] | null>(null)
  const [typed, setTyped] = useState('')
  const [md, setMd] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()

  useEffect(() => {
    if (open && !cands) void carryoverCandidatesAction(itemId).then(setCands)
  }, [open, cands, itemId])

  const make = (n: number) =>
    start(async () => {
      setMsg('')
      const r = await carryoverAction(itemId, n)
      if (r.ok && r.markdown) {
        setMd(r.markdown)
        setMsg(`${r.count} điểm từ PR #${n} — sửa lại nếu cần rồi copy vào mô tả PR.`)
      } else {
        setMsg(r.message)
      }
    })

  return (
    <div className={CARD + ' flex flex-col gap-2.5'}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className={SLABEL}>Mô tả PR: điểm đã chốt ở PR trước</h2>
        <span className="text-[12px] text-ink-3">để Copilot / người review biết chỗ nào đã trao đổi, khi đưa code lên develop / staging</span>
        <button type="button" className={BTN + ' ml-auto'} onClick={() => setOpen((v) => !v)}>
          {open ? 'Đóng' : 'Tạo đoạn mô tả'}
        </button>
      </div>
      {open && (
        <>
          <p className="text-[12px] text-ink-2">
            Chọn PR trước đó (vd PR đã merge vào <code className="font-mono">ctalk/develop</code>). App đọc các thread đã trả lời / resolve trên PR đó và các finding đã bỏ qua, rồi
            soạn đoạn markdown để bạn dán vào mô tả PR này. Không gửi gì lên GitHub.
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            {cands === null && <span className="text-[12px] text-ink-3">Đang tìm PR liên quan…</span>}
            {cands?.map((c) => (
              <button key={c.number} type="button" className={BTN} disabled={busy} onClick={() => make(c.number)} title={c.title}>
                #{c.number}
                {c.baseRef && <span className="text-ink-3"> → {c.baseRef}</span>}
                {c.why && <span className="text-ink-3"> · {c.why}</span>}
              </button>
            ))}
            <span className="flex items-center gap-1.5">
              <input
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                placeholder="hoặc gõ số PR"
                aria-label="Số PR trước đó"
                className={INPUT + ' !w-[130px]'}
                onKeyDown={(e) => e.key === 'Enter' && Number(typed.replace(/^#/, '')) && make(Number(typed.replace(/^#/, '')))}
              />
              <button type="button" className={BTN_PRI} disabled={busy || !Number(typed.replace(/^#/, ''))} onClick={() => make(Number(typed.replace(/^#/, '')))}>
                {busy ? 'Đang đọc…' : 'Tạo'}
              </button>
            </span>
          </div>
          {msg && <p className="text-[12px] text-ink-2">{msg}</p>}
          {md && (
            <>
              <textarea value={md} onChange={(e) => setMd(e.target.value)} rows={Math.min(22, md.split('\n').length + 2)} className={INPUT + ' font-mono text-[12px] leading-relaxed'} />
              <div className="flex items-center gap-2">
                <CopyButton text={md} label="Copy markdown" className={BTN_PRI} />
                <span className="text-[12px] text-ink-3">Dán vào mô tả PR trên GitHub (Edit ở đầu PR).</span>
              </div>
            </>
          )}
        </>
      )}
    </div>
  )
}
