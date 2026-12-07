'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useTransition, useState } from 'react'

import type { Screen } from '@/lib/modules/coding/model'
import type { SketchState } from '@/lib/modules/coding/runner'

import { BACK_BTN, BTN, BTN_PRI, CARD } from '../../../code-review/ui'
import { chooseSketchAction, mockupScreenAction, setNoMockupAction, sketchAction } from '../../actions'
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
  sketch,
  sketching,
}: {
  feature: { id: number; jiraKey: string; title: string }
  app: { repoId: string; name: string }
  screen: Screen
  status: keyof typeof STATUS
  images: string[]
  task: { id: number; title: string; state: string } | null
  sketch: SketchState | null
  sketching: boolean
}) {
  const router = useRouter()
  const [busy, start] = useTransition()
  const [msg, setMsg] = useState('')
  const brief = [`Màn: ${sc.name} (${sc.change === 'new' ? 'mới' : 'chỉnh sửa'})`, sc.what, sc.states.length ? `Trạng thái cần hình: ${sc.states.join('; ')}` : '', sc.reach ? `Vào tới màn: ${sc.reach}` : ''].filter(Boolean).join('\n')
  const img = (n: string) => `/api/coding/file?featureId=${f.id}&rel=${encodeURIComponent(`docs/mockups/${n}`)}`
  const file = (rel: string) => `/api/coding/file?featureId=${f.id}&rel=${encodeURIComponent(rel)}&v=${sketch?.round ?? 0}`
  // A sketch being drawn: the page follows it.
  useEffect(() => {
    if (!sketching) return
    const id = setInterval(() => router.refresh(), 5000)
    return () => clearInterval(id)
  }, [sketching, router])
  const chosen = sketch?.options.find((o) => o.option === sketch.chosen)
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
          <h2 className="text-[14px] font-semibold">1. Phác thảo bố cục</h2>
          {sketch && <span className="text-[12px] text-ink-3">vòng {sketch.round}{chosen ? ` · đã chốt ${chosen.option}` : ''}</span>}
          {sketching && <span className="flex items-center gap-1.5 text-[12px] text-accent-ink"><span aria-hidden className="size-2 animate-pulse rounded-full bg-accent" />agent đang phác thảo…</span>}
        </div>
        <p className="text-[12.5px] text-ink-3">Agent vẽ nhanh 2–3 wireframe (chưa code, rẻ và nhanh) để bạn xem, góp ý chỉnh, rồi chốt một bố cục. Sau đó mới code mockup thật theo bố cục đã chốt.</p>
        {sketch && sketch.options.length > 0 && (
          <>
            {sketch.reply && <p className="rounded-md bg-surface-2 px-3 py-2 text-[12.5px]">{sketch.reply}</p>}
            <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
              {sketch.options.map((o) => (
                <figure key={o.option} className={'flex flex-col gap-1.5 rounded-md border p-2 ' + (sketch.chosen === o.option ? 'border-good ring-1 ring-good' : 'border-line')}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={file(o.file)} alt={`Phác thảo ${o.option}`} className="h-[420px] w-full rounded bg-white object-contain" />
                  <figcaption className="text-[12.5px]">
                    <b>{o.option}</b> — {o.title}
                  </figcaption>
                  {sketch.chosen === o.option ? (
                    <span className="text-center text-[12px] font-semibold text-good">✓ Đã chốt</span>
                  ) : (
                    <button
                      type="button"
                      className={BTN + ' !py-1 text-[12px]'}
                      disabled={busy || sketching}
                      onClick={() =>
                        start(async () => {
                          const r = await chooseSketchAction(f.id, app.repoId, sc.name, o.option)
                          setMsg(r.ok ? '' : r.message)
                          router.refresh()
                        })
                      }
                    >
                      Chốt phác thảo {o.option}
                    </button>
                  )}
                </figure>
              ))}
            </div>
          </>
        )}
        {!sketching && (
          <MockupAsk
            featureId={f.id}
            screen={sc.name}
            busy={busy}
            title={sketch ? 'Góp ý / chỉnh phác thảo' : 'Ghi chú cho agent phác thảo (không bắt buộc)'}
            label={sketch ? 'Gửi góp ý — vẽ lại' : 'Cho agent phác thảo'}
            placeholder={sketch ? 'Vd: B nhưng đưa nút Xong lên thanh tiêu đề; bỏ dòng mô tả; thêm trạng thái trống… Dán / kéo ảnh tham khảo vào đây.' : undefined}
            onSend={(extra) =>
              start(async () => {
                const r = await sketchAction(f.id, app.repoId, sc.name, sketch ? `Góp ý của người dùng:${extra || ' (không ghi gì — vẽ lại cho gọn hơn)'}` : `${brief}${extra}`)
                setMsg(r.ok ? '' : r.message)
                router.refresh()
              })
            }
          />
        )}
      </section>

      <section className={CARD + ' flex flex-col gap-2'}>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[14px] font-semibold">2. Code mockup thật</h2>
          {task && (
            <Link href={`/m/coding/t/${task.id}`} className={BTN + ' ml-auto !py-1 text-[12px]'}>
              Mở task mockup ({task.state}) →
            </Link>
          )}
        </div>
        <p className="text-[12.5px] text-ink-3">
          {chosen ? `Code UI thật theo phác thảo ${chosen.option} đã chốt, trên nhánh mockup, tự chụp bằng test — bạn xem và chốt trên trang task.` : 'Nên chốt một phác thảo ở bước 1 trước. Không có phác thảo thì agent tự đề xuất 2–3 cách bố trí, code thật rồi chụp.'}
        </p>
        <MockupAsk
          featureId={f.id}
          screen={sc.name}
          busy={busy}
          title="Ghi chú thêm cho agent mockup (không bắt buộc)"
          label={chosen ? `Code mockup theo phác thảo ${chosen.option}` : 'Code mockup (chưa chốt phác thảo)'}
          onSend={(extra) =>
            start(async () => {
              const follow = chosen ? `\nTheo phác thảo đã chốt (phương án ${chosen.option}: ${chosen.title}): \`${chosen.file}\` trong thư mục chung — code đúng bố cục này (một phương án, không cần đề xuất thêm), dùng component / style thật của app.` : ''
              const r = await mockupScreenAction(f.id, app.repoId, `${brief}${follow}${extra}`)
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
