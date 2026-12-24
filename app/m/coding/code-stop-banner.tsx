'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useState, useTransition } from 'react'

import { BTN, BTN_PRI } from '../code-review/ui'
import { codeStopsAction, resumeCodeAction } from './actions'
import { Help } from './help'

/** The code is stopped while the documents change direction: for which request, what it still waits for, and the way out. */
export function CodeStopBanner({ featureId }: { featureId: number }) {
  const router = useRouter()
  const [stops, setStops] = useState<Awaited<ReturnType<typeof codeStopsAction>>>([])
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  useEffect(() => {
    let live = true
    const load = () => void codeStopsAction(featureId).then((r) => live && setStops(r))
    load()
    // Local files only; the documents settle in the background.
    const t = setInterval(load, 20_000)
    window.addEventListener('held-changed', load)
    return () => {
      live = false
      clearInterval(t)
      window.removeEventListener('held-changed', load)
    }
  }, [featureId])
  if (!stops.length) return null
  return (
    <section aria-label="Code đang dừng" className="flex flex-col gap-2 rounded-lg border-2 border-warn/50 bg-warn-soft px-4 py-3 text-[12.5px]">
      {stops.map((c) => (
        <div key={c.base} className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 grow basis-64">
            <b className="text-[13.5px] text-warn">⏸ Code đang dừng — chờ {c.id} sửa xong tài liệu</b>
            <span className="block text-ink-2">{c.left.length ? `Còn: ${c.left.join(' · ')}.` : 'Tài liệu đã chốt — code sắp chạy tiếp.'}</span>
          </span>
          <Link href={`/m/coding/${featureId}/changes/${c.base}`} className={BTN_PRI}>
            Mở {c.id}
          </Link>
          <button
            type="button"
            className={BTN}
            disabled={busy}
            onClick={() => {
              if (!window.confirm(`Cho code chạy tiếp khi tài liệu theo ${c.id} chưa chốt? Agent có thể code theo bản tài liệu cũ.`)) return
              start(async () => {
                const r = await resumeCodeAction(featureId, c.base)
                setMsg(r.ok ? '' : r.message)
                setStops(await codeStopsAction(featureId))
                router.refresh()
              })
            }}
          >
            Cho code chạy tiếp
          </button>
          <Help text="Thay đổi này ảnh hưởng toàn cục nên app dừng mọi agent code của việc này. Khi tài liệu liên quan review sạch và bạn duyệt hết, app tự cho code chạy tiếp từ chỗ đang dở theo tài liệu mới. Bấm «Cho code chạy tiếp» nếu không muốn chờ." />
        </div>
      ))}
      {msg && <span className="text-crit">{msg}</span>}
    </section>
  )
}
