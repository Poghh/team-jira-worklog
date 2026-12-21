'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'

import type { SyncEntry } from '@/lib/modules/coding/sync-history'

import { BACK_BTN, BTN, CARD, Markdown } from '../../../code-review/ui'
import { ImpactApply } from '../../impact-apply'
import { usePoll } from '../../use-poll'

const when = (s: number) => new Date(s * 1000).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric' })

function verdict(e: SyncEntry): { cls: string; text: string } {
  if (e.state === 'running') return { cls: 'bg-accent-soft text-accent-ink', text: 'Đang quét…' }
  if (e.state === 'failed') return { cls: 'bg-crit-soft text-crit', text: 'Quét lỗi' }
  if (e.state === 'question') return { cls: 'bg-warn-soft text-warn', text: 'Agent đang hỏi' }
  if (e.state !== 'reported') return { cls: 'bg-surface-2 text-ink-2', text: 'Chưa quét' }
  return e.followups.length ? { cls: 'bg-warn-soft text-warn', text: `${e.followups.length} việc cần xử lý` } : { cls: 'bg-good-soft text-good', text: '✓ Không ảnh hưởng' }
}

const CHECK = {
  clean: { cls: 'text-good', text: '✓ không ảnh hưởng' },
  changed: { cls: 'text-warn', text: '✎ đã sửa theo — chờ duyệt' },
  ask: { cls: 'text-warn', text: '? cần bạn quyết' },
  unknown: { cls: 'text-ink-2', text: '• đã trả lời' },
  running: { cls: 'text-accent-ink', text: '… đang kiểm tra' },
} as const

/** The list of syncs (newest first); one opened shows what came in, the scan's report and the tasks' checks. */
export function SyncsScreen({ feature: f, entries }: { feature: { id: number; jiraKey: string; title: string }; entries: SyncEntry[] }) {
  const router = useRouter()
  const featureId = f.id
  const [open, setOpen] = useState<number | null>(entries[0]?.taskId ?? null)
  // A scan in progress: the page follows it.
  const live = entries.some((e) => e.state === 'running' || e.checks.some((c) => c.verdict === 'running'))
  usePoll(live, 8000)
  return (
    <div className="mx-auto flex max-w-[1100px] flex-col gap-4 px-4 py-6">
      <header className="flex flex-col gap-2 border-b border-line pb-4">
        <Link href={`/m/coding/${f.id}`} className={BACK_BTN}>
          ← {f.jiraKey} {f.title}
        </Link>
        <h1 className="text-[22px] font-semibold tracking-tight">
          <span className="font-mono font-normal text-ink-3">{f.jiraKey}</span> Lịch sử đồng bộ code mới
        </h1>
        <p className="text-[12.5px] text-ink-3">Mỗi lần code mới từ master (iOS Classic: develop) vào nhánh của việc: repo nào, những commit nào, agent quét thấy ảnh hưởng gì, và các task code kiểm tra lại ra sao.</p>
      </header>
      {!entries.length && <div className={CARD + ' text-[13px] text-ink-3'}>Chưa có lần đồng bộ nào được quét.</div>}
      {entries.map((e) => {
        const v = verdict(e)
        const isOpen = open === e.taskId
        const commits = e.repos.reduce((n, r) => n + r.count, 0)
        return (
          <section key={e.taskId} className={CARD + ' flex flex-col gap-3'}>
            <button type="button" aria-expanded={isOpen} className="flex flex-wrap items-center gap-2 text-left" onClick={() => setOpen(isOpen ? null : e.taskId)}>
              <span className="text-[12.5px] text-ink-3">{when(e.at)}</span>
              <span className="text-[14px] font-semibold">{e.repos.map((r) => r.name).join(' + ')}</span>
              {e.when === 'before' && <span className="rounded bg-surface-2 px-1.5 py-[1px] text-[11px] text-ink-2">quét trước khi sync</span>}
              {e.when === 'after' && <span className="text-[12px] text-ink-3">{commits} commit mới</span>}
              <span className={'rounded-full px-2 py-[1px] text-[12px] font-semibold ' + v.cls}>{v.text}</span>
              {e.checks.length > 0 && <span className="text-[12px] text-ink-3">· {e.checks.length} task kiểm tra lại</span>}
              {e.cr && <span className="rounded bg-accent-soft px-1.5 py-[1px] text-[11px] font-semibold text-accent-ink">→ {e.cr.id}</span>}
              <span aria-hidden className="ml-auto text-ink-3">{isOpen ? '▾' : '▸'}</span>
            </button>
            {e.summary && <p className="text-[13px] text-ink-2">{e.summary}</p>}
            {isOpen && (
              <div className="flex flex-col gap-3 border-t border-line pt-3">
                {e.when === 'after' &&
                  e.repos.map((r) => (
                    <div key={r.name} className="flex flex-col gap-1 text-[12.5px]">
                      <span>
                        <b>{r.name}</b> · nhánh <span className="font-mono">{r.branch}</span> ← <span className="font-mono">{r.source}</span> ·{' '}
                        <span className="font-mono text-ink-3">
                          {r.from.slice(0, 9)}..{r.to.slice(0, 9)}
                        </span>{' '}
                        · {r.count} commit
                      </span>
                      {r.subjects.length > 0 && (
                        <ul className="ml-4 list-disc font-mono text-[11.5px] text-ink-2">
                          {r.subjects.map((s) => (
                            <li key={s}>{s}</li>
                          ))}
                          {r.count > r.subjects.length && <li className="list-none text-ink-3">… và {r.count - r.subjects.length} commit khác</li>}
                        </ul>
                      )}
                    </div>
                  ))}
                {e.followups.length > 0 && (
                  <div className="flex flex-col gap-1 rounded-md border border-warn/40 bg-warn-soft px-3 py-2 text-[12.5px]">
                    <b>Việc cần xử lý thêm</b>
                    {e.followups.map((x, i) => (
                      <span key={i}>
                        • [{x.repo}] <b>{x.title}</b>
                        {x.note ? ` — ${x.note}` : ''}
                      </span>
                    ))}
                  </div>
                )}
                {e.checks.length > 0 && (
                  <div className="flex flex-col gap-2.5 text-[12.5px]">
                    <b>Task code kiểm tra lại sau khi rebase</b>
                    {e.checks.map((c) => (
                      // Title and verdict on one line, the summary under them at full width (a long title left it a thin column).
                      <div key={`${c.taskId}-${c.at}`} className="flex min-w-0 flex-col gap-0.5">
                        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                          <Link href={`/m/coding/t/${c.taskId}`} className="min-w-0 font-medium underline-offset-2 hover:underline">
                            {c.title}
                          </Link>
                          <span className={'shrink-0 font-semibold ' + CHECK[c.verdict].cls}>{CHECK[c.verdict].text}</span>
                        </div>
                        {c.summary && (
                          <div className="min-w-0 break-words text-ink-2">
                            <Markdown text={c.summary} />
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                {e.report ? (
                  <details className="text-[13px]">
                    <summary className="cursor-pointer font-semibold">Báo cáo đầy đủ của agent</summary>
                    <div className="mt-2">
                      <Markdown text={e.report} doc />
                    </div>
                  </details>
                ) : null}
                {e.decisions.length > 0 && (
                  <div className="flex flex-col gap-1 rounded-md border border-good/40 bg-good-soft/50 px-3 py-2 text-[12.5px]">
                    <b>Quyết định đã chốt</b>
                    {e.decisions.map((x, i) => (
                      <span key={i}>
                        • <b>{x.title}</b> — {x.text}
                      </span>
                    ))}
                  </div>
                )}
                <div className="flex flex-wrap gap-2">
                  {(e.followups.length > 0 || e.decisions.length > 0 || e.cr) && e.state === 'reported' && <ImpactApply featureId={featureId} taskId={e.taskId} cr={e.cr} />}
                  <Link href={`/m/coding/t/${e.taskId}`} className={BTN}>
                    Mở task quét
                  </Link>
                </div>
              </div>
            )}
          </section>
        )
      })}
    </div>
  )
}
