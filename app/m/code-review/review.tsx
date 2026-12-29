'use client'

import { LessonsManager } from './lessons-manager'
import { PrComposer } from './[id]/carryover'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react'

import type { ClaudeCheck } from '@/lib/modules/code-review/claude'
import type { TicketPreview } from '@/lib/modules/code-review/jira'
import {
  DOC_ROLE_LABEL,
  LIVE_STATES,
  NO_JIRA,
  detectJiraKeys,
  guessRole,
  guessTemplate,
  linkLabel,
  parseJiraKeys,
  shortSha,
  type DocFile,
  type DocRole,
  type DocTemplate,
  type ItemSummary,
  type JiraContext,
  type LocalBranch,
  type PrLink,
  type RepoPreset,
  type SubpageChoice,
  type SubpageInfo,
  repoWeb,
} from '@/lib/modules/code-review/model'

import {
  type PullRow,
  type Updates,
  archiveItemAction,
  cancelRoundAction,
  checkUpdatesAction,
  confluencePreviewAction,
  dashboardAction,
  deleteItemAction,
  jiraPreviewAction,
  listBranchesAction,
  listWorkAction,
  listPullsAction,
  queueBranchesAction,
  queueSelfAction,
  queuePullsAction,
  reReviewAction,
  saveReposAction,
  saveRunnerAction,
  saveTemplatesAction,
} from './actions'
import {
  BACK_BTN,
  BTN,
  BTN_GHOST,
  BTN_LG,
  BTN_LG_PRI,
  BTN_PRI,
  CARD,
  CTITLE,
  Chip,
  ClaudeBanner,
  ClaudeChip,
  INPUT,
  Icon,
  Menu,
  SevCounts,
  SevLegend,
  VerdictPill,
  Ago,
  ActionBar,
  BranchPicker,
  DropZone,
  Step,
} from './ui'

type Tab = 'items' | 'pr' | 'branch' | 'self' | 'doc' | 'carry' | 'config'

export interface RunnerView {
  concurrency: number
  claudeBin: string
  model: string
  effort: string
  globalRules: string
  commentLang: string
  copilotLang: string
}

const TAB_TITLE: Record<Exclude<Tab, 'items'>, [string, string]> = {
  pr: ['Review PR', 'Chọn một hoặc nhiều PR đang mở — Claude review song song, kết quả vào danh sách hồ sơ.'],
  branch: ['Tự review nhánh', 'Review nhánh của bạn trước khi mở PR, để Copilot / đồng nghiệp không bắt lại.'],
  self: ['Tự review phần đang sửa', 'Review thay đổi chưa commit ở clone làm việc — kể cả phần chưa commit của repo liên quan (SDK ↔ iOS).'],
  doc: ['Review tài liệu', 'Mô tả chức năng, TDD… đối chiếu với code của repo.'],
  carry: ['Soạn PR', 'Tiêu đề, mô tả, label và các kiểm tra theo quy tắc PR của team — soạn trước khi tạo PR, vì Copilot review ngay lúc PR mở.'],
  config: ['Cấu hình', 'Repo, cách chạy Claude, bài học và mẫu tài liệu.'],
}

export function CodeReview({
  claude: initialClaude,
  repos,
  runner,
  items: initialItems,
  templates,
  updates,
  view,
}: {
  /** ?view= from the address: the screen to open on, without a flash of the list first. */
  view: string
  claude: ClaudeCheck
  repos: RepoPreset[]
  runner: RunnerView
  items: ItemSummary[]
  templates: DocTemplate[]
  /** The last GitHub check, so rows start in their group; refreshed in the background. */
  updates: Updates
}) {
  const [tab, setShown] = useState<Tab>(view in TAB_TITLE ? (view as Tab) : repos.length ? 'items' : 'config')
  const [claude, setClaude] = useState(initialClaude)
  // Each screen has its own ?view=, so the browser's Back returns to the list.
  const setTab = useCallback((t: Tab) => {
    setShown(t)
    const url = t === 'items' ? window.location.pathname : `${window.location.pathname}?view=${t}`
    if (url !== window.location.pathname + window.location.search) window.history.pushState(null, '', url)
    window.scrollTo(0, 0)
  }, [])
  useEffect(() => {
    const read = () => {
      const v = new URLSearchParams(window.location.search).get('view') as Tab | null
      setShown(v && v in TAB_TITLE ? v : repos.length ? 'items' : 'config')
    }
    read()
    window.addEventListener('popstate', read)
    return () => window.removeEventListener('popstate', read)
  }, [repos.length])

  return (
    <>
      <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          {tab === 'items' ? (
            <div className={CTITLE}>Module · review PR & tài liệu bằng Claude Code</div>
          ) : (
            <button type="button" onClick={() => setTab('items')} className={BACK_BTN + ' mb-1'}>
              <Icon name="back" size={14} /> Danh sách review
            </button>
          )}
          <h1 className="text-[22px] font-semibold tracking-tight">{tab === 'items' ? 'Code review' : TAB_TITLE[tab][0]}</h1>
          {tab !== 'items' && <p className="text-[12.5px] text-ink-2">{TAB_TITLE[tab][1]}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ClaudeChip check={claude} onChange={setClaude} />
          <button type="button" className={BTN_LG + (tab === 'config' ? ' border-accent text-accent-ink' : '')} onClick={() => setTab('config')}>
            <Icon name="gear" />
            Cấu hình{repos.length === 0 && <span className="text-warn">•</span>}
          </button>
          <Menu
            className={BTN_LG_PRI}
            label={
              <>
                <Icon name="plus" /> Review mới <Icon name="chevron" size={12} />
              </>
            }
            items={[
              { label: 'PR đang mở', hint: 'chọn từ GitHub, nhiều PR cùng lúc', onClick: () => setTab('pr') },
              { label: 'Nhánh của tôi (chưa mở PR)', hint: 'tự review trước khi mở PR', onClick: () => setTab('branch') },
              { label: 'Phần đang sửa (chưa commit)', hint: 'tự review thay đổi dưới máy, kể cả repo liên quan', onClick: () => setTab('self') },
              { label: 'Tài liệu', hint: 'spec, TDD — PDF / Markdown / Confluence', onClick: () => setTab('doc') },
              { label: 'Soạn PR (tiêu đề + mô tả)', hint: 'theo quy tắc PR của team, trước khi tạo trên GitHub', onClick: () => setTab('carry') },
            ]}
          />
        </div>
      </header>

      <ClaudeBanner check={claude} onChange={setClaude} />

      {tab === 'items' && <Dashboard initial={initialItems} initialUpdates={updates} repos={repos} canRun={claude.ok} onNew={() => setTab('pr')} />}
      {(tab === 'pr' || tab === 'branch') && (
        <NewPr
          key={tab}
          mode={tab}
          onMode={setTab}
          repos={repos}
          canRun={claude.ok}
          onDone={() => setTab('items')}
          onConfig={() => setTab('config')}
        />
      )}
      {tab === 'self' && <NewSelf repos={repos} canRun={claude.ok} onDone={() => setTab('items')} />}
      {tab === 'carry' && <PrComposer repos={repos} />}
      {tab === 'doc' && <NewDoc repos={repos} templates={templates} canRun={claude.ok} />}
      {tab === 'config' && (
        <div className="flex items-start gap-6">
          <nav aria-label="Mục cấu hình" className="sticky top-4 hidden w-[170px] shrink-0 flex-col gap-0.5 text-[13px] lg:flex">
            {(
              [
                ['cfg-repos', 'Repo'],
                ['cfg-claude', 'Cách chạy Claude'],
                ['cfg-lessons', 'Bài học'],
                ['cfg-templates', 'Mẫu tài liệu'],
              ] as const
            ).map(([id, label]) => (
              <a key={id} href={`#${id}`} className="rounded-md px-2.5 py-1.5 text-ink-2 hover:bg-surface-2 hover:text-ink">
                {label}
              </a>
            ))}
          </nav>
          <div className="flex min-w-0 flex-1 flex-col gap-4">
            <Config repos={repos} runner={runner} onClaude={setClaude} />
            <div id="cfg-lessons" className="scroll-mt-4">
              <LessonsManager repos={repos} />
            </div>
            <div id="cfg-templates" className="scroll-mt-4">
              <TemplatesManager templates={templates} repos={repos} />
            </div>
          </div>
        </div>
      )}
    </>
  )
}

/* ── dashboard ──────────────────────────────────────────────────────────── */

type Filter = 'all' | 'pr' | 'branch' | 'doc' | 'archived'

const kindOf = (i: ItemSummary): 'pr' | 'branch' | 'doc' => (i.kind === 'doc' ? 'doc' : i.prNumber ? 'pr' : 'branch')

/** Why a row needs the reviewer now, if it does: the first that applies. */
function reasonOf(i: ItemSummary, updates: Updates): { text: string; tone: 'new' | 'run' | 'bad' | 'wait' } | null {
  const st = i.latest?.state
  if (!st) return { text: 'Chưa chạy vòng nào', tone: 'wait' }
  if (st === 'queued') return { text: 'Đang chờ lượt chạy', tone: 'run' }
  if (LIVE_STATES.includes(st)) return { text: 'Đang chạy', tone: 'run' }
  if (st === 'failed' || st === 'lost') return { text: i.latest?.message ? `Lỗi: ${i.latest.message}` : 'Vòng gần nhất bị lỗi', tone: 'bad' }
  if (updates.commits[i.id]) return { text: 'Có commit mới — review tiếp', tone: 'new' }
  if (updates.replies[i.id] > 0) return { text: `${updates.replies[i.id]} phản hồi mới trên PR`, tone: 'new' }
  if (i.selfReview && i.openFindings > 0) return { text: 'Tự review · sửa xong bấm Review tiếp', tone: 'wait' }
  // Tự review phần chưa commit: không có member nào để chờ — còn vấn đề là việc của bạn.
  if (i.kind === 'self' && i.openFindings > 0) return { text: 'Tự review phần chưa commit · sửa xong mở hồ sơ chạy tiếp', tone: 'wait' }
  return null
}

const REASON_CLS = {
  new: 'bg-accent-soft text-accent-ink font-medium',
  run: 'bg-warn-soft text-warn font-medium',
  bad: 'bg-crit-soft text-crit font-medium',
  wait: 'bg-surface-2 text-ink-2',
}

function Dashboard({
  initial,
  initialUpdates,
  repos,
  canRun,
  onNew,
}: {
  initial: ItemSummary[]
  initialUpdates: Updates
  repos: RepoPreset[]
  canRun: boolean
  onNew: () => void
}) {
  const [items, setItems] = useState(initial)
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [repoFilter, setRepoFilter] = useState('')
  const archived = filter === 'archived'
  const [updates, setUpdates] = useState<Updates>(initialUpdates)
  const [checking, setChecking] = useState(true)
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const repoName = (id: string) => repos.find((r) => r.id === id)?.name ?? '—'

  /** Whether `items` is the archive — another list is never shown while this one loads. */
  const [listFor, setListFor] = useState(false)
  const lastList = useRef(0)
  const refresh = useCallback(async () => {
    const id = ++lastList.current
    const next = await dashboardAction(archived)
    if (id !== lastList.current) return
    setItems(next)
    setListFor(archived)
  }, [archived])
  const listLoading = listFor !== archived

  useEffect(() => {
    void refresh()
  }, [refresh])

  // Poll only while something is in flight; a finished queue costs nothing.
  const live = items.some((i) => i.latest && LIVE_STATES.includes(i.latest.state))
  useEffect(() => {
    if (!live) return
    const t = setTimeout(() => void refresh(), 3000)
    return () => clearTimeout(t)
  }, [live, items, refresh])

  useEffect(() => {
    void checkUpdatesAction()
      .then(async (u) => {
        setUpdates(u)
        if (u.archived?.length) {
          setMsg(`Đã tự lưu trữ ${u.archived.length} hồ sơ — PR đã merge.`)
          await refresh()
        }
      })
      .finally(() => setChecking(false))
    // Once, when the list opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const act = (fn: () => Promise<{ ok: boolean; message: string }>) =>
    start(async () => {
      const r = await fn()
      setMsg(r.message)
      await refresh()
    })

  const counts = useMemo(() => {
    const c = { pr: 0, branch: 0, doc: 0 }
    for (const i of items) c[kindOf(i)]++
    return c
  }, [items])

  const q = query.trim().toLowerCase()
  const shown = items.filter(
    (i) =>
      (filter === 'all' || filter === 'archived' || kindOf(i) === filter) &&
      (!repoFilter || i.repoId === repoFilter) &&
      (!q || `${i.prNumber ?? ''} ${i.title} ${i.headRef} ${i.baseRef} ${i.author} ${i.jira.keys.join(' ')}`.toLowerCase().includes(q)),
  )

  const groups: { title: string; hint: string; rows: ItemSummary[] }[] = archived
    ? [{ title: 'Đã lưu trữ', hint: 'PR đã merge / xong việc — mở lại hoặc xoá hẳn', rows: shown }]
    : [
        {
          title: 'Cần bạn xử lý',
          hint: 'đang chạy, có commit / phản hồi mới, hoặc nhánh bạn tự review',
          rows: shown.filter((i) => i.kind !== 'doc' && reasonOf(i, updates)),
        },
        { title: 'Chờ member sửa', hint: 'chưa có commit mới từ lần review trước', rows: shown.filter((i) => i.kind !== 'doc' && !reasonOf(i, updates)) },
        { title: 'Tài liệu', hint: 'spec, TDD đối chiếu với code', rows: shown.filter((i) => i.kind === 'doc') },
      ]

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap gap-1.5">
          <Chip on={filter === 'all'} onClick={() => setFilter('all')}>
            Đang theo dõi <span className="font-mono opacity-80">{archived ? '' : items.length}</span>
          </Chip>
          <Chip on={filter === 'pr'} onClick={() => setFilter('pr')}>
            PR <span className="font-mono text-ink-3">{archived ? '' : counts.pr}</span>
          </Chip>
          <Chip on={filter === 'branch'} onClick={() => setFilter('branch')}>
            Nhánh tự review <span className="font-mono text-ink-3">{archived ? '' : counts.branch}</span>
          </Chip>
          <Chip on={filter === 'doc'} onClick={() => setFilter('doc')}>
            Tài liệu <span className="font-mono text-ink-3">{archived ? '' : counts.doc}</span>
          </Chip>
          <Chip on={archived} onClick={() => setFilter('archived')}>
            Lưu trữ
          </Chip>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {msg && <span className="text-[12px] text-ink-2">{msg}</span>}

          <label className="flex h-[30px] min-w-[220px] items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 text-ink-3">
            <Icon name="search" size={13} />
            <span className="sr-only">Tìm hồ sơ</span>
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Tìm PR, nhánh, ticket…"
              className="min-w-0 flex-1 bg-transparent text-[12.5px] text-ink outline-none"
            />
          </label>
          {repos.length > 1 && (
            <select
              value={repoFilter}
              onChange={(e) => setRepoFilter(e.target.value)}
              aria-label="Lọc theo repo"
              className="h-[30px] rounded-md border border-line bg-surface px-2 text-[12.5px] text-ink-2"
            >
              <option value="">Mọi repo</option>
              {repos.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {(checking || listLoading) && !archived && (
        <div role="status" className="flex items-center gap-2.5 rounded-[10px] border border-accent/40 bg-accent-soft/50 px-3.5 py-2 text-[12.5px] text-accent-ink">
          <span className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-accent border-t-transparent" />
          {listLoading ? 'Đang tải danh sách hồ sơ…' : 'Đang kiểm tra GitHub: commit và phản hồi mới trên các PR — nhóm “Cần bạn xử lý” có thể còn thay đổi.'}
        </div>
      )}

      {listLoading ? (
        <section aria-busy="true" aria-label="Đang tải" className="overflow-hidden rounded-[10px] border border-line bg-surface">
          <div className="flex items-center gap-2 border-b border-line px-4 py-3 text-[13px] text-ink-2">
            <span className="size-3.5 animate-spin rounded-full border-2 border-accent border-t-transparent" />
            {archived ? 'Đang tải hồ sơ đã lưu trữ…' : 'Đang tải…'}
          </div>
          {[0, 1, 2, 3].map((k) => (
            <div key={k} className="flex items-center gap-3.5 border-t border-line px-4 py-3 first:border-t-0">
              <span className="size-7 rounded-md bg-surface-2" />
              <span className="flex flex-1 flex-col gap-1.5">
                <span className="h-3 w-1/2 animate-pulse rounded bg-surface-2" />
                <span className="h-2.5 w-1/3 animate-pulse rounded bg-surface-2" />
              </span>
              <span className="h-5 w-16 animate-pulse rounded bg-surface-2" />
            </div>
          ))}
        </section>
      ) : items.length === 0 ? (
        <div className={CARD + ' text-[12.5px] text-ink-2'}>
          {archived ? 'Chưa lưu trữ hồ sơ nào.' : 'Chưa có hồ sơ nào.'}{' '}
          {!archived && (
            <button type="button" onClick={onNew} className="text-accent-ink underline underline-offset-2">
              Chọn PR để review
            </button>
          )}
        </div>
      ) : shown.length === 0 ? (
        <div className={CARD + ' text-[12.5px] text-ink-2'}>Không có hồ sơ nào khớp bộ lọc.</div>
      ) : (
        groups
          .filter((g) => g.rows.length)
          .map((g, gi) => (
            <section key={g.title} className="overflow-hidden rounded-[10px] border border-line bg-surface">
              <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1 border-b border-line px-4 py-3">
                <h2 className="text-[13.5px] font-semibold">{g.title}</h2>
                <span className="font-mono text-[11.5px] text-ink-3">{g.rows.length}</span>
                <span className="flex-1 text-[12px] text-ink-3">{g.hint}</span>
                {gi === 0 && <SevLegend />}
              </div>
              <div className="overflow-x-auto">
                {g.rows.map((i) => (
                  <ItemRow key={i.id} i={i} updates={updates} repo={i.repoId ? repoName(i.repoId) : '—'} archived={archived} busy={busy} canRun={canRun} act={act} />
                ))}
              </div>
            </section>
          ))
      )}
    </div>
  )
}

function ItemRow({
  i,
  updates,
  repo,
  archived,
  busy,
  canRun,
  act,
}: {
  i: ItemSummary
  updates: Updates
  repo: string
  archived: boolean
  busy: boolean
  canRun: boolean
  act: (fn: () => Promise<{ ok: boolean; message: string }>) => void
}) {
  const router = useRouter()
  const st = i.latest?.state
  const isLive = st ? LIVE_STATES.includes(st) : false
  const kind = kindOf(i)
  const reason = archived ? null : reasonOf(i, updates)
  const href = `/m/code-review/${i.id}`
  const sub =
    i.kind === 'doc'
      ? `${i.latest?.docs.length ?? 0} file${i.headRef ? ` · đối chiếu ${i.headRef}` : ''}`
      : i.kind === 'self'
        ? `${i.headBranch || 'không rõ nhánh'} · phần chưa commit`
        : kind === 'branch'
          ? `→ ${i.baseRef}`
          : `${i.headRef} → ${i.baseRef}`
  // Your own PR / branch / uncommitted work: you fix the findings yourself, nobody to wait for.
  const mine = i.kind !== 'doc' && (kind === 'branch' || i.kind === 'self' || i.selfReview)
  const extras = [i.latest?.docs.length && i.kind === 'pr' ? `${i.latest.docs.length} tài liệu` : '', i.links.length ? `${i.links.length} PR liên kết` : '']
    .filter(Boolean)
    .join(' · ')
  // The one action that moves this item along; the rest go in ⋯.
  const main = isLive
    ? { label: 'Xem tiến độ', pri: false, run: () => router.push(href) }
    : i.kind === 'pr' && (updates.commits[i.id] || i.selfReview || st === 'failed' || st === 'lost' || !st)
      ? { label: st ? 'Review tiếp' : 'Review', pri: true, run: () => act(() => reReviewAction(i.id)), disabled: !canRun }
      : { label: 'Mở', pri: !!reason, run: () => router.push(href) }

  return (
    <div className="grid min-w-[960px] grid-cols-[28px_minmax(360px,1fr)_96px_120px_150px_150px] items-center gap-3.5 border-t border-line px-4 py-2.5 first:border-t-0 hover:bg-surface-2/40">
      <span className="flex size-7 items-center justify-center rounded-md bg-surface-2 text-ink-2" title={kind === 'pr' ? 'PR' : i.kind === 'self' ? 'Tự review phần chưa commit' : kind === 'branch' ? 'Nhánh tự review' : 'Tài liệu'}>
        <Icon name={kind === 'pr' ? 'pr' : kind === 'branch' ? 'branch' : 'doc'} size={15} />
      </span>
      <div className="flex min-w-0 flex-col gap-1">
        <Link href={href} className="truncate text-[13.5px] font-medium hover:text-accent-ink" title={i.title}>
          {i.prNumber && <span className="font-mono font-normal text-ink-3">#{i.prNumber} </span>}
          {kind === 'branch' && i.kind !== 'self' ? i.headRef : i.title}
        </Link>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-ink-3">
          {mine ? (
            <span className="rounded-full bg-epic-soft px-2 py-[1px] font-semibold text-epic-ink" title={i.author ? `@${i.author} — tự review, bạn tự sửa` : 'Tự review, bạn tự sửa'}>
              {kind === 'branch' ? 'Nhánh của tôi' : 'PR của tôi'}
            </span>
          ) : (
            i.author && (
              <span className="font-medium text-ink-2" title="Người tạo PR">
                @{i.author}
              </span>
            )
          )}
          {reason && (
            <span className={'max-w-[360px] truncate rounded-full px-2 py-[1px] ' + REASON_CLS[reason.tone]} title={reason.text}>
              {reason.text}
            </span>
          )}
          {extras && <span>{extras}</span>}
        </div>
        <span className="min-w-0 truncate font-mono text-[11.5px] text-ink-3" title={sub}>
          {sub}
        </span>
      </div>
      <span className="truncate text-[12.5px] text-ink-2">{repo}</span>
      {st === 'done' ? <SevCounts counts={i.openBySeverity} /> : <span className="text-[12px] text-ink-3">—</span>}
      <div className="flex flex-col gap-0.5">
        <VerdictPill round={i.latest} />
        {i.latest && (
          <span className="text-[11.5px] text-ink-3">
            Vòng {i.rounds} · <Ago epoch={i.latest.endedAt ?? i.latest.createdAt} />
          </span>
        )}
      </div>
      <div className="flex justify-end gap-1.5">
        {!archived && (
          <button type="button" className={main.pri ? BTN_PRI : BTN} disabled={busy || main.disabled} onClick={main.run}>
            {main.label}
          </button>
        )}
        <Menu
          ariaLabel="Thêm thao tác"
          label={<Icon name="more" size={16} />}
          items={[
            archived && { label: 'Mở hồ sơ', href },
            isLive && { label: 'Huỷ vòng đang chạy', onClick: () => act(() => cancelRoundAction(i.latest!.id)) },
            i.url && { label: 'Mở trên GitHub ↗', href: i.url },
            !isLive && {
              label: archived ? 'Mở lại (bỏ lưu trữ)' : 'Lưu trữ',
              hint: archived ? undefined : 'PR đã merge / xong việc',
              onClick: () => act(() => archiveItemAction(i.id, !archived)),
            },
            archived && { label: 'Xoá hẳn', danger: true, onClick: () => act(() => deleteItemAction(i.id)) },
          ]}
        />
      </div>
    </div>
  )
}

/* ── new PR review ──────────────────────────────────────────────────────── */

function NewPr({
  mode,
  onMode,
  repos,
  canRun,
  onDone,
  onConfig,
}: {
  mode: 'pr' | 'branch'
  onMode: (m: 'pr' | 'branch') => void
  repos: RepoPreset[]
  canRun: boolean
  onDone: () => void
  onConfig: () => void
}) {
  const [repoId, setRepoId] = useState(repos[0]?.id ?? '')
  const repo = repos.find((r) => r.id === repoId)
  const [pulls, setPulls] = useState<PullRow[]>([])
  const [picked, setPicked] = useState<Set<number>>(new Set())
  const [note, setNote] = useState('')
  const [msg, setMsg] = useState('')
  const [loading, setLoading] = useState(false)
  const [context, setContext] = useState<PrContext>(EMPTY_CONTEXT)
  const [busy, start] = useTransition()

  /** Which repo `pulls` belongs to — another repo's list is never shown while this one loads. */
  const [loadedFor, setLoadedFor] = useState('')
  const lastRequest = useRef(0)
  const load = useCallback(async () => {
    const id = ++lastRequest.current
    if (!repo || !repoWeb(repo)) {
      setPulls([])
      setLoadedFor(repo?.id ?? '')
      return
    }
    setLoading(true)
    const r = await listPullsAction(repo.id)
    // A slower answer for the repo picked before must not land on this one.
    if (id !== lastRequest.current) return
    setLoading(false)
    setPulls(r.pulls)
    setLoadedFor(repo.id)
    setMsg(r.ok ? '' : r.message)
    setPicked(new Set())
  }, [repo?.id, repo?.web, repo?.githubRepo])
  const fresh = loadedFor === repoId

  useEffect(() => {
    void load()
  }, [load])

  const toggle = (n: number) =>
    setPicked((s) => {
      const next = new Set(s)
      if (next.has(n)) next.delete(n)
      else next.add(n)
      return next
    })

  const attach = useAttachments()
  /** PR number → the PRs in other repos it is reviewed with. */
  const [pairs, setPairs] = useState<Record<number, PrLink[]>>({})
  const [together, setTogether] = useState(true)
  /** Open PRs of the other repos, to suggest a pair by shared Jira ticket. */
  const [others, setOthers] = useState<Array<PullRow & { repoId: string }>>([])
  useEffect(() => {
    setPairs({})
    let live = true
    const rest = repos.filter((r) => r.id !== repoId && repoWeb(r))
    void Promise.all(rest.map((r) => listPullsAction(r.id).then((x) => x.pulls.map((p) => ({ ...p, repoId: r.id }))))).then((all) => {
      if (live) setOthers(all.flat())
    })
    return () => {
      live = false
    }
  }, [repoId, repos])
  const pairsOf = (n: number) => (picked.has(n) ? (pairs[n] ?? []) : [])
  const anyPair = [...picked].some((n) => pairsOf(n).length > 0)

  const submit = () =>
    start(async () => {
      const docs = await attach.upload()
      if (!docs) return
      const chosen = pulls.filter((p) => picked.has(p.number))
      const r = await queuePullsAction({ repoId, pulls: chosen.map((p) => ({ ...p, links: pairsOf(p.number) })), note, docs, together: together && anyPair, ...contextPayload(context) })
      setMsg(r.message)
      if (r.ok) {
        attach.clear()
        setContext(EMPTY_CONTEXT)
        onDone()
      }
    })

  if (!repos.length) {
    return (
      <div className={CARD + ' text-[12.5px] text-ink-2'}>
        Chưa có repo nào.{' '}
        <button type="button" onClick={onConfig} className="text-accent-ink underline underline-offset-2">
          Thêm repo trong Cấu hình
        </button>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <div role="tablist" className="flex overflow-hidden rounded-md border border-line-strong text-[12.5px]">
          {(
            [
              ['pr', 'PR đang mở'],
              ['branch', 'Nhánh chưa mở PR'],
            ] as const
          ).map(([m, label]) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={mode === m}
              onClick={() => onMode(m)}
              className={'border-l border-line px-3.5 py-[6px] first:border-l-0 ' + (mode === m ? 'bg-accent-soft font-semibold text-accent-ink' : 'bg-surface text-ink-2 hover:bg-surface-2')}
            >
              {label}
            </button>
          ))}
        </div>
        <label className="ml-2 flex items-center gap-2 text-[12.5px] text-ink-2">
          Repo
          <select value={repoId} onChange={(e) => setRepoId(e.target.value)} className={INPUT + ' w-auto'}>
            {repos.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </label>
        {repo && repoWeb(repo) && <span className="font-mono text-[11.5px] text-ink-3">{repo.forge === 'gitlab' ? `GitLab · ${repo.gitlabProject}` : repo.githubRepo}</span>}
      </div>

      {repo && <RefNote repo={repo} repos={repos} />}

      {mode === 'pr' && !(repo ? repoWeb(repo) : '') && (
        <div className={CARD + ' text-[12.5px] text-ink-2'}>
          Repo này chưa gắn GitHub / GitLab —{' '}
          <button type="button" className="text-accent-ink underline underline-offset-2" onClick={() => onMode('branch')}>
            review theo nhánh
          </button>
          .
        </div>
      )}
      {mode === 'pr' && repo && repoWeb(repo) && (
        <>
          <Step
            n={1}
            title="Chọn PR"
            hint="Chọn nhiều PR để review song song. PR đang review thì không chọn được."
            aside={
              <>
                {msg && <span className="text-[12px] text-crit">{msg}</span>}
                <button type="button" className={BTN + ' inline-flex items-center gap-1.5'} onClick={() => void load()} disabled={loading}>
                  {loading && <span className="size-3 animate-spin rounded-full border-2 border-accent border-t-transparent" />}
                  {loading ? 'Đang tải…' : 'Tải lại'}
                </button>
              </>
            }
          >
            {!fresh ? (
              <ul aria-busy="true" aria-label="Đang tải PR" className="divide-y divide-line overflow-hidden rounded-md border border-line">
                <li className="flex items-center gap-2 px-3.5 py-2.5 text-[12.5px] text-ink-2">
                  <span className="size-3.5 animate-spin rounded-full border-2 border-accent border-t-transparent" />
                  Đang tải PR đang mở của {repo.name}…
                </li>
                {[0, 1, 2].map((i) => (
                  <li key={i} className="flex items-center gap-3 px-3.5 py-3">
                    <span className="size-4 rounded bg-surface-2" />
                    <span className="size-6 rounded-md bg-surface-2" />
                    <span className="flex flex-1 flex-col gap-1.5">
                      <span className="h-3 w-2/3 animate-pulse rounded bg-surface-2" />
                      <span className="h-2.5 w-1/2 animate-pulse rounded bg-surface-2" />
                    </span>
                  </li>
                ))}
              </ul>
            ) : pulls.length === 0 && !loading ? (
              <p className="text-[12.5px] text-ink-2">Không có PR nào đang mở.</p>
            ) : (
              <ul aria-busy={loading} className={'relative divide-y divide-line overflow-hidden rounded-md border border-line transition-opacity ' + (loading ? 'pointer-events-none opacity-50' : '')}>
                {pulls.map((p) => {
                  const state = p.live
                    ? { t: 'Đang review', c: 'bg-warn-soft text-warn' }
                    : !p.reviewedSha
                      ? { t: 'Chưa review', c: 'bg-surface-2 text-ink-3' }
                      : p.reviewedSha === p.headSha
                        ? { t: `Đã review @${shortSha(p.reviewedSha)}`, c: 'bg-good-soft text-good' }
                        : { t: 'Có commit mới', c: 'bg-accent-soft text-accent-ink font-medium' }
                  const on = picked.has(p.number)
                  return (
                    <li key={p.number} className={on ? 'bg-accent-soft/40' : ''}>
                      <label className={'flex cursor-pointer items-start gap-3 px-3.5 py-2.5 ' + (p.live ? 'opacity-60' : 'hover:bg-surface-2/60')}>
                        <input type="checkbox" className="mt-1" disabled={p.live} checked={on} onChange={() => toggle(p.number)} />
                        <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-surface-2 text-ink-2">
                          <Icon name="pr" size={13} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="text-[13px] font-medium">
                            <span className="font-mono font-normal text-ink-3">#{p.number}</span> {p.title}
                            {p.draft && <span className="ml-1.5 rounded bg-surface-2 px-1 text-[10.5px] font-normal text-ink-3">draft</span>}
                          </div>
                          <div className="mt-0.5 truncate font-mono text-[11px] text-ink-3">
                            {p.headRef} → {p.baseRef} · @{p.author}
                          </div>
                        </div>
                        <span className={`shrink-0 rounded-full px-2 py-[1px] text-[11.5px] ${state.c}`}>{state.t}</span>
                        <a href={p.url} target="_blank" rel="noreferrer" className="shrink-0 text-[12px] text-ink-3 hover:text-accent-ink" onClick={(e) => e.stopPropagation()} aria-label="Mở trên GitHub">
                          ↗
                        </a>
                      </label>
                      {on && (
                        <PairPicker
                          pull={p}
                          repos={repos}
                          repoId={repoId}
                          others={others}
                          value={pairs[p.number] ?? []}
                          onChange={(v) => setPairs((m) => ({ ...m, [p.number]: v }))}
                        />
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </Step>

          <Step n={2} title="Yêu cầu để đối chiếu" optional hint="Claude kiểm tra PR có làm đúng và đủ theo ticket / tài liệu. Áp dụng cho mọi PR đang chọn; các vòng Review tiếp tự lấy bản mới nhất.">
            <ContextPicker
              bare
              value={context}
              onChange={setContext}
              detected={pulls.filter((p) => picked.has(p.number)).flatMap((p) => detectJiraKeys({ branch: p.headRef, title: p.title }))}
            />
            <div className="border-t border-line pt-3">
              <div className="mb-1.5 text-[12.5px] font-medium">Tài liệu đính kèm (PDF / Markdown)</div>
              {attach.picker('Mô tả chức năng, TDD… dùng khi tài liệu không có trên Confluence.')}
            </div>
            {anyPair && <TogetherToggle value={together} onChange={setTogether} />}
          </Step>

          <Step n={3} title="Ghi chú cho Claude" optional>
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={2}
              placeholder="vd: tập trung phần xử lý token, PR này fix bug KAN-123…"
              className={INPUT}
            />
          </Step>

          <ActionBar>
            <span className="text-[12.5px] text-ink-2">
              {picked.size ? (
                <>
                  Đã chọn <b className="text-ink">{picked.size} PR</b>
                  {context.jira.keys.length + context.sources.length + attach.count > 0 && ` · ${context.jira.keys.length + context.sources.length + attach.count} nguồn đối chiếu`}
                </>
              ) : (
                'Chưa chọn PR nào'
              )}
            </span>
            {!canRun && <span className="text-[12px] text-crit">Claude CLI chưa sẵn sàng.</span>}
            <button type="button" className={BTN_LG_PRI + ' ml-auto'} disabled={busy || !canRun || picked.size === 0 || !contextReady(context)} onClick={submit}>
              {busy && attach.count
                ? 'Đang tải tài liệu…'
                : `Review ${picked.size || ''} PR${together && anyPair ? ` + ${new Set([...picked].flatMap((n) => pairsOf(n).map((l) => `${l.repoId}#${l.prNumber ?? l.headRef}`))).size} PR ghép cặp` : ''}`}
            </button>
          </ActionBar>
        </>
      )}

      {mode === 'branch' && repo && <BranchForm repo={repo} repos={repos} canRun={canRun} onDone={onDone} />}
    </div>
  )
}

/**
 * Tự review: soi code của chính mình, đọc từ clone làm việc.
 *
 * Tách khỏi tab PR vì ba thứ khác hẳn. Nguồn khác — clone bạn đang gõ, không
 * phải clone review. Danh sách nhánh khác — có cả nhánh **chưa push**, đúng
 * thứ đáng soi nhất và là thứ `origin` không có. Và không có PR nào để gửi
 * finding lên, nên mọi nút liên quan tới GitHub đều vắng mặt.
 *
 * Clone làm việc chỉ bị đọc: app fetch từ nó sang clone review, rồi worktree
 * và diff diễn ra bên kia.
 */
/** Chọn repo rồi tới form — cùng khuôn với tab PR. */
/** Repo đối chiếu khai trong Cấu hình — nói ra để người review biết Claude đọc kèm gì. */
function RefNote({ repo, repos }: { repo: RepoPreset; repos: RepoPreset[] }) {
  const refs = repo.refs.flatMap((r) => {
    const o = repos.find((x) => x.id === r.repoId)
    return o ? [`${o.name} (${r.branch})`] : []
  })
  if (!refs.length) return null
  return (
    <p className="text-[12px] text-ink-3">
      Claude đọc kèm code của <b className="font-medium text-ink-2">{refs.join(', ')}</b> để đối chiếu cách làm — đổi ở Cấu hình.
    </p>
  )
}

function NewSelf({ repos, canRun, onDone }: { repos: RepoPreset[]; canRun: boolean; onDone: () => void }) {
  const [repoId, setRepoId] = useState(repos[0]?.id ?? '')
  const repo = repos.find((r) => r.id === repoId)
  if (!repos.length)
    return <div className={CARD}>Chưa có repo nào — vào <b>Cấu hình</b> thêm một cái đã.</div>
  return (
    <div className="flex flex-col gap-3">
      {repos.length > 1 && (
        <div className={CARD}>
          <label className="text-[12px] text-ink-2">
            Repo
            <select value={repoId} onChange={(e) => setRepoId(e.target.value)} className={INPUT}>
              {repos.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {repo && <SelfForm repo={repo} repos={repos} canRun={canRun} onDone={onDone} />}
    </div>
  )
}

function SelfForm({
  repo,
  repos,
  canRun,
  onDone,
}: {
  repo: RepoPreset
  /** Mọi repo đã khai — để nối với vế kia đang sửa dở ở repo khác. */
  repos: RepoPreset[]
  canRun: boolean
  onDone: () => void
}) {
  const [work, setWork] = useState(repo.workPaths[0] ?? '')
  const [dirty, setDirty] = useState(0)
  const [head, setHead] = useState('')
  const [links, setLinks] = useState<PrLink[]>([])
  // Cùng khối ngữ cảnh với review PR: ticket Jira + trang Confluence. Tự
  // review khác review PR ở chỗ soi code dưới máy, không khác ở chỗ đối chiếu
  // với yêu cầu nào.
  const [context, setContext] = useState<PrContext>(EMPTY_CONTEXT)
  const [title, setTitle] = useState('')
  const [note, setNote] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const attach = useAttachments()

  // Không bọc trong `start`: nó dùng chung cờ với nút gửi, nên nút sẽ đọc
  // "Đang xếp hàng…" trong lúc trang mới chỉ đang tải — nói dối về một việc
  // chưa hề xảy ra. Nút vẫn tắt trong lúc tải vì `dirty` còn là 0.
  useEffect(() => {
    void (async () => {
      const r = await listWorkAction(repo.id, work)
      setDirty(r.dirty)
      setMsg(r.ok ? '' : r.message)
      // Nhánh đang đứng là mặc định hợp lý nhất: gần như luôn là thứ bạn vừa gõ.
      if (r.head) setHead(r.head)
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo.id, work])

  if (!repo.workPaths.length)
    return (
      <div className={CARD}>
        <div className={CTITLE}>Tự review</div>
        <p className="mt-1.5 text-[12.5px] text-ink-2">
          Repo <b>{repo.name}</b> chưa khai clone làm việc nào. Vào <b>Cấu hình</b> điền đường dẫn
          tới (các) clone bạn thật sự viết code trong đó — app chỉ đọc từ chúng.
        </p>
      </div>
    )

  return (
    <div className={CARD}>
      <div className={CTITLE}>Tự review — {repo.name}</div>
      <p className="mt-1.5 text-[12.5px] text-ink-3">
        Soi đúng phần bạn đang sửa dở — thay đổi <b>chưa commit</b>, so với
        HEAD. App chỉ đọc clone này, không ghi gì vào nó.
      </p>

      {/* Một repo, nhiều clone — đo trên máy thật: hai clone cùng trỏ về
          viptalk-ios-x, hai cái nữa cùng trỏ về SDK. Chỉ có một clone thì
          không hỏi, chỉ nói ra nó là cái nào. */}
      {repo.workPaths.length > 1 ? (
        <label className="mt-2 block text-[12px] text-ink-2">
          Clone làm việc
          <select value={work} onChange={(e) => setWork(e.target.value)} className={INPUT + ' font-mono'}>
            {repo.workPaths.map((w) => (
              <option key={w} value={w}>
                {w}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <p className="mt-1 font-mono text-[11.5px] text-ink-3">{work}</p>
      )}

      {/* Không còn ô nào. Tự review soi **thay đổi trước → sau**: vòng 1 là
          HEAD → phần đang gõ dở, vòng sau là lần sửa trước → lần sửa này. Hỏi
          nhánh nền là hỏi sai câu — nó kéo cả lịch sử nhánh vào mỗi lượt, và
          phần vừa sửa chìm trong đó. */}
      <div className="mt-2 rounded-md border border-line bg-ground px-2.5 py-2 text-[12.5px] text-ink-2">
        {dirty > 0 ? (
          <>
            Sẽ soi <b>{dirty} file chưa commit</b> trên{' '}
            <span className="font-mono">{head || 'HEAD'}</span>
          </>
        ) : (
          <span className="text-warn">
            Cây làm việc đang sạch — chưa có thay đổi nào để soi.
          </span>
        )}
      </div>
      <p className="mt-1 text-[11.5px] text-ink-3">
        Vòng sau chỉ soi <b>phần bạn vừa sửa thêm</b>, không soi lại từ đầu.
        File chưa từng <span className="font-mono">git add</span> không vào
        được ảnh chụp. Muốn soi cả nhánh thì dùng <b>Nhánh</b>.
      </p>

      {/* Vế kia của một thay đổi hai repo. Chụp cùng lúc với phần đang soi —
          lệch thời điểm thì chỗ nối Claude báo sai là chỗ bạn vừa sửa xong. */}
      {repos.length > 1 && (
        <div className="mt-2.5 border-t border-line pt-2.5">
          <div className="mb-1.5 text-[12px] text-ink-2">
            Soi kèm repo khác{' '}
            <span className="text-ink-3">
              — SDK và app dùng SDK đó. Claude đối chiếu chỗ nối giữa hai bên,
              finding vẫn gắn vào repo này.
            </span>
          </div>
          <LinkPicker repos={repos} value={links} onChange={setLinks} preferNot={repo.id} allowLocal />
        </div>
      )}

      <input value={title} onChange={(e) => setTitle(e.target.value)} className={INPUT + ' mt-2'} placeholder="Tên hồ sơ (không bắt buộc)" />
      <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} className={INPUT + ' mt-2'} placeholder="Ghi chú cho Claude (không bắt buộc)" />
      {/* Cùng luật với review PR, chỉ thiếu vế mô tả PR vì chưa có PR nào:
          mã ticket dò theo tên nhánh clone đang đứng và tên hồ sơ. */}
      <ContextPicker
        value={context}
        onChange={setContext}
        detected={head ? detectJiraKeys({ branch: head, title }) : []}
        detectedFrom="tên nhánh / tên hồ sơ"
        scope="Các vòng Review tiếp tự lấy bản mới nhất."
      />
      {attach.section('Mô tả chức năng, TDD… Claude sẽ kiểm code có làm đúng và đủ theo tài liệu không.')}

      <div className="mt-2 flex items-center gap-2">
        <button
          type="button"
          className={BTN_PRI}
          disabled={busy || !canRun || dirty === 0 || !contextReady(context)}
          onClick={() =>
            start(async () => {
              const docs = await attach.upload()
              if (!docs) return
              const r = await queueSelfAction({
                repoId: repo.id,
                workPath: work,
                title,
                note,
                docs,
                links,
                ...contextPayload(context),
              })
              setMsg(r.message)
              if (r.ok) {
                attach.clear()
                setLinks([])
                setContext(EMPTY_CONTEXT)
                onDone()
              }
            })
          }
        >
          {busy ? 'Đang xếp hàng…' : 'Tự review'}
        </button>
        {!canRun && <span className="text-[12px] text-crit">Claude CLI chưa sẵn sàng.</span>}
        {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
      </div>
    </div>
  )
}

function BranchForm({ repo, repos, canRun, onDone }: { repo: RepoPreset; repos: RepoPreset[]; canRun: boolean; onDone: () => void }) {
  const [links, setLinks] = useState<PrLink[]>([])
  const [together, setTogether] = useState(true)
  // On by default: reviewing a branch is mostly checking my own work before the PR exists.
  const [mine, setMine] = useState(true)
  const [branches, setBranches] = useState<string[]>([])
  const [base, setBase] = useState('')
  const [head, setHead] = useState('')
  const [title, setTitle] = useState('')
  const [note, setNote] = useState('')
  const [msg, setMsg] = useState('')
  const [context, setContext] = useState<PrContext>(EMPTY_CONTEXT)
  const [busy, start] = useTransition()
  const attach = useAttachments()

  const load = (refresh: boolean) =>
    start(async () => {
      const r = await listBranchesAction(repo.id, refresh)
      setBranches(r.branches)
      setMsg(r.ok ? '' : r.message)
    })

  useEffect(() => {
    load(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo.id])

  const submit = () =>
    start(async () => {
      const docs = await attach.upload()
      if (!docs) return
      const r = await queueBranchesAction({ repoId: repo.id, baseRef: base, headRef: head, title, note, docs, links, together: together && links.length > 0, selfReview: mine, ...contextPayload(context) })
      setMsg(r.message)
      if (r.ok) {
        attach.clear()
        setContext(EMPTY_CONTEXT)
        onDone()
      }
    })

  return (
    <div id="branch-review" className="flex flex-col gap-4">
      <Step
        n={1}
        title="Chọn nhánh"
        hint="Nhánh của bạn trước khi mở PR, hoặc nhánh không có PR. Gõ để gợi ý tên nhánh trên remote."
        aside={
          <button type="button" className={BTN} disabled={busy} onClick={() => load(true)}>
            {busy ? 'Đang fetch…' : 'git fetch'}
          </button>
        }
      >
        <div className="grid gap-2.5 sm:grid-cols-2">
          <div className="flex flex-col gap-1 text-[12px] text-ink-2">
            Nhánh nguồn (head)
            <BranchPicker value={head} onChange={setHead} options={branches} loading={busy && !branches.length} ariaLabel="Nhánh nguồn (head)" placeholder="gõ để tìm, vd VT-123" />
          </div>
          <div className="flex flex-col gap-1 text-[12px] text-ink-2">
            Merge vào (base)
            <BranchPicker value={base} onChange={setBase} options={branches} loading={busy && !branches.length} ariaLabel="Merge vào (base)" placeholder="ctalk/develop" />
          </div>
        </div>
        <label className="flex items-start gap-2.5 rounded-md border border-line bg-surface-2/50 px-3 py-2.5 text-[12.5px]">
          <input type="checkbox" className="mt-0.5" checked={mine} onChange={(e) => setMine(e.target.checked)} />
          <span>
            <b>Nhánh của tôi</b> — tự review trước khi mở PR. Finding viết thành ghi chú để bạn tự sửa; sửa xong push và bấm “Review tiếp”. Mở PR rồi thì trong hồ sơ bấm{' '}
            <b>Gắn vào PR</b>.
          </span>
        </label>
        <input value={title} onChange={(e) => setTitle(e.target.value)} className={INPUT} placeholder="Tên hồ sơ (không bắt buộc) — mặc định là tên nhánh" />
      </Step>

      <Step n={2} title="Yêu cầu để đối chiếu" optional hint="Claude kiểm tra code trên nhánh có làm đúng và đủ theo ticket / tài liệu.">
        <ContextPicker bare value={context} onChange={setContext} detected={head ? detectJiraKeys({ branch: head, title }) : []} />
        <div className="border-t border-line pt-3">
          <div className="mb-1.5 text-[12.5px] font-medium">Tài liệu đính kèm (PDF / Markdown)</div>
          {attach.picker('Mô tả chức năng, TDD… dùng khi tài liệu không có trên Confluence.')}
        </div>
      </Step>

      <Step n={3} title="PR liên kết ở repo khác" optional hint="Vd PR SDK mà nhánh này dựa vào: Claude đọc thêm diff của PR kia để soi chỗ nối giữa hai bên.">
        <LinkPicker repos={repos} value={links} onChange={setLinks} preferNot={repo.id} />
        {links.length > 0 && <TogetherToggle value={together} onChange={setTogether} />}
      </Step>

      <Step n={4} title="Ghi chú cho Claude" optional>
        <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} className={INPUT} placeholder="vd: chú ý phần migration dữ liệu" />
      </Step>

      <ActionBar>
        <span className="min-w-0 truncate font-mono text-[12px] text-ink-2">{head && base ? `${head} → ${base}` : 'Chưa chọn nhánh'}</span>
        {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
        {!canRun && <span className="text-[12px] text-crit">Claude CLI chưa sẵn sàng.</span>}
        <button type="button" className={BTN_LG_PRI + ' ml-auto'} disabled={busy || !canRun || !head || !base || !contextReady(context)} onClick={submit}>
          {mine ? 'Tự review nhánh' : 'Review nhánh'}
        </button>
      </ActionBar>
    </div>
  )
}

/* ── new document review ────────────────────────────────────────────────── */

interface PickedDoc {
  file: File
  role: DocRole
  /** Doc reviews: the template this file follows; '' = none. */
  templateId?: string
  /** Chosen by hand — a later default must not overwrite it. */
  touched?: boolean
}

/**
 * PDF picker with a role per file — and, for doc reviews, the template each
 * file is held to (TDD iOS → mẫu iOS, TDD SDK → mẫu SDK). The files stay in
 * the browser until uploaded.
 */
function DocPicker({
  docs,
  setDocs,
  templates,
  guess,
}: {
  docs: PickedDoc[]
  setDocs: React.Dispatch<React.SetStateAction<PickedDoc[]>>
  /** Given for doc reviews only; PR attachments have no template. */
  templates?: DocTemplate[]
  guess?: (f: { name: string; role: DocRole }) => string
}) {
  return (
    <div>
      <DropZone
        extensions={['.pdf']}
        hint="PDF — kéo cả Mô tả chức năng, TDD iOS, TDD SDK… vào một lần"
        onFiles={(files) =>
          setDocs((d) => [
            ...d,
            // The same file dropped twice is kept once.
            ...files
              .filter((file) => !d.some((x) => x.file.name === file.name && x.file.size === file.size))
              .map((file) => {
                const role = (/tdd|design|thiet.?ke|thiết.?kế/i.test(file.name) ? 'tdd' : 'spec') as DocRole
                return { file, role, templateId: guess?.({ name: file.name, role }) ?? '' }
              }),
          ])
        }
      />
      {docs.length > 0 && (
        <ul className="mt-2 flex flex-col gap-1.5">
          {docs.map((d, i) => (
            <li key={i} className="flex items-center gap-2 text-[12.5px]">
              <select
                value={d.role}
                onChange={(e) =>
                  setDocs((all) =>
                    all.map((x, j) => {
                      if (j !== i) return x
                      const role = e.target.value as DocRole
                      return { ...x, role, templateId: x.touched ? x.templateId : guess?.({ name: x.file.name, role }) ?? '' }
                    }),
                  )
                }
                className="rounded-md border border-line bg-ground px-1.5 py-0.5 text-[12px]"
              >
                {(Object.keys(DOC_ROLE_LABEL) as DocRole[]).map((r) => (
                  <option key={r} value={r}>
                    {DOC_ROLE_LABEL[r]}
                  </option>
                ))}
              </select>
              {templates && (
                <select
                  value={d.templateId ?? ''}
                  onChange={(e) => setDocs((all) => all.map((x, j) => (j === i ? { ...x, templateId: e.target.value, touched: true } : x)))}
                  className="max-w-[180px] rounded-md border border-line bg-ground px-1.5 py-0.5 text-[12px]"
                  title="Mẫu tài liệu file này phải theo"
                >
                  <option value="">Không mẫu</option>
                  {templates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              )}
              <span className="truncate">{d.file.name}</span>
              <span className="text-[11px] text-ink-3">{(d.file.size / 1024 / 1024).toFixed(1)} MB</span>
              <button type="button" className="text-ink-3 hover:text-crit" onClick={() => setDocs((all) => all.filter((_, j) => j !== i))}>
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/**
 * Spec / TDD PDFs attached to a PR review. Uploaded first (route handler —
 * too big for an action), then the returned list travels with the action.
 */
export function useAttachments() {
  const [docs, setDocs] = useState<PickedDoc[]>([])
  const [msg, setMsg] = useState('')

  /** Uploads the picked files; `[]` when none, `null` when the upload failed. */
  const upload = async (): Promise<DocFile[] | null> => {
    if (!docs.length) return []
    setMsg('')
    try {
      const form = new FormData()
      for (const d of docs) {
        form.append('files', d.file)
        form.append('roles', d.role)
      }
      const res = await fetch('/api/code-review/upload', { method: 'POST', body: form })
      const body = (await res.json()) as { ok: boolean; message: string; docs?: DocFile[] }
      if (!body.ok || !body.docs) {
        setMsg(body.message || 'Tải tài liệu lên thất bại.')
        return null
      }
      return body.docs
    } catch (err) {
      setMsg((err as Error).message)
      return null
    }
  }

  return {
    count: docs.length,
    clear: () => setDocs([]),
    upload,
    msg,
    /** The picker alone, for a form step that titles it itself. */
    picker: (hint: string) => (
      <div className="flex flex-col gap-1.5">
        <p className="text-[12px] text-ink-3">{hint}</p>
        <DocPicker docs={docs} setDocs={setDocs} />
        {msg && <p className="text-[12px] text-crit">{msg}</p>}
      </div>
    ),
    /**
     * `extra` nằm **trong** cùng ô gập này, không phải một ô riêng bên cạnh.
     *
     * PDF và link Confluence trả lời đúng một câu — "đối chiếu code với tài
     * liệu nào" — nên tách làm hai ô gập thì người dùng phải mở cả hai mới
     * biết mình đã đính kèm những gì.
     */
    section: (hint: string, extra?: React.ReactNode, extraCount = 0) => (
      <details className="mt-3 rounded-md border border-line px-3 py-2" open={docs.length > 0 || extraCount > 0}>
        <summary className="cursor-pointer text-[12.5px] text-ink-2">
          Đính kèm tài liệu để đối chiếu với code
          {docs.length || extraCount
            ? ` · ${[docs.length && `${docs.length} file`, extraCount && `${extraCount} trang Confluence`].filter(Boolean).join(' · ')}`
            : ' (không bắt buộc)'}
        </summary>
        <p className="mb-2 mt-1 text-[11.5px] text-ink-3">{hint}</p>
        <DocPicker docs={docs} setDocs={setDocs} />
        {extra}
        {msg && <p className="mt-1 text-[12px] text-crit">{msg}</p>}
      </details>
    ),
  }
}

/**
 * Picker + upload state for PDFs, shared by the new-review form and the
 * detail page's "Review tiếp" (which needs the updated documents).
 */
export function useDocUpload(opts: {
  itemId?: number
  canRun: boolean
  onQueued: (itemId: number) => void
  templates: DocTemplate[]
  /** Template for a TDD whose name says nothing (the repo's / item's default). */
  fallbackTemplate: string
  /** The last round's files: a new version of one keeps its template. */
  previous?: DocFile[]
}) {
  const [docs, setDocs] = useState<PickedDoc[]>([])
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)

  const guess = (f: { name: string; role: DocRole }) => {
    const byName = guessTemplate(f, opts.templates, '')
    if (byName) return byName
    // Same kind of document as last round, one template among them: keep it.
    const prior = new Set((opts.previous ?? []).filter((p) => p.role === f.role).map((p) => p.templateId ?? ''))
    if (prior.size === 1) return [...prior][0]
    return f.role === 'tdd' ? opts.fallbackTemplate : ''
  }

  // The repo (hence its default template) changed: re-guess what was not chosen by hand.
  useEffect(() => {
    setDocs((all) => all.map((d) => (d.touched ? d : { ...d, templateId: guess({ name: d.file.name, role: d.role }) })))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opts.fallbackTemplate])

  const picker = <DocPicker docs={docs} setDocs={setDocs} templates={opts.templates} guess={guess} />

  const submit = async (extra: Record<string, string>) => {
    setBusy(true)
    setMsg('')
    try {
      const form = new FormData()
      if (opts.itemId) form.set('itemId', String(opts.itemId))
      for (const [k, v] of Object.entries(extra)) form.set(k, v)
      for (const d of docs) {
        form.append('files', d.file)
        form.append('roles', d.role)
        form.append('templates', d.templateId ?? '')
      }
      const res = await fetch('/api/code-review/docs', { method: 'POST', body: form })
      const body = (await res.json()) as { ok: boolean; message: string; itemId?: number }
      setMsg(body.message)
      if (body.ok && body.itemId) {
        setDocs([])
        opts.onQueued(body.itemId)
      }
    } catch (err) {
      setMsg((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return { picker, submit, busy, msg, count: docs.length, ready: !busy && opts.canRun }
}

/** A repo + branch the documents are checked against. */
export interface DocRepo {
  repoId: string
  ref: string
  /**
   * Clone làm việc đọc nhánh này ra — chỉ điền khi nhánh **chưa push**.
   *
   * Rỗng nghĩa là đọc từ `origin` của clone review, như cũ.
   */
  workPath?: string
}

/**
 * The repos a doc review compares against — as many as the change spans
 * (SDK + iOS…). The first is where Claude runs; the others are read beside it.
 */
export function RepoRows({ repos, value, onChange }: { repos: RepoPreset[]; value: DocRepo[]; onChange: (v: DocRepo[]) => void }) {
  const [branches, setBranches] = useState<Record<string, string[]>>({})
  /** Nhánh chưa push, theo repo — tên nhánh → clone làm việc chứa nó. */
  const [local, setLocal] = useState<Record<string, LocalBranch[]>>({})
  const ids = value.map((v) => v.repoId).filter(Boolean).join(',')
  useEffect(() => {
    for (const id of ids.split(',').filter(Boolean)) {
      if (branches[id]) continue
      void listBranchesAction(id).then((r) => {
        setBranches((b) => ({ ...b, [id]: r.branches }))
        setLocal((l) => ({ ...l, [id]: r.local }))
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids])
  /**
   * Gõ xong tên nhánh thì tự biết đọc nó ở đâu.
   *
   * Không bắt người dùng chọn clone: tên nhánh đã đủ phân biệt — một nhánh
   * chưa push chỉ nằm ở đúng một clone, và nếu nó có trên origin thì đọc từ
   * origin là đúng hơn (đó mới là trạng thái cả team thấy).
   */
  const set = (i: number, p: Partial<DocRepo>) =>
    onChange(
      value.map((v, j) => {
        if (j !== i) return v
        const next = { ...v, ...p }
        const hit = (local[next.repoId] ?? []).find((b) => b.name === next.ref.trim())
        return { ...next, workPath: hit?.workPath ?? '' }
      }),
    )
  const unused = repos.find((r) => !value.some((v) => v.repoId === r.id))
  return (
    <div className="flex flex-col gap-1.5">
      <div className="text-[12px] text-ink-2">Đối chiếu với code của repo {value.length > 1 && <span className="text-ink-3">· repo đầu là repo chính (file / dòng trong finding)</span>}</div>
      {value.length === 0 && <div className="text-[12px] text-ink-3">— Không đối chiếu code —</div>}
      {value.map((v, i) => (
        <div key={i} className="grid items-center gap-2 sm:grid-cols-[1fr_1fr_auto]">
          <select value={v.repoId} onChange={(e) => set(i, { repoId: e.target.value, ref: '' })} className={INPUT}>
            {repos.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
          <div>
            {/* Nhánh chưa push đứng trước: đó là nhánh bạn đang làm. `set` tự
                gắn `workPath` khi tên khớp một nhánh chưa push. */}
            <BranchPicker
              value={v.ref}
              onChange={(ref) => set(i, { ref })}
              options={[...new Set([...(local[v.repoId] ?? []).map((b) => b.name), ...(branches[v.repoId] ?? [])])]}
              ariaLabel="Nhánh đối chiếu"
              placeholder="Nhánh — gõ để tìm, vd develop"
            />
            {v.workPath ? (
              <div className="mt-0.5 text-[11px] text-warn">
                chưa push — đọc từ <span className="font-mono">{v.workPath}</span>
              </div>
            ) : (
              v.ref.trim() &&
              !(branches[v.repoId] ?? []).includes(v.ref.trim()) && (
                <div className="mt-0.5 text-[11px] text-ink-3">
                  không thấy trên origin — bấm <b>git fetch</b> ở tab Nhánh, hoặc chọn một nhánh trong danh sách
                </div>
              )
            )}
          </div>
          <button type="button" className="text-ink-3 hover:text-crit" title="Bỏ repo này" onClick={() => onChange(value.filter((_, j) => j !== i))}>
            ✕
          </button>
        </div>
      ))}
      {repos.length > 0 && (
        <button
          type="button"
          className={BTN + ' w-fit'}
          onClick={() => onChange([...value, { repoId: (unused ?? repos[0]).id, ref: '' }])}
        >
          + Thêm repo đối chiếu
        </button>
      )}
    </div>
  )
}

/** A pasted Confluence link — and, once read, its subpages with the role / template of each. */
export interface SourceRow {
  url: string
  children: boolean
  role: DocRole
  templateId: string
  /** Template chosen by hand — not re-guessed. */
  touched?: boolean
  /** Filled in once the link has been read. */
  title?: string
  subpages?: SubpageInfo[]
  pages?: Record<string, SubpageChoice>
  error?: string
}

/** What the server keeps of a row — the rest is for this form only. */
export const sourcePayload = (rows: SourceRow[]) =>
  rows.map(({ url, children, role, templateId, pages }) => ({ url, children, role, templateId, pages }))

/** A readable name from the link itself (…/pages/123/TDD+iOS+Login), until the page is read. */
const titleFromUrl = (url: string) => {
  try {
    const seg = new URL(url).pathname.split('/').filter(Boolean)
    return decodeURIComponent((seg.at(-1) ?? '').replace(/\+/g, ' '))
  } catch {
    return url
  }
}

function RoleTemplate({
  role,
  templateId,
  templates,
  onRole,
  onTemplate,
  disabled,
  noTemplate,
}: {
  role: DocRole
  templateId: string
  templates: DocTemplate[]
  onRole: (r: DocRole) => void
  onTemplate: (t: string) => void
  disabled?: boolean
  /** PR reviews: pages are requirements, not documents held to a template. */
  noTemplate?: boolean
}) {
  return (
    <>
      <select
        value={role}
        disabled={disabled}
        onChange={(e) => onRole(e.target.value as DocRole)}
        className="rounded-md border border-line bg-ground px-1.5 py-0.5 text-[12px] disabled:opacity-50"
      >
        {(Object.keys(DOC_ROLE_LABEL) as DocRole[]).map((r) => (
          <option key={r} value={r}>
            {DOC_ROLE_LABEL[r]}
          </option>
        ))}
      </select>
      {!noTemplate && (
        <select
          value={templateId}
          disabled={disabled}
          onChange={(e) => onTemplate(e.target.value)}
          className="max-w-[180px] rounded-md border border-line bg-ground px-1.5 py-0.5 text-[12px] disabled:opacity-50"
          title="Mẫu tài liệu trang này phải theo"
        >
          <option value="">Không mẫu</option>
          {templates.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      )}
    </>
  )
}

/**
 * Confluence pages to review, pasted as links — many at once (one per line).
 * Each link is read right away: its subpages are listed so every one gets its
 * own role and template (spec page above, TDD iOS / TDD SDK below), or is
 * left out. Subpages added on Confluence later are guessed from their title.
 */
export function SourceRows({
  value,
  onChange,
  templates,
  fallbackTemplate,
  noTemplate,
  hint,
}: {
  value: SourceRow[]
  onChange: (v: SourceRow[]) => void
  templates: DocTemplate[]
  fallbackTemplate: string
  noTemplate?: boolean
  hint?: string
}) {
  const [draft, setDraft] = useState('')
  const [loading, setLoading] = useState<Set<string>>(new Set())
  const [openTree, setOpenTree] = useState<Set<string>>(new Set())
  // The latest rows, for previews that come back after other edits.
  const latest = useRef(value)
  latest.current = value

  const guessT = (name: string, role: DocRole) => guessTemplate({ name, role }, templates, role === 'tdd' ? fallbackTemplate : '')

  const read = async (url: string) => {
    setLoading((l) => new Set(l).add(url))
    const r = await confluencePreviewAction(url)
    setLoading((l) => {
      const n = new Set(l)
      n.delete(url)
      return n
    })
    onChange(
      latest.current.map((row) => {
        if (row.url !== url) return row
        if (!r.ok) return { ...row, error: r.message }
        const title = r.title ?? row.title
        const role = row.touched ? row.role : guessRole(title ?? '')
        const pages: Record<string, SubpageChoice> = { ...row.pages }
        for (const p of r.subpages ?? []) {
          if (pages[p.pageId]) continue
          const pr = guessRole(p.title)
          pages[p.pageId] = { role: pr, templateId: guessT(p.title, pr) }
        }
        return {
          ...row,
          error: '',
          title,
          role,
          templateId: row.touched ? row.templateId : guessT(title ?? '', role),
          subpages: r.subpages ?? [],
          pages,
        }
      }),
    )
  }

  // Rows saved before this form existed (detail page) are read once to list their subpages.
  useEffect(() => {
    for (const row of value) if (!row.subpages && !row.error && !loading.has(row.url)) void read(row.url)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value.map((v) => v.url).join('\n')])

  const add = (text: string) => {
    const urls = [
      ...new Set(
        text
          .split(/[\s,]+/)
          .map((u) => u.trim())
          .filter((u) => /^https?:\/\//.test(u) && !value.some((v) => v.url === u)),
      ),
    ]
    if (urls.length) onChange([...value, ...urls.map((url) => ({ url, children: true, role: 'spec' as DocRole, templateId: '' }))])
    setDraft('')
  }
  const set = (i: number, p: Partial<SourceRow>) => onChange(value.map((v, j) => (j === i ? { ...v, ...p } : v)))
  const setPage = (i: number, id: string, p: Partial<SubpageChoice>) =>
    onChange(value.map((v, j) => (j === i ? { ...v, pages: { ...v.pages, [id]: { ...(v.pages?.[id] ?? { role: 'spec', templateId: '' }), ...p } } } : v)))

  return (
    <div className="flex flex-col gap-1.5">
      <div className="text-[12px] text-ink-2">
        {hint ??
          'Trang Confluence — dán một hoặc nhiều link (mỗi dòng một link). Trang có subpage thì Claude tự đọc luôn cả cây bên dưới; chọn loại / mẫu cho từng subpage ở danh sách hiện ra.'}
      </div>
      <textarea
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onPaste={(e) => {
          const t = e.clipboardData.getData('text')
          if (/https?:\/\//.test(t)) {
            e.preventDefault()
            add(draft + '\n' + t)
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            add(draft)
          }
        }}
        onBlur={() => draft.trim() && add(draft)}
        rows={2}
        className={INPUT}
        placeholder="https://….atlassian.net/wiki/spaces/…/pages/123456/…"
      />
      {value.length > 0 && (
        <ul className="flex flex-col gap-2">
          {value.map((v, i) => {
            const subs = v.subpages ?? []
            const kept = subs.filter((p) => !v.pages?.[p.pageId]?.skip).length
            // Open by default — the point is to classify each page; long trees can be folded.
            const shown = !openTree.has(v.url)
            return (
              <li key={v.url} className="rounded-md border border-line px-2.5 py-2 text-[12.5px]">
                <div className="flex flex-wrap items-center gap-2">
                  <RoleTemplate
                    role={v.role}
                    templateId={v.templateId}
                    templates={templates}
                    noTemplate={noTemplate}
                    onRole={(role) => set(i, { role, templateId: v.touched ? v.templateId : guessT(v.title ?? '', role) })}
                    onTemplate={(templateId) => set(i, { templateId, touched: true })}
                  />
                  <a href={v.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate font-medium text-accent-ink hover:underline" title={v.url}>
                    {v.title || titleFromUrl(v.url) || v.url}
                  </a>
                  <button type="button" className="text-ink-3 hover:text-crit" onClick={() => onChange(value.filter((_, j) => j !== i))}>
                    ✕
                  </button>
                </div>
                {loading.has(v.url) && <div className="mt-1 text-[12px] text-ink-3">Đang đọc trang và subpage…</div>}
                {v.error && (
                  <div className="mt-1 text-[12px] text-crit">
                    {v.error}{' '}
                    <button type="button" className="underline" onClick={() => void read(v.url)}>
                      Thử lại
                    </button>
                  </div>
                )}
                {subs.length > 0 && (
                  <div className="mt-1.5 border-l-2 border-line pl-2.5">
                    <div className="mb-1 flex flex-wrap items-center gap-2 text-[12px] text-ink-2">
                      <label className="flex items-center gap-1">
                        <input type="checkbox" checked={v.children} onChange={(e) => set(i, { children: e.target.checked })} />
                        Đọc cả subpage
                      </label>
                      <span className="text-ink-3">
                        · {kept}/{subs.length} trang
                      </span>
                      {subs.length > 3 && (
                        <button
                          type="button"
                          className="text-accent-ink hover:underline"
                          onClick={() =>
                            setOpenTree((o) => {
                              const n = new Set(o)
                              if (n.has(v.url)) n.delete(v.url)
                              else n.add(v.url)
                              return n
                            })
                          }
                        >
                          {shown ? 'Thu gọn' : 'Hiện từng trang'}
                        </button>
                      )}
                    </div>
                    {v.children && shown && (
                      <ul className="flex flex-col gap-1">
                        {subs.map((p) => {
                          const c = v.pages?.[p.pageId] ?? { role: guessRole(p.title), templateId: '' }
                          return (
                            <li key={p.pageId} className={'flex flex-wrap items-center gap-2 ' + (c.skip ? 'opacity-50' : '')}>
                              <input
                                type="checkbox"
                                checked={!c.skip}
                                title="Đọc trang này"
                                onChange={(e) => setPage(i, p.pageId, { skip: !e.target.checked })}
                              />
                              <RoleTemplate
                                role={c.role}
                                templateId={c.templateId}
                                templates={templates}
                                noTemplate={noTemplate}
                                disabled={c.skip}
                                onRole={(role) => setPage(i, p.pageId, { role, templateId: guessT(p.title, role) })}
                                onTemplate={(templateId) => setPage(i, p.pageId, { templateId })}
                              />
                              <span className="min-w-0 flex-1 truncate" title={[...p.trail, p.title].join(' › ')}>
                                {p.trail.length > 0 && <span className="text-ink-3">{p.trail.join(' › ')} › </span>}
                                {p.title}
                              </span>
                            </li>
                          )
                        })}
                      </ul>
                    )}
                  </div>
                )}
                {v.subpages && subs.length === 0 && <div className="mt-1 text-[11.5px] text-ink-3">Trang này không có subpage.</div>}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

/* ── requirements for a PR review: Jira tickets + Confluence pages ─────── */

/** What a PR is checked against beyond PDFs — tickets and pages, both fetched afresh every round. */
export interface PrContext {
  jira: JiraContext
  sources: SourceRow[]
}

export const EMPTY_CONTEXT: PrContext = { jira: NO_JIRA, sources: [] }

/** Every pasted page has been read (its subpages are known), so the payload is final. */
export const contextReady = (c: PrContext) => c.sources.every((s) => s.subpages || s.error)

export const contextPayload = (c: PrContext) => ({
  jira: c.jira,
  ...(c.sources.length ? { sources: sourcePayload(c.sources.filter((s) => !s.error)) } : {}),
})

/**
 * Jira tickets (pasted, and — unless turned off — the ones the branch / title
 * / description names) and Confluence pages for Claude to check the code
 * against. Each pasted ticket is read right away: its title proves the key,
 * and the Confluence pages it links to are offered with one click.
 */
export function ContextPicker({
  value,
  onChange,
  detected,
  scope,
  detectedFrom = 'tên nhánh / tiêu đề / mô tả PR',
  bare,
}: {
  value: PrContext
  /** Inside a form step that already says what it is: no collapsible frame of its own. */
  bare?: boolean
  onChange: (v: PrContext) => void
  /** Keys the picked PRs / branch name on their own. */
  detected: string[]
  scope?: string
  /**
   * Chỗ Claude dò mã ticket, nói bằng lời của màn đang dùng.
   *
   * Review PR có mô tả PR để dò; tự review thì chưa có PR nào, nên nhắc tới
   * nó là hứa một thứ không tồn tại.
   */
  detectedFrom?: string
}) {
  const [draft, setDraft] = useState('')
  const [previews, setPreviews] = useState<Record<string, TicketPreview | 'loading'>>({})
  const latest = useRef(value)
  latest.current = value
  const auto = value.jira.auto ? [...new Set(detected)].filter((k) => !value.jira.keys.includes(k)) : []
  const shown = [...value.jira.keys, ...auto]

  // Read every ticket on screen once — pasted or detected.
  useEffect(() => {
    const todo = shown.filter((k) => !previews[k]).slice(0, 10)
    if (!todo.length) return
    setPreviews((p) => ({ ...p, ...Object.fromEntries(todo.map((k) => [k, 'loading' as const])) }))
    void jiraPreviewAction(todo).then((r) => {
      setPreviews((p) => {
        const next = { ...p }
        for (const k of todo) {
          const t = r.tickets.find((x) => x.key === k) ?? r.tickets.find((x) => !todo.includes(x.key) && x.ok)
          next[k] = t ?? { key: k, ok: false, error: r.message || 'Không đọc được.' }
        }
        return next
      })
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown.join(' ')])

  const setJira = (p: Partial<JiraContext>) => onChange({ ...latest.current, jira: { ...latest.current.jira, ...p } })
  const add = (text: string) => {
    const keys = parseJiraKeys(text.toUpperCase()).filter((k) => !value.jira.keys.includes(k))
    if (keys.length) setJira({ keys: [...value.jira.keys, ...keys].slice(0, 10) })
    setDraft('')
  }
  const addPage = (url: string) =>
    onChange({ ...latest.current, sources: [...latest.current.sources, { url, children: true, role: guessRole(''), templateId: '' }] })

  const pasted = new Set(value.sources.map((s) => s.url))
  const suggested: Array<{ url: string; title: string; from: string }> = []
  for (const k of shown) {
    const t = previews[k]
    if (!t || t === 'loading' || !t.ok) continue
    for (const pg of t.pages ?? []) if (!pasted.has(pg.url) && !suggested.some((x) => x.url === pg.url)) suggested.push({ ...pg, from: t.key })
  }
  const count = value.jira.keys.length + value.sources.length

  const inner = (
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <div className="text-[12px] text-ink-2">
            Ticket Jira — dán key hoặc link (vd <span className="font-mono">VTL-286</span>, nhiều cái cách nhau bởi dấu phẩy / xuống dòng). Claude đọc mô tả, tiêu chí chấp nhận, comment, subtask và ticket cha. Chỉ đọc, không sửa gì trên Jira.
            {scope && <span className="text-ink-3"> {scope}</span>}
          </div>
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                add(draft)
              }
            }}
            onPaste={(e) => {
              e.preventDefault()
              add(draft + ' ' + e.clipboardData.getData('text'))
            }}
            onBlur={() => draft.trim() && add(draft)}
            className={INPUT}
            placeholder="VTL-286, https://….atlassian.net/browse/VTL-610"
          />
          <label className="flex items-center gap-1.5 text-[12px] text-ink-2">
            <input type="checkbox" checked={value.jira.auto} onChange={(e) => setJira({ auto: e.target.checked })} />
            Tự lấy ticket có key trong {detectedFrom}
          </label>
          {shown.length > 0 && (
            <ul className="flex flex-col gap-1">
              {shown.map((k) => {
                const t = previews[k]
                const isAuto = !value.jira.keys.includes(k)
                return (
                  <li key={k} className="flex flex-wrap items-center gap-2 text-[12.5px]">
                    <span className="font-mono font-medium">{t && t !== 'loading' && t.ok ? t.key : k}</span>
                    {isAuto && <span className="rounded bg-surface-2 px-1 text-[10.5px] text-ink-3">tự nhận</span>}
                    {t === 'loading' || !t ? (
                      <span className="text-ink-3">Đang đọc…</span>
                    ) : t.ok ? (
                      <>
                        <span className="min-w-0 flex-1 truncate">{t.summary}</span>
                        <span className="text-[11.5px] text-ink-3">
                          {t.type} · {t.status}
                        </span>
                        <a href={t.url} target="_blank" rel="noreferrer" className="text-ink-3 hover:text-accent-ink">
                          ↗
                        </a>
                      </>
                    ) : (
                      <span className={'min-w-0 flex-1 truncate ' + (isAuto ? 'text-ink-3' : 'text-crit')} title={t.error}>
                        {isAuto ? 'Không thấy trên Jira — sẽ bỏ qua' : t.error}
                      </span>
                    )}
                    {!isAuto && (
                      <button type="button" className="text-ink-3 hover:text-crit" onClick={() => setJira({ keys: value.jira.keys.filter((x) => x !== k) })}>
                        ✕
                      </button>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </div>
        {suggested.length > 0 && (
          <div className="rounded-md border border-dashed border-line-strong px-2.5 py-1.5 text-[12px] text-ink-2">
            Ticket (hoặc ticket cha) có link tới trang Confluence — thêm để Claude đọc luôn:
            <ul className="mt-1 flex flex-col gap-0.5">
              {suggested.map((pg) => (
                <li key={pg.url} className="flex items-center gap-2">
                  <button type="button" className={BTN} onClick={() => addPage(pg.url)}>
                    + Thêm
                  </button>
                  <a href={pg.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate text-accent-ink hover:underline" title={pg.url}>
                    {pg.title || pg.url}
                  </a>
                  <span className="shrink-0 font-mono text-[11px] text-ink-3">từ {pg.from}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <SourceRows
          value={value.sources}
          onChange={(sources) => onChange({ ...latest.current, sources })}
          templates={[]}
          fallbackTemplate=""
          noTemplate
          hint="Trang Confluence (mô tả chức năng, TDD…) — dán một hoặc nhiều link. Trang có subpage thì Claude đọc cả cây bên dưới; bỏ tick những subpage không liên quan."
        />
      </div>
  )
  if (bare) return inner
  return (
    <details className="mt-2 rounded-md border border-line px-3 py-2" open>
      <summary className="cursor-pointer text-[12.5px] text-ink-2">
        Ticket Jira · trang Confluence — để Claude đối chiếu code với yêu cầu{count ? ` · ${count}` : ' (không bắt buộc)'}
      </summary>
      <div className="mt-2">{inner}</div>
    </details>
  )
}

function NewDoc({ repos, templates, canRun }: { repos: RepoPreset[]; templates: DocTemplate[]; canRun: boolean }) {
  const router = useRouter()
  const [title, setTitle] = useState('')
  const [docRepos, setDocRepos] = useState<DocRepo[]>(repos[0] ? [{ repoId: repos[0].id, ref: '' }] : [])
  const [sources, setSources] = useState<SourceRow[]>([])
  const defaultTemplate = (rid: string) => templates.find((t) => t.repoIds.includes(rid))?.id ?? ''
  const fallback = defaultTemplate(docRepos[0]?.repoId ?? '')
  const [note, setNote] = useState('')
  const up = useDocUpload({
    canRun,
    onQueued: (id) => router.push(`/m/code-review/${id}`),
    templates,
    fallbackTemplate: fallback,
  })
  const missingRef = docRepos.some((r) => !r.ref.trim())

  const ready = up.ready && title.trim() && !missingRef && (up.count > 0 || sources.length > 0) && !sources.some((x) => !x.subpages)
  return (
    <div className="flex flex-col gap-4">
      <Step n={1} title="Hồ sơ & code để đối chiếu" hint="Claude đọc code của các repo / nhánh này để xem tài liệu có khớp với code không.">
        <input value={title} onChange={(e) => setTitle(e.target.value)} className={INPUT} placeholder="Tên hồ sơ — vd: TDD Payment v2" />
        <RepoRows repos={repos} value={docRepos} onChange={setDocRepos} />
      </Step>

      <Step n={2} title="Tài liệu cần review" hint="Trang Confluence và / hoặc file PDF / Markdown — cần ít nhất một.">
        <SourceRows value={sources} onChange={setSources} templates={templates} fallbackTemplate={fallback} />
        <div className="flex flex-col gap-1.5 border-t border-line pt-3">
          <div className="text-[12.5px] font-medium">File đính kèm</div>
          <p className="text-[12px] text-ink-3">
            Mỗi file chọn loại và <b>mẫu</b> nó phải theo (vd Mô tả chức năng: không mẫu · TDD iOS: mẫu iOS · TDD SDK: mẫu SDK). Mẫu được đoán sẵn theo tên.
            {templates.length === 0 && ' Chưa có mẫu nào — thêm ở Cấu hình → Mẫu tài liệu.'}
          </p>
          {up.picker}
        </div>
      </Step>

      <Step n={3} title="Ghi chú cho Claude" optional>
        <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} className={INPUT} placeholder="vd: chú ý phần migration dữ liệu" />
      </Step>

      <ActionBar>
        <span className="text-[12.5px] text-ink-2">
          {sources.length + up.count ? `${sources.length} trang Confluence · ${up.count} file` : 'Chưa có tài liệu nào'}
          {missingRef && ' · chọn nhánh cho từng repo'}
        </span>
        {up.msg && <span className="text-[12px] text-ink-2">{up.msg}</span>}
        {!canRun && <span className="text-[12px] text-crit">Claude CLI chưa sẵn sàng.</span>}
        <button
          type="button"
          className={BTN_LG_PRI + ' ml-auto'}
          disabled={!ready}
          onClick={() =>
            void up.submit({
              title,
              note,
              templateId: fallback,
              repos: JSON.stringify(docRepos),
              ...(sources.length ? { sources: JSON.stringify(sourcePayload(sources)) } : {}),
            })
          }
        >
          {up.busy ? (sources.length ? 'Đang kiểm tra link…' : 'Đang tải lên…') : 'Review tài liệu'}
        </button>
      </ActionBar>
    </div>
  )
}

/* ── config ─────────────────────────────────────────────────────────────── */

const blankRepo = (): RepoPreset => ({ id: '', name: '', localPath: '', workPaths: [], githubRepo: '', rules: '', refs: [] })

function Config({ repos, runner, onClaude }: { repos: RepoPreset[]; runner: RunnerView; onClaude: (c: ClaudeCheck) => void }) {
  const router = useRouter()
  const [list, setList] = useState<RepoPreset[]>(repos.length ? repos : [blankRepo()])
  const [r, setR] = useState(runner)
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const patch = (i: number, p: Partial<RepoPreset>) => setList((l) => l.map((x, j) => (j === i ? { ...x, ...p } : x)))

  return (
    <>
      <section id="cfg-repos" className={CARD + ' flex scroll-mt-4 flex-col gap-3'}>
        <header>
          <h2 className="text-[15px] font-semibold">Repo</h2>
          <p className="mt-0.5 text-[12px] text-ink-3">
            Mỗi repo trỏ tới một bản clone chỉ dùng để review: app <code className="font-mono">git fetch</code> vào đó và tạo worktree tạm cho từng vòng — không checkout gì trong clone.
            GitHub token dùng chung với Settings → GitHub token.
          </p>
        </header>
        {list.map((repo, i) => (
          <div key={i} className="overflow-hidden rounded-[10px] border border-line">
            <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface-2/50 px-3.5 py-2">
              <span className="text-[13.5px] font-semibold">{repo.name || 'Repo mới'}</span>
              {repo.forge === 'gitlab' ? repo.gitlabProject && <span className="font-mono text-[11.5px] text-ink-3">GitLab · {repo.gitlabProject}</span> : repo.githubRepo && <span className="font-mono text-[11.5px] text-ink-3">{repo.githubRepo}</span>}
              <button type="button" className={BTN_GHOST + ' ml-auto hover:!text-crit'} onClick={() => setList((l) => l.filter((_, j) => j !== i))}>
                Xoá repo
              </button>
            </div>
            <div className="grid gap-2.5 p-3.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_minmax(0,1.3fr)]">
              <label className="flex flex-col gap-1 text-[12px] text-ink-2">
                Tên
                <input value={repo.name} onChange={(e) => patch(i, { name: e.target.value })} className={INPUT} placeholder="vd: iOS app" />
              </label>
              <label className="flex flex-col gap-1 text-[12px] text-ink-2">
                Thư mục clone để review
                <input value={repo.localPath} onChange={(e) => patch(i, { localPath: e.target.value })} className={INPUT + ' font-mono'} placeholder="/Users/…/review/ios-app" />
              </label>
              <label className="flex flex-col gap-1 text-[12px] text-ink-2">
                GitHub (owner/repo)
                <input value={repo.githubRepo} onChange={(e) => patch(i, { githubRepo: e.target.value })} className={INPUT + ' font-mono'} placeholder="owner/repo" />
              </label>
              <label className="flex flex-col gap-1 text-[12px] text-ink-2">
                PR / MR ở đâu
                <select value={repo.forge ?? 'github'} onChange={(e) => patch(i, { forge: e.target.value === 'gitlab' ? 'gitlab' : undefined })} className={INPUT}>
                  <option value="github">GitHub (pull request)</option>
                  <option value="gitlab">GitLab (merge request)</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[12px] text-ink-2 sm:col-span-2">
                GitLab project (group/name)
                <input value={repo.gitlabProject ?? ''} onChange={(e) => patch(i, { gitlabProject: e.target.value })} className={INPUT + ' font-mono'} placeholder="group/subgroup/repo — máy chủ đặt ở Settings → GitLab" />
              </label>
              {/* Clone làm việc — nguồn của tự review phần chưa commit, chỉ bị
                  đọc. Hàng riêng: nó là đường dẫn thứ hai tới cùng một repo, để
                  cạnh ô clone review là chỗ dễ điền nhầm nhất. */}
              <label className="flex flex-col gap-1 text-[12px] text-ink-2 sm:col-span-3">
                <span>
                  Clone làm việc <span className="text-ink-3">· mỗi dòng một đường dẫn, không bắt buộc, chỉ dùng cho tự review phần chưa commit</span>
                </span>
                <textarea
                  value={repo.workPaths.join('\n')}
                  onChange={(e) => patch(i, { workPaths: e.target.value.split('\n').map((x) => x.trim()) })}
                  rows={2}
                  className={INPUT + ' font-mono'}
                  placeholder={'/Users/…/Repo/ios-app\n/Users/…/Repo/ios-app-2 — nhiều clone cùng một repo'}
                />
              </label>
              {/* Repo đối chiếu: review repo này thì Claude đọc kèm code của repo
                  kia ở một nhánh — vd Classic so với Lite. */}
              <div className="flex flex-col gap-1 text-[12px] text-ink-2 sm:col-span-3">
                <span>
                  Đối chiếu với repo khác{' '}
                  <span className="text-ink-3">· không bắt buộc — mỗi lần review code repo này, Claude đọc kèm code repo kia ở nhánh này để so cách làm</span>
                </span>
                {repo.refs.map((ref, k) => (
                  <div key={k} className="flex items-center gap-2">
                    <select
                      value={ref.repoId}
                      onChange={(e) => patch(i, { refs: repo.refs.map((x, j) => (j === k ? { ...x, repoId: e.target.value } : x)) })}
                      className={INPUT + ' w-auto'}
                    >
                      <option value="">— chọn repo —</option>
                      {list
                        .filter((o) => o.id && o.id !== repo.id)
                        .map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.name}
                          </option>
                        ))}
                    </select>
                    <input
                      value={ref.branch}
                      onChange={(e) => patch(i, { refs: repo.refs.map((x, j) => (j === k ? { ...x, branch: e.target.value } : x)) })}
                      className={INPUT + ' w-56 font-mono'}
                      placeholder="nhánh, vd ctalk/develop"
                    />
                    <button type="button" className="text-ink-3 hover:text-crit" onClick={() => patch(i, { refs: repo.refs.filter((_, j) => j !== k) })}>
                      ✕
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  className="self-start text-[12px] text-accent-ink hover:underline"
                  onClick={() => patch(i, { refs: [...repo.refs, { repoId: '', branch: '' }] })}
                >
                  + Repo đối chiếu
                </button>
              </div>
              <label className="flex flex-col gap-1 text-[12px] text-ink-2 sm:col-span-3">
                Checklist riêng của repo
                <textarea
                  value={repo.rules}
                  onChange={(e) => patch(i, { rules: e.target.value })}
                  rows={4}
                  className={INPUT}
                  placeholder={'vd:\n- UI chỉ cập nhật trên main thread\n- closure giữ self phải [weak self]\n- public API của SDK đổi thì phải ghi CHANGELOG'}
                />
              </label>
            </div>
          </div>
        ))}
        <div className="flex items-center gap-2">
          <button type="button" className={BTN} onClick={() => setList((l) => [...l, blankRepo()])}>
            + Thêm repo
          </button>
          <button
            type="button"
            className={BTN_PRI}
            disabled={busy}
            onClick={() =>
              start(async () => {
                const res = await saveReposAction(list)
                setMsg(res.message)
                if (res.ok) router.refresh()
              })
            }
          >
            Lưu repo
          </button>
          {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
        </div>
      </section>

      <section id="cfg-claude" className={CARD + ' flex scroll-mt-4 flex-col gap-3'}>
        <header>
          <h2 className="text-[15px] font-semibold">Cách chạy Claude</h2>
          <p className="mt-0.5 text-[12px] text-ink-3">Áp cho mọi vòng review và chat mới. Tài khoản Claude đổi ở chip trạng thái trên đầu trang.</p>
        </header>
        <div className="grid gap-2.5 sm:grid-cols-3">
          <label className="flex flex-col gap-1 text-[12px] text-ink-2">
            Số review chạy song song
            <input type="number" min={1} max={6} value={r.concurrency} onChange={(e) => setR({ ...r, concurrency: Number(e.target.value) })} className={INPUT} />
          </label>
          <label className="flex flex-col gap-1 text-[12px] text-ink-2">
            Model
            <input value={r.model} onChange={(e) => setR({ ...r, model: e.target.value })} className={INPUT + ' font-mono'} placeholder="trống = mặc định của CLI" />
          </label>
          <label className="flex flex-col gap-1 text-[12px] text-ink-2" title="--effort của Claude CLI cho mỗi vòng review: cao hơn = đọc và lần theo code kỹ hơn, lâu và tốn hơn">
            Độ kỹ khi review (effort)
            <select value={r.effort} onChange={(e) => setR({ ...r, effort: e.target.value })} className={INPUT + ' font-mono'}>
              <option value="">mặc định của CLI</option>
              <option value="low">low</option>
              <option value="medium">medium</option>
              <option value="high">high — khuyên dùng</option>
              <option value="xhigh">xhigh</option>
              <option value="max">max</option>
            </select>
          </label>
        </div>
        {/* Đường dẫn `claude` không đặt ở đây: nó ở Settings vì "Task mới" chạy
            cùng binary — hai ô cùng sửa một giá trị là hai chỗ để lệch. */}
        <p className="-mt-1 text-[11.5px] text-ink-3">
          Đường dẫn tới <code className="font-mono">claude</code> đặt ở <b>Settings</b>, dùng chung với Task mới.
        </p>
        <div className="grid gap-2.5 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-[12px] text-ink-2">
            Ngôn ngữ comment finding gửi lên PR
            <select value={r.commentLang} onChange={(e) => setR({ ...r, commentLang: e.target.value })} className={INPUT}>
              <option value="vi">Tiếng Việt</option>
              <option value="en">Tiếng Anh</option>
            </select>
            <span className="text-[11.5px] text-ink-3">Comment của finding và câu trả lời tiếp trên PR. Tiêu đề finding, nhận xét cho bạn vẫn tiếng Việt. Áp dụng từ vòng review / tin chat tiếp theo.</span>
          </label>
          <label className="flex flex-col gap-1 text-[12px] text-ink-2">
            Ngôn ngữ trả lời Copilot
            <select value={r.copilotLang} onChange={(e) => setR({ ...r, copilotLang: e.target.value })} className={INPUT}>
              <option value="vi">Tiếng Việt</option>
              <option value="en">Tiếng Anh</option>
            </select>
            <span className="text-[11.5px] text-ink-3">Câu trả lời Claude soạn sẵn cho từng thread của Copilot. Áp dụng từ lần kiểm tra Copilot tiếp theo.</span>
          </label>
        </div>
        <label className="flex flex-col gap-1 text-[12px] text-ink-2">
          Quy tắc chung cho mọi review
          <textarea value={r.globalRules} onChange={(e) => setR({ ...r, globalRules: e.target.value })} rows={3} className={INPUT} placeholder="Áp cho mọi repo, trước checklist riêng của từng repo." />
        </label>
        <div className="flex items-center gap-2">
          <button
            type="button"
            className={BTN_PRI}
            disabled={busy}
            onClick={() =>
              start(async () => {
                const res = await saveRunnerAction(r)
                setMsg(res.message)
                if (res.claude) onClaude(res.claude)
              })
            }
          >
            Lưu & kiểm tra CLI
          </button>
        </div>
      </section>
    </>
  )
}

/* ── linked PRs (SDK ↔ iOS) ─────────────────────────────────────────────── */

/**
 * Picks PRs in other repos to review alongside — e.g. the SDK PR an iOS PR
 * builds on. Claude reads their diff and code; findings stay on this PR.
 */
/**
 * Under a picked PR: the PR(s) in another repo it goes with (SDK ↔ iOS).
 * Open PRs there sharing a Jira ticket with this one are offered first;
 * any other is one pick away. Review still runs one item per PR.
 */
function PairPicker({
  pull,
  repos,
  repoId,
  others,
  value,
  onChange,
}: {
  pull: PullRow
  repos: RepoPreset[]
  repoId: string
  others: Array<PullRow & { repoId: string }>
  value: PrLink[]
  onChange: (v: PrLink[]) => void
}) {
  const [open, setOpen] = useState(false)
  const name = (id: string) => repos.find((r) => r.id === id)?.name ?? '?'
  const keys = detectJiraKeys({ branch: pull.headRef, title: pull.title })
  const has = (o: { repoId: string; number: number }) => value.some((v) => v.repoId === o.repoId && v.prNumber === o.number)
  const suggested = keys.length
    ? others.filter((o) => !has(o) && detectJiraKeys({ branch: o.headRef, title: o.title }).some((k) => keys.includes(k)))
    : []
  const toLink = (o: PullRow & { repoId: string }): PrLink => ({ repoId: o.repoId, prNumber: o.number, headRef: o.headRef, baseRef: o.baseRef, title: o.title, url: o.url })

  return (
    <div className="flex flex-wrap items-center gap-1.5 px-3 pb-2 pl-8 text-[12px]">
      <span className="text-ink-3">Cặp:</span>
      {value.length === 0 && !suggested.length && <span className="text-ink-3">chưa ghép</span>}
      {value.map((l, i) => (
        <span key={i} className="flex items-center gap-1 rounded-md border border-accent/40 bg-accent-soft px-2 py-0.5">
          <span className="font-medium">{linkLabel(l, name(l.repoId))}</span>
          <span className="max-w-[240px] truncate text-ink-3">{l.title}</span>
          <button type="button" className="text-ink-3 hover:text-crit" onClick={() => onChange(value.filter((_, j) => j !== i))}>
            ✕
          </button>
        </span>
      ))}
      {suggested.map((o) => (
        <button
          key={`${o.repoId}#${o.number}`}
          type="button"
          className="rounded-md border border-dashed border-line-strong px-2 py-0.5 text-ink-2 hover:border-accent hover:text-accent-ink"
          title={`Cùng ticket Jira — ${o.headRef}`}
          onClick={() => onChange([...value, toLink(o)])}
        >
          + {name(o.repoId)} #{o.number} <span className="text-ink-3">{o.title.slice(0, 50)}</span>
        </button>
      ))}
      <button type="button" className="text-ink-3 underline-offset-2 hover:text-ink hover:underline" onClick={() => setOpen((v) => !v)}>
        {open ? 'Đóng' : 'Chọn PR khác…'}
      </button>
      {open && (
        <div className="mt-1 w-full">
          <LinkPicker repos={repos} value={value} onChange={onChange} preferNot={repoId} hideChips />
        </div>
      )}
    </div>
  )
}

/** Under a link picker: review the linked PRs in the same go, not just read them. */
function TogetherToggle({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="mt-2 flex items-start gap-2 text-[12px] text-ink-2">
      <input type="checkbox" className="mt-0.5" checked={value} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <b className="font-medium text-ink">Review luôn PR liên kết cùng lượt</b> — mỗi PR một vòng chạy song song, bên nào cũng đọc diff + code bên kia; comment gắn đúng vào PR của nó. Bỏ chọn nếu chỉ muốn đọc PR kia làm ngữ cảnh.
      </span>
    </label>
  )
}

export function LinkPicker({
  repos,
  value,
  onChange,
  preferNot,
  allowLocal = false,
  hideChips = false,
}: {
  repos: RepoPreset[]
  value: PrLink[]
  onChange: (links: PrLink[]) => void
  /** The repo being reviewed — offered last, since the pair is usually cross-repo. */
  preferNot?: string
  /**
   * Cho phép liên kết **việc chưa commit** ở clone làm việc của repo kia.
   *
   * Chỉ bật cho tự review: sửa một API trong SDK rồi sửa chỗ gọi bên iOS, cả
   * hai đều chưa push — link theo PR không chạm tới được trạng thái đó.
   */
  allowLocal?: boolean
  /** The caller shows the chosen links itself. */
  hideChips?: boolean
}) {
  const ordered = [...repos].sort((a, b) => Number(a.id === preferNot) - Number(b.id === preferNot))
  const [repoId, setRepoId] = useState(ordered[0]?.id ?? '')
  const repo = repos.find((r) => r.id === repoId)
  const [pulls, setPulls] = useState<PullRow[]>([])
  /** Cả PR đã đóng / đã merge — làm bối cảnh cũng được, vd PR SDK đã vào develop. */
  const [closed, setClosed] = useState(false)
  const [pick, setPick] = useState('')
  const [head, setHead] = useState('')
  const [base, setBase] = useState('')
  const [msg, setMsg] = useState('')
  const [work, setWork] = useState('')
  const [dirty, setDirty] = useState<number | null>(null)

  useEffect(() => {
    if (!allowLocal) return
    const dir = repo?.workPaths[0] ?? ''
    setWork(dir)
    setDirty(null)
    if (!dir) return
    void listWorkAction(repo!.id, dir).then((r) => setDirty(r.ok ? r.dirty : 0))
  }, [allowLocal, repo])

  useEffect(() => {
    setPulls([])
    setPick('')
    if (!repo || !repoWeb(repo)) return
    void Promise.all([listPullsAction(repo.id), closed ? listPullsAction(repo.id, 'closed') : null]).then(([o, c]) => {
      setPulls([...o.pulls, ...(c?.pulls ?? [])])
      setMsg(!o.ok ? o.message : c && !c.ok ? c.message : '')
    })
  }, [repo?.id, repo?.web, repo?.githubRepo, closed])

  const name = (id: string) => repos.find((r) => r.id === id)?.name ?? '?'
  const add = (l: PrLink) => {
    const same = (v: PrLink) =>
      v.repoId === l.repoId &&
      (l.workPath ? v.workPath === l.workPath : l.prNumber ? v.prNumber === l.prNumber : v.headRef === l.headRef)
    if (value.some(same)) return
    onChange([...value, l])
    setPick('')
    setHead('')
    setBase('')
  }

  return (
    <div>
      {value.length > 0 && !hideChips && (
        <ul className="mb-2 flex flex-wrap gap-1.5">
          {value.map((l, i) => (
            <li key={i} className="flex items-center gap-1.5 rounded-md border border-line bg-surface-2 px-2 py-0.5 text-[12px]">
              <span className="font-medium">{linkLabel(l, name(l.repoId))}</span>
              <span className="max-w-[260px] truncate text-ink-3">{l.title}</span>
              <button type="button" className="text-ink-3 hover:text-crit" onClick={() => onChange(value.filter((_, j) => j !== i))}>
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <select value={repoId} onChange={(e) => setRepoId(e.target.value)} className={INPUT + ' w-auto'}>
          {ordered.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
              {r.id === preferNot ? ' (cùng repo)' : ''}
            </option>
          ))}
        </select>
        {/* Việc chưa commit đứng trước PR: khi đang sửa hai repo cùng lúc thì
            đây mới là thứ cần nối, và PR của repo kia thường còn chưa tồn tại. */}
        {allowLocal && repo && repo.workPaths.length > 0 && (
          <>
            {repo.workPaths.length > 1 && (
              <select
                value={work}
                onChange={(e) => {
                  setWork(e.target.value)
                  setDirty(null)
                  void listWorkAction(repo.id, e.target.value).then((r) => setDirty(r.ok ? r.dirty : 0))
                }}
                className={INPUT + ' w-auto max-w-[280px] font-mono text-[12px]'}
              >
                {repo.workPaths.map((w) => (
                  <option key={w} value={w}>
                    {w}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              className={BTN}
              disabled={!work || dirty === 0}
              title={
                dirty === 0
                  ? `${repo.name} không có thay đổi nào chưa commit`
                  : 'Soi kèm việc chưa commit ở repo này'
              }
              onClick={() =>
                add({
                  repoId,
                  prNumber: null,
                  // Hai sha do server chụp lúc xếp hàng; ở đây chỉ đánh dấu
                  // "lấy dưới máy" và nói clone nào.
                  headRef: '',
                  baseRef: '',
                  title: `${repo.name} · việc chưa commit`,
                  url: '',
                  workPath: work,
                })
              }
            >
              + Việc chưa commit
              {dirty === null ? '' : dirty > 0 ? ` (${dirty} file)` : ' (không có)'}
            </button>
          </>
        )}
        {(repo ? repoWeb(repo) : '') ? (
          <>
            <select value={pick} onChange={(e) => setPick(e.target.value)} className={INPUT + ' w-auto max-w-[420px]'}>
              <option value="">{closed ? '— Chọn PR —' : '— Chọn PR đang mở —'}</option>
              <optgroup label="Đang mở">
                {pulls
                  .filter((p) => !p.closedAs)
                  .map((p) => (
                    <option key={p.number} value={p.number}>
                      #{p.number} {p.title.slice(0, 70)}
                    </option>
                  ))}
              </optgroup>
              {closed && (
                <optgroup label="Đã đóng / đã merge">
                  {pulls
                    .filter((p) => p.closedAs)
                    .map((p) => (
                      <option key={p.number} value={p.number}>
                        #{p.number} {p.title.slice(0, 64)} · {p.closedAs === 'merged' ? 'đã merge' : 'đã đóng'}
                      </option>
                    ))}
                </optgroup>
              )}
            </select>
            <label className="flex items-center gap-1 text-[12px] text-ink-2">
              <input type="checkbox" checked={closed} onChange={(e) => setClosed(e.target.checked)} />
              Cả PR đã đóng
            </label>
            <button
              type="button"
              className={BTN}
              disabled={!pick}
              onClick={() => {
                const p = pulls.find((x) => String(x.number) === pick)
                if (p)
                  add({
                    repoId,
                    prNumber: p.number,
                    headRef: p.headRef,
                    baseRef: p.baseRef,
                    title: p.closedAs ? `${p.title} (${p.closedAs === 'merged' ? 'đã merge' : 'đã đóng'})` : p.title,
                    url: p.url,
                    ...(p.baseSha ? { baseSha: p.baseSha } : {}),
                  })
              }}
            >
              + Liên kết
            </button>
          </>
        ) : (
          <>
            <input value={head} onChange={(e) => setHead(e.target.value)} className={INPUT + ' w-40'} placeholder="nhánh nguồn" />
            <input value={base} onChange={(e) => setBase(e.target.value)} className={INPUT + ' w-32'} placeholder="nhánh đích" />
            <button
              type="button"
              className={BTN}
              disabled={!head.trim() || !base.trim()}
              onClick={() => add({ repoId, prNumber: null, headRef: head.trim(), baseRef: base.trim(), title: `${head.trim()} → ${base.trim()}`, url: '' })}
            >
              + Liên kết
            </button>
          </>
        )}
        {msg && <span className="text-[12px] text-crit">{msg}</span>}
      </div>
    </div>
  )
}

/* ── document templates ─────────────────────────────────────────────────── */

const blankTemplate = (): DocTemplate => ({ id: '', name: '', note: '', files: [], repoIds: [] })

/**
 * What a TDD iOS / TDD SDK is supposed to look like. A doc review held to one
 * checks the document against its files and checklist.
 */
function TemplatesManager({ templates, repos }: { templates: DocTemplate[]; repos: RepoPreset[] }) {
  const router = useRouter()
  const [list, setList] = useState<DocTemplate[]>(templates.length ? templates : [blankTemplate()])
  const [msg, setMsg] = useState('')
  const [uploading, setUploading] = useState<number | null>(null)
  const [busy, start] = useTransition()
  const patch = (i: number, p: Partial<DocTemplate>) => setList((l) => l.map((x, j) => (j === i ? { ...x, ...p } : x)))

  const upload = async (i: number, files: File[]) => {
    if (!files.length) return
    setUploading(i)
    setMsg('')
    try {
      const form = new FormData()
      form.set('kind', 'template')
      for (const f of files) {
        form.append('files', f)
        form.append('roles', 'other')
      }
      const res = await fetch('/api/code-review/upload', { method: 'POST', body: form })
      const body = (await res.json()) as { ok: boolean; message: string; docs?: DocFile[] }
      if (body.ok && body.docs) setList((l) => l.map((x, j) => (j === i ? { ...x, files: [...x.files, ...body.docs!] } : x)))
      else setMsg(body.message)
    } catch (err) {
      setMsg((err as Error).message)
    } finally {
      setUploading(null)
    }
  }

  return (
    <div className={CARD}>
      <h2 className="text-[15px] font-semibold">Mẫu tài liệu</h2>
      <p className="mb-3 mt-0.5 text-[12px] text-ink-3">
        Mẫu TDD iOS / TDD SDK… mà tài liệu phải theo. Khi review tài liệu và chọn mẫu, Claude đọc mẫu trước rồi kiểm tra tài liệu có đủ mục, đúng cấu trúc, mục nào để trống hay chung chung. Nhận PDF, Markdown (.md) hoặc .txt.
      </p>
      <div className="flex flex-col gap-3">
        {list.map((t, i) => (
          <div key={i} className="rounded-md border border-line p-3">
            <input value={t.name} onChange={(e) => patch(i, { name: e.target.value })} className={INPUT} placeholder="Tên mẫu — vd: TDD iOS" />
            <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px] text-ink-2">
              <span>Mặc định cho repo:</span>
              {repos.map((r) => (
                <label key={r.id} className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={t.repoIds.includes(r.id)}
                    onChange={(e) =>
                      patch(i, { repoIds: e.target.checked ? [...t.repoIds, r.id] : t.repoIds.filter((x) => x !== r.id) })
                    }
                  />
                  {r.name}
                </label>
              ))}
            </div>
            <div className="mt-2">
              {t.files.length > 0 && (
                <ul className="mb-1.5 flex flex-col gap-1">
                  {t.files.map((f, k) => (
                    <li key={k} className="flex items-center gap-2 text-[12.5px]">
                      <span className="truncate">{f.name}</span>
                      <button
                        type="button"
                        className="text-ink-3 hover:text-crit"
                        onClick={() => patch(i, { files: t.files.filter((_, x) => x !== k) })}
                      >
                        ✕
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <DropZone
                extensions={['.pdf', '.md', '.markdown', '.txt']}
                disabled={uploading !== null}
                onFiles={(files) => void upload(i, files)}
              />
              {uploading === i && <span className="ml-2 text-[12px] text-ink-3">Đang tải lên…</span>}
            </div>
            <textarea
              value={t.note}
              onChange={(e) => patch(i, { note: e.target.value })}
              rows={4}
              className={INPUT + ' mt-2'}
              placeholder={'Checklist bắt buộc (không bắt buộc nếu file mẫu đã đủ) — vd:\n- Phải có sequence diagram cho luồng chính\n- Bảng API: endpoint, request, response, mã lỗi\n- Mục Error handling & Test plan không được để trống'}
            />
            <button type="button" className="mt-1.5 text-[12px] text-ink-3 hover:text-crit" onClick={() => setList((l) => l.filter((_, j) => j !== i))}>
              Xoá mẫu này
            </button>
          </div>
        ))}
      </div>
      <div className="mt-3 flex items-center gap-2">
        <button type="button" className={BTN} onClick={() => setList((l) => [...l, blankTemplate()])}>
          + Thêm mẫu
        </button>
        <button
          type="button"
          className={BTN_PRI}
          disabled={busy || uploading !== null}
          onClick={() =>
            start(async () => {
              const r = await saveTemplatesAction(list)
              setMsg(r.message)
              if (r.ok) router.refresh()
            })
          }
        >
          Lưu mẫu
        </button>
        {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
      </div>
    </div>
  )
}
