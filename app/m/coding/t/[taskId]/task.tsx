'use client'

import { LoadingPanel } from '@/app/skeleton'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react'

import { cleanCommitMessage } from '@/lib/modules/coding/guard'
import { TASK_STATE_LABEL, type AgentResult, type ItemKind, KIND_LABEL, REVIEW_SEVERITY_LABEL, type ReviewResult, mustFix } from '@/lib/modules/coding/model'
import type { TurnView } from '@/lib/modules/coding/runner'
import { SEVERITY_LABEL, type Severity } from '@/lib/modules/code-review/model'
import type { MateHold, TaskView } from '@/lib/modules/coding/store'

import { Ago, BACK_BTN, BTN, BTN_GHOST, BTN_LG, BTN_LG_PRI, BTN_PRI, CARD, CopyButton, INPUT, Markdown } from '../../../code-review/ui'
import { type CompareWorktree, type LintView, compareWorktreeAction, formatLintAction, lintCheckAction, mockupCodeAction, pickMockupAction, setCompareWorktreeAction, type SincePublish, sincePublishAction, taskTestingAction } from '../../actions'
import type { MockupCode } from '@/lib/modules/coding/mockup-code'
import { askParts } from '@/lib/modules/coding/ask-options'
import { AUTO_TRIES, isFormatPoint } from '@/lib/modules/coding/pr-left'
import { type ChangesView, type TakenState, takenStateAction, checkTakenAction, settleRemockAction, settleTaskAction, branchPlanAction, waitToPairAction, parallelAction, openersAction, outsideAction, acknowledgeOutsideAction, changesAction, chooseDesignAction, chooseMockupAction, type SyncRow, collectMockupsAction, commitAction, docAction, mockupsAction, saveLessonsAction, simScreenshotAction, uiMockupTaskAction, fixCommentsAction, translateCommentsAction, decideQuestionsAction, answersInFlightAction, reviewMarksAction, skippedPointsAction, selfSettledAction, settleAskAction, reviewPointsListAction, dismissPointAction, type ReviewPointView, prCommentsAction, prReviewAction, queuePrReviewAction, type PrReviewView, type PrThread, sendReplyAction, type DocView, openAction, prAction, setTaskLinksAction, publishAction, publishPlanAction, type PublishPlan, pullPageAction, pushAction, reviewAction, docReviewAction, settleKeptPointAction, fixReviewAction, stopAction, talkAction, applyWithheldAction, retryTurnAction, turnsAction, closeDocRoundAction } from '../../actions'
import { ConfirmDialog } from '../../confirm'
import { DiffScreen } from '../../diff-screen'
import { ImpactApply } from '../../impact-apply'
import { CodeStopBanner } from '../../code-stop-banner'
import { DocAsks, DocChange } from '../../doc-change'
import { isCoding } from '@/lib/modules/coding/code-phase'
import { openDocAsks } from '@/lib/modules/coding/doc-asks'
import { type AgentActivity, DocSections } from '../../sections'
import { SyncLine } from '../../[id]/feature'
import { PendingChangesBanner } from '../../pending-changes'
import { ChangeRequestItems } from '../../[id]/changes'
import { StatePill } from '../../home'
import { ZoomImg } from '../../zoom'
import { SdkLocalPanel } from './sdk-local'
import { NO_OPENERS, type Openers, OpenButtons } from '../../open-buttons'
import { Discuss } from './discuss'
import { selfPointId, talkForAgent } from '@/lib/modules/coding/review-talk'

import { PointTalk, type PointTalks, usePointTalks } from './point-talk'
import { HandBackBanner } from './hand-back'
import { PastAnswers } from './past-answers'
import { CodeChanges, TaskProgress, type WorkTab, WorkTabs } from './work-view'
import { currentJob } from '@/lib/modules/coding/turn-job'
import { ResolvePanel } from './resolve-view'
import { SyncPanel } from './sync-view'
import { fullSuitePassed, rerunNote } from '@/lib/modules/coding/test-rerun'
import type { SdkLocalView } from '@/lib/modules/coding/sdk-local'
import { shotLabel } from '../../shot-label'
import { DOC_ROUND_LIMIT } from '@/lib/modules/coding/doc-findings'
import { Help } from '../../help'
import { PrQuick, TaskCases, caseCounts } from '../../testing-view'
import { DepsPanel, RequestsPanel } from '../../deps-view'
import { useOnWorktreeChanged, worktreeChanged } from '../../worktree-event'
import type { TaskTesting } from '@/lib/modules/coding/testing'

type Data = { task: TaskView | null; turns: TurnView[]; pendingFix?: number; blocked?: string; waiting?: number; preparing?: boolean }

/**
 * The tab a task opens on: the one in the link (?tab=testing, ?tab=test from the step Testing), else where the task
 * stands — review once its branch is out, approve while a commit waits, the agent's log while it works. Known at the
 * first render: set from an effect it waited for every load of the page (10 s and more).
 */
function firstTab(t: TaskView | null, asked = ''): WorkTab {
  if (asked === 'testing' || asked === 'test') return 'testing'
  if (asked === 'diff' || asked === 'approve' || asked === 'review' || asked === 'self' || asked === 'result') return asked
  if (t?.state === 'ready') return 'approve'
  const reviewable = t?.mode === 'code' && !t.uiMockup && !!t.branch
  return reviewable && (t.state === 'pr' || t.state === 'pushed' || t.state === 'committed') ? 'review' : 'result'
}

export function TaskScreen({ feature, initial, autoStart, back, shownTitle = '', remock = false, sdkRepo = false, openTab, hold = null, ownerLeft = false }: { /** Taken over from a member who left the work: this member's own now. */ ownerLeft?: boolean; /** A teammate's copy of this task (they took it over): still theirs, or given back. */ hold?: MateHold | null; /** The tab asked in the link (?tab=). */ openTab?: string; /** The task's worktree is the Rust SDK: its test / build steps show from the start, before their data loads. */ sdkRepo?: boolean; feature: { id: number; jiraKey: string; title: string; kind: ItemKind; repos: Array<{ repoId: string; name: string }> }; initial: Data; autoStart?: boolean; back?: { href: string; label: string }; /** A UI mockup task's name with its app, round and screens (stored as «Code UI mockup»). */ shownTitle?: string; /** A UI mockup redone after the description changed, not settled yet. */ remock?: boolean }) {
  const [data, setData] = useState<Data>(initial)
  /** Analysis and investigation read only: no branch, no commit. */
  const investigating = feature.kind === 'investigate' || initial.task?.mode === 'analyze' || initial.task?.mode === 'investigate' || initial.task?.mode === 'doc' || initial.task?.mode === 'lessons' || initial.task?.mode === 'impact' || initial.task?.mode === 'change'
  const analyzing = initial.task?.mode === 'analyze'
  const documenting = initial.task?.mode === 'doc'
  const lessoning = initial.task?.mode === 'lessons'
  const impacting = initial.task?.mode === 'impact'
  const changing = initial.task?.mode === 'change'
  /** Settling an environment's conflict on a resolve branch: its own panel (merge commit, push), no code-task steps. */
  const syncing = initial.task?.mode === 'sync'
  // A resolve or a sync task: conflicts settled by the agent, none of a code task's panels.
  const resolving = initial.task?.mode === 'resolve' || syncing
  /** Starting the agent creates the branch: confirmed in a dialog first. `text` = a message waiting on it. */
  const [branchAsk, setBranchAsk] = useState<{ text: string } | null>(autoStart && !investigating && !initial.task?.worktree ? { text: '' } : null)
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  /** Taken over from a teammate and not started here: their pushed code and PR, read once. undefined = reading. */
  const takenId = initial.task?.fromTeam && initial.task.mode === 'code' && !initial.task.uiMockup && initial.task.branch && !initial.task.worktree ? initial.task.id : 0
  const [takenState, setTaken] = useState<TakenState | null | undefined>(takenId ? undefined : null)
  useEffect(() => {
    if (takenId) void takenStateAction(takenId).then(setTaken, () => setTaken(null))
  }, [takenId])
  /** A code task: its work in tabs (agent result · code · SDK test & build · approve). */
  const [tab, setTab] = useState<WorkTab>(() => firstTab(initial.task, openTab))
  const [sdk, setSdk] = useState<SdkLocalView | null>(null)
  const [openers, setOpeners] = useState<Openers>(NO_OPENERS)
  const treeOf = data.task?.worktree ? data.task.id : 0
  useEffect(() => {
    if (treeOf) void openersAction([treeOf]).then(setOpeners)
  }, [treeOf])
  const [testing, setTesting] = useState<TaskTesting | null>(null)
  const chatBox = useRef<HTMLTextAreaElement>(null)
  // The chat floats over the page (bottom right) and starts folded; documents (analysis, spec, TDD) have
  // feedback per part. Each kind of task remembers the reader's choice.
  const chatPref = `coding.chatbox.${analyzing || documenting ? 'doc' : 'work'}`
  const [chatOpen, setChatOpen] = useState(false)
  useEffect(() => {
    try {
      const v = localStorage.getItem(chatPref)
      if (v) setChatOpen(v === 'open')
    } catch {}
  }, [chatPref])
  // «Trao đổi» (talk with Claude, read-only) or «Giao việc» (messages to the task's agent); the agent asking switches to the latter.
  const [chatMode, setChatMode] = useState<ChatMode>('discuss')
  useEffect(() => {
    try {
      const v = localStorage.getItem('coding.chatmode')
      if (v === 'work' || v === 'discuss') setChatMode(v)
    } catch {}
  }, [])
  useEffect(() => {
    if (initial.task?.state === 'question') setChatMode('work')
  }, [initial.task?.state])
  const pickChatMode = (m: ChatMode) => {
    setChatMode(m)
    try {
      localStorage.setItem('coding.chatmode', m)
    } catch {}
  }
  const toggleChat = (open: boolean) => {
    setChatOpen(open)
    try {
      localStorage.setItem(chatPref, open ? 'open' : 'closed')
    } catch {}
    if (open) setTimeout(() => chatBox.current?.focus(), 50)
  }
  const t = data.task
  const running = Boolean(data.preparing) || t?.state === 'running' || t?.state === 'reviewing' || data.turns.some((x) => (x.role === 'agent' || x.role === 'review') && x.state === 'running')
  // What the agent is doing to the document now — shown above its parts while the user reviews them.
  const live = data.turns.find((x) => (x.role === 'agent' || x.role === 'review') && x.state === 'running')
  const activity: AgentActivity | null = live ? { kind: live.role === 'review' ? 'review' : 'write', since: live.createdAt } : t?.state === 'reviewing' ? { kind: 'review', since: t.updatedAt } : null

  // Once it has run here, the task is as any other.
  const taken = t && !t.worktree && t.state === 'new' ? takenState : null
  const load = useCallback(async () => setData(await turnsAction(initial.task?.id ?? 0)), [initial.task?.id])
  const codeTask = initial.task?.mode === 'code' && !initial.task?.uiMockup
  const loadTesting = useCallback(async () => {
    if (!codeTask) return
    const r = await taskTestingAction(initial.task?.id ?? 0)
    if (r.ok) setTesting(r.data ?? null)
  }, [codeTask, initial.task?.id])
  const reviewTab = !!initial.task && initial.task.mode === 'code' && !initial.task.uiMockup && !investigating && !!data.task?.branch
  const testLeft = testing && testing.coded ? [...testing.cases, ...testing.foreign].filter((c) => c.kind === 'auto' ? c.state !== 'pass' && c.state !== 'skip' : c.state === 'fail').length : 0
  /** «Test & build SDK» lives in the Test tab now: old links and the progress cards land there. */
  const goTab = (x: WorkTab) => setTab(x === 'test' ? 'testing' : x)
  /** Review questions waiting on the user, as the replies panel counts them (it stays mounted under the other tabs). */
  const [asksOpen, setAsksOpen] = useState(0)
  const asks = reviewTab && t?.result?.replies.length ? asksOpen : 0
  /** Answers for the PR's comments written, their code pushed, and not sent yet (same panel). */
  const [toSend, setToSend] = useState(0)
  const unsent = reviewTab && t?.result?.replies.length ? toSend : 0
  // A turn that starts or ends may answer a case (its log read, its rewrite).
  const lastTurn = data.turns.at(-1)
  const turnMark = lastTurn ? `${lastTurn.id}:${lastTurn.state}` : ''
  useEffect(() => {
    void loadTesting()
  }, [loadTesting, turnMark, data.task?.updatedAt, data.task?.state, tab, sdk?.jobs.test?.state, sdk?.jobs.testAll?.state])
  // Read while a turn was just ending: read once more, or the list stays as it was before that turn.
  useEffect(() => {
    if (!testing?.agentBusy || running) return
    const id = setTimeout(() => void loadTesting(), 4000)
    return () => clearTimeout(id)
  }, [testing, running, loadTesting])
  // An investigation creates no branch: "Thêm & cho agent điều tra" starts it straight away.
  const started = useRef(false)
  useEffect(() => {
    if (!autoStart || !investigating || started.current || initial.task?.state !== 'new') return
    started.current = true
    void talkAction(initial.task.id, '').then(async (r) => {
      if (!r.ok) setMsg(r.message)
      await load()
    })
  }, [autoStart, investigating, initial.task, load])
  // Follow the agent at work, and a task waiting in line until its turn comes.
  const inLine = (data.waiting ?? 0) > 0
  // A turn that ends often hands over to the next (review → fix → review): for a moment nothing runs
  // while the next one is being prepared. Keep following a little longer, or the page stops on that moment
  // ("Review còn N điểm chưa ai xử lý" while the agent is in fact fixing them).
  const [grace, setGrace] = useState(false)
  const wasRunning = useRef(running)
  useEffect(() => {
    const ended = wasRunning.current && !running
    wasRunning.current = running
    if (!ended) return
    setGrace(true)
    const id = setTimeout(() => setGrace(false), 30_000)
    return () => clearTimeout(id)
  }, [running])
  useEffect(() => {
    if (!running && !inLine && !grace) return
    const id = setInterval(() => void load(), running ? 2500 : grace ? 3000 : 5000)
    return () => clearInterval(id)
  }, [running, inLine, grace, load])
  // Back on this tab: a commit, push or PR made outside the app meanwhile moves the task on.
  const settles = codeTask && !running && (t?.state === 'ready' || t?.state === 'committed')
  useEffect(() => {
    if (!settles) return
    const again = () => {
      if (document.visibilityState !== 'visible') return
      void settleTaskAction(initial.task?.id ?? 0).then((moved) => (moved ? load() : undefined), () => {})
    }
    // Also when a turn has just ended: one that changed nothing leaves no commit to approve, its answers can go to the PR.
    const soon = setTimeout(again, 3000)
    window.addEventListener('focus', again)
    document.addEventListener('visibilitychange', again)
    return () => {
      clearTimeout(soon)
      window.removeEventListener('focus', again)
      document.removeEventListener('visibilitychange', again)
    }
  }, [settles, initial.task?.id, load])

  if (!t) return <div className={CARD}>Không thấy task.</div>

  const act = (fn: () => Promise<{ ok: boolean; message: string }>) =>
    start(async () => {
      const r = await fn()
      setMsg(r.message)
      await load()
    })

  const lastAgent = [...data.turns].reverse().find((x) => x.role === 'agent' || x.role === 'review')
  const lastReview = [...data.turns].reverse().find((x) => x.role === 'review' && x.state === 'done')?.review ?? null
  // The agent changed the document after that review: its points are about an older version.
  const reviewIdx = data.turns.findLastIndex((x) => x.role === 'review' && x.state === 'done')
  const reviewOutdated = reviewIdx >= 0 && data.turns.slice(reviewIdx + 1).some((x) => x.role === 'agent' && x.state === 'done')
  const result = t.result
  const working = !investigating && t.mode === 'code'

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-col gap-2.5 border-b border-line pb-4">
        {back ? (
          <div className="flex flex-wrap items-center gap-2">
            <Link href={back.href} className={BACK_BTN}>
              ← {back.label}
            </Link>
            <Link href={`/m/coding/${feature.id}`} className="text-[12.5px] text-ink-3 hover:text-ink hover:underline">
              {feature.jiraKey} {feature.title}
            </Link>
          </div>
        ) : (
          <Link href={`/m/coding/${feature.id}`} className={BACK_BTN}>
            ← {feature.jiraKey} {feature.title}
          </Link>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-[21px] font-semibold tracking-tight">
            <span className="font-mono font-normal text-ink-3">{t.keys.join(', ') || t.jiraKey}</span> {shownTitle || t.title}
          </h1>
          {documenting && t.state === 'ready' && (data.pendingFix ?? 0) > 0 ? (
            <span className="rounded-full bg-warn-soft px-2 py-[1px] text-[12px] text-warn">Còn {data.pendingFix} điểm review chưa sửa</span>
          ) : (
            <StatePill s={t.state} mode={t.mode} blocked={t.result?.status === 'blocked'} docStage={t.docStage} docReview={t.docReview} mockup={t.uiMockup} cases={!!t.casesPrev} />
          )}
          <div className="ml-auto flex flex-wrap gap-2">
            <button type="button" className={BTN_LG} disabled={!t.worktree} onClick={() => act(() => openAction(t.id, 'terminal'))}>
              Mở trong Terminal
            </button>
            <Help text="Mở worktree của task trong Terminal để chạy lệnh tay (git, test, rebase…). Chỉ mở cửa sổ, không đổi gì." />
            {t.worktree && <OpenButtons taskId={t.id} openers={openers} className={BTN_LG} />}
            {t.worktree && (
              <Help text="Mở worktree của task bằng trình sửa code (VS Code, hoặc app chọn ở Coding → Cấu hình), Xcode đã cấu hình cho repo (repo iOS), hoặc Claude: Claude Code trong Terminal (phiên mới có sẵn ngữ cảnh task, hoặc tiếp bản sao phiên của agent) / Claude desktop (chép ngữ cảnh để dán). Sửa hay commit ở các app đó, module tự phát hiện là thay đổi ngoài module và báo ở đầu trang." />
            )}
            {running ? (
              <span className="inline-flex items-center gap-1.5">
              <button type="button" className={BTN_LG + ' border-crit/50 text-crit'} disabled={busy} onClick={() => act(() => stopAction(t.id))}>
                Dừng
              </button>
              <Help text="Dừng ngay lượt agent / tự review đang chạy, task chuyển sang «đã dừng». Những gì agent đã sửa giữ nguyên; chi phí đã chạy vẫn tính. Dừng rồi nhắn nếu cần đổi hướng ngay." />
              </span>
            ) : documenting && !['new', 'failed', 'stopped'].includes(t.state) ? (
              // A document finished (or asking, or waiting for its turn) needs no "write on": feedback goes per part, answers via the chat.
              null
            ) : (
              <span className="inline-flex items-center gap-1.5">
              <button
                type="button"
                className={BTN_LG_PRI}
                disabled={busy}
                onClick={() =>
                  act(async () => {
                    const r = await talkAction(t.id, '')
                    if (r.needsBranch) setBranchAsk({ text: '' })
                    return r.needsBranch ? { ok: true, message: '' } : r
                  })
                }
              >
                {changing ? 'Phân tích lại' : impacting ? 'Quét lại' : lessoning ? 'Rút bài học lại' : documenting ? (t.state === 'new' ? 'Cho agent viết' : 'Chạy lại agent') : analyzing ? (t.state === 'new' ? 'Cho agent phân tích' : 'Phân tích lại') : investigating ? (t.state === 'new' ? 'Cho agent điều tra' : 'Điều tra lại') : t.state === 'new' ? (taken?.commits ? 'Checkout & kiểm tra' : 'Cho agent làm') : 'Cho agent làm tiếp'}
              </button>
              <Help
                text={
                  changing
                    ? 'Chạy lại agent thay đổi: tìm lại mọi chỗ trong tài liệu / task phải sửa theo yêu cầu thay đổi này. Một lượt agent, tốn token.'
                    : impacting
                      ? 'Quét lại ảnh hưởng của code mới trên master lên nhánh của việc. Chỉ đọc code; một lượt agent, tốn token.'
                      : lessoning
                        ? 'Cho agent rút bài học lại từ việc này. Bài học chỉ được lưu khi bạn chọn và bấm lưu; một lượt agent, tốn token.'
                        : documenting
                          ? 'Cho agent viết (lại) tài liệu trong thư mục chung — chỉ đọc code, không sửa. Một lượt agent, tốn token; xong thì bạn duyệt từng phần.'
                          : analyzing
                            ? 'Agent đọc ticket, docs/refs và code mọi repo rồi viết bản phân tích + gợi ý chia task vào thư mục chung. Không sửa code; một lượt agent, tốn token.'
                            : investigating
                              ? 'Agent đọc ticket, thông tin bạn dán và code mới nhất trên origin rồi viết báo cáo vào thư mục chung. Không sửa code; một lượt agent, tốn token.'
                              : taken?.commits
                                ? `Checkout nhánh ${taken.member} đã push, rồi agent chỉ đọc: code so với TDD, comment trên PR, phần còn lại. Không sửa code; xong thì hỏi bạn làm tiếp phần nào. Một lượt agent, tốn token.`
                                : 'Agent code trong worktree của task: viết test, code, chạy test rồi dừng chờ bạn duyệt — không tự commit / push. Lần đầu app hỏi xác nhận tạo nhánh + worktree. Một lượt agent, tốn token.'
                }
              />
              </span>
            )}
          </div>
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-ink-3">
          <span>{KIND_LABEL[feature.kind]}</span>
          {feature.repos.length > 0 && !analyzing && <span>{feature.repos.find((r) => r.repoId === t.repoId)?.name ?? feature.repos[0].name}</span>}
          {documenting ? <span>{t.docKind === 'spec' ? 'mô tả chức năng' : 'tài liệu TDD'} · chỉ đọc code</span> : analyzing ? <span>chỉ đọc · mọi repo của việc này</span> : investigating ? <span className="font-mono">chỉ đọc origin/{t.baseRef}</span> : <span className="font-mono">{t.branch}</span>}
          {!investigating && <span className="font-mono">← {t.baseRef}</span>}
          {t.worktree && <span className="font-mono">{t.worktree}</span>}
          <span>Chi phí ${t.costUsd.toFixed(2)}</span>
        </div>
        {msg && <div className="text-[12.5px] text-ink-2">{msg}</div>}
        {!running && (data.waiting ?? 0) > 0 && (
          <div className="flex items-center gap-2 rounded-md border border-blue-ink/40 bg-blue-soft px-3 py-2 text-[12.5px] text-blue-ink">
            <span className="size-2 animate-pulse rounded-full bg-blue-ink" aria-hidden />
            Đang xếp hàng chờ agent (thứ {data.waiting}) — tự chạy khi có agent rảnh
          </div>
        )}
        {!running && data.blocked && (
          <div className="flex flex-wrap items-center gap-2 rounded-md border border-crit/40 bg-crit-soft px-3 py-2 text-[12.5px]">
            <span className="min-w-0 flex-1">{data.blocked}</span>
            {/giới hạn \$/.test(data.blocked) && (
              <a href="/m/coding?view=config" className={BTN}>
                Tăng giới hạn chi phí →
              </a>
            )}
          </div>
        )}
        {!running && t.state === 'failed' && t.result?.status === 'blocked' && lastAgent?.role === 'agent' && lastAgent.state === 'done' && (
          <div className="flex flex-wrap items-center gap-2 rounded-md border border-warn/50 bg-warn-soft px-3 py-2 text-[12.5px]">
            <span className="min-w-0 flex-1">
              <b className="text-warn">⚠ Agent bị vướng, không làm tiếp được:</b> {t.result.summary.split('\n')[0].slice(0, 300)}
            </span>
            <button type="button" className={BTN_PRI} onClick={() => toggleChat(true)}>
              Trả lời / gỡ vướng
            </button>
          </div>
        )}
        {!running && t.state === 'failed' && lastAgent?.role === 'agent' && (lastAgent.state === 'failed' || lastAgent.state === 'lost') && (
          <div className="flex flex-wrap items-center gap-2 rounded-md border border-crit/40 bg-crit-soft px-3 py-2 text-[12.5px]">
            <span className="min-w-0 flex-1">
              <b className="text-crit">⚠ Lượt agent vừa rồi {lastAgent.state === 'lost' ? 'bị ngắt' : 'bị lỗi'}:</b> {lastAgent.message || 'dừng mà không rõ lý do.'}
            </span>
            <button
              type="button"
              className={BTN_PRI}
              disabled={busy}
              onClick={() =>
                start(async () => {
                  const r = await retryTurnAction(t.id, lastAgent.id)
                  setMsg(r.ok ? '' : r.message)
                  await load()
                })
              }
            >
              Gửi lại yêu cầu này
            </button>
            <Help text="Chạy lại lượt agent vừa lỗi / bị ngắt với đúng (các) tin nhắn của lượt đó. Một lượt agent mới, tốn token." />
            {!chatOpen && (
              <button type="button" className={BTN} onClick={() => toggleChat(true)}>
                Xem trao đổi
              </button>
            )}
          </div>
        )}
        {!running && (data.pendingFix ?? 0) > 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-md border border-warn/40 bg-warn-soft px-3 py-2 text-[12.5px]">
            <span className="min-w-0 flex-1 truncate" title="Agent không tự chạy, hoặc đã hết số vòng tự review ↔ sửa">⚠ Review còn {data.pendingFix} điểm chưa ai xử lý</span>
            <button
              type="button"
              className={BTN_PRI}
              disabled={busy}
              onClick={() =>
                start(async () => {
                  const r = await fixReviewAction(t.id)
                  setMsg(r.ok ? '' : r.message)
                  await load()
                })
              }
            >
              Cho agent sửa theo review
            </button>
            <Help text="Chạy một lượt agent sửa các điểm phải sửa của lần tự review gần nhất — dùng khi agent không tự sửa (chạm giới hạn chi phí, hết số vòng tự review ↔ sửa). Tốn token." />
          </div>
        )}
        {!ownerLeft && <HandBackBanner task={t} hold={hold} running={running} onChanged={load} />}
      </header>

      {(analyzing || documenting) && <PendingChangesBanner featureId={feature.id} doc={analyzing ? { kind: 'analysis' } : { kind: t.docKind === 'spec' ? 'spec' : 'tdd', repoId: t.repoId }} />}

      {isCoding(t) && <CodeStopBanner featureId={t.featureId} />}

      {(t.mode === 'code' || t.mode === 'investigate') && <DocAsks code={isCoding(t)} taskId={t.id} featureId={t.featureId} asks={openDocAsks(data.turns, t.docCrs)} onChanged={load} />}

      {/* The document and the chat side by side use the whole screen (see `main:has([data-wide])` in globals.css). */}
      <div data-wide hidden />
      <div className="flex flex-wrap items-start gap-4">
        <div className="flex min-w-0 flex-[999_1_620px] flex-col gap-4">
          {working ? (
            <>
              <TaskProgress task={t} takenFrom={taken?.commits ? taken.member : ''} running={running} review={lastReview} sdk={sdk} testing={testing} sdkRepo={sdkRepo} onGo={goTab} />
              {!t.uiMockup && <DepsPanel featureId={feature.id} focus={t.id} stamp={`${t.state}-${running}-${t.updatedAt}`} />}
              {!investigating && t.branch && <TaskSyncBanner featureId={feature.id} taskId={t.id} />}
              {!investigating && t.mode === 'code' && t.worktree && t.state !== 'merged' && <OutsideBanner taskId={t.id} stamp={t.updatedAt} running={running} onChanged={load} />}
              {!investigating && !t.uiMockup && t.mode === 'code' && t.state !== 'merged' && <MockupCodeBanner featureId={feature.id} task={t} onChanged={load} />}
              <WorkTabs
                tab={tab}
                onTab={goTab}
                tabs={[
                  // Most used first: the PR's review, the code, the commit; tests folded; the agent's log last.
                  ...(reviewTab ? [{ id: 'review' as const, icon: '💬', label: 'Review PR', badge: asks ? `${asks} câu hỏi chờ bạn` : unsent ? `${unsent} trả lời chưa gửi` : undefined, tone: 'warn' as const }] : []),
                  { id: 'diff', icon: '⇄', label: 'Thay đổi code' },
                  { id: 'self', icon: '◎', label: 'Tự review', badge: lastReview && mustFix(lastReview).length ? `${mustFix(lastReview).length} phải sửa` : undefined, tone: 'warn' },
                  { id: 'approve', icon: '✓', label: 'Duyệt & commit', badge: t.state === 'ready' ? 'chờ bạn' : undefined, tone: 'warn' },
                  ...(!t.uiMockup ? [{ id: 'testing' as const, icon: '🧪', label: 'Test', badge: testing?.rerun ? `đang chạy ${testing.rerun.count} case` : testLeft ? `${testLeft} cần xử lý` : testing?.coded && !testing.pushBlocked ? 'auto pass' : undefined, tone: testing?.rerun || testLeft ? ('warn' as const) : ('good' as const) }] : []),
                  { id: 'result', icon: running ? '●' : '≡', label: running ? 'Agent đang làm' : 'Nhật ký agent', badge: running ? currentJob(data.turns).now.replace(/^đang /, '') : undefined, quiet: !running },
                ]}
              />
              {asks > 0 && tab !== 'review' && (
                <div className="flex flex-wrap items-center gap-2 rounded-md border border-warn/40 bg-warn-soft px-3 py-2 text-[12.5px]">
                  <span className="min-w-0 flex-1">
                    ❓ <b>Agent hỏi bạn {asks} câu</b> về comment review{running ? ' — trả lời được ngay, agent đọc sau lượt đang chạy' : ''}
                  </span>
                  <button type="button" className={BTN_PRI} onClick={() => setTab('review')}>
                    Trả lời
                  </button>
                </div>
              )}
              {unsent > 0 && tab !== 'review' && (
                <div className="flex flex-wrap items-center gap-2 rounded-md border border-warn/40 bg-warn-soft px-3 py-2 text-[12.5px]">
                  <span className="min-w-0 flex-1">
                    💬 <b>Code đã push, còn {unsent} comment trên PR chưa trả lời.</b> Câu trả lời đã soạn sẵn, bạn xem rồi gửi.
                  </span>
                  <button type="button" className={BTN_PRI} onClick={() => setTab('review')}>
                    Xem & gửi
                  </button>
                </div>
              )}
              <div className={tab === 'result' ? 'flex flex-col gap-4' : 'hidden'}>
              {/* What it was told, above what it does: an answer «B» can be a fix. */}
              {reviewTab && running && <PastAnswers taskId={t.id} stamp={`${running}-${data.turns.length}`} pendingOnly />}
              {documenting && running && lastAgent && <Activity turn={lastAgent} />}
              {documenting ? (
                <DocPanel task={t} review={reviewOutdated ? null : lastReview} reviewOutdated={reviewOutdated} onChanged={load} activity={activity} />
              ) : running && lastAgent ? (
                <Activity turn={lastAgent} />
              ) : result && changing ? (
                <>
                <Link href={`/m/coding/${feature.id}/changes`} className="self-start text-[12.5px] text-accent-ink hover:underline">
                  ← Danh sách thay đổi yêu cầu của việc này
                </Link>
                <ChangeRequestItems featureId={feature.id} taskId={t.id} />
                <section className={CARD + ' flex flex-col gap-2.5'}>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-[14px] font-semibold">Ảnh hưởng của thay đổi yêu cầu</h2>

                  </div>
                  <div className="rounded-md bg-surface-2 px-3 py-2 text-[13.5px] leading-relaxed">{result.summary}</div>
                  <details>
                    <summary className="cursor-pointer text-[12.5px] text-ink-2">Báo cáo ảnh hưởng đầy đủ</summary>
                    <div className="mt-2">{result.report && <Markdown text={result.report} doc />}</div>
                  </details>
                </section>
                </>
              ) : result && impacting ? (
                <ImpactCard result={result} feature={feature} task={t} />
              ) : result && lessoning ? (
                <LessonsCard result={result} feature={feature} />
              ) : result && analyzing ? (
                <AnalysisCard result={result} feature={feature} body={<DocSections target={{ kind: 'analysis', featureId: feature.id }} agentBusy={t.state === 'running'} activity={activity} version={t.updatedAt} onAgentDone={() => void load()} />} />
              ) : result && investigating ? (
                <ReportCard result={result} feature={feature} task={t} />
              ) : result ? (
                <ResultCard result={result} sdk={sdk} />
              ) : lastAgent?.state === 'failed' || lastAgent?.state === 'lost' ? (
                <div className={CARD + ' text-[12.5px] text-crit'}>{lastAgent.message || 'Agent dừng.'}</div>
              ) : taken === undefined ? (
                <LoadingPanel title="Tình trạng task nhận lại" lines={3} note="Đang đọc nhánh và PR của đồng đội…" />
              ) : taken?.commits ? (
                <TakenCard v={taken} busy={busy} onCheck={() => setBranchAsk({ text: '' })} />
              ) : (
                <div className={CARD + ' text-[13px] text-ink-2'}>
                  {analyzing
                    ? 'Agent chưa chạy. Bấm “Cho agent phân tích” — agent đọc ticket, tài liệu trong docs/refs, code mọi repo (và repo tham khảo), rồi viết bản phân tích + đề xuất chia task. Không sửa code.'
                    : investigating
                    ? 'Agent chưa chạy. Bấm “Cho agent điều tra” — agent đọc ticket, thông tin bạn dán, code ở bản mới nhất trên origin rồi viết báo cáo (không sửa code).'
                    : 'Agent chưa chạy. Bấm “Cho agent làm” — agent đọc ngữ cảnh, viết test trước, code, chạy test rồi dừng chờ bạn duyệt.'}
                </div>
              )}

              {!investigating && t.mode === 'code' && !t.uiMockup && <RequestsPanel task={t} onSent={() => void load()} />}
              {!investigating && t.mode === 'code' && !t.uiMockup && t.state !== 'merged' && <TaskLinks task={t} onChanged={load} />}
              {t.uiMockup && (
                <div className="flex flex-wrap items-center gap-2 rounded-md border border-blue/40 bg-blue-soft/40 px-3 py-2 text-[12.5px]">
                  <span className="min-w-0 flex-1 truncate" title="Ảnh agent chụp (.mockups/) được tự lấy vào docs/mockups/ khi xong lượt">Ảnh mockup tự lấy vào docs/mockups/ khi xong lượt</span>
                  <button type="button" className={BTN + ' ml-auto'} disabled={busy} onClick={() => act(() => collectMockupsAction(t.id))}>
                    Lấy ảnh lại
                  </button>
                  <Help text="Lấy lại ảnh agent để trong .mockups/ của worktree (HTML được dựng thành ảnh iPhone) vào docs/mockups/ của thư mục chung. Không chạy agent — dùng khi ảnh chưa tự lấy sau lượt." />
                </div>
              )}
              {t.uiMockup && remock && <RemockSettle task={t} running={running} />}
              {t.uiMockup && <MockupOptions task={t} running={running} onChanged={load} />}
              {t.uiMockup && <MockupsPanel featureId={t.featureId} onChanged={load} />}
              </div>
              {reviewTab && (
                <div className={tab === 'review' ? 'flex flex-col gap-4' : 'hidden'}>
                  {/* What waits for the user first (questions, replies to send), then how the PR stands. */}
                  {t.result && t.result.replies.length > 0 && <RepliesPanel taskId={t.id} replies={t.result.replies} running={running} unpushed={t.state === 'ready' || t.state === 'committed'} onStarted={load} onAsks={setAsksOpen} onUnsent={setToSend} />}
                  <PastAnswers taskId={t.id} stamp={`${running}-${data.turns.length}`} />
                  {/* The PR stays open while a new change waits for commit / push: its review card stays too. */}
                  {!running && (t.state === 'pr' || t.state === 'pushed' || t.state === 'ready' || t.state === 'committed') && (
                    <PrReviewPanel taskId={t.id} uiMockup={Boolean(t.uiMockup)} unpushed={t.state === 'ready' || t.state === 'committed'} handled={t.result?.replies.length ?? 0} onStarted={load} />
                  )}
                  {running && !t.result?.replies.length && <div className={CARD + ' text-[12.5px] text-ink-3'}>Agent đang làm — khung review PR hiện lại khi agent xong lượt (xem ở «Agent đang làm»).</div>}
                  {!running && t.state !== 'pr' && !(t.state === 'pushed' || t.state === 'ready' || t.state === 'committed') && !t.result?.replies.length && (
                    <div className={CARD + ' text-[12.5px] text-ink-3'}>Chưa có PR — push nhánh và tạo PR Draft ở «Duyệt & commit» để Copilot / Code review xem code.</div>
                  )}
                </div>
              )}
              <div className={tab === 'diff' ? 'flex flex-col gap-4' : 'hidden'}>
                {t.worktree ? <CodeChanges taskId={t.id} version={t.updatedAt} /> : <div className={CARD + ' text-[12.5px] text-ink-3'}>Chưa có nhánh — cho agent làm trước.</div>}
                {t.worktree && t.mode === 'code' && !t.uiMockup && t.state !== 'merged' && <ComparePanel taskId={t.id} running={running} />}
              </div>
              {!t.uiMockup && (
                <div className={tab === 'testing' ? 'flex flex-col gap-4' : 'hidden'}>
                  <section id="step-cases" className={CARD + ' flex scroll-mt-24 flex-col gap-2'}>
                    <div className="flex items-center gap-2">
                      <h2 className="text-[14px] font-semibold">Case cần kiểm</h2>
                      <Help text="Case test của task: Auto (agent / app chạy) và Manual (bạn test trên máy). Case test chung với task khác (vd SDK + iOS) hiện ở cả hai task. Push và PR Draft cần mọi case Auto đã Pass hoặc bỏ qua có lý do; chuyển PR sang Ready for review cần cả case Manual. Toàn bộ task của việc: bước Testing ở trang việc." align="left" />
                      <Link href={`/m/coding/${feature.id}?step=testing`} className="ml-auto text-[12px] text-accent-ink hover:underline">
                        Testing cả việc →
                      </Link>
                    </div>
                    {testing ? <TaskCases t={testing} featureId={feature.id} showHeader={false} onChanged={() => void Promise.all([load(), loadTesting()])} compact /> : <LoadingPanel bare lines={4} note="Đang đọc case test…" />}
                  </section>
                  {/* The SDK's own test / build (app runs it in the worktree): under the cases it settles. */}
                  {t.worktree && t.state !== 'merged' && <SdkLocalPanel taskId={t.id} agentRunning={running} onView={setSdk} />}
                </div>
              )}
              <div className={tab === 'self' ? 'flex flex-col gap-4' : 'hidden'}>
                <SelfReview task={t} review={lastReview} turns={data.turns} onDone={async () => (await load(), await loadTesting())} card />
              </div>
              <div className={tab === 'approve' ? 'flex flex-col gap-4' : 'hidden'}>
                {!investigating && t.uiMockup && t.state === 'pushed' && <MockupShared task={t} />}
                {!investigating && (t.state === 'pr' || t.state === 'merged' || (t.state === 'pushed' && !t.uiMockup)) && <PrPanel taskId={t.id} state={t.state} base={t.baseRef} uiMockup={t.uiMockup} held={t.uiMockup ? null : (testing?.pushBlocked ?? null)} readyHeld={t.uiMockup ? null : (testing?.prBlocked ?? null)} onChanged={load} />}
              {!investigating && !running && t.worktree && (t.state === 'ready' || t.state === 'committed' || t.state === 'stopped' || t.state === 'failed' || t.state === 'pushed' || t.state === 'pr') && (
                <Approve task={t} review={lastReview} testing={testing} sdk={sdk} onDone={async () => (await load(), await loadTesting())} onAskFix={() => toggleChat(true)} onGoTesting={() => setTab('testing')} reviewTab />
              )}
              </div>
            </>
          ) : (
            <>
              {resolving && !syncing && <ResolvePanel taskId={t.id} running={running} stamp={String(t.updatedAt)} onChanged={load} />}
              {syncing && <SyncPanel taskId={t.id} running={running} stamp={String(t.updatedAt)} onChanged={load} />}
              {/* A document / an analysis already written stays in view while the agent works on it (a part fixed, a talk
                  answered): what it is doing shows above, not instead of it. */}
              {(documenting || (analyzing && result)) && running && lastAgent && <Activity turn={lastAgent} />}
              {documenting ? (
                <DocPanel task={t} review={reviewOutdated ? null : lastReview} reviewOutdated={reviewOutdated} onChanged={load} activity={activity} />
              ) : running && lastAgent && !(analyzing && result) ? (
                <Activity turn={lastAgent} />
              ) : result && changing ? (
                <>
                <Link href={`/m/coding/${feature.id}/changes`} className="self-start text-[12.5px] text-accent-ink hover:underline">
                  ← Danh sách thay đổi yêu cầu của việc này
                </Link>
                <ChangeRequestItems featureId={feature.id} taskId={t.id} />
                <section className={CARD + ' flex flex-col gap-2.5'}>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-[14px] font-semibold">Ảnh hưởng của thay đổi yêu cầu</h2>

                  </div>
                  <div className="rounded-md bg-surface-2 px-3 py-2 text-[13.5px] leading-relaxed">{result.summary}</div>
                  <details>
                    <summary className="cursor-pointer text-[12.5px] text-ink-2">Báo cáo ảnh hưởng đầy đủ</summary>
                    <div className="mt-2">{result.report && <Markdown text={result.report} doc />}</div>
                  </details>
                </section>
                </>
              ) : result && impacting ? (
                <ImpactCard result={result} feature={feature} task={t} />
              ) : result && lessoning ? (
                <LessonsCard result={result} feature={feature} />
              ) : result && analyzing ? (
                <AnalysisCard result={result} feature={feature} body={<DocSections target={{ kind: 'analysis', featureId: feature.id }} agentBusy={t.state === 'running'} activity={activity} version={t.updatedAt} onAgentDone={() => void load()} />} />
              ) : result && investigating ? (
                <ReportCard result={result} feature={feature} task={t} />
              ) : result ? (
                <ResultCard result={result} sdk={sdk} />
              ) : lastAgent?.state === 'failed' || lastAgent?.state === 'lost' ? (
                <div className={CARD + ' text-[12.5px] text-crit'}>{lastAgent.message || 'Agent dừng.'}</div>
              ) : (
                <div className={CARD + ' text-[13px] text-ink-2'}>
                  {analyzing
                    ? 'Agent chưa chạy. Bấm “Cho agent phân tích” — agent đọc ticket, tài liệu trong docs/refs, code mọi repo (và repo tham khảo), rồi viết bản phân tích + đề xuất chia task. Không sửa code.'
                    : investigating
                    ? 'Agent chưa chạy. Bấm “Cho agent điều tra” — agent đọc ticket, thông tin bạn dán, code ở bản mới nhất trên origin rồi viết báo cáo (không sửa code).'
                    : resolving
                    ? 'Agent chưa chạy. Bấm “Cho agent làm” — app tách nhánh resolve từ nhánh của việc, merge môi trường vào, agent sửa conflict rồi dừng chờ bạn duyệt commit merge.'
                    : 'Agent chưa chạy. Bấm “Cho agent làm” — agent đọc ngữ cảnh, viết test trước, code, chạy test rồi dừng chờ bạn duyệt.'}
                </div>
              )}

              {!investigating && t.mode === 'code' && !t.uiMockup && <RequestsPanel task={t} onSent={() => void load()} />}
              {!investigating && t.mode === 'code' && !t.uiMockup && t.state !== 'merged' && <TaskLinks task={t} onChanged={load} />}
              {!investigating && !resolving && t.branch && <TaskSyncBanner featureId={feature.id} taskId={t.id} />}
              {!investigating && !t.uiMockup && t.mode === 'code' && t.state !== 'merged' && <MockupCodeBanner featureId={feature.id} task={t} onChanged={load} />}
              {t.uiMockup && (
                <div className="flex flex-wrap items-center gap-2 rounded-md border border-blue/40 bg-blue-soft/40 px-3 py-2 text-[12.5px]">
                  <span className="min-w-0 flex-1 truncate" title="Ảnh agent chụp (.mockups/) được tự lấy vào docs/mockups/ khi xong lượt">Ảnh mockup tự lấy vào docs/mockups/ khi xong lượt</span>
                  <button type="button" className={BTN + ' ml-auto'} disabled={busy} onClick={() => act(() => collectMockupsAction(t.id))}>
                    Lấy ảnh lại
                  </button>
                  <Help text="Lấy lại ảnh agent để trong .mockups/ của worktree (HTML được dựng thành ảnh iPhone) vào docs/mockups/ của thư mục chung. Không chạy agent — dùng khi ảnh chưa tự lấy sau lượt." />
                </div>
              )}
              {t.uiMockup && remock && <RemockSettle task={t} running={running} />}
              {t.uiMockup && <MockupOptions task={t} running={running} onChanged={load} />}
              {t.uiMockup && <MockupsPanel featureId={t.featureId} onChanged={load} />}
              {!investigating && !resolving && t.result && t.result.replies.length > 0 && <RepliesPanel taskId={t.id} replies={t.result.replies} running={running} unpushed={t.state === 'ready' || t.state === 'committed'} onStarted={load} />}
              {!investigating && !resolving && !running && (t.state === 'pr' || t.state === 'pushed' || t.state === 'ready' || t.state === 'committed') && t.branch && (
                <PrReviewPanel taskId={t.id} unpushed={t.state === 'ready' || t.state === 'committed'} handled={t.result?.replies.length ?? 0} onStarted={load} />
              )}

              {!investigating && t.uiMockup && t.state === 'pushed' && <MockupShared task={t} />}
                {!investigating && !resolving && (t.state === 'pr' || t.state === 'merged' || (t.state === 'pushed' && !t.uiMockup)) && <PrPanel taskId={t.id} state={t.state} base={t.baseRef} uiMockup={t.uiMockup} held={t.uiMockup ? null : (testing?.pushBlocked ?? null)} readyHeld={t.uiMockup ? null : (testing?.prBlocked ?? null)} onChanged={load} />}
              {!investigating && !resolving && !running && t.worktree && (t.state === 'ready' || t.state === 'committed' || t.state === 'stopped' || t.state === 'failed' || t.state === 'pushed' || t.state === 'pr') && (
                <Approve task={t} review={lastReview} testing={testing} sdk={sdk} onDone={async () => (await load(), await loadTesting())} onAskFix={() => toggleChat(true)} onGoTesting={() => setTab('testing')} />
              )}
            </>
          )}
        </div>

        {chatOpen && chatMode === 'discuss' ? (
          <Discuss
            taskId={t.id}
            switcher={<ChatSwitch mode={chatMode} onMode={pickChatMode} />}
            onFold={() => toggleChat(false)}
            onTab={(x) => setTab(x as WorkTab)}
            onNeedsBranch={(text) => setBranchAsk({ text })}
            agentRunning={running || inLine}
            onRan={load}
          />
        ) : chatOpen ? (
          <Chat task={t} turns={data.turns} running={running} box={chatBox} onSent={load} onNeedsBranch={(text) => setBranchAsk({ text })} onFold={() => toggleChat(false)} switcher={<ChatSwitch mode={chatMode} onMode={pickChatMode} />} />
        ) : (
          // Folded: a tab at the bottom right — louder when the agent is asking something.
          <button
            type="button"
            onClick={() => toggleChat(true)}
            title="Trao đổi với Claude / giao việc cho agent"
            aria-label="Mở khung trao đổi"
            className={
              'fixed right-5 bottom-5 z-40 flex h-[52px] items-center justify-center gap-2 rounded-full border text-[13px] font-medium shadow-lg ' +
              (t.state === 'question' ? 'border-warn bg-warn-soft px-4 text-ink' : 'w-[52px] border-line-strong bg-surface text-ink hover:border-accent')
            }
          >
            <span aria-hidden className="text-[20px]">💬</span>
            {t.state === 'question' && 'Agent đang hỏi — trả lời'}
            {data.turns.length > 0 && <span className="absolute -top-1 -right-1 rounded-full bg-accent px-1.5 text-[11px] text-white">{data.turns.length}</span>}
            {running && <span className="absolute -bottom-0.5 -left-0.5 size-3 animate-pulse rounded-full border-2 border-surface bg-accent" aria-label="agent đang chạy" />}
          </button>
        )}
      </div>

      {branchAsk && (
        <BranchConfirm
          taskId={t.id}
          text={branchAsk.text}
          takenFrom={taken?.commits ? taken.member : ''}
          onClose={() => setBranchAsk(null)}
          onStarted={async (m) => {
            setBranchAsk(null)
            setMsg(m)
            await load()
          }}
        />
      )}
    </div>
  )
}

/* ── what the agent is doing ────────────────────────────────────────────── */

function Activity({ turn }: { turn: TurnView }) {
  return (
    <section aria-labelledby="act-h" className={CARD + ' flex flex-col gap-2'}>
      <div className="flex items-center gap-2">
        <h2 id="act-h" className="text-[14px] font-semibold">
          {turn.role === 'review' ? 'Reviewer đang soát thay đổi' : 'Agent đang làm gì'}
        </h2>
        <span className="flex items-center gap-1.5 text-[12px] text-accent-ink">
          <span className="size-1.5 animate-pulse rounded-full bg-accent" />
          cập nhật trực tiếp · bắt đầu <Ago epoch={turn.createdAt} />
        </span>
      </div>
      {turn.activity.length === 0 ? (
        <div className="text-[12.5px] text-ink-3">Đang chuẩn bị worktree / khởi động agent…</div>
      ) : (
        <ol className="flex max-h-[520px] flex-col gap-1 overflow-y-auto font-mono text-[12px]">
          {turn.activity.map((a, i) => (
            <li key={i} className={a.kind === 'error' ? 'text-crit' : a.kind === 'text' ? 'whitespace-pre-wrap font-sans text-[12.5px] text-ink' : 'text-ink-2'}>
              {a.text}
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}

function ResultCard({ result: r, sdk }: { result: AgentResult; sdk: SdkLocalView | null }) {
  const settled = !!r.tests?.failed && fullSuitePassed(sdk)
  return (
    <section aria-labelledby="res-h" className={CARD + ' flex flex-col gap-2.5'}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="res-h" className="text-[14px] font-semibold">
          Agent báo lại
        </h2>
        {r.tests && (
          <span className={'rounded-full px-2 py-[1px] text-[12px] ' + (r.tests.failed && !settled ? 'bg-crit-soft text-crit' : 'bg-good-soft text-good')}>
            {settled ? rerunNote(sdk, r.tests.failed) : `test ${r.tests.passed}/${r.tests.passed + r.tests.failed} qua`}
          </span>
        )}
      </div>
      <Markdown text={r.summary} doc />
      {r.tests?.note && <div className="text-[12.5px] text-ink-2">{r.tests.note}</div>}
      {r.tests?.command && <div className="truncate font-mono text-[11.5px] text-ink-3">$ {r.tests.command}</div>}
    </section>
  )
}

function DocPanel({ task: t, review, reviewOutdated = false, onChanged, activity }: { task: TaskView; review: ReviewResult | null; reviewOutdated?: boolean; onChanged: () => Promise<void>; activity: AgentActivity | null }) {
  const [doc, setDoc] = useState<DocView | null>(null)
  const [err, setErr] = useState('')
  const [mode, setMode] = useState<'update' | 'create'>('update')
  const [url, setUrl] = useState('')
  /** create: the new page's title · update: only when the user wants to rename the page. */
  const [newTitle, setNewTitle] = useState('')
  const [rename, setRename] = useState('')
  const title = mode === 'create' ? newTitle : rename
  const [plan, setPlan] = useState<PublishPlan | null>(null)
  const [takeOver, setTakeOver] = useState(false)
  const [planErr, setPlanErr] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  /** Parts of the document the user has not approved yet; publishing waits for them. */
  const [left, setLeft] = useState<number | null>(null)

  const load = useCallback(async () => {
    const r = await docAction(t.id)
    if (r.ok && r.doc) {
      setDoc(r.doc)
      setErr('')
      const target = r.doc.publish?.target
      if (r.doc.publish?.url) setUrl((u) => u || r.doc!.publish!.url)
      else if (target) {
        // The page chosen beforehand (step screen): update it, or create under it.
        setMode(target.mode)
        setUrl((u) => u || target.url)
        if (target.mode === 'create' && target.newTitle) setNewTitle((x) => x || target.newTitle!)
      } else setMode((m) => (m === 'update' && !url ? 'create' : m))
      setNewTitle((x) => x || r.doc!.title)
    } else setErr(r.message)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t.id])
  useEffect(() => {
    void load()
  }, [load, t.updatedAt, t.state])

  const check = () =>
    start(async () => {
      setPlanErr('')
      setTakeOver(false)
      const r = await publishPlanAction(t.id, { mode, url, title })
      if (r.ok && r.plan) setPlan(r.plan)
      else setMsg(r.message)
    })
  const publish = () =>
    start(async () => {
      const r = await publishAction(t.id, plan!, takeOver, Boolean(doc?.published))
      if (!r.ok) return setPlanErr(r.message)
      setPlan(null)
      setMsg(r.message)
      await load()
      await onChanged()
    })
  const pull = () =>
    start(async () => {
      const r = await pullPageAction(t.id)
      setPlan(null)
      setMsg(r.ok ? 'Đã kéo bản trên Confluence về docs/refs/ — agent đang gộp vào tài liệu.' : r.message)
      await onChanged()
    })

  if (err) return <div className={CARD + ' text-[12.5px] text-crit'}>{err}</div>
  if (!doc) return <div className={CARD + ' text-[12.5px] text-ink-3'}>Đang đọc tài liệu…</div>
  // The agent is writing or reviewing the document (a merge of the page pulled back, too): what is there is not final.
  const agentBusy = Boolean(activity) || t.state === 'running' || t.state === 'reviewing'
  const fixes = review ? mustFix(review).length : 0

  return (
    <div className="flex flex-col gap-4">
      <section aria-labelledby="doc-h" className={CARD + ' flex flex-col gap-2.5'}>
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="doc-h" className="text-[14px] font-semibold">
            {doc.title}
          </h2>
          {doc.text ? (
            doc.published ? (
              <span className="rounded-full bg-good-soft px-2 py-[1px] text-[12px] font-medium text-good">
                ✓ Đã đăng lên Confluence{doc.publish?.at ? ` — bản ${doc.publish.version}, lúc ${new Date(doc.publish.at).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })}` : ''}
                {doc.publish?.url && (
                  <a href={doc.publish.url} target="_blank" rel="noreferrer" className="ml-1 underline">
                    mở trang ↗
                  </a>
                )}
              </span>
            ) : doc.external ? (
              <span className="rounded-full bg-warn-soft px-2 py-[1px] text-[12px] text-warn">Đã sửa sau lần đăng — đăng lại để Code review xem</span>
            ) : doc.reviewed ? (
              <span className="rounded-full bg-good-soft px-2 py-[1px] text-[12px] text-good">✓ Review sạch — chờ bạn duyệt đăng</span>
            ) : (
              <span className="rounded-full bg-warn-soft px-2 py-[1px] text-[12px] text-warn">{t.state === 'reviewing' ? 'Đang tự review…' : reviewOutdated ? 'Có sửa sau lần review — xong thì bấm Review & xác nhận' : fixes ? `Review còn ${fixes} điểm cần sửa` : 'Bản này chưa qua review sạch'}</span>
            )
          ) : (
            <span className="text-[12px] text-ink-3">chưa có bản nháp</span>
          )}
          <div className="ml-auto flex gap-2">
            {!doc.external && (
              <span className="inline-flex items-center gap-1.5">
              <button
                type="button"
                // Loud when this version has not been reviewed clean yet — the way on from here.
                className={doc.text && !doc.published && !doc.reviewed && t.state !== 'running' && t.state !== 'reviewing' ? BTN_PRI : BTN}
                disabled={busy || !doc.text || t.state === 'running' || t.state === 'reviewing'}
                title="Review lần cuối bản hiện tại — không tự sửa gì: điểm nào cần sửa hiện ngay trong phần đó để bạn xác nhận (sửa theo đề xuất, trao đổi, hoặc đánh dấu đã giải quyết). Chỉ còn điểm chờ xác nhận thì tài liệu đăng được."
                onClick={() => start(async () => { const r = await reviewAction(t.id); setMsg(r.message); await onChanged() })}
              >
                Review &amp; xác nhận
              </button>
              <Help text="Chạy agent tự review bản tài liệu hiện tại; còn điểm phải sửa thì agent tự sửa theo rồi review lại cho tới khi sạch. Tốn token. Chỉ bản đã review sạch mới đăng Confluence được." />
              </span>
            )}
            <CopyButton text={doc.text} label="Copy markdown" />
          </div>
        </div>
        <div className="font-mono text-[11.5px] text-ink-3">{doc.file}</div>
        {doc.text && !doc.published && doc.publish?.at && <SincePublishBox taskId={t.id} version={doc.hash} />}
        {doc.text ? <DocSections target={{ kind: 'doc', taskId: t.id }} agentBusy={t.state === 'running' || t.state === 'reviewing'} activity={activity} onChange={setLeft} onAgentDone={() => void onChanged()} imageBase={`/api/coding/file?featureId=${t.featureId}&rel=docs/`} version={`${doc.hash}:${doc.publish?.at ?? ""}`} /> : <span className="text-[12.5px] text-ink-3">Bấm “Cho agent viết” — agent đọc mẫu TDD, bản phân tích, tài liệu tham khảo và code rồi viết bản nháp.</span>}
      </section>

      {doc.imported && t.state !== 'running' && t.state !== 'reviewing' && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-blue-ink/40 bg-blue-soft px-3 py-2 text-[12.5px]">
          <span className="min-w-0 flex-1 truncate" title="Cho agent so với bản phân tích, phạm vi của repo và code hiện có: cập nhật chỗ thiếu / lệch, giữ nguyên phần còn đúng.">Lấy từ trang Confluence có sẵn — agent chưa đối chiếu</span>
          <button
            type="button"
            className={BTN_PRI}
            disabled={busy}
            onClick={() =>
              start(async () => {
                const r = await talkAction(
                  t.id,
                  'Tài liệu hiện tại được lấy từ trang Confluence đã có trước khi việc vào module này. Đối chiếu nó với bản phân tích (docs/analysis.md, mục Hiện trạng nếu có), phạm vi riêng của repo (nếu có), quyết định trong decisions/ và code hiện có: cập nhật chỗ thiếu / lệch / đã đổi, giữ nguyên cấu trúc, câu chữ và phần còn đúng của trang. Trả lại TOÀN BỘ tài liệu trong `doc`; trong summary liệt kê đã đổi gì.',
                )
                setMsg(r.message)
                await onChanged()
              })
            }
          >
            Cho agent đối chiếu &amp; cập nhật
          </button>
          <Help text="Một lượt agent so tài liệu lấy từ Confluence với bản phân tích, quyết định và code hiện có: sửa chỗ thiếu / lệch, giữ nguyên phần còn đúng. Ghi vào tài liệu trong thư mục chung, chưa đăng lên Confluence; tốn token." />
        </div>
      )}

      {!doc.external && t.docFindings.length > 0 && <DocFindingsPanel items={t.docFindings} rounds={t.docRounds} closed={t.docClosed} running={t.state === 'running' || t.state === 'reviewing'} />}
      {doc.external && (
        <ExternalReview
          task={t}
          state={doc.external}
          onChanged={async () => {
            await load()
            await onChanged()
          }}
        />
      )}

      <MockupsPanel featureId={t.featureId} onChanged={load} task={t} />

      {review && review.findings.length > 0 && (
        <details className={CARD + ' text-[12.5px]'} open={fixes > 0}>
          <summary className="cursor-pointer font-medium">Kết quả review tài liệu gần nhất · {review.findings.length} điểm</summary>
          <ReviewList review={review} />
        </details>
      )}

      {doc.text && (
        <section aria-labelledby="pub-h" className={CARD + ' flex flex-col gap-2.5'}>
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="pub-h" className="text-[14px] font-semibold">
              Đăng lên Confluence
            </h2>
            {doc.publish?.url && (
              <a href={doc.publish.url} target="_blank" rel="noreferrer" className="text-[12.5px] text-accent-ink hover:underline">
                Trang hiện tại (bản {doc.publish.version}) ↗
              </a>
            )}
          </div>
          <p className="text-[12px] text-ink-3">Chỉ đăng khi bản hiện tại đã review sạch và bạn đã duyệt đủ từng phần. Trước khi ghi, app đọc trang trên Confluence: ai đó sửa sau lần đăng trước thì KHÔNG ghi đè, chỉ báo và cho kéo bản đó về để agent gộp.</p>
          <PublishPreview title={doc.title} text={doc.text} />
          <div className="flex flex-wrap gap-2">
            <button type="button" aria-pressed={mode === 'update'} onClick={() => setMode('update')} className={'h-[28px] rounded-full border px-3 text-[12px] ' + (mode === 'update' ? 'border-accent text-accent-ink' : 'border-line text-ink-3')}>
              Cập nhật trang có sẵn
            </button>
            <button type="button" aria-pressed={mode === 'create'} onClick={() => setMode('create')} className={'h-[28px] rounded-full border px-3 text-[12px] ' + (mode === 'create' ? 'border-accent text-accent-ink' : 'border-line text-ink-3')}>
              Tạo trang con mới
            </button>
          </div>
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder={mode === 'update' ? 'Link trang TDD trên Confluence' : 'Link trang cha (trang mới nằm dưới trang này)'} className={INPUT} aria-label="Link Confluence" />
          {mode === 'create' ? (
            <input value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="Tiêu đề trang mới" className={INPUT} aria-label="Tiêu đề trang mới" />
          ) : (
            <input value={rename} onChange={(e) => setRename(e.target.value)} placeholder="Giữ tiêu đề hiện tại của trang (điền nếu muốn đổi tên)" className={INPUT} aria-label="Đổi tên trang" />
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={doc.published ? BTN : BTN_PRI} disabled={busy || agentBusy || !url.trim() || !doc.reviewed || left !== 0} onClick={check}>
              {doc.published ? 'Đăng lại bản này…' : <>Kiểm tra trang &amp; đăng…</>}
            </button>
            <Help align="left" text="Đọc trang Confluence (chưa ghi gì) rồi hiện bảng xác nhận; bấm xác nhận mới tạo / cập nhật trang và đính kèm ảnh. Trang có người sửa sau lần đăng trước thì không ghi đè. Cần review sạch và đã duyệt đủ từng phần." />
            {agentBusy && <span className="text-[12px] text-warn">{activity?.kind === 'review' ? 'Agent đang review tài liệu' : 'Agent đang sửa tài liệu'} — chờ xong rồi đăng.</span>}
            {!agentBusy && !doc.reviewed && <span className="text-[12px] text-warn">Cần review sạch bản hiện tại trước.</span>}
            {doc.reviewed && left ? <span className="text-[12px] text-warn">Còn {left} phần bạn chưa duyệt.</span> : null}
            {doc.published && <span className="text-[12px] font-medium text-good">✓ Bản hiện tại đã đăng{doc.publish?.at ? ` (bản ${doc.publish.version}, lúc ${new Date(doc.publish.at).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })})` : ""} — không có gì mới. Trang hiện sai (vd chữ đậm lỗi) thì «Đăng lại bản này».</span>}
            {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
          </div>
        </section>
      )}

      {plan &&
        (plan.conflict ? (
          <ConfirmDialog
            title="Trang đã có người sửa — không ghi đè"
            intro="Trang trên Confluence đã được sửa sau lần app đăng trước. Ghi đè sẽ làm mất chỉnh sửa đó, nên app không đăng."
            rows={[
              { label: 'Trang', value: plan.title },
              { label: 'Bản hiện tại', value: `${plan.version} — ${plan.editedBy || '?'} sửa lúc ${plan.editedAt ? new Date(plan.editedAt).toLocaleString('vi-VN') : '?'}` },
              { label: 'App đăng lần trước', value: `bản ${doc.publish?.version ?? '?'}` },
            ]}
            notes={['Kéo bản trên Confluence về: app lưu vào docs/refs/ và nhờ agent gộp các chỉnh sửa đó vào TDD; sau đó review lại rồi mới đăng được.']}
            error={planErr}
            busy={busy}
            actions={[{ label: 'Kéo bản Confluence về để gộp', primary: true, onClick: pull }]}
            onClose={() => setPlan(null)}
          />
        ) : (
          <ConfirmDialog
            title={plan.mode === 'create' ? 'Xác nhận tạo trang Confluence' : 'Xác nhận cập nhật trang Confluence'}
            rows={[
              { label: 'Việc', value: plan.mode === 'create' ? 'Tạo trang mới' : 'Thay nội dung trang' },
              { label: 'Tiêu đề', value: plan.title },
              { label: plan.mode === 'create' ? 'Trang cha' : 'Trang', value: plan.url, mono: true },
              ...(plan.mode === 'update' ? [{ label: 'Bản hiện tại', value: `${plan.version} — ${plan.editedBy || '?'} sửa lúc ${plan.editedAt ? new Date(plan.editedAt).toLocaleString('vi-VN') : '?'}` }] : []),
              { label: 'Nội dung', value: `${doc.text.length.toLocaleString('vi-VN')} ký tự, đã review sạch, bạn đã duyệt từng phần` },
            ]}
            notes={[plan.mode === 'update' ? 'Nếu trang bị sửa trong lúc bạn xác nhận, Confluence từ chối và app không ghi đè.' : 'Trang mới tạo dưới trang cha trên.']}
            warnings={[
              plan.takeOver ? 'App chưa từng đăng vào trang này: nội dung hiện có của trang sẽ bị THAY toàn bộ bằng TDD này (vẫn xem lại được trong lịch sử trang).' : '',
              plan.mode === 'update' && plan.currentTitle && plan.title !== plan.currentTitle ? `Đổi tên trang: “${plan.currentTitle}” → “${plan.title}”.` : '',
            ].filter(Boolean)}
            error={planErr}
            busy={busy}
            actions={[{ label: plan.mode === 'create' ? 'Tạo trang' : 'Cập nhật trang', primary: true, onClick: publish, disabled: plan.takeOver && !takeOver }]}
            onClose={() => setPlan(null)}
          >
            {plan.takeOver && (
              <label className="flex items-center gap-2 text-[12.5px]">
                <input type="checkbox" checked={takeOver} onChange={(e) => setTakeOver(e.target.checked)} />
                Tôi đã xem trang, đồng ý thay nội dung hiện có
              </label>
            )}
          </ConfirmDialog>
        ))}
    </div>
  )
}

/**
 * After the first publish the page is reviewed by the Code review module: one
 * round per publish. A finished round's findings go to this document's agent
 * by themselves; publishing the fix queues the next round.
 */
function ExternalReview({ task: t, state: r, onChanged }: { task: TaskView; state: NonNullable<DocView['external']>; onChanged: () => Promise<void> }) {
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const live = ['queued', 'preparing', 'running', 'finalizing'].includes(r.state)
  // A round runs on the Code review side: follow it here until it ends and is handed on (clean, or its findings
  // to the agent — whose turn the page then follows) — and a little after, so labels synced on the next tick show.
  const follow = live || r.pending
  const [tail, setTail] = useState(0)
  const was = useRef(follow)
  useEffect(() => {
    if (was.current && !follow) setTail(4)
    was.current = follow
  }, [follow])
  const refresh = useRef(onChanged)
  refresh.current = onChanged
  useEffect(() => {
    if (!follow && tail <= 0) return
    const id = setInterval(() => {
      void refresh.current()
      if (!follow) setTail((n) => n - 1)
    }, follow ? 8000 : 4000)
    return () => clearInterval(id)
  }, [follow, tail])
  return (
    <section aria-labelledby="ext-h" className={CARD + ' flex flex-col gap-2'}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="ext-h" className="text-[14px] font-semibold">
          Review bên Code review
        </h2>
        <span className={'rounded-full px-2 py-[1px] text-[12px] ' + (live ? 'bg-accent-soft text-accent-ink' : r.clean ? 'bg-good-soft text-good' : r.open ? 'bg-warn-soft text-warn' : r.declined ? 'bg-blue-soft text-blue-ink' : 'bg-surface-2 text-ink-2')}>
          {live ? `Vòng ${r.round} đang review…` : r.clean ? `Vòng ${r.round}: không còn điểm mới phải sửa${r.declined ? ` · ${r.declined} điểm agent giữ nguyên, bạn quyết` : ''}` : r.open ? `Vòng ${r.round}: ${r.open} điểm cần sửa${r.pending ? '' : t.state === 'running' ? ' — agent đang sửa' : ' — đã giao agent sửa, duyệt phần đổi rồi đăng lại'}` : r.declined ? `Vòng ${r.round}: ${r.declined} điểm agent giữ nguyên — bạn quyết` : `Vòng ${r.round}: ${r.state}`}
        </span>
        <div className="ml-auto flex gap-2">
          <a href={`/m/code-review/${r.itemId}`} target="_blank" rel="noreferrer" className={BTN}>
            Mở bên Code review ↗
          </a>
          {!live && !r.clean && !r.pending && (r.open > 0 || r.declined > 0) && (
            <>
              <button
                type="button"
                className={BTN}
                disabled={busy || t.state === 'running' || t.state === 'reviewing'}
                title="Agent đã xử lý vòng này, không còn gì để sửa: đóng vòng, tính là sạch"
                onClick={() =>
                  start(async () => {
                    const res = await closeDocRoundAction(t.id)
                    setMsg(res.message)
                    await onChanged()
                  })
                }
              >
                Đóng vòng review
              </button>
              <Help text="Dùng khi agent đã xử lý xong các điểm của vòng này và bạn thấy không còn gì để sửa. Các điểm blocker/major còn mở được bỏ qua bên Code review, vòng tính là sạch; các lần đăng sau không tự xếp review nữa (cần thì bấm «Review lại trang»). Không chạy agent, tài liệu không đổi." />
            </>
          )}
          <button
            type="button"
            className={BTN}
            disabled={busy || live}
            title="Review lại trang đang có trên Confluence (vd sau khi sửa tay trên đó)"
            onClick={() =>
              start(async () => {
                const res = await docReviewAction(t.id)
                setMsg(res.message)
                await onChanged()
              })
            }
          >
            Review lại trang
          </button>
          <Help text="Xếp một vòng review mới bên module Code review cho trang đang có trên Confluence (vd sau khi sửa tay trên đó). Code review chỉ review, không sửa; còn điểm blocker/major thì agent tài liệu tự sửa theo. Tốn token." />
        </div>
      </div>
      <p className="text-[12px] text-ink-3">
        Từ lần đăng đầu tiên, trang Confluence được review bởi module Code review (chỉ review, không sửa). Vòng xong mà còn điểm blocker/major thì agent của tài liệu này tự sửa theo; góp ý minor gửi kèm để agent tự cân nhắc{r.minor ? ` (vòng này ${r.minor} góp ý nhỏ)` : ''}, không chặn trạng thái sạch → bạn duyệt các phần đã đổi → đăng lại → Code review xếp vòng mới. Khi một vòng đã sạch, các lần đăng sau không tự review nữa; cần thì bấm «Review lại trang».
      </p>
      {!live && r.points?.length ? <KeptPoints task={t} points={r.points} reason={r.reason ?? ''} onChanged={onChanged} /> : null}
      {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
    </section>
  )
}

/** Code review points the agent kept as they are: the reviewer's point beside the agent's answer, settled here. */
function KeptPoints({ task: t, points, reason, onChanged }: { task: TaskView; points: NonNullable<DocView['external']>['points'] & object; reason: string; onChanged: () => Promise<void> }) {
  const [note, setNote] = useState<Record<number, string>>({})
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const settle = (id: number, agree: boolean) =>
    start(async () => {
      const r = await settleKeptPointAction(t.id, id, agree, note[id] ?? '')
      setMsg(r.message)
      if (r.ok) await onChanged()
    })
  return (
    <div className="flex flex-col gap-2.5 rounded-[9px] border border-blue/30 bg-blue-soft/40 px-3.5 py-3">
      <span className="text-[13px] font-semibold">Chờ bạn quyết — reviewer nêu, agent giữ nguyên</span>
      {points.map((p) => (
        <div key={p.id} className="flex flex-col gap-1.5 border-t border-line pt-2 first-of-type:border-t-0 first-of-type:pt-0">
          <div className="text-[13px]">
            <span className="mr-1.5 rounded bg-warn-soft px-1.5 py-[1px] text-[11px] font-semibold text-warn">{p.severity}</span>
            {p.location && <span className="text-ink-3">{p.location} · </span>}
            <b className="font-semibold">{p.title}</b>
          </div>
          <details className="text-[12.5px]">
            <summary className="cursor-pointer text-ink-2">Reviewer nói gì</summary>
            <div className="mt-1 border-l-2 border-line-strong pl-3">
              <Markdown text={p.body} />
            </div>
          </details>
          <textarea
            value={note[p.id] ?? ''}
            onChange={(e) => setNote((x) => ({ ...x, [p.id]: e.target.value }))}
            rows={2}
            placeholder="Không đồng ý với agent? Ghi ý bạn muốn sửa thế nào (vd theo hướng (b) của reviewer)…"
            className={INPUT + ' text-[12.5px]'}
            aria-label="Ý của bạn cho điểm này"
          />
          <div className="flex flex-wrap gap-2">
            <button type="button" className={BTN} disabled={busy} onClick={() => settle(p.id, true)} title="Đồng ý với agent: bỏ qua điểm này bên Code review">
              Đồng ý giữ nguyên
            </button>
            <Help align="left" text="Chốt giữ nguyên như agent: điểm này được bỏ qua bên Code review. Không chạy agent, tài liệu không đổi." />
            <button type="button" className={BTN_PRI} disabled={busy || !(note[p.id] ?? '').trim()} onClick={() => settle(p.id, false)} title="Gửi điểm này và ý của bạn cho agent sửa">
              Nhờ agent sửa theo ý tôi
            </button>
            <Help align="left" text="Gửi điểm của reviewer kèm ý bạn ghi ở trên cho agent tài liệu sửa (một lượt agent, tốn token). Xong thì duyệt phần đã đổi rồi đăng lại." />
          </div>
        </div>
      ))}
      {reason && (
        <details className="text-[12.5px]" open>
          <summary className="cursor-pointer text-ink-2">Agent trả lời</summary>
          <div className="mt-1 border-l-2 border-line-strong pl-3">
            <Markdown text={reason} />
          </div>
        </details>
      )}
      {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
    </div>
  )
}

/**
 * A UI-mockup task's designs, screen by screen: the layouts the agent coded
 * and shot (A, B, C — each state), to compare and choose; then the final
 * images of the chosen one. Feedback goes in the chat; the agent re-shoots.
 */
/** A UI mockup pushed: shared on origin for the team and the code tasks — no PR, never merged. */
function MockupShared({ task: t }: { task: TaskView }) {
  return (
    <section aria-label="Nhánh mockup" className={CARD + ' flex flex-col gap-1.5 text-[12.5px]'}>
      <h2 className="text-[14px] font-semibold">Nhánh mockup — không PR, không merge</h2>
      <span>
        Nhánh <span className="font-mono">{t.branch}</span> đã push lên origin để team / task code dùng chung. Mockup không merge vào nhánh feature: task code cần UI này thì bấm <b>«Lấy code mockup»</b> trên trang task code (cherry-pick; xung đột thì agent
        gộp tay), UI lên nhánh feature qua PR của task code.
      </span>
      <span className="text-ink-3">Mô tả chức năng đổi sau này: mockup lại (task mockup mới tách từ nhánh feature mới nhất), chụp ảnh, chốt để cập nhật tài liệu; rồi lấy lại vào task code nếu cần.</span>
    </section>
  )
}

/**
 * A mockup redone after its description changed: settled here — choosing a new option (below), or, when the
 * agent kept the shots, «Chốt mockup làm lại». Commit / push / merge of the branch is apart from it.
 */
function RemockSettle({ task: t, running }: { task: TaskView; running: boolean }) {
  const router = useRouter()
  const [busy, start] = useTransition()
  const [msg, setMsg] = useState('')
  const options = (t.result?.mockupOptions ?? []).filter((o) => o.option)
  return (
    <section aria-label="Chốt mockup làm lại" className="flex flex-col gap-2 rounded-[10px] border border-warn/50 bg-warn-soft px-4 py-3 text-[13px]">
      <b className="text-warn">Mockup làm lại theo mô tả chức năng mới — chờ bạn chốt</b>
      <span className="text-ink-2">Chốt mockup là việc riêng, không cần commit / push. Commit / push / merge nhánh mockup làm lúc nào cũng được — hoặc dừng task nếu không merge (vd task code đã mang UI này).</span>
      {running ? (
        <span className="text-ink-3">Agent đang làm — đợi xong lượt.</span>
      ) : options.length ? (
        <span>
          Agent đưa <b>{new Set(options.map((o) => o.option)).size} phương án</b> mới: xem ảnh và bấm «Chốt phương án …» ở mục <b>«Mockup từng màn»</b> bên dưới — chốt là xong, cảnh báo ở trang việc tắt.
        </span>
      ) : (
        <>
          <span>
            Agent <b>không đưa phương án / ảnh mới</b> — giữ ảnh đã chốt trong tài liệu, chỉ cập nhật code mockup (đọc báo cáo của agent). Xem ảnh ở «Mockup từng màn»: đúng với mô tả mới thì chốt; cần khác thì góp ý trong chat để agent sửa và chụp lại.
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={BTN_PRI}
              disabled={busy}
              onClick={() =>
                start(async () => {
                  const r = await settleRemockAction(t.id)
                  setMsg(r.message)
                  router.refresh()
                })
              }
            >
              Chốt mockup làm lại — ảnh hiện có đúng mô tả mới
            </button>
            <Help text="Ghi quyết định vào decisions/ và cho các mockup đã merge của app này nhận mô tả hiện tại — cảnh báo «mô tả đổi sau mockup» ở bước Mô tả chức năng tắt. Không chạy agent, không commit." />
          </div>
        </>
      )}
      {msg && <span className="text-[12.5px] text-ink-2">{msg}</span>}
    </section>
  )
}

function MockupOptions({ task: t, running, onChanged }: { task: TaskView; running: boolean; onChanged: () => Promise<void> }) {
  const [files, setFiles] = useState<string[]>([])
  const [vers, setVers] = useState<Record<string, number>>({})
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  useEffect(() => {
    void mockupsAction(t.featureId).then((r) => {
      setFiles(r.files ?? [])
      setVers(r.versions ?? {})
    })
  }, [t.featureId, t.updatedAt, t.state])
  const opts = t.result?.mockupOptions ?? []
  const screens = [...new Map(opts.map((o) => [o.slug, o.screen])).entries()]
  if (!screens.length) return null
  const img = (n: string) => `/api/coding/file?featureId=${t.featureId}&rel=${encodeURIComponent(`docs/mockups/${n}`)}${vers[n] ? `&v=${vers[n]}` : ''}`
  return (
    <section aria-label="Phương án mockup" className={CARD + ' flex flex-col gap-3'}>
      <h2 className="text-[14px] font-semibold">Mockup từng màn</h2>
      <p className="text-[12px] text-ink-3">Agent tự đề xuất bố trí, code thật và tự chụp. Góp ý trong khung chat (vd “A nhưng đổi vị trí nút”) — agent sửa và chụp lại. Chốt một phương án: agent giữ phương án đó, chụp bộ ảnh cuối, mô tả chức năng tự chèn ảnh.</p>
      {screens.map(([slug, screen]) => {
        const finals = files.filter((n) => !n.includes('--') && (n.startsWith(`${slug}.`) || n.startsWith(`${slug}_`)))
        const options = [...new Set(opts.filter((o) => o.slug === slug && o.option).map((o) => o.option))]
        return (
          <div key={slug} className="flex flex-col gap-2 border-t border-line pt-2 first-of-type:border-t-0">
            <div className="flex items-center gap-2">
              <span className="text-[13.5px] font-semibold">{screen}</span>
              {finals.length > 0 && <span className="rounded bg-good-soft px-1.5 py-[1px] text-[11px] font-semibold text-good">Đã chốt · {finals.length} ảnh</span>}
            </div>
            {finals.length > 0 && (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(170px,1fr))] gap-2">
                {finals.map((n) => (
                  <figure key={n} className="flex flex-col gap-1 rounded-md border border-good/40 p-1.5">
                    <ZoomImg src={img(n)} alt={`${shotLabel(n, opts).title} — ${n}`} className="h-[320px] w-full rounded bg-white object-contain" />
                    <figcaption className="flex flex-col text-[12px]">
                      {(() => {
                        const l = shotLabel(n, opts)
                        return (
                          <>
                            <span className="line-clamp-2 font-medium" title={n}>
                              {l.option ? `${l.option} · ` : ''}
                              {l.title}
                            </span>
                            {l.tail && <span className="truncate font-mono text-[10.5px] text-ink-3">{l.tail}</span>}
                          </>
                        )
                      })()}
                    </figcaption>
                  </figure>
                ))}
              </div>
            )}
            {options.map((o) => {
              const shots = files.filter((n) => n.startsWith(`${slug}--${o.toLowerCase()}`))
              const info = opts.find((x) => x.slug === slug && x.option === o)
              return (
                <div key={o} className="flex flex-col gap-1.5 rounded-md border border-line px-2.5 py-2">
                  <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
                    <b>Phương án {o}</b>
                    <span className="min-w-0 flex-1 text-ink-2">{info?.title}</span>
                    <button
                      type="button"
                      className={BTN_PRI}
                      disabled={busy || running}
                      onClick={() =>
                        start(async () => {
                          const r = await chooseMockupAction(t.id, screen, slug, o)
                          setMsg(r.message)
                          await onChanged()
                        })
                      }
                    >
                      Chốt phương án {o}
                    </button>
                    <Help text="Ghi quyết định vào decisions/ (thư mục chung) và cho agent mockup giữ phương án này: bỏ code các phương án khác, chụp bộ ảnh cuối để chèn vào mô tả chức năng. Một lượt agent, tốn token." />
                  </div>
                  {shots.length ? (
                    <div className="grid grid-cols-[repeat(auto-fill,minmax(170px,1fr))] gap-2">
                      {shots.map((n) => (
                        <figure key={n} className="flex flex-col gap-1 rounded-md border border-line p-1.5">
                          <ZoomImg src={img(n)} alt={`${shotLabel(n, opts).title} — ${n}`} className="h-[320px] w-full rounded bg-white object-contain" />
                          <figcaption className="flex flex-col text-[12px]">
                            {(() => {
                              const l = shotLabel(n, opts)
                              return (
                                <>
                                  <span className="line-clamp-2 font-medium" title={n}>
                                    {l.option ? `${l.option} · ` : ''}
                                    {l.title}
                                  </span>
                                  {l.tail && <span className="truncate font-mono text-[10.5px] text-ink-3">{l.tail}</span>}
                                </>
                              )
                            })()}
                          </figcaption>
                        </figure>
                      ))}
                    </div>
                  ) : (
                    <span className="text-[12px] text-ink-3">Chưa có ảnh (đã chốt phương án khác, hoặc chưa chụp).</span>
                  )}
                </div>
              )
            })}
          </div>
        )
      })}
      {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
    </section>
  )
}

/** This task's branch is behind its parent (or master, for improve): rebase as the rules say. */
/**
 * UI already coded and approved in the app's mockup task: taken onto this
 * task's branch with one click (cherry-pick), instead of written again.
 */
function MockupCodeBanner({ featureId, task: t, onChanged }: { featureId: number; task: TaskView; onChanged: () => Promise<void> }) {
  const [code, setCode] = useState<MockupCode | null>(null)
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const reload = useCallback(() => void mockupCodeAction(t.id).then((r) => setCode(r.code ?? null)), [t.id])
  useEffect(reload, [reload, t.worktree, t.state])
  if (!code || (!code.commits.length && !code.uncommitted)) return null
  const again = Boolean(code.picked && code.commits.length)
  return (
    <div className={'flex flex-col gap-1.5 rounded-md border px-3 py-2 text-[12.5px] ' + (again ? 'border-warn/40 bg-warn-soft' : 'border-blue/40 bg-blue-soft/40')}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1">
          {again ? <b className="text-warn">⚠ Mockup đổi sau lần lấy trước: </b> : <b>Có code UI mockup đã chốt: </b>}
          {code.commits.length > 0 && <>{code.commits.length} commit trên {code.branch} chưa có trong nhánh này — lấy về để dùng lại, không code lại UI.</>}
          {code.uncommitted > 0 && (
            <>
              {' '}
              Task mockup còn {code.uncommitted} file chưa commit —{' '}
              <Link href={`/m/coding/t/${code.mockupTaskId}`} className="text-accent-ink hover:underline">
                commit bên task mockup
              </Link>{' '}
              trước.
            </>
          )}
        </span>
        {code.commits.length > 0 && (
          <span className="inline-flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            className={BTN_PRI + ' shrink-0 !py-1 text-[12px]'}
            disabled={busy || !t.worktree || code.uncommitted > 0 || t.state === 'running'}
            title={!t.worktree ? 'Bắt đầu task (tạo nhánh) trước' : 'Cherry-pick các commit mockup vào nhánh task rồi nhờ agent nối dữ liệu thật'}
            onClick={() =>
              start(async () => {
                const r = await pickMockupAction(t.id)
                setMsg(r.message)
                reload()
                await onChanged()
              })
            }
          >
            {busy ? 'Đang lấy…' : again ? 'Lấy phần mockup mới' : 'Lấy code mockup'}
          </button>
          <Help text="Cherry-pick các commit UI mockup đã chốt (chưa có trong nhánh) vào nhánh task — git trên máy, chưa push — rồi một lượt agent nối dữ liệu / logic thật (tốn token). Nhánh task phải không còn file chưa commit; xung đột thì huỷ, nhánh giữ nguyên." />
          </span>
        )}
      </div>
      {code.commits.length > 0 && (
        <details>
          <summary className="cursor-pointer text-[12px] text-ink-3">Các commit sẽ lấy</summary>
          <ul className="ml-4 font-mono text-[11.5px] text-ink-2">
            {code.commits.map((c) => (
              <li key={c.sha}>
                {c.sha.slice(0, 8)} {c.subject}
              </li>
            ))}
          </ul>
        </details>
      )}
      {!t.worktree && code.commits.length > 0 && <span className="text-[12px] text-ink-3">Bắt đầu task (tạo nhánh) rồi bấm lấy — agent dùng lại UI mockup, chỉ nối dữ liệu / logic thật.</span>}
      {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
    </div>
  )
}

function TaskSyncBanner({ featureId, taskId }: { featureId: number; taskId: number }) {
  const [row, setRow] = useState<SyncRow | null>(null)
  useEffect(() => {
    // A plain request (not a server action) so it never holds up the agent chat or navigation.
    void fetch(`/api/coding/sync?featureId=${featureId}`, { cache: 'no-store' })
      .then((r) => r.json() as Promise<{ rows?: SyncRow[] }>)
      .then((r) => setRow((r.rows ?? []).find((x) => x.taskId === taskId && x.advice.action !== 'none') ?? null))
      .catch(() => {})
  }, [featureId, taskId])
  if (!row) return null
  return (
    <div className="flex flex-col gap-1 rounded-md border border-warn/40 bg-warn-soft px-3 py-1.5" title="Chạy trong worktree của task (“Mở trong Terminal”). Sau rebase, push lại bằng lệnh (--force-with-lease) — nút push của app không push force.">
      <SyncLine row={{ ...row, repo: 'Nhánh task' }} featureId={featureId} onChanged={() => setRow(null)} />
    </div>
  )
}

function ImpactCard({ result: r, feature, task }: { result: AgentResult; feature: { id: number; repos: Array<{ repoId: string; name: string }> }; task: TaskView }) {
  const KIND = { task: 'Việc mới', update: 'Sửa task đang làm', doc: 'Cập nhật tài liệu' } as const
  return (
    <div className="flex flex-col gap-4">
      <section aria-labelledby="imp-h" className={CARD + ' flex flex-col gap-2.5'}>
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="imp-h" className="text-[14px] font-semibold">
            Ảnh hưởng của code mới trên master
          </h2>
          <span className="text-[12px] text-ink-3">đã lưu vào docs/refs/ — các agent sau đọc được</span>
          <CopyButton text={r.report || r.summary} label="Copy" className="ml-auto" />
        </div>
        <div className="rounded-md bg-surface-2 px-3 py-2 text-[13.5px] leading-relaxed">{r.summary}</div>
        {r.report && <Markdown text={r.report} doc />}
      </section>
      <section aria-labelledby="fu-h" className={CARD + ' flex flex-col gap-2'}>
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="fu-h" className="text-[14px] font-semibold">
            Cần xử lý thêm · {r.followups.length}
          </h2>
          {(r.followups.length > 0 || r.decisions.length > 0 || task.impactCr) && (
            <span className="ml-auto">
              <ImpactApply featureId={feature.id} taskId={task.id} cr={task.impactCr} />
            </span>
          )}
        </div>
        {(r.followups.length > 0 || r.decisions.length > 0) && !task.impactCr && (
          <p className="text-[12px] text-ink-3">“Áp dụng vào việc” tạo một thay đổi yêu cầu từ kết quả này, các quyết định và cuộc trao đổi — tài liệu được cập nhật qua đúng quy trình thay đổi yêu cầu (bạn duyệt từng phần), việc code vào bước Chia task.</p>
        )}
        {r.decisions.length > 0 && (
          <div className="flex flex-col gap-1 rounded-md border border-good/40 bg-good-soft/50 px-3 py-2 text-[12.5px]">
            <b>Quyết định đã chốt (đã ghi vào decisions/)</b>
            {r.decisions.map((x, i) => (
              <span key={i}>
                • <b>{x.title}</b> — {x.text}
              </span>
            ))}
          </div>
        )}
        {r.followups.length === 0 ? (
          <span className="text-[12.5px] text-good">Không có việc phát sinh.</span>
        ) : (
          r.followups.map((x, i) => (
            <div key={i} className="flex flex-wrap items-start gap-3 border-t border-line pt-2 text-[12.5px] first:border-t-0 first:pt-0">
              <span className={'rounded px-1.5 py-[1px] text-[11px] font-semibold ' + (x.kind === 'task' ? 'bg-accent-soft text-accent-ink' : x.kind === 'update' ? 'bg-warn-soft text-warn' : 'bg-blue-soft text-blue-ink')}>{KIND[x.kind]}</span>
              <div className="min-w-0 flex-1">
                <div className="font-medium">
                  {x.title} <span className="font-normal text-ink-3">· {x.repo}</span>
                </div>
                <div className="whitespace-pre-wrap text-ink-2">{x.note}</div>
              </div>

            </div>
          ))
        )}
      </section>
    </div>
  )
}

function LessonsCard({ result: r, feature }: { result: AgentResult; feature: { id: number; repos: Array<{ repoId: string; name: string }> } }) {
  const repoOf = (name: string) => feature.repos.find((x) => x.name.toLowerCase() === name.toLowerCase())?.repoId ?? feature.repos.find((x) => name.toLowerCase().includes(x.name.toLowerCase()))?.repoId ?? ''
  const [pick, setPick] = useState<Set<number>>(new Set(r.lessons.map((_, i) => i)))
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  return (
    <section aria-labelledby="les-h" className={CARD + ' flex flex-col gap-2.5'}>
      <h2 id="les-h" className="text-[14px] font-semibold">
        Bài học rút ra
      </h2>
      <div className="font-medium">{r.summary}</div>
      <p className="text-[12px] text-ink-3">Chọn bài học muốn giữ: lưu vào “bài học” của repo bên Code review — các lần review PR và tự review sau đọc chúng.</p>
      {r.lessons.map((l, i) => (
        <label key={i} className="flex items-start gap-2 text-[12.5px]">
          <input
            type="checkbox"
            className="mt-1"
            checked={pick.has(i)}
            onChange={() =>
              setPick((x) => {
                const n = new Set(x)
                if (n.has(i)) n.delete(i)
                else n.add(i)
                return n
              })
            }
          />
          <span>
            <span className="font-medium">{l.text}</span> <span className="text-ink-3">· {l.repo}{repoOf(l.repo) ? '' : ' (không khớp repo)'}</span>
            {l.why && <span className="block text-ink-3">{l.why}</span>}
          </span>
        </label>
      ))}
      <div className="flex items-center gap-2">
        <button
          type="button"
          className={BTN_PRI}
          disabled={busy || pick.size === 0}
          onClick={() =>
            start(async () => {
              const items = r.lessons.filter((_, i) => pick.has(i)).map((l) => ({ repoId: repoOf(l.repo), text: l.text, why: l.why }))
              const res = await saveLessonsAction(feature.id, items)
              setMsg(res.message)
            })
          }
        >
          Lưu {pick.size} bài học
        </button>
        <Help align="left" text="Lưu các bài học đã tick vào «bài học» của repo bên module Code review (DB của app) — các lần review PR và tự review sau đọc chúng. Bài học không khớp repo nào bị bỏ qua. Không chạy agent." />
        {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
      </div>
    </section>
  )
}

/** Illustrations for the document: screenshots from the simulator, uploaded images, the agent's wireframes. */
function MockupsPanel({ featureId, onChanged, task }: { featureId: number; onChanged: () => Promise<void>; task?: TaskView }) {
  // The agent is at work on the task: what it asked for (screenshots, a design to pick) is not answered twice.
  const agentOn = task?.state === 'running' || task?.state === 'reviewing'
  const [files, setFiles] = useState<string[] | null>(null)
  const [vers, setVers] = useState<Record<string, number>>({})
  const [name, setName] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const input = useRef<HTMLInputElement>(null)
  const load = useCallback(async () => {
    const r = await mockupsAction(featureId)
    setFiles(r.files ?? [])
    setVers(r.versions ?? {})
  }, [featureId])
  useEffect(() => {
    void load()
  }, [load])
  const upload = (list: FileList | File[], asName = '') =>
    start(async () => {
      const form = new FormData()
      form.set('featureId', String(featureId))
      form.set('dir', 'mockups')
      if (asName) form.set('name', asName)
      for (const x of Array.from(list)) form.append('files', x)
      const r = (await fetch('/api/coding/upload', { method: 'POST', body: form }).then((x) => x.json()).catch(() => ({ ok: false, message: 'Không gửi được file.' }))) as { ok: boolean; message: string }
      setMsg(r.message)
      await load()
      await onChanged()
    })
  return (
    <section
      aria-labelledby="mk-h"
      className={CARD + ' flex flex-col gap-2.5'}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        upload(e.dataTransfer.files)
      }}
    >
      <h2 id="mk-h" className="text-[14px] font-semibold">
        Hình minh hoạ · docs/mockups/
      </h2>
      <p className="text-[12px] text-ink-3">
        Mở app trên simulator, tới đúng màn rồi bấm “Chụp màn simulator”; hoặc kéo thả ảnh vào đây. Sau đó nhắn agent, vd “chèn ảnh folder-edit.png vào US-2”. Không có ảnh thì agent tự vẽ wireframe SVG dựa trên UI đang có. Ảnh được đính kèm vào trang khi bạn đăng Confluence.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Tên ảnh, vd folder-edit-filter" className={INPUT + ' w-64'} aria-label="Tên ảnh" />
        <button
          type="button"
          className={BTN_PRI}
          disabled={busy}
          onClick={() =>
            start(async () => {
              const r = await simScreenshotAction(featureId, name || 'man-hinh')
              setMsg(r.message)
              if (r.ok) setName('')
              await load()
              await onChanged()
            })
          }
        >
          Chụp màn simulator
        </button>
        <Help text="Chụp màn simulator đang mở thành docs/mockups/<tên>.png trong thư mục chung (trùng tên thì thêm -2, -3…). Mở app tới đúng màn trước khi bấm. Không chạy agent." />
        <button type="button" className={BTN} disabled={busy} onClick={() => input.current?.click()}>
          Tải ảnh lên
        </button>
        <Help text="Chọn ảnh PNG / JPG / SVG để lưu vào docs/mockups/ của thư mục chung (hoặc kéo thả vào khung này). Không chạy agent." />
        <input ref={input} type="file" multiple accept=".png,.jpg,.jpeg,.svg" className="hidden" onChange={(e) => e.target.files && upload(e.target.files)} />
        {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
      </div>
      {task?.result && task.result.screenshotRequests.length > 0 && (
        <ScreenshotRequests
          requests={task.result.screenshotRequests}
          have={files ?? []}
          busy={busy || agentOn}
          onShoot={(n) =>
            start(async () => {
              const r = await simScreenshotAction(featureId, n)
              setMsg(r.message)
              await load()
            })
          }
          onUpload={(n, list) => upload(list, n)}
          onDone={() =>
            start(async () => {
              const got = task.result!.screenshotRequests.map((q) => (files ?? []).find((f) => f.replace(/\.[a-z]+$/i, '').replace(/-\d+$/, '') === q.name)).filter(Boolean)
              const r = await talkAction(task.id, `Đã chụp ảnh các màn hiện có: ${got.map((g) => `docs/mockups/${g}`).join(', ')}. Xem ảnh rồi đề xuất design (phương án) như hướng dẫn.`)
              setMsg(r.message)
              await onChanged()
            })
          }
        />
      )}
      {task?.result && task.result.mockups.some((m) => m.option) && (
        <DesignOptions
          task={task}
          featureId={featureId}
          options={task.result.mockups.filter((m) => m.option)}
          busy={busy || agentOn}
          onChoose={(screen, option, file) =>
            start(async () => {
              const r = await chooseDesignAction(task.id, screen, option, file)
              setMsg(r.ok ? `Đã chốt phương án ${option} — agent đang cập nhật tài liệu.` : r.message)
              await onChanged()
            })
          }
        />
      )}
      {files && files.length > 0 && (
        <>
          {/* Shots of screens, apart from the drawings agents make for the documents (flows, diagrams, wireframes). */}
          {[
            { title: 'Ảnh màn hình', list: files.filter((f) => !/\.svg$/i.test(f)), drawn: false },
            { title: 'Sơ đồ / hình vẽ', list: files.filter((f) => /\.svg$/i.test(f)), drawn: true },
          ]
            .filter((g) => g.list.length)
            .map((g) => (
              <div key={g.title} className="flex flex-col gap-1.5">
                <h3 className="text-[12.5px] font-semibold text-ink-2">
                  {g.title} · {g.list.length}
                </h3>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(130px,1fr))] gap-2.5">
                  {g.list.map((f) => (
                    <figure key={f} className="flex flex-col gap-1">
                      <ZoomImg src={`/api/coding/file?featureId=${featureId}&rel=${encodeURIComponent(`docs/mockups/${f}`)}${vers[f] ? `&v=${vers[f]}` : ''}`} alt={f} className="h-[200px] w-full rounded-md border border-line bg-white object-contain" />
                      <figcaption className="flex items-center gap-1 text-[11px]">
                        <span className="flex min-w-0 flex-1 flex-col" title={f}>
                          {/* A drawing's name is not a screen and its states: shown as it is. */}
                          <span className="truncate font-medium text-ink-2">{g.drawn ? f.replace(/\.svg$/i, '') : shotLabel(f).title}</span>
                          <span className="truncate font-mono text-ink-3" style={{ direction: 'rtl', textAlign: 'left' }}>
                            {f}
                          </span>
                        </span>
                        <CopyButton text={`![${f.replace(/\.[a-z]+$/, '')}](mockups/${f})`} label="Chèn" />
                      </figcaption>
                    </figure>
                  ))}
                </div>
              </div>
            ))}
        </>
      )}
    </section>
  )
}

function ScreenshotRequests({
  requests,
  have,
  busy,
  onShoot,
  onUpload,
  onDone,
}: {
  requests: AgentResult['screenshotRequests']
  have: string[]
  busy: boolean
  onShoot: (name: string) => void
  onUpload: (name: string, files: FileList) => void
  onDone: () => void
}) {
  const has = (n: string) => have.some((f) => f.replace(/\.[a-z]+$/i, '').replace(/-\d+$/, '') === n)
  const done = requests.filter((q) => has(q.name)).length
  return (
    <div className="flex flex-col gap-2 rounded-md border border-warn/40 bg-warn-soft px-3 py-2.5">
      <span className="text-[13px] font-semibold">
        Agent cần ảnh các màn hiện có · {done}/{requests.length}
      </span>
      {requests.map((q) => (
        <div key={q.name} className="flex flex-wrap items-start gap-2 border-t border-warn/20 pt-2 text-[12.5px] first:border-t-0 first:pt-0">
          <span className={'mt-0.5 ' + (has(q.name) ? 'text-good' : 'text-ink-3')}>{has(q.name) ? '✓' : '○'}</span>
          <div className="min-w-0 flex-1">
            <div className="font-medium">
              {q.screen} <span className="font-mono text-[11.5px] font-normal text-ink-3">→ {q.name}.png</span>
            </div>
            <div className="text-ink-2">Vào: {q.howToReach}</div>
            {q.why && <div className="text-ink-3">Để: {q.why}</div>}
          </div>
          <button type="button" className={BTN} disabled={busy} onClick={() => onShoot(q.name)}>
            Chụp simulator
          </button>
          <Help text={`Chụp màn simulator đang mở thành docs/mockups/${q.name}.png trong thư mục chung. Mở app tới đúng màn trước khi bấm.`} />
          <label className={BTN + ' cursor-pointer'}>
            Tải lên
            <input type="file" accept=".png,.jpg,.jpeg" className="hidden" onChange={(e) => e.target.files?.length && onUpload(q.name, e.target.files)} />
          </label>
          <Help text={`Chọn ảnh PNG / JPG có sẵn để lưu thành docs/mockups/${q.name} trong thư mục chung.`} />
        </div>
      ))}
      <div>
        <span className="inline-flex items-center gap-1.5">
        <button type="button" className={BTN_PRI} disabled={busy || done === 0} onClick={onDone}>
          Báo agent đã đủ ảnh{done < requests.length ? ` (${done}/${requests.length})` : ''}
        </button>
        <Help align="left" text="Gửi cho agent danh sách ảnh đã có trong docs/mockups/ và nhờ xem ảnh rồi đề xuất phương án design. Một lượt agent, tốn token; màn chưa có ảnh thì không gửi." />
        </span>
      </div>
    </div>
  )
}

function DesignOptions({
  task,
  featureId,
  options,
  busy,
  onChoose,
}: {
  task: TaskView
  featureId: number
  options: AgentResult['mockups']
  busy: boolean
  onChoose: (screen: string, option: string, file: string) => void
}) {
  const router = useRouter()
  const screens = [...new Set(options.map((o) => o.screen || 'Màn hình'))]
  return (
    <div className="flex flex-col gap-3 rounded-md border border-accent/40 px-3 py-2.5">
      <span className="text-[13px] font-semibold">Phương án design agent đề xuất — chốt một phương án cho mỗi màn</span>
      {screens.map((sc) => (
        <div key={sc} className="flex flex-col gap-1.5">
          <span className="text-[12.5px] font-medium">{sc}</span>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-3">
            {options
              .filter((o) => (o.screen || 'Màn hình') === sc)
              .map((o) => (
                <figure key={o.name} className="flex flex-col gap-1.5 rounded-md border border-line p-2">
                  <ZoomImg src={`/api/coding/file?featureId=${featureId}&rel=${encodeURIComponent(`docs/mockups/${o.name}.svg`)}`} alt={o.title} className="h-[300px] w-full rounded bg-white object-contain" />
                  <figcaption className="text-[12px]">
                    <b>Phương án {o.option}</b> — {o.title}
                  </figcaption>
                  <span className="inline-flex items-center gap-1.5 [&>button]:flex-1">
                  <button type="button" className={BTN_PRI} disabled={busy} onClick={() => onChoose(sc, o.option, `${o.name}.svg`)}>
                    Chốt phương án này
                  </button>
                  <Help text="Ghi quyết định vào decisions/ (thư mục chung) và cho agent tài liệu cập nhật: chỉ dùng phương án này (chèn ảnh), bỏ các phương án khác của màn. Một lượt agent, tốn token." />
                  </span>
                  <span className="inline-flex items-center gap-1.5 [&>button]:flex-1">
                  <button
                    type="button"
                    className={BTN}
                    disabled={busy}
                    title="Tạo task code UI thật theo phương án này rồi chụp ảnh"
                    onClick={async () => {
                      const r = await uiMockupTaskAction(featureId, task.repoId, `Code UI theo phương án ${o.option} cho màn "${sc}": ${o.title}. Wireframe tham khảo: docs/mockups/${o.name}.svg (bố cục / thành phần), dùng đúng component và style của app.`)
                      if (r.id) router.push(`/m/coding/t/${r.id}?start=1`)
                    }}
                  >
                    Code UI mockup theo phương án này
                  </button>
                  <Help text="Tạo task code UI mockup mới theo phương án này rồi mở trang task: xác nhận tạo nhánh là agent code UI thật và chụp ảnh (tốn token)." />
                  </span>
                </figure>
              ))}
          </div>
        </div>
      ))}
    </div>
  )
}

export function AnalysisCard({ result: r, feature, body }: { result: AgentResult; feature: { id: number; repos: Array<{ repoId: string; name: string }> }; body?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-4">
      <section aria-labelledby="an-h" className={CARD + ' flex flex-col gap-2.5'}>
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="an-h" className="text-[14px] font-semibold">
            Bản phân tích yêu cầu
          </h2>
          <span className="text-[12px] text-ink-3">đã lưu docs/analysis.md trong thư mục chung — sửa tay ở đó nếu cần</span>
          <CopyButton text={r.analysis || r.summary} label="Copy" className="ml-auto" />
        </div>
        <div className="rounded-md bg-surface-2 px-3 py-2 text-[13.5px] leading-relaxed">{r.summary}</div>
        {body ?? (r.analysis && <Markdown text={r.analysis} doc />)}
      </section>
      {r.tasks.length > 0 && (
        <details className={CARD + ' flex flex-col gap-2'}>
          <summary className="cursor-pointer text-[14px] font-semibold">
            Gợi ý chia task · {r.tasks.length} <span className="text-[12px] font-normal text-ink-3">— chỉ để tham khảo; chia task thật ở bước “Chia task Jira” (agent chia lấy gợi ý này làm gốc)</span>
          </summary>
          <ol className="mt-2 flex flex-col gap-2">
            {r.tasks.map((t, i) => (
              <li key={i} className="flex items-start gap-3 border-t border-line pt-2 first:border-t-0 first:pt-0">
                <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-surface-2 text-[12px] font-semibold">{i + 1}</span>
                <div className="min-w-0 flex-1">
                  <div className="font-medium">
                    {t.key && <span className="font-mono font-normal text-ink-3">{t.key} </span>}
                    {t.title} <span className="text-[12px] font-normal text-ink-3">· {t.repo}</span>
                  </div>
                  <div className="whitespace-pre-wrap text-[12.5px] text-ink-2">{t.note}</div>
                </div>
              </li>
            ))}
          </ol>
          <Link href={`/m/coding/${feature.id}?step=jira`} className={BTN + ' mt-2 self-start'}>
            Sang bước Chia task Jira →
          </Link>
        </details>
      )}
    </div>
  )
}

function ReportCard({ result: r, feature, task }: { result: AgentResult; feature: { jiraKey: string; title: string }; task: TaskView }) {
  const bug = new URLSearchParams({ view: 'new', kind: 'bugfix', key: task.jiraKey || feature.jiraKey, title: task.title || feature.title })
  return (
    <div className="flex flex-col gap-4">
      <section aria-labelledby="rep-h" className={CARD + ' flex flex-col gap-2.5'}>
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="rep-h" className="text-[14px] font-semibold">
            Báo cáo điều tra
          </h2>
          <span className="text-[12px] text-ink-3">đã lưu vào investigations/ trong thư mục chung</span>
          <div className="ml-auto flex gap-2">
            <CopyButton text={r.report || r.summary} label="Copy báo cáo" />
            <Link href={`/m/coding?${bug}`} className={BTN_PRI}>
              Chuyển thành fix bug
            </Link>
            <Help text="Mở form Việc mới loại fix bug, điền sẵn mã Jira và tiêu đề của ticket này. Chưa tạo gì cho tới khi bạn lưu ở form đó." />
          </div>
        </div>
        <div className="font-medium">{r.summary}</div>
        {r.report && <Markdown text={r.report} doc />}
      </section>
      {r.jira && (
        <section aria-labelledby="jira-h" className={CARD + ' flex flex-col gap-2'}>
          <div className="flex items-center gap-2">
            <h2 id="jira-h" className="text-[14px] font-semibold">
              Để copy lên ticket Jira
            </h2>
            <span className="text-[12px] text-ink-3">app không ghi lên Jira — bạn tự dán vào comment</span>
            <CopyButton text={r.jira} label="Copy markdown" className="ml-auto" />
          </div>
          <pre className="max-h-[420px] overflow-auto whitespace-pre-wrap rounded-md bg-ground p-3 font-mono text-[12px] leading-relaxed">{r.jira}</pre>
        </section>
      )}
    </div>
  )
}

/* ── talking to the agent ───────────────────────────────────────────────── */

/**
 * The images a UI-mockup agent asks about, in the question box itself: on a long page they sit further down
 * (Mockup từng màn), out of sight beside the chat.
 */
function QuestionShots({ task: t, turns }: { task: TaskView; turns: number }) {
  const [files, setFiles] = useState<string[]>([])
  const [vers, setVers] = useState<Record<string, number>>({})
  const opts = t.result?.mockupOptions ?? []
  const slugs = [...new Set(opts.map((o) => o.slug))]
  const shotsOf = (all: string[]) =>
    slugs.flatMap((slug) => {
      const options = all.filter((n) => n.startsWith(`${slug}--`))
      return options.length ? options : all.filter((n) => n.startsWith(`${slug}.`) || n.startsWith(`${slug}_`))
    })
  // The app copies the images into docs/mockups/ only after the agent's turn ends (a few seconds after the
  // question shows): look again on every new message, and keep looking for a while until they are there.
  useEffect(() => {
    let stop = false
    let tries = 0
    const look = async () => {
      const r = await mockupsAction(t.featureId).catch(() => ({ files: [] as string[], versions: {} as Record<string, number> }))
      if (stop) return
      setFiles(r.files ?? [])
      setVers(r.versions ?? {})
      if (!shotsOf(r.files ?? []).length && slugs.length && ++tries < 20) timer = setTimeout(look, 3000)
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    void look()
    return () => {
      stop = true
      clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t.featureId, t.updatedAt, turns, slugs.join('|')])
  const shots = shotsOf(files)
  if (!shots.length) return null
  const img = (n: string) => `/api/coding/file?featureId=${t.featureId}&rel=${encodeURIComponent(`docs/mockups/${n}`)}${vers[n] ? `&v=${vers[n]}` : ''}`
  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-warn/40 bg-warn-soft px-2.5 py-2">
      <div className="flex items-center gap-2">
        <span className="text-[12px] font-semibold text-warn">Ảnh agent đang hỏi · {shots.length} ảnh</span>
        <button
          type="button"
          className="ml-auto text-[11.5px] text-accent underline-offset-2 hover:underline"
          onClick={() => document.querySelector('[aria-label="Phương án mockup"]')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
        >
          Xem lớn ở mục Mockup từng màn
        </button>
      </div>
      <div className="flex gap-2 overflow-x-auto pb-1">
        {shots.map((n) => {
          const l = shotLabel(n, opts)
          return (
            <figure key={n} className="flex w-[120px] shrink-0 flex-col gap-1 rounded-md border border-line bg-surface p-1.5">
              <ZoomImg src={img(n)} alt={`${l.title} — ${n}`} className="h-[210px] w-full rounded bg-white object-contain" />
              <figcaption className="line-clamp-2 text-[11px] font-medium" title={n}>
                {l.option ? `${l.option} · ` : ''}
                {l.title}
              </figcaption>
            </figure>
          )
        })}
      </div>
    </div>
  )
}

type ChatMode = 'discuss' | 'work'

/** The two tabs of the floating chat: talk (read-only) and work (the agent acts). */
function ChatSwitch({ mode, onMode }: { mode: ChatMode; onMode: (m: ChatMode) => void }) {
  const tab = (m: ChatMode, label: string, help: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={mode === m}
      title={help}
      onClick={() => onMode(m)}
      className={'rounded-md px-2.5 py-1 text-[13px] font-semibold ' + (mode === m ? 'bg-surface text-ink shadow-sm' : 'text-ink-3 hover:text-ink')}
    >
      {label}
    </button>
  )
  return (
    <div role="tablist" aria-label="Kiểu trò chuyện" className="flex w-fit gap-0.5 rounded-lg border border-line bg-ground p-0.5">
      {tab('discuss', '💬 Trao đổi', 'Hỏi, bàn với Claude — chỉ đọc, không sửa gì; có nút hành động khi đã chốt')}
      {tab('work', '🛠 Giao việc', 'Nhắn việc cho agent của task — agent làm thật')}
    </div>
  )
}

function Chat({
  task: t,
  turns,
  running,
  box,
  onSent,
  onNeedsBranch,
  onFold,
  switcher,
}: {
  task: TaskView
  turns: TurnView[]
  running: boolean
  box: React.RefObject<HTMLTextAreaElement | null>
  onSent: () => Promise<void>
  onNeedsBranch: (text: string) => void
  onFold: () => void
  switcher: React.ReactNode
}) {
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' })
  }, [turns.length])

  // Resolves true when the text was taken (sent, or waiting on the branch question): the box empties then.
  const send = (body: string) =>
    new Promise<boolean>((done) =>
      start(async () => {
        const r = await talkAction(t.id, body)
        if (r.needsBranch) {
          onNeedsBranch(body)
          done(true)
          return
        }
        setMsg(r.ok ? (r.message === 'Agent bắt đầu làm.' ? '' : r.message) : r.message)
        done(r.ok)
        await onSent()
      }),
    )

  const question = t.state === 'question' ? t.result : null

  return (
    // A chat window floating at the bottom right (like a support chat): the page keeps its whole width; the messages scroll inside.
    <section
      aria-labelledby="chat-h"
      onKeyDown={(e) => e.key === 'Escape' && onFold()}
      className="fixed right-5 bottom-5 z-40 flex h-[min(680px,calc(100vh-2.5rem))] w-[min(440px,calc(100vw-2.5rem))] flex-col overflow-hidden rounded-[14px] border border-line-strong bg-surface shadow-2xl"
    >
      <div className="flex shrink-0 items-start gap-2 border-b border-line bg-surface-2 px-4 py-2.5">
        <div className="min-w-0 flex-1">
          <h2 id="chat-h" className="sr-only">
            Giao việc cho agent
          </h2>
          <div className="flex items-center gap-2">
            {switcher}
            {running && <span className="size-2 animate-pulse rounded-full bg-accent" aria-label="agent đang chạy" />}
          </div>
          <p className="mt-1 text-[11.5px] text-ink-3">Tin nhắn ở đây là việc cho agent của task — nó làm (sửa code / tài liệu) khi xong bước đang làm. Cần nói ngay thì bấm Dừng rồi nhắn.</p>
        </div>
        <button type="button" onClick={onFold} className={BTN_GHOST + ' !px-2 text-[16px] leading-none'} title="Thu nhỏ (Esc)" aria-label="Thu nhỏ khung chat">
          ⌄
        </button>
      </div>
      <div className="flex min-h-[35%] flex-1 flex-col gap-2 overflow-x-hidden overflow-y-auto px-4 py-3 break-words [&_code]:break-all [&_pre]:whitespace-pre-wrap">
        {turns.length === 0 && <span className="text-[12.5px] text-ink-3">Chưa có trao đổi.</span>}
        {turns.map((m) =>
          m.role === 'user' ? (
            <div key={m.id} className="ml-8 rounded-[10px] bg-accent-soft px-3 py-2 text-[12.5px]">
              <div className="mb-0.5 text-[11px] text-accent-ink">
                Bạn · <Ago epoch={m.createdAt} />
                {m.state === 'queued' ? ' · chờ agent đọc' : ''}
              </div>
              <div className="whitespace-pre-wrap">{m.body}</div>
            </div>
          ) : m.role === 'review' ? (
            <div key={m.id} className="mr-8 rounded-[10px] border border-blue/40 bg-blue-soft/40 px-3 py-2 text-[12.5px]">
              <div className="mb-0.5 text-[11px] text-blue-ink">
                Reviewer · <Ago epoch={m.createdAt} />
                {m.costUsd ? ` · $${m.costUsd.toFixed(2)}` : ''}
              </div>
              {m.state === 'running' ? <span className="animate-pulse text-ink-2">Đang soát thay đổi…</span> : m.state === 'done' ? <Markdown text={m.body} doc /> : <span className="text-crit">{m.message || 'Lượt soát dừng mà không rõ lý do — bấm «Review lại».'}</span>}
              {m.review && m.review.findings.length > 0 && (
                <details className="mt-1">
                  <summary className="cursor-pointer text-[12px] text-ink-2">Xem {m.review.findings.length} điểm</summary>
                  <ReviewList review={m.review} />
                </details>
              )}
            </div>
          ) : m.role === 'app' ? (
            <div key={m.id} className="rounded-[10px] border border-line px-3 py-2 text-[12px] text-ink-2">
              <div className="mb-0.5 text-[11px] text-ink-3">App · <Ago epoch={m.createdAt} /></div>
              <Markdown text={m.body} doc />
            </div>
          ) : (
            <div key={m.id} className="mr-8 rounded-[10px] bg-surface-2 px-3 py-2 text-[12.5px]">
              <div className="mb-0.5 text-[11px] text-ink-3">
                Agent · <Ago epoch={m.createdAt} />
                {m.costUsd ? ` · $${m.costUsd.toFixed(2)}` : ''}
              </div>
              {m.state === 'running' ? (
                <RunningNote startedAt={m.createdAt} lastLogAt={m.lastLogAt} activity={m.activity} />
              ) : m.state === 'done' ? (
                <>
                  <Markdown text={m.body} doc />
                  {m.withheld && (
                    <div className="mt-2 flex flex-col items-start gap-1 rounded-md border border-warn/40 bg-warn-soft px-2.5 py-2">
                      <span>Chưa có trong tài liệu: {m.withheld.map((x) => `«${x}»`).join(', ')}</span>
                      <button type="button" className={BTN_PRI + ' !py-1 text-[12px]'} disabled={busy || running} onClick={() => start(async () => { const r = await applyWithheldAction(t.id, m.id); setMsg(r.message); await onSent() })}>
                        {busy ? 'Đang ghi…' : 'Áp dụng các chỗ sửa này'}
                      </button>
                    </div>
                  )}
                  {m.result?.status === 'question' && m.result.question && <div className="mt-1.5 font-medium text-warn">Hỏi: {m.result.question}</div>}
                  {m.result?.docChange && (
                    <div className="mt-1.5">
                      <DocChange featureId={t.featureId} taskId={t.id} source={`msg:${m.id}`} suggestion={m.result.docChange} done={t.docCrs[`msg:${m.id}`]} mockup={t.uiMockup} code={isCoding(t)} scope={m.result.docScope} />
                    </div>
                  )}
                </>
              ) : (
                <span className="flex flex-col items-start gap-1.5">
                  <span className="text-crit">{m.message || 'Lượt này dừng mà không rõ lý do.'}</span>
                  {m.id === turns.filter((x) => x.role === 'agent').at(-1)?.id && t.state === 'failed' && (
                    <button type="button" className={BTN + ' !py-1 text-[12px]'} disabled={busy} onClick={() => start(async () => { const r = await retryTurnAction(t.id, m.id); setMsg(r.ok ? '' : r.message); await onSent() })}>
                      Gửi lại yêu cầu này
                    </button>
                  )}
                </span>
              )}
            </div>
          ),
        )}
        <div ref={end} />
      </div>
      {/* The reply area never takes the whole window: long quick answers scroll inside it, the messages above stay scrollable. */}
      <div className="flex min-h-0 shrink flex-col gap-2 overflow-y-auto border-t [&>*]:shrink-0 border-line px-4 py-3">
      {turns.length > 0 && (t.mode === 'code' || t.mode === 'investigate') && <DocChange featureId={t.featureId} taskId={t.id} source="msg:new" mockup={t.uiMockup} code={isCoding(t)} />}

      {question && t.uiMockup && <QuestionShots task={t} turns={turns.length} />}
      {question && question.options.length > 0 && (
        <div className="flex flex-col gap-1.5 rounded-md border border-warn/40 bg-warn-soft px-2.5 py-2">
          <span className="text-[12px] font-semibold text-warn">Chọn nhanh câu trả lời</span>
          <div className="flex max-h-[30vh] flex-wrap gap-1.5 overflow-y-auto">
            {question.options.map((o) => (
              <button key={o} type="button" className={BTN + ' text-left'} disabled={busy} onClick={() => send(o)}>
                {o}
              </button>
            ))}
          </div>
          <span className="text-[11.5px] text-ink-3">Agent sẽ ghi câu trả lời thành một quyết định trong thư mục chung.</span>
        </div>
      )}

      <Composer box={box} asking={Boolean(question)} running={running} busy={busy} msg={msg} onSend={send} />
      </div>
    </section>
  )
}

/* ── subtasks done together, tasks waited for ─────────────────────────── */

/** The other Jira subtasks this task does (same branch / PR) and the tasks merged before its branch is cut. */
function TaskLinks({ task: t, onChanged }: { task: TaskView; onChanged: () => Promise<void> }) {
  const [edit, setEdit] = useState(false)
  const [keys, setKeys] = useState(t.keys.filter((k) => k !== t.jiraKey).join(', '))
  const [wait, setWait] = useState(t.waitFor.join(', '))
  const [pair, setPair] = useState(t.pairWith.join(', '))
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const extra = t.keys.filter((k) => k !== t.jiraKey)
  const save = () =>
    start(async () => {
      const r = await setTaskLinksAction(t.id, [keys], [wait], [pair])
      setMsg(r.ok ? '' : r.message)
      if (r.ok) {
        setEdit(false)
        await onChanged()
      }
    })
  return (
    <section aria-label="Subtask làm chung và task phải đợi" className={CARD + ' flex flex-col gap-2 text-[12.5px]'}>
      {!edit ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span>
            <span className="text-ink-3">Làm chung:</span> {extra.length ? <span className="font-mono">{extra.join(', ')}</span> : <span className="text-ink-3">—</span>}
          </span>
          <span>
            <span className="text-ink-3">Đợi task:</span> {t.waitFor.length ? <span className="font-mono">{t.waitFor.join(', ')}</span> : <span className="text-ink-3">—</span>}
          </span>
          <span>
            <span className="text-ink-3">Đi cùng:</span> {t.pairWith.length ? <span className="font-mono">{t.pairWith.join(', ')}</span> : <span className="text-ink-3">—</span>}
          </span>
          <button type="button" className="ml-auto text-[12px] text-accent-ink underline" onClick={() => setEdit(true)}>
            Sửa
          </button>
        </div>
      ) : (
        <>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="flex flex-col gap-1">
              <span className="text-[12px] text-ink-2">Làm chung subtask (mã Jira — cùng nhánh, cùng PR)</span>
              <input value={keys} onChange={(e) => setKeys(e.target.value.toUpperCase())} placeholder="VT-7443, VT-7444" className={INPUT + ' font-mono text-[12px]'} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[12px] text-ink-2">Đợi task (merge xong mới tách nhánh — repo nào cũng được)</span>
              <input value={wait} onChange={(e) => setWait(e.target.value.toUpperCase())} placeholder="VT-7444" className={INPUT + ' font-mono text-[12px]'} />
            </label>
            <label className="flex flex-col gap-1 sm:col-span-2">
              <span className="text-[12px] text-ink-2">Đi cùng task (repo khác, code và test chung trước khi merge — vd task SDK ⇄ task iOS dùng API mới)</span>
              <input value={pair} onChange={(e) => setPair(e.target.value.toUpperCase())} placeholder="VT-7442" className={INPUT + ' font-mono text-[12px]'} />
            </label>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" className={BTN_PRI} disabled={busy} onClick={save}>
              Lưu
            </button>
            <Help align="left" text="Lưu vào task này (chỉ trong app, không ghi lên Jira): subtask làm chung (cùng nhánh, cùng PR); task phải đợi (chưa merge thì app không cho tách nhánh); task đi cùng (không chặn tách nhánh — hai agent đọc được code của nhau, app nhúng SDK local vào app để test chung, case test chung chặn PR của cả hai)." />
            <button type="button" className={BTN} disabled={busy} onClick={() => setEdit(false)}>
              Thôi
            </button>
            {msg && <span className="text-crit">{msg}</span>}
          </div>
        </>
      )}
      {t.waitFor.length > 0 && !t.worktree && <span className="text-[12px] text-ink-3">Nhánh của task chỉ được tách khi các task được đợi đã merge; app kiểm tra lúc bạn cho agent chạy.</span>}
    </section>
  )
}

/* ── the PR into the feature branch ─────────────────────────────────────── */

function PrPanel({ taskId, state, base, uiMockup, held = null, readyHeld = null, onChanged }: { taskId: number; state: string; base: string; uiMockup?: boolean; held?: string | null; readyHeld?: string | null; onChanged: () => Promise<void> }) {
  const [info, setInfo] = useState<Awaited<ReturnType<typeof prAction>> | null>(null)
  const [busy, start] = useTransition()
  const check = useCallback(
    () =>
      start(async () => {
        const r = await prAction(taskId)
        setInfo(r)
        await onChanged()
      }),
    [taskId, onChanged],
  )
  useEffect(() => {
    void prAction(taskId).then(setInfo)
  }, [taskId])
  const pr = info?.pr
  // Reading GitHub moved the task on (its PR is open / merged): the rest of the page still shows it as pushed only.
  const behind = !!pr && ((pr.merged && state !== 'merged') || (!pr.merged && pr.state === 'open' && state === 'pushed'))
  useEffect(() => {
    if (behind) void onChanged()
  }, [behind, onChanged])
  // GitLab: merge requests, «Draft:» in the title, no Copilot — the review goes through the Code review module.
  const gl = info?.forge === 'gitlab'
  const RQ = gl ? 'MR' : 'PR'
  const HOST = gl ? 'GitLab' : 'GitHub'
  return (
    <section aria-labelledby="pr-h" className={CARD + ' flex flex-col gap-2.5 ' + (state === 'merged' ? '' : 'border-warn/40')}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="pr-h" className="text-[14px] font-semibold">
          {RQ} vào <span className="font-mono">{base}</span>
        </h2>
        <button type="button" className="ml-auto text-[12px] text-ink-3 hover:text-ink" disabled={busy} onClick={check}>
          {busy ? 'Đang kiểm tra…' : `Kiểm tra lại trên ${HOST}`}
        </button>
        <Help text={`Đọc lại ${RQ} của nhánh task trên ${HOST} (không ghi gì lên ${HOST}). ${RQ} đã merge / đang mở thì app cập nhật trạng thái task theo.`} />
      </div>
      {!info ? (
        <span className="text-[12.5px] text-ink-3">Đang đọc PR / MR…</span>
      ) : pr?.merged ? (
        <span className="text-[12.5px] text-good">
          ✓ {RQ} <a href={pr.url} target="_blank" rel="noreferrer" className="underline">#{pr.number}</a> đã merge — có thể tách nhánh task tiếp theo.
          {uiMockup && (
            <span className="mt-1 block text-ink-2">
              Nhánh mockup này đã xong — đừng commit tiếp vào nó (đã squash nên lịch sử lệch nhánh feature). Cần sửa UI thì sửa trong task code, hoặc phác thảo / mockup lại ở trang Mockup: app tạo task mockup mới, nhánh mới tách từ nhánh feature.
            </span>
          )}
        </span>
      ) : pr && pr.state === 'open' ? (
        <div className="flex flex-col gap-1 text-[12.5px]">
          <span>
            {RQ} <a href={pr.url} target="_blank" rel="noreferrer" className="font-medium text-accent-ink underline">{gl ? '!' : '#'}{pr.number}</a> {pr.draft ? <b>(Draft)</b> : ''} đang mở
            {pr.draft ? ` — ${gl ? 'Code review' : 'Copilot / Code review'} xem code; sửa theo review (nhắn agent), push tiếp, rồi test manual.` : ' — chờ review đủ và merge.'} Task sau chỉ tách nhánh được khi {RQ} này merge xong.
          </span>
          {pr.draft && !readyHeld && <span className="text-good">✓ Đủ test — {gl ? 'bỏ Draft của MR («Mark as ready») trên GitLab' : 'chuyển PR sang «Ready for review» trên GitHub'} được rồi.</span>}
          {pr.draft && readyHeld && <span className="text-warn">Giữ Draft tới khi test xong: {readyHeld}</span>}
          {!pr.draft && readyHeld && (
            <span className="text-warn">⚠ {RQ} đang Ready for review nhưng còn case chưa pass: {readyHeld} — chuyển về Draft trên {HOST} hoặc test xong trước khi xin review / merge.</span>
          )}
        </div>
      ) : (
        <>
          <span className="text-[12.5px]">
            Chưa có {RQ}{pr ? ` (${RQ} ${gl ? '!' : '#'}${pr.number} đã đóng mà không merge)` : ''}. Soạn tiêu đề và mô tả theo quy tắc rồi bấm tạo trên {HOST} — app không tự tạo {RQ}.
          </span>
          {held ? (
            <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-warn">
              <span>🔒 Chưa tạo {RQ} được: {held}</span>
            </div>
          ) : (
          <>
          {readyHeld && (
            <div className="rounded-md border border-accent/40 bg-accent-soft px-3 py-1.5 text-[12.5px]">
              Tạo {RQ} dạng <b>Draft</b> ({gl ? 'trên GitLab tích «Mark as draft»' : 'trên GitHub chọn «Create draft pull request»'}) để {gl ? 'Code review' : 'Copilot / Code review'} xem code trước khi test manual. Còn: {readyHeld}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {info.compose && (
              <span className="inline-flex items-center gap-1.5">
              <a href={readyHeld ? `${info.compose}&draft=1` : info.compose} className={BTN_PRI}>
                {readyHeld ? `Soạn ${RQ} Draft` : `Soạn ${RQ}`}
              </a>
              <Help align="left" text={`Mở trang Soạn PR bên Git & PR: tiêu đề, mô tả, label theo quy tắc PR của team, soạn trước khi tạo ${RQ}. App không tự tạo ${RQ} — bạn bấm tạo trên ${HOST}.`} />
              </span>
            )}
            {info.compare && (
              <span className="inline-flex items-center gap-1.5">
              <a href={info.compare} target="_blank" rel="noreferrer" className={BTN}>
                {gl ? 'Mở trang tạo MR trên GitLab ↗' : 'Mở trang so sánh trên GitHub ↗'}
              </a>
              <Help text={gl ? 'Mở trang «New merge request» của GitLab (nhánh task → nhánh đích đã điền sẵn) ở tab mới — nơi bạn tự bấm tạo MR. App không ghi gì.' : 'Mở trang compare của GitHub (nhánh task → nhánh đích) ở tab mới — nơi bạn tự bấm tạo PR. App không ghi gì.'} />
              </span>
            )}
          </div>
          </>
          )}
        </>
      )}
      {info?.squash && !pr?.merged && <SquashHint squash={info.squash} />}
      {info?.message && <span className="text-[12px] text-crit">{info.message}</span>}
    </section>
  )
}

/** The one commit the squash merge should leave, per the commit rule — to paste into GitHub's «Squash and merge». */
function SquashHint({ squash }: { squash: { title: string; body: string; commits: number } }) {
  const [copied, setCopied] = useState('')
  const copy = (what: string, text: string) =>
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(what)
      setTimeout(() => setCopied(''), 1500)
    })
  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-line bg-surface-2 px-3 py-2">
      <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
        <span className="font-semibold">Gợi ý commit khi squash</span>
        <span className="text-ink-3">{squash.commits} commit → 1 · merge bằng «Squash and merge», dán tiêu đề và nội dung dưới đây (sửa nếu cần)</span>
      </div>
      <div className="flex items-start gap-2">
        <code className="min-w-0 flex-1 break-words font-mono text-[12.5px]">{squash.title}</code>
        <button type="button" className="shrink-0 text-[12px] text-accent-ink underline" onClick={() => copy('title', squash.title)}>
          {copied === 'title' ? 'Đã chép' : 'Chép tiêu đề'}
        </button>
      </div>
      {squash.body && (
        <div className="flex items-start gap-2">
          <pre className="min-w-0 flex-1 whitespace-pre-wrap font-mono text-[12px] text-ink-2">{squash.body}</pre>
          <button type="button" className="shrink-0 text-[12px] text-accent-ink underline" onClick={() => copy('body', squash.body)}>
            {copied === 'body' ? 'Đã chép' : 'Chép nội dung'}
          </button>
        </div>
      )}
    </div>
  )
}

/* ── step 8: comments on the PR ─────────────────────────────────────────── */

/** The open PR in review: Copilot on GitHub and a round in the Code review module, one click to queue / re-queue. */
/**
 * Review of the task's PR, in one card. Two separate reviewers write on the same PR: Copilot (GitHub's bot) and
 * Code review (this app's module, Claude — review only, it posts its points as comments). One button sends what is
 * still open from both to the task's agent; the comments themselves fold below, to pick some by hand.
 */
/** Review points changed on this page (skipped, settled by hand): every review panel reads them again. */
const REVIEW_CHANGED = 'coding:review-changed'
const reviewChanged = () => window.dispatchEvent(new Event(REVIEW_CHANGED))
function useOnReviewChanged(fn: () => void) {
  useEffect(() => {
    window.addEventListener(REVIEW_CHANGED, fn)
    return () => window.removeEventListener(REVIEW_CHANGED, fn)
  }, [fn])
}

/** Copilot's newest review, also when it wrote no new comment: when, and which points it still lists as open. */
function CopilotRoundLine({ round }: { round: NonNullable<PrReviewView['copilotRound']> }) {
  const fresh = round.open.filter((x) => x.isNew).length
  const waiting = round.open.filter((x) => !x.answered).length
  return (
    <div className="flex flex-col gap-1 pb-2 text-ink-2 sm:pl-[162px]">
      <span>
        Lượt mới nhất{' '}
        <a href={round.url} target="_blank" rel="noreferrer" className="text-accent-ink underline">
          {new Date(round.at).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })} ↗
        </a>
        {round.approved ? ' · đã approve' : fresh ? ` · ${fresh} điểm mới` : ' · không có điểm mới'}
        {round.open.length > 0 && (waiting ? ` · còn ${waiting} điểm chưa trả lời` : ` · ${round.open.length} điểm Copilot còn để mở đều đã trả lời, chỉ chờ Resolve`)}
      </span>
      {round.open.length > 0 && (
        <ul className="flex flex-col gap-0.5">
          {round.open.map((x) => (
            <li key={x.url + x.title}>
              <span className={x.answered ? 'text-good' : 'text-warn'}>{x.answered ? '✓ đã trả lời' : '○ chưa trả lời'}</span>{' '}
              <a href={x.url} target="_blank" rel="noreferrer" className="underline">
                {x.title}
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

const AUTO_VI = { soon: 'Agent sắp tự xem', queued: 'Đang xếp hàng chờ agent rảnh', running: 'Agent đang chạy, còn chờ xem', paused: 'App đang tạm dừng, agent chưa xem' } as const

/** `unpushed`: the branch has a change not on the PR yet (waits for commit / push) — what is shown is the PR as it is. */
function PrReviewPanel({ taskId, uiMockup, unpushed = false, handled = 0, onStarted }: { taskId: number; uiMockup?: boolean; unpushed?: boolean; handled?: number; onStarted: () => Promise<void> }) {
  const [v, setV] = useState<PrReviewView | null>(null)
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const load = useCallback(async () => {
    const r = await prReviewAction(taskId)
    if (!r.ok) return setMsg(r.message)
    setV(r.view ?? null)
    return r.view
  }, [taskId])
  // `handled` changes when an agent turn ends with new replies: what is left is read again.
  useEffect(() => {
    void load()
  }, [load, handled])
  useOnReviewChanged(useCallback(() => void load(), [load]))
  // Back from the GitHub tab: a review that came meanwhile shows without «Tải lại». At most once a minute.
  const readAt = useRef(0)
  useEffect(() => {
    readAt.current = Date.now()
    const back = () => {
      if (document.visibilityState !== 'visible' || Date.now() - readAt.current < 60_000) return
      readAt.current = Date.now()
      void load()
    }
    document.addEventListener('visibilitychange', back)
    window.addEventListener('focus', back)
    return () => {
      document.removeEventListener('visibilitychange', back)
      window.removeEventListener('focus', back)
    }
  }, [load])
  const live = !!v?.review?.live
  const auto = v?.auto ?? ''
  useEffect(() => {
    if (!live && !auto) return
    const id = setInterval(() => void load(), 15_000)
    return () => clearInterval(id)
  }, [live, auto, load])
  // The agent starts by itself: the page (this machine's own data) is read until it shows the turn.
  useEffect(() => {
    if (!auto) return
    const id = setInterval(() => void onStarted(), 5000)
    return () => clearInterval(id)
  }, [auto, onStarted])
  if (!v && !msg) return <LoadingPanel title="Review PR" lines={3} note="Đang đọc PR, Copilot và Code review…" />
  if (!v?.pr) return msg ? <div className={CARD + ' text-[12.5px] text-ink-3'}>{msg}</div> : null
  const rv = v.review
  const queue = () =>
    start(async () => {
      const r = await queuePrReviewAction(taskId)
      const now = await load()
      // The Code review row says it is running (also when a round was already on): nothing more to say.
      setMsg(now?.review?.live ? '' : r.message)
    })
  const others = Math.max(0, v.open - v.copilot.open)
  const { left } = v
  const othersAnswered = left.answered - v.copilot.answered
  // Said apart: nobody handled it (a turn to ask for) · the agent did, the user's move · answered, only Resolve left.
  const fresh = left.fresh + left.freshFindings
  const count = (comments: number, points: number) => [comments ? `${comments} comment` : '', points ? `${points} điểm Code review` : ''].filter(Boolean).join(' + ')
  const threadsState = (open: number, answered: number) =>
    open > answered ? (
      <span className="text-warn">
        {open - answered} comment chưa trả lời{answered ? ` · ${answered} đã trả lời, chờ resolve` : ''}
      </span>
    ) : (
      <span className="text-good">✓ {answered} comment đã trả lời hết · chờ resolve trên GitHub</span>
    )
  const verdict = rv?.verdict && rv.verdict in VERDICT_VI ? VERDICT_VI[rv.verdict as keyof typeof VERDICT_VI] : rv?.verdict
  const todo = v.open > 0 || v.findings > 0
  const row = (who: string, what: string, status: React.ReactNode, actions?: React.ReactNode) => (
    <div className="grid grid-cols-[150px_1fr] items-start gap-x-3 gap-y-1 border-t border-line py-2 first:border-t-0 sm:grid-cols-[150px_1fr_auto] sm:items-center">
      <span className="flex flex-col">
        <span className="font-medium">{who}</span>
        <span className="text-[11.5px] text-ink-3">{what}</span>
      </span>
      <span>{status}</span>
      {actions && <span className="col-span-2 flex flex-wrap items-center gap-1.5 sm:col-span-1">{actions}</span>}
    </div>
  )
  return (
    <section aria-labelledby="prr-h" className={CARD + ' flex flex-col gap-2.5 text-[12.5px]'}>
      <div className="flex items-center gap-2">
        <h2 id="prr-h" className="text-[14px] font-semibold">
          Review PR{' '}
          <a href={v.pr.url} target="_blank" rel="noreferrer" className="text-accent-ink underline">
            #{v.pr.number} ↗
          </a>
          {v.pr.draft && <span className="ml-1.5 rounded bg-surface-2 px-1.5 text-[11px] font-normal text-ink-3">Draft</span>}
        </h2>
        <Help text="Hai nguồn review riêng, cùng viết comment lên PR này: Copilot (bot của GitHub) và Code review (module của app, Claude đọc code — chỉ review, không sửa). Xử lý thì gom chung: agent của task kiểm từng điểm và gợi ý, bạn chọn sửa hay không rồi agent mới làm." />
        <button type="button" className="ml-auto text-[12px] text-ink-3 hover:text-ink" onClick={() => void load()}>
          Tải lại
        </button>
      </div>

      {unpushed && (
        <div className="rounded-md border border-blue/40 bg-blue-soft/40 px-3 py-1.5 text-ink-2">
          Nhánh có thay đổi mới chưa lên PR (chờ duyệt commit / push) — dưới đây là PR như đang có trên GitHub. Push xong thì «Review lại» trên code mới.
        </div>
      )}
      <div className="flex flex-col rounded-md border border-line px-3">
        {row(
          'Copilot',
          'bot review của GitHub',
          v.copilot.reviewed ? (
            v.copilot.open ? threadsState(v.copilot.open, v.copilot.answered) : <span className="text-good">✓ không còn comment mở</span>
          ) : (
            <span className="text-ink-3">chưa review — yêu cầu trên GitHub: Reviewers → Copilot</span>
          ),
        )}
        {v.copilotRound && <CopilotRoundLine round={v.copilotRound} />}
        {/* A UI mockup was self-reviewed against the FRD: no Code review round, only Copilot / people to answer. */}
        {!uiMockup && row(
          'Code review',
          'Claude, module Code review',
          !rv ? (
            <span className="text-ink-3">chưa review</span>
          ) : live ? (
            <span className="text-accent-ink">vòng {rv.round} đang review…</span>
          ) : rv.state === 'done' ? (
            <span className={v.findings > left.fixedFindings ? 'text-warn' : 'text-good'}>
              {/* The round's verdict is from before the fixes: said only while something is left that nobody looked at. */}
              vòng {rv.round} xong{verdict && (!v.findings || left.freshFindings) ? ` · ${verdict}` : ''} ·{' '}
              {v.findings
                ? [left.freshFindings ? `${left.freshFindings} điểm chưa xử lý` : '', left.fixedFindings ? `${left.fixedFindings} điểm đã sửa, chờ kiểm lại` : '', left.handledFindings > left.fixedFindings ? `${left.handledFindings - left.fixedFindings} điểm còn việc` : ''].filter(Boolean).join(' · ')
                : '✓ không còn điểm mở'}
            </span>
          ) : (
            <span className="text-warn">
              vòng {rv.round}: {rv.state}
            </span>
          ),
          <>
            {rv && (
              <a href={`/m/code-review/${rv.itemId}`} target="_blank" rel="noreferrer" className={BTN + ' !py-0.5 text-[12px]'}>
                Mở ↗
              </a>
            )}
            {!live && (
              <button
                type="button"
                className={(rv ? BTN : BTN_PRI) + ' !py-0.5 text-[12px]'}
                disabled={busy || unpushed}
                onClick={queue}
                title={unpushed ? 'Thay đổi mới chưa lên PR — push trước rồi review lại, không thì vòng review đọc code cũ.' : 'Xếp một vòng review trên code mới nhất của PR (vd sau khi đã push bản sửa). Tốn token.'}
              >
                {rv ? 'Review lại' : 'Yêu cầu review'}
              </button>
            )}
          </>,
        )}
        {v.findings > 0 && <ReviewPointsList key={`p${rv?.round}-${v.findings}-${left.freshFindings}-${live}`} taskId={taskId} onStarted={onStarted} />}
        {others > 0 && row('Người khác', 'comment trên PR', threadsState(others, othersAnswered))}
      </div>

      {!rv && !live && (
        <div className="rounded-md border border-warn/50 bg-warn-soft/50 px-3 py-1.5 text-warn">
          ⚠ PR này chưa được review bên Code review. Bấm «Yêu cầu review» ở dòng Code review trước khi chuyển PR sang Ready / merge.
        </div>
      )}
      {fresh > 0 && auto && (
        <div className="rounded-md border border-blue/40 bg-blue-soft/40 px-3 py-1.5 text-ink-2">
          <b>
            {AUTO_VI[auto]}: {count(left.fresh, left.freshFindings)}.
          </b>{' '}
          {auto === 'paused' ? 'Bấm chạy tiếp thì agent tự xem.' : 'Chưa cần làm gì: agent xem xong sẽ hỏi bạn sửa hay không, bạn chỉ cần trả lời.'}
        </div>
      )}
      {!auto && (left.fresh > 0 || (!live && left.freshFindings > 0)) && (
        <div className="rounded-md border border-warn/50 bg-warn-soft/50 px-3 py-1.5 text-warn">
          ⚠ Agent chưa xem được: {count(left.fresh, left.freshFindings)}, app không tự thử nữa (đã thử {AUTO_TRIES} lần, hoặc việc không còn đang làm). Xem lỗi trong trao đổi với agent.{left.fresh > 0 && ' Muốn thử lại: mở danh sách comment bên dưới, chọn rồi gửi.'}{left.freshFindings > 0 && ' Điểm Code review: bấm «Review lại».'}
        </div>
      )}
      {/* The points stay open on GitHub / Code review until the replies are sent and the fix pushed: the agent
          already handled them, so what is left is the user's — not another turn. */}
      {live && v.findings > 0 && (
        <div className="rounded-md border border-blue/40 bg-blue-soft/40 px-3 py-1.5 text-ink-2">
          <b>Vòng {rv?.round} đang kiểm lại {v.findings} điểm Code review ở trên.</b> Chưa cần làm gì: xong vòng này, điểm đã sửa tự đóng, còn điểm nào thì hiện lại ở đây.
        </div>
      )}
      {left.asked > 0 && (
        <div className="rounded-md border border-warn/50 bg-warn-soft/50 px-3 py-1.5 text-warn">
          <b>Agent đã gợi ý cho {left.asked} comment, chưa sửa gì.</b> Bạn chọn sửa hay không ở «Xử lý review PR» ở trên.
        </div>
      )}
      {left.drafted > 0 && (
        <div className="rounded-md border border-blue/40 bg-blue-soft/40 px-3 py-1.5 text-ink-2">
          <b>✓ Agent đã xử lý {left.drafted} comment, không cần nhờ lại.</b> Xem và gửi câu trả lời ở «Xử lý review PR» ở trên.
        </div>
      )}
      {left.answered > 0 && (
        <div className="rounded-md border border-good/40 bg-good-soft/40 px-3 py-1.5 text-ink-2">
          <b className="text-good">✓ {left.answered} comment đã xử lý và trả lời trên PR.</b> Chỉ còn bấm Resolve trên GitHub, không cần nhờ agent nữa.
        </div>
      )}
      {!todo && <span className="text-good">✓ Không còn gì phải xử lý trên PR.</span>}
      <PrCommentsPanel key={`c${v.open}-${left.answered}-${left.drafted}-${left.asked}`} taskId={taskId} onStarted={onStarted} embedded />
      {msg && <div className="text-ink-2">{msg}</div>}
    </section>
  )
}

/** One line of an agent's note: no code marks, no «not a refusal» lead (the state says it). */
const plain = (x: string) => x.replace(/^(?:Không đổi code\.\s*)?CHƯA làm(?:, không phải từ chối)?:\s*/, '').replace(/`/g, '').trim()

/** What the agent advises on a point it left open, in a few words: fix or not, and its reason. */
function pointAdvice(p: ReviewPointView): { fix: boolean; why: string } {
  const q = p.ask ? askParts(p.ask) : null
  const best = q?.options.find((o) => o.key === q.pick)
  if (q && best) return { fix: !/^(giữ|không)(?![\p{L}])/iu.test(best.text), why: plain(q.advice.replace(/^\**(?:Tôi|Mình)\s+(?:nghiêng về|đề xuất|khuyên)[^:]*:\**\s*/iu, '')) }
  return p.action === 'wontfix' ? { fix: false, why: plain(p.note) } : { fix: true, why: '' }
}

/** How a Code review point stands, as said in the list. */
const POINT_STATE: Record<ReviewPointView['action'], [string, string]> = {
  '': ['○ agent chưa xem', 'text-warn'],
  question: ['○ chờ bạn quyết', 'text-warn'],
  later: ['○ đã chốt sửa, còn việc phải làm', 'text-warn'],
  wontfix: ['○ agent giữ nguyên', 'text-warn'],
  fixed: ['✓ đã sửa trong code, chờ vòng sau kiểm lại', 'text-good'],
}

/**
 * The Code review points still open, under the «Code review» row as Copilot's are under its own: one line each. Only
 * those the agent left open (kept as they are, or not done yet) carry its advice and the buttons to settle them.
 */
function ReviewPointsList({ taskId, onStarted }: { taskId: number; onStarted: () => Promise<void> }) {
  const [pts, setPts] = useState<ReviewPointView[]>([])
  const [itemId, setItemId] = useState(0)
  const [waits, setWaits] = useState<'' | 'commit' | 'push'>('')
  const [msg, setMsg] = useState('')
  const [form, setForm] = useState<{ id: number; what: 'fix' | 'skip'; note: string } | null>(null)
  const [busy, start] = useTransition()
  const talk = usePointTalks(taskId)
  const load = useCallback(async () => {
    const r = await reviewPointsListAction(taskId)
    if (!r.ok) return setMsg(r.message)
    // Done ones first, then what is left.
    const mine = (p: ReviewPointView) => Number(p.action !== 'fixed')
    setPts([...(r.points ?? [])].sort((a, b) => mine(a) - mine(b)))
    setItemId(r.itemId ?? 0)
    setWaits(r.waits ?? '')
  }, [taskId])
  useEffect(() => {
    void load()
  }, [load])
  useOnWorktreeChanged(taskId, load)
  const act = (go: () => Promise<{ ok: boolean; message: string }>, toAgent: boolean) =>
    start(async () => {
      const r = await go()
      setMsg(r.message)
      if (!r.ok) return
      setForm(null)
      if (toAgent) return onStarted()
      await load()
      reviewChanged()
    })
  const small = ' !py-0.5 text-[12px]'
  const actions = (p: ReviewPointView) => {
    if (form?.id === p.id && form.what === 'fix')
      return (
        <div className="flex flex-col gap-1.5">
          <textarea rows={2} className={INPUT} aria-label="Dặn agent cách sửa" placeholder="Dặn thêm cách sửa (không bắt buộc)" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
          <div className="flex flex-wrap items-center gap-1.5">
            <button type="button" className={BTN_PRI + small} disabled={busy} onClick={() => act(() => decideQuestionsAction(taskId, [{ commentId: p.replyId, choice: 'other', note: ['Sửa điểm này.', form.note.trim()].filter(Boolean).join(' ') }]), true)}>
              Gửi agent sửa
            </button>
            <button type="button" className={BTN_GHOST + small} onClick={() => setForm(null)}>
              Thôi
            </button>
            <span className="text-[12px] text-ink-3">Một lượt agent, tốn token.</span>
          </div>
        </div>
      )
    if (form?.id === p.id)
      return (
        <div className="flex items-center gap-1.5">
          <button type="button" className={BTN + small + ' text-crit'} disabled={busy} onClick={() => act(() => dismissPointAction(taskId, p.id), false)}>
            Đóng, không sửa
          </button>
          <button type="button" className={BTN_GHOST + small} onClick={() => setForm(null)}>
            Thôi
          </button>
        </div>
      )
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        {/* Still to be done is mostly the user's own work: that button first. */}
        <button type="button" className={BTN + small} disabled={busy} title="Bạn đã tự làm việc này: đóng điểm ở đây và bên Code review." onClick={() => act(() => settleAskAction(taskId, p.replyId, ''), false)}>
          Tôi đã tự sửa
        </button>
        {isFormatPoint(p.title) ? (
          // The formatter is run by the user, never by the agent: the button does it, no turn.
          <button type="button" className={BTN_PRI + small} disabled={busy} title="App chạy swiftformat trong thư mục code của task, đúng như CI kiểm. Không tốn lượt agent, chưa commit." onClick={() => act(async () => { const r = await formatLintAction(taskId); if (r.ok) worktreeChanged(taskId); return r }, false)}>
            {busy ? 'Đang chạy…' : 'Tự format'}
          </button>
        ) : (
          <button type="button" className={BTN + small} disabled={busy} onClick={() => setForm({ id: p.id, what: 'fix', note: '' })}>
            Nhờ agent sửa
          </button>
        )}
        <button type="button" className={BTN + small} disabled={busy} title="Đóng điểm này, cả bên Code review. Không tốn lượt agent." onClick={() => setForm({ id: p.id, what: 'skip', note: '' })}>
          Không sửa
        </button>
      </div>
    )
  }
  if (!pts.length) return msg ? <div className="pb-2 text-ink-2 sm:pl-[162px]">{msg}</div> : null
  return (
    <div className="flex flex-col gap-0.5 pb-2 text-ink-2 sm:pl-[162px]">
      {pts.map((p) => {
        const q = p.ask ? askParts(p.ask) : null
        const chosen = /Phương án ([A-H]):/.exec(p.decided)?.[1] ?? ''
        const [state, tone] = POINT_STATE[p.action]
        const level = <span className={p.severity === 'blocker' || p.severity === 'major' ? 'text-crit' : 'text-ink-3'}>· {SEVERITY_LABEL[p.severity as Severity] ?? p.severity}</span>
        // Not seen yet, asked above, or fixed: nothing to settle here, one line as Copilot's.
        if (p.action !== 'later' && p.action !== 'wontfix')
          return (
            <span key={p.id}>
              {p.action === 'fixed' && waits ? <span className="text-warn">✓ đã sửa, còn {waits === 'commit' ? 'commit & push' : 'push'} ở «Duyệt & commit»</span> : <span className={tone}>{state}</span>}{' '}
              <a href={`/m/code-review/${itemId}`} target="_blank" rel="noreferrer" className="underline">
                {p.title}
              </a>{' '}
              {level}
            </span>
          )
        const advice = pointAdvice(p)
        const note = plain(p.note)
        return (
          <details key={p.id} open>
            <summary className="cursor-pointer">
              <span className={tone}>{state}</span> <span className="underline">{p.title}</span>{' '}
              {level}
            </summary>
            <div className="my-1 flex max-w-[720px] flex-col gap-1 rounded-md border border-line px-2.5 py-1.5 text-[12px]">
              {/* The user chose already: asking again what the agent advises reads as if nothing was done. */}
              {p.action === 'wontfix' && (
                <div>
                  <b className="text-ink">Agent đề xuất: </b>
                  <b className={advice.fix ? 'text-good' : 'text-ink'}>{advice.fix ? 'Sửa' : 'Không sửa'}</b>
                  {advice.why && ` — ${advice.why}`}
                </div>
              )}
              {p.action === 'later' && note && (
                <div className="line-clamp-2" title={note}>
                  <b className="text-ink">Còn việc: </b>
                  {note}
                </div>
              )}
              {actions(p)}
              <details>
                <summary className="cursor-pointer text-ink-3 select-none">Chi tiết & trao đổi</summary>
                <div className="mt-1 flex flex-col gap-1.5">
                  {p.file && (
                    <span className="font-mono text-[11.5px] text-ink-3">
                      {p.file}
                      {p.line ? `:${p.line}` : ''}
                    </span>
                  )}
                  {(q?.context || p.note) && <Markdown text={[q?.context, p.note].filter(Boolean).join('\n\n')} doc />}
                  {q && q.options.length > 0 && (
                    <ul className="flex flex-col gap-0.5">
                      {q.options.map((o) => (
                        <li key={o.key} className={o.key === chosen ? 'text-ink' : ''}>
                          <b>{o.key}.</b> {o.text} {o.key === chosen && <b className="text-good">← bạn đã chọn</b>}
                        </li>
                      ))}
                    </ul>
                  )}
                  {p.decided && !(chosen && q?.options.some((o) => o.key === chosen)) && (
                    <div>
                      <b className="text-ink">Bạn đã quyết:</b> {p.decided}
                    </div>
                  )}
                  <details>
                    <summary className="cursor-pointer text-ink-3 select-none">Reviewer viết gì (nguyên văn)</summary>
                    <Markdown text={p.body} doc />
                  </details>
                  <PointTalk taskId={taskId} id={p.replyId} talk={talk} />
                </div>
              </details>
            </div>
          </details>
        )
      })}
      {msg && <span>{msg}</span>}
    </div>
  )
}

const VERDICT_VI = { approve: 'ổn, duyệt được', request_changes: 'cần sửa', comment: 'có góp ý' } as const

/** What the task's agent did about a review point. */
function ActionBadge({ action }: { action: NonNullable<PrThread['action']> }) {
  if (!action) return null
  const A = { fixed: ['Đã sửa', 'bg-good-soft text-good'], wontfix: ['Không sửa (có lý do)', 'bg-surface-2 text-ink-2'], later: ['Chưa làm', 'bg-warn-soft text-warn'], question: ['Chờ bạn quyết', 'bg-warn-soft text-warn'] } as const
  return <span className={'shrink-0 rounded px-1.5 text-[11px] font-medium ' + A[action][1]}>{A[action][0]}</span>
}

/** Unresolved comments on the PR, picked one by one. `embedded`: folded inside the PR review card. */
function PrCommentsPanel({ taskId, onStarted, embedded = false }: { taskId: number; onStarted: () => Promise<void>; embedded?: boolean }) {
  const [threads, setThreads] = useState<PrThread[] | null>(null)
  const talk = usePointTalks(taskId)
  const [prNo, setPrNo] = useState<number | null>(null)
  const [pick, setPick] = useState<Set<number>>(new Set())
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const load = useCallback(async () => {
    const r = await prCommentsAction(taskId)
    if (!r.ok) return setMsg(r.message)
    setPrNo(r.pr?.number ?? null)
    setThreads(r.threads ?? [])
    // New ones go to the agent by themselves: ticked by hand only to have one looked at again.
    setPick(new Set())
  }, [taskId])
  useEffect(() => {
    void load()
  }, [load])
  if (threads === null) return msg ? <div className={CARD + ' text-[12.5px] text-ink-3'}>{msg}</div> : embedded ? null : <LoadingPanel title="Comment trên PR" lines={2} note="Đang đọc comment trên GitHub…" />
  if (prNo === null || threads.length === 0) return null
  // Answered (or skipped) ones fold apart, not ticked: what is left to do is the list, not the whole PR.
  const settled = threads.filter((th) => th.answered || th.closed)
  const open = threads.filter((th) => !th.answered && !th.closed)
  const settledFixed = settled.filter((th) => th.action === 'fixed').length
  const settledKept = settled.filter((th) => th.action === 'wontfix').length
  const thread = (th: PrThread) => (
    <div key={th.commentId} className="flex flex-col gap-1.5">
    <label className="flex items-start gap-2 text-[12.5px]">
      <input
        type="checkbox"
        className="mt-1"
        checked={pick.has(th.commentId)}
        onChange={() =>
          setPick((x) => {
            const n = new Set(x)
            if (n.has(th.commentId)) n.delete(th.commentId)
            else n.add(th.commentId)
            return n
          })
        }
      />
      <span className="min-w-0 flex-1">
        <span className="font-medium">{th.author}</span>
        {th.path && (
          <span className="font-mono text-[11.5px] text-ink-3">
            {' '}
            · {th.path}
            {th.line ? `:${th.line}` : ''}
          </span>
        )}
        {th.action && <span className="ml-1"><ActionBadge action={th.action} /></span>}
        {th.answered && <span className="ml-1 rounded bg-good-soft px-1.5 text-[11px] text-good">đã trả lời trên PR</span>}
        {th.closed && <span className="ml-1 rounded bg-surface-2 px-1.5 text-[11px] text-ink-3" title="Bạn đã đóng điểm này («Không sửa» hoặc «Tôi đã tự sửa»): không gửi cho agent nữa. Reviewer viết tiếp thì điểm tự mở lại.">bạn đã đóng</span>}
        <a href={th.url} target="_blank" rel="noreferrer" className="ml-1 text-[11.5px] text-accent-ink">
          ↗
        </a>
        <span className="mt-0.5 line-clamp-3 whitespace-pre-wrap text-ink-2" style={{ display: "-webkit-box" }} title={th.bodyVi ? `Bản gốc:\n${th.body}` : undefined}>
          {th.bodyVi || th.body}
        </span>
        {th.note && <span className="mt-0.5 block text-ink-3">→ {th.note}</span>}
      </span>
    </label>
    <div className="ml-6">
      <PointTalk taskId={taskId} id={th.commentId} talk={talk} />
    </div>
    </div>
  )
  // A plain function, not a component: a component made in render would remount (and fold) on every click.
  const wrap = (children: React.ReactNode) =>
    embedded ? (
      <details className="rounded-md border border-line px-3 py-2">
        <summary className="cursor-pointer text-[12.5px] text-ink-2 select-none">
          {open.length ? (
            `Xem ${open.length} comment chưa trả lời trên PR — đọc, hỏi agent từng cái${settled.length ? ` · ${settled.length} đã xong, chờ resolve` : ''}`
          ) : (
            <>
              <span className="font-medium text-good">✓ {settled.length} comment đã xong, chờ resolve</span>
              {settledFixed + settledKept > 0 && ` — ${[settledFixed ? `${settledFixed} đã sửa` : '', settledKept ? `${settledKept} không sửa (có lý do)` : ''].filter(Boolean).join(' · ')}`}
            </>
          )}
        </summary>
        <div className="mt-2 flex flex-col gap-2.5">{children}</div>
      </details>
    ) : (
      <section aria-labelledby="prc-h" className={CARD + ' flex flex-col gap-2.5'}>
        <div className="flex items-center gap-2">
          <h2 id="prc-h" className="text-[14px] font-semibold">
            Comment chưa resolve trên PR #{prNo} · {threads.length}
          </h2>
          <button type="button" className="ml-auto text-[12px] text-ink-3 hover:text-ink" onClick={() => void load()}>
            Tải lại
          </button>
        </div>
        {children}
      </section>
    )
  return wrap(
    <>
      {threads.some((th) => !th.bodyVi) && (
        <div className="flex items-center gap-2 text-[12px]">
          <button
            type="button"
            className={BTN + ' !py-0.5 text-[12px]'}
            disabled={busy}
            onClick={() =>
              start(async () => {
                const r = await translateCommentsAction(taskId)
                setMsg(r.message)
                await load()
              })
            }
          >
            Dịch sang tiếng Việt
          </button>
          <Help align="left" text="Dịch các comment (Copilot viết tiếng Anh) bằng Claude Haiku — một lần, lưu lại, lần sau mở là có. Tốn rất ít token. Bản gốc vẫn xem được (rê chuột / link ↗)." />
        </div>
      )}
      {open.length > 0 && <p className="text-[12px] text-ink-3">Comment mới tự được giao cho agent (app kiểm PR 3 phút một lần), không cần bấm. <b>Agent chỉ gợi ý nên sửa hay không, bạn chọn rồi agent mới làm.</b> Câu trả lời lên PR agent soạn sẵn, bạn bấm mới gửi. Reviewer viết tiếp trong thread thì comment đó tự mở lại.</p>}
      {open.length > 0 && <div className="flex flex-col gap-2">{open.map(thread)}</div>}
      {settled.length > 0 &&
        (open.length ? (
          <details className="border-t border-line pt-2">
            <summary className="cursor-pointer text-[12.5px] font-medium text-good select-none">✓ {settled.length} comment đã xong, chờ resolve</summary>
            <div className="mt-2 flex flex-col gap-2">{settled.map(thread)}</div>
          </details>
        ) : (
          <div className="flex flex-col gap-2">{settled.map(thread)}</div>
        ))}
      {pick.size > 0 && <div className="flex items-center gap-2">
        <button
          type="button"
          className={embedded ? BTN : BTN_PRI}
          disabled={busy}
          onClick={() =>
            start(async () => {
              const r = await fixCommentsAction(taskId, [...pick])
              setMsg(r.message)
              await onStarted()
            })
          }
        >
          Nhờ agent xem lại {pick.size} comment đã chọn
        </button>
        <Help align="left" text="Gửi các comment đã chọn cho agent kiểm và gợi ý; bạn chọn sửa hay không ở «Xử lý review PR». Chưa sửa code, chưa gửi gì lên GitHub. Một lượt agent, tốn token." />
      </div>}
      {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
    </>,
  )
}

/** An answer to a question of the agent. `of`: the question it answers — asked anew in other words, it no longer counts. */
interface AskPick {
  choice: 'agent' | 'skip' | 'other'
  /** The lettered choice picked, when the question lists them. */
  opt?: string
  note: string
  of: string
}

/** The questions one at a time: read, pick, next; then all the answers together, sent in one go. */
function AskSteps({ taskId, talk, asks, picks, setPick, setMany, selfBusy, onSelf, busy, running, msg, onSend }: { taskId: number; talk: PointTalks; asks: AgentResult['replies']; picks: Record<number, AskPick>; setPick: (id: number, p: AskPick) => void; setMany: (p: Record<number, AskPick>) => void; selfBusy: boolean; onSelf: (id: number, note: string) => void; busy: boolean; running: boolean; msg: string; onSend: () => void }) {
  const [at, setAt] = useState(0)
  const pickOf = (r: AgentResult['replies'][number]) => (picks[r.commentId]?.of === r.reply ? picks[r.commentId] : undefined)
  const answered = (r: AgentResult['replies'][number]) => askAnswered(pickOf(r))
  const done = asks.filter(answered).length
  // What the agent advises: how many to fix / leave, and the ones still to answer that can take its advice.
  const leans = asks.flatMap((q) => {
    const a = askParts(q.reply)
    return a.options.filter((o) => o.key === a.pick)
  })
  const leanKeep = leans.filter((o) => /^(giữ|không)(?![\p{L}])/iu.test(o.text)).length
  const open = asks.filter((q) => !answered(q) && askParts(q.reply).pick)
  // Past the last question: the answers, to check and send.
  const i = Math.min(at, asks.length)
  const r = asks[i]
  const dots = (
    <div className="flex flex-wrap items-center gap-1.5">
      {asks.map((q, n) => (
        <button key={q.commentId} type="button" aria-current={n === i ? 'step' : undefined} title={q.pointVi} onClick={() => setAt(n)} className={'flex size-6 items-center justify-center rounded-full text-[11.5px] font-semibold ' + (n === i ? 'bg-accent text-ground' : answered(q) ? 'bg-good-soft text-good' : 'border border-line-strong text-ink-3 hover:bg-surface-2')}>
          {answered(q) && n !== i ? '✓' : n + 1}
        </button>
      ))}
      <span className="ml-1 text-[12px] text-ink-3">
        {r ? `Câu ${i + 1} / ${asks.length}` : 'Xem lại câu trả lời'}
        {leans.length > 1 && ` · agent gợi ý: ${leans.length - leanKeep} sửa, ${leanKeep} không sửa`}
      </span>
      {r && open.length > 1 && (
        <span className="ml-auto inline-flex items-center gap-1.5">
          <button
            type="button"
            className={BTN_GHOST + ' !py-0.5 text-[12px]'}
            onClick={() => {
              setMany(Object.fromEntries(open.map((q) => [q.commentId, { choice: 'agent' as const, opt: askParts(q.reply).pick, note: '', of: q.reply }])))
              setAt(asks.length)
            }}
          >
            Chọn theo gợi ý cho {open.length} câu còn lại
          </button>
          <Help text="Điền phương án agent đề xuất cho các câu bạn chưa trả lời, rồi mở danh sách để xem lại và đổi từng câu. Chưa gửi gì cho agent." />
        </span>
      )}
    </div>
  )
  if (!r)
    return (
      <div className="flex flex-col gap-2.5">
        {dots}
        <ol className="flex flex-col rounded-md border border-line px-3 text-[12.5px]">
          {asks.map((q, n) => (
            <li key={q.commentId} className="flex items-start gap-2 border-t border-line py-2 first:border-t-0">
              <span className="shrink-0 text-ink-3">{n + 1}.</span>
              <span className="min-w-0 flex-1">
                <span className="block text-ink-2">{askView(q).title}</span>
                <b className={answered(q) ? '' : 'text-warn'}>{askSaid(q.reply, pickOf(q))}</b>
              </span>
              <button type="button" className={BTN_GHOST + ' shrink-0 !py-0.5 text-[12px]'} onClick={() => setAt(n)}>
                Đổi
              </button>
            </li>
          ))}
        </ol>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={BTN_PRI} disabled={busy || !done} onClick={onSend}>
            Gửi {done} câu trả lời cho agent
          </button>
          <span className="text-[12px] text-ink-3">{running ? 'Agent đang chạy lượt khác — gửi bây giờ được, agent đọc ngay khi xong lượt đó.' : done < asks.length ? `Còn ${asks.length - done} câu chưa trả lời — gửi trước phần đã chọn cũng được.` : 'Agent sẽ làm theo rồi soạn câu trả lời cho PR.'}</span>
          {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
        </div>
      </div>
    )
  const q = askView(r)
  const p = pickOf(r)
  const pick = (x: Pick<AskPick, 'choice' | 'opt'>) => setPick(r.commentId, { ...x, note: p?.note ?? '', of: r.reply })
  // «Không sửa» on its own only when no choice listed says it already.
  const keeps = q.options.some((o) => /^(giữ|không)(?![\p{L}])/iu.test(o.text))
  const choices: Array<{ key: string; label: string; best?: boolean; on: boolean; go: () => void }> = [
    ...(q.options.length
      ? q.options.map((o) => ({ key: o.key, label: o.text, best: o.key === q.pick, on: p?.opt === o.key, go: () => pick({ choice: o.key === q.pick ? 'agent' : 'other', opt: o.key }) }))
      : [{ key: '✓', label: 'Làm theo đề xuất của agent', on: p?.choice === 'agent', go: () => pick({ choice: 'agent' }) }]),
    ...(keeps ? [] : [{ key: '–', label: 'Không sửa', on: p?.choice === 'skip', go: () => pick({ choice: 'skip' }) }]),
    { key: '…', label: 'Ý khác — tự viết', on: p?.choice === 'other' && !p.opt, go: () => pick({ choice: 'other' }) },
  ]
  return (
    <div className="flex flex-col gap-2.5 text-[13px]">
      {dots}
      <div className="text-[14px] font-semibold leading-snug">{q.title}</div>
      {q.context && <div className="whitespace-pre-wrap text-ink-2">{q.context}</div>}
      <div role="radiogroup" aria-label="Chọn câu trả lời" className="flex flex-col gap-1.5">
        {choices.map((c) => (
          <button key={c.key} type="button" role="radio" aria-checked={c.on} onClick={c.go} className={'flex items-start gap-2.5 rounded-md border px-3 py-2 text-left ' + (c.on ? 'border-accent bg-accent-soft' : 'border-line hover:bg-surface-2')}>
            <span aria-hidden className={'flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ' + (c.on ? 'bg-accent text-ground' : 'border border-line-strong text-ink-3')}>{c.key}</span>
            <span className="min-w-0 flex-1">{c.label}</span>
            {c.best && <span className="shrink-0 rounded bg-good-soft px-1.5 py-[1px] text-[11px] font-semibold text-good">Agent đề xuất</span>}
          </button>
        ))}
      </div>
      {q.advice && <div className="whitespace-pre-wrap text-[12.5px] text-ink-2">{q.advice}</div>}
      {p && (
        <textarea rows={2} className={INPUT} aria-label="Ghi chú cho agent" placeholder={p.choice === 'other' && !p.opt ? 'Bạn muốn agent làm thế nào…' : 'Ghi chú thêm cho agent (không bắt buộc)'} value={p.note} onChange={(e) => setPick(r.commentId, { ...p, note: e.target.value })} />
      )}
      <PointTalk key={r.commentId} taskId={taskId} id={r.commentId} talk={talk} />
      <div className="flex flex-wrap items-center gap-2">
        {i > 0 && (
          <button type="button" className={BTN} onClick={() => setAt(i - 1)}>
            ← Câu trước
          </button>
        )}
        <button type="button" className={answered(r) ? BTN_PRI : BTN} onClick={() => setAt(i + 1)}>
          {!answered(r) ? 'Để sau →' : i + 1 < asks.length ? 'Câu tiếp →' : 'Xem lại & gửi →'}
        </button>
        <button type="button" className={BTN_GHOST + ' ml-auto text-[12px]'} disabled={selfBusy} title="Bạn đã tự làm việc này (vd sửa mô tả PR, báo team khác) — không cần agent: điểm này đóng ở đây và cả bên Code review." onClick={() => onSelf(r.commentId, p?.note ?? '')}>
          Tôi đã tự sửa
        </button>
      </div>
      <details className="text-[12px] text-ink-3">
        <summary className="cursor-pointer select-none">Reviewer nói gì</summary>
        <div className="mt-1 flex flex-col gap-0.5">
          <span>{r.commentId < 0 ? `Điểm Code review #${-r.commentId}` : `Comment ${r.commentId}`}: {r.pointVi}</span>
          {r.noteVi && <span>Agent: {r.noteVi}</span>}
        </div>
      </details>
      {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
    </div>
  )
}

/** A question as shown: one that opens with the background has the reviewer's point for its headline instead. */
function askView(r: AgentResult['replies'][number]) {
  const q = askParts(r.reply)
  if (/\?\s*$/.test(q.title) || !r.pointVi) return q
  return { ...q, title: r.pointVi, context: [q.title, q.context].filter(Boolean).join('\n\n') }
}

const askAnswered = (p?: AskPick) => Boolean(p && (p.opt || p.choice !== 'other' || p.note.trim()))

/** An answer in words: shown before sending, and what the agent is told for a lettered choice. */
function askSaid(question: string, p?: AskPick): string {
  if (!p || !askAnswered(p)) return 'Chưa trả lời'
  const o = p.opt ? askParts(question).options.find((x) => x.key === p.opt) : undefined
  const what = o ? `Phương án ${o.key}: ${o.text}` : p.choice === 'agent' ? 'Làm theo đề xuất của agent.' : p.choice === 'skip' ? 'Không sửa.' : ''
  return [what, p.note.trim()].filter(Boolean).join(' ')
}

/** `unpushed`: the fixes are not on the PR yet — replies saying «đã sửa» wait for the push. */
function RepliesPanel({ taskId, replies, running = false, unpushed = false, onStarted, onAsks, onUnsent }: { taskId: number; replies: AgentResult['replies']; running?: boolean; unpushed?: boolean; onStarted?: () => Promise<void>; /** How many questions wait on the user. */ onAsks?: (n: number) => void; /** How many written answers can go to the PR now (code pushed, no turn running). */ onUnsent?: (n: number) => void }) {
  const talk = usePointTalks(taskId)
  const [pickQ, setPicks] = useState<Record<number, AskPick>>({})
  // Answers picked and not sent yet survive a reload of the page (this browser only).
  const picksKey = `coding:asks:${taskId}`
  useEffect(() => {
    try {
      setPicks(JSON.parse(window.localStorage.getItem(picksKey) || '{}') as Record<number, AskPick>)
    } catch {
      /* none kept */
    }
  }, [picksKey])
  const setPickQ = (next: Record<number, AskPick>) => {
    setPicks(next)
    try {
      window.localStorage.setItem(picksKey, JSON.stringify(next))
    } catch {
      /* not kept: still picked on this page */
    }
  }
  // Answers sent that the agent has not dealt with yet (in line, or being done): not asked again meanwhile.
  const [inFlight, setInFlight] = useState<Set<number>>(new Set())
  const loadInFlight = useCallback(async () => setInFlight(new Set(await answersInFlightAction(taskId))), [taskId])
  // Points closed in the Code review module («Không sửa» here, «Bỏ qua» there): nothing to decide; an answer already written for the PR can still be sent.
  const [skipped, setSkipped] = useState<Set<number>>(new Set())
  // Points the user settled by hand («Tôi đã tự sửa»): off the list of decisions.
  const [mine, setMine] = useState<Set<number>>(new Set())
  const [selfBusy, startSelf] = useTransition()
  const loadMine = useCallback(async () => setMine(new Set(await selfSettledAction(taskId))), [taskId])
  // Keyed by which points there are: the agent poll hands a new `replies` array every few seconds (GitHub quota).
  const replyIds = replies.map((r) => r.commentId).join(',')
  // Until what is skipped / settled / already answered is read, nothing is asked or counted: questions answered before
  // would show as waiting. Read in one call: a page's actions wait in line for each other.
  const [counted, setCounted] = useState(false)
  const [marksErr, setMarksErr] = useState(false)
  const loadMarks = useCallback(async () => {
    try {
      const m = await reviewMarksAction(taskId)
      setSkipped(new Set(m.skipped))
      setMine(new Set(m.mine))
      setInFlight(new Set(m.inFlight))
      setMarksErr(false)
      setCounted(true)
    } catch {
      setMarksErr(true)
    }
  }, [taskId])
  useEffect(() => {
    void loadMarks()
  }, [replyIds, loadMarks])
  useOnReviewChanged(
    useCallback(() => {
      void skippedPointsAction(taskId).then((ids) => setSkipped(new Set(ids)))
      void loadMine()
    }, [taskId, loadMine]),
  )
  const actions = replies.map((r) => `${r.commentId}:${r.action}`).join(',')
  useEffect(() => {
    // The first read is loadMarks'.
    if (counted) void loadInFlight().catch(() => {})
  }, [loadInFlight, running, actions, counted])
  const [qMsg, setQMsg] = useState('')
  // What the user typed over a reply, with the reply it was typed over: a point asked about (A / B, for the user only)
  // gets its real answer in a later turn, and the box must show that one — it kept the question, which went to the PR.
  const [edits, setEdits] = useState<Record<number, { of: string; text: string }>>({})
  const textOf = (r: AgentResult['replies'][number]) => (edits[r.commentId]?.of === r.reply ? edits[r.commentId]!.text : r.reply)
  const [sent, setSent] = useState<Record<number, string>>({})
  // Replies already in their thread on GitHub (answered by you): read from the PR, so a reload does not offer them again.
  // Threads no longer open on the PR (resolved there): nothing to send either.
  const [closed, setClosed] = useState<Set<number>>(new Set())
  // Until the PR's threads are read, what is unsent is not known: no reminder on a guess.
  const [prRead, setPrRead] = useState(false)
  // Read, or could not be: what is written is offered then, checked or not.
  const [prTried, setPrTried] = useState(false)
  useEffect(() => {
    void prCommentsAction(taskId).finally(() => setPrTried(true)).then((r) => {
      if (!r.ok || !r.threads) return
      setPrRead(true)
      const done = r.threads.filter((th) => th.answered)
      if (done.length) setSent((x) => ({ ...Object.fromEntries(done.map((th) => [th.commentId, th.url])), ...x }))
      const open = new Set(r.threads.map((th) => th.commentId))
      setClosed(new Set(replyIds.split(',').map(Number).filter((x) => x > 0 && !open.has(x))))
    }, () => {})
    // Read again once pushed: an answer given on GitHub meanwhile is not reminded of.
  }, [taskId, replyIds, unpushed])
  const [bulk, setBulk] = useState(false)
  const [ask, setAsk] = useState<number | null>(null)
  const [err, setErr] = useState('')
  const asking = replies.find((r) => r.commentId === ask)
  const askText = asking ? textOf(asking) : ''
  const [busy, start] = useTransition()
  const LABEL = { fixed: 'Đã sửa', wontfix: 'Không sửa', later: 'Chưa làm', question: '❓ Cần bạn quyết' } as const
  // Questions first: they wait on the user.
  const list = [...replies].sort((a, b) => Number(b.action === 'question') - Number(a.action === 'question'))
  // Only what waits on a decision stays open; what the agent settled (fixed / not fixed with a reason) folds into one line.
  const isAsk = (r: AgentResult['replies'][number]) => r.action === 'question' && !skipped.has(r.commentId) && !mine.has(r.commentId)
  const askList = list.filter((r) => isAsk(r) && !inFlight.has(r.commentId))
  const asksOpen = counted ? askList.length : 0
  useEffect(() => onAsks?.(asksOpen), [onAsks, asksOpen])
  const sentAsks = list.filter((r) => isAsk(r) && inFlight.has(r.commentId)).length
  const rest = list.filter((r) => !isAsk(r))
  const fixed = rest.filter((r) => r.action === 'fixed' && !skipped.has(r.commentId)).length
  const wontfix = rest.filter((r) => r.action === 'wontfix' && !skipped.has(r.commentId)).length
  const laterN = rest.filter((r) => r.action === 'later' && !skipped.has(r.commentId) && !mine.has(r.commentId)).length
  const skippedN = rest.filter((r) => skipped.has(r.commentId)).length
  const mineN = rest.filter((r) => mine.has(r.commentId) && !skipped.has(r.commentId)).length
  // Replies for comments on the PR (Copilot / people) written and not sent yet.
  const toSend = rest.filter((r) => r.commentId > 0 && r.action !== 'question' && !mine.has(r.commentId) && !closed.has(r.commentId) && !sent[r.commentId] && textOf(r).trim())
  const unsent = toSend.length
  const sendable = counted && prRead && !running && !unpushed ? unsent : 0
  useEffect(() => onUnsent?.(sendable), [onUnsent, sendable])
  const phase: 'ask' | 'push' | 'send' | 'done' = askList.length ? 'ask' : running || sentAsks || unpushed ? 'push' : unsent ? 'send' : 'done'
  const sendAll = () =>
    start(async () => {
      setErr('')
      let failed = ''
      for (const r of toSend) {
        const res = await sendReplyAction(taskId, r.commentId, textOf(r))
        if (!res.ok) {
          failed = `comment ${r.commentId}: ${res.message}`
          break
        }
        setSent((x) => ({ ...x, [r.commentId]: res.url ?? '' }))
      }
      // The review card below counts what is answered: read again, also when only some went.
      reviewChanged()
      if (failed) return setErr(failed)
      setBulk(false)
    })
  const item = (r: AgentResult['replies'][number]) => (
        skipped.has(r.commentId) && (r.commentId < 0 || r.action === 'question') ? (
          <div key={r.commentId} className="flex flex-col gap-0.5 border-t border-line pt-2 text-[12px] text-ink-3 opacity-70 first:border-t-0 first:pt-0">
            <span>
              {r.commentId < 0 ? `điểm Code review #${-r.commentId}` : `comment ${r.commentId}`} · <b>bạn đã đóng</b>, không cần gửi / quyết.
            </span>
            {r.pointVi && <span>Comment: {r.pointVi}</span>}
          </div>
        ) : (
        <div key={r.commentId} className={'flex flex-col gap-1.5 border-t border-line pt-2 first:border-t-0 first:pt-0'}>
          <div className="text-[12px] text-ink-3">
            {r.commentId < 0 ? `điểm Code review #${-r.commentId}` : `comment ${r.commentId}`} · <span className={'font-medium ' + (r.action === 'question' ? 'text-warn' : 'text-ink-2')}>{LABEL[r.action]}</span>
          </div>
          {(r.pointVi || r.noteVi) && (
            <div className="flex flex-col gap-0.5 text-[12.5px]">
              {r.pointVi && (
                <span>
                  <span className="text-ink-3">Comment: </span>
                  {r.pointVi}
                </span>
              )}
              {r.noteVi && (
                <span>
                  <span className="text-ink-3">{r.action === 'fixed' ? 'Agent đã sửa: ' : r.action === 'wontfix' ? 'Vì sao không sửa: ' : r.action === 'later' ? 'Còn chờ: ' : 'Agent: '}</span>
                  {r.noteVi}
                </span>
              )}
            </div>
          )}
          {r.action === 'question' && <div className="whitespace-pre-wrap text-[12.5px] text-ink-2">{r.reply}</div>}
          {r.action !== 'question' && r.commentId > 0 && <span className="text-[11.5px] text-ink-3">Câu trả lời gửi lên PR (ngôn ngữ theo Cấu hình Code review → ngôn ngữ trả lời Copilot):</span>}
          {r.action !== 'question' && <textarea value={textOf(r)} onChange={(e) => setEdits((x) => ({ ...x, [r.commentId]: { of: r.reply, text: e.target.value } }))} rows={3} className={INPUT} disabled={Boolean(sent[r.commentId])} />}
          <div className="flex items-center gap-2">
            {r.commentId < 0 || r.action === 'question' ? null : sent[r.commentId] ? (
              <a href={sent[r.commentId]} target="_blank" rel="noreferrer" className="text-[12px] text-good">
                ✓ Đã gửi ↗
              </a>
            ) : (
              <span className="inline-flex items-center gap-1.5">
              <button type="button" className={BTN} disabled={busy || !textOf(r).trim()} onClick={() => (setErr(''), setAsk(r.commentId))}>
                Gửi lên PR…
              </button>
              <Help align="left" text="Hỏi xác nhận rồi đăng câu trả lời này vào thread của comment trên PR, bằng tài khoản GitHub của bạn. Trả lời «đã sửa» thì nên push code trước." />
              </span>
            )}
            <CopyButton text={textOf(r)} />
          </div>
          <PointTalk taskId={taskId} id={r.commentId} talk={talk} />
        </div>
        )
  )
  if (!counted)
    return marksErr ? (
      <section className={CARD + ' flex items-center gap-2 text-[12.5px]'}>
        <span className="text-crit">Chưa đọc được câu nào đã trả lời, câu nào còn chờ bạn.</span>
        <button type="button" className={BTN} onClick={() => (setMarksErr(false), void loadMarks())}>
          Đọc lại
        </button>
      </section>
    ) : (
      <LoadingPanel title="Xử lý review PR" lines={3} note="Đang đọc câu nào đã trả lời, câu nào còn chờ bạn…" />
    )
  // What is left to send is a guess until the PR's threads are read.
  if (phase === 'send' && !prTried) return <LoadingPanel title="Xử lý review PR" lines={3} note="Đang đọc trên PR câu nào đã gửi…" />
  return (
    <section aria-labelledby="rep2-h" className={CARD + ' flex flex-col gap-2.5'}>
      <h2 id="rep2-h" className="text-[14px] font-semibold">
        Xử lý review PR
      </h2>
      {/* The way through, one thing at a time: only the step at hand is open below. */}
      <ol className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12.5px]">
        {(
          [
            ['ask', askList.length ? `Trả lời ${askList.length} câu hỏi` : 'Trả lời câu hỏi'],
            ['push', 'Duyệt commit & push'],
            ['send', 'Gửi trả lời lên PR'],
          ] as const
        ).map(([k, label], n) => {
          const cur = ['ask', 'push', 'send', 'done'].indexOf(phase)
          return (
            <li key={k} className="flex items-center gap-1.5" aria-current={cur === n ? 'step' : undefined}>
              {n > 0 && <span aria-hidden className="text-ink-3/60">›</span>}
              <span className={'flex size-5 items-center justify-center rounded-full text-[11px] font-bold ' + (n < cur ? 'bg-good-soft text-good' : n === cur ? 'bg-accent text-ground' : 'border border-line-strong text-ink-3')}>{n < cur ? '✓' : n + 1}</span>
              <span className={n === cur ? 'font-semibold' : 'text-ink-3'}>{label}</span>
            </li>
          )
        })}
      </ol>
      {phase === 'ask' && (
        <AskSteps
          taskId={taskId}
          talk={talk}
          asks={askList}
          picks={pickQ}
          setPick={(id, p) => setPickQ({ ...pickQ, [id]: p })}
          setMany={(p) => setPickQ({ ...pickQ, ...p })}
          selfBusy={selfBusy}
          busy={busy}
          running={running}
          msg={qMsg}
          onSelf={(id, note) =>
            startSelf(async () => {
              const res = await settleAskAction(taskId, id, note)
              setQMsg(res.message)
              await loadMine()
              setSkipped(new Set(await skippedPointsAction(taskId)))
              reviewChanged()
            })
          }
          onSend={() =>
            start(async () => {
              const out = askList.flatMap((r) => {
                const p = pickQ[r.commentId]
                if (!p || p.of !== r.reply || !askAnswered(p)) return []
                return [{ commentId: r.commentId, choice: p.choice, note: p.opt ? askSaid(r.reply, p) : p.note }]
              })
              const res = await decideQuestionsAction(taskId, out)
              setQMsg(res.message)
              if (!res.ok) return
              setPickQ({})
              await loadInFlight()
              // «Không sửa» closes a Code review point without an agent turn: read again, or it is asked a second time.
              setSkipped(new Set(await skippedPointsAction(taskId)))
              reviewChanged()
              await onStarted?.()
            })
          }
        />
      )}
      {phase === 'push' && (
        <div className="text-[12.5px] text-ink-2">{sentAsks > 0 && <b>Đã gửi {sentAsks} câu trả lời cho agent. </b>}{running ? 'Agent đang làm (câu trả lời gửi giữa chừng được đọc ngay sau lượt này) — xong thì bạn duyệt commit ở bước «Duyệt & commit».' : 'Duyệt commit và push ở bước «Duyệt & commit». Push xong, câu trả lời cho PR sẽ mở ở đây.'}</div>
      )}
      {phase === 'done' && <div className="text-[12.5px] text-good">✓ Không còn câu hỏi hay câu trả lời nào chờ bạn.</div>}
      {phase === 'send' && unsent > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-blue/40 bg-blue-soft/40 px-3 py-1.5 text-[12.5px]">
          <span>
            <b>{unsent} câu trả lời</b> cho comment trên PR (Copilot / người review) agent đã soạn, chưa gửi.
          </span>
          <button type="button" className={BTN_PRI + ' !py-0.5 text-[12px]'} disabled={busy} onClick={() => (setErr(''), setBulk(true))}>
            Gửi {unsent} câu trả lời lên PR…
          </button>
          <Help align="left" text="Hỏi xác nhận (xem từng câu) rồi đăng mỗi câu vào thread của comment đó trên PR, bằng tài khoản GitHub của bạn. Muốn sửa câu chữ: mở dòng «Agent đã xử lý…» bên dưới, sửa trong ô, rồi gửi. Trả lời «đã sửa» thì code nên đã push. Resolve thread vẫn làm trên GitHub." />
        </div>
      )}
      {rest.length > 0 && (
        <details className="rounded-md border border-line px-3 py-2 text-[12.5px]">
          <summary className="cursor-pointer select-none">
            <span className="font-medium text-good">✓ Agent đã xử lý {rest.length} điểm</span>
            <span className="text-ink-2">
              {' '}
              — {fixed} đã sửa · {wontfix} không sửa (có lý do){laterN ? ` · ${laterN} chưa làm` : ''}{mineN ? ` · ${mineN} bạn tự sửa` : ''}{skippedN ? ` · ${skippedN} bạn đã đóng` : ''}
            </span>
            {!prTried ? <span className="ml-1 text-ink-3">· đang đọc trên PR câu nào đã gửi…</span> : unsent > 0 && <span className="ml-1 text-ink-3">· {unsent} câu trả lời chưa gửi lên PR</span>}
          </summary>
          <p className="mt-2 text-[12px] text-ink-3">Nên push code đã sửa trước rồi mới gửi câu trả lời “đã sửa”. Sửa câu chữ tuỳ ý; mỗi câu chỉ gửi khi bạn bấm. Điểm Code review chưa đăng lên PR thì không gửi — vòng «Review lại» sẽ tự kiểm đã sửa chưa.</p>
          <div className="mt-1 flex flex-col">
            {rest.map((r) => (
              <details key={r.commentId} className="border-t border-line py-1.5 first:border-t-0">
                <summary className="flex cursor-pointer items-baseline gap-2">
                  <span className={'shrink-0 rounded px-1.5 text-[11px] font-medium ' + (skipped.has(r.commentId) ? 'bg-surface-2 text-ink-3' : r.action === 'fixed' ? 'bg-good-soft text-good' : 'bg-surface-2 text-ink-2')}>{skipped.has(r.commentId) ? 'Đã đóng' : mine.has(r.commentId) ? 'Bạn tự sửa' : LABEL[r.action]}</span>
                  <span className="min-w-0 flex-1 truncate text-ink-2">{r.pointVi || r.noteVi || (r.commentId < 0 ? `điểm Code review #${-r.commentId}` : `comment ${r.commentId}`)}</span>
                  {sent[r.commentId] && <span className="shrink-0 text-[11px] text-good">đã gửi</span>}
                </summary>
                <div className="mt-1.5">{item(r)}</div>
              </details>
            ))}
          </div>
        </details>
      )}
      {bulk && (
        <ConfirmDialog
          title={`Gửi ${unsent} câu trả lời lên PR`}
          rows={toSend.map((r) => ({ label: `comment ${r.commentId}`, value: textOf(r) }))}
          notes={['Đăng bằng tài khoản GitHub của bạn, mỗi câu vào thread của comment đó. Resolve thread vẫn làm trên GitHub.']}
          error={err}
          busy={busy}
          actions={[{ label: `Gửi ${unsent} câu`, primary: true, onClick: sendAll }]}
          onClose={() => setBulk(false)}
        />
      )}
      {ask !== null && (
        <ConfirmDialog
          title="Gửi câu trả lời lên PR"
          rows={[
            { label: 'Comment', value: String(ask) },
            { label: 'Nội dung', value: askText },
          ]}
          notes={['Đăng bằng tài khoản GitHub của bạn, trong thread của comment đó.']}
          error={err}
          busy={busy}
          actions={[
            {
              label: 'Gửi',
              primary: true,
              onClick: () =>
                start(async () => {
                  const r = await sendReplyAction(taskId, ask, askText)
                  if (!r.ok) return setErr(r.message)
                  setSent((x) => ({ ...x, [ask]: r.url ?? '' }))
                  setAsk(null)
                  reviewChanged()
                }),
            },
          ]}
          onClose={() => setAsk(null)}
        />
      )}
    </section>
  )
}

/* ── commits made outside the module ─────────────────────────────────────── */

type OutsideV = NonNullable<Awaited<ReturnType<typeof outsideAction>>>

/**
 * Commits on the branch the module did not make: by hand in the worktree, or pushed to origin from elsewhere. Says
 * what they change and which steps are now out of date; «Ghi nhận» hands them to the agent's next turn, «Nhờ agent
 * rà» asks it now (a paid turn). Read with git on this Mac (origin fetched at most every 5 minutes).
 */
function OutsideBanner({ taskId, stamp, running, onChanged }: { taskId: number; stamp: number; running: boolean; onChanged: () => Promise<void> }) {
  const [v, setV] = useState<OutsideV | null>(null)
  const [busy, start] = useTransition()
  const [msg, setMsg] = useState('')
  const [open, setOpen] = useState(false)
  const read = useCallback((force = false) => outsideAction(taskId, force).then(setV), [taskId])
  useEffect(() => {
    void read()
  }, [read, stamp])
  if (!v) return null
  const n = v.local.length + v.remote.length
  if (!n && !v.rewritten && !v.edited.length) return null
  const ack = (agent: boolean) =>
    start(async () => {
      const r = await acknowledgeOutsideAction(taskId, agent)
      setMsg(r.message)
      await read()
      await onChanged()
    })
  const row = (c: OutsideV['local'][number], where: string) => (
    <li key={c.sha} className="flex flex-col gap-0.5">
      <span>
        <span className="font-mono text-ink-3">{c.sha.slice(0, 9)}</span> {c.subject} <span className="text-ink-3">· {c.author} · {where}</span>
      </span>
      <span className="truncate font-mono text-[11.5px] text-ink-3" title={c.files.join('\n')}>
        {c.files.slice(0, 6).join(', ')}
        {c.files.length > 6 ? ` +${c.files.length - 6} file` : ''}
      </span>
    </li>
  )
  return (
    <section aria-label="Thay đổi ngoài module" className="flex flex-col gap-2 rounded-md border border-warn/50 bg-warn-soft/40 px-3 py-2 text-[12.5px]">
      <div className="flex flex-wrap items-center gap-2">
        <b className="text-warn">
          ⚠ Nhánh có thay đổi làm ngoài module Coding:{' '}
          {[
            v.local.length ? `${v.local.length} commit trong worktree` : '',
            v.edited.length ? `${v.edited.length} file sửa tay chưa commit` : '',
            v.remote.length ? `${v.remote.length} commit trên origin chưa có ở máy này` : '',
            v.rewritten ? 'lịch sử nhánh bị viết lại (rebase / reset / amend)' : '',
          ]
            .filter(Boolean)
            .join(' · ')}
        </b>
        <span className="text-ink-3">· {v.files.length} file</span>
        <button type="button" className="text-[12px] text-ink-3 hover:text-ink" onClick={() => setOpen((x) => !x)}>
          {open ? '▾ Thu gọn' : '▸ Xem commit & phạm vi ảnh hưởng'}
        </button>
        <button type="button" className="ml-auto text-[12px] text-ink-3 hover:text-ink" disabled={busy} onClick={() => start(async () => void (await read(true)))}>
          Fetch & kiểm tra lại
        </button>
      </div>
      {open && (
        <div className="flex flex-col gap-2">
          {n > 0 && <ul className="flex flex-col gap-1.5">{[...v.local.map((c) => row(c, 'commit trong worktree')), ...v.remote.map((c) => row(c, 'chỉ có trên origin'))]}</ul>}
          {v.edited.length > 0 && (
            <div>
              <div className="font-medium">Sửa tay, chưa commit (Xcode / VS Code / AI của editor — sau lượt agent cuối):</div>
              <div className="font-mono text-[11.5px] text-ink-3">
                {v.edited.slice(0, 20).join(', ')}
                {v.edited.length > 20 ? ` +${v.edited.length - 20} file` : ''}
              </div>
              <div className="text-ink-3">Các file này sẽ vào commit khi bạn duyệt ở «Duyệt & commit» như phần agent sửa.</div>
            </div>
          )}
          <div>
            <div className="font-medium">Có thể đã cũ so với code mới:</div>
            <ul className="list-disc pl-5 text-ink-2">
              {v.outdated.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          </div>
        </div>
      )}
      {running && n > 0 && (
        <div className="font-medium text-crit">Agent của module đang chạy trên nhánh này — sửa / commit ở app khác cùng lúc dễ ghi đè nhau. Nên chờ agent xong (hoặc bấm Dừng) rồi mới sửa tiếp.</div>
      )}
      {v.remote.length > 0 && (
        <div className="text-ink-2">
          {v.dirty ? 'Có commit mới trên GitHub nhưng thư mục code của task đang có file chưa commit: commit hoặc cất trước, rồi mới kéo về được.' : 'Có commit mới trên GitHub mà thư mục code của task chưa có. Hai nút dưới đều kéo về trước; code đổi nên case auto phải chạy lại.'}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={BTN_PRI + ' !py-0.5 text-[12px]'} disabled={busy || running || (v.remote.length > 0 && v.dirty)} onClick={() => ack(true)}>
          {v.remote.length ? 'Kéo về & nhờ agent rà' : 'Nhờ agent rà thay đổi & cập nhật task'}
        </button>
        <button type="button" className={BTN + ' !py-0.5 text-[12px]'} disabled={busy || (v.remote.length > 0 && (v.dirty || running))} onClick={() => ack(false)}>
          {v.remote.length ? 'Kéo về & ghi nhận' : 'Ghi nhận (agent đọc ở lượt sau)'}
        </button>
        <Help text="«Nhờ agent rà»: agent đọc từng commit, rà code / test / case test / ghi chú bị ảnh hưởng, sửa cho khớp và chạy lại test liên quan — một lượt agent (tốn token). «Ghi nhận»: chỉ đánh dấu đã biết, ghi vào nhật ký task và đưa danh sách commit vào lượt agent kế tiếp; không chạy agent. Case test auto tự chuyển «cần chạy lại» vì code đã đổi." />
        {running && <span className="text-[12px] text-ink-3">Agent đang chạy — chờ xong rồi nhờ.</span>}
        {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
      </div>
    </section>
  )
}

/* ── confirm: creating the branch ───────────────────────────────────────── */

type BranchPlan = { branch: string; base: string; where: 'local' | 'remote' | 'new'; worktree: string; ruleNote: string; blockers: Array<{ id: number; jiraKey: string; title: string; label: string; otherRepo?: boolean; sameRepo?: boolean }> }

/** A teammate's task before its first run here: what they pushed, where its PR stands, and the one way on. */
function TakenCard({ v, busy, onCheck }: { v: TakenState; busy: boolean; onCheck: () => void }) {
  const row = (label: string, value: React.ReactNode) => (
    <div className="grid grid-cols-[110px_1fr] gap-x-3 border-t border-line py-1.5 first:border-t-0">
      <span className="text-ink-3">{label}</span>
      <span className="min-w-0">{value}</span>
    </div>
  )
  return (
    <section aria-labelledby="taken-h" className={CARD + ' flex flex-col gap-2.5 text-[12.5px]'}>
      <h2 id="taken-h" className="text-[14px] font-semibold">
        {v.member} đã code task này — tình trạng hiện tại
      </h2>
      <div className="flex flex-col rounded-md border border-line px-3">
        {row(
          'Code đã push',
          <>
            <b>{v.commits} commit</b> · {v.files} file trên <span className="font-mono">{v.branch}</span>
            {v.behind > 0 && <span className="text-warn"> · thiếu {v.behind} commit mới của {v.base}</span>}
          </>,
        )}
        {v.last && row('Commit cuối', <>{v.last.subject} <span className="text-ink-3">· {v.last.sha} · {new Date(v.last.at * 1000).toLocaleString('vi-VN')}</span></>)}
        {row(
          'PR',
          v.pr ? (
            <>
              <a href={v.pr.url} target="_blank" rel="noreferrer" className="text-accent-ink underline">
                #{v.pr.number} ↗
              </a>{' '}
              {v.pr.state === 'closed' ? <span className="text-warn">đã đóng, chưa merge</span> : v.pr.draft ? 'đang mở (Draft)' : 'đang mở'}
              {!v.prError && <span className={v.pr.open ? 'text-warn' : 'text-good'}> · {v.pr.open ? `${v.pr.open} comment chưa resolve` : 'không còn comment mở'}</span>}
            </>
          ) : v.prError ? (
            <span className="text-warn">không đọc được: {v.prError}</span>
          ) : (
            'chưa có'
          ),
        )}
        {v.theirState && row(`Bên ${v.member}`, `dừng ở «${TASK_STATE_LABEL[v.theirState]}»`)}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={BTN_PRI} disabled={busy} onClick={onCheck}>
          Checkout & kiểm tra
        </button>
        <span className="min-w-0 flex-1 text-ink-3">Làm tiếp trên chính nhánh này. Lượt đầu agent chỉ đọc code và comment PR, báo phần nào xong / còn thiếu, rồi hỏi bạn làm gì tiếp.</span>
      </div>
    </section>
  )
}

function BranchConfirm({ taskId, text, takenFrom = '', onClose, onStarted }: { /** A teammate's task not started here: checked out and checked first, not coded. */ takenFrom?: string; taskId: number; text: string; onClose: () => void; onStarted: (msg: string) => Promise<void> }) {
  const [plan, setPlan] = useState<BranchPlan | null>(null)
  const [err, setErr] = useState('')
  const [busy, start] = useTransition()
  const readPlan = useCallback(() => branchPlanAction(taskId).then((r) => (r.ok && r.plan ? setPlan(r.plan) : setErr(r.message))), [taskId])
  useEffect(() => {
    void readPlan()
  }, [readPlan])

  const go = () =>
    start(async () => {
      const r = takenFrom ? await checkTakenAction(taskId, text) : await talkAction(taskId, text, true)
      if (r.ok) await onStarted(r.message)
      else setErr(r.message)
    })

  if (!plan)
    return (
      <ConfirmDialog
        title="Xác nhận tạo nhánh"
        intro={err ? undefined : 'Đang lấy nhánh mới nhất từ origin…'}
        rows={[]}
        error={err}
        actions={[]}
        onClose={onClose}
      />
    )
  const what =
    plan.where === 'new'
      ? `Tạo nhánh MỚI trên máy, tách từ origin/${plan.base} (vừa fetch, mới nhất)`
      : plan.where === 'local'
        ? 'Dùng lại nhánh đã có trên máy (không tạo mới)'
        : `Nhánh đã có trên origin (có thể của member khác) — tạo nhánh trên máy theo origin/${plan.branch}`
  if (plan.blockers.length && plan.where === 'new') {
    // A wait on another repo's task (the SDK before the app) can become «đi cùng»: coded together with the local SDK.
    const cross = plan.blockers.filter((b) => b.otherRepo && b.jiraKey)
    const sameRepo = plan.blockers.length > cross.length
    const same = plan.blockers.filter((b) => b.sameRepo && b.jiraKey)
    const toParallel = () =>
      start(async () => {
        setErr('')
        const r = await parallelAction(taskId, same.map((b) => b.jiraKey))
        if (!r.ok) return setErr(r.message)
        await readPlan()
      })
    const toPair = () =>
      start(async () => {
        setErr('')
        const r = await waitToPairAction(taskId, cross.map((b) => b.jiraKey))
        if (!r.ok) return setErr(r.message)
        await readPlan()
      })
    return (
      <ConfirmDialog
        title="Chưa tách nhánh mới được"
        intro={
          sameRepo
            ? `Quy tắc: làm xong từng cụm thì PR vào ${plan.base}, review ok và merge rồi mới tách nhánh task tiếp (task thuộc task cha khác, không đợi nhau trong bản chia task thì không bị chặn). Các task sau chưa merge:`
            : 'Task này khai «Đợi task» các task ở repo khác — đợi chúng merge rồi mới tách nhánh. Các task đó chưa merge:'
        }
        rows={plan.blockers.map((b) => ({ label: b.jiraKey || `Task ${b.id}`, value: `${b.title} — ${b.label}${b.otherRepo ? ' · repo khác, đang khai «Đợi task»' : ''}` }))}
        notes={[
          ...(cross.length
            ? [
                `Task repo khác (vd SDK trước app) không cần đợi merge: chuyển sang «Đi cùng» thì tách nhánh được ngay, code và test chung với nhánh bên kia (app nhúng SDK local). Chỉ giữ «Đợi task» khi thật sự cần code bên kia đã merge.`,
              ]
            : []),
          ...(sameRepo ? ['Mở từng task cùng repo để push / tạo PR; PR merge xong thì quay lại đây.'] : []),
          ...(same.length
            ? [`Task này không dựa vào code của ${same.map((b) => b.jiraKey).join(', ')} (vd hai task cha độc lập, sửa chỗ khác nhau)? Bấm «Làm song song» để tách nhánh ngay từ ${plan.base}. Hai nhánh cùng repo có thể đụng file — «Kiểm tra conflict giữa các nhánh» ở bước Task & code sẽ báo.`]
            : []),
        ]}
        error={err}
        busy={busy}
        actions={[
          ...(same.length ? [{ label: `Làm song song với ${same.map((b) => b.jiraKey).join(', ')}`, primary: !cross.length, onClick: toParallel, disabled: busy }] : []),
          ...(cross.length ? [{ label: `Chuyển ${cross.map((b) => b.jiraKey).join(', ')} sang «Đi cùng»`, primary: true, onClick: toPair, disabled: busy }] : []),
        ]}
        onClose={onClose}
      />
    )
  }
  if (takenFrom)
    return (
      <ConfirmDialog
        title={`Checkout nhánh của ${takenFrom} để kiểm tra`}
        intro={`Làm tiếp trên chính nhánh ${takenFrom} đã push, không tách nhánh mới. Lượt này agent chỉ đọc: code so với TDD, comment trên PR, phần còn thiếu; rồi hỏi bạn làm gì tiếp.`}
        rows={[
          { label: 'Nhánh', value: plan.branch, mono: true },
          { label: 'Lấy code từ', value: plan.where === 'local' ? `nhánh đã có trên máy (${plan.branch})` : `origin/${plan.branch}`, mono: true },
          { label: 'Thư mục', value: plan.worktree, mono: true },
          ...(text ? [{ label: 'Tin nhắn kèm', value: text }] : []),
        ]}
        notes={['Không sửa code, không commit, không push ở lượt này. Một lượt agent, tốn token.']}
        warnings={[plan.ruleNote].filter(Boolean)}
        error={err}
        busy={busy}
        actions={[{ label: 'Checkout & kiểm tra', primary: true, onClick: go }]}
        onClose={onClose}
      />
    )
  return (
    <ConfirmDialog
      title="Xác nhận tạo nhánh cho agent"
      intro="Agent chạy lần đầu cần một nhánh và một worktree riêng. Xem kỹ tên nhánh trước khi tạo."
      rows={[
        { label: 'Nhánh', value: plan.branch, mono: true },
        { label: 'Việc sẽ làm', value: what },
        { label: 'Tách từ', value: plan.where === 'remote' ? `origin/${plan.branch}` : `origin/${plan.base}`, mono: true },
        { label: 'Worktree', value: plan.worktree, mono: true },
        ...(text ? [{ label: 'Tin nhắn kèm', value: text }] : []),
      ]}
      notes={['Nhánh chỉ có trên máy bạn — chưa push. Push chỉ xảy ra khi bạn duyệt ở bước commit.']}
      warnings={[plan.ruleNote, plan.where === 'remote' ? 'Nhánh này đã có trên origin: nếu là của người khác, đổi tên nhánh task thay vì làm chung.' : ''].filter(Boolean)}
      error={err}
      busy={busy}
      actions={[{ label: plan.where === 'local' ? 'Dùng nhánh này & cho agent làm' : 'Tạo nhánh & cho agent làm', primary: true, onClick: go }]}
      onClose={onClose}
    />
  )
}

/* ── approve commit & push ──────────────────────────────────────────────── */

/** What the reviewer looks at, by kind of task: shown before the first review so the button is not a leap. */
const REVIEW_CHECKS = {
  mock: ['Đủ màn và đủ trạng thái FRD nêu (lỗi, trống, hộp thoại…)', 'Bố cục, chữ, nút khớp FRD và ảnh mockup trong FRD', 'Thứ code có mà FRD không có — hỏi có ghi vào FRD không', 'Dùng component có sẵn, code đủ sạch để task code dùng lại'],
  code: ['Sai logic, crash, mất dữ liệu, lỗ bảo mật', 'Đúng yêu cầu và tài liệu, đủ case quan trọng', 'Có test cho hành vi mới', 'Quy tắc team và quy tắc review của repo'],
}
const SEV_ORDER = ['blocker', 'major', 'minor', 'nit'] as const
const SEV_CHIP = { blocker: 'bg-crit-soft text-crit', major: 'bg-warn-soft text-orange', minor: 'bg-surface-2 text-blue-ink', nit: 'bg-surface-2 text-ink-3' } as const

/**
 * The self-review of the branch: what it covers, the last result and the button to run it. Its own step on the
 * task bar (a UI mockup is reviewed only when asked), so it is not mixed with the PR and the commit.
 */
function SelfReview({ task: t, review, turns = [], onDone, card }: { task: TaskView; review: ReviewResult | null; turns?: TurnView[]; onDone: () => Promise<void>; card?: boolean }) {
  const talk = usePointTalks(t.id)
  const [busy, start] = useTransition()
  const [msg, setMsg] = useState('')
  const mock = Boolean(t.uiMockup)
  const must = review ? mustFix(review).length : 0
  const rounds = turns.filter((x) => x.role === 'review')
  const done = rounds.filter((x) => x.state === 'done')
  const live = rounds.some((x) => x.state === 'running') || t.state === 'reviewing'
  const last = done[done.length - 1]
  const run = () =>
    start(async () => {
      const r = await reviewAction(t.id)
      setMsg(r.message)
      await onDone()
    })
  const help = mock
    ? 'Chạy agent review code mockup của nhánh (một lượt, tốn token). Mockup không tự review sau mỗi lượt vẽ — chỉ khi bạn bấm.'
    : 'Chạy agent tự review thay đổi của nhánh (một lượt, tốn token); còn điểm phải sửa thì agent tự sửa theo, có giới hạn số vòng.'

  if (!card)
    return (
      <section aria-label="Tự review" className="flex flex-col gap-3">
        {review && review.findings.length > 0 && (
          <details className={CARD + ' text-[12.5px]'} open={must > 0}>
            <summary className="cursor-pointer font-medium">Kết quả tự review gần nhất · {review.findings.length} điểm</summary>
            <ReviewList review={review} />
          </details>
        )}
        <div className="flex items-center justify-end gap-2">
          {msg && <span className="mr-auto text-[12.5px] text-ink-2">{msg}</span>}
          <button type="button" className={BTN} disabled={busy} onClick={run}>
            {review ? 'Tự review lại' : 'Tự review'}
          </button>
          <Help text={help} />
        </div>
      </section>
    )

  const tone = live ? 'bg-accent-soft text-accent-ink' : !review ? 'bg-surface-2 text-ink-3' : must ? 'bg-crit-soft text-crit' : 'bg-good-soft text-good'
  const status = live ? 'đang review…' : !review ? 'chưa review' : must ? `còn ${must} điểm phải sửa` : review.findings.length ? `ổn · ${review.findings.length} góp ý nhỏ` : 'ổn — không thấy vấn đề'
  const sorted = review ? [...review.findings].sort((a, b) => SEV_ORDER.indexOf(a.severity) - SEV_ORDER.indexOf(b.severity)) : []
  return (
    <section aria-labelledby="sr-h" className={CARD + ' flex flex-col gap-4'}>
      <header className="flex flex-wrap items-center gap-2">
        <h2 id="sr-h" className="text-[15px] font-semibold">
          Tự review
        </h2>
        <span className={'rounded-full px-2 py-0.5 text-[12px] font-medium ' + tone}>{status}</span>
        <div className="ml-auto flex items-center gap-2">
          <button type="button" className={review ? BTN : BTN_PRI} disabled={busy || live} onClick={run}>
            {live ? 'Đang review…' : review ? 'Review lại' : 'Chạy tự review'}
          </button>
          <Help text={help} />
        </div>
      </header>
      {msg && <div className="-mt-2 text-[12.5px] text-ink-2">{msg}</div>}

      <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <div className="min-w-0 rounded-md border border-line px-3 py-2">
          <dt className="text-[11.5px] text-ink-3">Phạm vi</dt>
          <dd className="truncate text-[12.5px]" title={`${t.branch ?? ''} ← ${t.baseRef ?? ''}`}>
            {mock ? 'cả nhánh: đã commit + chưa commit' : 'thay đổi chưa commit của nhánh'}
          </dd>
        </div>
        <div className="rounded-md border border-line px-3 py-2">
          <dt className="text-[11.5px] text-ink-3">Lần gần nhất</dt>
          <dd className="text-[12.5px]">
            {last ? (
              <>
                <Ago epoch={last.createdAt} /> · vòng {done.length}
                {last.costUsd ? ` · $${last.costUsd.toFixed(2)}` : ''}
              </>
            ) : (
              'chưa có'
            )}
          </dd>
        </div>
        <div className="rounded-md border border-line px-3 py-2">
          <dt className="text-[11.5px] text-ink-3">Phải sửa trước khi commit</dt>
          <dd className="text-[12.5px]">điểm Blocker và Major</dd>
        </div>
      </dl>

      {!review ? (
        <div className="flex flex-col gap-2 rounded-md border border-dashed border-line-strong px-4 py-3">
          <div className="text-[13px] font-medium">Reviewer sẽ soát</div>
          <ul className="grid gap-x-6 gap-y-1 text-[12.5px] text-ink-2 sm:grid-cols-2">
            {REVIEW_CHECKS[mock ? 'mock' : 'code'].map((x) => (
              <li key={x} className="flex gap-1.5">
                <span className="text-ink-3">•</span>
                {x}
              </li>
            ))}
          </ul>
          <p className="text-[12px] text-ink-3">
            {mock ? 'Chuẩn để so là mô tả chức năng (FRD) của app và ảnh mockup trong đó, cùng phương án đã chốt. Mockup không tự review sau mỗi lượt vẽ — bấm «Chạy tự review» khi đã chốt phương án.' : 'Một lượt agent, chỉ đọc. Còn điểm phải sửa thì agent tự sửa theo.'}
          </p>
        </div>
      ) : (
        <>
          {review.summary && <p className="text-[13px] leading-relaxed text-ink-2">{review.summary}</p>}
          {sorted.length > 0 && (
            <>
              <div className="flex flex-wrap gap-1.5">
                {SEV_ORDER.map((k) => {
                  const n = sorted.filter((f) => f.severity === k).length
                  return n ? (
                    <span key={k} className={'rounded-full px-2 py-0.5 text-[12px] ' + SEV_CHIP[k]}>
                      {REVIEW_SEVERITY_LABEL[k]} · {n}
                    </span>
                  ) : null
                })}
              </div>
              <div className="rounded-md border border-line px-3 pb-2 text-[12.5px]">
                <ReviewList review={{ ...review, findings: sorted }} act={(f) => <FindingAsk task={t} finding={f} talk={talk} busy={live || t.state === 'running'} onSent={onDone} />} />
              </div>
            </>
          )}
        </>
      )}
    </section>
  )
}

function Approve({ task: t, review, testing, sdk, onDone, onAskFix, onGoTesting, reviewTab }: { task: TaskView; review: ReviewResult | null; testing: TaskTesting | null; sdk: SdkLocalView | null; onDone: () => Promise<void>; onAskFix: () => void; onGoTesting: () => void; reviewTab?: boolean }) {
  const [c, setC] = useState<ChangesView | null>(null)
  const [err, setErr] = useState('')
  const [groups, setGroups] = useState<Array<{ message: string; files: string[] }>>([])
  const [secretsOk, setSecretsOk] = useState(false)
  const [confirm, setConfirm] = useState<'' | 'commit' | 'push' | 'pushOnly'>('')
  const [confirmErr, setConfirmErr] = useState('')
  const [msg, setMsg] = useState('')
  const [showDiff, setShowDiff] = useState(false)
  // Fold commit 1 into the branch's last commit (not pushed yet) — on by itself when it would repeat that commit's message.
  const [amend, setAmend] = useState(false)
  const [busy, start] = useTransition()

  const load = useCallback(async () => {
    const r = await changesAction(t.id)
    if (!r.ok || !r.changes) return setErr(r.message)
    setErr('')
    setC(r.changes)
    const changed = new Set(r.changes.files.map((f) => f.path))
    const proposed = (t.result?.commits ?? []).map((g) => ({ message: cleanCommitMessage(g.message), files: g.files.filter((f) => changed.has(f)) })).filter((g) => g.files.length)
    const covered = new Set(proposed.flatMap((g) => g.files))
    const rest = r.changes.files.map((f) => f.path).filter((f) => !covered.has(f))
    if (rest.length) {
      if (proposed.length) proposed[proposed.length - 1].files.push(...rest)
      else proposed.push({ message: '', files: rest })
    }
    setGroups(proposed)
    const lastSubject = r.changes.unpushed[0]?.replace(/^\S+\s/, '') ?? ''
    setAmend(Boolean(lastSubject && proposed[0] && proposed[0].message.split('\n')[0].trim() === lastSubject.trim()))
  }, [t.id, t.result])
  useEffect(() => {
    void load()
  }, [load])

  // The worktree may have moved since this was read («Bỏ SDK local», a discard outside): files that are no change any
  // more leave the groups, new ones join the last; the messages and moves the user made stay.
  const reread = useCallback(async () => {
    const r = await changesAction(t.id)
    if (!r.ok || !r.changes) return
    const changed = new Set(r.changes.files.map((f) => f.path))
    setC(r.changes)
    setGroups((gs) => {
      const has = new Set(gs.flatMap((g) => g.files))
      const next = gs.map((g) => ({ ...g, files: g.files.filter((f) => changed.has(f)) })).filter((g) => g.files.length)
      const added = [...changed].filter((f) => !has.has(f))
      if (!added.length) return next
      const last = next.pop() ?? { message: '', files: [] }
      return [...next, { ...last, files: [...last.files, ...added] }]
    })
  }, [t.id])
  useOnWorktreeChanged(t.id, reread)
  useEffect(() => {
    if (confirm === 'commit' || confirm === 'push') void reread()
  }, [confirm, reread])

  const fileMeta = useMemo(() => new Map((c?.files ?? []).map((f) => [f.path, f])), [c])
  // A UI mockup is only looked at and chosen: no test on the device, no self-review before commit.
  const mock = Boolean(t.uiMockup)
  // Step «Testing»: push and a draft PR wait for the auto cases (code review comes before the hand tests);
  // «Ready for review» waits for every case.
  const held = !mock && testing ? testing.pushBlocked : null
  // Auto cases whose result is older than the code: the tests are not green any more, whatever the last run said.
  const staleAuto = testing ? testing.cases.filter((x) => x.kind === 'auto' && x.state === 'stale').length : 0
  // The agent's failures are settled when the app ran the whole suite again afterwards and it all passed (a port taken…).
  const rerunOk = fullSuitePassed(sdk)
  // A format / lint run the agent put under «tests» (swiftformat --lint…) is not a test: the lint check below covers it.
  const lintAsTests = /\b(swiftformat|swiftlint)\b/.test(t.result?.tests?.command ?? '')
  const testsOk = t.result?.tests && !lintAsTests ? t.result.tests.failed === 0 || rerunOk : null

  // CI's format / lint checks, when the push dialog opens (local commands, ~15 s).
  const [lint, setLint] = useState<LintView | null | 'loading'>(null)
  const [fmtBusy, setFmtBusy] = useState(false)
  useEffect(() => {
    if (confirm !== 'push' && confirm !== 'pushOnly') return
    let live = true
    setLint('loading')
    void lintCheckAction(t.id).then((r) => live && setLint(r), () => live && setLint(null))
    return () => {
      live = false
    }
  }, [confirm, t.id])
  const formatLint = () => {
    setFmtBusy(true)
    void formatLintAction(t.id)
      .then(async (r) => {
        setConfirm('')
        setMsg(r.message)
        await load()
      })
      .finally(() => setFmtBusy(false))
  }
  const lintView = lint === 'loading' || !lint || !lint.configured ? null : lint

  const moveFile = (file: string, to: number) =>
    setGroups((gs) => {
      const next = gs.map((g) => ({ ...g, files: g.files.filter((f) => f !== file) }))
      if (to >= next.length) next.push({ message: '', files: [file] })
      else if (to >= 0) next[to].files.push(file)
      return next.filter((g) => g.files.length || g.message)
    })

  const run = (kind: 'commit' | 'push' | 'pushOnly') =>
    start(async () => {
      const r = kind === 'pushOnly' ? await pushAction(t.id) : await commitAction(t.id, groups.filter((g) => g.files.length), kind === 'push', secretsOk, amend && c!.unpushed.length > 0)
      if (!r.ok) {
        setConfirmErr(r.message)
        if (kind !== 'pushOnly') await reread()
        return
      }
      setConfirm('')
      setMsg(r.message)
      await load()
      await onDone()
      worktreeChanged(t.id)
    })

  if (err) return <div className={CARD + ' text-[12.5px] text-crit'}>{err}</div>
  if (!c) return <LoadingPanel title="Duyệt & commit" lines={4} note="Đang đọc thay đổi trong worktree…" />

  const hasChanges = c.files.length > 0
  const ready = groups.every((g) => !g.files.length || g.message.trim()) && groups.some((g) => g.files.length) && (!c.secrets.length || secretsOk) && c.branchOk

  return (
    <section aria-labelledby="ap-h" className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <h2 id="ap-h" className="text-[15px] font-semibold">
          {hasChanges ? 'Duyệt commit' : 'Chưa có thay đổi để commit'}
        </h2>
        <button
          type="button"
          className="ml-auto text-[12px] text-ink-3 hover:text-ink"
          onClick={async () => {
            await load()
            if (await settleTaskAction(t.id).catch(() => false)) await onDone()
          }}
        >
          Tải lại
        </button>
      </div>
      <LintBox taskId={t.id} onChanged={load} />

      <div className={'grid grid-cols-2 gap-2.5 ' + (mock ? 'sm:grid-cols-3' : 'sm:grid-cols-5')}>
        <Check ok={c.branchOk} title="Tên nhánh" note={c.branchOk ? c.branchNote || 'đúng quy tắc' : c.branchNote || 'không đúng nhánh task'} />
        {!mock && (
        <Check
          ok={testsOk && !staleAuto ? true : testsOk ? null : testsOk}
          title="Test"
          note={staleAuto && testsOk ? `code đã đổi sau lần chạy — ${staleAuto} case auto cần chạy lại` : t.result?.tests ? (t.result.tests.failed && rerunOk ? rerunNote(sdk, t.result.tests.failed) : `${t.result.tests.passed}/${t.result.tests.passed + t.result.tests.failed} qua (agent chạy)`) : 'agent chưa báo kết quả test'}
        />
        )}
        <Check ok={c.secrets.length ? (secretsOk ? true : false) : true} title="Không lộ bí mật" note={c.secrets.length ? `${c.secrets.length} dòng nghi là token / key` : 'không thấy token / key'} />
        {!mock && <Check ok={testing ? !held : null} title="Case cần kiểm" note={testing ? (held ? 'còn case chưa pass — chưa push được' : `đủ test${testing.cases.length + testing.foreign.length ? ` · ${testing.cases.length + testing.foreign.length} case` : ''}`) : 'đang đọc…'} />}
        <Check
          ok={review ? mustFix(review).length === 0 : null}
          title="Tự review"
          note={review ? (mustFix(review).length ? `còn ${mustFix(review).length} điểm cần sửa` : `ổn${review.findings.length ? ` · ${review.findings.length} góp ý nhỏ` : ''}`) : 'chưa review'}
        />
      </div>
      {c.held.length > 0 && (
        <details className="text-[12px] text-ink-3">
          <summary className="cursor-pointer">
            {c.held.length} file không commit (để lại trong worktree): {mock ? 'ảnh / HTML mockup và test chụp ảnh' : 'ảnh / HTML mockup'}
          </summary>
          <ul className="mt-1 font-mono text-[11px]">
            {c.held.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </details>
      )}
      {!reviewTab && <SelfReview task={t} review={review} onDone={onDone} />}

      {c.secrets.length > 0 && (
        <div className="flex flex-col gap-1 rounded-md border border-crit/40 bg-crit-soft px-3 py-2 text-[12.5px]">
          {c.secrets.map((s, i) => (
            <span key={i}>
              <span className="font-mono">{s.file}</span> — {s.kind}: <span className="font-mono text-ink-2">{s.line}</span>
            </span>
          ))}
          <label className="mt-1 flex items-center gap-2">
            <input type="checkbox" checked={secretsOk} onChange={(e) => setSecretsOk(e.target.checked)} />
            Tôi đã kiểm tra, đây không phải bí mật thật (dữ liệu test…)
          </label>
        </div>
      )}

      {hasChanges &&
        groups.map((g, gi) => (
          <div key={gi} className={CARD + ' flex flex-col gap-2'}>
            {gi === 0 && c.unpushed.length > 0 && (
              <label className="flex items-start gap-2 text-[12.5px]">
                <input type="checkbox" className="mt-0.5" checked={amend} onChange={(e) => setAmend(e.target.checked)} />
                <span>
                  Gộp vào commit trước <span className="font-mono text-ink-2">{c.unpushed[0]}</span> (chưa push) — không tạo commit mới
                  {amend && <span className="block text-[12px] text-ink-3">Message bên dưới thay cho message của commit đó.</span>}
                </span>
              </label>
            )}
            <label className="flex flex-col gap-1">
              <span className="text-[12px] text-ink-2">{gi === 0 && amend && c.unpushed.length > 0 ? 'Gộp vào commit trước' : `Commit ${gi + 1}`} · message (sửa được)</span>
              <textarea
                value={g.message}
                rows={Math.min(5, Math.max(1, g.message.split('\n').length))}
                onChange={(e) => setGroups((gs) => gs.map((x, i) => (i === gi ? { ...x, message: e.target.value } : x)))}
                className={INPUT + ' font-mono text-[12.5px]'}
              />
            </label>
            <div className="flex flex-col gap-1 font-mono text-[12px]">
              {g.files.map((f) => {
                const m = fileMeta.get(f)
                return (
                  <div key={f} className="flex flex-wrap items-center gap-2">
                    <span className="w-4 text-ink-3">{m?.kind}</span>
                    <span className="min-w-0 flex-1 truncate">{f}</span>
                    {m && (
                      <span>
                        <span className="text-good">+{m.added}</span> <span className="text-crit">−{m.removed}</span>
                      </span>
                    )}
                    <select aria-label={`Chuyển ${f}`} value={gi} onChange={(e) => moveFile(f, Number(e.target.value))} className="rounded border border-line bg-ground px-1 py-0.5 font-sans text-[11.5px]">
                      {groups.map((_, i) => (
                        <option key={i} value={i}>
                          commit {i + 1}
                        </option>
                      ))}
                      <option value={groups.length}>commit mới</option>
                      <option value={-1}>chưa commit</option>
                    </select>
                  </div>
                )
              })}
            </div>
          </div>
        ))}

      {hasChanges && groups.flatMap((g) => g.files).length < c.files.length && (
        <div className="text-[12px] text-ink-3">{c.files.length - groups.flatMap((g) => g.files).length} file để lại, chưa commit.</div>
      )}

      {hasChanges && (
        <div className={CARD + ' flex flex-col gap-2'}>
          <button type="button" className="self-start text-[12.5px] font-medium text-accent-ink" onClick={() => void reread().finally(() => setShowDiff(true))}>
            Xem diff ({c.files.length} file)
          </button>
          {showDiff && <DiffScreen title={`${t.title} · ${c.branch}`} files={c.files} diff={c.diff} cut={c.diffCut} onClose={() => setShowDiff(false)} />}
        </div>
      )}

      {!mock && testing && (testing.cases.length > 0 || testing.foreign.length > 0) && (
        <div className={CARD + ' flex flex-wrap items-center gap-2 text-[12.5px]'}>
          <h3 className="text-[13.5px] font-semibold">Case cần kiểm</h3>
          <span className="text-ink-2">{caseCounts([...testing.cases, ...testing.foreign])}</span>
          {testing.pushBlocked ? (
            <span className="w-full text-warn">🔒 Chưa push / tạo PR draft được: {testing.pushBlocked}</span>
          ) : testing.prBlocked ? (
            <span className="flex w-full flex-wrap items-center gap-2 text-ink-2">
              {testing.openPr ? (
                <span>✓ Được push bản sửa lên PR <b>#{testing.openPr.number}{testing.openPr.draft ? ' (Draft)' : ''}</b>. Test manual xong mới chuyển PR sang Ready for review.</span>
              ) : (
                <span>✓ Được push và tạo PR <b>Draft</b> (để Copilot / Code review xem code trước). Test manual xong mới chuyển PR sang Ready for review.</span>
              )}
              <PrQuick t={testing} />
            </span>
          ) : (
            <span className="flex flex-wrap items-center gap-2 text-good">
              {testing.openPr ? `✓ đủ test — được push bản sửa lên PR #${testing.openPr.number} và chuyển Ready for review` : '✓ đủ test — được push, tạo PR và chuyển Ready for review'} <PrQuick t={testing} />
            </span>
          )}
          <button type="button" className={BTN + ' ml-auto !py-0.5 text-[12px]'} onClick={onGoTesting}>
            Mở tab Test
          </button>
        </div>
      )}

      <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-2.5 rounded-t-[10px] border border-b-0 border-line-strong bg-surface/95 py-3 pr-20 pl-4 backdrop-blur">
        <span className="text-[12px] text-ink-3">
          Tác giả: <span className="text-ink">{c.author.name || '(chưa đặt user.name)'}</span> {c.author.email ? `<${c.author.email}>` : ''} · không co-author
          {c.unpushed.length > 0 ? ` · ${c.unpushed.length} commit chưa push` : ''}
        </span>
        {held && (
          <button type="button" className="text-[12px] text-warn underline" onClick={onGoTesting} title={held}>
            🔒 Push chờ «Case cần kiểm» xong — xem cần chạy gì →
          </button>
        )}
        <div className="ml-auto flex flex-wrap gap-2">
          <button type="button" className={BTN} onClick={onAskFix}>
            Yêu cầu agent sửa…
          </button>
          {hasChanges ? (
            <>
              <button type="button" className={BTN} disabled={busy || !ready} onClick={() => (setConfirmErr(''), setConfirm('commit'))}>
                Duyệt commit…
              </button>
              <Help side="top" text="Hỏi xác nhận rồi git commit từng nhóm file với message ở trên, trong worktree của task — chưa push. Tác giả là bạn, không co-author; tick «Gộp vào commit trước» thì sửa commit chưa push đó thay vì tạo mới." />
              <button type="button" className={BTN_PRI} disabled={busy || !ready || !!held} title={held ?? undefined} onClick={() => (setConfirmErr(''), setConfirm('push'))}>
                Duyệt commit &amp; push…
              </button>
              <Help side="top" text={held ? `Chưa push được: ${held}` : `Như «Duyệt commit…», rồi push nhánh task lên origin (không force). ${mock ? 'Mockup: push để team / task code dùng chung — không tạo PR, không merge.' : 'Push xong thì soạn và tạo PR vào nhánh cha.'} Chỉ mở khi Testing của task đã xong.`} />
            </>
          ) : (
            c.unpushed.length > 0 && (
              <span className="inline-flex items-center gap-1.5">
              <button type="button" className={BTN_PRI} disabled={busy || !c.branchOk || !!held} title={held ?? undefined} onClick={() => (setConfirmErr(''), setConfirm('pushOnly'))}>
                Push {c.unpushed.length} commit…
              </button>
              <Help side="top" text={held ? `Chưa push được: ${held}` : `Hỏi xác nhận rồi push các commit chưa push của nhánh task lên origin (không force). ${mock ? 'Mockup: push để team / task code dùng chung — không tạo PR, không merge.' : 'Push xong thì soạn và tạo PR vào nhánh cha.'} Chỉ mở khi Testing của task đã xong.`} />
              </span>
            )
          )}
        </div>
        {msg && <div className="w-full text-[12.5px] text-ink-2">{msg}</div>}
        {!hasChanges && c.unpushed.length > 0 && (
          <div className="w-full font-mono text-[11.5px] text-ink-3">
            {c.unpushed.map((u) => (
              <div key={u}>{u}</div>
            ))}
          </div>
        )}
      </div>
      {confirm && (
        <ConfirmDialog
          title={confirm === 'pushOnly' ? 'Xác nhận push' : confirm === 'push' ? 'Xác nhận commit & push' : 'Xác nhận commit'}
          intro={confirm === 'pushOnly' ? 'App sẽ push các commit dưới đây lên origin.' : 'App sẽ chạy git đúng như dưới đây, trong worktree của task.'}
          rows={[
            { label: 'Nhánh', value: c.branch, mono: true },
            { label: 'Tác giả', value: `${c.author.name || '(chưa đặt user.name)'}${c.author.email ? ` <${c.author.email}>` : ''} — không co-author` },
            ...(confirm === 'pushOnly'
              ? [{ label: 'Commit', value: c.unpushed.join('\n'), mono: true }]
              : groups
                  .filter((g) => g.files.length)
                  .map((g, i) => ({ label: `Commit ${i + 1}`, value: `${cleanCommitMessage(g.message)}\n\n${g.files.map((f) => `  ${f}`).join('\n')}`, mono: true }))),
            ...(confirm !== 'commit' ? [{ label: 'Push', value: `origin ${c.branch} (không force)`, mono: true }] : []),
          ]}
          notes={[
            confirm === 'commit' ? 'Chưa push — push sau bằng nút “Push”.' : '',
            confirm !== 'pushOnly' && c.files.length > groups.flatMap((g) => g.files).length ? `${c.files.length - groups.flatMap((g) => g.files).length} file để lại, không commit.` : '',
          ].filter(Boolean)}
          warnings={[
            confirm !== 'pushOnly' && !mock && testsOk === false ? 'Agent báo còn test lỗi.' : '',
            lint === 'loading' ? 'Đang kiểm format / lint như CI (swiftformat, swiftlint…)…' : '',
            lintView && !lintView.ok ? `Format / lint: task làm phát sinh lỗi ở ${lintView.own.join(', ')} — app sẽ không push. Nhờ agent sửa${lintView.fixable.length ? ', hoặc bấm «Tự format»' : ''}.` : '',
            lintView && lintView.ok && lintView.inherited.length
              ? `Format / lint: ${lintView.inherited.length} file lỗi có sẵn từ nhánh gốc (không do task): ${lintView.inherited.map((f) => f.split('/').pop()).join(', ')} — push được nhưng CI sẽ đỏ. Bấm «Tự format» để sửa (commit riêng).`
              : '',
            confirm !== 'pushOnly' && review && mustFix(review).length ? `Tự review còn ${mustFix(review).length} điểm cần sửa chưa xử lý.` : '',
            // A UI mockup is never self-reviewed (UI on sample data, judged by its shots): nothing to warn about.
            confirm !== 'pushOnly' && !review && !t.uiMockup ? 'Thay đổi này chưa qua tự review.' : '',
            confirm !== 'pushOnly' && c.secrets.length ? 'Có dòng nghi là token / key — bạn đã xác nhận không phải bí mật thật.' : '',
          ].filter(Boolean)}
          error={confirmErr}
          busy={busy}
          actions={[
            ...(lintView && lintView.fixable.length ? [{ label: fmtBusy ? 'Đang format…' : `Tự format (${lintView.fixable.length} file)`, onClick: formatLint, disabled: fmtBusy || busy }] : []),
            { label: confirm === 'pushOnly' ? 'Push' : confirm === 'push' ? 'Commit & push' : 'Commit', primary: true, onClick: () => run(confirm), disabled: lint === 'loading' || (!!lintView && !lintView.ok) || fmtBusy },
          ]}
          onClose={() => setConfirm('')}
        />
      )}
    </section>
  )
}

const SEV_TONE = { blocker: 'text-crit', major: 'text-orange', minor: 'text-blue-ink', nit: 'text-ink-3' } as const

function ReviewList({ review, act }: { review: ReviewResult; act?: (f: ReviewResult['findings'][number]) => React.ReactNode }) {
  return (
    <ol className="mt-2 flex flex-col gap-2">
      {review.findings.map((f, i) => (
        <li key={i} className="flex flex-col gap-0.5">
          <span>
            <span className={'font-semibold ' + SEV_TONE[f.severity]}>{REVIEW_SEVERITY_LABEL[f.severity]}</span>
            {f.file && <span className="font-mono text-[11.5px] text-ink-3"> · {f.file}{f.line ? `:${f.line}` : ''}</span>} — <span className="font-medium">{f.title}</span>
          </span>
          <span className="whitespace-pre-wrap text-ink-2">{f.comment}</span>
          {act?.(f)}
        </li>
      ))}
    </ol>
  )
}

/**
 * One self-review point: «Làm theo đề xuất» hands it to the task's agent (which changes the code, with what was said
 * about it); «Trao đổi» only asks, as everywhere — a read-only talk, also while the agent is at work.
 */
function FindingAsk({ task: t, finding: f, talk, busy: agentBusy, onSent }: { task: TaskView; finding: ReviewResult['findings'][number]; talk: PointTalks; busy: boolean; onSent: () => Promise<void> }) {
  const [sent, setSent] = useState('')
  const [busy, start] = useTransition()
  const id = selfPointId(f)
  const send = () =>
    start(async () => {
      const head = `[Tự review · ${REVIEW_SEVERITY_LABEL[f.severity]}${f.file ? ` · ${f.file}${f.line ? `:${f.line}` : ''}` : ''}] ${f.title}\n${f.comment}`
      const r = await talkAction(t.id, [head, talkForAgent(talk.talks[id] ?? []), 'Làm theo đề xuất này của reviewer. Xong thì nói ngắn đã đổi gì.'].filter(Boolean).join('\n\n'))
      if (!r.ok) return setSent(r.needsBranch ? 'Cần xác nhận nhánh — gửi qua khung chat của task.' : r.message)
      setSent('Đã nhờ agent làm theo đề xuất — xem ở bước «Agent».')
      await onSent()
    })
  return (
    <div className="mt-1 flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={BTN + ' h-[26px] px-2.5 text-[12px]'} disabled={busy || agentBusy} onClick={send}>
          Làm theo đề xuất
        </button>
        {agentBusy && !sent && <span className="text-[11.5px] text-ink-3">Agent đang làm — chờ xong lượt.</span>}
        {sent && <span className="text-[11.5px] text-accent-ink">{sent}</span>}
      </div>
      <PointTalk taskId={t.id} id={id} talk={talk} />
    </div>
  )
}

function Check({ ok, title, note, warnOnly }: { ok: boolean | null; title: string; note: string; warnOnly?: boolean }) {
  const tone = ok === true ? 'text-good' : ok === null || warnOnly ? 'text-warn' : 'text-crit'
  return (
    <div className={'rounded-[9px] border bg-surface px-3 py-2 ' + (ok === true ? 'border-line' : 'border-warn/40')}>
      <div className={'text-[12.5px] font-semibold ' + tone}>
        {ok === true ? '✓' : '!'} {title}
      </div>
      <div className="text-[11.5px] text-ink-3">{note}</div>
    </div>
  )
}

const FINDING_TONE = {
  open: { cls: 'bg-crit-soft text-crit', text: 'còn mở' },
  partial: { cls: 'bg-warn-soft text-warn', text: 'sửa một phần' },
  fixed: { cls: 'bg-good-soft text-good', text: 'đã sửa' },
  minor: { cls: 'bg-surface-2 text-ink-2', text: 'góp ý nhỏ' },
  ask: { cls: 'bg-accent-soft text-accent-ink', text: 'chờ bạn xác nhận' },
  resolved: { cls: 'bg-good-soft text-good', text: 'bạn đã giải quyết' },
} as const

/**
 * The self-review points of this document, followed across rounds like a PR
 * in Code review: each with its id and where it stands now.
 */
function DocFindingsPanel({ items, rounds: total, closed, running }: { items: TaskView['docFindings']; rounds: number; closed: boolean; running: boolean }) {
  const [all, setAll] = useState(false)
  const rounds = Math.max(...items.map((x) => x.round))
  const open = items.filter((x) => (x.status === 'open' || x.status === 'partial') && (x.severity === 'blocker' || x.severity === 'major'))
  const fixed = items.filter((x) => x.status === 'fixed' || x.status === 'resolved').length
  const asks = items.filter((x) => x.status === 'ask').length
  // Short view: what is still to look at — points not fixed yet, and the latest round's suggestions.
  const brief = items.filter((x) => (x.status === 'minor' ? x.round === rounds : x.status !== 'fixed' && x.status !== 'resolved'))
  const hidden = items.length - brief.length
  const shown = all ? items : brief
  return (
    <section aria-labelledby="dfp-h" className={CARD + ' flex flex-col gap-2'}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="dfp-h" className="text-[14px] font-semibold">
          Điểm tự review · {Math.max(total, rounds)} vòng
        </h2>
        <span className={'rounded-full px-2 py-[1px] text-[12px] font-semibold ' + (open.length ? 'bg-warn-soft text-warn' : 'bg-good-soft text-good')}>
          {open.length ? `còn mở ${open.length}` : 'không còn điểm phải sửa'}
        </span>
        <span className="text-[12px] text-ink-3">· đã sửa {fixed}</span>
        {closed && <span className="rounded-full bg-good-soft px-2 py-[1px] text-[12px] font-semibold text-good" title={`Sau ${DOC_ROUND_LIMIT} vòng thường và một vòng chốt (agent phải xử lý xong từng điểm). Viết lại cả tài liệu thì bắt đầu đợt mới.`}>đã chốt</span>}
        {asks > 0 && <span className="text-[12px] text-accent-ink" title="Điểm reviewer nêu ở phần của bạn hoặc ở lần review cuối: agent không tự sửa — bạn xác nhận (sửa theo đề xuất, trao đổi, hoặc đánh dấu đã giải quyết)">· {asks} điểm chờ bạn xác nhận</span>}
        {running && <span className="text-[12px] text-accent-ink">· đang chạy vòng tiếp…</span>}
        {hidden > 0 && (
          <button type="button" className={BTN_GHOST + ' ml-auto text-[12px]'} onClick={() => setAll(!all)}>
            {all ? 'Ẩn điểm đã sửa, góp ý nhỏ cũ' : `Xem tất cả (thêm ${hidden})`}
          </button>
        )}
      </div>
      <p className="text-[12px] text-ink-3">Mỗi vòng reviewer chấm lại từng điểm còn mở (đã sửa / một phần / chưa sửa / rút lại) rồi mới nêu điều bỏ sót. Điểm giữ qua các lần bạn góp ý / sửa tay; viết lại cả tài liệu thì bắt đầu đợt mới. Vòng tự review & sửa chạy tới khi sạch; từ vòng 3 chỉ lỗi nghiêm trọng mới bắt sửa tiếp. Sau {DOC_ROUND_LIMIT} vòng mà còn điểm thì có một vòng chốt: agent phải sửa xong từng điểm, hoặc đưa điều cần PO / khách quyết thành câu hỏi trong tài liệu.</p>
      {shown.map((x) => (
        <div key={x.id} className="flex flex-wrap items-start gap-2 border-t border-line pt-2 text-[12.5px]">
          <span className="w-9 shrink-0 font-mono text-ink-3">{x.id}</span>
          <span className={'shrink-0 rounded px-1.5 py-[1px] text-[11px] font-semibold ' + FINDING_TONE[x.status].cls}>{FINDING_TONE[x.status].text}</span>
          <span className="shrink-0 text-[11px] text-ink-3">{REVIEW_SEVERITY_LABEL[x.severity]} · vòng {x.round}{x.status === 'ask' && x.part ? ` · phần «${x.part}»` : ''}</span>
          <div className="min-w-0 flex-1">
            <div className={'font-medium ' + (x.status === 'fixed' || x.status === 'resolved' ? 'text-ink-3 line-through' : '')}>{x.title}</div>
            {x.status !== 'fixed' && x.status !== 'resolved' && <div className="whitespace-pre-wrap text-ink-2">{x.comment}</div>}
            {x.note && <div className="text-[12px] text-ink-3">Vòng sau: {x.note}</div>}
          </div>
        </div>
      ))}
    </section>
  )
}

/**
 * What goes on the Confluence page, at a glance: its title, the outline of
 * headings (as the page shows them), how many stories / criteria / images.
 * The whole text after the front matter is published.
 */
function PublishPreview({ title, text }: { title: string; text: string }) {
  const [open, setOpen] = useState(false)
  const lines = text.split('\n')
  let fenced = false
  const heads: Array<{ level: number; text: string; body: number }> = []
  // Lines before the first heading (links to Jira / web docs…): shown as the page's opening.
  const intro = lines.findIndex((l) => /^#{1,4}\s/.test(l))
  const introLines = lines.slice(0, intro < 0 ? lines.length : intro).filter((l) => l.trim()).length
  for (const l of lines) {
    if (/^```/.test(l)) fenced = !fenced
    const h = fenced ? null : /^(#{1,4})\s+(.*?)\s*#*\s*$/.exec(l)
    if (h) heads.push({ level: h[1].length, text: h[2].replace(/[*_`]/g, ''), body: 0 })
    else if (heads.length && l.trim()) heads[heads.length - 1].body++
  }
  const top = Math.min(...heads.map((h) => h.level), 6)
  const images = (text.match(/!\[[^\]]*\]\(mockups\/[^)]+\)/g) ?? []).length
  const stories = heads.filter((h) => /^US-\d+/i.test(h.text)).length
  const criteria = lines.filter((l) => /^\s*[-*]?\s*\**AC[-\s]?\d/i.test(l)).length
  return (
    <div className="flex flex-col gap-1.5">
      <button type="button" aria-expanded={open} className="flex items-center gap-2 text-left text-[12.5px]" onClick={() => setOpen(!open)}>
        <span aria-hidden className="text-ink-3">{open ? '▾' : '▸'}</span>
        <b>Xem trước nội dung đăng</b>
        <span className="text-ink-3">
          {heads.filter((h) => h.level === top).length} mục{stories ? ` · ${stories} user story` : ''}
          {criteria ? ` · ${criteria} AC` : ''} · {images} ảnh
        </span>
      </button>
      {open && (
        <div className="flex flex-col gap-0.5 rounded-md border border-line bg-surface-2 px-3 py-2 text-[12.5px]">
          <div className="mb-1 text-[13.5px] font-semibold">{title}</div>
          {introLines > 0 && (
            <div className="flex items-baseline gap-2 text-ink-2">
              <span className="italic">(phần mở đầu)</span>
              <span className="text-[11px] text-ink-3">{introLines} dòng</span>
            </div>
          )}
          {heads.map((h, i) => (
            <div key={i} className={'flex items-baseline gap-2 ' + (h.level === top ? 'font-medium' : 'text-ink-2')} style={{ paddingLeft: `${(h.level - top) * 16}px` }}>
              <span className="min-w-0 truncate">{h.text}</span>
              <span className="shrink-0 text-[11px] text-ink-3">{h.body} dòng</span>
            </div>
          ))}
          <span className="mt-1 text-[11.5px] text-ink-3">Đăng toàn bộ nội dung dưới phần thông tin đầu file (owner, title…); ảnh trong docs/mockups/ được đính kèm vào trang.</span>
        </div>
      )}
    </div>
  )
}

/**
 * What a running agent turn is doing, from its log: time so far, steps taken, the latest one — and, when the log
 * has been quiet a while after its last step, that it is writing its answer (a long part takes minutes).
 */
function RunningNote({ startedAt, lastLogAt, activity }: { startedAt: number; lastLogAt?: number; activity: Array<{ kind: string; text: string }> }) {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000))
  useEffect(() => {
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000)
    return () => clearInterval(id)
  }, [])
  const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.max(0, s) % 60).padStart(2, '0')}`
  const steps = activity.filter((x) => x.kind === 'tool').length
  const last = [...activity].reverse().find((x) => x.kind === 'tool' || x.kind === 'text')
  const quiet = lastLogAt ? now - lastLogAt : 0
  const writing = activity.length > 0 && quiet >= 20
  return (
    <div className="flex flex-col gap-0.5 text-ink-2">
      <span className="animate-pulse">
        {writing ? 'Đang soạn câu trả lời' : activity.length ? 'Đang làm' : 'Đang bắt đầu'}… <span className="text-ink-3">· {clock(now - startedAt)}{steps ? ` · ${steps} bước` : ''}</span>
      </span>
      {last && <span className="truncate text-[11.5px] text-ink-3" title={last.text}>{last.kind === 'tool' ? '↳ ' : '“'}{last.text}{last.kind === 'tool' ? '' : '”'}</span>}
      {writing && quiet >= 60 && <span className="text-[11.5px] text-ink-3">Đã {clock(quiet)} không có bước mới — agent đang viết (sửa phần dài có thể mất vài phút).</span>}
    </div>
  )
}

/**
 * The message box under the chat. Its text lives here, not in the chat: a keystroke redraws this box only, not
 * every message above it (markdown, agent activity) — typing in a long talk stays smooth.
 */
function Composer({ box, asking, running, busy, msg, onSend }: { box: React.RefObject<HTMLTextAreaElement | null>; asking: boolean; running: boolean; busy: boolean; msg: string; onSend: (text: string) => Promise<boolean> }) {
  const [text, setText] = useState('')
  const send = async () => {
    if (!text.trim()) return
    if (await onSend(text)) setText('')
  }
  return (
    <>
      <label className="flex flex-col gap-1">
        <span className="text-[12px] text-ink-2">{asking ? 'Trả lời agent' : 'Nhắn cho agent'}</span>
        <textarea
          ref={box}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && text.trim()) {
              e.preventDefault()
              void send()
            }
          }}
          rows={3}
          className={INPUT}
          placeholder={running ? 'Agent đang làm — tin nhắn sẽ được đọc khi xong bước hiện tại…' : 'Vd: đổi chữ banner, thêm test cho iPad, sửa theo comment review…'}
        />
      </label>
      <div className="flex items-center gap-2">
        <button type="button" className={BTN_PRI} disabled={busy || !text.trim()} onClick={() => void send()}>
          Gửi
        </button>
        <span className="text-[11.5px] text-ink-3">⌘ + Enter</span>
        {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
      </div>
    </>
  )
}

/**
 * The document was put on Confluence and some parts read differently now: which ones (each part shows its own diff
 * against the published text — a click opens it there).
 */
function SincePublishBox({ taskId, version }: { taskId: number; version: string }) {
  const [since, setSince] = useState<SincePublish | null>(null)
  useEffect(() => {
    void sincePublishAction(taskId).then((r) => setSince(r.since ?? null))
  }, [taskId, version])
  if (!since?.parts.length) return null
  const when = new Date(since.at).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-warn/40 bg-warn-soft/40 px-3 py-1.5 text-[12.5px]">
      <span>
        <b className="text-warn">{since.parts.length} phần khác bản trên Confluence</b> (đăng {when}) — đăng lại để đưa lên:
      </span>
      {since.parts.map((title) => (
        <button key={title} type="button" className="text-accent-ink underline" onClick={() => window.dispatchEvent(new CustomEvent('coding:show-published', { detail: title }))}>
          {title}
        </button>
      ))}
      {/* The parts are approved per text: the way on is to publish again, in the section further down. */}
      <button type="button" className={BTN + ' ml-auto !py-0.5 text-[12px]'} onClick={() => document.getElementById('pub-h')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>
        Tới «Đăng lên Confluence» ↓
      </button>
    </div>
  )
}

/**
 * A worktree of the mainline beside the task's (detached at origin): the agent runs the same test on both to tell a
 * bug already on the mainline from one of this branch. Made / removed only here, by the user.
 */
function ComparePanel({ taskId, running }: { taskId: number; running: boolean }) {
  const [v, setV] = useState<CompareWorktree | null>(null)
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const load = useCallback(() => void compareWorktreeAction(taskId).then((r) => setV(r.data ?? null)), [taskId])
  useEffect(load, [load])
  if (!v) return null
  const go = (op: 'make' | 'remove') =>
    start(async () => {
      const r = await setCompareWorktreeAction(taskId, op)
      setMsg(r.message)
      load()
    })
  return (
    <section aria-labelledby="cmp-h" className={CARD + ' flex flex-col gap-2 text-[12.5px]'}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="cmp-h" className="text-[14px] font-semibold">
          So với {v.mainline}
        </h2>
        <Help text={`Một worktree của origin/${v.mainline} (không nhánh, không push được) đặt cạnh worktree task. Khi có, lượt agent sau được đọc và chạy cùng test ở đó để biết lỗi có sẵn từ ${v.mainline} hay do nhánh này; test tạm đặt ở đó agent phải gỡ trước khi xong lượt. Tạo lại = cập nhật lên ${v.mainline} mới nhất.`} />
        <div className="ml-auto flex gap-2">
          <button type="button" className={BTN + ' !py-0.5 text-[12px]'} disabled={busy || running} onClick={() => go('make')}>
            {busy ? 'Đang làm…' : v.exists ? `Cập nhật lên ${v.mainline} mới nhất` : `Tạo worktree ${v.mainline}`}
          </button>
          {v.exists && (
            <button type="button" className={BTN_GHOST + ' !py-0.5 text-[12px]'} disabled={busy || running} onClick={() => go('remove')}>
              Xoá
            </button>
          )}
        </div>
      </div>
      <div className="text-ink-2">
        {v.exists ? (
          <>
            Có: <span className="font-mono">{v.dir}</span>
            {v.at && (
              <>
                {' '}
                · <span className="font-mono">{v.at.sha.slice(0, 7)}</span> {v.at.subject}
              </>
            )}
          </>
        ) : (
          <>Chưa có. Tạo khi cần agent so lỗi với {v.mainline} (vd lỗi UI không rõ có sẵn hay do nhánh).</>
        )}
      </div>
      {running && <div className="text-ink-3">Agent đang chạy — đợi xong mới tạo / xoá được.</div>}
      {msg && <div className="text-ink-2">{msg}</div>}
    </section>
  )
}

/**
 * CI's format / lint checks on the task's branch, on demand (local commands, a few seconds to a minute): what the task
 * made worse (blocks a push), what it found at the base, and the formatters' own fix.
 */
function LintBox({ taskId, onChanged }: { taskId: number; onChanged: () => Promise<void> }) {
  const [v, setV] = useState<LintView | null>(null)
  const [state, setState] = useState<'' | 'checking' | 'fixing'>('')
  const [note, setNote] = useState('')
  const check = async () => {
    setState('checking')
    setV(await lintCheckAction(taskId).catch(() => null))
    setState('')
  }
  const fix = async () => {
    setState('fixing')
    const r = await formatLintAction(taskId)
    setNote(r.message)
    await onChanged()
    await check()
  }
  if (v && !v.configured) return null
  const short = (f: string) => f.split('/').pop()
  return (
    <div className={'flex flex-col gap-1.5 rounded-[9px] border px-3 py-2 text-[12.5px] ' + (v && !v.ok ? 'border-crit/40' : v && v.inherited.length ? 'border-warn/40' : 'border-line')}>
      <div className="flex flex-wrap items-center gap-2">
        <b>Format / lint như CI</b>
        {v && v.ok && !v.inherited.length && <span className="text-good">✓ sạch</span>}
        {v && !v.ok && <span className="text-crit">✕ task làm phát sinh lỗi ở {v.own.length} file — chặn push</span>}
        {v && v.ok && v.inherited.length > 0 && <span className="text-warn">! {v.inherited.length} file lỗi có sẵn từ nhánh gốc — CI sẽ đỏ</span>}
        <span className="ml-auto flex gap-1.5">
          {v && v.fixes.length > 0 && (
            <button type="button" className={BTN_PRI + ' !py-0.5 text-[12px]'} disabled={!!state} onClick={() => void fix()}>
              {state === 'fixing' ? 'Đang format…' : `Tự format (${v.fixable.length} file)`}
            </button>
          )}
          <button type="button" className={BTN + ' !py-0.5 text-[12px]'} disabled={!!state} onClick={() => void check()}>
            {state === 'checking' ? 'Đang kiểm…' : v ? 'Kiểm lại' : 'Kiểm'}
          </button>
        </span>
      </div>
      {v && v.own.length > 0 && <span className="text-ink-2">Do task: {v.own.map(short).join(', ')}</span>}
      {v && v.inherited.length > 0 && <span className="text-ink-3">Có sẵn (task không đụng / không làm tệ hơn): {v.inherited.map(short).join(', ')}</span>}
      {v && v.fixes.length > 0 && <span className="text-ink-3">«Tự format» chạy: {v.fixes.map((x) => x.split(' ').slice(0, 5).join(' ')).join(' · ')} — rồi bạn xem thay đổi và commit riêng (vd «style: format»).</span>}
      {note && <span className="text-ink-2">{note}</span>}
    </div>
  )
}
