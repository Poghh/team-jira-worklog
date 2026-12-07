'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useTransition, useState } from 'react'

import type { Screen } from '@/lib/modules/coding/model'

import { BACK_BTN, BTN, CARD } from '../../../code-review/ui'
import { mockupScreenAction, setNoMockupAction } from '../../actions'
import { MockupAsk } from '../feature'

const STATUS = {
  missing: { cls: 'bg-crit-soft text-crit', text: 'thiếu mockup' },
  done: { cls: 'bg-good-soft text-good', text: '✓ có mockup trong tài liệu' },
  skipped: { cls: 'bg-surface-2 text-ink-2', text: 'không cần mockup' },
} as const

/** A screen's mockup page: the full description, its images so far, and what to send the mockup agent. */
export function MockupScreen({
  feature: f,
  app,
  screen: sc,
  status,
  images,
  task,
}: {
  feature: { id: number; jiraKey: string; title: string }
  app: { repoId: string; name: string }
  screen: Screen
  status: keyof typeof STATUS
  images: string[]
  task: { id: number; title: string; state: string } | null
}) {
  const router = useRouter()
  const [busy, start] = useTransition()
  const [msg, setMsg] = useState('')
  const brief = [`Màn: ${sc.name} (${sc.change === 'new' ? 'mới' : 'chỉnh sửa'})`, sc.what, sc.states.length ? `Trạng thái cần hình: ${sc.states.join('; ')}` : '', sc.reach ? `Vào tới màn: ${sc.reach}` : ''].filter(Boolean).join('\n')
  const img = (n: string) => `/api/coding/file?featureId=${f.id}&rel=${encodeURIComponent(`docs/mockups/${n}`)}`
  return (
    <div className="mx-auto flex max-w-[1100px] flex-col gap-4 px-4 py-6">
      <header className="flex flex-col gap-2 border-b border-line pb-4">
        <Link href={`/m/coding/${f.id}?step=spec`} className={BACK_BTN}>
          ← {f.jiraKey} · Mô tả chức năng
        </Link>
        <h1 className="flex flex-wrap items-center gap-2 text-[22px] font-semibold tracking-tight">
          <span className={'rounded px-1.5 py-[1px] text-[12px] font-semibold ' + (sc.change === 'new' ? 'bg-accent-soft text-accent-ink' : 'bg-warn-soft text-warn')}>{sc.change === 'new' ? 'Mới' : 'Sửa'}</span>
          {sc.name}
          <span className={'rounded px-1.5 py-[1px] text-[12px] font-semibold ' + STATUS[status].cls}>{STATUS[status].text}</span>
        </h1>
        <span className="text-[13px] text-ink-3">{app.name}</span>
      </header>

      <section className={CARD + ' flex flex-col gap-1.5 text-[13px]'}>
        <h2 className="text-[14px] font-semibold">Màn này</h2>
        <p className="text-ink">{sc.what}</p>
        {sc.states.length > 0 && (
          <div>
            <span className="text-ink-3">Trạng thái cần hình:</span>
            <ul className="ml-5 list-disc text-ink-2">
              {sc.states.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
          </div>
        )}
        {sc.reach && (
          <p>
            <span className="text-ink-3">Vào màn:</span> <span className="text-ink-2">{sc.reach}</span>
          </p>
        )}
      </section>

      {images.length > 0 && (
        <section className={CARD + ' flex flex-col gap-2'}>
          <h2 className="text-[14px] font-semibold">Ảnh của màn · {images.length}</h2>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-2">
            {images.map((n) => (
              <figure key={n} className="flex flex-col gap-1 rounded-md border border-line p-1.5">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={img(n)} alt={n} className="h-[280px] w-full rounded bg-white object-contain" />
                <figcaption className="truncate font-mono text-[11px] text-ink-3">{n.includes('--') ? `phương án ${n.split('--')[1].replace(/\.(png|jpe?g)$/i, '')}` : n}</figcaption>
              </figure>
            ))}
          </div>
        </section>
      )}

      <section className={CARD + ' flex flex-col gap-2'}>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[14px] font-semibold">Làm mockup</h2>
          {task && (
            <Link href={`/m/coding/t/${task.id}`} className={BTN + ' ml-auto !py-1 text-[12px]'}>
              Mở task mockup ({task.state}) →
            </Link>
          )}
        </div>
        <p className="text-[12.5px] text-ink-3">Agent tự đề xuất 2–3 cách bố trí, code thật trên nhánh mockup, tự chụp bằng test — bạn xem, trao đổi và chốt trên trang task. Ghi chú và ảnh ở dưới được gửi kèm (ảnh lưu vào docs/refs/).</p>
        <MockupAsk
          featureId={f.id}
          screen={sc.name}
          busy={busy}
          onSend={(extra) =>
            start(async () => {
              const r = await mockupScreenAction(f.id, app.repoId, `${brief}${extra}`)
              if (!r.taskId) return setMsg(r.message)
              router.push(`/m/coding/t/${r.taskId}${r.needsStart ? '?start=1' : ''}`)
            })
          }
        />
        <div className="flex items-center gap-2 border-t border-line pt-2 text-[12.5px]">
          <span className="min-w-0 flex-1 text-ink-3">Màn này không cần hình (chỉ đổi logic / một chữ trên màn đang có)?</span>
          <button
            type="button"
            className={BTN + ' !py-1 text-[12px]'}
            disabled={busy}
            onClick={() =>
              start(async () => {
                const r = await setNoMockupAction(f.id, app.name, sc.name, status !== 'skipped')
                if (!r.ok) setMsg(r.message)
                router.refresh()
              })
            }
          >
            {status === 'skipped' ? 'Cần mockup lại' : 'Không cần mockup'}
          </button>
        </div>
        {msg && <span className="text-[12px] text-crit">{msg}</span>}
      </section>
    </div>
  )
}
