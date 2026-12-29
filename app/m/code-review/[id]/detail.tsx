'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react'

import type { ClaudeCheck } from '@/lib/modules/code-review/claude'
import type { ConfluenceAccess } from '@/lib/modules/code-review/confluence'
import type { GithubAccess } from '@/lib/modules/code-review/github'
import {
  DOC_CATEGORIES,
  DOC_CATEGORY_LABEL,
  DOC_ROLE_LABEL,
  type DocCategory,
  type FindingView,
  type ItemView,
  LIVE_STATES,
  type Addressee,
  type DocTemplate,
  HONORIFICS,
  HONORIFIC_LABEL,
  type Honorific,
  type PrLink,
  type RepoPreset,
  addressOf,
  cleanHandle,
  linkLabel,
  validHandle,
  type RoundView,
  ROUND_LABEL,
  SEVERITIES,
  SEVERITY_LABEL,
  type Severity,
  VERDICT_LABEL,
  allClipboard,
  blobUrl,
  confluencePages,
  detectJiraKeys,
  isFetched,
  jiraTickets,
  OWN_CATEGORY,
  isCode,
  type DocFile,
  findingClipboard,
  shortSha,
  where,
  copilotCommentId,
  isCopilot,
  latestCopilotVerdicts,
  isGitlabWeb,
  repoWeb,
  webBase,
} from '@/lib/modules/code-review/model'

import {
  type ItemDetail,
  cancelRoundAction,
  itemDetailAction,
  patchFindingAction,
  reReviewAction,
  setAddresseeAction,
  setDocReposAction,
  setJiraAction,
  reviewTogetherAction,
  setLinksAction,
  setSourcesAction,
  setTemplateAction,
  updateSummaryAction,
} from '../actions'
import { ContextPicker, type DocRepo, LinkPicker, type PrContext, RepoRows, type SourceRow, SourceRows, contextReady, sourcePayload, useAttachments, useDocUpload } from '../review'
import { MoveLink, MovePrBar, SelfReviewBar } from './move'
import { CfAccessNote, CfProvider, FindingConfluence, SendAllConfluence } from './confluence'
import { AskClaude, type ChatHandle, ChatPanel, ChatShortcut, useRoundChat } from './chat'
import { Debate } from './debate'
import { FixerBar } from './fixer'
import { CarryoverCard } from './carryover'
import { SettledSummary } from './settled'
import { CommitsTab } from './commits'
import { CodeTab } from './diff'
import { LessonSaver, LessonsProvider } from './lesson'
import { AccessNote, CopilotCheckContext, CopilotReply, CopilotSyncPanel, DiscussionPanel, FindingGithub, GhProvider, ReplyWithBody, SubmitReview, useGh, usePostedHere } from './github'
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
  CopyButton,
  INPUT,
  Icon,
  Markdown,
  PageTabs,
  RoundPill,
  SLABEL,
  SevShape,
  SeverityPill,
  StatusPill,
  VerdictPill,
  Ago,
  Elapsed,
} from '../ui'

type Tab = 'review' | 'tests' | 'copilot' | 'code' | 'commits' | 'discussion'
/** The settings edited in a full-width card above the content; the rail only shows them. */
type Edit = 'context' | 'links' | 'move' | 'sources' | null
/** The parts of a finished round, each a tab. */
type Section = 'findings' | 'tests' | 'copilot'
const SECTION: Partial<Record<Tab, Section>> = { review: 'findings', tests: 'tests', copilot: 'copilot' }

const scrollToId = (id: string) => setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60)

export function ReviewDetail({
  item,
  repoName,
  githubRepo,
  claude: initialClaude,
  initialTab,
  access,
  repos,
  linkedItems,
  addressee,
  templates,
  cfAccess,
}: {
  item: ItemView
  repoName: string
  githubRepo: string
  claude: ClaudeCheck
  initialTab: Tab
  access: GithubAccess
  /** Doc reviews on Confluence: whether the account may comment on the pages. */
  cfAccess: ConfluenceAccess
  repos: RepoPreset[]
  /** `${repoId}#${prNumber}` → id of the item tracking that linked PR here. */
  linkedItems: Record<string, number>
  /** Resolved: set on the item, remembered for the author, or the default. */
  addressee: Addressee | null
  templates: DocTemplate[]
}) {
  const [claude, setClaude] = useState(initialClaude)
  const onGithub = item.kind === 'pr' && Boolean(item.prNumber) && Boolean(githubRepo)
  const [tab, setTab] = useState<Tab>(initialTab)
  const [detail, setDetail] = useState<ItemDetail>({ rounds: [], findings: {}, log: [], logRoundId: null })
  const [selected, setSelected] = useState<number | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [edit, setEdit] = useState<Edit>(null)
  const [showNext, setShowNext] = useState(false)
  const [showLog, setShowLog] = useState(false)
  /** The info drawer: Claude's summary, the round's facts, the item's settings — out of the way until asked for. */
  const [showInfo, setShowInfo] = useState(false)
  useEffect(() => {
    if (!showInfo) return
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setShowInfo(false)
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [showInfo])
  const openEdit = (e: Exclude<Edit, null>) => {
    setEdit(e)
    setShowInfo(false)
    scrollToId('editor')
  }
  /** A question asked from the Discussion tab, waiting for the review tab's chat. */
  const [pendingAsk, setPendingAsk] = useState<{ roundId: number; text: string } | null>(null)

  const rounds = detail.rounds
  const current = rounds.find((r) => r.id === selected) ?? rounds.at(-1) ?? null
  const latest = rounds.at(-1) ?? null
  const live = latest ? LIVE_STATES.includes(latest.state) : false
  const findingsNow = current ? (detail.findings[current.id] ?? []) : []
  const openNow = findingsNow.filter((f) => f.status !== 'fixed' && f.status !== 'dismissed').length
  // The Discussion tab has no chat of its own: a question goes to the last finished round's.
  const chatRound = [...rounds].reverse().find((r) => r.state === 'done') ?? null
  // Copilot checks run in that round's chat; polled only while the tab is open.
  const discussionChat = useRoundChat(chatRound?.id ?? 0, Boolean(chatRound) && tab === 'discussion')
  const askFromDiscussion = chatRound
    ? (text: string) => {
        setPendingAsk({ roundId: chatRound.id, text })
        setSelected(chatRound.id)
        setTab('review')
      }
    : null

  const tabs: { id: Tab; label: React.ReactNode; count?: React.ReactNode; hidden?: boolean }[] = [
    { id: 'review', label: item.kind === 'doc' ? 'Vấn đề trong tài liệu' : 'Vấn đề', count: current?.state === 'done' ? openNow : '' },
    { id: 'tests', label: 'Gợi ý test', count: current?.testPlan.length || '', hidden: !isCode(item.kind) || !current?.testPlan.length },
    // GitLab: no Copilot.
    { id: 'copilot', label: 'Copilot', hidden: !onGithub || !access.read || isGitlabWeb(githubRepo) },
    { id: 'code', label: 'Thay đổi code', hidden: !isCode(item.kind) },
    { id: 'commits', label: 'Commit', hidden: item.kind !== 'pr' || !githubRepo },
    { id: 'discussion', label: <DiscussionLabel />, hidden: !onGithub || !access.read },
  ]
  const shownTab = tabs.find((t) => t.id === tab && !t.hidden) ? tab : 'review'
  const section = SECTION[shownTab]

  const refresh = useCallback(
    async (roundId?: number) => {
      const d = await itemDetailAction(item.id, roundId)
      setDetail(d)
      setLoaded(true)
    },
    [item.id],
  )

  useEffect(() => {
    void refresh(selected ?? undefined)
  }, [refresh, selected])

  useEffect(() => {
    if (!live) return
    const t = setTimeout(() => void refresh(selected ?? undefined), 2500)
    return () => clearTimeout(t)
  }, [live, detail, refresh, selected])

  // A new round appearing (Review tiếp) should take the screen.
  const roundCount = rounds.length
  useEffect(() => setSelected(null), [roundCount])

  const goTo = (id: string) => {
    if (!section) setTab('review')
    scrollToId(id)
  }
  const nextLabel = live ? 'Đang chạy…' : !latest ? 'Review' : latest.state === 'done' ? 'Review tiếp' : 'Chạy lại'

  return (
    <GhProvider itemId={item.id} prNumber={item.prNumber} self={item.selfReview} onGithub={onGithub} host={isGitlabWeb(githubRepo) ? 'GitLab' : 'GitHub'} initialAccess={access}>
    <LessonsProvider repoId={item.kind === 'pr' ? item.repoId : ''} itemId={item.id}>
    <CfProvider itemId={item.id} enabled={item.kind === 'doc' && item.sources.length > 0} initialAccess={cfAccess}>
      <header className="sticky top-0 z-20 mb-5 border-b border-line bg-ground pt-2">
        <Link href="/m/code-review" className={BACK_BTN}>
          <Icon name="back" size={14} /> Danh sách review
        </Link>
        <div className="mt-1.5 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-[1_1_520px]">
            <h1 className="text-[20px] font-semibold leading-snug tracking-tight">
              {item.prNumber ? <span className="font-medium text-ink-3">#{item.prNumber} </span> : null}
              {item.title}
            </h1>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] text-ink-2">
              {current && <VerdictPill round={current} />}
              {item.selfReview && <span className="rounded-[5px] bg-accent-soft px-2 py-[2px] font-medium text-accent-ink">Tự review</span>}
              {repoName && <span className="rounded-[5px] bg-surface-2 px-2 py-[2px]">{repoName}</span>}
              {item.kind === 'pr' ? (
                <span className="font-mono text-[11.5px]">
                  {item.headRef} → {item.baseRef}
                </span>
              ) : item.kind === 'self' ? (
                <span className="font-mono text-[11.5px]">{item.headBranch || item.baseRef} · phần chưa commit</span>
              ) : (
                item.headRef && (
                  <span className="font-mono text-[11.5px]">
                    đối chiếu {item.headRef}
                    {item.links.map((l) => (
                      <span key={`${l.repoId}:${l.headRef}`}>
                        {' '}
                        · {repos.find((r) => r.id === l.repoId)?.name ?? '?'} {l.headRef}
                      </span>
                    ))}
                  </span>
                )
              )}
              {item.author && <span>@{item.author}</span>}
              {item.url && (
                <a href={item.url} target="_blank" rel="noreferrer" className="text-accent-ink hover:underline">
                  {item.kind === 'doc' ? 'Confluence ↗' : isGitlabWeb(githubRepo) ? 'GitLab ↗' : 'GitHub ↗'}
                </a>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {rounds.length > 1 && (
              <select
                aria-label="Chọn vòng review"
                value={current?.id ?? ''}
                onChange={(e) => setSelected(Number(e.target.value))}
                className="h-[34px] rounded-md border border-line-strong bg-surface px-2.5 text-[12.5px]"
              >
                {rounds.map((r) => (
                  <option key={r.id} value={r.id}>
                    Vòng {r.round} / {rounds.length} · {r.state === 'done' && r.verdict ? VERDICT_LABEL[r.verdict] : ROUND_LABEL[r.state]}
                  </option>
                ))}
              </select>
            )}
            <button type="button" className={BTN_LG} aria-expanded={showInfo} onClick={() => setShowInfo(true)} title="Nhận xét của Claude, thông tin vòng review, xưng hô, ticket, PR liên kết">
              <Icon name="info" />
              Thông tin
            </button>
            {chatRound && claude.ok && (
              <button type="button" className={BTN_LG} onClick={() => goTo('chat')}>
                Hỏi Claude
              </button>
            )}
            {onGithub && !item.selfReview && access.write && latest?.state === 'done' && (
              <button type="button" className={BTN_LG} onClick={() => goTo('submit-review')}>
                Gửi review lên {isGitlabWeb(githubRepo) ? 'GitLab' : 'GitHub'}
              </button>
            )}
            <button
              type="button"
              className={showNext ? BTN_LG : BTN_LG_PRI}
              disabled={!loaded || live || !claude.ok}
              onClick={() => setShowNext((v) => !v)}
            >
              {showNext ? 'Đóng' : nextLabel}
            </button>
          </div>
        </div>
        <div className="mt-2">
          <PageTabs tabs={tabs} value={shownTab} onChange={setTab} />
        </div>
      </header>

      <ClaudeBanner check={claude} onChange={setClaude} />

      {showNext && loaded && !live && (
        <div className="mb-4">
          <NextRound
            item={item}
            latest={latest}
            canRun={claude.ok}
            templates={templates}
            onQueued={() => {
              setShowNext(false)
              void refresh()
            }}
          />
        </div>
      )}

      <div className="flex flex-wrap items-start gap-5">
        <main className="flex min-w-0 flex-[999_1_640px] flex-col gap-3">
          {edit && (
            <div id="editor" className="scroll-mt-48">
            <EditorCard edit={edit} onClose={() => setEdit(null)}>
              {edit === 'context' && <PrContextEditor item={item} onDone={() => setEdit(null)} />}
              {edit === 'links' && <LinksEditor item={item} repos={repos} onDone={() => setEdit(null)} />}
              {edit === 'sources' && <DocSourcesEditor item={item} repos={repos} templates={templates} onDone={() => setEdit(null)} />}
              {edit === 'move' && <MovePrBar item={item} live={live} hasGithub={Boolean(githubRepo)} onDone={() => setEdit(null)} />}
            </EditorCard>
            </div>
          )}

          {shownTab === 'discussion' ? (
            <AskClaude.Provider value={askFromDiscussion}>
              <CopilotCheckContext.Provider value={chatRound ? { roundId: chatRound.id, chat: discussionChat, onApplied: () => void refresh(selected ?? undefined) } : null}>
                <DiscussionPanel />
              </CopilotCheckContext.Provider>
            </AskClaude.Provider>
          ) : shownTab === 'commits' ? (
            <CommitsTab itemId={item.id} rounds={rounds} roundsLoaded={loaded} onReview={() => setTab('review')} />
          ) : !loaded ? (
            <div className={CARD + ' text-[12.5px] text-ink-3'}>Đang tải…</div>
          ) : !current ? (
            <div className={CARD + ' text-[12.5px] text-ink-2'}>Chưa có vòng review nào.</div>
          ) : shownTab === 'code' ? (
            <CodeTab
              key={current.id}
              item={item}
              round={current}
              findings={findingsNow}
              githubRepo={githubRepo}
              canRun={claude.ok}
              addressee={addressee}
              onChanged={() => refresh(current.id)}
              renderFinding={(f, onAsk) => (
                <FindingCard
                  f={f}
                  kind="pr"
                  docs={current.docs}
                  link={blobUrl(githubRepo, current.headSha, f)}
                  compact
                  onPatch={(p) => void patchFindingAction(f.id, { body: p.body, status: p.status }).then(() => refresh(current.id))}
                  onPosted={() => refresh(current.id)}
                  onAsk={onAsk}
                />
              )}
            />
          ) : (
            <RoundPanel
              key={current.id}
              item={item}
              round={current}
              section={section ?? 'findings'}
              isLatest={current.id === latest?.id}
              findings={findingsNow}
              log={detail.logRoundId === current.id ? detail.log : []}
              showLog={showLog}
              githubRepo={githubRepo}
              canRun={claude.ok}
              addressee={addressee}
              pendingAsk={pendingAsk?.roundId === current.id ? pendingAsk.text : null}
              onPendingAsked={() => setPendingAsk(null)}
              onChanged={() => refresh(current.id)}
            />
          )}
        </main>
      </div>

      {showInfo && (
        <div className="fixed inset-0 z-40 flex justify-end">
          <button type="button" aria-label="Đóng thông tin" className="absolute inset-0 bg-black/40" onClick={() => setShowInfo(false)} />
          <aside
            role="dialog"
            aria-label="Thông tin hồ sơ"
            className="relative flex h-full w-[400px] max-w-[92vw] flex-col gap-3 overflow-y-auto border-l border-line-strong bg-ground p-4 shadow-2xl"
          >
            <div className="flex items-center gap-2">
              <h2 className="text-[15px] font-semibold">Thông tin hồ sơ</h2>
              <button type="button" className={BTN_GHOST + ' ml-auto'} onClick={() => setShowInfo(false)}>
                Đóng ✕
              </button>
            </div>
            {current?.summary.trim() && <SummaryCard text={current.summary} />}
            {current && (
              <RoundInfo
                item={item}
                round={current}
                templates={templates}
                showLog={showLog}
                onLog={() => {
                  setShowLog((v) => !v)
                  setShowInfo(false)
                  if (!section) setTab('review')
                }}
                onChanged={() => refresh(current.id)}
              />
            )}
            {item.kind === 'doc' && current && (item.repoId || current.links.length > 0) && <CodeChecked item={item} round={current} repos={repos} />}
            <div className={CARD + ' flex flex-col gap-3.5 !px-4 !py-3.5'}>
              <h2 className={SLABEL}>Cài đặt hồ sơ</h2>
              {item.kind === 'pr' && <SelfReviewBar item={item} />}
              {item.kind === 'pr' && !item.selfReview && <AddresseeBar item={item} addressee={addressee} />}
              {isCode(item.kind) && <PrContextBar item={item} onEdit={() => openEdit('context')} />}
              {isCode(item.kind) && <LinksBar item={item} repos={repos} linkedItems={linkedItems} onEdit={() => openEdit('links')} />}
              {item.kind === 'doc' && <TemplateBar item={item} templates={templates} />}
              {item.kind === 'doc' && <DocSourcesBar item={item} onEdit={() => openEdit('sources')} />}
              {item.kind === 'pr' && <MoveLink item={item} hasGithub={Boolean(githubRepo)} onOpen={() => openEdit('move')} />}
            </div>
            <div className="self-start">
              <ClaudeChip check={claude} onChange={setClaude} />
            </div>
          </aside>
        </div>
      )}
    </CfProvider>
    </LessonsProvider>
    </GhProvider>
  )
}

const EDIT_TITLE: Record<Exclude<Edit, null>, string> = {
  context: 'Ticket Jira & trang Confluence để đối chiếu',
  links: 'PR liên kết ở repo khác',
  sources: 'Trang Confluence & repo đối chiếu',
  move: 'Chuyển / gắn hồ sơ sang PR khác',
}

function EditorCard({ edit, onClose, children }: { edit: Exclude<Edit, null>; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className={CARD + ' flex flex-col gap-3 border-accent'}>
      <div className="flex items-center gap-2">
        <h2 className="text-[13.5px] font-semibold">{EDIT_TITLE[edit]}</h2>
        <span className="text-[12px] text-ink-3">áp dụng từ vòng review tiếp theo</span>
        <button type="button" className={BTN_GHOST + ' ml-auto'} onClick={onClose}>
          Đóng
        </button>
      </div>
      {children}
    </div>
  )
}

/** Claude's read of the round, for the reviewer only: never posted. Clamped until asked. */
function SummaryCard({ text }: { text: string }) {
  const [full, setFull] = useState(false)
  const long = text.length > 360
  return (
    <section className={CARD + ' flex flex-col gap-2 !px-4 !py-3.5'}>
      <h2 className={SLABEL}>Nhận xét của Claude · chỉ bạn xem</h2>
      <p className={'whitespace-pre-wrap text-[12.5px] leading-relaxed text-ink-2 ' + (full || !long ? '' : 'line-clamp-6')}>{text}</p>
      {long && (
        <button type="button" className="self-start text-[12.5px] text-accent-ink hover:underline" onClick={() => setFull((v) => !v)}>
          {full ? 'Thu gọn' : 'Xem đầy đủ'}
        </button>
      )}
    </section>
  )
}

/** One rail row: a muted label over its value. */
function InfoRow({ label, action, children }: { label: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1 text-[12.5px]">
      <div className="flex items-center gap-2 text-[11.5px] text-ink-3">
        <span>{label}</span>
        {action && <span className="ml-auto">{action}</span>}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  )
}

const LINK_BTN = 'text-[11.5px] text-ink-3 underline-offset-2 hover:text-ink hover:underline disabled:opacity-50'

/**
 * What a doc review reads: the pasted Confluence pages (fetched afresh every
 * round) and the repos it is checked against. Changes apply from the next round.
 */
function DocSourcesBar({ item, onEdit }: { item: ItemView; onEdit: () => void }) {
  return (
    <InfoRow
      label="Trang Confluence"
      action={
        <button type="button" className={LINK_BTN} onClick={onEdit}>
          sửa
        </button>
      }
    >
      {item.sources.length > 0 ? (
        <ul className="flex flex-col gap-0.5">
          {item.sources.map((s) => (
            <li key={s.pageId} className="truncate">
              <a href={s.url} target="_blank" rel="noreferrer" className="text-accent-ink hover:underline" title={s.title}>
                {s.title}
              </a>
              {s.children && <span className="text-ink-3"> (+ subpage)</span>}
            </li>
          ))}
        </ul>
      ) : (
        <span className="text-ink-3">chưa có</span>
      )}
    </InfoRow>
  )
}

function DocSourcesEditor({ item, repos, templates, onDone }: { item: ItemView; repos: RepoPreset[]; templates: DocTemplate[]; onDone: () => void }) {
  const router = useRouter()
  const [docRepos, setDocRepos] = useState<DocRepo[]>(() =>
    // Mang cả `workPath` về: hồ sơ đối chiếu một nhánh chưa push thì mở ra sửa
    // mà đánh rơi nó là lần chạy sau đi tìm `origin/<nhánh>` không có.
    item.repoId
      ? [
          { repoId: item.repoId, ref: item.headRef, workPath: item.workPath },
          ...item.links.map((l) => ({ repoId: l.repoId, ref: l.headRef, workPath: l.workPath ?? '' })),
        ]
      : [],
  )
  const [sources, setSources] = useState(() => savedSources(item))
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  return (
    <div className="flex flex-col gap-3 text-[12px]">
      <SourceRows value={sources} onChange={setSources} templates={templates} fallbackTemplate={item.templateId} />
      <RepoRows repos={repos} value={docRepos} onChange={setDocRepos} />
      <div className="flex items-center gap-2">
        <button
          type="button"
          className={BTN_PRI}
          disabled={busy || docRepos.some((r) => !r.ref.trim())}
          onClick={() =>
            start(async () => {
              const a = await setSourcesAction(item.id, sourcePayload(sources))
              const b = a.ok ? await setDocReposAction(item.id, docRepos) : a
              setMsg(a.ok && b.ok ? `${a.message} ${b.message}` : b.message)
              if (a.ok && b.ok) {
                onDone()
                router.refresh()
              }
            })
          }
        >
          {busy ? 'Đang kiểm tra link…' : 'Lưu'}
        </button>
        {msg && <span className="text-ink-2">{msg}</span>}
      </div>
    </div>
  )
}

const savedSources = (item: ItemView): SourceRow[] =>
  item.sources.map((s) => ({ url: s.url, children: s.children, role: s.role, templateId: s.templateId, pages: s.pages, title: s.title, touched: true }))

/**
 * The Jira tickets and Confluence pages a PR review checks the code against —
 * fetched afresh every round. Changes apply from the next round.
 */
function PrContextBar({ item, onEdit }: { item: ItemView; onEdit: () => void }) {
  const detected = detectJiraKeys({ branch: item.headRef, title: item.title }).filter((k) => !item.jira.keys.includes(k))
  return (
    <InfoRow
      label="Ticket & tài liệu đối chiếu"
      action={
        <button type="button" className={LINK_BTN} onClick={onEdit}>
          sửa
        </button>
      }
    >
      <div className="flex flex-wrap items-center gap-1.5">
        {item.jira.keys.length === 0 && !(item.jira.auto && detected.length) && item.sources.length === 0 && <span className="text-ink-3">chưa có</span>}
        {item.jira.keys.map((k) => (
          <span key={k} className="rounded-md border border-line px-1.5 py-[1px] font-mono text-[11.5px]">
            {k}
          </span>
        ))}
        {item.jira.auto && (
          <span className="text-[11.5px] text-ink-3" title="Ticket có key trong tên nhánh / tiêu đề / mô tả PR được đọc thêm mỗi vòng">
            {detected.length ? `+ tự nhận: ${detected.join(', ')}` : '+ tự nhận theo nhánh / mô tả PR'}
          </span>
        )}
      </div>
      {item.sources.length > 0 && (
        <ul className="mt-1 flex flex-col gap-0.5">
          {item.sources.map((s) => (
            <li key={s.pageId} className="truncate">
              <a href={s.url} target="_blank" rel="noreferrer" className="text-accent-ink hover:underline" title={s.title}>
                {s.title}
              </a>
              {s.children && <span className="text-ink-3"> (+ subpage)</span>}
            </li>
          ))}
        </ul>
      )}
    </InfoRow>
  )
}

function PrContextEditor({ item, onDone }: { item: ItemView; onDone: () => void }) {
  const router = useRouter()
  const [value, setValue] = useState<PrContext>(() => ({ jira: item.jira, sources: savedSources(item) }))
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const detected = detectJiraKeys({ branch: item.headRef, title: item.title })
  return (
    <div className="text-[12px]">
      <ContextPicker value={value} onChange={setValue} detected={detected} scope="Có hiệu lực từ vòng review tiếp theo." />
      <div className="mt-2 flex items-center gap-2">
        <button
          type="button"
          className={BTN_PRI}
          disabled={busy || !contextReady(value)}
          onClick={() =>
            start(async () => {
              const a = await setJiraAction(item.id, value.jira)
              const b = a.ok ? await setSourcesAction(item.id, sourcePayload(value.sources.filter((s) => !s.error))) : a
              setMsg(b.ok ? '' : b.message)
              if (a.ok && b.ok) {
                onDone()
                router.refresh()
              }
            })
          }
        >
          {busy ? 'Đang kiểm tra link…' : 'Lưu'}
        </button>
        {msg && <span className="text-crit">{msg}</span>}
      </div>
    </div>
  )
}

function TemplateBar({ item, templates }: { item: ItemView; templates: DocTemplate[] }) {
  const router = useRouter()
  const [value, setValue] = useState(item.templateId)
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const current = templates.find((t) => t.id === item.templateId)
  return (
    <InfoRow label="Mẫu mặc định cho TDD chưa chọn mẫu">
      <div className="flex flex-wrap items-center gap-2">
        <select value={value} onChange={(e) => setValue(e.target.value)} className="min-w-0 flex-1 rounded-md border border-line bg-ground px-2 py-1 text-[12.5px]">
          <option value="">— Không dùng mẫu —</option>
          {templates.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
        {value !== item.templateId && (
          <button
            type="button"
            className={BTN}
            disabled={busy}
            onClick={() =>
              start(async () => {
                const r = await setTemplateAction(item.id, value)
                setMsg(r.message)
                if (r.ok) router.refresh()
              })
            }
          >
            Lưu
          </button>
        )}
      </div>
      {item.templateId && !current && <p className="mt-1 text-[11.5px] text-warn">mẫu cũ đã bị xoá khỏi Cấu hình</p>}
      {msg && <p className="mt-1 text-[11.5px] text-ink-2">{msg}</p>}
    </InfoRow>
  )
}

/**
 * How this PR's comments address its author: Em → "@login", Anh / Chị →
 * "anh @login" / "chị @login". Remembered per author for their next PRs.
 */
function AddresseeBar({ item, addressee }: { item: ItemView; addressee: Addressee | null }) {
  const router = useRouter()
  const [honorific, setHonorific] = useState<Honorific>(addressee?.honorific ?? 'em')
  const [handle, setHandle] = useState(addressee?.handle ?? item.author)
  const [remember, setRemember] = useState(true)
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const preview = cleanHandle(handle) ? addressOf({ handle: cleanHandle(handle), honorific }) : ''
  const dirty = !addressee || addressee.honorific !== honorific || addressee.handle !== cleanHandle(handle)

  return (
    <InfoRow label={`Xưng hô với tác giả${!item.addressee && !msg ? ' · mặc định, chưa lưu' : ''}`}>
      <div className="flex flex-wrap items-center gap-2">
        <div role="radiogroup" aria-label="Xưng hô" className="flex overflow-hidden rounded-md border border-line-strong text-[12px]">
          {HONORIFICS.map((h) => (
            <button
              key={h}
              type="button"
              role="radio"
              aria-checked={honorific === h}
              onClick={() => setHonorific(h)}
              className={'border-l border-line px-3 py-[3px] first:border-l-0 ' + (honorific === h ? 'bg-accent-soft font-semibold text-accent-ink' : 'text-ink-2 hover:bg-surface-2')}
            >
              {HONORIFIC_LABEL[h]}
            </button>
          ))}
        </div>
        <span className="flex min-w-0 flex-1 items-center rounded-md border border-line bg-ground pl-2 font-mono text-[12px]">
          @
          <input
            value={cleanHandle(handle)}
            onChange={(e) => setHandle(e.target.value)}
            className="min-w-0 flex-1 bg-transparent px-1 py-[3px] outline-none"
            placeholder="username GitHub"
            aria-label="Username GitHub của tác giả"
          />
        </span>
      </div>
      {preview && (
        <p className="mt-1 text-[11.5px] text-ink-3">
          → “Nhờ <span className="font-medium text-ink-2">{preview}</span> xác nhận thêm…”
        </p>
      )}
      {dirty && (
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          {item.author && (
            <label className="flex items-center gap-1 text-[11.5px] text-ink-3" title={`Các PR sau của ${item.author} tự dùng xưng hô này`}>
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
              nhớ cho {item.author}
            </label>
          )}
          <button
            type="button"
            className={BTN}
            disabled={busy || !validHandle(cleanHandle(handle))}
            onClick={() =>
              start(async () => {
                const r = await setAddresseeAction(item.id, { handle, honorific }, remember)
                setMsg(r.message)
                if (r.ok) router.refresh()
              })
            }
          >
            Lưu
          </button>
        </div>
      )}
      {msg && <p className="mt-1 text-[11.5px] text-ink-2">{msg}</p>}
    </InfoRow>
  )
}

/**
 * The PRs this one is reviewed with. Editing takes effect from the next round
 * — the current one already ran with what it had.
 */
function LinksBar({ item, repos, linkedItems, onEdit }: { item: ItemView; repos: RepoPreset[]; linkedItems: Record<string, number>; onEdit: () => void }) {
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const router = useRouter()
  const name = (id: string) => repos.find((r) => r.id === id)?.name ?? '?'

  return (
    <InfoRow
      label="PR liên kết"
      action={
        <button type="button" className={LINK_BTN} onClick={onEdit}>
          {item.links.length ? 'sửa' : '+ thêm'}
        </button>
      }
    >
      {item.links.length === 0 ? (
        <span className="text-ink-3">chưa có</span>
      ) : (
        <ul className="flex flex-col gap-1">
          {item.links.map((l, i) => {
            const tracked = l.prNumber ? linkedItems[`${l.repoId}#${l.prNumber}`] : 0
            return (
              <li key={i} className="flex min-w-0 items-center gap-1.5">
                {tracked ? (
                  <Link href={`/m/code-review/${tracked}`} className="shrink-0 font-medium text-accent-ink hover:underline" title="Mở hồ sơ review của PR này">
                    {linkLabel(l, name(l.repoId))}
                  </Link>
                ) : (
                  <span className="shrink-0 font-medium">{linkLabel(l, name(l.repoId))}</span>
                )}
                <span className="min-w-0 truncate text-ink-3" title={l.title}>
                  {l.title}
                </span>
                {l.url && (
                  <a href={l.url} target="_blank" rel="noreferrer" className="shrink-0 text-ink-3 hover:text-accent-ink" aria-label="Mở trên GitHub">
                    ↗
                  </a>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {item.links.length > 0 && (
        <button
          type="button"
          className={BTN + ' mt-1.5'}
          disabled={busy}
          title="Xếp hàng vòng mới cho PR này và mọi PR liên kết cùng lúc — mỗi bên đọc diff của bên kia"
          onClick={() =>
            start(async () => {
              const r = await reviewTogetherAction(item.id)
              setMsg(r.message)
              router.refresh()
            })
          }
        >
          Review cả cặp
        </button>
      )}
      {msg && <p className="mt-1 text-[11.5px] text-ink-2">{msg}</p>}
    </InfoRow>
  )
}

function LinksEditor({ item, repos, onDone }: { item: ItemView; repos: RepoPreset[]; onDone: () => void }) {
  const [links, setLinks] = useState<PrLink[]>(item.links)
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const router = useRouter()
  const saved = JSON.stringify(item.links) === JSON.stringify(links)
  return (
    <div className="text-[12px]">
      <p className="mb-2 text-[11.5px] text-ink-3">
        Vd PR SDK mà PR này dựa vào (hoặc PR iOS dùng SDK này). Claude đọc thêm diff + code của PR kia để soi chỗ nối giữa hai bên.
      </p>
      <LinkPicker repos={repos} value={links} onChange={setLinks} preferNot={item.repoId} />
      <div className="mt-2 flex items-center gap-2">
        <button
          type="button"
          className={BTN_PRI}
          disabled={busy || saved}
          onClick={() =>
            start(async () => {
              const r = await setLinksAction(item.id, links)
              setMsg(r.message)
              if (r.ok) {
                onDone()
                router.refresh()
              }
            })
          }
        >
          Lưu liên kết
        </button>
        {msg && <span className="text-ink-2">{msg}</span>}
      </div>
    </div>
  )
}

/**
 * Tests Claude suggests the reviewer run on their own machine — commands to
 * copy, never run by the app. "Dán kết quả" opens the chat with a template so
 * the output goes back to Claude to confirm or drop findings.
 */
function TestPlanCard({
  item,
  round,
  onPaste,
}: {
  item: ItemView
  round: RoundView
  onPaste: (text: string, caret: number) => void
}) {
  const checkout = [
    item.prNumber ? `git fetch origin pull/${item.prNumber}/head` : `git fetch origin ${item.headRef}`,
    `git checkout --detach ${round.headSha}`,
  ].join(' && ')
  return (
    <div className={CARD}>
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <span className={CTITLE}>Gợi ý chạy test</span>
        <span className="text-[11px] text-ink-3">bạn tự chạy trên máy — app không chạy gì · dán kết quả vào chat để Claude phân tích</span>
      </div>
      {round.headSha && (
        <div className="mb-2 flex items-center gap-2 text-[12px] text-ink-2">
          <span className="shrink-0">Checkout đúng commit đã review:</span>
          <code className="min-w-0 truncate rounded bg-ground px-1.5 py-0.5 font-mono text-[11.5px]">{checkout}</code>
          <CopyButton text={checkout} />
        </div>
      )}
      <ol className="flex flex-col gap-3">
        {round.testPlan.map((t, i) => {
          const template = `Kết quả chạy test #${i + 1} (${t.purpose}):\n\`${t.command}\`\n\n\`\`\`\n\n\`\`\``
          return (
            <li key={i} className="rounded-md border border-line px-3 py-2">
              <div className="text-[13px] font-medium">
                {i + 1}. {t.purpose}
              </div>
              <div className="mt-1 flex items-start gap-2">
                <pre className="min-w-0 flex-1 overflow-x-auto whitespace-pre-wrap rounded bg-ground px-2 py-1.5 font-mono text-[11.5px]">{t.command}</pre>
                <CopyButton text={t.command} label="Copy lệnh" />
              </div>
              {t.expect && <p className="mt-1 text-[12px] text-ink-2">Đọc kết quả: {t.expect}</p>}
              {t.findings.length > 0 && <p className="mt-0.5 text-[11.5px] text-ink-3">Liên quan: {t.findings.join(' · ')}</p>}
              <button
                type="button"
                className={BTN + ' mt-1.5'}
                // Caret lands inside the empty code fence, ready for ⌘V.
                onClick={() => onPaste(template, template.length - 4)}
              >
                Dán kết quả vào chat
              </button>
            </li>
          )
        })}
      </ol>
    </div>
  )
}

/** Tab label with a count of threads waiting on the reviewer. */
function DiscussionLabel() {
  const gh = useGh()
  const d = gh.discussion
  const waiting = d ? d.threads.filter((t) => !t.isResolved && t.comments.at(-1)?.author !== d.viewer).length : 0
  return (
    <>
      Thảo luận {gh.host}
      {waiting > 0 && <span className="ml-1.5 rounded-full bg-blue-soft px-1.5 text-[11px] text-blue-ink">{waiting}</span>}
    </>
  )
}

/* ── one round ──────────────────────────────────────────────────────────── */

function RoundPanel({
  item,
  round,
  section,
  isLatest,
  findings,
  log,
  showLog,
  githubRepo,
  canRun,
  addressee,
  pendingAsk,
  onPendingAsked,
  onChanged,
}: {
  item: ItemView
  round: RoundView
  section: Section
  isLatest: boolean
  findings: FindingView[]
  log: ItemDetail['log']
  showLog: boolean
  githubRepo: string
  canRun: boolean
  addressee: Addressee | null
  /** A question from the Discussion tab for this round's chat. */
  pendingAsk: string | null
  onPendingAsked: () => void
  onChanged: () => void
}) {
  const live = LIVE_STATES.includes(round.state)
  const done = round.state === 'done'
  const [busy, start] = useTransition()

  return (
    <div className="flex flex-col gap-3">
      {(!done || showLog) && (
        <div className={CARD}>
          {!done && (
            <div className="mb-2 flex flex-wrap items-center gap-2 text-[12.5px] text-ink-2">
              <RoundPill s={round.state} />
              {live && round.startedAt && (
                <span>
                  chạy <Elapsed from={round.startedAt} to={null} />
                </span>
              )}
              {live && (
                <button
                  type="button"
                  className={BTN + ' ml-auto'}
                  disabled={busy}
                  onClick={() =>
                    start(async () => {
                      await cancelRoundAction(round.id)
                      onChanged()
                    })
                  }
                >
                  Huỷ vòng này
                </button>
              )}
            </div>
          )}
          {!done && round.message && <p className="mb-2 text-[12.5px] text-crit">{round.message}</p>}
          {round.state === 'queued' && <p className="mb-2 text-[12.5px] text-ink-2">Đang chờ tới lượt — số review song song đặt trong Cấu hình.</p>}
          <LogView lines={log} live={live} />
        </div>
      )}

      {done && (
        <DoneRound
          item={item}
          round={round}
          section={section}
          findings={findings}
          githubRepo={githubRepo}
          isLatest={isLatest}
          canRun={canRun}
          addressee={addressee}
          pendingAsk={pendingAsk}
          onPendingAsked={onPendingAsked}
          onChanged={onChanged}
        />
      )}
    </div>
  )
}

/** The round's facts in the rail: state, commits, what it read, time and cost. */
function RoundInfo({
  item,
  round,
  templates,
  showLog,
  onLog,
  onChanged,
}: {
  item: ItemView
  round: RoundView
  templates: DocTemplate[]
  showLog: boolean
  onLog: () => void
  onChanged: () => void
}) {
  const live = LIVE_STATES.includes(round.state)
  const [busy, start] = useTransition()
  const pages = confluencePages(round.docs)
  const tickets = jiraTickets(round.docs)
  const files = round.docs.filter((d) => !isFetched(d))
  const L = 'text-ink-3'
  return (
    <section className={CARD + ' flex flex-col gap-2.5 !px-4 !py-3.5'}>
      <div className="flex items-center gap-2">
        <h2 className={SLABEL}>Vòng {round.round}</h2>
        <RoundPill s={round.state} />
      </div>
      <div className="grid grid-cols-[84px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[12.5px]">
        {round.headSha && (
          <>
            <span className={L}>Commit</span>
            <span className="truncate font-mono text-[12px]">
              {item.kind === 'doc'
                ? `@${shortSha(round.headSha)}`
                : `${shortSha(round.round > 1 && round.prevHeadSha ? round.prevHeadSha : round.baseSha)}…${shortSha(round.headSha)}`}
            </span>
          </>
        )}
        {round.startedAt && (
          <>
            <span className={L}>Thời gian</span>
            <span>
              <Elapsed from={round.startedAt} to={live ? null : round.endedAt} />
              <Ago epoch={round.endedAt} prefix=" · " />
            </span>
          </>
        )}
        {round.costUsd > 0 && (
          <>
            <span className={L}>Chi phí</span>
            <span>~${round.costUsd.toFixed(2)}</span>
          </>
        )}
        {tickets.length > 0 && (
          <>
            <span className={L}>Ticket</span>
            <span className="flex flex-wrap gap-x-1.5">
              {tickets.map((d) => (
                <a key={d.ticket.key} href={d.ticket.url} target="_blank" rel="noreferrer" className="text-accent-ink hover:underline" title={d.name + (d.ticket.auto ? ' · tự nhận' : '')}>
                  {d.ticket.key}
                </a>
              ))}
            </span>
          </>
        )}
        {pages.length > 0 && (
          <>
            <span className={L}>Confluence</span>
            <span title={pages.map((d) => `${d.name} · v${d.source.version}`).join('\n')}>{pages.length} trang</span>
          </>
        )}
        {files.length > 0 && (
          <>
            <span className={L}>Tài liệu</span>
            <span className="flex flex-col">
              {files.map((d) => {
                const t = templates.find((x) => x.id === (d.templateId || (d.role === 'spec' ? '' : item.templateId)))
                return (
                  <span key={d.path} className="truncate" title={d.name}>
                    {DOC_ROLE_LABEL[d.role]}: {d.name}
                    {t ? ` (mẫu ${t.name})` : ''}
                  </span>
                )
              })}
            </span>
          </>
        )}
        {round.links.length > 0 && (
          <>
            <span className={L}>PR cùng đọc</span>
            <span className="flex flex-col">
              {round.links.map((l, i) => (
                <span key={i} className={l.error ? 'text-warn' : ''} title={l.error || `${l.headRef} → ${l.baseRef}`}>
                  {linkLabel(l, l.repoName)}
                  {l.headSha ? <span className="font-mono text-ink-3"> @{shortSha(l.headSha)}</span> : ' (không lấy được)'}
                </span>
              ))}
            </span>
          </>
        )}
      </div>
      {round.state === 'done' && round.message && <p className="text-[12px] text-ink-2">{round.message}</p>}
      <div className="flex gap-1.5">
        <button type="button" className={BTN} onClick={onLog} disabled={round.state !== 'done'}>
          {round.state !== 'done' ? 'Log đang hiện trên trang' : showLog ? 'Ẩn log' : 'Xem log'}
        </button>
        {live && (
          <button
            type="button"
            className={BTN}
            disabled={busy}
            onClick={() =>
              start(async () => {
                await cancelRoundAction(round.id)
                onChanged()
              })
            }
          >
            Huỷ
          </button>
        )}
      </div>
    </section>
  )
}

/**
 * Which branch and commit of each repo a doc round was checked against. The
 * round fetches `origin` and reads the branch tip in its own worktree — never
 * the local clone's checkout — and this card is how the reviewer verifies it.
 */
function CodeChecked({ item, round, repos }: { item: ItemView; round: RoundView; repos: RepoPreset[] }) {
  const repo = repos.find((r) => r.id === item.repoId)
  const pending = round.state === 'queued' || round.state === 'preparing'
  const rows: Array<{ key: string; name: string; github: string; ref: string; sha: string; error: string; moved: string; guessed: boolean }> = []
  if (repo) {
    const ref = round.headRef || item.headRef
    rows.push({
      key: 'main',
      name: repo.name,
      github: repoWeb(repo),
      ref,
      sha: round.headSha,
      error: '',
      moved: round.headRef && round.headRef !== item.headRef ? item.headRef : '',
      guessed: !round.headRef && Boolean(round.headSha),
    })
  }
  for (const [i, l] of round.links.entries()) {
    const now = item.links.find((x) => x.repoId === l.repoId)
    rows.push({
      key: `l${i}`,
      name: l.repoName,
      github: (() => { const x = repos.find((r) => r.id === l.repoId); return x ? repoWeb(x) : '' })(),
      ref: l.headRef,
      sha: l.headSha,
      error: l.error,
      moved: now && now.headRef !== l.headRef ? now.headRef : '',
      guessed: false,
    })
  }
  // Repos added to the item after this round ran: not part of it.
  const later = round.headSha || round.links.length ? item.links.filter((x) => !round.links.some((l) => l.repoId === x.repoId)) : []
  return (
    <div className={CARD}>
      <div className="mb-1.5 flex flex-wrap items-center gap-2">
        <span className={CTITLE} title="App fetch origin rồi đọc đúng commit đầu nhánh lúc chạy, trong worktree riêng — không dùng nhánh đang checkout ở clone local">
          Code đã đối chiếu
        </span>
      </div>
      <ul className="flex flex-col gap-1 text-[12.5px]">
        {rows.map((r) => (
          <li key={r.key} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="font-medium">{r.name}</span>
            {r.key === 'main' && rows.length > 1 && <span className="rounded bg-surface-2 px-1 text-[10.5px] text-ink-3">repo chính</span>}
            <span className="font-mono text-[12px]">
              {r.github && r.ref ? (
                <a href={`${webBase(r.github)}/tree/${encodeURI(r.ref)}`} target="_blank" rel="noreferrer" className="hover:text-accent-ink hover:underline" title="Mở nhánh trên GitHub để so commit đầu nhánh">
                  origin/{r.ref}
                </a>
              ) : (
                `origin/${r.ref || '?'}`
              )}
            </span>
            {r.sha ? (
              <span className="font-mono text-[12px] text-ink-2">
                @
                {r.github ? (
                  <a href={`${webBase(r.github)}/commit/${r.sha}`} target="_blank" rel="noreferrer" className="hover:text-accent-ink hover:underline" title={r.sha}>
                    {shortSha(r.sha)}
                  </a>
                ) : (
                  <span title={r.sha}>{shortSha(r.sha)}</span>
                )}
              </span>
            ) : r.error ? (
              <span className="text-warn">không lấy được: {r.error}</span>
            ) : (
              <span className="text-ink-3">{pending ? 'đang lấy code…' : 'chưa có commit'}</span>
            )}
            {r.guessed && <span className="text-[11px] text-ink-3">(vòng cũ không lưu tên nhánh — đây là nhánh hiện tại của mục, commit là cái đã đọc)</span>}
            {r.moved && <span className="text-[11.5px] text-warn">⚠ mục đã đổi sang nhánh {r.moved} — chạy vòng mới để đối chiếu nhánh này</span>}
          </li>
        ))}
        {later.map((l) => (
          <li key={`later:${l.repoId}`} className="text-[12px] text-ink-3">
            {repos.find((r) => r.id === l.repoId)?.name ?? '?'} {l.headRef} — thêm sau vòng này, áp dụng từ vòng tiếp theo
          </li>
        ))}
      </ul>
    </div>
  )
}

function LogView({ lines, live }: { lines: ItemDetail['log']; live: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current
    if (el) el.scrollTop = el.scrollHeight
  }, [lines.length])
  return (
    <div ref={ref} className="mt-3 max-h-[320px] overflow-y-auto rounded-md bg-ground p-2.5 font-mono text-[11.5px] leading-relaxed">
      {lines.length === 0 ? (
        <div className="text-ink-3">{live ? 'Đang chuẩn bị (fetch, tạo worktree)…' : 'Không có log.'}</div>
      ) : (
        lines.map((l, i) => (
          <div
            key={i}
            className={
              l.kind === 'tool'
                ? 'text-ink-2'
                : l.kind === 'text'
                  ? 'whitespace-pre-wrap py-0.5 font-sans text-[12px] text-ink'
                  : l.kind === 'result'
                    ? 'text-good'
                    : 'text-crit'
            }
          >
            {l.text}
          </div>
        ))
      )}
      {live && <div className="animate-pulse text-ink-3">▍</div>}
    </div>
  )
}

type Filter = 'live' | 'all' | 'fixed' | 'dismissed'

/** Group of PR findings not tied to a line — questions and doubts for the member. */
const LOOSE = 'Comment rời (không gắn với dòng code)'

/** The standard "which of these did someone else already say?" question for the chat. */
const DUP_CHECK = `Đối chiếu các finding còn mở của vòng này với "Comment đã có trên PR" (comment của người khác, đọc mới nhất). Với finding nào người khác ĐÃ nêu cùng vấn đề (cùng chỗ, cùng ý — kể cả khác câu chữ), đề xuất \`update\` với \`raised_by\` (người nêu, link đúng comment đó, note: "trùng" hoặc finding này bổ sung gì) và \`reason\`. Nếu người khác đã nêu VÀ tác giả đã sửa / giải thích hợp lý trong thread, đề xuất \`dismiss\`. Bỏ qua finding đã gửi lên PR và finding chỉ liên quan một phần. Không sửa nội dung comment, không cần đọc lại code trừ khi phải kiểm tra tác giả đã sửa chưa. Trong \`reply\`: liệt kê ngắn finding nào trùng với comment của ai; không có gì trùng thì nói vậy.`

/**
 * One click to have Claude mark findings someone else already raised on the
 * PR — for rounds that ran before the review looked for that itself. It is a
 * chat turn: the marks arrive as a proposal, applied only on "Áp dụng".
 */
function DupCheck({ onRun }: { onRun: () => void }) {
  return (
    <div className="-mt-1 flex flex-wrap items-center gap-2 text-[12px]">
      <button type="button" className={BTN} onClick={onRun} title="Hỏi Claude qua chat — đề xuất đánh dấu, bấm Áp dụng mới đổi">
        Kiểm tra trùng với comment trên PR
      </button>
      <span className="text-ink-3">Claude đánh dấu finding mà người khác đã nêu — finding đó không được chọn sẵn khi gửi cả review.</span>
    </div>
  )
}

function DoneRound({
  item,
  round,
  section,
  findings: initial,
  githubRepo,
  isLatest,
  canRun,
  addressee,
  pendingAsk,
  onPendingAsked,
  onChanged,
}: {
  item: ItemView
  round: RoundView
  section: Section
  findings: FindingView[]
  githubRepo: string
  isLatest: boolean
  canRun: boolean
  addressee: Addressee | null
  pendingAsk: string | null
  onPendingAsked: () => void
  onChanged: () => void
}) {
  const [findings, setFindings] = useState(initial)
  const [filter, setFilter] = useState<Filter>('live')
  const [sevOff, setSevOff] = useState<Set<Severity>>(new Set())
  const [groupBy, setGroupBy] = useState<'place' | 'severity'>('place')
  const chat = useRef<ChatHandle>(null)
  const roundChat = useRoundChat(round.id)
  const copilotVerdicts = latestCopilotVerdicts(roundChat.messages)
  const askText = useCallback((text: string) => chat.current?.prefill(text), [])

  // Asked from the Discussion tab before this panel existed.
  useEffect(() => {
    if (!pendingAsk) return
    // Not cleared on cleanup: clearing pendingAsk re-runs this effect before the chat has mounted.
    setTimeout(() => chat.current?.prefill(pendingAsk), 150)
    onPendingAsked()
  }, [pendingAsk, onPendingAsked])

  useEffect(() => setFindings(initial), [initial])

  const patch = (id: number, p: Partial<FindingView>) => {
    setFindings((all) => all.map((f) => (f.id === id ? { ...f, ...p } : f)))
    void patchFindingAction(id, { body: p.body, status: p.status }).then(() => {
      if (p.status) onChanged()
    })
  }

  const carried = findings.filter((f) => f.origin === 'carried')
  const fresh = findings.filter((f) => f.origin === 'new')
  const tally = {
    fixed: carried.filter((f) => f.status === 'fixed').length,
    partial: carried.filter((f) => f.status === 'partial').length,
    notFixed: carried.filter((f) => f.status === 'not_fixed').length,
    fresh: fresh.filter((f) => f.status !== 'dismissed').length,
  }

  const inFilter = (f: FindingView, x: Filter = filter) =>
    x === 'all' ? true : x === 'fixed' ? f.status === 'fixed' : x === 'dismissed' ? f.status === 'dismissed' : f.status !== 'fixed' && f.status !== 'dismissed'
  const byStatus = findings.filter((f) => inFilter(f))
  const visible = byStatus.filter((f) => !sevOff.has(f.severity))
  const sevCount = (s: Severity) => byStatus.filter((f) => f.severity === s).length

  const groups = useMemo(() => {
    if (groupBy === 'severity') {
      return SEVERITIES.map((s) => [SEVERITY_LABEL[s], visible.filter((f) => f.severity === s)] as [string, FindingView[]]).filter(([, l]) => l.length)
    }
    const m = new Map<string, FindingView[]>()
    for (const f of visible) {
      const key = item.kind === 'doc' ? (DOC_CATEGORY_LABEL[f.category as DocCategory] ?? f.category) : f.file || LOOSE
      m.set(key, [...(m.get(key) ?? []), f])
    }
    if (item.kind === 'doc') {
      const order = DOC_CATEGORIES.map((c) => DOC_CATEGORY_LABEL[c])
      return [...m].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]))
    }
    // Loose comments first: they are usually questions the member must answer.
    return [...m].sort((a, b) => Number(b[0] === LOOSE) - Number(a[0] === LOOSE))
  }, [visible, item.kind, groupBy])

  const count = (f: Filter) => findings.filter((x) => inFilter(x, f)).length

  return (
    <AskClaude.Provider value={canRun ? askText : null}>
      {section === 'findings' && (
        <>
          {isLatest && isCode(item.kind) && (
            <SettledSummary
              itemId={item.id}
              refresh={`${findings.filter((f) => f.status === 'dismissed').length}:${copilotVerdicts.size}`}
            />
          )}
          {item.selfReview && item.kind === 'pr' && isLatest && (
            <FixerBar item={item} round={round} findings={findings} chat={roundChat} canRun={canRun} onChanged={onChanged} />
          )}
          {(round.round > 1 && isCode(item.kind)) || !isLatest ? (
            <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-ink-2">
              {round.round > 1 && isCode(item.kind) && (
                <span>
                  So với vòng trước: <span className="text-good">{tally.fixed} đã sửa</span>
                  {tally.partial > 0 && <span className="text-warn"> · {tally.partial} sửa chưa hết</span>}
                  {tally.notFixed > 0 && <span className="text-crit"> · {tally.notFixed} chưa sửa</span>}
                  <span> · {tally.fresh} vấn đề mới</span>
                </span>
              )}
              {!isLatest && <span className="rounded-full bg-warn-soft px-2 py-[1px] text-[11.5px] text-warn">Đây là vòng cũ — kết quả mới nhất ở vòng sau</span>}
            </div>
          ) : null}

          {isLatest && (
            <div id="submit-review" className="scroll-mt-48">
              <SubmitReview round={round} findings={findings} onDone={onChanged} />
            </div>
          )}
          {isLatest && canRun && item.kind === 'pr' && Boolean(item.prNumber) && Boolean(githubRepo) && (
            <DupCheck
              onRun={() => {
                chat.current?.send(DUP_CHECK)
                scrollToId('chat')
              }}
            />
          )}
          {isLatest && item.kind === 'doc' && <CfAccessNote />}
          {isLatest && item.kind === 'doc' && <SendAllConfluence roundId={round.id} findings={findings} docs={round.docs} onDone={onChanged} />}
          {isLatest && <AccessNote onGithub={item.kind === 'pr' && Boolean(item.prNumber) && Boolean(githubRepo)} />}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ['live', 'Còn mở'],
                  ['fixed', 'Đã sửa'],
                  ['dismissed', 'Bỏ qua'],
                  ['all', 'Tất cả'],
                ] as const
              ).map(([f, label]) => (
                <Chip key={f} on={filter === f} onClick={() => setFilter(f)}>
                  {label} <span className="font-mono opacity-80">{count(f)}</span>
                </Chip>
              ))}
              <span aria-hidden="true" className="mx-1 h-5 w-px bg-line" />
              {SEVERITIES.filter((s) => sevCount(s) > 0).map((s) => (
                <button
                  key={s}
                  type="button"
                  aria-pressed={!sevOff.has(s)}
                  title={sevOff.has(s) ? 'Đang ẩn — bấm để hiện' : 'Bấm để ẩn mức này'}
                  onClick={() =>
                    setSevOff((cur) => {
                      const next = new Set(cur)
                      if (next.has(s)) next.delete(s)
                      else next.add(s)
                      return next
                    })
                  }
                  className={
                    'flex h-[30px] items-center gap-1.5 rounded-full border px-2.5 text-[12.5px] ' +
                    (sevOff.has(s) ? 'border-line text-ink-3 line-through' : 'border-line-strong font-medium ' + SEV_TEXT[s])
                  }
                >
                  <SevShape s={s} size={10} />
                  {sevCount(s)} {SEVERITY_LABEL[s].toLowerCase()}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1.5">
              <select
                aria-label="Nhóm finding"
                value={groupBy}
                onChange={(e) => setGroupBy(e.target.value as 'place' | 'severity')}
                className="h-[30px] rounded-md border border-line bg-surface px-2 text-[12.5px] text-ink-2"
              >
                <option value="place">Nhóm: {item.kind === 'doc' ? 'theo loại' : 'theo file'}</option>
                <option value="severity">Nhóm: theo mức độ</option>
              </select>
              <CopyButton text={allClipboard(item.kind, findings)} label="Copy tất cả (markdown)" />
            </div>
          </div>

          {groups.length === 0 ? (
            <div className={CARD + ' text-[12.5px] text-ink-2'}>
              {findings.length === 0 ? 'Claude không thấy vấn đề nào.' : 'Không có mục nào ở bộ lọc này.'}
            </div>
          ) : (
            groups.map(([group, list]) => (
              <section key={group} className="flex flex-col gap-2">
                <h3 className={'mt-1 text-[12px] font-medium text-ink-2 ' + (groupBy === 'place' && isCode(item.kind) && group !== LOOSE ? 'font-mono' : '')}>
                  {group} <span className="font-normal text-ink-3">· {list.length}</span>
                </h3>
                {list.map((f) => (
                  <FindingCard
                    key={f.id}
                    f={f}
                    kind={item.kind}
                    selfReview={item.selfReview}
                    docs={round.docs}
                    link={blobUrl(githubRepo, round.headSha, f)}
                    onPatch={(p) => patch(f.id, p)}
                    onPosted={onChanged}
                    onAsk={() => chat.current?.ask(f)}
                    copilot={(() => {
                      const id = item.kind === 'pr' && f.raisedBy && isCopilot(f.raisedBy.author) ? copilotCommentId(f.raisedBy.url) : 0
                      if (!id) return null
                      const v = copilotVerdicts.get(`c${id}`)
                      return <CopilotReply commentId={id} draft={v?.reply || f.followReply} verdict={v} />
                    })()}
                    lesson={
                      item.kind === 'pr' && f.raisedBy ? (
                        <LessonSaver
                          sourceUrl={f.raisedBy.url}
                          sourceTitle={f.title}
                          suggested={isCopilot(f.raisedBy.author) ? copilotVerdicts.get(`c${copilotCommentId(f.raisedBy.url)}`)?.lesson : undefined}
                        />
                      ) : null
                    }
                    debate={
                      item.selfReview &&
                      item.kind === 'pr' &&
                      (f.status !== 'fixed' && f.status !== 'dismissed' ? true : roundChat.messages.some((m) => m.findingId === f.id)) ? (
                        <Debate f={f} roundId={round.id} chat={roundChat} canRun={canRun} onApplied={onChanged} />
                      ) : null
                    }
                  />
                ))}
              </section>
            ))
          )}
        </>
      )}

      {section === 'tests' &&
        (round.testPlan.length > 0 ? (
          <TestPlanCard item={item} round={round} onPaste={(text, caret) => chat.current?.prefill(text, caret)} />
        ) : (
          <div className={CARD + ' text-[12.5px] text-ink-2'}>Vòng này không có gợi ý chạy test.</div>
        ))}

      {section === 'copilot' &&
        (isLatest && item.kind === 'pr' ? (
          <>
          <CarryoverCard itemId={item.id} />
          <CopilotSyncPanel roundId={round.id} headSha={round.headSha} findings={findings} chat={roundChat} canRun={canRun} onChanged={onChanged} />
          </>
        ) : (
          <div className={CARD + ' text-[12.5px] text-ink-2'}>Copilot chỉ được đối chiếu ở vòng mới nhất — chọn vòng mới nhất ở đầu trang.</div>
        ))}

      <div className="mt-3">
        <ChatPanel ref={chat} roundId={round.id} findings={findings} canRun={canRun} addressee={addressee} onApplied={onChanged} chat={roundChat} />
      </div>
    </AskClaude.Provider>
  )
}

const SEV_TEXT: Record<Severity, string> = { blocker: 'text-crit', major: 'text-orange', minor: 'text-blue', nit: 'text-ink-2' }

function FindingCard({
  f,
  kind,
  selfReview,
  docs,
  link,
  onPatch,
  onPosted,
  onAsk,
  compact,
  debate,
  copilot,
  lesson,
}: {
  f: FindingView
  kind: ItemView['kind']
  selfReview?: boolean
  docs: DocFile[]
  link: string
  /** Shown under its line in the diff: no code snippet of its own, never folded. */
  compact?: boolean
  onPatch: (p: Partial<FindingView>) => void
  onPosted: () => void
  onAsk: () => void
  /** Self review: the rebuttal thread between the Claude fixing the code and the review. */
  debate?: React.ReactNode
  /** Raised by Copilot: answering its thread. */
  copilot?: React.ReactNode
  /** Raised by someone else: keep the miss as a lesson for later reviews. */
  lesson?: React.ReactNode
}) {
  const [body, setBody] = useState(f.body)
  useEffect(() => setBody(f.body), [f.body])
  const [editing, setEditing] = useState(false)
  // On the PR the review follows now — a comment left on a PR it moved off can be sent again.
  const here = usePostedHere(f)
  const settled = f.status === 'dismissed' || f.status === 'fixed'
  // Whatever needs no decision now starts folded: settled, already sent, or said by someone else.
  const [open, setOpen] = useState(compact || !(settled || here || f.raisedBy))
  const loc = kind === 'doc' ? f.location : where(f)
  const shortLoc = isCode(kind) && f.line ? `:${f.line}${f.endLine && f.endLine > f.line ? `-${f.endLine}` : ''}` : ''

  const tags = (
    <>
      {(f.origin === 'carried' || f.status === 'dismissed') && <StatusPill s={f.status} />}
      {here && f.ghUrl && (
        <a href={f.ghUrl} target="_blank" rel="noreferrer" className="rounded-full bg-accent-soft px-2 py-[1px] text-[11.5px] text-accent-ink hover:underline" onClick={(e) => e.stopPropagation()}>
          Đã gửi lên PR ↗
        </a>
      )}
      {f.raisedBy && (
        <a
          href={f.raisedBy.url}
          target="_blank"
          rel="noreferrer"
          className="rounded-full border border-line-strong px-2 py-[1px] text-[11.5px] text-ink-2 hover:text-accent-ink"
          title={f.raisedBy.note || undefined}
          onClick={(e) => e.stopPropagation()}
        >
          @{f.raisedBy.author} cũng nêu ↗
        </a>
      )}
    </>
  )

  if (!open) {
    return (
      <div className={'flex flex-wrap items-center gap-2 rounded-[10px] border border-line bg-surface px-4 py-2.5 ' + (settled ? 'opacity-60' : '')}>
        <SeverityPill s={f.severity} />
        <button type="button" className="min-w-0 flex-[1_1_320px] truncate text-left text-[13px] font-medium hover:text-accent-ink" onClick={() => setOpen(true)} title={f.title}>
          {f.title}
        </button>
        {shortLoc && <span className="font-mono text-[11.5px] text-ink-3">{shortLoc}</span>}
        {tags}
        <button type="button" aria-expanded={false} className={BTN_GHOST} onClick={() => setOpen(true)}>
          Mở ▾
        </button>
      </div>
    )
  }

  return (
    <div className={'overflow-hidden rounded-[10px] border border-line bg-surface ' + (settled ? 'opacity-70' : '')}>
      <div className="flex flex-col gap-1.5 px-4 pb-2 pt-3">
        <div className="flex flex-wrap items-center gap-2">
          <SeverityPill s={f.severity} />
          {kind === 'doc' && (
            <span className="rounded bg-epic-soft px-1.5 py-[1px] text-[11px] font-medium text-epic-ink">{DOC_CATEGORY_LABEL[f.category as DocCategory] ?? f.category}</span>
          )}
          <h4 className="text-[14px] font-semibold leading-snug">{f.title}</h4>
          {/* `isCode`: nhãn phân loại — kể cả "Bạn viết" — là của mọi finding
              về code, không riêng finding trên một PR. */}
          {isCode(kind) &&
            f.category &&
            (f.category === OWN_CATEGORY ? (
              <span className="rounded bg-accent-soft px-1.5 py-[1px] text-[11px] font-medium text-accent-ink">Bạn viết</span>
            ) : /tài liệu/i.test(f.category) ? (
              <span className="rounded bg-epic-soft px-1.5 py-[1px] text-[11px] font-medium text-epic-ink">{f.category}</span>
            ) : (
              <span className="text-[12px] text-ink-3">· {f.category}</span>
            ))}
          {!compact && (
            <button type="button" aria-expanded className={BTN_GHOST + ' ml-auto'} onClick={() => setOpen(false)}>
              Thu gọn ▴
            </button>
          )}
        </div>
        {(loc || (kind === 'doc' && f.file) || f.raisedBy || (here && f.ghUrl) || f.origin === 'carried' || f.status === 'dismissed') && (
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px] text-ink-3">
            {kind === 'doc' && f.file && <span className="font-mono">{loc}</span>}
            {link ? (
              <a href={link} target="_blank" rel="noreferrer" className="font-mono text-ink-2 hover:text-accent-ink">
                {kind === 'doc' ? where({ ...f, location: '' }) : loc} ↗
              </a>
            ) : kind === 'doc' && f.file ? (
              <span className="font-mono">· {where({ ...f, location: '' })}</span>
            ) : (
              loc && <span className="font-mono">{loc}</span>
            )}
            {kind === 'pr' && f.line && !selfReview && (
              <span
                className={f.inDiff ? 'text-good' : 'text-warn'}
                title={f.inDiff ? 'Dòng này nằm trong diff — comment inline được' : 'Dòng này ngoài diff — GitHub không cho comment inline, nên dán vào comment chung'}
              >
                {f.inDiff ? '● comment được trên dòng này' : '○ ngoài diff — gửi thành comment chung'}
              </span>
            )}
            {tags}
          </div>
        )}
        {f.raisedBy?.note && <p className="text-[12px] text-ink-3">@{f.raisedBy.author}: {f.raisedBy.note}</p>}
        {copilot}
        {lesson}
        {kind === 'doc' && f.quote && (
          <div className="truncate text-[11.5px] text-ink-3" title={f.quote}>
            ❝ {f.quote}
          </div>
        )}
      </div>
      {f.snippet && !compact && (
        <pre className="mx-4 overflow-x-auto rounded-md border border-line bg-ground py-1.5 font-mono text-[11.5px] leading-[1.6]">
          {f.snippet.split('\n').map((line, i) => {
            const n = f.snippetStart + i
            const hit = f.line && n >= f.line && n <= (f.endLine ?? f.line)
            return (
              <div key={i} className={'border-l-2 pr-3 ' + (hit ? 'border-accent bg-accent-soft' : 'border-transparent')}>
                <span className={'mr-3 inline-block w-9 select-none text-right ' + (hit ? 'text-accent-ink' : 'text-ink-3')}>{n}</span>
                {line}
              </div>
            )
          })}
        </pre>
      )}
      <div className="px-4 pt-2.5">
        {f.followNote && (
          <p className="mb-2 rounded-md bg-surface-2 px-2.5 py-1.5 text-[12px] text-ink-2">
            <span className="font-medium">Vòng này: </span>
            {f.followNote}
          </p>
        )}
        {editing ? (
          <textarea
            autoFocus
            value={body}
            onChange={(e) => setBody(e.target.value)}
            onBlur={() => {
              setEditing(false)
              if (body !== f.body) onPatch({ body })
            }}
            rows={Math.min(16, Math.max(3, body.split('\n').length + 1))}
            className={INPUT + ' leading-relaxed'}
          />
        ) : (
          <div className="cursor-text text-[13px] leading-relaxed text-ink" title="Bấm để sửa" onClick={() => setEditing(true)}>
            <Markdown text={body} />
          </div>
        )}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-line px-4 py-2.5">
        {!here && !settled && <FindingGithub f={{ ...f, body }} onPosted={onPosted} />}
        <ReplyWithBody f={f} body={body} onSent={onPosted} />
        {kind === 'doc' && !f.ghUrl && <FindingConfluence f={f} body={body} docs={docs} onPosted={onPosted} />}
        <button type="button" className={BTN} onClick={() => setEditing(true)}>
          Sửa
        </button>
        <button type="button" className={BTN} title="Hỏi lại / phản biện điểm này với Claude" onClick={onAsk}>
          Hỏi Claude
        </button>
        <div className="ml-auto flex items-center gap-1">
          {f.status === 'dismissed' ? (
            <button type="button" className={BTN_GHOST} onClick={() => onPatch({ status: f.origin === 'carried' ? 'not_fixed' : 'open' })}>
              Khôi phục
            </button>
          ) : (
            f.status !== 'fixed' && (
              <button type="button" className={BTN_GHOST} title="Không đưa vào comment, và vòng sau không kiểm tra lại" onClick={() => onPatch({ status: 'dismissed' })}>
                Bỏ qua
              </button>
            )
          )}
          <CopyButton text={findingClipboard({ ...f, body }, kind)} className={BTN_GHOST} />
        </div>
      </div>
      {here && (
        <div className="border-t border-line px-4 py-2.5">
          {kind === 'doc' ? <FindingConfluence f={f} body={body} docs={docs} onPosted={onPosted} /> : <FindingGithub f={{ ...f, body }} onPosted={onPosted} />}
        </div>
      )}
      {debate && <div className="flex border-t border-line px-4 py-2.5">{debate}</div>}
    </div>
  )
}

/* ── next round ─────────────────────────────────────────────────────────── */

function NextRound({
  item,
  latest,
  canRun,
  templates,
  onQueued,
}: {
  item: ItemView
  latest: RoundView | null
  canRun: boolean
  templates: DocTemplate[]
  onQueued: () => void
}) {
  const [note, setNote] = useState(item.note)
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const up = useDocUpload({
    itemId: item.id,
    canRun,
    onQueued: () => onQueued(),
    templates,
    fallbackTemplate: item.templateId,
    previous: latest?.docs,
  })
  const attach = useAttachments()
  const done = latest?.state === 'done'
  // Tickets and Confluence pages are fetched afresh; only uploaded files carry over as they are.
  const current = (latest?.docs ?? []).filter((d) => item.kind === 'doc' || !isFetched(d))

  const again = () =>
    start(async () => {
      // Review code: PDF mới đính kèm thay bản cũ; không đính kèm gì thì giữ.
      const docs = isCode(item.kind) ? await attach.upload() : []
      if (!docs) return
      const r = await reReviewAction(item.id, note, docs)
      setMsg(r.message)
      if (r.ok) {
        attach.clear()
        onQueued()
      }
    })

  return (
    <div className={CARD + ' border-accent'}>
      <div className="mb-1 text-[13.5px] font-semibold">{done ? (item.selfReview ? 'Sửa xong? Review tiếp' : 'Member đã sửa xong? Review tiếp') : 'Chạy lại'}</div>
      <p className="mb-2 text-[12px] text-ink-2">
        {isCode(item.kind)
          ? done
            ? `Claude sẽ lấy ${item.kind === 'self' ? 'ảnh chụp' : 'commit'} mới nhất, xem phần vừa sửa so với vòng trước, đánh giá lại từng điểm còn mở và chỉ tìm vấn đề mới trong code vừa đổi.${(latest?.docs ?? []).some(isFetched) || item.jira.keys.length || item.sources.length ? ' Ticket Jira / trang Confluence được đọc lại bản mới nhất.' : ''}`
            : `Vòng trước không ra kết quả — chạy lại với ${item.kind === 'self' ? 'ảnh chụp' : 'commit'} mới nhất.`
          : item.sources.length
            ? 'Claude sẽ lấy bản mới nhất của các trang Confluence (cả subpage), so với bản vòng trước, đánh giá lại từng điểm còn mở và đọc thêm trả lời dưới các comment đã gửi. PDF (nếu có) giữ như cũ, hoặc chọn bản mới bên dưới.'
            : 'Tải bản PDF mới lên để Claude so với bản trước và kiểm tra các điểm còn mở — hoặc chạy lại với đúng tài liệu cũ.'}
      </p>
      {item.kind === 'doc' && <div className="mb-2">{up.picker}</div>}
      {isCode(item.kind) && current.length > 0 && (
        <p className="mb-2 text-[12px] text-ink-2">
          Vòng sau vẫn đối chiếu với: {current.map((d) => `${DOC_ROLE_LABEL[d.role]}: ${d.name}`).join(' · ')}
          {attach.count > 0 && <span className="text-warn"> — sẽ được thay bằng {attach.count} file mới bên dưới</span>}
        </p>
      )}
      <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} className={INPUT} placeholder="Ghi chú cho Claude (không bắt buộc)" />
      {isCode(item.kind) &&
        attach.section(
          current.length
            ? 'Tài liệu đã cập nhật? Chọn bản mới — sẽ thay toàn bộ tài liệu cũ cho vòng này và các vòng sau.'
            : 'Mô tả chức năng, TDD… để Claude kiểm tra code có làm đúng và đủ theo tài liệu không.',
        )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {item.kind === 'doc' && (
          <button type="button" className={BTN_PRI} disabled={!up.ready || up.count === 0} onClick={() => void up.submit({ note })}>
            {up.busy ? 'Đang tải lên…' : item.sources.length ? 'Review tiếp với PDF mới + Confluence' : 'Review tiếp với bản mới'}
          </button>
        )}
        <button type="button" className={isCode(item.kind) || item.sources.length ? BTN_PRI : BTN} disabled={busy || !canRun} onClick={again}>
          {isCode(item.kind)
            ? busy && attach.count
              ? 'Đang tải tài liệu…'
              : done
                ? 'Review tiếp'
                : 'Chạy lại'
            : item.sources.length
              ? done
                ? 'Review tiếp (lấy bản mới từ Confluence)'
                : 'Chạy lại (lấy bản mới từ Confluence)'
              : 'Chạy lại với tài liệu cũ'}
        </button>
        {(msg || up.msg) && <span className="text-[12px] text-ink-2">{msg || up.msg}</span>}
      </div>
    </div>
  )
}
