'use client'

import Link from 'next/link'
import { useEffect, useState, useTransition } from 'react'

import type { MoveRepo, RemoteCheck } from '@/lib/modules/coding/move'

import { BTN, BTN_PRI, CARD, INPUT } from '../../code-review/ui'
import { ConfirmDialog } from '../confirm'
import { Help } from '../help'
import { checkRemoteAction, moveStateAction, switchRemoteAction } from './actions'

/**
 * Moving the repos to another git server. Step 1, before the admin moves anything: what this machine still holds that
 * origin does not. Step 2, after: each repo's branches checked on the new URL, then origin re-pointed (confirmed).
 */
export function MoveView() {
  const [repos, setRepos] = useState<MoveRepo[] | null>(null)
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const load = () =>
    start(async () => {
      const r = await moveStateAction()
      if (!r.ok) return setMsg(r.message)
      setMsg('')
      setRepos(r.repos ?? [])
    })
  useEffect(load, [])
  const pending = (repos ?? []).reduce((n, r) => n + r.unpushed.length + r.worktrees.length, 0)
  return (
    <div className="mx-auto flex max-w-[1100px] flex-col gap-4 px-6 py-6">
      <div className="flex flex-wrap items-center gap-3">
        <Link href="/m/coding" className={BTN}>
          ← Coding
        </Link>
        <h1 className="text-[22px] font-semibold tracking-tight">Chuyển máy chủ git</h1>
        <Help text="Khi công ty chuyển repo sang máy chủ khác (GitHub → GitLab, hoặc quay lại): bước 1 xem máy này còn gì chưa push để admin chuyển đủ; bước 2 sau khi admin chuyển xong, kiểm từng nhánh trên máy chủ mới rồi đổi origin. Chỉ đọc git, không gọi API." />
        <button type="button" className={BTN + ' ml-auto'} disabled={busy} onClick={load}>
          {busy ? 'Đang kiểm…' : 'Kiểm lại'}
        </button>
      </div>
      {msg && <span className="text-[12.5px] text-crit">{msg}</span>}

      <section className={CARD + ' flex flex-col gap-2'}>
        <h2 className="text-[15px] font-semibold">1. Trước khi chuyển: push hết</h2>
        <p className="text-[12.5px] text-ink-2">Admin chỉ chuyển được những gì đã có trên máy chủ. Nhánh còn commit chưa push hoặc worktree còn thay đổi chưa commit sẽ không sang theo.</p>
        {!repos ? (
          <span className="text-[12.5px] text-ink-3">Đang đọc các repo…</span>
        ) : pending === 0 ? (
          <span className="text-[12.5px] text-good">✓ Không còn nhánh hay worktree nào chưa push trên máy này.</span>
        ) : (
          repos
            .filter((r) => r.unpushed.length || r.worktrees.length)
            .map((r) => (
              <div key={r.id} className="flex flex-col gap-1 rounded-md border border-line px-3 py-2 text-[12.5px]">
                <b>{r.name}</b>
                {r.worktrees.map((w) => (
                  <span key={w.taskId}>
                    <Link href={`/m/coding/t/${w.taskId}`} className="text-accent-ink underline">
                      Task #{w.taskId}
                    </Link>{' '}
                    <span className="font-mono text-ink-2">{w.branch}</span> — {[w.dirty ? `${w.dirty} file chưa commit` : '', w.unpushed ? `${w.unpushed} commit chưa push` : ''].filter(Boolean).join(' · ')}
                  </span>
                ))}
                {r.unpushed.map((b) => (
                  <span key={b.branch}>
                    <span className="font-mono">{b.branch}</span> <span className="text-ink-2">— {b.noRemote ? `chưa có trên origin (${b.ahead} commit riêng)` : `${b.ahead} commit chưa push`}</span>
                  </span>
                ))}
              </div>
            ))
        )}
      </section>

      <section className={CARD + ' flex flex-col gap-3'}>
        <h2 className="text-[15px] font-semibold">2. Sau khi admin chuyển: đổi origin</h2>
        <p className="text-[12.5px] text-ink-2">
          Dán URL mới của từng repo, bấm «Kiểm nhánh»: app so các nhánh việc đang làm cần (nhánh chung, nhánh cha, nhánh task) giữa origin cũ và máy chủ mới. Đủ thì «Đổi origin» — worktree của task dùng chung cấu hình nên tự theo. Xong nhớ đổi «PR / MR ở đâu» của repo ở{' '}
          <Link href="/m/code-review?view=config" className="text-accent-ink underline">
            Code review → Cấu hình → Repo
          </Link>{' '}
          và điền máy chủ, token ở{' '}
          <Link href="/settings" className="text-accent-ink underline">
            Settings → GitLab
          </Link>
          .
        </p>
        {(repos ?? []).map((r) => (
          <RepoMove key={r.id} repo={r} onDone={load} />
        ))}
      </section>
    </div>
  )
}

function RepoMove({ repo: r, onDone }: { repo: MoveRepo; onDone: () => void }) {
  const [url, setUrl] = useState('')
  const [rows, setRows] = useState<RemoteCheck[] | null>(null)
  const [msg, setMsg] = useState('')
  const [ask, setAsk] = useState(false)
  const [err, setErr] = useState('')
  const [busy, start] = useTransition()
  const check = () =>
    start(async () => {
      setMsg('')
      const res = await checkRemoteAction(r.id, url)
      if (!res.ok) return (setRows(null), setMsg(res.message))
      setRows(res.rows ?? [])
    })
  const missing = (rows ?? []).filter((x) => x.state === 'missing')
  const differs = (rows ?? []).filter((x) => x.state === 'differs')
  return (
    <div className="flex flex-col gap-2 rounded-[10px] border border-line px-3.5 py-2.5 text-[12.5px]">
      <div className="flex flex-wrap items-center gap-2">
        <b className="text-[13.5px]">{r.name}</b>
        <span className="font-mono text-ink-3">origin: {r.origin || '(không có)'}</span>
        {r.forge && <span className="rounded bg-surface-2 px-1.5 py-[1px] text-[11px] text-ink-2">PR / MR: {r.forge === 'gitlab' ? 'GitLab' : 'GitHub'}</span>}
        {r.error && <span className="text-crit">{r.error}</span>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input value={url} onChange={(e) => (setUrl(e.target.value), setRows(null))} className={INPUT + ' min-w-[360px] flex-1 font-mono'} placeholder="https://gitlab.example.com/group/repo.git" />
        <button type="button" className={BTN} disabled={busy || !url.trim()} onClick={check}>
          {busy ? 'Đang kiểm…' : 'Kiểm nhánh'}
        </button>
        <button type="button" className={BTN_PRI} disabled={busy || !rows || missing.length > 0} onClick={() => (setErr(''), setAsk(true))}>
          Đổi origin…
        </button>
      </div>
      {msg && <span className={msg.startsWith('Đã đổi') ? 'text-good' : 'text-crit'}>{msg}</span>}
      {rows && (
        <div className="flex flex-col gap-0.5">
          <span className={missing.length ? 'text-crit' : differs.length ? 'text-warn' : 'text-good'}>
            {rows.length} nhánh: {rows.length - missing.length - differs.length} khớp{missing.length ? ` · ${missing.length} chưa có trên máy chủ mới` : ''}
            {differs.length ? ` · ${differs.length} khác commit` : ''}
          </span>
          {[...missing, ...differs].map((x) => (
            <span key={x.branch} className="font-mono text-[12px]">
              {x.state === 'missing' ? '✗' : '≠'} {x.branch} <span className="text-ink-3">{x.old.slice(0, 9)}{x.now ? ` → ${x.now.slice(0, 9)}` : ''}</span>
            </span>
          ))}
        </div>
      )}
      {ask && rows && (
        <ConfirmDialog
          title={`Đổi origin của ${r.name}`}
          intro="App chạy git remote set-url origin trên clone này rồi fetch từ máy chủ mới. Worktree của các task dùng chung cấu hình nên cũng đổi theo. Đổi lại được bằng cách dán URL cũ và làm lại."
          rows={[
            { label: 'Trước', value: r.origin, mono: true },
            { label: 'Sau', value: url.trim().replace(/^(https?:\/\/)[^@/]+@/, '$1'), mono: true },
            { label: 'Nhánh đã kiểm', value: `${rows.length} (${rows.length - differs.length} khớp)` },
          ]}
          warnings={differs.length ? [`${differs.length} nhánh khác commit giữa hai máy chủ (có thể có người push sau khi chuyển): ${differs.map((d) => d.branch).join(', ')}`] : []}
          error={err}
          busy={busy}
          actions={[
            {
              label: 'Đổi origin',
              primary: true,
              onClick: () =>
                start(async () => {
                  const res = await switchRemoteAction(r.id, url)
                  if (!res.ok) return setErr(res.message)
                  setAsk(false)
                  setMsg(res.message)
                  onDone()
                }),
            },
          ]}
          onClose={() => setAsk(false)}
        />
      )}
    </div>
  )
}
