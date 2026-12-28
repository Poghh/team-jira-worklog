'use client'

import { useEffect, useState } from 'react'

import { LoadingPanel } from '@/app/skeleton'

import { Ago, CARD } from '../../../code-review/ui'
import { type AnswerRound, type PastAnswer, answersCount } from '@/lib/modules/coding/past-answers'
import { pastAnswersAction } from '../../actions'

const VERDICT: Record<PastAnswer['verdict'], { label: string; cls: string }> = {
  fix: { label: 'Sửa', cls: 'bg-accent-soft text-accent-ink' },
  keep: { label: 'Không sửa', cls: 'bg-surface-2 text-ink-2' },
  own: { label: 'Theo ý bạn', cls: 'bg-warn-soft text-warn' },
}

function Round({ r }: { r: AnswerRound }) {
  return (
    <ul className="flex flex-col gap-2">
      {r.items.map((x) => (
        <li key={x.commentId} className="grid grid-cols-[84px_1fr] items-start gap-x-2 text-[12.5px]">
          <span className={'justify-self-start rounded-full px-2 py-[1px] text-[11.5px] font-medium ' + VERDICT[x.verdict].cls}>{VERDICT[x.verdict].label}</span>
          <div className="flex min-w-0 flex-col gap-0.5">
            <span>{x.question || x.point || (x.commentId < 0 ? `Điểm Code review #${-x.commentId}` : `Comment ${x.commentId}`)}</span>
            {x.answer && <span className="whitespace-pre-wrap text-ink-3">Bạn chọn: {x.answer}</span>}
          </div>
        </li>
      ))}
    </ul>
  )
}

/** What the user already answered on the review points, to look back at: the last sending first, the older ones folded. */
export function PastAnswers({ taskId, stamp, pendingOnly = false }: { taskId: number; /** Read again when it changes. */ stamp: string; /** Only what the agent is working from now. */ pendingOnly?: boolean }) {
  const [rounds, setRounds] = useState<AnswerRound[] | null>(null)
  useEffect(() => {
    let live = true
    void pastAnswersAction(taskId).then(
      (r) => live && setRounds(r),
      () => live && setRounds((x) => x ?? []),
    )
    return () => {
      live = false
    }
  }, [taskId, stamp])
  if (!rounds) return pendingOnly ? null : <LoadingPanel title="Bạn đã trả lời" lines={1} />
  const [last, ...older] = pendingOnly ? rounds.filter((r) => r.pending) : rounds
  if (!last) return null
  return (
    <details className={CARD} open={last.pending || undefined}>
      <summary className="cursor-pointer text-[13px]">
        <b>Bạn đã trả lời</b> <span className="text-ink-3">· lần gần nhất <Ago epoch={last.at} /></span> · {answersCount(last.items)}
        {last.pending && <span className="text-accent-ink"> · agent đang làm theo</span>}
      </summary>
      <div className="mt-2 flex flex-col gap-3">
        <Round r={last} />
        {older.length > 0 && (
          <details>
            <summary className="cursor-pointer text-[12.5px] text-ink-2">Các lần trước ({older.length})</summary>
            <div className="mt-2 flex max-h-96 flex-col gap-3 overflow-auto">
              {older.map((r) => (
                <div key={r.id} className="flex flex-col gap-1.5 border-t border-line pt-2">
                  <span className="text-[12px] text-ink-3">
                    {new Date(r.at * 1000).toLocaleString('vi-VN', { dateStyle: 'short', timeStyle: 'short' })} · {answersCount(r.items)}
                  </span>
                  <Round r={r} />
                </div>
              ))}
            </div>
          </details>
        )}
      </div>
    </details>
  )
}
