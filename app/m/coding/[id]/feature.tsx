'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useState, useTransition } from 'react'

import { isTaskBranch } from '@/lib/modules/coding/guard'
import { type ItemKind, KIND_LABEL, type SourceRef, UNMERGED, prTarget, suggestBranch } from '@/lib/modules/coding/model'
import type { TaskView } from '@/lib/modules/coding/store'

import { Ago, BACK_BTN, BTN, BTN_LG, BTN_PRI, CARD, INPUT, Markdown } from '../../code-review/ui'
import { type EnvRow, type FolderView, addNoteAction, envAction, lessonsAction, releaseAction, reopenAction, addSourceAction, addTaskAction, analyzeAction, docTaskAction, folderAction, openFolderAction, ticketAction } from '../actions'
import { ConfirmDialog } from '../confirm'
import { StatePill, WAITING } from '../home'

export interface FeatureInfo {
  id: number
  kind: ItemKind
  status: string
  repos: Array<{ repoId: string; baseRef: string; name: string }>
  sources: SourceRef[]
  jiraKey: string
  title: string
  repo: string
  repoId: string
  baseRef: string
  folder: string
  cost: number
}

export function FeatureView({ feature: f, tasks }: { feature: FeatureInfo; tasks: TaskView[] }) {
  const router = useRouter()
  const [adding, setAdding] = useState(tasks.length === 0)
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('add') === '1') setAdding(true)
  }, [])
  const running = tasks.some((t) => t.state === 'running')
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => router.refresh(), 5000)
    return () => clearInterval(t)
  }, [running, router])

  return (
    <div className="flex flex-col gap-[18px]">
      <header className="flex flex-col gap-2.5 border-b border-line pb-4">
        <Link href="/m/coding" className={BACK_BTN}>
          ← Danh sách việc
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-[22px] font-semibold tracking-tight">
            <span className="mr-2 rounded bg-surface-2 px-1.5 py-[1px] align-middle text-[12px] font-medium text-ink-2">{KIND_LABEL[f.kind]}</span>
            <span className="font-mono font-normal text-ink-3">{f.jiraKey}</span> {f.title}
          </h1>
          <div className="ml-auto flex gap-2">
            <button type="button" className={BTN_LG} onClick={() => void openFolderAction(f.id)}>
              Mở thư mục Drive
            </button>
            {f.kind !== 'investigate' && <AnalyzeButton featureId={f.id} existing={tasks.find((t) => t.mode === 'analyze')?.id} />}
            <button type="button" className={BTN_LG} aria-expanded={adding} onClick={() => setAdding((v) => !v)}>
              {f.kind === 'investigate' ? '+ Lượt điều tra' : '+ Task'}
            </button>
          </div>
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-ink-3">
          {f.repos.map((r) => (
            <span key={r.repoId}>
              {r.name} <span className="font-mono">{f.kind === 'investigate' ? `· đọc ${r.baseRef}` : f.kind === 'improve' ? '· master → ctalk/develop' : `· ${r.baseRef}`}</span>
            </span>
          ))}
          <span>Chi phí ${f.cost.toFixed(2)}</span>
        </div>
      </header>

      <div className="flex flex-wrap items-start gap-[18px]">
        <div className="flex min-w-0 flex-[999_1_620px] flex-col gap-3.5">
          {adding && <AddTask feature={f} unmerged={tasks.filter((t) => UNMERGED.includes(t.state) || (t.state === 'new' && t.worktree))} onAdded={(id, start) => (start ? router.push(`/m/coding/t/${id}?start=1`) : (setAdding(false), router.refresh()))} />}

          <section aria-label="Task" className="overflow-x-auto rounded-[9px] border border-line bg-surface">
            {tasks.length === 0 ? (
              <div className="p-5 text-[13px] text-ink-2">{f.kind === 'investigate' ? 'Chưa có lượt điều tra. Mô tả hiện tượng, log, bước tái hiện — agent đọc code và viết báo cáo.' : 'Chưa có task. Mỗi task một nhánh ctalk/task/*, một worktree riêng, một agent.'}</div>
            ) : (
              <div className="min-w-[760px]">
                <div className="grid grid-cols-[minmax(260px,1fr)_170px_170px_110px] gap-3.5 border-b border-line px-4 py-2 text-[11.5px] text-ink-3">
                  <span>Task · nhánh</span>
                  <span>Trạng thái</span>
                  <span>Kiểm tra</span>
                  <span />
                </div>
                {tasks.map((t) => (
                  <div key={t.id} className="grid grid-cols-[minmax(260px,1fr)_170px_170px_110px] items-center gap-3.5 border-t border-line px-4 py-3 first:border-t-0">
                    <div className="min-w-0">
                      <Link href={`/m/coding/t/${t.id}`} className="block truncate font-medium hover:text-accent-ink">
                        <span className="font-mono font-normal text-ink-3">{t.jiraKey}</span> {t.title}
                      </Link>
                      <div className="truncate font-mono text-[11.5px] text-ink-3" title={t.branch}>
                        {t.mode === 'analyze' ? 'chỉ đọc · docs/analysis.md' : t.mode === 'doc' ? 'tài liệu · docs/tdd-*.md' : t.mode === 'investigate' ? 'chỉ đọc' : `${f.repos.find((r) => r.repoId === t.repoId)?.name ?? ''} · ${t.branch}`}
                      </div>
                    </div>
                    <StatePill s={t.state} mode={t.mode} />
                    <span className="text-[12px] text-ink-2">
                      {t.result?.tests ? `test ${t.result.tests.passed}/${t.result.tests.passed + t.result.tests.failed}` : '—'}
                      {t.costUsd ? ` · $${t.costUsd.toFixed(2)}` : ''}
                    </span>
                    <Link href={`/m/coding/t/${t.id}`} className={WAITING.includes(t.state) ? BTN_PRI + ' text-center' : BTN + ' text-center'}>
                      {t.state === 'question' ? 'Trả lời' : t.state === 'ready' ? 'Xem & duyệt' : t.state === 'running' ? 'Xem trực tiếp' : 'Mở'}
                    </Link>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        <div className="flex max-w-[440px] flex-[1_1_340px] flex-col gap-3.5">
          {f.kind !== 'investigate' && <EnvPanel feature={f} />}
          <ReleasePanel feature={f} tasks={tasks} />
          {f.kind !== 'investigate' && <DocsPanel feature={f} tasks={tasks} />}
          <SourcesPanel feature={f} />
          <ContextPanel featureId={f.id} folder={f.folder} />
        </div>
      </div>
    </div>
  )
}

/** Prefill from "Tạo task này" in an analysis: ?add=1&repo=…&key=…&title=…&note=… */
function useAddPrefill(set: { key: (v: string) => void; title: (v: string) => void; note: (v: string) => void }) {
  useEffect(() => {
    const q = new URLSearchParams(window.location.search)
    if (q.get('add') !== '1') return
    if (q.get('key')) set.key(q.get('key') ?? '')
    if (q.get('title')) set.title(q.get('title') ?? '')
    if (q.get('note')) set.note(q.get('note') ?? '')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
}

function AnalyzeButton({ featureId, existing }: { featureId: number; existing?: number }) {
  const router = useRouter()
  const [busy, start] = useTransition()
  const [msg, setMsg] = useState('')
  return (
    <>
      {existing ? (
        <Link href={`/m/coding/t/${existing}`} className={BTN_LG}>
          Bản phân tích yêu cầu
        </Link>
      ) : (
        <button
          type="button"
          className={BTN_LG}
          disabled={busy}
          title="Agent chỉ đọc: tài liệu trong docs/refs, ticket, code các repo (và repo tham khảo), rồi viết docs/analysis.md + đề xuất chia task"
          onClick={() =>
            start(async () => {
              const r = await analyzeAction(featureId)
              if (r.taskId) router.push(`/m/coding/t/${r.taskId}`)
              else setMsg(r.message)
            })
          }
        >
          Phân tích yêu cầu
        </button>
      )}
      {msg && <span className="text-[12px] text-crit">{msg}</span>}
    </>
  )
}

const ENV_LABEL: Record<string, string> = { 'ctalk/develop': 'ctalk/develop', develop: 'Develop', staging: 'Staging', master: 'Production' }

function EnvPanel({ feature: f }: { feature: FeatureInfo }) {
  const [rows, setRows] = useState<EnvRow[] | null>(null)
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const load = useCallback(
    () =>
      start(async () => {
        const r = await envAction(f.id)
        if (r.ok) setRows(r.rows ?? [])
        else setMsg(r.message)
      }),
    [f.id],
  )
  useEffect(() => {
    load()
  }, [load])
  return (
    <section aria-labelledby="env-h" className={CARD + ' flex flex-col gap-2.5'}>
      <div className="flex items-center gap-2">
        <h2 id="env-h" className="text-[14px] font-semibold">
          Lên môi trường
        </h2>
        <button type="button" className="ml-auto text-[12px] text-ink-3 hover:text-ink" disabled={busy} onClick={load}>
          {busy ? 'Đang kiểm tra…' : 'Kiểm tra lại'}
        </button>
      </div>
      <p className="text-[12px] text-ink-3">
        {f.kind === 'improve' ? 'Mỗi task đã PR thẳng vào ctalk/develop.' : `Task merge hết vào nhánh cha → PR nhánh cha vào ${f.kind === 'hotfix' ? 'staging' : 'ctalk/develop'} (Soạn PR theo quy tắc, bạn tạo & merge trên GitHub).`} Dấu ✓ = code đã có ở môi trường đó.
      </p>
      {rows === null ? (
        <span className="text-[12.5px] text-ink-3">{msg || 'Đang đọc nhánh…'}</span>
      ) : (
        rows.map((r) => (
          <div key={r.repoId} className="flex flex-col gap-1.5 border-t border-line pt-2 first:border-t-0 first:pt-0 text-[12.5px]">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{r.repo}</span>
              {r.pr ? (
                <a href={r.pr.url} target="_blank" rel="noreferrer" className="text-accent-ink hover:underline">
                  PR #{r.pr.number} → {r.target} · {r.pr.merged ? 'đã merge' : r.pr.state === 'open' ? 'đang mở' : 'đã đóng'}
                </a>
              ) : (
                r.compose && (
                  <a href={r.compose} className={BTN}>
                    Soạn PR → {r.target}
                  </a>
                )
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {r.envs.map((e) => (
                <span key={e.branch} className={'rounded-full px-2 py-[1px] text-[11.5px] ' + (e.has ? 'bg-good-soft text-good' : e.has === null ? 'bg-surface-2 text-ink-3' : 'bg-surface-2 text-ink-2')}>
                  {e.has ? '✓ ' : ''}
                  {ENV_LABEL[e.branch] ?? e.branch}
                </span>
              ))}
            </div>
          </div>
        ))
      )}
    </section>
  )
}

function ReleasePanel({ feature: f, tasks }: { feature: FeatureInfo; tasks: TaskView[] }) {
  const router = useRouter()
  const [ask, setAsk] = useState(false)
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const lessons = tasks.find((t) => t.mode === 'lessons')
  const open = tasks.filter((t) => t.mode === 'code' && t.state !== 'merged')
  return (
    <section aria-labelledby="rel-h" className={CARD + ' flex flex-col gap-2.5'}>
      <h2 id="rel-h" className="text-[14px] font-semibold">
        {f.status === 'released' ? 'Đã release' : 'Release & đóng việc'}
      </h2>
      <p className="text-[12px] text-ink-3">Release thật làm ở module Releases / iOS publish. Ở đây: rút bài học cho các lần review sau, đánh dấu xong và dọn worktree. Thư mục Drive giữ lại — xoá tay khi bản release đã ổn định (khoảng 2 tuần không có bug mới).</p>
      <div className="flex flex-wrap gap-2">
        {lessons ? (
          <Link href={`/m/coding/t/${lessons.id}`} className={BTN}>
            Bài học rút ra
          </Link>
        ) : (
          <button
            type="button"
            className={BTN}
            disabled={busy}
            onClick={() =>
              start(async () => {
                const r = await lessonsAction(f.id)
                if (r.taskId) router.push(`/m/coding/t/${r.taskId}`)
                else setMsg(r.message)
              })
            }
          >
            Rút bài học
          </button>
        )}
        {f.status === 'released' ? (
          <button type="button" className={BTN} disabled={busy} onClick={() => start(async () => { const r = await reopenAction(f.id); setMsg(r.message); router.refresh() })}>
            Mở lại việc
          </button>
        ) : (
          <button type="button" className={BTN_PRI} disabled={busy} onClick={() => (setMsg(''), setAsk(true))}>
            Đánh dấu đã release…
          </button>
        )}
      </div>
      {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
      {ask && (
        <ConfirmDialog
          title="Đánh dấu đã release"
          rows={[
            { label: 'Việc', value: `${f.jiraKey} · ${f.title}` },
            { label: 'Worktree', value: `Xoá worktree của ${tasks.filter((t) => t.worktree).length} task (nhánh git giữ nguyên; worktree còn thay đổi chưa commit thì giữ lại)` },
            { label: 'Thư mục Drive', value: 'Giữ nguyên — xoá tay sau khi ổn định' },
          ]}
          warnings={[open.length ? `Còn ${open.length} task chưa merge: ${open.map((t) => t.jiraKey || t.title).join(', ')}.` : '', lessons ? '' : 'Chưa rút bài học.'].filter(Boolean)}
          busy={busy}
          actions={[
            {
              label: 'Đánh dấu đã release',
              primary: true,
              onClick: () =>
                start(async () => {
                  const r = await releaseAction(f.id)
                  setAsk(false)
                  setMsg(r.message)
                  router.refresh()
                }),
            },
          ]}
          onClose={() => setAsk(false)}
        />
      )}
    </section>
  )
}

function DocsPanel({ feature: f, tasks }: { feature: FeatureInfo; tasks: TaskView[] }) {
  const router = useRouter()
  const [busy, start] = useTransition()
  const [msg, setMsg] = useState('')
  return (
    <section aria-labelledby="docs-h" className={CARD + ' flex flex-col gap-2'}>
      <h2 id="docs-h" className="text-[14px] font-semibold">
        Tài liệu TDD
      </h2>
      <p className="text-[12px] text-ink-3">Mỗi repo một TDD theo mẫu của Code review. Agent viết → tự review → bạn duyệt mới đăng Confluence.</p>
      {f.repos.map((r) => {
        const t = tasks.find((x) => x.mode === 'doc' && x.repoId === r.repoId)
        return (
          <div key={r.repoId} className="flex items-center gap-2 text-[12.5px]">
            <span className="min-w-0 flex-1 truncate font-medium">{r.name}</span>
            {t ? (
              <>
                <StatePill s={t.state} mode={t.mode} />
                {t.publish?.url && (
                  <a href={t.publish.url} target="_blank" rel="noreferrer" className="text-[12px] text-accent-ink hover:underline">
                    Confluence ↗
                  </a>
                )}
                <Link href={`/m/coding/t/${t.id}`} className={BTN}>
                  Mở
                </Link>
              </>
            ) : (
              <button
                type="button"
                className={BTN}
                disabled={busy}
                onClick={() =>
                  start(async () => {
                    const res = await docTaskAction(f.id, r.repoId)
                    if (res.taskId) router.push(`/m/coding/t/${res.taskId}`)
                    else setMsg(res.message)
                  })
                }
              >
                Viết TDD
              </button>
            )}
          </div>
        )
      })}
      {msg && <span className="text-[12px] text-crit">{msg}</span>}
    </section>
  )
}

function SourcesPanel({ feature: f }: { feature: FeatureInfo }) {
  const router = useRouter()
  const [url, setUrl] = useState('')
  const [note, setNote] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const run = (fn: () => Promise<{ ok: boolean; message: string }>, clear: () => void) =>
    start(async () => {
      const r = await fn()
      setMsg(r.message)
      if (r.ok) {
        clear()
        router.refresh()
      }
    })
  return (
    <section aria-labelledby="src-h" className={CARD + ' flex flex-col gap-2.5'}>
      <h2 id="src-h" className="text-[14px] font-semibold">
        Tài liệu &amp; thông tin
      </h2>
      <p className="text-[12px] text-ink-3">Lưu vào docs/refs/ trong thư mục chung — mọi agent của việc này (và member khác) đọc từ lượt sau.</p>
      {f.sources.length > 0 && (
        <ul className="flex flex-col gap-1 text-[12.5px]">
          {f.sources.map((s) => (
            <li key={s.pageId} className="flex items-center gap-2">
              <a href={s.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate text-accent-ink hover:underline">
                {s.title}
              </a>
              <button type="button" className="text-[11.5px] text-ink-3 hover:text-ink" disabled={busy} onClick={() => run(() => addSourceAction(f.id, s.url), () => {})} title="Đọc lại bản mới nhất từ Confluence">
                Cập nhật
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Link trang Confluence" className={INPUT + ' min-w-0 flex-1'} aria-label="Link Confluence" />
        <button type="button" className={BTN} disabled={busy || !url.trim()} onClick={() => run(() => addSourceAction(f.id, url), () => setUrl(''))}>
          Thêm
        </button>
      </div>
      <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} className={INPUT} placeholder="Thông tin thêm cho agent: yêu cầu khách hàng, quyết định của PO, link Figma (mô tả lại)…" aria-label="Thông tin thêm" />
      <button type="button" className={BTN + ' self-start'} disabled={busy || !note.trim()} onClick={() => run(() => addNoteAction(f.id, note), () => setNote(''))}>
        Lưu thông tin
      </button>
      {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
    </section>
  )
}

function AddTask({ feature: f, unmerged, onAdded }: { feature: FeatureInfo; unmerged: TaskView[]; onAdded: (id: number, start: boolean) => void }) {
  const [key, setKey] = useState('')
  const [title, setTitle] = useState('')
  const [note, setNote] = useState('')
  /** A QA bug fixed inside this work: bug-fix stage (reproducing test first). */
  const [bug, setBug] = useState(false)
  useAddPrefill({ key: setKey, title: setTitle, note: setNote })
  const [branch, setBranch] = useState('')
  const [branchTouched, setBranchTouched] = useState(false)
  const [repoId, setRepoId] = useState(f.repos[0]?.repoId ?? '')
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('repo')
    if (q && f.repos.some((r) => r.repoId === q)) setRepoId(q)
  }, [f.repos])
  const base = f.repos.find((r) => r.repoId === repoId)?.baseRef ?? f.baseRef
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()

  useEffect(() => {
    if (!branchTouched && (key || title)) setBranch(f.kind === 'improve' ? suggestBranch('', key || f.jiraKey, title) : suggestBranch(base, key, title, f.jiraKey))
  }, [key, title, base, branchTouched, f.jiraKey, f.kind])

  const read = () =>
    start(async () => {
      const r = await ticketAction(key)
      if (r.ok && r.summary && !title) setTitle(r.summary)
      setMsg(r.ok ? '' : r.message)
    })

  /** Naming the branch is confirmed before the task is saved; creating it is confirmed again when the agent first runs. */
  const [ask, setAsk] = useState<null | { run: boolean }>(null)
  const [askErr, setAskErr] = useState('')
  const add = (run: boolean) =>
    start(async () => {
      const r = await addTaskAction({ featureId: f.id, repoId, key, title, note, branch, bug })
      if (!r.ok || !r.id) return setAskErr(r.message)
      setAsk(null)
      onAdded(r.id, run)
    })
  const investigating = f.kind === 'investigate'
  const ruleBranch = f.kind === 'improve' ? suggestBranch('', key || f.jiraKey, title) : suggestBranch(base, key, title, f.jiraKey)

  return (
    <section className={CARD + ' flex flex-col gap-3'}>
      <h2 className="text-[14px] font-semibold">{investigating ? 'Lượt điều tra mới' : 'Task mới'}</h2>
      {unmerged.length > 0 && f.kind !== 'improve' && !investigating && (
        <div className="rounded-md border border-warn/40 bg-warn-soft px-2.5 py-1.5 text-[12.5px]">
          Còn {unmerged.length} task chưa merge vào <span className="font-mono">{f.baseRef}</span> ({unmerged.map((t) => t.jiraKey || t.title).join(', ')}). Vẫn thêm task để lên kế hoạch được, nhưng chỉ tách nhánh và cho agent làm khi các task đó đã PR, review ok và merge.
        </div>
      )}
      {!investigating && (
        <label className="flex items-center gap-2 text-[12.5px]">
          <input type="checkbox" checked={bug} onChange={(e) => setBug(e.target.checked)} />
          Đây là bug QA báo (agent viết test tái hiện lỗi trước rồi mới sửa)
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        <input value={key} onChange={(e) => setKey(e.target.value.toUpperCase())} onBlur={() => key && !title && read()} placeholder="VT-2460" className={INPUT + ' w-36 font-mono'} aria-label="Mã task" />
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Tên task (đọc từ Jira)" className={INPUT + ' min-w-0 flex-1'} aria-label="Tên task" />
        <button type="button" className={BTN} disabled={busy || !key} onClick={read}>
          Đọc từ Jira
        </button>
      </div>
      {!investigating && f.repos.length > 1 && (
        <label className="flex flex-col gap-1">
          <span className="text-[12px] text-ink-2">Repo của task (mỗi task một repo — SDK làm và merge trước, app sau)</span>
          <select value={repoId} onChange={(e) => setRepoId(e.target.value)} className={INPUT}>
            {f.repos.map((r) => (
              <option key={r.repoId} value={r.repoId}>
                {r.name} · {r.baseRef}
              </option>
            ))}
          </select>
        </label>
      )}
      {!investigating && (
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="flex flex-col gap-1">
          <span className="text-[12px] text-ink-2">Nhánh của task (chỉ {"ctalk/task/<MÃ-TASK>"}, sửa được)</span>
          <input
            value={branch}
            onChange={(e) => {
              setBranch(e.target.value)
              setBranchTouched(true)
            }}
            className={INPUT + ' font-mono text-[12px]'}
          />
        </label>
        <div className="flex flex-col gap-1">
          <span className="text-[12px] text-ink-2">Tách từ (cố định) → PR vào</span>
          <span className="rounded-md border border-line bg-surface-2 px-2.5 py-1.5 font-mono text-[12px]">
            {f.baseRef} → {prTarget(f.kind, f.baseRef)}
          </span>
        </div>
      </div>
      )}
      <label className="flex flex-col gap-1">
        <span className="text-[12px] text-ink-2">{investigating ? 'Hiện tượng, log, bước tái hiện, thiết bị / phiên bản' : 'Dặn agent thêm (không bắt buộc)'}</span>
        <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={investigating ? 6 : 3} className={INPUT} placeholder={investigating ? 'Dán log crash, mô tả QC, bước tái hiện…' : 'Phạm vi, màn hình liên quan, điều cần tránh…'} />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={BTN_PRI} disabled={busy || (!investigating && !branch)} onClick={() => (setAskErr(''), setAsk({ run: true }))}>
          {investigating ? 'Thêm & cho agent điều tra' : 'Thêm & cho agent làm'}
        </button>
        <button type="button" className={BTN} disabled={busy || (!investigating && !branch)} onClick={() => (setAskErr(''), setAsk({ run: false }))}>
          Chỉ thêm
        </button>
        {msg && <span className="text-[12px] text-crit">{msg}</span>}
      </div>
      {ask && (
        <ConfirmDialog
          title={investigating ? 'Xác nhận lượt điều tra' : 'Xác nhận task và tên nhánh'}
          intro={investigating ? 'Agent chỉ đọc code (bản mới nhất trên origin), không sửa file, không tạo nhánh.' : 'Tên nhánh được lưu cùng task; nhánh CHƯA được tạo ở bước này.'}
          rows={
            investigating
              ? [
                  { label: 'Ticket', value: `${key || f.jiraKey} · ${title || '—'}` },
                  { label: 'Đọc code ở', value: `origin/${f.baseRef}`, mono: true },
                  { label: 'Báo cáo lưu', value: `investigations/<ngày-giờ>-<member>-${key || f.jiraKey}.md (thư mục chung)`, mono: true },
                  ...(note ? [{ label: 'Thông tin', value: note }] : []),
                ]
              : [
                  { label: 'Task', value: `${key || '(không có mã)'} · ${title || '—'}` },
                  { label: 'Repo', value: f.repos.find((r) => r.repoId === repoId)?.name ?? repoId },
                  { label: 'Tên nhánh', value: branch, mono: true },
                  { label: 'Theo quy tắc', value: isTaskBranch(branch) ? (branch === ruleBranch ? '✓ ctalk/task/*, đúng quy tắc v6' : `đúng dạng ctalk/task, nhưng quy tắc gợi ý: ${ruleBranch}`) : '✗ chỉ được dùng nhánh ctalk/task/<MÃ-TASK>' },
                  { label: 'Tách từ', value: base, mono: true },
                  { label: 'PR vào', value: prTarget(f.kind, base), mono: true },
                  ...(note ? [{ label: 'Dặn agent', value: note }] : []),
                ]
          }
          notes={
            investigating
              ? []
              : [
                  ask.run ? 'Bước sau: app hỏi xác nhận lần nữa trước khi tạo nhánh trên máy và cho agent chạy.' : 'Nhánh chỉ được tạo khi bạn cho agent chạy (có hỏi xác nhận).',
                  f.kind === 'improve' ? '' : `PR của task này vào ${f.baseRef}; merge xong mới tách được task tiếp theo.`,
                ].filter(Boolean)
          }
          warnings={[!investigating && isTaskBranch(branch) && branch !== ruleBranch ? 'Tên nhánh khác gợi ý theo quy tắc — kiểm tra lại trước khi lưu.' : ''].filter(Boolean)}
          error={askErr}
          busy={busy}
          actions={[{ label: investigating ? (ask.run ? 'Lưu & cho agent điều tra' : 'Lưu') : ask.run ? 'Lưu task, sang bước tạo nhánh' : 'Lưu task', primary: true, onClick: () => add(ask.run), disabled: !investigating && !isTaskBranch(branch) }]}
          onClose={() => setAsk(null)}
        />
      )}
    </section>
  )
}

function ContextPanel({ featureId, folder }: { featureId: number; folder: string }) {
  const [v, setV] = useState<FolderView | null>(null)
  const [msg, setMsg] = useState('')
  const load = useCallback(async () => {
    const r = await folderAction(featureId)
    if (r.ok && r.folder) setV(r.folder)
    else setMsg(r.message)
  }, [featureId])
  useEffect(() => {
    void load()
  }, [load])
  const issues = v?.files.filter((f) => f.issue) ?? []
  const recent = v && v.lastChange && Date.now() / 1000 - v.lastChange < 30

  return (
    <aside aria-labelledby="ctx-h" className={CARD + ' flex flex-col gap-3'}>
      <div className="flex items-center gap-2">
        <h2 id="ctx-h" className="text-[14px] font-semibold">
          Ngữ cảnh chung
        </h2>
        <button type="button" className="ml-auto text-[12px] text-ink-3 hover:text-ink" onClick={() => void load()}>
          Tải lại
        </button>
      </div>
      {!v ? (
        <div className="text-[12.5px] text-ink-3">{msg || 'Đang đọc thư mục…'}</div>
      ) : !v.exists ? (
        <div className="text-[12.5px] text-crit">
          Không thấy thư mục <span className="font-mono">{folder}</span> trên máy — Drive for desktop đã đồng bộ chưa?
        </div>
      ) : (
        <>
          <div className={'text-[12px] ' + (recent ? 'text-warn' : 'text-ink-3')}>
            {v.files.length} file · thay đổi gần nhất <Ago epoch={v.lastChange} />
            {recent ? ' — Drive có thể đang đồng bộ' : ''}
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="font-mono text-[10.5px] uppercase tracking-[0.09em] text-ink-3">Member đang làm (status/)</span>
            {v.statuses.length === 0 ? (
              <span className="text-[12.5px] text-ink-3">Chưa ai ghi trạng thái.</span>
            ) : (
              v.statuses.map((s) => (
                <div key={s.member} className="rounded-md bg-surface-2 px-2.5 py-1.5 text-[12.5px]">
                  <div className="mb-0.5 font-semibold">{s.member}</div>
                  <Markdown text={s.text.replace(/^# .*\n+/, '')} doc />
                </div>
              ))
            )}
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="font-mono text-[10.5px] uppercase tracking-[0.09em] text-ink-3">Quyết định mới nhất (decisions/)</span>
            {v.decisions.length === 0 ? (
              <span className="text-[12.5px] text-ink-3">Chưa có.</span>
            ) : (
              v.decisions.map((d) => (
                <div key={d.rel} className="text-[12.5px]">
                  <div className="font-mono text-[11px] text-ink-3">{d.rel.slice(10)}</div>
                  <div className="line-clamp-3 text-ink-2">{d.text}</div>
                </div>
              ))
            )}
          </div>
          {issues.length > 0 && (
            <div className="flex flex-col gap-1 rounded-md border border-warn/40 bg-warn-soft px-2.5 py-2 text-[12px]">
              <span className="font-semibold text-warn">{issues.length} file cần xem</span>
              {issues.slice(0, 8).map((i) => (
                <span key={i.rel}>
                  <span className="font-mono">{i.rel}</span> — {i.issue}
                </span>
              ))}
            </div>
          )}
        </>
      )}
    </aside>
  )
}
