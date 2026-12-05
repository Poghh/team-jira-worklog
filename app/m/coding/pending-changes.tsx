'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'

import { BTN_PRI } from '../code-review/ui'
import { type PendingChange, pendingChangesAction } from './actions'

/**
 * At the top of a document's screen: change requests still being analysed,
 * talked over with other teams, or with items for this document not applied —
 * so the writer goes back to them before writing on.
 */
export function PendingChangesBanner({ featureId, doc }: { featureId: number; doc?: { kind: 'analysis' | 'spec' | 'tdd'; repoId?: string } }) {
  const [list, setList] = useState<PendingChange[]>([])
  const key = JSON.stringify(doc ?? null)
  useEffect(() => {
    let live = true
    const load = () =>
      void pendingChangesAction(featureId, JSON.parse(key) ?? undefined).then((r) => {
        if (live) setList(r.pending ?? [])
      })
    load()
    // A scan or a talk moves on in the background: look again now and then.
    const t = setInterval(load, 20_000)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [featureId, key])
  if (!list.length) return null
  const what = doc ? (doc.kind === 'analysis' ? 'bản phân tích' : 'tài liệu này') : 'tài liệu'
  return (
    <section aria-label="Thay đổi yêu cầu đang chờ" className="flex flex-col gap-2 rounded-[10px] border-2 border-warn/60 bg-warn-soft px-4 py-3">
      <div className="flex items-center gap-2">
        <span aria-hidden className="text-[16px]">
          ⚑
        </span>
        <h2 className="text-[14px] font-semibold">Có thay đổi yêu cầu đang chờ — xem lại trước khi viết tiếp</h2>
      </div>
      {list.map((c) => (
        <div key={c.base} className="flex flex-wrap items-center gap-2 text-[13px]">
          <span className="font-mono font-semibold">{c.id}</span>
          <span className="min-w-0 flex-1 truncate">{c.title}</span>
          <span className="text-[12px] text-ink-2">
            {[
              c.scanning ? 'đang phân tích ảnh hưởng' : '',
              c.openThreads ? `${c.openThreads} trao đổi với team chưa chốt` : '',
              c.docItems ? `${c.docItems} mục sửa ${what} chưa áp dụng` : '',
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
          <Link href={`/m/coding/${featureId}/changes/${c.base}`} className={BTN_PRI}>
            Xem phân tích thay đổi →
          </Link>
        </div>
      ))}
    </section>
  )
}
