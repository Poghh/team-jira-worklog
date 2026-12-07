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
    <section aria-label="Thay đổi yêu cầu đang chờ" className="flex flex-col gap-1 rounded-[10px] border border-warn/50 bg-warn-soft px-3.5 py-2">
      {list.map((c) => {
        const state = [c.scanning ? 'đang phân tích ảnh hưởng' : '', c.openThreads ? `${c.openThreads} trao đổi chưa chốt` : '', c.docItems ? `${c.docItems} mục sửa ${what} chưa áp dụng` : ''].filter(Boolean).join(' · ')
        return (
          <div key={c.base} className="flex items-center gap-2 text-[13px]" title={`${c.title}${state ? ` — ${state}` : ''}`}>
            <span aria-hidden className="text-warn">⚑</span>
            <span className="min-w-0 flex-1 truncate">
              <b className="font-mono">{c.id}</b> {c.title} <span className="text-ink-2">— {state}</span>
            </span>
            <Link href={`/m/coding/${featureId}/changes/${c.base}`} className={BTN_PRI + ' shrink-0 !py-1 text-[12px]'}>
              Xem →
            </Link>
          </div>
        )
      })}
    </section>
  )
}
