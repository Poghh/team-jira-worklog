'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useState, useTransition } from 'react'

import type { ClaudeCheck } from '@/lib/modules/code-review/claude'
import type { CodingConfig } from '@/lib/modules/coding/config'
import type { TeamWork } from '@/lib/modules/coding/team-works'
import { EFFORTS, MODELS, STAGES, modelLabel, modelName } from '@/lib/modules/coding/stages'
import { mockupTitle, type ItemKind, STEP_LABEL, type StepId, type StepStatus, KIND_DIR, KIND_LABEL, TASK_STATE_LABEL, type TaskState, createParentCommands, featureFolderName, isItemKind, parentRule, prTarget, REQUEST_STATE_LABEL } from '@/lib/modules/coding/model'
import type { TaskView } from '@/lib/modules/coding/store'
import type { NotesState } from '@/lib/modules/coding/repo-notes'
import type { ServerHealth } from '@/lib/server-health'

import { Ago, BACK_BTN, BranchPicker, BTN, BTN_GHOST, BTN_LG, BTN_LG_PRI, BTN_PRI, CARD, CopyButton, INPUT, Step } from '../code-review/ui'
import { runDestinationsAction, checkXcodeAction, clearDevCacheAction, devCacheAction, serverHealthAction, xcodesAction, teamWorksAction, docLessonsAction, removeDocLessonAction, addTemplatePageAction, discardRepoDraftAction, draftRepoNotesAction, repoNotesAction, saveRepoNotesAction, branchesAction, createFeatureAction, driveFoldersAction, joinInfoAction, modelSeenAction, removeTemplatePageAction, saveCodingConfigAction, ticketAction } from './actions'
import { ConfirmDialog } from './confirm'
import { Help } from './help'
import { usePoll } from './use-poll'

export interface FeatureSummary {
  id: number
  kind: ItemKind
  status: string
  jiraKey: string
  title: string
  repo: string
  /** Names of every repo the work touches. */
  repos: string[]
  baseRef: string
  updatedAt: number
  cost: number
  /** In the team's shared folder (else this machine's own). */
  shared: boolean
  /** Change requests not settled yet (being analysed, talks open, document items not applied). */
  changes: Array<{ id: string; base: string; title: string; what: string }>
  /** A request: what was decided about it (open / now → work / later / closed), and the work it became. */
  request?: { state: string; to?: string; toId?: number }
  /** Where it stands in its steps; null when released. */
  progress: { current: StepId; index: number; total: number; state: StepStatus; flag?: { label: string; loud: boolean; tip: string } | null; mockupMissing?: number; mockupUnplaced?: number; scan?: 'running' | 'done' | 'wait' | 'clean' } | null
}

/** Each kind of work its own colour in lists. */
export const KIND_TONE: Record<ItemKind, string> = {
  feature: 'bg-accent text-surface',
  bugfix: 'bg-crit-soft text-crit',
  hotfix: 'bg-crit text-surface',
  improve: 'bg-blue-soft text-blue-ink',
  investigate: 'bg-warn-soft text-warn',
  request: 'bg-good-soft text-good',
}

export const STATE_TONE: Record<TaskState, string> = {
  new: 'bg-surface-2 text-ink-2',
  running: 'bg-accent-soft text-accent-ink',
  reviewing: 'bg-accent-soft text-accent-ink',
  question: 'bg-warn-soft text-warn font-semibold',
  ready: 'bg-accent-soft text-accent-ink font-semibold',
  failed: 'bg-crit-soft text-crit',
  stopped: 'bg-surface-2 text-ink-2',
  committed: 'bg-blue-soft text-blue-ink',
  pushed: 'bg-warn-soft text-warn font-semibold',
  pr: 'bg-blue-soft text-blue-ink',
  merged: 'bg-good-soft text-good',
  reported: 'bg-good-soft text-good',
}

const DOC_STAGE: Record<string, { text: string; cls: string }> = {
  review: { text: 'Chờ review tài liệu', cls: 'bg-warn-soft text-warn' },
  parts: { text: 'Chờ duyệt từng phần', cls: 'bg-warn-soft text-warn' },
  publish: { text: 'Chờ đăng Confluence', cls: 'bg-blue-soft text-blue-ink' },
  published: { text: 'Đã đăng Confluence', cls: 'bg-good-soft text-good' },
}

/** A published document: what the Code review module says of the page. */
function publishedStage(review: string): { text: string; cls: string } {
  if (review === 'running') return { text: 'Đã đăng · đang review', cls: 'bg-blue-soft text-blue-ink' }
  if (review === 'clean') return { text: 'Đã đăng · review sạch', cls: 'bg-good-soft text-good' }
  const n = /^open:(\d+)$/.exec(review)?.[1]
  if (n) return { text: `Đã đăng · còn ${n} điểm review`, cls: 'bg-warn-soft text-warn' }
  const k = /^kept:(\d+)$/.exec(review)?.[1]
  if (k) return { text: `Đã đăng · ${k} điểm agent giữ nguyên, bạn quyết`, cls: 'bg-blue-soft text-blue-ink' }
  return DOC_STAGE.published
}

export function StatePill({ s, mode, blocked, docStage, docReview = '', mockup = false, cases = false, who = '' }: { s: TaskState; /** The agent is only rewriting the test cases: the code stays as it is. */ cases?: boolean; mode?: string; blocked?: boolean; docStage?: string | null; docReview?: string; /** A UI mockup: pushed to share, never PR'd (code tasks take it by cherry-pick). */ mockup?: boolean; /** A teammate's task: the labels say who it waits on («Agent hỏi groot»), not «bạn». */ who?: string }) {
  // A written document: where it is on the way to Confluence (and, once there, what Code review says of it).
  const stage = mode === 'doc' && s === 'ready' && docStage ? (docStage === 'published' ? publishedStage(docReview) : DOC_STAGE[docStage]) : undefined
  if (stage) return <span className={'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-[1px] text-[12px] ' + stage.cls}>{stage.text}</span>
  return (
    <span className={'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-[1px] text-[12px] ' + STATE_TONE[s]}>
      {(s === 'running' || s === 'reviewing') && <span className="size-1.5 animate-pulse rounded-full bg-accent" />}
      {forWho(cases && s === 'running' ? 'Đang viết lại case test' : s === 'failed' && blocked ? 'Agent bị vướng — cần bạn' : mockup && s === 'pushed' ? 'Đã push · không PR' : mode === 'doc' && s === 'ready' ? 'Chờ duyệt tài liệu' : (mode === 'analyze' || mode === 'change' || mode === 'impact') && s === 'reported' ? 'Có kết quả' : mode === 'plan' && s === 'reported' ? 'Đã đề xuất chia task' : mode === 'lessons' && s === 'reported' ? 'Đã rút bài học' : TASK_STATE_LABEL[s], who)}
    </span>
  )
}

/** A state label said of a teammate's task: «bạn» is them, and what waits names who does it («Chờ groot duyệt commit»). */
function forWho(label: string, who: string): string {
  if (!who) return label
  return label.replace(/\bbạn\b/, who).replace(/^Chờ (duyệt|push)/, `Chờ ${who} $1`)
}

/** What waits on the user: an answer, a commit to approve, a push. */
export const WAITING: TaskState[] = ['question', 'ready', 'committed', 'pushed']

/**
 * Whether a task really waits on the user. A published document is done on
 * the user's side unless Code review left points (open, or kept by the agent
 * for the user to settle) — clean, still reviewing or not reviewed is not theirs.
 */
export function waitsOnUser(t: { state: TaskState; mode?: string; docStage?: string | null; docReview?: string; uiMockup?: boolean }): boolean {
  if (!WAITING.includes(t.state)) return false
  // A UI mockup pushed is done: shared for the code tasks, never PR'd.
  if (t.uiMockup && t.state === 'pushed') return false
  if (t.mode === 'doc' && t.state === 'ready' && t.docStage === 'published') return /^(open|kept):/.test(t.docReview ?? '')
  return true
}

/** Above this the server is worth restarting (a dev server grows over days). */
const RESTART_AT = 4 * 1024 ** 3

function gb(n: number) {
  return n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.round(n / 1024 ** 2)} MB`
}

function uptime(sec: number) {
  const d = Math.floor(sec / 86400)
  const h = Math.floor((sec % 86400) / 3600)
  return d ? `${d} ngày ${h} giờ` : h ? `${h} giờ` : `${Math.max(1, Math.floor(sec / 60))} phút`
}

/**
 * The app server: its memory, and whether a restart now would cut off work
 * running in some module. The restart itself is the user's (the server runs
 * in their terminal).
 */
function ServerBox() {
  const [h, setH] = useState<ServerHealth | null>(null)
  const [open, setOpen] = useState(false)
  const load = useCallback(async () => setH(await serverHealthAction().catch(() => null)), [])
  useEffect(() => {
    void load()
    const id = setInterval(() => void load(), 30000)
    return () => clearInterval(id)
  }, [load])
  if (!h) return null
  const heavy = h.memBytes >= RESTART_AT
  const free = h.busy.length === 0
  const tone = heavy ? 'bg-warn-soft text-warn' : 'bg-surface-2 text-ink-2'
  return (
    <div className="relative">
      <button type="button" className={'rounded-full px-2.5 py-[3px] text-[12px] ' + tone} onClick={() => setOpen((x) => !x)} title="Server của app: RAM, và có khởi động lại được ngay không">
        Server {gb(h.memBytes)} · {free ? 'khởi động lại được' : `${h.busy.length} việc đang chạy`}
      </button>
      {open && (
        <div className={CARD + ' absolute right-0 z-20 mt-1 flex w-[340px] flex-col gap-2 text-[12.5px] shadow-lg'}>
          <div>
            RAM: <b>{gb(h.memBytes)}</b> · chạy được {uptime(h.uptimeSec)}
            {h.dev ? ' · chế độ dev' : ''}
          </div>
          {heavy && <div className="text-warn">RAM đã cao — nên khởi động lại server{free ? '' : ' khi các việc dưới đây xong'}.</div>}
          {free ? (
            <div className="text-good">Không có việc nào đang chạy — khởi động lại được ngay.</div>
          ) : (
            <div className="flex flex-col gap-1">
              <span className="text-ink-2">Đang chạy (khởi động lại sẽ cắt ngang):</span>
              {h.busy.map((b, i) => (
                <Link key={i} href={b.href} className="truncate text-accent-ink hover:underline">
                  {b.label}
                </Link>
              ))}
            </div>
          )}
          <div className="text-ink-3">
            Khởi động lại: trong tab terminal đang chạy server, bấm <code>Ctrl+C</code> rồi chạy lại <code>{h.dev ? 'npx next dev -p 4000' : 'npx next start -p 4000'}</code>.
          </div>
          {h.dev && <DevCache />}
          <button type="button" className={BTN + ' self-start'} onClick={() => void load()}>
            Kiểm tra lại
          </button>
        </div>
      )}
    </div>
  )
}

/** The dev server's caches on disk (Turbopack's never trims itself: it reached 170 GB and slowed every start). */
function DevCache() {
  const [bytes, setBytes] = useState<number | null>(null)
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  useEffect(() => {
    void devCacheAction().then((r) => setBytes(r.bytes), () => setBytes(null))
  }, [])
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-line pt-2">
      <span className="min-w-0 flex-1">
        Cache dev: <b>{bytes === null ? 'đang đo…' : gb(bytes)}</b>
      </span>
      <button
        type="button"
        className={BTN}
        disabled={busy || !bytes}
        title="Xoá cache của next dev (.next/dev/cache, trace) — Next tự tạo lại phần cần; trang đang mở không bị ảnh hưởng"
        onClick={() =>
          start(async () => {
            const r = await clearDevCacheAction()
            setMsg(r.ok ? `Đã xoá ${gb(r.freed ?? 0)}.` : r.message)
            setBytes((await devCacheAction().catch(() => null))?.bytes ?? 0)
          })
        }
      >
        {busy ? 'Đang xoá…' : 'Xoá cache'}
      </button>
      {msg && <span className="w-full text-[12px] text-ink-3">{msg}</span>}
    </div>
  )
}

export function CodingHome({
  claude,
  config,
  repos,
  templates,
  features,
  tasks,
  view,
}: {
  claude: ClaudeCheck
  config: CodingConfig
  repos: Array<{ id: string; name: string }>
  templates: Array<{ id: string; name: string }>
  features: FeatureSummary[]
  tasks: TaskView[]
  view: string
}) {
  const router = useRouter()
  const [tab, setTab] = useState<'list' | 'new' | 'config'>(view === 'config' ? 'config' : view === 'new' ? 'new' : 'list')
  const go = (t: typeof tab) => {
    setTab(t)
    window.history.pushState(null, '', t === 'list' ? '/m/coding' : `/m/coding?view=${t}`)
  }
  useEffect(() => {
    const onPop = () => {
      const v = new URLSearchParams(window.location.search).get('view')
      setTab(v === 'config' ? 'config' : v === 'new' ? 'new' : 'list')
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const running = tasks.some((t) => t.state === 'running')
  usePoll(running, 5000)

  const [show, setShow] = useState<'active' | 'released' | 'left' | 'team'>('active')
  // Left (archived): the member came to help and is done — not theirs to carry, so out of «Đang làm» and «Chờ bạn».
  const inShow = (k: 'active' | 'released' | 'left', f: (typeof features)[number]) => (k === 'released' ? f.status === 'released' : k === 'left' ? f.status === 'archived' : f.status !== 'released' && f.status !== 'archived')
  const shown = show === 'team' ? [] : features.filter((f) => inShow(show, f))
  const leftIds = new Set(features.filter((f) => f.status === 'archived').map((f) => f.id))
  const needsConfig = !(config.driveRoot || config.localRoot) || !config.member || !repos.length
  // Waiting on the user, and turns that stopped on an error / the agent stuck (to send again or unblock).
  const waiting = tasks.filter((t) => !leftIds.has(t.featureId) && (waitsOnUser(t) || t.state === 'failed'))
  const byFeature = (id: number) => tasks.filter((t) => t.featureId === id)

  return (
    <div className="flex flex-col gap-[18px]">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          {tab !== 'list' && (
            <button type="button" className={BACK_BTN + ' mb-2'} onClick={() => go('list')}>
              ← Danh sách việc
            </button>
          )}
          <div className="font-mono text-[10.5px] uppercase tracking-[0.09em] text-ink-3">Module · agent làm, bạn duyệt</div>
          <h1 className="text-[22px] font-semibold tracking-tight">{tab === 'config' ? 'Cấu hình Coding' : tab === 'new' ? 'Việc mới' : 'Coding'}</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ServerBox />
          <span className={'text-[12px] ' + (claude.ok ? 'text-ink-3' : 'text-crit')}>{claude.ok ? `Claude sẵn sàng${running ? ` · ${tasks.filter((t) => t.state === 'running').length} agent đang chạy` : ''}` : claude.problem}</span>
          <button type="button" className={BTN_LG} onClick={() => go('config')}>
            Cấu hình
          </button>
          <button type="button" className={BTN_LG_PRI} disabled={needsConfig} onClick={() => go('new')}>
            + Việc mới
          </button>
        </div>
      </header>

      {needsConfig && tab !== 'config' && (
        <div className="rounded-md border border-warn/40 bg-warn-soft px-3 py-2 text-[12.5px] text-ink">
          {!repos.length ? 'Chưa có repo nào — thêm clone repo trong Cấu hình của module Code review trước. ' : ''}
          {!(config.driveRoot || config.localRoot) || !config.member ? 'Chọn thư mục làm việc và tên member trong ' : ''}
          {(!(config.driveRoot || config.localRoot) || !config.member) && (
            <button type="button" className="font-semibold underline" onClick={() => go('config')}>
              Cấu hình
            </button>
          )}
        </div>
      )}

      {tab === 'config' && <ConfigForm config={config} repos={repos} templates={templates} onSaved={() => router.refresh()} />}
      {tab === 'new' && <NewFeature repos={repos} config={config} onCreated={(id) => window.location.assign(`/m/coding/${id}`)} />}

      {tab === 'list' && (
        <>
          {waiting.length > 0 && (
            <section aria-labelledby="wait-h" className="overflow-hidden rounded-[9px] border border-warn/40 bg-surface">
              <div className="flex items-center gap-2 border-b border-line px-4 py-2.5">
                <h2 id="wait-h" className="text-[14px] font-semibold">
                  Chờ bạn
                </h2>
                <span className="text-[12px] text-ink-3">{waiting.length} việc · agent đang dừng chờ</span>
              </div>
              {waiting.map((t) => {
                const f = features.find((x) => x.id === t.featureId)
                return (
                  <div key={t.id} className="flex items-center gap-3 border-t border-line px-4 py-2 first:border-t-0">
                    {/* Fixed width so the titles line up; the pill itself stays its own size. */}
                    <span className="w-[136px] shrink-0">
                      <StatePill s={t.state} mode={t.mode} blocked={t.result?.status === 'blocked'} docStage={t.docStage} docReview={t.docReview} mockup={t.uiMockup} cases={!!t.casesPrev} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13.5px] font-medium">
                        <span className="font-mono font-normal text-ink-3">{t.jiraKey}</span> {t.uiMockup ? mockupTitle(t, tasks.filter((x) => x.featureId === t.featureId), repos.find((r) => r.id === t.repoId)?.name ?? '') : t.title}
                        {/* Same-titled tasks (one per app, e.g. the UI mockups): the app tells them apart. */}
                        {t.mode === 'code' && repos.find((r) => r.id === t.repoId) && <span className="ml-1.5 rounded bg-surface-2 px-1.5 py-[1px] text-[11.5px] font-normal text-ink-2">{repos.find((r) => r.id === t.repoId)?.name}</span>}
                      </div>
                      <div className="truncate text-[12px] text-ink-3">
                        {f ? `${f.jiraKey} · ${f.title}` : ''}
                        {t.state === 'question' && t.result?.question ? ` — “${t.result.question}”` : ''}
                        {t.state === 'failed' && t.result?.status === 'blocked' && t.result.summary ? ` — ${t.result.summary.split('\n')[0].slice(0, 140)}` : ''}
                      </div>
                    </div>
                    <Link href={`/m/coding/t/${t.id}`} className={BTN_PRI + ' shrink-0'}>
                      {t.state === 'question' ? 'Trả lời' : t.state === 'failed' ? (t.result?.status === 'blocked' ? 'Gỡ vướng' : 'Xem lỗi & gửi lại') : t.state === 'ready' ? (t.mode === 'doc' ? 'Xem tài liệu' : 'Xem & duyệt') : t.state === 'pushed' ? 'Tạo PR' : 'Push'}
                    </Link>
                  </div>
                )
              })}
            </section>
          )}

          <div className="flex gap-2">
            {(leftIds.size ? (['active', 'released', 'left'] as const) : (['active', 'released'] as const)).map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={show === k}
                onClick={() => setShow(k)}
                className={'h-[30px] rounded-full border px-3 text-[12.5px] ' + (show === k ? 'border-accent bg-accent-soft font-semibold text-accent-ink' : 'border-line text-ink-2')}
              >
                {k === 'active' ? 'Đang làm' : k === 'left' ? 'Đã rời' : 'Đã release'} {features.filter((f) => inShow(k, f)).length}
              </button>
            ))}
            {config.driveRoot && (
              <button
                type="button"
                aria-pressed={show === 'team'}
                onClick={() => setShow('team')}
                className={'h-[30px] rounded-full border px-3 text-[12.5px] ' + (show === 'team' ? 'border-blue-ink bg-blue-soft font-semibold text-blue-ink' : 'border-line text-ink-2')}
                title="Mọi việc trong thư mục chung của team — kể cả việc bạn chưa tham gia (đã release thì không hiện)"
              >
                Của team
              </button>
            )}
          </div>
          {show === 'team' ? (
            <TeamWorksList />
          ) : (
          <section aria-label="Feature" className="overflow-x-auto rounded-[9px] border border-line bg-surface">
            {shown.length === 0 && show === 'released' ? (
              <div className="p-5 text-[13px] text-ink-2">Chưa có việc nào đã release.</div>
            ) : shown.length === 0 ? (
              <div className="p-5 text-[13px] text-ink-2">Chưa có việc nào. Bấm “+ Việc mới” để tạo feature, fix bug, improve hay điều tra bug — hoặc tham gia việc member khác đã chia sẻ trên Drive.</div>
            ) : (
              <div className="min-w-[880px]">
                <div className="grid grid-cols-[minmax(300px,1fr)_260px_200px] gap-4 border-b border-line px-4 py-2 text-[11.5px] text-ink-3">
                  <span>Việc</span>
                  <span>Task</span>
                  <span>Đang diễn ra</span>
                </div>
                {shown.map((f) => {
                  // Only code reaches "merged"; analysis, documents, change requests are steps of their own.
                  const ts = byFeature(f.id).filter((t) => (t.mode === 'code' && !t.uiMockup) || ((f.kind === 'investigate' || f.kind === 'request') && t.mode === 'investigate'))
                  const done = ts.filter((t) => t.state === 'merged').length
                  const live = ts.find((t) => t.state === 'running')
                  const wait = ts.filter(waitsOnUser).length
                  return (
                    <div key={f.id} className="grid grid-cols-[minmax(300px,1fr)_260px_200px] items-center gap-4 border-t border-line px-4 py-3 first:border-t-0 hover:bg-surface-2/40">
                      <div className="flex min-w-0 flex-col gap-1">
                        <Link href={`/m/coding/${f.id}`} className="truncate text-[14px] font-semibold hover:text-accent-ink">
                          <span className={'mr-1.5 rounded px-1.5 py-[1px] align-middle text-[11px] font-semibold ' + KIND_TONE[f.kind]}>{KIND_LABEL[f.kind]}</span>
                          <span className={'mr-1.5 rounded border px-1.5 py-[1px] align-middle text-[11px] font-medium ' + (f.shared ? 'border-blue-ink/40 text-blue-ink' : 'border-line text-ink-3')} title={f.shared ? 'Trong thư mục chung — team thấy' : 'Thư mục riêng trên máy này'}>
                            {f.shared ? 'Chung' : 'Riêng'}
                          </span>
                          <span className="font-mono font-normal text-ink-3">{f.jiraKey}</span> {f.title}
                        </Link>
                        <span className="flex min-w-0 flex-wrap items-center gap-1 text-[12px] text-ink-3">
                          {(f.repos.length ? f.repos : [f.repo]).map((r) => (
                            <span key={r} className="rounded border border-line px-1.5 py-[1px] text-[11.5px] text-ink-2">
                              {r}
                            </span>
                          ))}
                          <span className="ml-1">${f.cost.toFixed(2)}</span>
                        </span>
                      </div>
                      <div className="flex flex-col gap-1.5">
                        {f.progress && (
                          <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-[12px]" title={f.progress.state === 'waiting' ? 'Bước này đang chờ bạn xử lý (duyệt, trả lời…)' : f.progress.state === 'active' ? 'Agent đang làm bước này' : ''}>
                            <span className="shrink-0 text-ink-3">
                              Bước {f.progress.index}/{f.progress.total}:
                            </span>
                            <span className="truncate font-medium">{STEP_LABEL[f.progress.current]}</span>
                            {f.progress.flag ? (
                              <span className={'max-w-full truncate rounded px-1.5 py-[1px] text-[11px] font-semibold ' + (f.progress.flag.loud ? 'bg-crit-soft text-crit' : 'bg-blue-soft text-blue-ink')} title={`${f.progress.flag.label}\n${f.progress.flag.tip}`}>
                                {f.progress.flag.label}
                              </span>
                            ) : (
                              f.progress.state === 'waiting' && <span className="shrink-0 rounded bg-warn-soft px-1.5 py-[1px] text-[11px] font-semibold text-warn">cần bạn</span>
                            )}
                            {f.progress.state === 'active' && <span className="shrink-0 rounded bg-accent-soft px-1.5 py-[1px] text-[11px] font-semibold text-accent-ink">agent đang làm</span>}
                            {f.progress.current !== 'spec' && (f.progress.mockupMissing ?? 0) > 0 && (
                              <span className="shrink-0 rounded bg-crit-soft px-1.5 py-[1px] text-[11px] font-semibold text-crit" title="Mô tả chức năng còn màn chưa có ảnh mockup nào — bước sau đang khoá mềm">
                                thiếu mockup {f.progress.mockupMissing} màn
                              </span>
                            )}
                            {f.progress.current !== 'spec' && (f.progress.mockupUnplaced ?? 0) > 0 && (
                              <span className="shrink-0 rounded bg-warn-soft px-1.5 py-[1px] text-[11px] font-semibold text-warn" title="Đã có ảnh mockup chốt nhưng mô tả chức năng chưa chèn — mở trang mockup của màn, bấm «Nhờ agent chèn vào tài liệu»">
                                {f.progress.mockupUnplaced} màn có ảnh chưa chèn
                              </span>
                            )}
                            {f.progress.scan && (
                              <span className={'shrink-0 rounded px-1.5 py-[1px] text-[11px] font-semibold ' + (f.progress.scan === 'clean' ? 'bg-good-soft text-good' : f.progress.scan === 'done' ? 'bg-warn-soft text-warn' : 'bg-blue-soft text-blue')} title="Code mới từ master vào nhánh việc: agent quét ảnh hưởng">
                                {f.progress.scan === 'running' ? 'đang quét code mới master' : f.progress.scan === 'wait' ? 'chờ quét code mới (repo khác chưa sync)' : f.progress.scan === 'clean' ? '✓ code mới master không ảnh hưởng' : 'code mới master: có việc cần xử lý'}
                              </span>
                            )}
                          </span>
                        )}
                        {f.changes.map((c) => (
                          <Link
                            key={c.base}
                            href={`/m/coding/${f.id}/changes/${c.base}`}
                            title={c.title}
                            className="flex min-w-0 items-center gap-1.5 rounded border border-warn/50 bg-warn-soft px-1.5 py-[2px] text-[11.5px] hover:border-warn"
                          >
                            <span aria-hidden>⚑</span>
                            <span className="shrink-0 font-mono font-semibold">{c.id}</span>
                            <span className="truncate">{c.what}</span>
                          </Link>
                        ))}
                        <div className="flex gap-[3px]">
                          {ts.length === 0 ? null : (
                            ts.map((t) => (
                              <span
                                key={t.id}
                                title={`${t.jiraKey} · ${t.state === 'failed' && t.result?.status === 'blocked' ? 'Agent bị vướng — cần bạn' : TASK_STATE_LABEL[t.state]}`}
                                className={
                                  'h-1.5 flex-1 rounded-full ' +
                                  (t.state === 'merged' || (t.mode === 'doc' && t.docStage === 'published' && !waitsOnUser(t)) ? 'bg-good' : t.state === 'pr' ? 'bg-blue' : waitsOnUser(t) ? 'bg-warn' : t.state === 'running' ? 'bg-accent' : t.state === 'failed' ? 'bg-crit' : 'bg-line-strong')
                                }
                              />
                            ))
                          )}
                        </div>
                        {ts.length > 0 && (
                          <span className="text-[12px] text-ink-2">
                            {f.kind === 'request' ? `${REQUEST_STATE_LABEL[(f.request?.state ?? 'open') as keyof typeof REQUEST_STATE_LABEL] ?? ''}${f.request?.to ? ` · ${f.request.to}` : ''}` : f.kind === 'investigate' ? `${ts.filter((t) => t.state === 'reported').length}/${ts.length} báo cáo` : `Code: ${done}/${ts.length} task đã merge`}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-col gap-0.5 text-[12.5px]">
                        {live ? (
                          <span className="flex items-center gap-1.5 text-accent-ink">
                            <span className="size-1.5 animate-pulse rounded-full bg-accent" />
                            Agent đang làm {live.jiraKey}
                          </span>
                        ) : (
                          <span className="text-ink-3">
                            Cập nhật <Ago epoch={f.updatedAt} />
                          </span>
                        )}
                        {wait > 0 && <span className="text-[12px] text-warn">{wait} việc chờ bạn</span>}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </section>
          )}
        </>
      )}
    </div>
  )
}

/* ── new feature ────────────────────────────────────────────────────────── */

function NewFeature({ repos, config, onCreated }: { repos: Array<{ id: string; name: string }>; config: CodingConfig; onCreated: (id: number) => void }) {
  const [kind, setKind] = useState<ItemKind>('feature')
  const [mode, setMode] = useState<'new' | 'join'>('new')
  /** Kept on this machine only (thư mục riêng) instead of the team's shared folder. */
  /** Default by kind: a feature is the team's (shared folder); a bug fix, hotfix, improvement or investigation is kept on this machine. */
  const defaultPrivate = (k: ItemKind) => (k === 'feature' ? false : Boolean(config.localRoot) || !config.driveRoot)
  const [priv, setPriv] = useState(defaultPrivate('feature'))
  const [key, setKey] = useState('')
  const [title, setTitle] = useState('')
  /** A request: the language its reply is written in (chosen per request). */
  const [replyLang, setReplyLang] = useState<'vi' | 'en'>('vi')
  /** Made from a request ("Làm luôn"): its id — its documents come along. */
  const [fromRequest, setFromRequest] = useState<{ id: number; key: string } | null>(null)
  // Opened from an investigation ("Chuyển thành fix bug"): ?kind=bugfix&key=…&title=…
  useEffect(() => {
    const q = new URLSearchParams(window.location.search)
    const k = q.get('kind')
    if (isItemKind(k)) setKind(k)
    if (q.get('key')) setKey(q.get('key') ?? '')
    if (q.get('title')) setTitle(q.get('title') ?? '')
    if (Number(q.get('from'))) setFromRequest({ id: Number(q.get('from')), key: q.get('fromKey') ?? '' })
    // From a work's read-only view ("Tham gia làm chung"): ?join=<kind>/<folder>
    const j = (q.get('join') ?? '').split('/')
    if (isItemKind(j[0]) && j[1]) {
      setKind(j[0])
      setMode('join')
      setJoinTarget(j.slice(1).join('/'))
    }
  }, [])
  const [joinTarget, setJoinTarget] = useState('')
  const [ticketMsg, setTicketMsg] = useState('')
  /** Every repo the work touches (iOS Lite = ios-lite + sdk…), each with its parent branch. */
  const [rows, setRows] = useState<RepoChoice[]>(repos[0] ? [{ id: 1, repoId: repos[0].id, base: '', touched: false, ok: false }] : [])
  const [refs, setRefs] = useState<Set<string>>(new Set())
  /** A feature already part-way: documents written, some code done. */
  const [midway, setMidway] = useState(false)
  const [midwayNote, setMidwayNote] = useState('')
  const [folders, setFolders] = useState<string[] | null>(null)
  const [folder, setFolder] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const rule = parentRule(kind)
  useEffect(() => {
    setPriv(defaultPrivate(kind))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind])
  /** A feature is the team's: it needs the shared folder (a private one is the exception, said so). */
  const featureNeedsShare = kind === 'feature' && !config.driveRoot

  useEffect(() => {
    if (mode !== 'join') return
    setFolders(null)
    void driveFoldersAction(kind).then((r) => (r.ok ? setFolders(r.folders ?? []) : setMsg(r.message)))
  }, [mode, kind])
  // Opened to join one work: pick its folder once the list is in.
  useEffect(() => {
    if (joinTarget && folders?.includes(joinTarget) && !folder) pickFolder(joinTarget)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [joinTarget, folders])

  const readTicket = () =>
    start(async () => {
      const r = await ticketAction(key)
      setTicketMsg(r.ok ? '' : r.message)
      if (r.ok && r.summary && !title) setTitle(r.summary)
    })

  const [joinNote, setJoinNote] = useState('')
  const pickFolder = (name: string) => {
    setFolder(name)
    setJoinNote('')
    const m = /^([A-Z][A-Z0-9]+-\d+)/.exec(name)
    if (m) setKey(m[1])
    if (!name) return
    // Teammates' status files say which repos and parent branches the work uses: fill the form the same.
    void joinInfoAction(kind, name).then((r) => {
      if (!r.ok) return
      if (r.key) setKey(r.key)
      if (r.title) setTitle(r.title)
      const known = (r.repos ?? []).filter((x) => x.repoId)
      const missing = (r.repos ?? []).filter((x) => !x.repoId).map((x) => x.name)
      if (known.length) setRows(known.map((x, i) => ({ id: i + 1, repoId: x.repoId, base: x.baseRef, scope: x.scope ?? '', touched: true, ok: false })))
      setJoinNote(
        [
          r.members?.length ? `Đang làm: ${r.members.join(', ')} — đã điền repo và nhánh cha theo việc của họ.` : 'Chưa có member nào ghi trạng thái trong thư mục này.',
          missing.length ? `Máy này chưa có repo: ${missing.join(', ')} (thêm trong Cấu hình Code review, đặt cùng tên).` : '',
        ]
          .filter(Boolean)
          .join(' '),
      )
    })
  }

  const [ask, setAsk] = useState(false)
  const create = () =>
    start(async () => {
      const r = await createFeatureAction({
        kind,
        key,
        title,
        repos: rows.map((x) => ({ repoId: x.repoId, baseRef: kind === 'improve' ? 'master' : x.base, scope: x.scope ?? '' })),
        inProgress: kind === 'feature' && midway ? { note: midwayNote } : undefined,
        private: mode === 'new' && priv,
        refRepos: [...refs],
        folderName: mode === 'join' ? folder : undefined,
        replyLang: kind === 'request' ? replyLang : undefined,
        fromRequest: fromRequest && kind !== 'request' ? fromRequest.id : undefined,
      })
      if (r.ok && r.id) onCreated(r.id)
      else setMsg(r.message)
    })

  const request = kind === 'request'
  const folderName = mode === 'join' ? folder : request && !key ? (title ? featureFolderName('REQ-n', title) : '') : key ? featureFolderName(key.toUpperCase(), title || key) : ''
  const allOk = rows.length > 0 && rows.every((x) => x.ok)
  const step = (n: number) => (mode === 'join' ? n + 1 : n)
  const update = (id: number, patch: Partial<RepoChoice>) => setRows((rs) => rs.map((x) => (x.id === id ? { ...x, ...patch } : x)))

  return (
    <div className="flex flex-col gap-3.5">
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Loại việc">
        {(Object.keys(KIND_LABEL) as ItemKind[]).map((k) => (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={kind === k}
            onClick={() => {
              setKind(k)
              setRows((rs) => rs.map((x) => ({ ...x, touched: false })))
            }}
            className={'h-[32px] rounded-full border px-3.5 text-[12.5px] ' + (kind === k ? 'border-accent bg-accent-soft font-semibold text-accent-ink' : 'border-line text-ink-2 hover:border-line-strong')}
          >
            {KIND_LABEL[k]}
          </button>
        ))}
      </div>
      <p className="-mt-1 text-[12.5px] text-ink-2">{KIND_HELP[kind]}</p>

      <div className="flex gap-2">
        <button type="button" aria-pressed={mode === 'new'} onClick={() => setMode('new')} className={'h-[28px] rounded-full border px-3 text-[12px] ' + (mode === 'new' ? 'border-accent text-accent-ink' : 'border-line text-ink-3')}>
          Tạo mới
        </button>
        {config.driveRoot && (
          <button type="button" aria-pressed={mode === 'join'} onClick={() => setMode('join')} className={'h-[28px] rounded-full border px-3 text-[12px] ' + (mode === 'join' ? 'border-accent text-accent-ink' : 'border-line text-ink-3')}>
            Tham gia việc có sẵn trên Drive
          </button>
        )}
      </div>

      {mode === 'new' && (
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Chia sẻ">
          {([false, true] as const).map((p) => (
            <button
              key={String(p)}
              type="button"
              role="radio"
              aria-checked={priv === p}
              disabled={p ? !config.localRoot : !config.driveRoot}
              title={p && !config.localRoot ? 'Chọn “Thư mục riêng” trong Cấu hình trước' : !p && !config.driveRoot ? 'Chưa có thư mục chung — điền “Thư mục chung” trong Cấu hình khi team có thư mục share' : ''}
              onClick={() => setPriv(p)}
              className={'flex flex-col items-start rounded-md border px-3 py-1.5 text-left ' + (priv === p ? 'border-accent bg-accent-soft' : 'border-line disabled:opacity-50')}
            >
              <span className="text-[12.5px] font-semibold">
                {p ? 'Làm riêng' : 'Làm chung với team'}
                {!p && kind === 'feature' ? ' (quy định cho feature)' : ''}
                {p && kind !== 'feature' ? ' (mặc định cho loại này)' : ''}
              </span>
              <span className="text-[11.5px] text-ink-3">{p ? 'Thư mục trên máy này — chia sẻ sau được' : 'Thư mục chung trên Drive — member khác tham gia được'}</span>
            </button>
          ))}
        </div>
      )}
      {mode === 'new' && featureNeedsShare && (
        <p className="rounded-md border border-warn/50 bg-warn-soft px-3 py-2 text-[12.5px]">
          Feature làm chung với team: điền <b>Thư mục chung</b> (Shared drive của team) trong Cấu hình trước khi tạo feature.
        </p>
      )}
      {mode === 'new' && kind === 'feature' && priv && !featureNeedsShare && (
        <p className="text-[12px] text-warn">Feature thường làm chung với team — chỉ làm riêng khi là thử nghiệm cá nhân; muốn làm chung sau thì bấm “Chia sẻ với team…” trên màn việc.</p>
      )}

      {mode === 'join' && (
        <Step n={1} title="Thư mục trên Drive">
          <p className="text-[12.5px] text-ink-2">
            Member khác chia sẻ thư mục cho bạn → mở link → “Add shortcut to Drive” vào{' '}
            <span className="font-mono">
              {config.driveRoot || '(chưa chọn)'}/{KIND_DIR[kind]}
            </span>{' '}
            → chọn ở đây.
          </p>
          <select value={folder} onChange={(e) => pickFolder(e.target.value)} className={INPUT} aria-label="Thư mục">
            <option value="">{folders === null ? 'Đang đọc thư mục…' : folders.length ? '— chọn thư mục —' : 'Không có thư mục nào'}</option>
            {(folders ?? []).map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
          {joinNote && <p className="text-[12px] text-ink-2">{joinNote}</p>}
        </Step>
      )}

      {fromRequest && !request && (
        <p className="rounded-md border border-good/40 bg-good-soft px-3 py-2 text-[12.5px]">
          Tạo từ yêu cầu <b>{fromRequest.key || `#${fromRequest.id}`}</b>: tài liệu đính kèm và bản trả lời mới nhất của yêu cầu được chép vào <span className="font-mono">docs/refs/</span> của việc mới; yêu cầu ghi «Đã chuyển thành việc».
        </p>
      )}
      {request && mode === 'new' ? (
        <Step n={step(1)} title="Yêu cầu" hint="Chưa có Jira — app tự đặt mã REQ-1, REQ-2… Nội dung, PDF, ảnh thêm ở bước «Mô tả & tài liệu» sau khi tạo.">
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Tên ngắn: vd «Khách hỏi về gửi file lớn»" className={INPUT} aria-label="Tên yêu cầu" />
          <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
            <span className="text-ink-2">Ngôn ngữ tin phản hồi:</span>
            {(['vi', 'en'] as const).map((l) => (
              <button key={l} type="button" aria-pressed={replyLang === l} onClick={() => setReplyLang(l)} className={'h-[28px] rounded-full border px-3 text-[12px] ' + (replyLang === l ? 'border-accent bg-accent-soft text-accent-ink' : 'border-line text-ink-3')}>
                {l === 'vi' ? 'Tiếng Việt' : 'English'}
              </button>
            ))}
            <Help text="Agent soạn tin phản hồi cho khách / sếp bằng ngôn ngữ này (báo cáo cho bạn vẫn tiếng Việt). Đổi lại được ở màn yêu cầu." />
          </div>
        </Step>
      ) : (
      <Step n={step(1)} title="Ticket Jira">
        <div className="flex flex-wrap gap-2">
          <input value={key} onChange={(e) => setKey(e.target.value.toUpperCase())} onBlur={() => key && readTicket()} placeholder="VT-2451" className={INPUT + ' w-40 font-mono'} aria-label="Mã ticket" />
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Tên (đọc từ Jira)" className={INPUT + ' min-w-0 flex-1'} aria-label="Tên" />
          <button type="button" className={BTN} disabled={busy || !key} onClick={readTicket}>
            Đọc từ Jira
          </button>
          <Help text="Đọc ticket trên Jira (chỉ đọc, không ghi gì lên Jira) để kiểm tra mã có đúng không; ô Tên đang trống thì điền tên ticket vào." />
        </div>
        {ticketMsg && <div className="text-[12px] text-crit">{ticketMsg}</div>}
      </Step>
      )}

      <Step
        n={step(2)}
        title={kind === 'investigate' || request ? 'Repo và nhánh để đọc code' : kind === 'improve' ? 'Repo' : 'Repo và nhánh cha'}
        hint={kind === 'investigate' || request || kind === 'improve' ? undefined : 'Mỗi repo một nhánh cha (vd iOS Lite = ios-lite + sdk, thêm ios-classic nếu Classic cũng làm). Task sau này chỉ làm trong một repo.'}
      >
        {rows.map((x) => (
          <RepoRow
            key={x.id}
            kind={kind}
            repos={repos}
            ticketKey={key}
            title={title}
            value={x}
            prefix={config.repoBranchPrefix?.[x.repoId] ?? 'ctalk/'}
            onChange={(patch) => update(x.id, patch)}
            onRemove={rows.length > 1 ? () => setRows((rs) => rs.filter((y) => y.id !== x.id)) : undefined}
          />
        ))}
        {repos.length > rows.length && (
          <button
            type="button"
            className={BTN + ' self-start'}
            onClick={() => setRows((rs) => [...rs, { id: Math.max(0, ...rs.map((y) => y.id)) + 1, repoId: repos.find((r) => !rs.some((y) => y.repoId === r.id))?.id ?? repos[0].id, base: '', touched: false, ok: false }])}
          >
            + Thêm repo
          </button>
        )}
        <p className="text-[12px] text-ink-3">{KIND_BRANCH_NOTE[kind]}</p>
        {kind === 'feature' && (
          <div className="flex flex-col gap-1.5 rounded-md border border-line px-3 py-2">
            <label className="flex items-center gap-2 text-[12.5px] font-medium">
              <input type="checkbox" checked={midway} onChange={(e) => setMidway(e.target.checked)} />
              Việc đang làm dở — đã có tài liệu và đã code một phần
            </label>
            {midway && (
              <>
                <p className="text-[12px] text-ink-3">
                  Bước phân tích đọc code trên nhánh feature và các nhánh task để lập bảng Đã làm / Đang làm / Chưa làm cho từng repo, chỉ đề xuất task cho phần còn lại. Tài liệu Confluence đã có thì dùng lại ở bước Mô tả chức năng / TDD (“Dùng trang Confluence có sẵn”); nhánh task đã có nhập ở bước Task &amp; code.
                </p>
                <textarea value={midwayNote} onChange={(e) => setMidwayNote(e.target.value)} rows={3} className={INPUT + ' text-[12.5px]'} placeholder="Hiện trạng (tuỳ chọn): Lite xong A, B; đang làm C ở nhánh ctalk/task/VT-123; Classic chưa làm…" />
              </>
            )}
          </div>
        )}
      </Step>

      {(kind === 'feature' || kind === 'investigate' || request) && (
        <Step n={step(3)} title="Code nền tảng khác để tham khảo" optional hint="Clone web / desktop… khai báo trong Cấu hình. Chỉ bước phân tích đọc, không bao giờ sửa.">
          {config.refRepos.length === 0 ? (
            <span className="text-[12.5px] text-ink-3">Chưa khai báo repo tham khảo nào.</span>
          ) : (
            <div className="flex flex-wrap gap-3">
              {config.refRepos.map((r) => (
                <label key={r.id} className="flex items-center gap-2 text-[12.5px]">
                  <input
                    type="checkbox"
                    checked={refs.has(r.id)}
                    onChange={() =>
                      setRefs((x) => {
                        const n = new Set(x)
                        if (n.has(r.id)) n.delete(r.id)
                        else n.add(r.id)
                        return n
                      })
                    }
                  />
                  {r.name}
                </label>
              ))}
            </div>
          )}
        </Step>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={BTN_LG_PRI} disabled={busy || (request && mode === 'new' ? !title.trim() : !key) || !allOk || (mode === 'join' && !folder) || (mode === 'new' && featureNeedsShare)} onClick={() => (setMsg(''), setAsk(true))}>
          {mode === 'join' ? 'Tham gia' : `Tạo ${KIND_LABEL[kind].toLowerCase()}`}
        </button>
        <Help
          align="left"
          text={
            mode === 'join'
              ? 'Mở hộp xác nhận rồi thêm việc của member khác vào máy bạn: dùng thư mục có sẵn trên Drive (chỉ thêm thư mục con còn thiếu, không sửa file của người khác) và lưu việc vào DB của app. Chưa tạo nhánh git, chưa chạy agent.'
              : 'Mở hộp xác nhận rồi tạo việc: kiểm tra nhánh cha có trên origin, tạo thư mục của việc (thư mục chung trên Drive hoặc thư mục riêng) với các thư mục con và _feature.md, lưu việc vào DB của app. Chưa tạo nhánh git, chưa chạy agent, không ghi gì lên Jira.'
          }
        />
        {folderName && (
          <span className="text-[12px] text-ink-3">
            Thư mục:{' '}
            <span className="font-mono">
              {KIND_DIR[kind]}/{folderName}
            </span>
          </span>
        )}
        {msg && !ask && <span className="text-[12px] text-crit">{msg}</span>}
      </div>
      {ask && (
        <ConfirmDialog
          title={mode === 'join' ? 'Xác nhận tham gia' : `Xác nhận tạo ${KIND_LABEL[kind].toLowerCase()}`}
          rows={[
            { label: 'Loại', value: KIND_LABEL[kind] },
            request && mode === 'new' ? { label: 'Yêu cầu', value: `${title} · mã tự đặt REQ-n · phản hồi ${replyLang === 'en' ? 'English' : 'tiếng Việt'}` } : { label: 'Ticket', value: `${key} · ${title || key}` },
            ...rows.map((x) => ({
              label: repos.find((r) => r.id === x.repoId)?.name ?? x.repoId,
              value: kind === 'improve' ? 'task tách từ master → PR vào ctalk/develop' : kind === 'investigate' || request ? `đọc ${x.base}` : `nhánh cha ${x.base} → PR của task vào ${prTarget(kind, x.base)}`,
              mono: true,
            })),
            ...(refs.size ? [{ label: 'Tham khảo', value: config.refRepos.filter((r) => refs.has(r.id)).map((r) => r.name).join(', ') }] : []),
            { label: mode === 'new' && priv ? 'Thư mục riêng (máy này)' : 'Thư mục chung (team thấy)', value: `${mode === 'new' && priv ? config.localRoot : config.driveRoot}/${KIND_DIR[kind]}/${folderName}`, mono: true },
          ]}
          notes={[
            mode === 'join'
              ? 'Dùng thư mục có sẵn; app chỉ thêm các thư mục con còn thiếu, không sửa file nào của người khác.'
              : 'App tạo thư mục này trên Drive (đồng bộ cho người được chia sẻ) với các thư mục con và _feature.md; nếu đã có _feature.md thì giữ nguyên.',
            'Chưa tạo nhánh git nào ở bước này.',
          ]}
          error={msg}
          busy={busy}
          actions={[{ label: mode === 'join' ? 'Tham gia' : 'Tạo', primary: true, onClick: create }]}
          onClose={() => setAsk(false)}
        />
      )}
    </div>
  )
}

interface RepoChoice {
  id: number
  repoId: string
  base: string
  /** This repo does only part of the work: what, for every agent ('' = everything). */
  scope?: string
  touched: boolean
  /** The parent is valid and on origin (or not needed). */
  ok: boolean
}

/** One repo of the work: its parent branch, checked against origin, with the commands to create it when it is missing. */
function RepoRow({
  kind,
  repos,
  ticketKey,
  title,
  value: x,
  prefix,
  onChange,
  onRemove,
}: {
  kind: ItemKind
  repos: Array<{ id: string; name: string }>
  ticketKey: string
  title: string
  value: RepoChoice
  /** The repo's branch prefix (Cấu hình): ctalk/ by default, none for iOS Classic. */
  prefix: string
  onChange: (patch: Partial<RepoChoice>) => void
  onRemove?: () => void
}) {
  const rule = parentRule(kind, prefix)
  const [branches, setBranches] = useState<string[]>([])
  const [loadedFor, setLoadedFor] = useState('')
  const [reload, setReload] = useState(0)
  /** The last fetch: when, and what went wrong if it did (a branch just pushed shows up after a fetch). */
  const [fetched, setFetched] = useState<{ at: number; error: string } | null>(null)
  /** A fetch from origin in progress (the list shown meanwhile is the one from the clone's last fetch). */
  const [fetching, setFetching] = useState(false)
  useEffect(() => {
    let live = true
    let fresh = false
    setFetching(true)
    // What the clone already knows, at once; then fetch origin and read again.
    void branchesAction(x.repoId, false).then((r) => {
      if (!live || fresh || !r.ok) return
      setBranches(r.branches ?? [])
      setLoadedFor(x.repoId)
    })
    void branchesAction(x.repoId).then((r) => {
      if (!live) return
      fresh = true
      if (r.ok) setBranches(r.branches ?? [])
      setLoadedFor(x.repoId)
      setFetching(false)
      setFetched({ at: Date.now(), error: r.ok ? '' : r.message })
    })
    return () => {
      live = false
    }
  }, [x.repoId, reload])
  // The parent branch the rules name for this ticket, until the user picks another.
  useEffect(() => {
    if (!x.touched) onChange({ base: ticketKey || !rule.userCreates ? rule.suggest(ticketKey, title) : '' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, ticketKey, title, x.touched, prefix])
  const loaded = loadedFor === x.repoId
  const base = kind === 'improve' ? 'master' : x.base
  const exists = loaded && branches.includes(base)
  const ok = rule.matches(base) && exists
  useEffect(() => {
    if (ok !== x.ok) onChange({ ok })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ok])
  const options = kind === 'investigate' || kind === 'request' ? branches : branches.filter((b) => rule.matches(b))

  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-line px-2.5 py-2">
      <div className="grid gap-2 sm:grid-cols-[220px_minmax(0,1fr)_auto]">
        <select value={x.repoId} onChange={(e) => onChange({ repoId: e.target.value, touched: false })} className={INPUT} aria-label="Repo">
          {repos.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
        {kind === 'improve' ? (
          <span className="rounded-md border border-line bg-surface-2 px-2.5 py-1.5 text-[12.5px]">
            Tách thẳng từ <span className="font-mono">master</span>, PR vào <span className="font-mono">ctalk/develop</span>
          </span>
        ) : (
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 flex-1">
              <BranchPicker value={x.base} onChange={(v) => onChange({ base: v, touched: true })} options={loaded ? options : []} loading={!loaded} placeholder={rule.hint} ariaLabel="Nhánh cha" />
            </span>
            <button
              type="button"
              className={BTN + ' shrink-0'}
              disabled={fetching}
              title={fetched ? `Fetch lần cuối ${new Date(fetched.at).toLocaleTimeString('vi-VN')} — bấm để lấy nhánh mới nhất trên origin` : 'Lấy nhánh mới nhất trên origin'}
              onClick={() => setReload((n) => n + 1)}
            >
              {fetching ? 'Đang fetch…' : '↻ Fetch'}
            </button>
            <Help text="Chạy git fetch origin trong clone của repo rồi đọc lại danh sách nhánh — dùng khi vừa tạo / push nhánh cha mà chưa thấy trong danh sách. Không đổi nhánh hay file nào." />
          </span>
        )}
        {onRemove ? (
          <button type="button" className={BTN} onClick={onRemove}>
            Bỏ
          </button>
        ) : (
          <span />
        )}
      </div>
      {fetched?.error && <span className="text-[12px] text-crit">Không fetch được origin: {fetched.error}</span>}
      {loaded && kind !== 'investigate' && kind !== 'request' && !options.length && (
        <span className="text-[12px] text-ink-3">Chưa thấy nhánh nào dạng {rule.hint} trên origin — tạo và push rồi bấm “↻ Fetch”.</span>
      )}
      {base && (
        <div className="flex flex-col gap-1.5 text-[12.5px]">
          {!rule.matches(base) ? (
            <span className="text-crit">Nhánh cha phải dạng {rule.hint}.</span>
          ) : !loaded ? (
            <span className="text-ink-3">Đang kiểm tra trên origin…</span>
          ) : exists ? (
            <span className="text-good">✓ {base} có trên origin.{fetching ? <span className="text-ink-3"> (đang fetch lại cho mới nhất…)</span> : null}</span>
          ) : fetching ? (
            <span className="text-ink-3">Chưa thấy {base} trong lần fetch trước — đang fetch origin…</span>
          ) : rule.userCreates ? (
            <>
              <span className="text-warn">Chưa có trên origin — module không tạo nhánh này. Bạn tạo và push (trong repo này) bằng lệnh dưới, rồi bấm Kiểm tra lại:</span>
              <pre className="rounded-md bg-ground px-3 py-2 font-mono text-[12px]">{createParentCommands(base)}</pre>
              <div className="flex gap-2">
                <CopyButton text={createParentCommands(base)} label="Copy lệnh" />
                <button type="button" className={BTN} onClick={() => setReload((n) => n + 1)}>
                  Kiểm tra lại
                </button>
                <Help align="left" text="Fetch origin trong clone của repo rồi xem nhánh cha đã có chưa. Bấm sau khi đã chạy lệnh tạo và push nhánh ở trên." />
              </div>
            </>
          ) : (
            <span className="text-crit">Không thấy {base} trên origin.</span>
          )}
        </div>
      )}
      {kind !== 'investigate' && kind !== 'request' && <ScopeField value={x.scope ?? ''} onChange={(v) => onChange({ scope: v })} />}
    </div>
  )
}

/** A repo that does only part of the work (e.g. iOS Classic): one line every agent of that repo goes by. */
function ScopeField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(Boolean(value))
  if (!open)
    return (
      <button type="button" className="self-start text-[12px] text-accent-ink hover:underline" onClick={() => setOpen(true)}>
        + Phạm vi riêng (repo này chỉ làm một phần)
      </button>
    )
  return (
    <label className="flex flex-col gap-1 text-[12px]">
      <span className="text-ink-2">Phạm vi riêng — mọi agent của repo này chỉ làm đúng phần này (trống = làm đủ)</span>
      <textarea value={value} onChange={(e) => onChange(e.target.value)} rows={2} className={INPUT + ' text-[12.5px]'} placeholder="Vd: Classic chỉ đối ứng bộ lọc theo loại phòng (A, B); KHÔNG làm picker mới (C) và Mute all (D); màn chọn giữ UI cũ, chỉ thêm 3 option." />
    </label>
  )
}

const KIND_HELP: Record<ItemKind, string> = {
  feature: 'Nhiều task, làm lần lượt: mỗi task PR vào nhánh feature, merge xong mới tách task tiếp.',
  bugfix: 'Bạn tạo nhánh ctalk/bugfix/<MÃ>; agent tách ctalk/task từ đó, viết test tái hiện lỗi rồi sửa.',
  hotfix: 'Bạn tạo nhánh ctalk/hotfix/<MÃ>; agent tách ctalk/task từ đó để sửa.',
  improve: 'Không cần nhánh cha: agent tạo ctalk/task/<MÃ> từ master, PR vào ctalk/develop.',
  investigate: 'Agent chỉ đọc code (không sửa, không tạo nhánh) rồi viết báo cáo vào thư mục chung + khung markdown để bạn copy lên Jira.',
  request: 'Khách / sếp gửi yêu cầu, câu hỏi, PDF, ảnh — chưa có Jira. Agent chỉ đọc code + tài liệu: trả lời từng câu, chỗ cần hỏi lại, việc cần làm + ước lượng, và soạn sẵn tin phản hồi. Rồi bạn quyết: làm luôn (chuyển thành việc khi có Jira), để sau, hay chỉ trả lời.',
}

const KIND_BRANCH_NOTE: Record<ItemKind, string> = {
  feature: 'Bạn tự tạo nhánh ctalk/feature/*. Task tách ctalk/task/* từ đây và PR vào lại đây.',
  bugfix: 'Bạn tự tạo nhánh ctalk/bugfix/<MÃ> từ master. Task tách ctalk/task/* từ đây và PR vào lại đây.',
  hotfix: 'Bạn tự tạo nhánh ctalk/hotfix/<MÃ> từ master. Task tách ctalk/task/* từ đây và PR vào lại đây.',
  improve: 'Mỗi task một nhánh ctalk/task/<MÃ> từ master mới nhất.',
  investigate: 'Agent đọc nhánh này như đang có trên origin (bản mới nhất), chỉ đọc.',
  request: 'Agent đọc các nhánh này như đang có trên origin (bản mới nhất), chỉ đọc — chọn mọi app / repo yêu cầu có thể đụng tới.',
}

function RepoNotes({ repo }: { repo: { id: string; name: string } }) {
  const [n, setN] = useState<NotesState | null>(null)
  const [text, setText] = useState('')
  const [editing, setEditing] = useState(false)
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const load = useCallback(async () => {
    const r = await repoNotesAction(repo.id)
    if (r.notes) setN(r.notes)
  }, [repo.id])
  useEffect(() => {
    void load()
  }, [load])
  useEffect(() => {
    if (!n?.running) return
    const t = setInterval(() => void load(), 5000)
    return () => clearInterval(t)
  }, [n?.running, load])
  const open = (value: string) => {
    setText(value)
    setEditing(true)
  }
  return (
    <div className="flex flex-col gap-2 rounded-md border border-line px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
        <span className="font-medium">{repo.name}</span>
        <span className="font-mono text-[11.5px] text-ink-3">{n?.file}</span>
        {n?.running ? (
          <span className="flex items-center gap-1.5 text-accent-ink">
            <span className="size-1.5 animate-pulse rounded-full bg-accent" /> agent đang đọc repo…
          </span>
        ) : n?.draft ? (
          <span className="rounded-full bg-warn-soft px-2 py-[1px] text-[11.5px] text-warn">có bản nháp chờ duyệt</span>
        ) : n?.current ? (
          <span className="text-good">✓ đã có</span>
        ) : (
          <span className="text-ink-3">chưa có</span>
        )}
        <div className="ml-auto flex gap-2">
          {n?.draft && !editing && (
            <button type="button" className={BTN_PRI} onClick={() => open(n.draft)}>
              Xem &amp; sửa bản nháp
            </button>
          )}
          {n?.current && !editing && (
            <button type="button" className={BTN} onClick={() => open(n.current)}>
              Sửa
            </button>
          )}
          <button
            type="button"
            className={BTN}
            disabled={busy || n?.running}
            onClick={() =>
              start(async () => {
                const r = await draftRepoNotesAction(repo.id)
                setMsg(r.message)
                await load()
              })
            }
          >
            {n?.current ? 'Agent cập nhật' : 'Agent viết bản nháp'}
          </button>
          <Help text={`Chạy một agent chỉ đọc (tốn token, vài phút) trên bản sao nhánh ctalk/develop / develop / master mới nhất của repo để ${n?.current ? 'cập nhật' : 'viết'} ghi chú kiến trúc. Kết quả là bản nháp chờ bạn xem, sửa và lưu — chưa thay ghi chú agent khác đang đọc.`} />
        </div>
      </div>
      {n?.error && !n.running && <span className="text-[12px] text-crit">Lần viết trước lỗi: {n.error.slice(0, 200)}</span>}
      {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
      {editing && (
        <>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={18} className={INPUT + ' font-mono text-[12px]'} aria-label={`Ghi chú kiến trúc ${repo.name}`} />
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={BTN_PRI}
              disabled={busy || !text.trim()}
              onClick={() =>
                start(async () => {
                  const r = await saveRepoNotesAction(repo.id, text)
                  setMsg(r.message)
                  if (r.ok) setEditing(false)
                  await load()
                })
              }
            >
              Lưu ghi chú
            </button>
            <Help align="left" text={`Ghi nội dung trong ô vào ${n?.file ?? 'file ghi chú của repo'} (mọi agent đọc trước khi làm trong repo này) và bỏ bản nháp. File nằm trong repo của app — nhớ commit để team cùng dùng.`} />
            <button type="button" className={BTN} onClick={() => setEditing(false)}>
              Đóng
            </button>
            {n?.draft && (
              <button
                type="button"
                className={BTN_GHOST}
                onClick={() =>
                  start(async () => {
                    await discardRepoDraftAction(repo.id)
                    setEditing(false)
                    await load()
                  })
                }
              >
                Bỏ bản nháp
              </button>
            )}
            {n?.draft && <Help align="left" text="Xoá bản nháp agent vừa viết; ghi chú hiện tại (nếu có) giữ nguyên." />}
          </div>
        </>
      )}
    </div>
  )
}

/** Confluence pages used as document templates: read once, saved as markdown, refreshed on demand. */
function TemplatePages({ pages, repos, onChanged }: { pages: CodingConfig['templatePages']; repos: Array<{ id: string; name: string }>; onChanged: () => void }) {
  const [target, setTarget] = useState('spec')
  const [url, setUrl] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const label = (p: { kind: string; repoId: string }) => (p.kind === 'spec' ? 'Mô tả chức năng' : `TDD ${repos.find((r) => r.id === p.repoId)?.name ?? p.repoId}`)
  const add = (kind: 'spec' | 'tdd', repoId: string, link: string) =>
    start(async () => {
      const r = await addTemplatePageAction({ kind, repoId, url: link })
      setMsg(r.message)
      if (r.ok) {
        setUrl('')
        onChanged()
      }
    })
  return (
    <div className="flex flex-col gap-2 border-t border-line pt-3">
      <span className="text-[12.5px] font-medium">Mẫu từ trang Confluence có sẵn</span>
      <span className="text-[11.5px] text-ink-3">Dán link một tài liệu đã viết chuẩn (vd một TDD / mô tả chức năng cũ) — app đọc trang (chỉ đọc), lưu bản markdown trên máy để agent bắt chước và reviewer soát theo. Trang đổi thì bấm Cập nhật.</span>
      {pages.map((p) => (
        <div key={`${p.kind}-${p.repoId}-${p.pageId}`} className="flex flex-wrap items-center gap-2 text-[12.5px]">
          <span className="rounded bg-surface-2 px-1.5 py-[1px] text-[11.5px] text-ink-2">{label(p)}</span>
          <a href={p.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate text-accent-ink hover:underline">
            {p.title}
          </a>
          <span className="text-[11.5px] text-ink-3">lưu {new Date(p.savedAt).toLocaleDateString('vi-VN')}</span>
          <button type="button" className={BTN} disabled={busy} onClick={() => add(p.kind, p.repoId, p.url)}>
            Cập nhật
          </button>
          <Help text="Đọc lại trang Confluence này (chỉ đọc) và ghi đè bản markdown mẫu đã lưu trên máy — dùng khi trang gốc đã sửa." />
          <button
            type="button"
            className={BTN}
            disabled={busy}
            onClick={() =>
              start(async () => {
                const r = await removeTemplatePageAction({ kind: p.kind, repoId: p.repoId, pageId: p.pageId })
                setMsg(r.message)
                onChanged()
              })
            }
          >
            Bỏ
          </button>
          <Help text="Bỏ trang này khỏi danh sách mẫu trong cấu hình (lưu ngay) và xoá bản markdown đã lưu trên máy nếu không mẫu nào khác dùng nó. Trang Confluence không bị đụng tới." />
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        <select value={target} onChange={(e) => setTarget(e.target.value)} className="w-56 rounded-md border border-line bg-ground px-2 py-1.5 text-[13px]" aria-label="Mẫu cho">
          <option value="spec">Mẫu mô tả chức năng</option>
          {repos.map((r) => (
            <option key={r.id} value={`tdd:${r.id}`}>
              Mẫu TDD · {r.name}
            </option>
          ))}
        </select>
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Link trang Confluence" className={INPUT + ' min-w-0 flex-1'} aria-label="Link trang mẫu" />
        <button type="button" className={BTN} disabled={busy || !url.trim()} onClick={() => (target === 'spec' ? add('spec', '', url) : add('tdd', target.slice(4), url))}>
          {busy ? 'Đang đọc…' : 'Thêm mẫu'}
        </button>
        <Help text="Đọc trang Confluence ở link (chỉ đọc), lưu thành markdown trên máy và thêm vào cấu hình (lưu ngay) làm mẫu cho loại tài liệu đã chọn — agent viết bắt chước, reviewer soát theo." />
      </div>
      {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
    </div>
  )
}

/** The Xcode a repo builds with: one found on this Mac, or a path typed by hand (checked). */
/** Fills a repo's test destination from the simulators / devices of this Mac (the list is read on demand: xcrun is slow). Save the settings after. */
function DestPicker({ repoId, onPick }: { repoId: string; onPick: (destination: string) => void }) {
  const [list, setList] = useState<Array<{ value: string; label: string; group: string; usable: boolean }> | null>(null)
  const [busy, setBusy] = useState(false)
  if (!list)
    return (
      <button
        type="button"
        className="self-start text-[12px] text-accent-ink hover:underline"
        disabled={busy}
        onClick={() => {
          setBusy(true)
          void runDestinationsAction(repoId).then((r) => {
            setBusy(false)
            setList(
              (r.dests ?? []).map((d) => ({
                value: d.kind === 'sim' ? `platform=iOS Simulator,name=${d.name},OS=${d.os}` : `platform=iOS,id=${d.id}`,
                label: `${d.name}${d.kind === 'device' && d.os ? ` · iOS ${d.os}` : ''}${d.note ? ` — ${d.note}` : ''}`,
                group: d.kind === 'device' ? 'Máy thật (test chạy trên máy: cần ký app được)' : `Simulator · iOS ${d.os}`,
                usable: d.usable,
              })),
            )
          })
        }}
      >
        {busy ? 'Đang tìm simulator / máy…' : 'Chọn từ simulator / máy trên Mac này…'}
      </button>
    )
  const groups = [...new Set(list.map((x) => x.group))]
  return (
    <select value="" onChange={(e) => e.target.value && onPick(e.target.value)} className={INPUT + ' text-[12.5px]'} aria-label="Chọn simulator / máy">
      <option value="">— chọn simulator / máy ({list.length}) —</option>
      {groups.map((g) => (
        <optgroup key={g} label={g}>
          {list
            .filter((x) => x.group === g)
            .map((x) => (
              <option key={x.value} value={x.value} disabled={!x.usable}>
                {x.label}
              </option>
            ))}
        </optgroup>
      ))}
    </select>
  )
}

function XcodePicker({ value, xcodes, onChange }: { value: string; xcodes: Array<{ path: string; version: string }>; onChange: (path: string) => void }) {
  const known = !value || xcodes.some((x) => x.path === value)
  const [typing, setTyping] = useState(false)
  const [text, setText] = useState(value)
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  if (typing)
    return (
      <span className="flex flex-col gap-1">
        <span className="flex gap-1.5">
          <input value={text} onChange={(e) => setText(e.target.value)} autoFocus placeholder="/Applications/Xcode-26.1.app" className={INPUT + ' min-w-0 flex-1 font-mono text-[12px]'} aria-label="Đường dẫn Xcode" />
          <button
            type="button"
            className={BTN}
            disabled={busy || !text.trim()}
            onClick={() =>
              start(async () => {
                const r = await checkXcodeAction(text)
                setMsg(r.message)
                if (r.ok && r.xcode) {
                  onChange(r.xcode.path)
                  setTyping(false)
                }
              })
            }
          >
            Dùng
          </button>
          <Help text="Kiểm tra đường dẫn có phải Xcode…app cài thật không (đọc phiên bản), đúng thì chọn nó cho repo này. Chỉ lưu khi bấm «Lưu cấu hình»." />
          <button type="button" className={BTN_GHOST} onClick={() => setTyping(false)}>
            Huỷ
          </button>
        </span>
        {msg && <span className="text-[11.5px] text-crit">{msg}</span>}
      </span>
    )
  return (
    <select
      value={value}
      onChange={(e) => {
        if (e.target.value === '__type') {
          setText(value)
          setMsg('')
          setTyping(true)
        } else onChange(e.target.value)
      }}
      className={INPUT + ' text-[12.5px]'}
    >
      <option value="">Mặc định của máy</option>
      {xcodes.map((x) => (
        <option key={x.path} value={x.path}>
          Xcode {x.version} — {x.path.replace('/Applications/', '')}
        </option>
      ))}
      {!known && <option value={value}>{value} (nhập tay)</option>}
      <option value="__type">Nhập đường dẫn…</option>
    </select>
  )
}

/* ── config ─────────────────────────────────────────────────────────────── */

function ConfigForm({ config, repos, templates, onSaved }: { config: CodingConfig; repos: Array<{ id: string; name: string }>; templates: Array<{ id: string; name: string }>; onSaved: () => void }) {
  const [c, setC] = useState(config)
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const set = <K extends keyof CodingConfig>(k: K, v: CodingConfig[K]) => setC((x) => ({ ...x, [k]: v }))
  // Xcode apps on this Mac, to pick one per repo.
  const [xcodes, setXcodes] = useState<Array<{ path: string; version: string }>>([])
  useEffect(() => void xcodesAction().then((r) => setXcodes(r.xcodes ?? [])), [])
  const save = () =>
    start(async () => {
      const r = await saveCodingConfigAction(c)
      setMsg(r.message)
      if (r.ok) onSaved()
    })
  const field = (label: string, hint: string, el: React.ReactNode) => (
    <label className="flex flex-col gap-1">
      <span className="text-[12.5px] font-medium">{label}</span>
      {el}
      {hint && <span className="text-[11.5px] text-ink-3">{hint}</span>}
    </label>
  )
  return (
    <div className="flex flex-col gap-3.5">
      <section className={CARD + ' flex flex-col gap-3'}>
        <h2 className="text-[14px] font-semibold">Ngữ cảnh dùng chung</h2>
        {field(
          'Thư mục chung (Google Drive — team thấy)',
          'Thư mục trên Shared drive của team qua Google Drive for desktop, vd ~/Library/CloudStorage/GoogleDrive-…/Shared drives/CXP_CTalk Drive/Coding. Member khác trỏ cùng thư mục này. Nên bật “Có sẵn khi không có mạng”.',
          <input value={c.driveRoot} onChange={(e) => set('driveRoot', e.target.value)} className={INPUT + ' font-mono text-[12px]'} />,
        )}
        {field(
          'Thư mục riêng (chỉ máy này)',
          'Việc làm riêng để ở đây — không ai khác thấy. Chia sẻ sau được bằng nút “Chia sẻ với team” trên màn việc. Trống = mọi việc vào thư mục chung.',
          <input value={c.localRoot ?? ''} onChange={(e) => set('localRoot', e.target.value)} className={INPUT + ' font-mono text-[12px]'} placeholder="~/Work/coding-private" />,
        )}
        {field('Tên member của bạn', 'Dùng trong tên file: status/<member>.md, journal/…-<member>.md. Chữ thường, không dấu — nên dùng tên GitHub.', <input value={c.member} onChange={(e) => set('member', e.target.value)} className={INPUT + ' w-60'} />)}
      </section>

      <section className={CARD + ' flex flex-col gap-3'}>
        <h2 className="text-[14px] font-semibold">Build &amp; test</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          {field('Scheme test', 'Scheme xcodebuild dùng để chạy unit test.', <input value={c.scheme} onChange={(e) => set('scheme', e.target.value)} className={INPUT} />)}
          {field('Destination', 'Vd platform=iOS Simulator,name=iPhone 17,OS=27.2', <input value={c.destination} onChange={(e) => set('destination', e.target.value)} className={INPUT + ' font-mono text-[12px]'} />)}
          {field('Tham số thêm', 'Vd -workspace CTalk.xcworkspace -testPlan Unit', <input value={c.testArgs} onChange={(e) => set('testArgs', e.target.value)} className={INPUT + ' font-mono text-[12px]'} />)}
          {field('Thư mục worktree', 'Nằm ngoài thư mục app; không dùng thư mục tạm (khởi động lại máy là mất).', <input value={c.worktreeRoot} onChange={(e) => set('worktreeRoot', e.target.value)} className={INPUT + ' font-mono text-[12px]'} />)}
          {field(
            'Trình sửa code',
            'App mở worktree của task (nút «Mở trong …» ở Task & code và trang task). Trống = tự tìm Visual Studio Code trên máy. Dùng Cursor… thì ghi đường dẫn .app. Xcode cho repo iOS chọn ở cấu hình từng repo bên dưới.',
            <input value={c.editorApp ?? ''} onChange={(e) => set('editorApp', e.target.value)} className={INPUT + ' font-mono text-[12px]'} placeholder="/Applications/Visual Studio Code.app" />,
          )}
        </div>
      </section>

      <section className={CARD + ' flex flex-col gap-3'}>
        <h2 className="text-[14px] font-semibold">Mẫu tài liệu</h2>
        <p className="text-[12px] text-ink-3">
          Mẫu tải lên ở <a href="/m/code-review?view=config" className="text-accent-ink hover:underline">Code review → Cấu hình → Mẫu tài liệu</a> (PDF / MD / TXT + ghi chú yêu cầu). TDD dùng mẫu gắn với từng repo ở đó; tài liệu mô tả chức năng dùng mẫu chọn dưới đây.
        </p>
        {field(
          'Mẫu mô tả chức năng (US–AC)',
          templates.length ? 'Agent viết bắt chước cấu trúc và cách viết của mẫu; reviewer soát theo mẫu.' : 'Chưa có mẫu nào — tải lên ở Code review trước.',
          <select value={c.specTemplateId} onChange={(e) => set('specTemplateId', e.target.value)} className={INPUT + ' max-w-md'}>
            <option value="">Không dùng mẫu (chỉ theo hướng dẫn US–AC chung)</option>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>,
        )}
        {field(
          'Ngôn ngữ tài liệu mô tả chức năng',
          'Khách hàng và QC đọc tài liệu này: viết theo hành vi người dùng thấy, không dùng từ ngữ code; thuật ngữ tiếng Anh quen thuộc thì giữ.',
          <select value={c.specLang} onChange={(e) => set('specLang', e.target.value === 'en' ? 'en' : 'vi')} className={INPUT + ' max-w-xs'}>
            <option value="vi">Tiếng Việt</option>
            <option value="en">Tiếng Anh</option>
          </select>,
        )}
        <TemplatePages pages={config.templatePages} repos={repos} onChanged={onSaved} />
      </section>

      <section className={CARD + ' flex flex-col gap-3'}>
        <h2 className="text-[14px] font-semibold">Kiến trúc từng repo</h2>
        <p className="text-[12px] text-ink-3">
          Ghi chú kiến trúc của mỗi repo (coding-kit/repos/&lt;repo&gt;.md, commit cùng app để team dùng chung) — mọi agent đọc TRƯỚC khi phân tích, viết TDD, code hay review repo đó, để không nhầm cách làm giữa iOS Lite, iOS Classic và SDK. Agent viết bản nháp (chỉ đọc code), bạn sửa rồi lưu.
        </p>
        {repos.map((r) => (
          <RepoNotes key={r.id} repo={r} />
        ))}
      </section>

      <section className={CARD + ' flex flex-col gap-3'}>
        <h2 className="text-[14px] font-semibold">Nhánh &amp; đồng bộ code mới từng repo</h2>
        <p className="text-[12px] text-ink-3">
          Nhánh mang code mới vào nhánh của việc (cảnh báo sync và quét ảnh hưởng dùng nhánh này). “Theo quy tắc” = §2: chưa từng merge vào ctalk/develop thì rebase, đã merge thì merge. Hiện team: iOS Lite và Lite SDK lấy từ master; iOS Classic rebase develop. Tiền tố nhánh: iOS Lite, Lite SDK dùng ctalk/ (ctalk/feature/…); iOS Classic không có tiền tố (feature/…) — nhánh ctalk/… vẫn được nhận ở mọi repo.
        </p>
        {repos.map((r) => {
          const v = { from: c.repoSync?.[r.id]?.from ?? '', how: c.repoSync?.[r.id]?.how ?? 'rule' }
          const put = (patch: Partial<typeof v>) => set('repoSync', { ...(c.repoSync ?? {}), [r.id]: { ...v, ...patch } })
          return (
            <div key={r.id} className="grid items-end gap-2 sm:grid-cols-[160px_140px_1fr_1fr]">
              <span className="pb-1.5 text-[12.5px] font-medium">{r.name}</span>
              {field(
                'Tiền tố nhánh',
                'ctalk/ hoặc trống',
                <input
                  value={c.repoBranchPrefix?.[r.id] ?? 'ctalk/'}
                  onChange={(e) => set('repoBranchPrefix', { ...(c.repoBranchPrefix ?? {}), [r.id]: e.target.value })}
                  placeholder="(không có)"
                  className={INPUT + ' font-mono text-[12px]'}
                />,
              )}
              {field('Lấy code mới từ nhánh', 'Trống = master', <input value={v.from} onChange={(e) => put({ from: e.target.value })} placeholder="master" className={INPUT + ' font-mono text-[12px]'} />)}
              {field(
                'Cách đồng bộ',
                '',
                <select value={v.how} onChange={(e) => put({ how: e.target.value as 'rule' | 'rebase' | 'merge' })} className={INPUT}>
                  <option value="rule">Theo quy tắc (rebase / merge)</option>
                  <option value="rebase">Luôn rebase</option>
                  <option value="merge">Luôn merge</option>
                </select>,
              )}
            </div>
          )
        })}
      </section>

      <section className={CARD + ' flex flex-col gap-3'}>
        <h2 className="text-[14px] font-semibold">Build & test riêng từng repo</h2>
        <p className="text-[12px] text-ink-3">Repo lấy từ Cấu hình Code review. Trống = dùng scheme mặc định ở trên. Repo không phải Xcode (SDK Rust) thì điền cả lệnh, vd <span className="font-mono">cargo test -p matrix-sdk</span>.</p>
        {repos.map((r) => {
          const v = c.repoTests[r.id] ?? { scheme: '', testArgs: '', command: '', setup: '', xcode: '', destination: '' }
          const put = (patch: Partial<typeof v>) => set('repoTests', { ...c.repoTests, [r.id]: { ...v, ...patch } })
          return (
            <div key={r.id} className="grid items-end gap-2 sm:grid-cols-[160px_1fr_1fr_1.4fr]">
              <span className="pb-1.5 text-[12.5px] font-medium">{r.name}</span>
              {field('Scheme', '', <input value={v.scheme} onChange={(e) => put({ scheme: e.target.value })} className={INPUT} />)}
              {field('Tham số thêm', '', <input value={v.testArgs} onChange={(e) => put({ testArgs: e.target.value })} className={INPUT + ' font-mono text-[12px]'} />)}
              {field('Hoặc cả lệnh', '', <input value={v.command ?? ''} onChange={(e) => put({ command: e.target.value })} placeholder="cargo test …" className={INPUT + ' font-mono text-[12px]'} />)}
              <span className="hidden sm:block" />
              {field(
                'Xcode',
                'Trống = Xcode mặc định của máy (xcode-select). Không có trong danh sách thì chọn «Nhập đường dẫn…».',
                <XcodePicker value={v.xcode ?? ''} xcodes={xcodes} onChange={(x) => put({ xcode: x })} />,
              )}
              <span className="sm:col-span-2">
                {field(
                  'Simulator riêng (destination)',
                  `Trống = ${c.destination || 'destination chung ở trên'} — simulator phải đúng iOS của Xcode chọn, vd OS=27.2 cho Xcode 27.2`,
                  <span className="flex flex-col gap-1">
                    <input value={v.destination ?? ''} onChange={(e) => put({ destination: e.target.value })} placeholder="platform=iOS Simulator,name=iPhone 17,OS=27.2" className={INPUT + ' font-mono text-[12px]'} />
                    <DestPicker repoId={r.id} onPick={(d) => put({ destination: d })} />
                  </span>,
                )}
              </span>
              <span className="hidden sm:block" />
              <span className="sm:col-span-3">
                {field(
                  'Lệnh chuẩn bị worktree (app chạy một lần khi tạo worktree task)',
                  'vd iOS Classic: xcodegen && pod install — trống = không cần',
                  <input value={v.setup ?? ''} onChange={(e) => put({ setup: e.target.value })} className={INPUT + ' font-mono text-[12px]'} />,
                )}
              </span>
            </div>
          )
        })}
      </section>

      <section className={CARD + ' flex flex-col gap-3'}>
        <h2 className="text-[14px] font-semibold">Repo tham khảo (chỉ đọc)</h2>
        <p className="text-[12px] text-ink-3">Clone code nền tảng khác (web, desktop…) về máy rồi khai báo ở đây. Chỉ bước phân tích yêu cầu đọc, không bao giờ tạo nhánh hay sửa.</p>
        {c.refRepos.map((r, i) => (
          <div key={r.id || i} className="grid items-end gap-2 sm:grid-cols-[160px_1.6fr_1fr_auto]">
            {field('Tên', '', <input value={r.name} onChange={(e) => set('refRepos', c.refRepos.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} className={INPUT} placeholder="Web" />)}
            {field('Đường dẫn clone', '', <input value={r.path} onChange={(e) => set('refRepos', c.refRepos.map((x, j) => (j === i ? { ...x, path: e.target.value } : x)))} className={INPUT + ' font-mono text-[12px]'} placeholder="~/Work/…/web" />)}
            {field('Ghi chú', '', <input value={r.note} onChange={(e) => set('refRepos', c.refRepos.map((x, j) => (j === i ? { ...x, note: e.target.value } : x)))} className={INPUT} placeholder="React, thư mục src/chat" />)}
            <button type="button" className={BTN + ' mb-0.5'} onClick={() => set('refRepos', c.refRepos.filter((_, j) => j !== i))}>
              Bỏ
            </button>
          </div>
        ))}
        <button type="button" className={BTN + ' self-start'} onClick={() => set('refRepos', [...c.refRepos, { id: '', name: '', path: '', note: '' }])}>
          + Thêm repo tham khảo
        </button>
      </section>

      <section className={CARD + ' flex flex-col gap-3'}>
        <h2 className="text-[14px] font-semibold">Agent</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          {field('Chi phí tối đa / feature (USD)', '0 = không giới hạn', <input type="number" min={0} value={c.maxCostUsd} onChange={(e) => set('maxCostUsd', Number(e.target.value))} className={INPUT} />)}
          {field('Agent chạy cùng lúc', '1–8 · thừa thì xếp hàng, tự chạy khi rảnh', <input type="number" min={1} max={8} value={c.concurrency} onChange={(e) => set('concurrency', Number(e.target.value))} className={INPUT} />)}
          {field('Vòng tự review ↔ sửa', '0 = tắt; tối đa 5', <input type="number" min={0} max={5} value={c.reviewRounds} onChange={(e) => set('reviewRounds', Number(e.target.value))} className={INPUT} />)}
        </div>
        <StageModels value={c.stageModels ?? {}} onChange={(v) => set('stageModels', v)} />
        <p className="text-[12px] text-ink-3">
          Agent được: đọc code, sửa file trong worktree của task, chạy xcodebuild, ghi file của mình vào thư mục Drive. Agent KHÔNG được commit, push, đổi nhánh — app làm sau khi bạn duyệt. Tài khoản Claude dùng chung với Code review.
        </p>
      </section>

      <DocLessonsSection />

      <div className="flex items-center gap-3">
        <button type="button" className={BTN_LG_PRI} disabled={busy} onClick={save}>
          Lưu cấu hình
        </button>
        <Help align="left" text="Kiểm tra các thư mục rồi lưu toàn bộ cấu hình Coding vào DB của app (thư mục, member, repo tham khảo, Xcode, model / effort, giới hạn chi phí…). Áp dụng cho các lượt agent sau; mẫu Confluence và bài học được lưu riêng, không qua nút này." />
        {msg && <span className="text-[12.5px] text-ink-2">{msg}</span>}
      </div>
    </div>
  )
}

const LESSON_KIND: Record<string, string> = { spec: 'Mô tả chức năng', tdd: 'TDD', analysis: 'Phân tích', doc: 'Tài liệu' }

/**
 * Lessons about writing documents, learnt from the user's own edits: every
 * document agent and reviewer reads them. Looked at and removed here (saved
 * right away — not part of "Lưu cấu hình").
 */
function DocLessonsSection() {
  const [list, setList] = useState<Awaited<ReturnType<typeof docLessonsAction>>['lessons'] | null>(null)
  const [kind, setKind] = useState('')
  const [busy, start] = useTransition()
  const load = useCallback(async () => {
    const r = await docLessonsAction()
    setList(r.lessons ?? [])
  }, [])
  useEffect(() => {
    void load()
  }, [load])
  const kinds = [...new Set((list ?? []).map((l) => l.kind))]
  const shown = (list ?? []).filter((l) => !kind || l.kind === kind).slice().reverse()
  return (
    <section className={CARD + ' flex flex-col gap-2'}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-[14px] font-semibold">Bài học cách viết tài liệu{list ? ` · ${list.length}` : ''}</h2>
        {kinds.length > 1 && (
          <div className="ml-auto flex gap-1">
            {['', ...kinds].map((k) => (
              <button key={k || 'all'} type="button" aria-pressed={kind === k} onClick={() => setKind(k)} className={'h-[26px] rounded-full border px-2.5 text-[12px] ' + (kind === k ? 'border-accent text-accent-ink' : 'border-line text-ink-3')}>
                {k ? LESSON_KIND[k] ?? k : 'Tất cả'}
              </button>
            ))}
          </div>
        )}
      </div>
      <p className="text-[12px] text-ink-3">Rút từ chỗ bạn tự sửa tài liệu rồi nhờ agent check. Mọi lượt viết / sửa / review tài liệu sau đều đọc (30 bài mới nhất mỗi loại). Xoá bài nào thì từ lượt sau agent không đọc nữa.</p>
      {list === null ? (
        <span className="text-[12.5px] text-ink-3">Đang tải…</span>
      ) : !shown.length ? (
        <span className="text-[12.5px] text-ink-3">Chưa có bài học nào.</span>
      ) : (
        shown.map((l) => (
          <div key={l.id} className="flex items-start gap-2 border-t border-line pt-2 text-[12.5px]">
            <span className="shrink-0 rounded bg-surface-2 px-1.5 py-[1px] text-[11px] text-ink-2">{LESSON_KIND[l.kind] ?? l.kind}</span>
            <div className="min-w-0 flex-1">
              <div>{l.text}</div>
              <div className="text-[11.5px] text-ink-3">
                {l.feature}
                {l.why ? ` · ${l.why}` : ''} · {new Date(l.at).toLocaleDateString('vi-VN')}
              </div>
            </div>
            <button
              type="button"
              className={BTN + ' shrink-0 !py-1 text-[12px]'}
              disabled={busy}
              onClick={() =>
                start(async () => {
                  await removeDocLessonAction(l.id)
                  await load()
                })
              }
            >
              Xoá
            </button>
            <Help text="Xoá bài học này khỏi danh sách trên máy (lưu ngay) — từ lượt sau, agent viết / review tài liệu không đọc nó nữa." />
          </div>
        ))
      )}
    </section>
  )
}

/**
 * "Của team": every work in the team's shared folder, joined here or not, read
 * from the members' status files — who is on it, the step, code merged,
 * change requests in the air. Released works are not listed. Opening one shows
 * it read-only; nothing is created on this machine until "Tham gia làm chung".
 */
function TeamWorksList() {
  const [works, setWorks] = useState<TeamWork[] | null>(null)
  const [msg, setMsg] = useState('')
  useEffect(() => {
    void teamWorksAction().then((r) => (r.works ? setWorks(r.works) : setMsg(r.message)))
  }, [])
  if (!works) return <div className="rounded-[9px] border border-line bg-surface p-5 text-[13px] text-ink-3">{msg || 'Đang đọc thư mục chung…'}</div>
  if (!works.length) return <div className="rounded-[9px] border border-line bg-surface p-5 text-[13px] text-ink-2">Thư mục chung chưa có việc nào đang làm.</div>
  return (
    <section aria-label="Việc của team" className="overflow-x-auto rounded-[9px] border border-line bg-surface">
      <div className="min-w-[880px]">
        <div className="grid grid-cols-[minmax(300px,1fr)_260px_220px] gap-4 border-b border-line px-4 py-2 text-[11.5px] text-ink-3">
          <span>Việc</span>
          <span>Tiến độ</span>
          <span>Ai đang làm</span>
        </div>
        {works.map((w) => (
          <Link
            key={`${w.kind}/${w.name}`}
            href={`/m/coding/team/${w.kind}/${encodeURIComponent(w.name)}`}
            className="grid grid-cols-[minmax(300px,1fr)_260px_220px] items-center gap-4 border-t border-line px-4 py-3 first:border-t-0 hover:bg-surface-2/40"
          >
            <div className="flex min-w-0 flex-col gap-1">
              <span className="truncate text-[14px] font-semibold">
                <span className={'mr-1.5 rounded px-1.5 py-[1px] align-middle text-[11px] font-semibold ' + KIND_TONE[w.kind]}>{KIND_LABEL[w.kind]}</span>
                <span className="font-mono font-normal text-ink-3">{w.key}</span> {w.title}
              </span>
              <span className="flex flex-wrap items-center gap-1 text-[12px] text-ink-3">
                {w.repos.map((r) => (
                  <span key={r.name} className={'rounded border px-1.5 py-[1px] text-[11.5px] ' + (r.scope ? 'border-warn/60 text-ink' : 'border-line text-ink-2')} title={r.scope ? `Phạm vi riêng: ${r.scope}` : ''}>
                    {r.name}
                    {r.scope ? ' *' : ''}
                  </span>
                ))}
                {w.localId ? (
                  w.localLeft ? (
                    <span className="ml-1 rounded bg-surface-2 px-1.5 py-[1px] text-[11px] font-semibold text-ink-2" title="Bạn đã rời việc này — mở việc và bấm «Vào lại» nếu cần làm tiếp">
                      Bạn đã rời
                    </span>
                  ) : (
                    <span className="ml-1 rounded bg-good-soft px-1.5 py-[1px] text-[11px] font-semibold text-good">Bạn đã tham gia</span>
                  )
                ) : null}
              </span>
            </div>
            <div className="flex min-w-0 flex-col gap-1 text-[12px]">
              {w.progress ? (
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="shrink-0 text-ink-3">
                    Bước {w.progress.index}/{w.progress.total}:
                  </span>
                  <span className="truncate font-medium">{STEP_LABEL[w.progress.current]}</span>
                </span>
              ) : (
                <span className="text-ink-3">chưa có ai bắt đầu</span>
              )}
              {w.code.total > 0 && <span className="text-ink-2">Code: {w.code.merged}/{w.code.total} task đã merge</span>}
              {w.changes > 0 && <span className="w-fit rounded border border-warn/50 bg-warn-soft px-1.5 py-[1px] text-[11.5px]">⚑ {w.changes} thay đổi yêu cầu đang dở</span>}
            </div>
            <div className="flex min-w-0 flex-col gap-0.5 text-[12px]">
              {w.members.length ? (
                w.members.map((m) => (
                  <span key={m.member} className="truncate">
                    <span className={'font-medium' + (m.left ? ' text-ink-3 line-through' : '')}>{m.member}</span>{' '}
                    <span className="text-ink-3">· {m.left ? `đã rời ${new Date(m.left).toLocaleDateString('vi-VN')}` : `${m.tasks} việc · ${m.updatedAt ? new Date(m.updatedAt).toLocaleDateString('vi-VN') : ''}`}</span>
                  </span>
                ))
              ) : (
                <span className="text-ink-3">—</span>
              )}
            </div>
          </Link>
        ))}
      </div>
    </section>
  )
}

/** Model / effort per kind of agent turn: strong where a mistake spreads, cheaper where the work is narrow. */
function StageModels({ value, onChange }: { value: Record<string, { model: string; effort: string }>; onChange: (v: Record<string, { model: string; effort: string }>) => void }) {
  const put = (id: string, k: 'model' | 'effort', v: string) => onChange({ ...value, [id]: { model: value[id]?.model ?? '', effort: value[id]?.effort ?? '', [k]: v } })
  const [seen, setSeen] = useState<Awaited<ReturnType<typeof modelSeenAction>>>({})
  useEffect(() => {
    void modelSeenAction().then(setSeen)
  }, [])
  return (
    <div className="flex flex-col gap-1.5">
      <h3 className="text-[13px] font-semibold">Model theo từng khâu</h3>
      <p className="text-[12px] text-ink-3">
        Mặc định mọi khâu dùng bản mới nhất của từng loại (Opus / Sonnet / Haiku): Claude CLI có model mới là agent dùng luôn. «Đang chạy» là model thật của lượt gần nhất ở khâu đó. Muốn giữ bản cũ thì chọn bản «cố định». Giá / 1 triệu token (vào / ra) của bản cố định:{' '}
        {MODELS.filter((m) => m.price)
          .map((m) => `${m.label.replace(' (cố định)', '')} ${m.price}`)
          .join(' · ')}
        ; bản mới hơn có thể giá khác. Effort quyết định agent nghĩ và đi bao nhiêu bước — thường ảnh hưởng chi phí nhiều như đổi model. Để «Mặc định» là theo cột gợi ý.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-[12.5px]">
          <thead>
            <tr className="text-left text-ink-3">
              <th className="py-1 pr-2 font-medium">Khâu</th>
              <th className="py-1 pr-2 font-medium">Model</th>
              <th className="py-1 pr-2 font-medium">Effort</th>
              <th className="py-1 font-medium">Vì sao (mặc định)</th>
            </tr>
          </thead>
          <tbody>
            {STAGES.map((st) => (
              <tr key={st.id} className="border-t border-line align-top">
                <td className="py-1.5 pr-2 font-medium">{st.label}</td>
                <td className="py-1.5 pr-2">
                  <select value={value[st.id]?.model ?? ''} onChange={(e) => put(st.id, 'model', e.target.value)} className={INPUT + ' !py-1'}>
                    <option value="">Mặc định ({modelLabel(st.model)})</option>
                    {MODELS.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                  {seen[st.id] && (
                    <div className="mt-0.5 text-[11.5px] text-ink-3" title={`${seen[st.id]!.model} — từ ${new Date(seen[st.id]!.at * 1000).toLocaleString('vi-VN')}`}>
                      Đang chạy: {modelName(seen[st.id]!.model)}
                    </div>
                  )}
                </td>
                <td className="py-1.5 pr-2">
                  <select value={value[st.id]?.effort ?? ''} onChange={(e) => put(st.id, 'effort', e.target.value)} className={INPUT + ' !py-1'}>
                    <option value="">Mặc định ({st.effort})</option>
                    {EFFORTS.map((x) => (
                      <option key={x} value={x}>
                        {x}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="py-1.5 text-ink-2">{st.why}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
