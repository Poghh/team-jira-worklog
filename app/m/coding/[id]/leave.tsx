'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'

import { TASK_STATE_LABEL, type TaskState } from '@/lib/modules/coding/model'

import { Ago, BTN, BTN_LG, BTN_PRI, INPUT, Markdown } from '../../code-review/ui'
import { leaveFeatureAction, rejoinFeatureAction, seenLeftAction } from '../actions'
import { ConfirmDialog } from '../confirm'

/** A teammate who left the work: their note and what they worked on (their status file). */
export interface LeftMate {
  member: string
  at: string
  note: string
  tasks: Array<{
    id: number
    title: string
    jiraKey: string
    mode: string
    state: string
    branch: string
    summary: string
    /** This machine's task they carried on (gave back when leaving): its id here. */
    mine?: number
    repoId: string
  }>
}

const stateLabel = (s: string) => TASK_STATE_LABEL[s as TaskState] ?? s
const epoch = (iso: string) => Math.floor(Date.parse(iso) / 1000) || 0

/** «Rời việc này»: for whoever came to help (a bug, some UI, cover while away) and is done — with a handover note. */
export function LeaveButton({ featureId }: { featureId: number }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState('')
  const [err, setErr] = useState('')
  const [busy, start] = useTransition()
  return (
    <>
      <button type="button" className={BTN_LG} onClick={() => setOpen(true)}>
        Rời việc này
      </button>
      {open && (
        <ConfirmDialog
          title="Rời việc này"
          intro="Dùng khi bạn vào hỗ trợ (sửa bug, code UI, làm thay lúc người làm chính nghỉ…) và đã xong."
          rows={[]}
          notes={[
            'Agent soạn bàn giao từ những gì máy bạn đã làm: từng task, commit trên origin, file đã đổi, tài liệu đã đăng, quyết định bạn ghi, trao đổi gần nhất (mất khoảng một phút, tốn ít token). Soạn không được thì chưa rời.',
            'Code phải đã commit và push hết — người làm tiếp chỉ thấy code trên origin.',
            'Task bạn nhận làm tiếp của đồng đội tự trả lại cho họ. Task bạn tạo vẫn hiện cho team, kèm kết quả và trao đổi gần nhất, để họ nhận làm tiếp.',
            'Việc được cất khỏi danh sách đang làm ở máy bạn (agent dừng). Jira giữ nguyên. Cần quay lại thì mở việc, bấm «Vào lại».',
          ]}
          busy={busy}
          error={err}
          actions={[
            {
              label: 'Rời việc',
              busyLabel: 'Agent đang soạn bàn giao…',
              primary: true,
              onClick: () =>
                start(async () => {
                  const r = await leaveFeatureAction(featureId, note)
                  if (!r.ok) return setErr(r.message)
                  setOpen(false)
                  router.refresh()
                }),
            },
          ]}
          onClose={() => setOpen(false)}
        >
          <label className="flex flex-col gap-1 text-[12.5px]">
            <span className="font-medium">Ghi thêm cho người làm chính (không bắt buộc)</span>
            <textarea
              autoFocus
              className={INPUT + ' min-h-[72px]'}
              placeholder="Điều agent không tự biết: đã hẹn ai, việc nói miệng… Phần đã làm agent tự ghi."
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
        </ConfirmDialog>
      )}
    </>
  )
}

/** This machine left the work: said so, with the way back. */
export function LeftBanner({ featureId, left }: { featureId: number; left: { at: string; note: string } }) {
  const router = useRouter()
  const [busy, start] = useTransition()
  return (
    <section className="flex flex-wrap items-center gap-2 rounded-[10px] border border-line bg-surface-2 px-3.5 py-2 text-[12.5px]">
      <span className="min-w-0 flex-1">
        Bạn đã rời việc này <Ago epoch={epoch(left.at)} /> — agent ở máy này không chạy.
        {left.note && (
          <details className="mt-1">
            <summary className="cursor-pointer text-ink-2">Bàn giao đã gửi</summary>
            <Markdown text={left.note} />
          </details>
        )}
      </span>
      <button
        type="button"
        className={BTN_PRI}
        disabled={busy}
        onClick={() =>
          start(async () => {
            await rejoinFeatureAction(featureId)
            router.refresh()
          })
        }
      >
        Vào lại
      </button>
    </section>
  )
}

/**
 * Teammates who left the work since this machine last looked: their handover note and every task they worked on —
 * where it stands, and how to carry it on here.
 */
export function LeftMatesBanner({ featureId, mates, onTake }: { featureId: number; mates: LeftMate[]; onTake: (member: string, id: number) => void }) {
  const router = useRouter()
  const [busy, start] = useTransition()
  if (!mates.length) return null
  return (
    <>
      {mates.map((m) => (
        <section key={m.member} aria-label={`${m.member} đã rời việc`} className="flex flex-col gap-1.5 rounded-[10px] border border-blue/40 bg-blue-soft/40 px-3.5 py-2.5 text-[12.5px]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded bg-blue-soft px-1.5 py-[1px] text-[11px] font-semibold text-blue-ink">{m.member}</span>
            <b>đã rời việc này</b>
            <Ago epoch={epoch(m.at)} />
            <button
              type="button"
              className={BTN + ' ml-auto !py-1 text-[12px]'}
              disabled={busy}
              onClick={() =>
                start(async () => {
                  await seenLeftAction(featureId, m.member, m.at)
                  router.refresh()
                })
              }
            >
              Đã xem
            </button>
          </div>
          {m.note && (
            <div className="rounded border border-line bg-surface px-2.5 py-1.5">
              <div className="mb-1 text-[11.5px] font-semibold text-ink-3">Bàn giao (agent soạn từ việc {m.member} đã làm)</div>
              <Markdown text={m.note} />
            </div>
          )}
          {m.tasks.length > 0 && <div className="text-[12px] font-medium text-ink-2">{m.member} đã làm:</div>}
          {m.tasks.map((t) => (
            <div key={t.id} className="flex flex-col gap-0.5 border-t border-line/60 pt-1 first:border-t-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 truncate">
                  {t.jiraKey && <span className="font-mono text-ink-3">{t.jiraKey} </span>}
                  {t.title}
                  {t.branch && <span className="font-mono text-[11.5px] text-ink-3"> · {t.branch}</span>}
                </span>
                <span className="text-[11.5px] text-ink-2">{stateLabel(t.state)}</span>
                {t.mine ? (
                  <Link href={`/m/coding/t/${t.mine}`} className={BTN + ' !py-1 text-[12px]'}>
                    Mở task của bạn
                  </Link>
                ) : t.state !== 'merged' && t.state !== 'reported' ? (
                  <button type="button" className={BTN + ' !py-1 text-[12px]'} disabled={busy || !t.repoId} title={t.repoId ? 'Tạo task cùng nhánh / tài liệu ở máy bạn, kèm kết quả và trao đổi gần nhất' : 'Máy này chưa có repo của task'} onClick={() => onTake(m.member, t.id)}>
                    Nhận làm tiếp
                  </button>
                ) : null}
              </div>
              {t.summary && <div className="line-clamp-2 text-[12px] text-ink-2">{t.summary}</div>}
            </div>
          ))}
        </section>
      ))}
    </>
  )
}
