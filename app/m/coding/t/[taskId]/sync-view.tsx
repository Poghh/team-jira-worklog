'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState, useTransition } from 'react'

import { BTN, BTN_PRI, CARD, INPUT } from '../../../code-review/ui'
import { type ResolveView, type SyncView, abortSyncAction, commitSyncAction, continueSyncAction, pushSyncAction, syncViewAction } from '../../actions'
import { ConfirmDialog } from '../../confirm'
import { Help } from '../../help'
import { ImpactCard, ResolveFiles } from './resolve-view'

/**
 * A sync task (new code brought into a work's branch, rules §2): where the rebase / merge stands in its worktree —
 * the commit in hand, its conflicted files and what the agent decided, the commits already replayed — then the push.
 */
export function SyncPanel({ taskId, running, stamp, onChanged }: { taskId: number; running: boolean; stamp: string; onChanged: () => Promise<void> }) {
  const [v, setV] = useState<SyncView | null>(null)
  const [rv, setRv] = useState<ResolveView | null>(null)
  const [pick, setPick] = useState('')
  const [message, setMessage] = useState('')
  const [msg, setMsg] = useState('')
  const [ask, setAsk] = useState<'push' | 'abort' | null>(null)
  const [busy, start] = useTransition()
  const load = useCallback(async () => {
    const r = await syncViewAction(taskId)
    if (r.ok && r.data) {
      setV(r.data)
      setRv(r.resolve ?? null)
      setMessage((m) => m || r.resolve?.message || '')
    } else setMsg(r.message)
  }, [taskId])
  useEffect(() => {
    void load()
  }, [load, stamp, running])
  const act = (fn: () => Promise<{ ok: boolean; message: string }>) =>
    start(async () => {
      const r = await fn()
      setMsg(r.message)
      setAsk(null)
      await onChanged()
      await load()
    })

  if (!v) return <div className={CARD + ' text-[12.5px] text-ink-3'}>{msg || 'Đang đọc worktree…'}</div>
  const rebase = v.op === 'rebase'
  const open = rv?.files.filter((f) => f.open) ?? []
  const pushed = Boolean(v.pushedSha)
  // 0 settle the conflicts · 1 commit the merge (merge only) · 2 push · 3 done.
  const at = pushed ? 3 : v.done ? 2 : v.toCommit ? 1 : 0
  const steps = rebase ? ['Sửa conflict từng commit', 'Rebase xong', 'Push --force-with-lease', 'Xong'] : ['Sửa conflict', 'Commit merge', 'Push', 'Xong']
  const files = (rv?.files.length ?? 0) + (rv?.extra.length ?? 0)
  return (
    <section aria-labelledby="sy-h" className={CARD + ' flex flex-col gap-3'}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="sy-h" className="text-[14px] font-semibold">
          {rebase ? `Rebase ${v.target} lên ${v.onto}` : `Merge ${v.onto} vào ${v.target}`}
        </h2>
        <span className="rounded-full bg-surface-2 px-2 py-[1px] text-[11.5px] text-ink-2">{v.level === 'parent' ? 'nhánh cha' : 'nhánh task'}</span>
        {rebase && v.pause && <span className="rounded-full bg-blue-soft px-2 py-[1px] text-[11.5px] text-blue">dừng duyệt từng commit</span>}
        {v.codeTaskId && (
          <Link href={`/m/coding/t/${v.codeTaskId}`} className="text-[12px] text-accent-ink hover:underline">
            task của nhánh →
          </Link>
        )}
        <button type="button" className="ml-auto text-[12px] text-ink-3 hover:text-ink" disabled={busy} onClick={() => void load()}>
          Tải lại
        </button>
      </div>

      <ol className="grid grid-cols-2 gap-1.5 md:grid-cols-4" aria-label="Các bước">
        {steps.map((label, i) => (
          <li key={label} className={'flex items-center gap-2 rounded-[9px] border px-2.5 py-1.5 text-[12.5px] ' + (i < at ? 'border-good/40 bg-good-soft/50 text-good' : i === at ? 'border-accent/60 bg-accent-soft/60 font-medium text-accent-ink' : 'border-line text-ink-3')}>
            <span className={'grid size-5 shrink-0 place-items-center rounded-full text-[11px] font-semibold ' + (i < at ? 'bg-good text-white' : i === at ? 'bg-accent text-white' : 'bg-surface-2')}>{i < at ? '✓' : i + 1}</span>
            <span className="truncate">{label}</span>
          </li>
        ))}
      </ol>

      {rebase && (v.step || v.steps.length > 0) && (
        <div className="flex flex-col gap-1 rounded-md border border-line bg-surface-2/40 px-3 py-2 text-[12.5px]">
          {v.step && (
            <span>
              Đang áp lại commit <b>{v.step.n}/{v.step.total}</b> <span className="font-mono text-ink-2">{v.step.sha.slice(0, 9)}</span> {v.step.subject}
            </span>
          )}
          {v.steps.filter((x) => x.sha !== v.step?.sha).length > 0 && (
            <details>
              <summary className="cursor-pointer text-ink-3">Commit đã sửa conflict trước đó ({v.steps.filter((x) => x.sha !== v.step?.sha).length})</summary>
              <ul className="mt-1 flex flex-col gap-0.5">
                {v.steps
                  .filter((x) => x.sha !== v.step?.sha)
                  .map((x) => (
                    <li key={x.sha} className="flex gap-2 text-ink-2">
                      <span className="text-good">✓</span>
                      <span className="font-mono text-ink-3">{x.sha.slice(0, 9)}</span>
                      <span className="min-w-0 truncate">{x.subject}</span>
                      <span className="shrink-0 text-ink-3">{x.files.length} file</span>
                    </li>
                  ))}
              </ul>
            </details>
          )}
        </div>
      )}

      {!v.inProgress && !v.done && !pushed && <p className="rounded-md bg-surface-2 px-3 py-2 text-[12.5px] text-ink-2">{running ? 'App đang chạy ' + (rebase ? 'rebase' : 'merge') + '…' : 'Chưa chạy — bấm «Cho agent làm».'}</p>}

      {v.awaiting && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-accent/50 bg-accent-soft/50 px-3 py-2 text-[12.5px]">
          <span className="min-w-0 flex-1">
            <b className="text-accent-ink">Chờ bạn duyệt commit {v.step ? `${v.step.n}/${v.step.total}` : 'này'}</b> — xem cách agent sửa từng file bên dưới. Chưa ổn thì nhắn agent sửa lại (ô trao đổi), ổn thì chạy tiếp.
          </span>
          <button type="button" className={BTN_PRI} disabled={busy || running} onClick={() => act(() => continueSyncAction(taskId))}>
            Duyệt & chạy tiếp
          </button>
          <Help text="App stage các file của commit này, chạy git rebase --continue; commit sau còn conflict thì giao agent (một lượt mới, tốn chi phí) và lại dừng chờ bạn." />
        </div>
      )}

      {rv && v.inProgress && (
        <>
          <ImpactCard view={rv} onPick={(f) => (setPick(f), document.getElementById('sy-files')?.scrollIntoView({ behavior: 'smooth', block: 'start' }))} />
          {files > 0 && (
            <div id="sy-files" className="flex scroll-mt-4 flex-col gap-2">
              <div className="text-[12.5px] text-ink-2">
                {rv.files.length - open.length}/{rv.files.length} file conflict{rebase && v.step ? ' của commit này' : ''} đã sửa
                {rv.extra.length > 0 && <span className="text-ink-3"> · +{rv.extra.length} file sửa thêm</span>}
              </div>
              <ResolveFiles taskId={taskId} view={rv} stamp={stamp} pick={pick || rv.files.find((f) => f.open)?.path || rv.files[0]?.path || rv.extra[0] || ''} onPick={setPick} />
            </div>
          )}
        </>
      )}

      {v.toCommit && (
        <div className="flex flex-col gap-1.5">
          <label className="text-[12px] text-ink-3" htmlFor="sy-msg">
            Message commit merge
          </label>
          <textarea id="sy-msg" rows={2} className={INPUT + ' font-mono text-[12.5px]'} value={message} onChange={(e) => setMessage(e.target.value)} />
          <div className="flex items-center gap-2">
            <button type="button" className={BTN_PRI} disabled={busy || running || !message.trim()} onClick={() => act(() => commitSyncAction(taskId, message))}>
              Commit merge
            </button>
          </div>
        </div>
      )}

      {v.done && rebase && <RebaseReview view={v} />}

      {v.done && !pushed && (
        <div className="flex flex-col gap-2 rounded-md border border-good/40 bg-good-soft/40 px-3 py-2 text-[12.5px]">
          <span>
            {rebase ? `Rebase xong — ${v.commits.length} commit của nhánh nằm trên origin/${v.onto}.` : `Đã commit merge origin/${v.onto}.`} Kiểm lại rồi push lên <b className="font-mono">{v.target}</b>.
          </span>
          {v.commits.length > 0 && (
            <details>
              <summary className="cursor-pointer text-ink-3">Commit sẽ push ({v.commits.length})</summary>
              <ul className="mt-1 flex flex-col gap-0.5 font-mono text-[12px] text-ink-2">
                {v.commits.map((c) => (
                  <li key={c} className="truncate">
                    {c}
                  </li>
                ))}
              </ul>
            </details>
          )}
          <div className="flex items-center gap-2">
            <button type="button" className={BTN_PRI} disabled={busy || running} onClick={() => setAsk('push')}>
              {rebase ? 'Push --force-with-lease…' : 'Push…'}
            </button>
            <Help text={rebase ? 'Push HEAD đè lên nhánh trên origin bằng --force-with-lease trên bản lúc bắt đầu đồng bộ: ai đó push thêm vào nhánh trong lúc này thì push bị từ chối, không mất code của họ.' : 'Push thường (fast-forward), không force.'} />
          </div>
        </div>
      )}

      {pushed && (
        <p className="rounded-md bg-good-soft/50 px-3 py-2 text-[12.5px] text-good">
          ✓ Đã push <span className="font-mono">{v.pushedSha.slice(0, 9)}</span> lên {v.target}.{v.level === 'parent' ? ' Các task đang làm giờ rebase từ nhánh cha (nút ở khung «Code mới» của việc).' : ''}
        </p>
      )}

      {(v.inProgress || (v.done && !pushed)) && (
        <div className="flex items-center gap-2">
          <button type="button" className={BTN + ' text-[12px]'} disabled={busy || running} onClick={() => setAsk('abort')}>
            Huỷ đồng bộ…
          </button>
        </div>
      )}

      {msg && <p className="text-[12.5px] text-ink-2">{msg}</p>}

      {ask === 'push' && (
        <ConfirmDialog
          title={rebase ? `Push --force-with-lease lên ${v.target}` : `Push lên ${v.target}`}
          intro={rebase ? 'Lịch sử nhánh trên origin được thay bằng bản đã rebase.' : 'Thêm merge commit lên nhánh trên origin.'}
          rows={[
            { label: 'Nhánh', value: v.target },
            { label: 'Commit', value: rebase ? `${v.commits.length} commit trên origin/${v.onto}` : `merge origin/${v.onto}` },
          ]}
          warnings={rebase && v.level === 'parent' ? ['Ai đang dùng nhánh cha này (máy khác) phải đưa bản local về origin sau khi push.'] : []}
          notes={v.codeTaskId ? ['Worktree của task tự về bản mới sau khi push.'] : []}
          busy={busy}
          actions={[{ label: rebase ? 'Push --force-with-lease' : 'Push', primary: true, onClick: () => act(() => pushSyncAction(taskId)) }]}
          onClose={() => setAsk(null)}
        />
      )}
      {ask === 'abort' && (
        <ConfirmDialog
          title="Huỷ đồng bộ"
          intro={`Huỷ ${rebase ? 'rebase' : 'merge'} trong worktree đồng bộ. Nhánh ${v.target} trên origin không đổi; phần agent đã sửa trong worktree này bị bỏ.`}
          rows={[]}
          busy={busy}
          actions={[{ label: 'Huỷ đồng bộ', primary: true, onClick: () => act(() => abortSyncAction(taskId)) }]}
          onClose={() => setAsk(null)}
        />
      )}
    </section>
  )
}

const RANGE: Record<string, { label: string; tone: string }> = {
  '=': { label: 'giữ nguyên', tone: 'bg-good-soft text-good' },
  '!': { label: 'đổi khi sửa conflict', tone: 'bg-warn-soft text-warn' },
  '<': { label: 'bỏ — master đã có', tone: 'bg-surface-2 text-ink-2' },
  '>': { label: 'mới', tone: 'bg-blue-soft text-blue' },
}

/**
 * Before the push of a rebase: every commit of the branch before / after (patch against patch — which ones the
 * conflicts changed, which were dropped), and for each commit that stopped in conflict, what the agent decided.
 */
function RebaseReview({ view: v }: { view: SyncView }) {
  const changed = v.range.filter((e) => e.status === '!').length
  const dropped = v.range.filter((e) => e.status === '<').length
  const behavior = v.steps.filter((x) => x.impact?.level === 'behavior').length
  return (
    <section aria-labelledby="sy-review" className="flex flex-col gap-2.5 rounded-[10px] border border-line bg-surface-2/40 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id="sy-review" className="text-[13.5px] font-semibold">
          Review toàn bộ trước khi push
        </h3>
        <span className={'rounded-full px-2.5 py-[2px] text-[12px] font-medium ' + (changed || behavior ? 'bg-warn-soft text-warn' : 'bg-good-soft text-good')}>
          {changed || behavior ? `${changed} commit đổi nội dung khi sửa conflict${behavior ? ` · ${behavior} bước agent báo đổi hành vi` : ''}` : 'Mọi commit giữ nguyên nội dung'}
        </span>
        {dropped > 0 && <span className="text-[12px] text-ink-3">{dropped} commit bỏ vì master đã có</span>}
      </div>

      <ul className="flex flex-col gap-1">
        {v.range.map((e, i) => (
          <li key={i} className="rounded-md border border-line bg-surface">
            <details open={e.status === '!' && i < 6}>
              <summary className={'flex min-w-0 items-center gap-2 px-2.5 py-1.5 text-[12.5px] ' + (e.body ? 'cursor-pointer' : 'list-none')}>
                <span className={'shrink-0 rounded-full px-2 py-[1px] text-[11px] font-medium ' + RANGE[e.status].tone}>{RANGE[e.status].label}</span>
                <span className="shrink-0 font-mono text-[11.5px] text-ink-3">
                  {e.old || '—'} → {e.new || '—'}
                </span>
                <span className="min-w-0 truncate">{e.subject}</span>
              </summary>
              {e.body && <pre className="max-h-[360px] overflow-auto border-t border-line bg-ground px-3 py-2 font-mono text-[11.5px] leading-relaxed">{e.body}</pre>}
            </details>
          </li>
        ))}
        {!v.range.length && <li className="text-[12px] text-ink-3">Không đọc được so sánh commit trước / sau.</li>}
      </ul>

      {v.steps.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-ink-3">Commit đã sửa conflict · agent quyết định</span>
          {v.steps.map((x) => (
            <details key={x.sha} className="rounded-md border border-line bg-surface">
              <summary className="flex cursor-pointer items-center gap-2 px-2.5 py-1.5 text-[12.5px]">
                <span className="font-mono text-[11.5px] text-ink-3">{x.sha.slice(0, 9)}</span>
                <span className="min-w-0 flex-1 truncate">{x.subject}</span>
                <span className="shrink-0 text-ink-3">{x.files.length} file</span>
                {x.impact && <span className={'shrink-0 rounded-full px-2 py-[1px] text-[11px] ' + (x.impact.level === 'behavior' ? 'bg-warn-soft text-warn' : 'bg-good-soft text-good')}>{x.impact.level === 'behavior' ? 'đổi hành vi' : 'không đổi hành vi'}</span>}
              </summary>
              <div className="flex flex-col gap-2 border-t border-line px-3 py-2 text-[12.5px]">
                {x.impact && <p className="whitespace-pre-wrap text-ink-2">{x.impact.text}</p>}
                {x.files.map((f) => {
                  const d = x.decisions?.[f]
                  return (
                    <div key={f} className="flex flex-col gap-0.5">
                      <span className="font-mono text-[12px]">{f}</span>
                      {d ? (
                        <>
                          {d.conflict && <span className="text-ink-3">Conflict: {d.conflict}</span>}
                          {d.decision && <span>{d.decision}</span>}
                          {d.review && <span className="text-warn">Nên xem kỹ: {d.review}</span>}
                        </>
                      ) : (
                        <span className="text-ink-3">Agent không ghi quyết định riêng cho file này.</span>
                      )}
                    </div>
                  )
                })}
              </div>
            </details>
          ))}
        </div>
      )}
    </section>
  )
}
