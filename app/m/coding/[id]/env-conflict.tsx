'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useState, useTransition } from 'react'

import type { ConflictHunk } from '@/lib/modules/coding/conflict-text'
import { BTN_PRI, CopyButton } from '../../code-review/ui'
import { type EnvRow, envConflictAction, startResolveAction } from '../actions'
import { ConfirmDialog } from '../confirm'
import { Help } from '../help'

const RESOLVE_STATE: Record<string, string> = {
  new: 'chưa chạy',
  running: 'agent đang sửa',
  ready: 'chờ bạn duyệt',
  question: 'agent đang hỏi',
  failed: 'lỗi',
  blocked: 'tạm dừng — chờ bạn',
  stopped: 'đã dừng',
  committed: 'đã commit, chưa push',
  pushed: 'đã push — tạo PR',
  pr: 'PR đang mở',
  merged: 'đã merge',
}

type Env = EnvRow['envs'][number]

/** CI of the resolve branch's open PR, after its state. */
function ciWord(ci: NonNullable<Env['resolve']>['ci']) {
  if (!ci) return null
  return ci.state === 'fail' ? <span className="font-medium text-crit"> · CI fail</span> : <span className={ci.state === 'ok' ? 'text-good' : 'text-ink-3'}> · {ci.state === 'ok' ? 'CI pass' : 'CI đang chạy'}</span>
}
type Detail = { files: Array<{ path: string; hunks: ConflictHunk[]; total: number }>; branch: string; note: string; taskId: number | null }

/** Where the work's branch stands in one environment: its tone, icon and words. */
function envStatus(e: Env): { tone: 'good' | 'warn' | 'muted' | 'plain'; icon: string; text: string } {
  if (e.has) return { tone: 'good', icon: '✓', text: 'Đã có code' }
  if (e.conflicts?.length) return { tone: 'warn', icon: '⚠', text: `Conflict · ${e.conflicts.length} file` }
  if (e.conflicts && !e.conflicts.length) return { tone: 'plain', icon: '○', text: 'Merge được' }
  if (e.conflicts === null) return { tone: 'muted', icon: '?', text: 'Chưa thử merge được' }
  if (e.has === null) return { tone: 'muted', icon: '·', text: 'Chưa rõ' }
  return { tone: 'muted', icon: '·', text: 'Chưa lên' }
}

const TILE: Record<string, string> = {
  good: 'border-good/40 bg-good-soft/50',
  warn: 'border-warn/60 bg-warn-soft/60',
  plain: 'border-line-strong bg-surface',
  muted: 'border-line bg-surface-2/60',
}
const TONE_TEXT: Record<string, string> = { good: 'text-good', warn: 'text-warn', plain: 'text-ink-2', muted: 'text-ink-3' }

/**
 * A repo's way up through the environments: one tile per environment (code there, mergeable, or conflicting), and
 * under it the environment picked — what collides, file by file, and the rules' resolve branch handed to an agent.
 */
export function EnvPipeline({ featureId, row, labels }: { featureId: number; row: EnvRow; labels: Record<string, string> }) {
  const firstConflict = row.envs.find((e) => e.conflicts?.length && !(e.resolve?.taskId && e.resolve.state === 'merged'))?.branch ?? ''
  const [pick, setPick] = useState(firstConflict)
  const picked = row.envs.find((e) => e.branch === pick)
  return (
    <div className="flex flex-col gap-2.5">
      <ol className="grid grid-cols-2 gap-2 md:grid-cols-4 md:gap-6">
        {row.envs.map((e, i) => {
          const s = envStatus(e)
          const clickable = Boolean(e.conflicts?.length || e.resolve)
          const active = clickable && pick === e.branch
          const Tag = clickable ? 'button' : 'div'
          return (
            <li key={e.branch} className="relative min-w-0">
              <Tag
                {...(clickable ? { type: 'button' as const, onClick: () => setPick(active ? '' : e.branch), 'aria-pressed': active } : {})}
                className={'flex w-full min-w-0 flex-col items-start gap-0.5 rounded-[10px] border px-3 py-2 text-left transition-colors ' + TILE[s.tone] + (clickable ? ' cursor-pointer hover:border-warn' : '') + (active ? ' ring-2 ring-warn/50' : '')}
              >
                <span className="flex w-full items-center gap-1.5 text-[11px] uppercase tracking-wide text-ink-3">
                  <span className="font-mono">{i + 1}</span>
                  <span className="truncate">{labels[e.branch] ?? e.branch}</span>
                </span>
                <span className={'flex items-center gap-1.5 text-[13px] font-medium ' + TONE_TEXT[s.tone]}>
                  <span aria-hidden>{s.icon}</span>
                  {s.text}
                </span>
                {e.resolve?.taskId ? (
                  <span className="truncate text-[11.5px] text-accent-ink">Task resolve · {RESOLVE_STATE[e.resolve.state] ?? e.resolve.state}{ciWord(e.resolve.ci)}</span>
                ) : clickable ? (
                  <span className="text-[11.5px] text-ink-3">{active ? 'Đang xem ↓' : 'Bấm để xem'}</span>
                ) : null}
              </Tag>
              {i < row.envs.length - 1 && (
                <span aria-hidden className="pointer-events-none absolute left-[calc(100%+3px)] top-1/2 z-10 hidden size-[18px] -translate-y-1/2 items-center justify-center rounded-full border border-line bg-surface text-[11px] leading-none text-ink-3 md:flex">
                  →
                </span>
              )}
            </li>
          )
        })}
      </ol>
      {picked && (picked.conflicts?.length || picked.resolve) ? <ConflictDetail key={picked.branch} featureId={featureId} repoId={row.repoId} base={row.base} env={picked} label={labels[picked.branch] ?? picked.branch} /> : null}
    </div>
  )
}

function ConflictDetail({ featureId, repoId, base, env, label }: { featureId: number; repoId: string; base: string; env: Env; label: string }) {
  const router = useRouter()
  const [detail, setDetail] = useState<Detail | null>(null)
  const [ask, setAsk] = useState(false)
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const conflicts = env.conflicts ?? []
  const any = conflicts.length > 0
  useEffect(() => {
    if (!any) return
    start(async () => {
      const r = await envConflictAction(featureId, repoId, base, env.branch)
      if (r.ok && r.data) {
        setDetail(r.data)
      } else setMsg(r.message)
    })
  }, [any, featureId, repoId, base, env.branch])
  const run = () =>
    start(async () => {
      const r = await startResolveAction(featureId, repoId, base, env.branch)
      if (r.taskId) router.push(`/m/coding/t/${r.taskId}`)
      else setMsg(r.message)
      setAsk(false)
    })
  const branch = detail?.branch || env.resolve?.branch || ''
  const taskId = env.resolve?.taskId ?? detail?.taskId ?? null

  return (
    <section className="flex flex-col gap-3 rounded-[10px] border border-warn/40 bg-surface p-3">
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h3 className="text-[13.5px] font-semibold">{conflicts.length ? `Conflict khi đưa lên ${label} · ${conflicts.length} file` : `${label}: hết conflict`}</h3>
          <p className="text-[12px] text-ink-3">
            Thử merge <span className="font-mono text-ink-2">{base}</span> vào <span className="font-mono text-ink-2">{env.branch}</span> bằng git trên máy, trong bộ nhớ — chưa đổi nhánh nào.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {taskId ? (
            <Link href={`/m/coding/t/${taskId}`} className={BTN_PRI}>
              Mở task resolve →
            </Link>
          ) : conflicts.length ? (
            <>
              <button type="button" className={BTN_PRI} disabled={busy} onClick={() => setAsk(true)}>
                Tạo nhánh resolve & giao agent…
              </button>
              <Help text={`Theo quy tắc: tách ${branch || '<team>/resolve/<MÃ>_<đích>'} từ ${base}, merge ${env.branch} vào đó (không merge ${env.branch} vào nhánh gốc), agent sửa conflict. Commit merge, push và PR vẫn chờ bạn. Một lượt agent, tốn token.`} />
            </>
          ) : null}
        </div>
      </div>

      {branch && (
        <div className="flex flex-wrap items-center gap-2 rounded-md bg-surface-2 px-2.5 py-1.5 text-[12px]">
          <span className="text-ink-3">Nhánh resolve</span>
          <span className="font-mono text-ink">{branch}</span>
          <CopyButton text={branch} />
          {env.resolve?.taskId && <span className="ml-auto text-ink-3">{RESOLVE_STATE[env.resolve.state] ?? env.resolve.state}{ciWord(env.resolve.ci)}</span>}
        </div>
      )}

      {conflicts.length > 0 &&
        (!detail ? (
          <span className="text-[12px] text-ink-3">{msg || 'Đang đọc danh sách file…'}</span>
        ) : (
          <ul className="grid gap-1 sm:grid-cols-2" aria-label="File conflict">
            {detail.files.map((f) => {
              const cut = f.path.lastIndexOf('/')
              return (
                <li key={f.path} className="flex min-w-0 items-center gap-2 rounded-md border border-line px-2.5 py-1.5" title={f.path}>
                  <span aria-hidden className="shrink-0 text-[12px] text-warn">⚠</span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate font-mono text-[12px] text-ink">{f.path.slice(cut + 1)}</span>
                    {cut > 0 && <span className="truncate font-mono text-[10.5px] text-ink-3">{f.path.slice(0, cut)}</span>}
                  </span>
                  <span className="shrink-0 text-[11px] text-ink-3">{f.total ? `${f.total} chỗ` : 'cả file'}</span>
                </li>
              )
            })}
          </ul>
        ))}

      {detail?.note && <p className="text-[12px] text-ink-3">{detail.note}</p>}
      {msg && detail && <span className="text-[12px] text-crit">{msg}</span>}

      {ask && (
        <ConfirmDialog
          title={`Resolve conflict với ${label}`}
          rows={[
            { label: 'Nhánh mới', value: branch },
            { label: 'Tách từ', value: `origin/${base}` },
            { label: 'Merge vào', value: `origin/${env.branch} (git merge --no-commit, để lại conflict cho agent)` },
            { label: 'File conflict', value: `${conflicts.length}: ${conflicts.slice(0, 6).join(', ')}${conflicts.length > 6 ? '…' : ''}` },
          ]}
          notes={['Agent chỉ sửa các file conflict trong worktree của nhánh resolve, không chạy git ghi.', 'Commit merge, push và tạo PR (tiêu đề giữ như PR gốc) vẫn chờ bạn bấm.', 'Một lượt agent — tốn token.']}
          actions={[{ label: busy ? 'Đang tạo…' : 'Tạo nhánh & giao agent', primary: true, onClick: run, disabled: busy }]}
          busy={busy}
          error={msg}
          onClose={() => setAsk(false)}
        />
      )}
    </section>
  )
}

