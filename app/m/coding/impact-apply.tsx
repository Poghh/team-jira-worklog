'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'

import { BTN, BTN_PRI } from '../code-review/ui'
import { applyImpactAction } from './actions'

/**
 * An impact scan's way into the work: "Áp dụng vào việc" makes a change
 * request of its findings, decisions and discussion; once made, a link to it.
 */
export function ImpactApply({ featureId, taskId, cr, loud = true }: { featureId: number; taskId: number; cr?: { id: string; base: string }; loud?: boolean }) {
  const router = useRouter()
  const [busy, start] = useTransition()
  const [msg, setMsg] = useState('')
  if (cr)
    return (
      <Link href={`/m/coding/${featureId}/changes/${cr.base || cr.id}`} className={BTN}>
        Đã chuyển thành {cr.id} →
      </Link>
    )
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        type="button"
        className={loud ? BTN_PRI : BTN}
        disabled={busy}
        title="Tạo thay đổi yêu cầu từ kết quả quét + quyết định + trao đổi: phân tích / mô tả chức năng / TDD được cập nhật (bạn duyệt từng phần), việc code vào bước Chia task"
        onClick={() =>
          start(async () => {
            const r = await applyImpactAction(taskId)
            setMsg(r.ok ? '' : r.message)
            if (r.crBase || r.crId) router.push(`/m/coding/${featureId}/changes/${r.crBase || r.crId}`)
            else router.refresh()
          })
        }
      >
        {busy ? 'Đang tạo thay đổi yêu cầu…' : 'Áp dụng vào việc'}
      </button>
      {msg && <span className="text-[12px] text-crit">{msg}</span>}
    </span>
  )
}
