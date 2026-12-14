'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'

import { BTN, BTN_PRI } from '../code-review/ui'
import { applyImpactAction } from './actions'
import { Help } from './help'

/**
 * An impact scan's way into the work: "Áp dụng vào việc" makes a change
 * request of its findings, decisions and discussion; once made, a link to it.
 */
export function ImpactApply({ featureId, taskId, cr, loud = true, small = false }: { featureId: number; taskId: number; cr?: { id: string; base: string }; loud?: boolean; small?: boolean }) {
  const sm = small ? ' shrink-0 !py-1 text-[12px]' : ''
  const router = useRouter()
  const [busy, start] = useTransition()
  const [msg, setMsg] = useState('')
  if (cr)
    return (
      <Link href={`/m/coding/${featureId}/changes/${cr.base || cr.id}`} className={BTN + sm}>
        Đã chuyển thành {cr.id} →
      </Link>
    )
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        type="button"
        className={(loud ? BTN_PRI : BTN) + sm}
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
        {busy ? 'Đang tạo…' : 'Áp dụng vào việc'}
      </button>
      <Help text="Tạo một yêu cầu thay đổi (ghi vào thư mục chung) từ kết quả quét, quyết định đã chốt và trao đổi sau báo cáo, rồi chạy agent thay đổi tìm chỗ phải sửa trong tài liệu. Dùng khi đã chốt xong các điểm cần xử lý từ code mới master." />
      {msg && <span className="text-[12px] text-crit">{msg}</span>}
    </span>
  )
}
