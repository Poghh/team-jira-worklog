'use client'

import { LoadingPanel } from '@/app/skeleton'
import type { MockupActivity } from '@/lib/modules/coding/mockup-activity'
import type { MockupGap } from '@/lib/modules/coding/mockup-gaps'
import type { ChainItem } from '@/lib/modules/coding/chain'
import type { BranchConflict } from '@/lib/modules/coding/branch-conflicts'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useRef, useState, useTransition } from 'react'

import { isTaskBranch } from '@/lib/modules/coding/guard'
import { REF_ACCEPT, REF_FORMATS, REQUEST_STATE_LABEL, isRefTextCopy, mockupTitle, parentOfBranch, type SplitBranches, parentRule, type FeatureSteps, type ItemKind, KIND_LABEL, isLibraryRepo, SKIPPABLE, STEP_LABEL, STEPS_OF, type SourceRef, type StepId, type StepStatus, UNMERGED, blockersOf, currentStep, prTarget, suggestBranch, stepPassed } from '@/lib/modules/coding/model'
import type { TaskView } from '@/lib/modules/coding/store'

import { Ago, BACK_BTN, BTN, BTN_GHOST, BTN_LG, BTN_PRI, CARD, CopyButton, INPUT, Markdown } from '../../code-review/ui'
import { useNow } from '@/lib/use-now'
import { NO_OPENERS, type Openers, OpenButtons } from '../open-buttons'
import { type MateBranch, answerMateAction, mateBranchesAction, openersAction, outsideFlagsAction, askConflictAction, branchConflictsAction, pickMockupAction, openAsksAction, prReviewFlagsAction, type EnvRow, type ExistingIssue, existingIssuesAction, type ExistingBranch, existingBranchesAction, importBranchesAction, resetPreviewAction, resetWorktreeAction, type ResetPreview, type FolderView, type JiraRow, type StageChoice, type StageInfo, nextStageAction, type SyncRow, impactAction, takeOverAction, setNoMockupAction, acknowledgeChainAction, seenTaskAction, fetchScanAction, setRepoBaseAction, branchesAction, sharePlanAction, shareFeatureAction, importDocPageAction, setRepoScopeAction, setInProgressAction, setDocTargetAction, specTemplatesAction, setSpecTemplateAction, addTemplatePageAction, removeTemplatePageAction, jiraBatchAction, jiraPlanAction, planEditAction, featureTestingAction, mateTestingAction, planWaitsAction, addNoteAction, approveAnalysisAction, envAction, investigateTaskAction, lessonsAction, refsAction, releaseAction, reopenAction, skipStepAction, talkAction, unskipStepAction, addSourceAction, addTaskAction, analyzeAction, docTaskAction, specTaskAction, uiMockupTaskAction, folderAction, openFolderAction, ticketAction, setRequestAction, setNoSpecAction, setNoTddAction, pickSubtasksAction, releasePickAction } from '../actions'
import { ConfirmDialog } from '../confirm'
import { type LeftMate, LeaveButton, LeftBanner, LeftMatesBanner } from './leave'
import { KIND_TONE, StatePill, waitsOnUser } from '../home'
import { AnalysisCard } from '../t/[taskId]/task'
import { DocSections } from '../sections'
import { HistoryPanel } from './changes'
import { usePoll } from '../use-poll'
import { PendingChangesBanner } from '../pending-changes'
import { ImpactApply } from '../impact-apply'
import { type PlanEdit, type TeamTask, askOf, settledOfLeft } from '@/lib/modules/coding/team-model'
import { MARK, MOCKUP_AGAIN, staleLabel } from '@/lib/modules/coding/stale-label'
import { CodeStopBanner } from '../code-stop-banner'
import { HeldChanges } from '../doc-change'
import { Help } from '../help'
import { TaskCases, caseCounts, casesBusy, logBusy } from '../testing-view'
import { MateScope, OwnLink } from '../mate-context'
import type { MateTesting } from '@/lib/modules/coding/mate-testing-model'
import { DepsPanel } from '../deps-view'
import { SplitButton } from './split'
import { EnvPipeline } from './env-conflict'
import type { TaskTesting } from '@/lib/modules/coding/testing'

export interface FeatureInfo {
  id: number
  kind: ItemKind
  status: string
  repos: Array<{ repoId: string; baseRef: string; name: string; scope?: string; prefix?: string }>
  sources: SourceRef[]
  jiraKey: string
  title: string
  repo: string
  repoId: string
  baseRef: string
  folder: string
  /** In the team's shared folder (else this machine's own). */
  shared: boolean
  /** A shared folder is configured: a private work can be moved there. */
  canShare: boolean
  cost: number
  /** Documents in docs/refs/ (Confluence pages saved, notes). */
  refs: number
  /** One branch per parent task (a batch of unrelated fixes), when turned on. */
  split?: SplitBranches
}

export type TeamTaskView = TeamTask & { member: string; repoId: string; /** When their status file was last written (epoch s). */ fileAt: number; /** Taken over: '' by this machine, else by that member. */ takenBy?: string; /** The member left the work (when): their agent no longer runs. */ left?: string }

export function FeatureView({
  feature: f,
  tasks,
  teamTasks = [],
  leftMates = [],
  changesPending = 0,
  stale = {},
  chain = [],
  mockupGaps = [],
  mockupActivity = {},
  steps,
  status,
  reached,
}: {
  /** Step statuses before documents changed: a step reached once is not locked again by a change upstream. */
  reached?: Record<StepId, StepStatus>
  feature: FeatureInfo
  tasks: TaskView[]
  teamTasks?: TeamTaskView[]
  /** Teammates who left the work since this machine last looked (handover banner). */
  leftMates?: LeftMate[]
  /** Items of change requests not applied yet. */
  changesPending?: number
  /** Steps done once whose document changed since: to review again. */
  stale?: Partial<Record<StepId, { count: number; what: string[]; tasks?: number[] }>>
  /** Tasks not following a change up the chain yet: being updated, or waiting on the user. */
  chain?: ChainItem[]
  /** Screens of the descriptions with no mockup yet (the description step waits for them). */
  mockupGaps?: MockupGap[]
  /** Per screen: the mockup agent at work on it, or options waiting for the user. */
  mockupActivity?: Record<string, MockupActivity>
  steps: FeatureSteps
  status: Record<StepId, StepStatus>
}) {
  const router = useRouter()
  const [side, setSide] = useState<'history' | null>(null)
  // Back from the analysis / document page (parts approved there): steps and warnings read again.
  useEffect(() => {
    const again = () => document.visibilityState === 'visible' && router.refresh()
    window.addEventListener('focus', again)
    document.addEventListener('visibilitychange', again)
    window.addEventListener('pageshow', again)
    return () => {
      window.removeEventListener('focus', again)
      document.removeEventListener('visibilitychange', again)
      window.removeEventListener('pageshow', again)
    }
  }, [router])
  // ?side=history: opened from elsewhere.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('side') === 'history') setSide('history')
  }, [])
  const order = STEPS_OF[f.kind]
  // The first step not finished, in order (only a skip moves past one); ?step= keeps the one they chose.
  const firstOpen = currentStep(f.kind, status)
  const [step, setStepState] = useState<StepId>(firstOpen)
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('step') as StepId | null
    if (q && order.includes(q)) setStepState(q)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const setStep = (x: StepId) => {
    setStepState(x)
    const q = new URLSearchParams(window.location.search)
    q.set('step', x)
    q.delete('add')
    window.history.replaceState(null, '', `${window.location.pathname}?${q}`)
  }
  const running = tasks.some((t) => t.state === 'running' || t.state === 'reviewing')
  // Sent (or about to be) to an agent whose turn has not started as this page was read: followed too, or the page would
  // stay on «agent đang cập nhật». A mockup being drawn again waits for the user in its own task: not followed here.
  /** All this step waits on the user for has its own card in the same panel: no line repeating it. */
  const saidBelow = (x: StepId) => {
    const what = stale[x]?.what ?? []
    return what.every((w) => w.startsWith(MARK.act)) && what.length === chain.filter((c) => c.kind === 'act' && c.step === x).length
  }
  const updating = chain.filter((c) => c.kind === 'updating' && !c.what.includes(MOCKUP_AGAIN))
  usePoll(running || updating.length > 0, running ? 5000 : 15_000)

  const blockers = blockersOf(f.kind, step, status, reached)
  // Steps before this one done once and changed since: this step stays open, with a warning.
  const changedBefore = blockersOf(f.kind, step, status).filter((x) => !blockers.includes(x))
  const idx = order.indexOf(step)
  const next = order[idx + 1]

  return (
    <div className="flex flex-col gap-[18px]">
      <header className="flex flex-col gap-2.5 border-b border-line pb-4">
        <Link href="/m/coding" className={BACK_BTN}>
          ← Danh sách việc
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-[22px] font-semibold tracking-tight">
            <span className={'mr-2 rounded px-1.5 py-[1px] align-middle text-[12px] font-semibold ' + KIND_TONE[f.kind]}>{KIND_LABEL[f.kind]}</span>
            <span className="font-mono font-normal text-ink-3">{f.jiraKey}</span> {f.title}
          </h1>
          <div className="ml-auto flex flex-wrap gap-2">
            <Link href={`/m/coding/${f.id}/changes`} className={BTN_LG + ' inline-flex items-center'}>
              Thay đổi yêu cầu
              {changesPending > 0 && <span className="ml-1.5 rounded-full bg-warn-soft px-1.5 text-[11px] font-semibold text-warn">{changesPending} mục chờ</span>}
            </Link>
            <Link href={`/m/coding/${f.id}/syncs`} className={BTN_LG + ' inline-flex items-center'}>
              Lịch sử sync master
            </Link>
            <button type="button" aria-pressed={side === 'history'} className={BTN_LG + (side === 'history' ? ' border-accent text-accent-ink' : '')} onClick={() => setSide(side === 'history' ? null : 'history')}>
              Lịch sử
            </button>
            {!f.shared && f.canShare && <ShareButton featureId={f.id} />}
            {f.shared && !steps.left && f.status !== 'released' && <LeaveButton featureId={f.id} />}
            <span className="inline-flex items-center gap-1.5">
              <button type="button" className={BTN_LG} onClick={() => void openFolderAction(f.id)}>
                {f.shared ? 'Mở thư mục Drive' : 'Mở thư mục'}
              </button>
              <Help text="Mở thư mục của việc (tài liệu, quyết định, trạng thái…) trong Finder — thư mục chung trên Drive nếu đã chia sẻ. Chỉ mở để xem, không đổi gì." />
            </span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] text-ink-3">
          <span className={'rounded border px-1.5 py-[1px] text-[11.5px] font-medium ' + (f.shared ? 'border-blue-ink/40 text-blue-ink' : 'border-line text-ink-3')} title={f.folder}>
            {f.shared ? 'Chung với team' : 'Riêng (máy này)'}
          </span>
          {steps.inProgress && <InProgressChip featureId={f.id} note={steps.inProgress.note} />}
          {/* Compact: one chip per repo (branch on hover); branches and scopes are edited in one dialog. */}
          {f.repos.map((r) => (
            <span
              key={r.repoId}
              className={'rounded border px-1.5 py-[1px] text-[12px] ' + (r.scope ? 'border-warn/60 text-ink' : 'border-line text-ink-2')}
              title={`${f.kind === 'investigate' ? 'đọc ' : ''}${r.baseRef}${r.scope ? `\nPhạm vi riêng: ${r.scope}` : ''}`}
            >
              {r.name}
              {r.scope ? ' *' : ''}
            </span>
          ))}
          {f.kind !== 'investigate' && <RepoSettings feature={f} />}
          <span>Chi phí ${f.cost.toFixed(2)}</span>
          {f.status === 'released' && <span className="text-good">Đã release</span>}
        </div>
      </header>
      {steps.left && <LeftBanner featureId={f.id} left={steps.left} />}
      <LeftMatesBanner
        featureId={f.id}
        mates={leftMates}
        onTake={(member, id) =>
          void takeOverAction(f.id, member, id).then((r) => {
            if (r.ok && r.id) router.push(`/m/coding/t/${r.id}`)
            else window.alert(r.message)
          })
        }
      />
      <CodeStopBanner featureId={f.id} />
      <HeldChanges featureId={f.id} />

      {/* Steps only an agent (or an earlier step) is on: told apart from what waits for the user. */}
      {order.some((x) => stale[x] && !staleLabel(stale[x]!.what).loud) && (
        <section aria-label="Đang tự cập nhật" className="flex flex-col gap-1 rounded-[10px] border border-blue/40 bg-blue-soft px-3.5 py-2">
          <div className="text-[12px] font-semibold text-blue-ink">Bạn chưa cần làm gì ở các bước này</div>
          {order
            .filter((x) => stale[x] && !staleLabel(stale[x]!.what).loud)
            .map((x) => (
              <div key={x} className="flex items-center gap-2 text-[13px]" title={stale[x]!.what.join('\n')}>
                <span aria-hidden className={'size-2 shrink-0 rounded-full bg-blue' + (updating.some((c) => c.step === x) ? ' animate-pulse' : ' opacity-40')} />
                <b className="shrink-0">{STEP_LABEL[x]}</b>
                <span className="min-w-0 flex-1 truncate text-ink-2">{staleLine(x, stale[x]!)}</span>
              </div>
            ))}
        </section>
      )}
      {order.some((x) => stale[x] && staleLabel(stale[x]!.what).loud) && (
        <section aria-label="Cần xem lại" className="flex flex-col gap-1 rounded-[10px] border border-crit/40 bg-crit-soft px-3.5 py-2">
          <div className="text-[12px] font-semibold text-crit">Việc của bạn</div>
          {order
            .filter((x) => stale[x] && staleLabel(stale[x]!.what).loud && !saidBelow(x))
            .map((x) => (
              // One short line per step; the details are on the step itself (and in the tooltip).
              <div key={x} className="flex items-center gap-2 text-[13px]" title={stale[x]!.what.join('\n')}>
                <span aria-hidden className="text-crit">⚠</span>
                <b className="shrink-0">{STEP_LABEL[x]}</b>
                <span className="min-w-0 flex-1 truncate text-ink-2">{staleLine(x, stale[x]!)}</span>
                {/* One document to approve again: straight to it (its parts are approved there); else the step. */}
                {stale[x]!.tasks?.length === 1 ? (
                  <Link href={`/m/coding/t/${stale[x]!.tasks![0]}`} className={BTN + ' shrink-0 !py-1 text-[12px]'}>
                    Xem
                  </Link>
                ) : (
                  <button
                    type="button"
                    className={BTN + ' shrink-0 !py-1 text-[12px]'}
                    onClick={() => {
                      setStep(x)
                      requestAnimationFrame(() => document.getElementById('step-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
                    }}
                  >
                    Xem
                  </button>
                )}
              </div>
            ))}
          {chain.filter((c) => c.kind === 'act').map((c) => <ChainAct key={`${c.taskId}-${c.what}`} item={c} />)}
        </section>
      )}
      {/* Change requests in the air: on the document steps, those touching that document; elsewhere, all of them. */}
      <ImpactScans featureId={f.id} tasks={tasks} wait={chain.find((c) => c.scanWait)?.scanWait} checked={chain.filter((c) => c.kind === 'checked')} />
      <PendingChangesBanner featureId={f.id} doc={step === 'analyze' ? { kind: 'analysis' } : step === 'spec' ? { kind: 'spec' } : step === 'tdd' ? { kind: 'tdd' } : undefined} />
      {side === 'history' && <HistoryPanel featureId={f.id} />}

      <div className="flex flex-wrap items-start gap-[18px]">
        <nav aria-label="Các bước" className="flex w-full flex-col gap-1 sm:w-[220px] sm:shrink-0">
          {order.map((x, i) => {
            const st = status[x]
            const locked = blockersOf(f.kind, x, status, reached).length > 0
            // Something inside to look at again: a changed document, a task following a change, a change request not applied.
            const crs = x === 'analyze' && changesPending > 0
            const flag =
              stale[x] || crs
                ? {
                    loud: crs || staleLabel(stale[x]?.what ?? []).loud,
                    label: crs && !stale[x] ? `${changesPending} mục thay đổi chưa áp dụng` : staleLabel(stale[x]?.what ?? []).label,
                    tip: [...(stale[x]?.what ?? []), ...(crs ? [`${changesPending} mục thay đổi yêu cầu chưa áp dụng`] : [])].join('\n'),
                  }
                : null
            return (
              <button
                key={x}
                type="button"
                aria-current={step === x ? 'step' : undefined}
                onClick={() => setStep(x)}
                className={
                  'flex items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[13px] ' +
                  (step === x ? 'bg-accent-soft font-semibold text-accent-ink' : 'text-ink-2 hover:bg-surface-2')
                }
              >
                <span
                  className={
                    'flex size-6 shrink-0 items-center justify-center rounded-full text-[11.5px] font-semibold ' +
                    (st === 'done' || st === 'approved' ? 'bg-good-soft text-good' : st === 'skipped' ? 'bg-surface-2 text-ink-3' : st === 'waiting' ? 'bg-warn-soft text-warn' : st === 'active' ? 'bg-accent-soft text-accent-ink' : 'bg-surface-2 text-ink-3')
                  }
                >
                  {st === 'done' || st === 'approved' ? '✓' : st === 'skipped' ? '–' : locked ? '🔒' : i + 1}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{STEP_LABEL[x]}</span>
                  <span className={'block text-[11px] font-normal ' + (flag ? (flag.loud ? 'text-crit' : 'text-warn') : 'text-ink-3')}>
                    {flag ? flag.label : st === 'done' ? 'xong' : st === 'approved' ? 'đã duyệt — chưa đăng' : st === 'skipped' ? 'đã bỏ qua' : st === 'waiting' ? 'chờ bạn' : st === 'active' ? 'đang làm' : locked ? 'chưa tới' : 'chưa làm'}
                  </span>
                </span>
                {flag && !flag.loud && updating.some((c) => c.step === x) ? (
                  <span aria-label={flag.label} title={flag.tip} className="size-2.5 shrink-0 animate-pulse rounded-full bg-blue" />
                ) : flag && (
                  <span aria-label={flag.label} title={flag.tip} className={'shrink-0 text-[14px] leading-none ' + (flag.loud ? 'text-crit' : 'text-warn')}>
                    ⚠
                  </span>
                )}
              </button>
            )
          })}
        </nav>

        <div id="step-panel" className="flex min-w-0 flex-[999_1_560px] scroll-mt-4 flex-col gap-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[17px] font-semibold">
              {idx + 1}. {STEP_LABEL[step]}
            </h2>
            {SKIPPABLE.includes(step) && !stepPassed(status[step]) && blockers.length === 0 && <SkipButton featureId={f.id} step={step} />}
          </div>
          <p className="-mt-2 text-[12.5px] text-ink-3">{STEP_HINT[step]}</p>

          <SyncBanner feature={f} />
          <StepAgents items={updating.filter((c) => c.step === step)} tasks={tasks} plan={step === 'jira'} />

          {status[step] === 'skipped' && (
            <SkippedBanner featureId={f.id} step={step} info={steps.skipped?.[step]} />
          )}

          {blockers.length === 0 && changedBefore.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-[9px] border border-warn/40 bg-warn-soft px-4 py-2.5 text-[13px]">
              <span>
                <b className="text-warn">⚠ Bước trước có thay đổi:</b> {changedBefore.map((b) => STEP_LABEL[b]).join(', ')} cần duyệt lại. Vẫn làm tiếp ở đây được — khi tài liệu duyệt xong, app tự gửi thay đổi cho các task bị ảnh hưởng (task code: agent kiểm tra, sửa code và case test; PR chờ tới khi task cập nhật xong).
              </span>
              {changedBefore.map((b) => (
                <button key={b} type="button" className={BTN + ' !py-1 text-[12px]'} onClick={() => setStep(b)}>
                  Xem {STEP_LABEL[b]}
                </button>
              ))}
            </div>
          )}
          {blockers.length > 0 ? (
            <div className="flex flex-col gap-2 rounded-[9px] border border-warn/40 bg-warn-soft px-4 py-3 text-[13px]">
              <span className="font-semibold">Chưa tới bước này — các bước trước chưa xong:</span>
              {blockers.map((b) => (
                <div key={b} className="flex flex-wrap items-center gap-2">
                  <span>
                    • <b>{STEP_LABEL[b]}</b> — {STEP_TODO[b]}
                  </span>
                  <button type="button" className={BTN} onClick={() => setStep(b)}>
                    Tới bước này
                  </button>
                  {SKIPPABLE.includes(b) && <SkipButton featureId={f.id} step={b} />}
                </div>
              ))}
              {/* A work brought in half-way: what already exists can be brought in before the steps before are done. */}
              {steps.inProgress && step === 'jira' && <ExistingIssues feature={f} />}
              {steps.inProgress && step === 'tasks' && <ImportBranches featureId={f.id} />}
            </div>
          ) : (
            <>
              <StepBody step={step} feature={f} tasks={tasks} steps={steps} goTo={setStep} gaps={mockupGaps} activity={mockupActivity} team={teamTasks} remock={chain.flatMap((c) => (c.kind === 'act' && c.mockupChange ? c.mockupChange.screens.map((s) => ({ repoId: c.mockupChange!.repoId, screen: s })) : []))} />
              <TeamTasks feature={f} tasks={teamTasks.filter((t) => TEAM_STEP[step]?.(t) && !settledOfLeft(t) && !(t.left && t.mode === 'analyze' && steps.approvedAnalysis))} />
            </>
          )}

          {next && stepPassed(status[step]) && (
            <div className="flex justify-end">
              <button type="button" className={BTN_PRI} onClick={() => setStep(next)}>
                Sang bước {idx + 2}: {STEP_LABEL[next]} →
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

const STEP_HINT: Record<StepId, string> = {
  describe: 'Mô tả yêu cầu, đính kèm tài liệu liên quan (link Confluence, file PDF / ảnh / md). Mọi agent của việc này đọc từ đây.',
  analyze: 'Agent đọc tài liệu + ticket + code mọi repo, viết bản phân tích và đề xuất chia task. Đọc kỹ, trả lời câu hỏi chưa rõ, rồi duyệt.',
  investigate: 'Agent đọc code (chỉ đọc) và log / bước tái hiện bạn dán để tìm nguyên nhân trước khi sửa. Bug đã rõ nguyên nhân thì bỏ qua.',
  jira: 'Agent chia việc thành task cha / subtask (ít mà đủ — làm với AI code nhanh), point và prefix theo quy tắc trong jira-logwork. Bạn xem lại và tạo ở màn Tạo hàng loạt của Task board — chưa bấm tạo thì Jira chưa có gì.',
  spec: 'Mô tả chức năng cho TỪNG app (iOS Lite, iOS Classic…), dạng User Story – Acceptance Criteria, bám UI của từng app, theo mẫu bạn chọn trong Cấu hình: agent viết → tự review → bạn duyệt mới đăng Confluence.',
  tdd: 'Mỗi repo một TDD theo mẫu của Code review: agent viết → tự review → bạn duyệt mới đăng Confluence.',
  tasks: 'Mỗi task một repo, một nhánh ctalk/task/*: agent code + test → tự review → bạn duyệt commit. Task trước merge xong mới tách task sau. Test, push, PR ở bước Testing.',
  testing: 'Case test của từng task / nhánh: Auto (agent, app chạy) và Manual (bạn test trên máy). Case auto pass thì được push và tạo PR Draft (Copilot / Code review xem code, agent sửa trước); test manual sau đó, khi mọi case — kể cả case chung với task khác — đã Pass hoặc bỏ qua có lý do thì mới chuyển PR sang Ready for review.',
  env: 'PR nhánh cha lên ctalk/develop (hotfix: staging) và theo dõi code đã lên từng môi trường.',
  release: 'Rút bài học cho các lần review sau, đánh dấu đã release, dọn worktree.',
  report: 'Mô tả hiện tượng ở bước 1, agent đọc code và viết báo cáo + khung markdown để bạn copy lên Jira.',
  answer: 'Agent đọc yêu cầu, tài liệu ở bước 1 và code (chỉ đọc): trả lời từng câu, chỗ cần hỏi lại, việc cần làm + ước lượng, và soạn tin phản hồi. Bạn tự gửi, dán phản hồi của họ vào để agent đọc tiếp, rồi quyết: làm luôn, để sau hay chỉ trả lời.',
}

const STEP_TODO: Record<StepId, string> = {
  describe: 'thêm ít nhất một tài liệu (mô tả, link Confluence hoặc file)',
  analyze: 'chạy phân tích và bấm “Duyệt bản phân tích”',
  investigate: 'chạy điều tra tới khi có báo cáo',
  spec: 'đăng mô tả chức năng của mọi app lên Confluence',
  jira: 'tạo các task / subtask trên Jira',
  tdd: 'đăng TDD của mọi repo lên Confluence',
  tasks: 'agent code xong mọi task',
  testing: 'mọi task test xong, PR đã merge vào nhánh cha',
  env: 'đưa code lên các môi trường',
  release: 'đánh dấu đã release',
  report: 'có báo cáo điều tra',
  answer: 'cho agent xem yêu cầu rồi quyết: làm luôn, để sau hay chỉ trả lời'
}

/** Master moved on past the work's branches: what the team's rules say to do (rebase / merge / wait), and a scan of what the new code means here. */
function SyncBanner({ feature: f }: { feature: FeatureInfo }) {
  const router = useRouter()
  const [rows, setRows] = useState<SyncRow[] | null>(null)
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const [checking, setChecking] = useState(false)
  // A plain request, not a server action: it takes seconds and must not hold up navigation.
  const load = useCallback(
    async (fresh = false) => {
      setChecking(true)
      try {
        const r = (await (await fetch(`/api/coding/sync?featureId=${f.id}${fresh ? '&fresh=1' : ''}`, { cache: 'no-store' })).json()) as { rows?: SyncRow[] }
        setRows(r.rows ?? [])
      } catch {
        // Offline / server restarting: no banner rather than a wrong one.
      } finally {
        setChecking(false)
      }
    },
    [f.id],
  )
  useEffect(() => {
    void load()
  }, [load])
  const todo = (rows ?? []).filter((r) => r.advice.action !== 'none')
  if (!todo.length) return null
  const repoId = (name: string) => f.repos.find((r) => r.name === name)?.repoId ?? ''
  return (
    // One line per repo; the commands open on demand.
    <section aria-label="Có code mới cần đồng bộ" className="flex flex-col gap-1 rounded-[10px] border border-warn/40 bg-warn-soft px-3.5 py-2">
      {todo.map((r) => (
        <SyncLine key={`${r.repo}-${r.branch}-${r.stale ? 'stale' : r.level}`} featureId={f.id} row={r} busy={busy} onChanged={() => void load(true)} onScan={r.level === 'parent' ? () => start(async () => { const res = await impactAction(f.id, repoId(r.repo)); if (res.taskId) router.push(`/m/coding/t/${res.taskId}`); else setMsg(res.message) }) : undefined} />
      ))}
      <div className="flex items-center gap-2 text-[11.5px] text-ink-3">
        <span className="min-w-0 flex-1 truncate" title="iOS Lite / Lite SDK: bấm «Rebase / Merge & giao agent» — app đồng bộ trong worktree riêng, agent sửa conflict, bạn duyệt push (--force-with-lease sau rebase). Repo khác (iOS Classic): bạn chạy lệnh trong repo. Sync và push xong thì app tự nhận ra (khoảng 1 phút) rồi tự quét ảnh hưởng.">
          Lite / SDK: app rebase / merge + agent sửa conflict; repo khác bạn chạy lệnh. Xong thì app tự quét ảnh hưởng.
        </span>
        <button type="button" className={BTN_GHOST + ' !py-0.5 text-[11.5px]'} disabled={checking} onClick={() => void load(true)}>
          {checking ? 'Đang kiểm tra…' : '↻ Kiểm tra lại'}
        </button>
        <Help text="Fetch lại mọi repo của việc và hỏi GitHub ngay (bỏ qua kết quả nhớ 1 phút) để xem nhánh nào còn code mới cần sync. Chỉ đọc — không rebase / merge / push gì." />
      </div>
      {msg && <span className="text-[12px] text-crit">{msg}</span>}
    </section>
  )
}

/** «Đưa worktree về bản origin»: the task branch was rebased elsewhere — the app resets its worktree after the user confirms what is dropped. */
function ResetWorktreeButton({ taskId, branch, onDone }: { taskId: number; branch: string; onDone?: () => void }) {
  const router = useRouter()
  const [preview, setPreview] = useState<ResetPreview | null>(null)
  const [err, setErr] = useState('')
  const [busy, start] = useTransition()
  const open = () =>
    start(async () => {
      setErr('')
      const r = await resetPreviewAction(taskId)
      if (!r.ok || !r.preview) return setErr(r.message)
      setPreview(r.preview)
    })
  const warnings = preview
    ? [
        preview.running ? 'Agent của task đang chạy — sẽ bị dừng, phần đang làm dở bị bỏ.' : '',
        preview.dirty.length ? `${preview.dirty.length} file chưa commit sẽ bị bỏ.` : '',
        preview.lost.length ? `${preview.lost.length} commit chỉ có ở bản cũ (origin không còn) sẽ không còn trên nhánh — cần giữ thì cherry-pick sau.` : '',
      ].filter(Boolean)
    : []
  return (
    <>
      <button type="button" className={BTN_PRI + ' shrink-0 !py-1 text-[12px]'} disabled={busy} onClick={open}>
        {busy && !preview ? 'Đang kiểm tra…' : 'Đưa về bản origin…'}
      </button>
      <Help text="App fetch rồi reset worktree của task về đúng nhánh trên origin (bản đã rebase). Mở hộp xác nhận trước: liệt kê file chưa commit và commit sẽ bị bỏ; agent đang chạy thì dừng. Không tốn chi phí agent." />
      {err && !preview && <span className="shrink-0 text-[12px] text-crit">{err}</span>}
      {preview && (
        <ConfirmDialog
          title="Đưa worktree về bản trên origin"
          intro={`Nhánh ${branch} đã được rebase ở nơi khác. App sẽ reset worktree của task về origin/${branch}; lượt sau agent đọc lịch sử mới.`}
          rows={[
            ...(preview.dirty.length ? [{ label: 'File chưa commit (bỏ)', value: preview.dirty.slice(0, 12).join(', ') + (preview.dirty.length > 12 ? '…' : ''), mono: true }] : []),
            ...(preview.lost.length ? [{ label: 'Commit chỉ ở bản cũ', value: preview.lost.join(' · ') }] : []),
          ]}
          warnings={warnings}
          notes={warnings.length ? [] : ['Worktree sạch, mọi commit đều đã có trên origin — không mất gì.']}
          error={err}
          busy={busy}
          actions={[
            {
              label: preview.running ? 'Dừng agent và đưa về' : 'Đưa về bản origin',
              primary: true,
              onClick: () =>
                start(async () => {
                  const r = await resetWorktreeAction(taskId)
                  if (!r.ok) return setErr(r.message)
                  setPreview(null)
                  onDone?.()
                  router.refresh()
                }),
            },
          ]}
          onClose={() => (setPreview(null), setErr(''))}
        />
      )}
    </>
  )
}

/** A task that covers several parts is named "A + B + C": the first part and how many more. */
const shortTitle = (title: string) => {
  const parts = title.split(' + ')
  return parts.length > 1 ? `${parts[0]} (+${parts.length - 1} phần)` : title
}

/** A branch to sync, in one line: repo, branch, what to do; the advice in the tooltip, the commands on demand. */
export function SyncLine({ row: r, busy = false, onScan, onChanged, featureId }: { row: SyncRow; busy?: boolean; onScan?: () => void; onChanged?: () => void; featureId?: number }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="flex flex-col gap-1.5 text-[13px]">
      <div className="flex items-center gap-2" title={r.advice.text}>
        <span className={'shrink-0 rounded px-1.5 py-[1px] text-[11px] font-semibold ' + (r.advice.action === 'wait' ? 'bg-surface-2 text-ink-2' : 'bg-crit-soft text-crit')}>
          {r.stale ? 'WORKTREE CŨ' : r.advice.action === 'rebase' ? 'REBASE' : r.advice.action === 'merge' ? 'MERGE' : 'CHƯA SYNC'}
        </span>
        {r.member && (
          <span className="shrink-0 rounded bg-blue-soft px-1.5 py-[1px] text-[11px] font-semibold text-blue-ink" title={`Nhánh của ${r.member} (file trạng thái của họ) — ${r.member} chạy lệnh trên máy họ`}>
            {r.member}
          </span>
        )}
        <span className="min-w-0 flex-1 truncate">
          <b>{r.repo}</b> {r.parent && <span className="text-ink-2">· {r.parent} ·</span>} <span className="font-mono text-[12px] text-ink-2">{r.branch}</span> <span className="text-ink-2">— {r.stale ? 'origin đã rebase, worktree của app còn bản cũ' : r.move ? 'cần chuyển code sang nhánh task cha' : 'có code mới cần đồng bộ'}</span>
        </span>
        {r.advice.commands && (
          <button type="button" aria-expanded={open} className={BTN + ' shrink-0 !py-1 text-[12px]'} onClick={() => setOpen(!open)}>
            {open ? 'Ẩn lệnh' : 'Lệnh'}
          </button>
        )}
        {r.stale && r.taskId && <ResetWorktreeButton taskId={r.taskId} branch={r.branch} onDone={onChanged} />}
        {featureId && r.auto && !r.stale && !r.move && <SyncStart featureId={featureId} row={r} />}
        {onScan && (
          <button type="button" className={BTN + ' shrink-0 !py-1 text-[12px]'} disabled={busy} title="Agent chỉ đọc: code mới đụng tới chỗ việc này đang làm không (trước khi sync)" onClick={onScan}>
            Quét trước
          </button>
        )}
        {onScan && <Help text="Tạo task quét ảnh hưởng và cho agent chỉ đọc so code mới của master với việc này (tốn chi phí agent), rồi mở trang task. Dùng khi muốn biết trước khi sync có đụng chỗ đang làm không." />}
      </div>
      {open && r.advice.commands && (
        <div className="flex flex-col gap-1">
          <span className="text-[12px] text-ink-2">{r.advice.text}</span>
          <div className="flex items-start gap-2">
            <pre className="min-w-0 flex-1 overflow-x-auto rounded-md bg-ground px-3 py-2 font-mono text-[12px]">{r.advice.commands}</pre>
            <CopyButton text={r.advice.commands} label="Copy lệnh" />
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * The app brings the new code in itself (iOS Lite / Lite SDK, rules §2): a sync task — rebase / merge in a worktree
 * of its own, the agent settles the conflicts, the user approves the push. A task waits for its parent.
 */
function SyncStart({ featureId, row: r }: { featureId: number; row: SyncRow }) {
  const router = useRouter()
  const [ask, setAsk] = useState(false)
  const [pause, setPause] = useState(false)
  const [err, setErr] = useState('')
  const [busy, start] = useTransition()
  if (!r.auto || !r.repoId) return null
  if (r.syncTask)
    return (
      <Link href={`/m/coding/t/${r.syncTask.taskId}`} className={BTN_PRI + ' shrink-0 !py-1 text-[12px]'}>
        Mở task đồng bộ →
      </Link>
    )
  if (r.auto.wait)
    return (
      <span className="shrink-0 text-[12px] text-ink-3" title={`Theo quy tắc: nhánh cha ${r.auto.wait} đồng bộ và push xong thì task mới rebase từ nó.`}>
        đợi nhánh cha
      </span>
    )
  const verb = r.auto.op === 'rebase' ? 'Rebase' : 'Merge'
  return (
    <>
      <button type="button" className={BTN_PRI + ' shrink-0 !py-1 text-[12px]'} onClick={() => (setErr(''), setAsk(true))}>
        {verb} & giao agent…
      </button>
      {ask && (
        <ConfirmDialog
          title={`${verb} ${r.branch}`}
          intro={r.auto.op === 'rebase' ? `App rebase ${r.branch} lên origin/${r.auto.onto} trong một worktree riêng; dừng ở commit nào conflict thì agent sửa (kiểm logic, build), app chạy tiếp tới hết.` : `App merge origin/${r.auto.onto} vào ${r.branch} trong một worktree riêng; agent sửa conflict, bạn duyệt commit merge.`}
          rows={[
            { label: 'Nhánh', value: r.branch },
            { label: 'Lấy code từ', value: `origin/${r.auto.onto}` },
            { label: 'Cách', value: r.auto.op === 'rebase' ? 'rebase (theo quy tắc §2)' : 'merge (nhánh đã từng merge vào nhánh tích hợp)' },
          ]}
          notes={[
            'Nhánh trên origin không đổi cho tới khi bạn bấm push ở trang task đồng bộ.',
            r.auto.op === 'rebase' ? 'Push bằng --force-with-lease trên bản lúc bắt đầu: ai push thêm trong lúc đó thì push bị từ chối, không đè.' : 'Push thường (không force).',
            r.level === 'task' ? 'Push xong, worktree của task tự về bản mới.' : 'Push xong, các task đang làm rebase từ nhánh cha (cũng có nút này).',
            'Mỗi bước conflict là một lượt agent — tốn chi phí.',
          ]}
          error={err}
          busy={busy}
          actions={[
            {
              label: `${verb} & giao agent`,
              busyLabel: 'Đang kiểm nhánh & tạo task…',
              primary: true,
              onClick: () =>
                start(async () => {
                  // A route, not a server action: those wait in line behind the page's polls.
                  const res = (await (await fetch('/api/coding/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ featureId, repoId: r.repoId, branch: r.branch, pause }) }))
                    .json()
                    .catch(() => ({ ok: false, message: 'Server không trả lời — thử lại.' }))) as { ok: boolean; message: string; taskId?: number }
                  if (!res.ok && !res.taskId) return setErr(res.message)
                  setAsk(false)
                  if (res.taskId) router.push(`/m/coding/t/${res.taskId}`)
                }),
            },
          ]}
          onClose={() => setAsk(false)}
        >
          {r.auto.op === 'rebase' && (
            <label className="flex items-start gap-2 text-[12.5px]">
              <input type="checkbox" className="mt-0.5" checked={pause} onChange={(e) => setPause(e.target.checked)} />
              <span>
                Dừng sau mỗi commit conflict để tôi duyệt
                <span className="block text-[11.5px] text-ink-3">Agent sửa xong một commit thì chờ bạn bấm «Duyệt & chạy tiếp» (hoặc nhắn agent sửa lại). Không chọn: app tự chạy tới hết, bạn review toàn bộ trước khi push.</span>
              </span>
            </label>
          )}
        </ConfirmDialog>
      )}
    </>
  )
}

function SkipButton({ featureId, step }: { featureId: number; step: StepId }) {
  const router = useRouter()
  const [ask, setAsk] = useState(false)
  const [reason, setReason] = useState('')
  const [err, setErr] = useState('')
  const [busy, start] = useTransition()
  return (
    <>
      <button type="button" className={BTN_GHOST + ' text-[12px]'} onClick={() => (setErr(''), setAsk(true))}>
        Bỏ qua bước {STEP_LABEL[step].toLowerCase()}…
      </button>
      <Help text="Mở hộp ghi lý do rồi đánh dấu bỏ qua bước này: lưu vào việc và ghi một file quyết định vào thư mục chung để member khác và agent biết vì sao. Các bước sau không còn bị khoá bởi bước này." />
      {ask && (
        <ConfirmDialog
          title={`Bỏ qua bước "${STEP_LABEL[step]}"`}
          intro="Ghi lý do — lưu thành một quyết định trong thư mục chung để member khác (và agent) biết vì sao bỏ qua."
          rows={[]}
          error={err}
          busy={busy}
          actions={[
            {
              label: 'Bỏ qua',
              primary: true,
              disabled: reason.trim().length < 5,
              onClick: () =>
                start(async () => {
                  const r = await skipStepAction(featureId, step, reason)
                  if (!r.ok) return setErr(r.message)
                  setAsk(false)
                  router.refresh()
                }),
            },
          ]}
          onClose={() => setAsk(false)}
        >
          <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} className={INPUT} placeholder="Vd: feature nhỏ, PO đồng ý không cần TDD" aria-label="Lý do bỏ qua" autoFocus />
        </ConfirmDialog>
      )}
    </>
  )
}

function SkippedBanner({ featureId, step, info }: { featureId: number; step: StepId; info?: { reason: string; at: string; by: string } }) {
  const router = useRouter()
  const [busy, start] = useTransition()
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-surface-2 px-3 py-2 text-[12.5px]">
      <span>
        Đã bỏ qua{info?.by ? ` bởi ${info.by}` : ''}
        {info?.reason ? `: “${info.reason}”` : ''}
      </span>
      <button type="button" className={BTN_GHOST + ' ml-auto text-[12px]'} disabled={busy} onClick={() => start(async () => { await unskipStepAction(featureId, step); router.refresh() })}>
        Làm lại bước này
      </button>
      <Help text="Bỏ đánh dấu «đã bỏ qua»: bước này lại tính là chưa làm và các bước sau chờ nó như thường. File quyết định đã ghi trong thư mục chung vẫn giữ." />
    </div>
  )
}

/** Screens of a merged mockup whose description changed since: to look at again (mock up again or not). */
type Remock = Array<{ repoId: string; screen: string }>

function StepBody({ step, feature: f, tasks, steps, goTo, gaps = [], activity = {}, team = [], remock = [] }: { step: StepId; feature: FeatureInfo; tasks: TaskView[]; steps: FeatureSteps; goTo: (s: StepId) => void; gaps?: MockupGap[]; activity?: Record<string, MockupActivity> ; team?: TeamTaskView[]; remock?: Remock }) {
  const router = useRouter()
  const unmerged = tasks.filter((t) => t.mode === 'code' && !t.uiMockup && (UNMERGED.includes(t.state) || (t.state === 'new' && t.worktree)))
  switch (step) {
    case 'describe':
      return <DescribeStep feature={f} />
    case 'analyze':
      return (
        <>
          {f.kind === 'feature' && !steps.inProgress && !tasks.some((t) => t.mode === 'analyze') && <MarkInProgress featureId={f.id} />}
          <AnalyzeStep feature={f} tasks={tasks} approved={steps.approvedAnalysis} onApproved={() => goTo(STEPS_OF[f.kind][STEPS_OF[f.kind].indexOf('analyze') + 1] ?? 'tasks')} />
        </>
      )
    case 'investigate':
    case 'report':
      return <InvestigateStep feature={f} tasks={tasks} />
    case 'answer':
      return <RequestStep feature={f} tasks={tasks} steps={steps} />
    case 'spec':
      return <SpecPanel feature={f} tasks={tasks} gaps={gaps} noMockup={steps.noMockup ?? {}} noSpec={steps.noSpec ?? {}} activity={activity} remock={remock} team={team.filter((t) => t.mode === 'doc' && t.docKind === 'spec')} />
    case 'jira':
      return (
        <>
          <ExistingIssues feature={f} />
          <JiraStep feature={f} tasks={tasks} />
        </>
      )
    case 'tdd':
      return <DocsPanel feature={f} tasks={tasks.filter((t) => t.docKind !== 'spec')} team={team.filter((t) => t.mode === 'doc' && t.docKind !== 'spec')} noTdd={steps.noTdd ?? {}} />
    case 'tasks':
      return (
        <>
          <DepsPanel featureId={f.id} stamp={tasks.map((t) => `${t.id}:${t.state}:${t.updatedAt}`).join(',')} />
          <TasksStep feature={f} tasks={tasks} unmerged={unmerged} skipped={steps.skipped ?? {}} />
        </>
      )
    case 'testing':
      return <TestingStep featureId={f.id} />
    case 'env':
      return <EnvPanel feature={f} />
    case 'release':
      return <ReleasePanel feature={f} tasks={tasks} />
  }
}

/** Which teammates' tasks each step shows. */
const TEAM_STEP: Partial<Record<StepId, (t: TeamTaskView) => boolean>> = {
  analyze: (t) => t.mode === 'analyze',
  investigate: (t) => t.mode === 'investigate',
  report: (t) => t.mode === 'investigate',
  answer: (t) => t.mode === 'investigate',
  spec: (t) => t.mode === 'doc' && t.docKind === 'spec',
  tdd: (t) => t.mode === 'doc' && t.docKind !== 'spec',
  jira: (t) => t.mode === 'plan',
  tasks: (t) => t.mode === 'code',
  release: (t) => t.mode === 'lessons',
}

/**
 * Teammates' tasks on this work, from their status files in the shared
 * folder: read only here. "Nhận làm tiếp" makes one this machine's (same
 * branch / document), e.g. when its owner is away.
 */
function TeamTasks({ feature: f, tasks }: { feature: FeatureInfo; tasks: TeamTaskView[] }) {
  const router = useRouter()
  const [busy, start] = useTransition()
  const [msg, setMsg] = useState('')
  const [ask, setAsk] = useState<TeamTaskView | null>(null)
  // Their code branches as on origin here: how far the code is, whether the parent moved on (git only, no API).
  const [git, setGit] = useState<Record<string, MateBranch>>({})
  const stamp = tasks.map((t) => `${t.branch}:${t.updatedAt}`).join(',')
  useEffect(() => {
    void mateBranchesAction(f.id).then((r) => setGit(r.branches ?? {}))
  }, [f.id, stamp])
  if (!tasks.length) return null
  const allLeft = tasks.every((t) => t.left)
  return (
    <section aria-labelledby="team-h" className={CARD + ' flex flex-col gap-2'}>
      <h3 id="team-h" className="text-[13.5px] font-semibold">
        {allLeft ? 'Việc member đã rời để lại' : 'Member khác đang làm'} · {tasks.length}
      </h3>
      <p className="text-[12px] text-ink-3">{allLeft ? 'Chưa ai làm tiếp các task này. Bấm «Nhận làm tiếp» để làm tiếp trên máy bạn.' : 'Đọc từ file trạng thái của từng member trong thư mục Drive (cập nhật khi máy họ có thay đổi). Agent, commit, push chạy trên máy người làm; câu agent của họ đang hỏi thì bạn trả lời thay được ngay ở đây.'}</p>
      {!allLeft && <MateFiles tasks={tasks} />}
      {tasks.map((t) => (
        <div key={`${t.member}-${t.id}`} className="flex flex-col gap-1 border-t border-line pt-2 text-[12.5px] first:border-t-0 first:pt-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded bg-blue-soft px-1.5 py-[1px] text-[11px] font-semibold text-blue-ink">{t.member}</span>
            <span className="min-w-0 flex-1 truncate font-medium">
              {t.jiraKey && <span className="font-mono font-normal text-ink-3">{t.jiraKey} </span>}
              {t.title}
            </span>
            {t.left ? (
              <span className="rounded bg-surface-2 px-1.5 py-[1px] text-[11px] font-semibold text-ink-2" title={`Trạng thái lúc ${t.member} rời: ${t.state}`}>
                {t.member} đã rời
              </span>
            ) : (
              <StatePill s={t.state as TaskView['state']} mode={t.mode as TaskView['mode']} docStage={mateStage(t)} who={t.member} />
            )}
            {t.updatedAt > 0 && <Ago epoch={t.updatedAt} />}
            {t.takenBy !== undefined && <span className="rounded bg-surface-2 px-1.5 py-[1px] text-[11px] text-ink-2">{t.takenBy ? `${t.takenBy} đã nhận làm tiếp` : 'bạn đã nhận làm tiếp'}</span>}
            {t.state !== 'merged' && t.takenBy === undefined && (
              <button type="button" className={BTN} disabled={busy || !t.repoId} title={t.repoId ? '' : `Máy này chưa có repo "${t.repo}"`} onClick={() => setAsk(t)}>
                Nhận làm tiếp
              </button>
            )}
            {t.state !== 'merged' && t.takenBy === undefined && <Help text="Tạo trên máy này một task cùng nhánh / tài liệu, kèm tóm tắt và trao đổi gần nhất của member đó (có hỏi xác nhận), rồi mở task. Dùng khi họ vắng; báo họ dừng agent để hai máy không cùng sửa." />}
          </div>
          <div className="truncate font-mono text-[11.5px] text-ink-3">
            {t.repo}
            {t.branch ? ` · ${t.branch}` : ''}
            {t.doc ? ` · ${t.doc}` : ''}
          </div>
          {t.mode === 'code' && t.branch && git[t.branch] && (
            <div className="flex flex-wrap items-center gap-x-2 text-[12px] text-ink-2">
              <span>
                origin: <b>{git[t.branch].commits}</b> commit so với <span className="font-mono">{t.baseRef}</span>
              </span>
              {git[t.branch].last && (
                <span className="min-w-0 truncate" title={git[t.branch].last!.subject}>
                  · commit cuối <span className="font-mono">{git[t.branch].last!.sha}</span> <Ago epoch={git[t.branch].last!.at} /> «{git[t.branch].last!.subject}»
                </span>
              )}
              {git[t.branch].behind > 0 && <span className="text-warn">· nhánh cha có {git[t.branch].behind} commit mới — {t.member} cần rebase</span>}
            </div>
          )}
          {t.summary && <div className="line-clamp-3 text-ink-2">{t.summary}</div>}
          {askOf(t) && t.takenBy === undefined && !t.left && <MateAsk featureId={f.id} task={t} />}
        </div>
      ))}
      {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
      {ask && (
        <ConfirmDialog
          title="Nhận làm tiếp task của member khác"
          rows={[
            { label: 'Của', value: ask.member },
            { label: 'Task', value: `${ask.jiraKey ? `${ask.jiraKey} ` : ''}${ask.title}` },
            { label: 'Repo', value: ask.repo },
            ...(ask.branch ? [{ label: 'Nhánh', value: ask.branch, mono: true }] : []),
            ...(ask.doc ? [{ label: 'Tài liệu', value: ask.doc, mono: true }] : []),
          ]}
          notes={[
            'Máy này tạo task cùng nhánh / tài liệu, kèm tóm tắt và trao đổi gần nhất của họ để agent đọc. Phiên Claude không chuyển máy được — agent mới bắt đầu từ code đã push / tài liệu hiện có.',
            ask.mode === 'code' ? 'Chỉ code đã push mới có ở đây — nhờ họ commit & push phần đang làm trước.' : '',
          ].filter(Boolean)}
          warnings={[`Máy ${ask.member} tự dừng agent của task này khi Drive đồng bộ (app bản cũ thì nhắn ${ask.member} dừng) — hai máy không cùng sửa một nhánh / tài liệu.`]}
          busy={busy}
          actions={[
            {
              label: 'Nhận làm tiếp',
              primary: true,
              onClick: () =>
                start(async () => {
                  const r = await takeOverAction(f.id, ask.member, ask.id)
                  setMsg(r.message)
                  setAsk(null)
                  if (r.ok && r.id) router.push(`/m/coding/t/${r.id}`)
                  else router.refresh()
                }),
            },
          ]}
          onClose={() => setAsk(null)}
        />
      )}
    </section>
  )
}

/**
 * The work's repos — parent branch and own scope of each — edited in one
 * dialog: every branch typed is checked as you type (the repo's naming rule,
 * there on origin), and saved repo by repo.
 */
function RepoSettings({ feature: f }: { feature: FeatureInfo }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className="text-[12px] text-accent-ink hover:underline" onClick={() => setOpen(true)}>
        Nhánh &amp; phạm vi…
      </button>
      <Help align="left" text="Mở hộp sửa nhánh cha và phạm vi riêng của từng repo. Chưa lưu thì chưa đổi gì." />
      {open && <RepoSettingsDialog feature={f} onClose={() => setOpen(false)} />}
    </>
  )
}

function RepoSettingsDialog({ feature: f, onClose }: { feature: FeatureInfo; onClose: () => void }) {
  const router = useRouter()
  const [rows, setRows] = useState(() => f.repos.map((r) => ({ repoId: r.repoId, name: r.name, prefix: r.prefix ?? 'ctalk/', was: r.baseRef, base: r.baseRef, scopeWas: r.scope ?? '', scope: r.scope ?? '' })))
  const [branches, setBranches] = useState<Record<string, string[] | null>>({})
  const [msg, setMsg] = useState<Record<string, string>>({})
  const [busy, start] = useTransition()
  useEffect(() => {
    for (const r of f.repos) {
      setBranches((cur) => ({ ...cur, [r.repoId]: null }))
      void branchesAction(r.repoId).then((x) => setBranches((cur) => ({ ...cur, [r.repoId]: x.branches ?? [] })))
    }
  }, [f.repos])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])
  const set = (repoId: string, patch: Partial<(typeof rows)[number]>) => setRows((cur) => cur.map((x) => (x.repoId === repoId ? { ...x, ...patch } : x)))
  const check = (x: (typeof rows)[number]) => {
    const rule = parentRule(f.kind, x.prefix)
    const list = branches[x.repoId]
    const base = f.kind === 'improve' ? 'master' : x.base.trim()
    return { rule, base, ok: rule.matches(base), loaded: list !== null && list !== undefined, exists: Boolean(list?.includes(base)) }
  }
  const changed = rows.filter((x) => x.base.trim() !== x.was || x.scope.trim() !== x.scopeWas.trim())
  const canSave = changed.length > 0 && changed.every((x) => x.base.trim() === x.was || (check(x).ok && check(x).exists))
  const save = () =>
    start(async () => {
      const out: Record<string, string> = {}
      for (const x of changed) {
        if (x.base.trim() !== x.was) out[x.repoId] = (await setRepoBaseAction(f.id, x.repoId, x.base)).message
        if (x.scope.trim() !== x.scopeWas.trim()) out[x.repoId] = [out[x.repoId], (await setRepoScopeAction(f.id, x.repoId, x.scope)).message].filter(Boolean).join(' ')
      }
      setMsg(out)
      router.refresh()
      if (Object.values(out).every((m) => !/không|Chưa|phải dạng/i.test(m))) onClose()
    })
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby="repos-h" className="flex max-h-[90vh] w-full max-w-[760px] flex-col gap-3 overflow-y-auto rounded-[12px] border border-line-strong bg-surface p-5 shadow-2xl">
        <h2 id="repos-h" className="text-[16px] font-semibold">
          Nhánh &amp; phạm vi từng repo
        </h2>
        <p className="text-[12.5px] text-ink-2">
          Nhánh cha: bạn tự tạo và push; app chỉ đọc. Đổi nhánh thì task chưa bắt đầu đi theo, task đã bắt đầu giữ nhánh cũ. Phạm vi riêng: repo chỉ làm một phần của việc — mọi agent của repo đó làm theo.
        </p>
        {rows.map((x) => {
          const c = check(x)
          const list = (branches[x.repoId] ?? []).filter((b) => f.kind === 'improve' || b.includes(`${f.kind}/`))
          return (
            <section key={x.repoId} className="flex flex-col gap-1.5 rounded-md border border-line px-3 py-2.5">
              <div className="flex items-center gap-2">
                <span className="text-[13.5px] font-semibold">{x.name}</span>
                <span className="text-[11.5px] text-ink-3">quy ước: {c.rule.hint}</span>
                <button
                  type="button"
                  className={BTN_GHOST + ' ml-auto text-[12px]'}
                  disabled={!c.loaded}
                  title="Lấy nhánh mới nhất trên origin (nhánh vừa push)"
                  onClick={() => {
                    setBranches((cur) => ({ ...cur, [x.repoId]: null }))
                    void branchesAction(x.repoId).then((r) => setBranches((cur) => ({ ...cur, [x.repoId]: r.branches ?? [] })))
                  }}
                >
                  {c.loaded ? '↻ Fetch' : 'Đang fetch…'}
                </button>
                <Help text="git fetch repo này rồi đọc lại danh sách nhánh trên origin — dùng khi vừa tạo và push nhánh cha mới. Chỉ đọc." />
              </div>
              {f.kind !== 'improve' && (
                <>
                  <input
                    value={x.base}
                    onChange={(e) => set(x.repoId, { base: e.target.value })}
                    list={`repos-br-${x.repoId}`}
                    className={INPUT + ' font-mono text-[12.5px]'}
                    aria-label={`Nhánh cha ${x.name}`}
                  />
                  <datalist id={`repos-br-${x.repoId}`}>
                    {list.map((b) => (
                      <option key={b} value={b} />
                    ))}
                  </datalist>
                  <span className="flex flex-wrap gap-3 text-[12px]">
                    <span className={c.ok ? 'text-good' : 'text-crit'}>{c.ok ? '✓ đúng quy ước' : `✗ phải dạng ${c.rule.hint}`}</span>
                    <span className={!c.loaded ? 'text-ink-3' : c.exists ? 'text-good' : 'text-crit'}>{!c.loaded ? 'đang đọc nhánh trên origin…' : c.exists ? '✓ có trên origin' : '✗ chưa có trên origin — tạo và push trước'}</span>
                    {x.base.trim() !== x.was && <span className="text-warn">đổi từ {x.was}</span>}
                  </span>
                </>
              )}
              <textarea value={x.scope} onChange={(e) => set(x.repoId, { scope: e.target.value })} rows={2} className={INPUT + ' text-[12.5px]'} placeholder={`Phạm vi riêng (trống = ${x.name} làm đủ việc)`} aria-label={`Phạm vi riêng ${x.name}`} />
              {msg[x.repoId] && <span className="text-[12px] text-ink-2">{msg[x.repoId]}</span>}
            </section>
          )
        })}
        <div className="flex justify-end gap-2">
          <button type="button" className={BTN} disabled={busy} onClick={onClose}>
            Đóng
          </button>
          <span className="inline-flex items-center gap-1.5">
            <button type="button" className={BTN_PRI} disabled={busy || !canSave} onClick={save}>
              {busy ? 'Đang lưu…' : changed.length ? `Lưu ${changed.length} repo` : 'Chưa đổi gì'}
            </button>
            <Help text="Lưu nhánh cha / phạm vi đã đổi vào việc. Nhánh cha mới phải đúng quy ước và có trên origin; task chưa bắt đầu đi theo, task đã bắt đầu giữ nhánh cũ; đổi nhánh được ghi quyết định vào thư mục chung. Phạm vi áp cho mọi agent của repo từ lượt sau." />
          </span>
        </div>
      </div>
    </div>
  )
}

/** A private work into the team's shared folder: what will be copied where, then the copy (the old folder stays). */
function ShareButton({ featureId }: { featureId: number }) {
  const router = useRouter()
  const [plan, setPlan] = useState<{ from: string; to: string; files: number; exists: boolean } | null>(null)
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const [busy, start] = useTransition()
  return (
    <>
      <span className="inline-flex items-center gap-1.5">
      <button
        type="button"
        className={BTN_LG}
        disabled={busy}
        title="Chép thư mục của việc lên thư mục chung trên Drive để member khác tham gia"
        onClick={() =>
          start(async () => {
            const r = await sharePlanAction(featureId)
            if (r.plan) setPlan(r.plan)
            else setMsg(r.message)
          })
        }
      >
        Chia sẻ với team…
      </button>
      <Help text="Xem trước rồi (sau khi xác nhận) chép cả thư mục của việc sang thư mục chung trên Drive và chuyển việc sang đó để member khác tham gia. Thư mục cũ giữ nguyên trên máy; không chạy được khi agent của việc đang chạy." />
      </span>
      {msg && <span className="self-center text-[12px] text-ink-2">{msg}</span>}
      {plan && (
        <ConfirmDialog
          title="Chia sẻ việc với team"
          rows={[
            { label: 'Từ (máy này)', value: plan.from, mono: true },
            { label: 'Sang (thư mục chung)', value: plan.to, mono: true },
            { label: 'Số file', value: String(plan.files) },
          ]}
          notes={['App chép cả thư mục (tài liệu, ảnh, thay đổi yêu cầu, quyết định, trạng thái), kiểm tra đủ file rồi mới chuyển việc sang thư mục mới. Thư mục cũ giữ nguyên trên máy — xoá tay khi đã kiểm tra.', 'Member khác tham gia bằng “+ Việc mới → Tham gia từ thư mục Drive”.']}
          warnings={[plan.exists ? 'Thư mục chung đã có thư mục cùng tên — không chép đè. Đổi tên hoặc tham gia thư mục đó.' : 'Ai có quyền vào thư mục chung (Shared drive của team) sẽ thấy toàn bộ nội dung của việc này.']}
          error={err}
          busy={busy}
          actions={[
            {
              label: 'Chép & chia sẻ',
              primary: true,
              disabled: plan.exists,
              onClick: () =>
                start(async () => {
                  const r = await shareFeatureAction(featureId)
                  if (!r.ok) return setErr(r.message)
                  setPlan(null)
                  setMsg(r.message)
                  router.refresh()
                }),
            },
          ]}
          onClose={() => setPlan(null)}
        />
      )}
    </>
  )
}

/** Before the first analysis: say the work is already part-way, so the analysis reads what is done. */
function MarkInProgress({ featureId }: { featureId: number }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [busy, start] = useTransition()
  if (!open)
    return (
      <span className="inline-flex items-center gap-1.5 self-start">
        <button type="button" className="self-start text-[12.5px] text-accent-ink hover:underline" onClick={() => setOpen(true)}>
          Việc này đã làm dở (có tài liệu, đã code một phần)? Đánh dấu để phân tích theo hiện trạng…
        </button>
        <Help align="left" text="Mở ô ghi hiện trạng để đánh dấu việc đang làm dở. Chưa lưu thì chưa đổi gì." />
      </span>
    )
  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-line px-3 py-2 text-[12.5px]">
      <span className="font-medium">Việc đang làm dở — phân tích lập bảng Đã làm / Đang làm / Chưa làm từng repo, chỉ đề xuất task cho phần còn lại</span>
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} className={INPUT + ' text-[12.5px]'} placeholder="Hiện trạng (tuỳ chọn): Lite xong A, B; đang làm C ở nhánh ctalk/task/VT-123; Classic chưa làm…" />
      <span className="flex gap-2">
        <span className="inline-flex items-center gap-1.5">
          <button type="button" className={BTN_PRI} disabled={busy} onClick={() => start(async () => { await setInProgressAction(featureId, true, text); router.refresh() })}>
            Đánh dấu đang làm dở
          </button>
          <Help align="left" text="Lưu vào việc: đang làm dở, kèm ghi chú hiện trạng. Lượt phân tích sau đọc code để lập bảng Đã làm / Đang làm / Chưa làm từng repo và chỉ đề xuất task cho phần còn lại." />
        </span>
        <button type="button" className={BTN_GHOST} onClick={() => setOpen(false)}>
          Huỷ
        </button>
      </span>
    </div>
  )
}

/** "Đang làm dở": brought in half-way — the analysis reads the code for what is done; the note says where things stand. */
function InProgressChip({ featureId, note }: { featureId: number; note: string }) {
  const router = useRouter()
  const [edit, setEdit] = useState(false)
  const [text, setText] = useState(note)
  const [busy, start] = useTransition()
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <button type="button" className="rounded bg-blue-soft px-1.5 py-[1px] text-[11.5px] font-semibold text-blue-ink" title={note || 'Việc đưa vào giữa chừng: phân tích theo hiện trạng code'} onClick={() => setEdit(!edit)}>
        Đang làm dở
      </button>
      {edit && (
        <span className="flex w-full min-w-[420px] flex-col gap-1">
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} autoFocus className={INPUT + ' text-[12.5px]'} placeholder="Hiện trạng: đã xong gì, đang làm gì ở nhánh nào, app nào chưa làm…" />
          <span className="flex gap-2">
            <span className="inline-flex items-center gap-1.5">
              <button type="button" className={BTN_PRI} disabled={busy} onClick={() => start(async () => { await setInProgressAction(featureId, true, text); setEdit(false); router.refresh() })}>
                Lưu
              </button>
              <Help align="left" text="Lưu ghi chú hiện trạng mới vào việc — lượt phân tích sau đọc theo ghi chú này." />
            </span>
            <span className="inline-flex items-center gap-1.5">
              <button type="button" className={BTN_GHOST} disabled={busy} onClick={() => start(async () => { await setInProgressAction(featureId, false); setEdit(false); router.refresh() })}>
                Bỏ đánh dấu
              </button>
              <Help align="left" text="Bỏ trạng thái «đang làm dở» (xoá cả ghi chú): lượt phân tích sau coi như việc làm từ đầu." />
            </span>
          </span>
        </span>
      )}
    </span>
  )
}

/**
 * Task branches made before the work came into the module: found on origin
 * (merged into the parent branch, or split from it and still open), picked,
 * and added as tasks — merged ones count as done, open ones are carried on.
 */
function ImportBranches({ featureId }: { featureId: number }) {
  const router = useRouter()
  const [rows, setRows] = useState<ExistingBranch[] | null>(null)
  const [pick, setPick] = useState<Set<string>>(new Set())
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const id = (r: ExistingBranch) => `${r.repoId} ${r.branch}`
  if (rows === null)
    return (
      <span className="inline-flex items-center gap-1.5 self-start">
      <button
        type="button"
        className={BTN + ' self-start'}
        disabled={busy}
        title="Việc đã code một phần trước khi vào module: tìm các nhánh ctalk/task/* của nhánh feature trên origin để nhập thành task"
        onClick={() =>
          start(async () => {
            const r = await existingBranchesAction(featureId)
            setRows(r.rows ?? [])
            setPick(new Set((r.rows ?? []).filter((x) => !x.foreign).map(id)))
            setMsg(r.ok ? '' : r.message)
          })
        }
      >
        {busy ? 'Đang tìm nhánh trên origin…' : 'Nhập các nhánh task đã có…'}
      </button>
      <Help text="Fetch các repo rồi liệt kê nhánh task trên origin thuộc nhánh cha mà việc chưa có task (kèm đã merge hay chưa). Chỉ đọc — chọn nhánh rồi bấm Nhập mới tạo task." />
      </span>
    )
  return (
    <section aria-labelledby="imp-br-h" className={CARD + ' order-last flex w-full flex-col gap-2'}>
      <div className="flex items-center gap-2">
        <h3 id="imp-br-h" className="text-[13.5px] font-semibold">
          Nhánh task đã có trên origin
        </h3>
        <button type="button" className={BTN_GHOST + ' ml-auto text-[12px]'} onClick={() => setRows(null)}>
          Đóng
        </button>
      </div>
      {!rows.length ? (
        <span className="text-[12.5px] text-ink-3">Không thấy nhánh ctalk/task/* nào thuộc nhánh feature (hoặc đã nhập hết). Nhánh đã xoá sau khi merge thì không còn trên origin.</span>
      ) : (
        <>
          <p className="text-[12px] text-ink-3">Đã merge vào nhánh feature → task “đã merge” (tính vào tiến độ). Chưa merge → task để làm tiếp: agent bắt đầu từ code đã push, PR (nếu có) đọc như mọi task.</p>
          {rows.map((r) => (
            <label key={id(r)} className={'flex items-start gap-2 border-t border-line pt-1.5 text-[12.5px] first-of-type:border-t-0 ' + (r.foreign ? 'opacity-60' : '')}>
              <input
                type="checkbox"
                className="mt-[3px]"
                checked={pick.has(id(r))}
                disabled={r.foreign}
                onChange={() =>
                  setPick((cur) => {
                    const n = new Set(cur)
                    if (n.has(id(r))) n.delete(id(r))
                    else n.add(id(r))
                    return n
                  })
                }
              />
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className={'rounded px-1.5 py-[1px] text-[11px] font-semibold ' + (r.merged ? 'bg-good-soft text-good' : 'bg-warn-soft text-warn')}>{r.merged ? 'Đã merge' : `Chưa merge · +${r.ahead} commit`}</span>
                  <span className="font-mono text-[12px]">{r.branch}</span>
                  <span className="text-ink-3">· {r.repo} · {r.date}</span>
                </span>
                <span className="block truncate text-ink-2">{r.subject}</span>
                {r.foreign && <span className="text-[11.5px] text-crit">Tên nhánh không theo quy tắc ctalk/task/&lt;MÃ&gt; — module không commit / push được, không nhập.</span>}
              </span>
            </label>
          ))}
          <div className="flex items-center gap-2">
            <button
              type="button"
              className={BTN_PRI}
              disabled={busy || !pick.size}
              onClick={() =>
                start(async () => {
                  const res = await importBranchesAction(
                    featureId,
                    rows.filter((r) => pick.has(id(r))).map((r) => ({ repoId: r.repoId, branch: r.branch })),
                  )
                  setMsg(res.message)
                  if (res.ok) {
                    setRows(null)
                    router.refresh()
                  }
                })
              }
            >
              Nhập {pick.size} nhánh
            </button>
            <Help align="left" text="Tạo task code cho các nhánh đã chọn (trong DB của app): nhánh đã merge thành task «đã merge» (tính vào tiến độ), nhánh chưa merge thành task để làm tiếp từ code đã push, PR (nếu có) được đọc như mọi task. Không đụng git." />
            {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
          </div>
        </>
      )}
    </section>
  )
}

/**
 * Jira issues already under the work's ticket (made before it came into the
 * module): their status, whether a code task carries them, a code task from
 * one — and, when they already cover the work, skipping the breakdown.
 */
function ExistingIssues({ feature: f }: { feature: FeatureInfo }) {
  const router = useRouter()
  const [list, setList] = useState<ExistingIssue[] | null>(null)
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  if (list === null)
    return (
      <span className="inline-flex items-center gap-1.5 self-start">
      <button
        type="button"
        className={BTN + ' self-start'}
        disabled={busy}
        onClick={() =>
          start(async () => {
            const r = await existingIssuesAction(f.id)
            setList(r.issues ?? [])
            setMsg(r.ok ? '' : r.message)
          })
        }
      >
        {busy ? 'Đang đọc Jira…' : `Task / subtask đã có dưới ${f.jiraKey}…`}
      </button>
      <Help align="left" text={`Đọc từ Jira các task / subtask đã có dưới ${f.jiraKey} (trạng thái, point, người làm, đã có task code chưa). Chỉ đọc — dùng khi việc đã được chia trên Jira trước khi vào module.`} />
      </span>
    )
  const open = list.filter((i) => !/done|closed|resolved|xong|hoàn thành/i.test(i.status))
  return (
    <section aria-labelledby="ex-iss-h" className={CARD + ' flex flex-col gap-2'}>
      <div className="flex items-center gap-2">
        <h3 id="ex-iss-h" className="text-[13.5px] font-semibold">
          Đã có trên Jira dưới {f.jiraKey} · {list.length}
        </h3>
        <button type="button" className={BTN_GHOST + ' ml-auto text-[12px]'} onClick={() => setList(null)}>
          Đóng
        </button>
      </div>
      {msg && <span className="text-[12px] text-crit">{msg}</span>}
      {!list.length ? (
        <span className="text-[12.5px] text-ink-3">Chưa có task / subtask nào dưới {f.jiraKey}.</span>
      ) : (
        <>
          {list.map((i) => (
            <div key={i.key} className={'flex flex-wrap items-center gap-2 border-t border-line pt-1.5 text-[12.5px] first-of-type:border-t-0 ' + (i.parentKey && i.parentKey !== f.jiraKey ? 'pl-5' : '')}>
              <span className="font-mono text-ink-3">{i.key}</span>
              <span className="min-w-0 flex-1 truncate">{i.summary}</span>
              <span className="text-[11.5px] text-ink-3">
                {i.type} · {i.status}
                {i.points != null ? ` · ${i.points} pt` : ''}
                {i.assignee ? ` · ${i.assignee}` : ''}
              </span>
              {i.taskId ? (
                <Link href={`/m/coding/t/${i.taskId}`} className={BTN_GHOST + ' text-[12px]'}>
                  Task code ↗
                </Link>
              ) : (
                <a href={`/m/coding/${f.id}?${new URLSearchParams({ step: 'tasks', add: '1', key: i.key, title: i.summary, note: '' })}`} className={BTN + ' text-[12px]'}>
                  Tạo task code
                </a>
              )}
              {!i.taskId && <Help text="Sang bước Task với form task mới điền sẵn mã và tên issue này. Chưa lưu gì cho tới khi bạn xác nhận trong form." />}
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-2 border-t border-line pt-2 text-[12px] text-ink-2">
            <span className="min-w-0 flex-1">{open.length} chưa xong. Đã đủ cho phần còn lại thì khỏi chia task mới — bỏ qua bước này (ghi lại quyết định).</span>
            <button
              type="button"
              className={BTN}
              disabled={busy}
              onClick={() =>
                start(async () => {
                  const r = await skipStepAction(f.id, 'jira', `Dùng task / subtask Jira đã có dưới ${f.jiraKey}: ${list.map((i) => i.key).join(', ')}`)
                  setMsg(r.message)
                  if (r.ok) router.refresh()
                })
              }
            >
              Dùng các task đã có, bỏ qua chia task
            </button>
            <Help text="Đánh dấu bỏ qua bước Chia task Jira, lý do ghi sẵn là dùng các issue đã có (liệt kê mã), lưu thành quyết định trong thư mục chung. Không tạo / sửa gì trên Jira." />
          </div>
        </>
      )}
    </section>
  )
}

/** The repo a task is in, as a chip: one colour per repo of the work (order in its repo list), so rows read at a glance. */
const REPO_TONES = ['bg-accent-soft text-accent-ink', 'bg-blue-soft text-blue-ink', 'bg-warn-soft text-warn', 'bg-good-soft text-good', 'bg-surface-2 text-ink-2']
function RepoChip({ name, index }: { name: string; index: number }) {
  if (!name) return null
  return <span className={'mr-1.5 inline-block rounded px-1.5 align-[1px] text-[11px] font-semibold ' + REPO_TONES[Math.max(0, index) % REPO_TONES.length]}>{name}</span>
}

function TaskTable({ feature: f, tasks: all }: { feature: FeatureInfo; tasks: TaskView[] }) {
  // Code tasks and UI mockups apart (a work with redone mockups grows a long list): one tab each, when both exist.
  const mocks = all.filter((t) => t.uiMockup)
  const codes = all.filter((t) => !t.uiMockup)
  const split = mocks.length > 0 && codes.length > 0
  const [view, setView] = useState<'code' | 'mockup' | 'all'>('code')
  // Open PRs and the Code review module: not reviewed there yet / points still open — flagged on the row.
  const [flags, setFlags] = useState<Record<number, { text: string; tone: 'warn' | 'run' | 'good' }>>({})
  const prKey = all.filter((t) => t.state === 'pr').map((t) => `${t.id}:${t.updatedAt}`).join(',')
  useEffect(() => {
    if (!prKey) return
    void prReviewFlagsAction(f.id).then(setFlags)
  }, [f.id, prKey])
  // Review questions of a task's agent: they wait on the user even while it works on something else.
  const [asks, setAsks] = useState<Record<number, number>>({})
  const askKey = all.filter((t) => t.mode === 'code').map((t) => `${t.id}:${t.state}:${t.updatedAt}`).join(',')
  useEffect(() => {
    if (askKey) void openAsksAction(f.id).then(setAsks)
  }, [f.id, askKey])
  const tasks = !split || view === 'all' ? all : view === 'mockup' ? mocks : codes
  // One branch per parent task: rows grouped under their parent task (its branches), then the repos' shared branch.
  const parents = f.split?.parents ?? []
  const groups: Array<{ key: string; head: React.ReactNode; tasks: TaskView[] }> = !parents.length
    ? [{ key: '', head: null, tasks }]
    : [
        ...parents.map((p) => ({
          key: p.key,
          head: (
            <span className="min-w-0 truncate" title={Object.entries(p.branches).map(([id, b]) => `${f.repos.find((r) => r.repoId === id)?.name ?? id}: ${b}`).join('\n')}>
              <span className="mr-1 rounded bg-accent-soft px-1.5 text-[11px] font-medium text-accent-ink">{p.kind}</span>
              <b className="font-mono">{p.key}</b> {p.title} · <span className="font-mono text-ink-3">{[...new Set(Object.values(p.branches))].join(', ')}</span>
            </span>
          ),
          tasks: tasks.filter((t) => parentOfBranch(f.split, t.repoId, t.baseRef)?.key === p.key),
        })),
        { key: '~shared', head: <span className="text-ink-2">Nhánh chung · <span className="font-mono text-ink-3">{[...new Set(f.repos.map((r) => r.baseRef))].join(', ')}</span></span>, tasks: tasks.filter((t) => !parentOfBranch(f.split, t.repoId, t.baseRef)) },
      ].filter((g) => g.tasks.length || g.key !== '~shared')
  // «Open in» buttons per row: the editor found on this Mac, and which tasks are Xcode projects (local files only).
  const [openers, setOpeners] = useState<Openers>(NO_OPENERS)
  const withTree = all.filter((t) => t.worktree).map((t) => t.id).join(',')
  // Commits on a task branch made outside the module (by hand, another machine): local git only, no fetch.
  const [outside, setOutside] = useState<Record<number, number>>({})
  useEffect(() => {
    if (!withTree) return
    const ids = withTree.split(',').map(Number)
    void openersAction(ids).then(setOpeners)
    void outsideFlagsAction(ids).then(setOutside)
  }, [withTree])
  const tab = (id: typeof view, label: string, list: TaskView[]) => {
    const wait = list.filter((t) => waitsOnUser(t) || asks[t.id]).length
    return (
      <button key={id} type="button" role="tab" aria-selected={view === id} onClick={() => setView(id)} className={'flex items-center gap-1.5 border-b-2 px-3 py-2 text-[12.5px] font-medium ' + (view === id ? 'border-accent text-ink' : 'border-transparent text-ink-3 hover:text-ink')}>
        {label} <span className="text-ink-3">{list.length}</span>
        {wait > 0 && <span className="rounded-full bg-warn-soft px-1.5 text-[11px] text-warn">{wait} chờ bạn</span>}
      </button>
    )
  }
  return (
    <section aria-label="Task" className="overflow-x-auto rounded-[9px] border border-line bg-surface">
      {split && (
        <div role="tablist" aria-label="Loại task" className="flex gap-1 border-b border-line px-2">
          {tab('code', 'Task code', codes)}
          {tab('mockup', 'UI mockup', mocks)}
          {tab('all', 'Tất cả', all)}
        </div>
      )}
      {tasks.length === 0 ? (
        <div className="p-5 text-[13px] text-ink-2">{f.kind === 'investigate' ? 'Chưa có lượt điều tra.' : 'Chưa có task.'}</div>
      ) : (
        <div className="min-w-[720px]">
          <div className="grid grid-cols-[minmax(260px,1fr)_150px_170px_210px] gap-3.5 border-b border-line px-4 py-2 text-[11.5px] text-ink-3">
            <span>Task · nhánh</span>
            <span>Trạng thái</span>
            <span>Kiểm tra</span>
            <span />
          </div>
          {groups.map((g) => [
            g.head && (
              <div key={`g:${g.key}`} className="flex flex-wrap items-center gap-2 border-t border-line bg-surface-2 px-4 py-1.5 text-[12px] first:border-t-0">
                {g.head}
                <span className="ml-auto text-ink-3">
                  {g.tasks.length} task{g.tasks.some((t) => t.state === 'merged') ? ` · ${g.tasks.filter((t) => t.state === 'merged').length} đã merge` : ''}
                </span>
              </div>
            ),
            ...g.tasks.map((t) => (
            <div key={t.id} className="grid grid-cols-[minmax(260px,1fr)_150px_170px_210px] items-center gap-3.5 border-t border-line px-4 py-3 first:border-t-0">
              <div className="min-w-0">
                {/* Title first (up to two lines), then keys · repo · branch in small: the title is what a row is read by. */}
                <Link href={`/m/coding/t/${t.id}`} className="line-clamp-2 text-[13.5px] font-medium leading-snug hover:text-accent-ink" title={t.uiMockup ? mockupTitle(t, all, f.repos.find((r) => r.repoId === t.repoId)?.name ?? '') : t.title}>
                  <RepoChip name={f.repos.find((r) => r.repoId === t.repoId)?.name ?? ''} index={f.repos.findIndex((r) => r.repoId === t.repoId)} />
                  {t.bug && <span className="mr-1 rounded bg-crit-soft px-1.5 text-[11px] font-medium text-crit">Bug QA</span>}
                  {t.uiMockup && <span className="mr-1 rounded bg-blue-soft px-1.5 text-[11px] font-medium text-blue-ink">UI mockup</span>}
                  {t.uiMockup ? mockupTitle(t, all, f.repos.find((r) => r.repoId === t.repoId)?.name ?? '') : t.title}
                </Link>
                <div className="mt-0.5 truncate font-mono text-[11.5px] text-ink-3" title={`${t.keys.join(', ') || t.jiraKey}\n${t.branch}`}>
                  {t.keys.join(', ') || t.jiraKey}
                  {t.mode === 'investigate' ? ' · chỉ đọc' : ` · ${t.branch}`}
                </div>
                {t.state !== 'merged' && t.waitFor.length > 0 && (
                  <div className="truncate text-[11.5px] text-ink-3">
                    đợi{' '}
                    {t.waitFor.map((k) => {
                      const done = all.find((x) => x.keys.includes(k))?.state === 'merged'
                      return (
                        <span key={k} className={'mr-1 font-mono ' + (done ? 'text-good' : 'text-warn')}>
                          {k}
                          {done ? ' ✓' : ''}
                        </span>
                      )
                    })}
                  </div>
                )}
              </div>
              <span className="justify-self-start">
                <StatePill s={t.state} mode={t.mode} blocked={t.result?.status === 'blocked'} docStage={t.docStage} docReview={t.docReview} mockup={t.uiMockup} cases={!!t.casesPrev} />
                <HoldChip task={t} />
              </span>
              <span className="flex flex-col text-[12px] text-ink-2">
                <span>{[t.result?.tests && `test ${t.result.tests.passed}/${t.result.tests.passed + t.result.tests.failed}`, t.costUsd && `$${t.costUsd.toFixed(2)}`].filter(Boolean).join(' · ') || '—'}</span>
                {asks[t.id] > 0 && <span className="font-medium text-warn">❓ {asks[t.id]} câu hỏi chờ bạn</span>}
                {flags[t.id] && <span className={flags[t.id].tone === 'warn' ? 'text-warn' : flags[t.id].tone === 'run' ? 'text-accent-ink' : 'text-good'}>{flags[t.id].text}</span>}
                {outside[t.id] > 0 && (
                  <span className="text-warn" title="Có commit trên nhánh làm ngoài module Coding (commit tay, push từ máy khác) — mở task để xem và ghi nhận.">
                    ⚠ {outside[t.id]} thay đổi ngoài module
                  </span>
                )}
              </span>
              <span className="flex items-center justify-end gap-1.5">
                {t.worktree && <OpenButtons taskId={t.id} openers={openers} single className={BTN + ' !px-2.5 text-[12px] whitespace-nowrap'} />}
                <Link href={`/m/coding/t/${t.id}${asks[t.id] ? '?tab=review' : ''}`} className={(waitsOnUser(t) || asks[t.id] ? BTN_PRI : BTN) + ' min-w-[92px] whitespace-nowrap text-center'}>
                  {t.state === 'question' || asks[t.id] ? 'Trả lời' : t.state === 'ready' ? 'Xem & duyệt' : t.state === 'running' || t.state === 'reviewing' ? 'Xem trực tiếp' : 'Mở'}
                </Link>
              </span>
            </div>
            )),
          ])}
        </div>
      )}
    </section>
  )
}

function DescribeStep({ feature: f }: { feature: FeatureInfo }) {
  const router = useRouter()
  const [files, setFiles] = useState<Array<{ rel: string; size: number; mtime: number }> | null>(null)
  const [uploading, setUploading] = useState(false)
  const [msg, setMsg] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const load = useCallback(async () => {
    const r = await refsAction(f.id)
    setFiles(r.files ?? [])
  }, [f.id])
  useEffect(() => {
    void load()
  }, [load, f.refs])
  const upload = async (list: FileList | File[]) => {
    const arr = Array.from(list)
    if (!arr.length) return
    setUploading(true)
    const form = new FormData()
    form.set('featureId', String(f.id))
    for (const x of arr) form.append('files', x)
    const r = (await fetch('/api/coding/upload', { method: 'POST', body: form }).then((x) => x.json()).catch(() => ({ ok: false, message: 'Không gửi được file.' }))) as { ok: boolean; message: string }
    setUploading(false)
    setMsg(r.message)
    if (r.ok) {
      await load()
      router.refresh()
    }
  }
  return (
    <>
      <SourcesPanel feature={f} />
      <section
        aria-labelledby="att-h"
        className={CARD + ' flex flex-col gap-2.5'}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          void upload(e.dataTransfer.files)
        }}
      >
        <h3 id="att-h" className="text-[14px] font-semibold">
          File đính kèm
        </h3>
        <div className="flex flex-col items-center gap-2 rounded-md border border-dashed border-line-strong px-4 py-5 text-[12.5px] text-ink-2">
          <span className="text-center">Kéo thả file vào đây — {REF_FORMATS} (tối đa 25 MB mỗi file)</span>
          <span className="inline-flex items-center gap-1.5">
            <button type="button" className={BTN} disabled={uploading} onClick={() => input.current?.click()}>
              {uploading ? 'Đang lưu…' : 'Chọn file'}
            </button>
            <Help align="left" text="Chọn file để lưu ngay vào docs/refs/ trong thư mục của việc — mọi agent của việc này đọc từ lượt sau. File Word / Excel / PowerPoint được app tạo thêm bản text (cùng tên + .txt) để agent đọc." />
          </span>
          <input ref={input} type="file" multiple accept={REF_ACCEPT} className="hidden" onChange={(e) => e.target.files && void upload(e.target.files)} />
        </div>
        {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
        <div className="flex flex-col gap-1">
          <span className="font-mono text-[10.5px] uppercase tracking-[0.09em] text-ink-3">Đã có trong docs/refs/ · {files?.filter((x) => !isRefTextCopy(x.rel)).length ?? 0}</span>
          {files === null ? (
            <span className="text-[12.5px] text-ink-3">Đang đọc…</span>
          ) : files.length === 0 ? (
            <span className="text-[12.5px] text-ink-3">Chưa có tài liệu nào.</span>
          ) : (
            files
              .filter((x) => !isRefTextCopy(x.rel))
              .map((x) => (
              <span key={x.rel} className="flex items-center gap-2 text-[12.5px]">
                <span className="min-w-0 flex-1 truncate font-mono text-[12px]">{x.rel.slice(10)}</span>
                {files.some((c) => c.rel === `${x.rel}.txt` && isRefTextCopy(c.rel)) && <span className="shrink-0 rounded bg-good-soft px-1.5 text-[11px] text-good" title="App đã tạo bản text (cùng tên + .txt) để agent đọc">có bản text</span>}
                <span className="text-[11.5px] text-ink-3">{x.size > 1024 * 1024 ? `${(x.size / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(x.size / 1024))} KB`}</span>
              </span>
            ))
          )}
        </div>
      </section>
      <ContextPanel featureId={f.id} folder={f.folder} />
    </>
  )
}

function AnalyzeStep({ feature: f, tasks, approved, onApproved }: { feature: FeatureInfo; tasks: TaskView[]; approved?: { at: string; by: string }; onApproved: () => void }) {
  const router = useRouter()
  const [busy, start] = useTransition()
  const [msg, setMsg] = useState('')
  const a = tasks.find((t) => t.mode === 'analyze')
  const [left, setLeft] = useState<number | null>(null)
  const agentBusy = a?.state === 'running'
  // Parts approved / reopened here: the steps (and the "duyệt lại" warning) are worked out on the server — read them again.
  const seenLeft = useRef<number | null>(null)
  useEffect(() => {
    if (left === null) return
    if (seenLeft.current !== null && seenLeft.current !== left) router.refresh()
    seenLeft.current = left
  }, [left, router])
  // Follow the agent while it rewrites a part (the task list comes from the server).
  usePoll(agentBusy, 6000)
  const run = () =>
    start(async () => {
      const r = await analyzeAction(f.id)
      setMsg(r.ok ? '' : r.message)
      router.refresh()
    })
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {!a ? (
          <span className="inline-flex items-center gap-1.5">
            <button type="button" className={BTN_PRI} disabled={busy || f.refs === 0} onClick={run}>
              Cho agent phân tích
            </button>
            <Help align="left" text="Tạo task phân tích và chạy agent (tốn chi phí): đọc docs/refs/, ticket và code mọi repo (chỉ đọc), viết bản phân tích + đề xuất chia task. Cần ít nhất một tài liệu ở bước 1." />
          </span>
        ) : (
          <>
            <Link href={`/m/coding/t/${a.id}`} className={BTN}>
              {a.state === 'running' ? 'Xem agent đang phân tích' : 'Mở trang phân tích (trao đổi với agent)'}
            </Link>
            {a.state !== 'running' && (
              <>
                <button type="button" className={BTN} disabled={busy} onClick={run} title="Đọc lại docs/refs/ (có thể có thông tin mới) và viết lại cả bản phân tích — phần nào chữ không đổi vẫn giữ trạng thái duyệt">
                  Phân tích lại
                </button>
                <Help text="Chạy lại agent phân tích (tốn chi phí): đọc lại docs/refs/ và các repo, viết lại cả bản phân tích và đề xuất task. Phần nào chữ không đổi vẫn giữ trạng thái duyệt. Dùng khi có tài liệu / thông tin mới." />
              </>
            )}
            {a.state === 'reported' &&
              (approved ? (
                <span className={'text-[12.5px] ' + (left ? 'text-warn' : 'text-good')}>
                  ✓ Đã duyệt{approved.by ? ` bởi ${approved.by}` : ''}
                  {left ? ` — sau đó ${left} phần đã đổi / chưa duyệt lại` : ''}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  className={BTN_PRI}
                  disabled={busy || left !== 0}
                  title={left ? `Còn ${left} phần chưa duyệt` : ''}
                  onClick={() =>
                    start(async () => {
                      const r = await approveAnalysisAction(f.id)
                      setMsg(r.message)
                      if (r.ok) {
                        router.refresh()
                        onApproved()
                      }
                    })
                  }
                >
                  {left ? `Duyệt bản phân tích (còn ${left} phần)` : 'Duyệt bản phân tích'}
                </button>
                <Help text="Ghi nhận bạn đã duyệt bản phân tích (lưu vào việc + file quyết định trong thư mục chung) rồi sang bước sau — TDD và chia task làm theo bản này. Chỉ bấm được khi mọi phần đã duyệt." />
                </span>
              ))}
            <StatePill s={a.state} mode={a.mode} blocked={a.result?.status === 'blocked'} />
          </>
        )}
        {f.refs === 0 && !a && <span className="text-[12px] text-warn">Chưa có tài liệu — thêm ở bước 1 trước.</span>}
        {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
      </div>
      {a?.state === 'question' && a.result?.question && (
        <div className="rounded-md border border-warn/40 bg-warn-soft px-3 py-2 text-[12.5px]">
          Agent hỏi: {a.result.question} —{' '}
          <Link href={`/m/coding/t/${a.id}`} className="font-semibold underline">
            trả lời
          </Link>{' '}
          hoặc bổ sung ở bước 1 rồi phân tích lại.
        </div>
      )}
      {a?.result && <AnalysisCard result={a.result} feature={{ id: f.id, repos: f.repos }} body={<DocSections target={{ kind: 'analysis', featureId: f.id }} agentBusy={agentBusy} onChange={setLeft} onAgentDone={() => router.refresh()} talkAt={a ? `/m/coding/t/${a.id}` : undefined} />} />}
    </>
  )
}

function InvestigateStep({ feature: f, tasks }: { feature: FeatureInfo; tasks: TaskView[] }) {
  const router = useRouter()
  const [note, setNote] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const list = tasks.filter((t) => t.mode === 'investigate')
  const latest = [...list].reverse().find((t) => t.state === 'reported')
  return (
    <>
      <section className={CARD + ' flex flex-col gap-2'}>
        <label className="flex flex-col gap-1">
          <span className="text-[12.5px] font-medium">{list.length ? 'Điều tra thêm' : 'Điều tra'} — hiện tượng, log, bước tái hiện, thiết bị / phiên bản (tài liệu ở bước 1 agent cũng đọc)</span>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={5} className={INPUT} placeholder="Dán log crash, mô tả QC, bước tái hiện…" />
        </label>
        <div className="flex items-center gap-2">
          <button
            type="button"
            className={BTN_PRI}
            disabled={busy}
            onClick={() =>
              start(async () => {
                const r = f.kind === 'investigate' ? await addTaskAction({ featureId: f.id, repoId: f.repos[0]?.repoId ?? '', key: f.jiraKey, title: 'Điều tra', note, branch: '' }).then(async (x) => (x.id ? { ...(await talkAction(x.id, '')), taskId: x.id } : x)) : await investigateTaskAction(f.id, note)
                if ('taskId' in r && r.taskId) router.push(`/m/coding/t/${r.taskId}`)
                else setMsg(r.message)
              })
            }
          >
            Cho agent điều tra
          </button>
          <Help align="left" text="Tạo một lượt điều tra và chạy agent (tốn chi phí): chỉ đọc code và thông tin bạn dán (kèm tài liệu bước 1), không sửa file, không tạo nhánh — rồi mở trang task để theo dõi báo cáo." />
          {msg && <span className="text-[12px] text-crit">{msg}</span>}
        </div>
      </section>
      {latest?.result && (
        <section className={CARD + ' flex flex-col gap-1.5'}>
          <div className="flex items-center gap-2">
            <h3 className="text-[14px] font-semibold">Kết luận gần nhất</h3>
            <Link href={`/m/coding/t/${latest.id}`} className={BTN + ' ml-auto'}>
              Xem báo cáo đầy đủ
            </Link>
          </div>
          <Markdown text={latest.result.summary} doc />
        </section>
      )}
      <TaskTable feature={f} tasks={list} />
    </>
  )
}

/**
 * A request (customer / boss, no Jira yet): the agent's answer and the reply it
 * drafted, the other side's answer pasted back, and what to do about it.
 */
function RequestStep({ feature: f, tasks, steps }: { feature: FeatureInfo; tasks: TaskView[]; steps: FeatureSteps }) {
  const router = useRouter()
  const [note, setNote] = useState('')
  const [back, setBack] = useState('')
  const [msg, setMsg] = useState('')
  const [langChanged, setLangChanged] = useState(false)
  const [kind, setKind] = useState<ItemKind>('feature')
  const [busy, start] = useTransition()
  const req = steps.request ?? { lang: 'vi' as const, state: 'open' as const }
  const list = tasks.filter((t) => t.mode === 'investigate')
  const task = list.at(-1)
  const latest = [...list].reverse().find((t) => t.result?.report || t.result?.answerDraft)
  const running = list.some((t) => t.state === 'running')
  const ask = (text: string) =>
    start(async () => {
      setMsg('')
      const r = task
        ? await talkAction(task.id, text)
        : await addTaskAction({ featureId: f.id, repoId: f.repos[0]?.repoId ?? '', key: f.jiraKey, title: 'Trả lời yêu cầu', note: text, branch: '' }).then(async (x) => (x.id ? talkAction(x.id, '') : x))
      if (!r.ok) setMsg(r.message)
      setNote('')
      setBack('')
      router.refresh()
    })
  const setReq = (patch: Parameters<typeof setRequestAction>[1]) =>
    start(async () => {
      const r = await setRequestAction(f.id, patch)
      if (!r.ok) setMsg(r.message)
      router.refresh()
    })
  const lang = req.lang === 'en' ? 'English' : 'tiếng Việt'
  return (
    <>
      <section className={CARD + ' flex flex-col gap-2'}>
        <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
          <span className="text-ink-2">Ngôn ngữ tin phản hồi:</span>
          {(['vi', 'en'] as const).map((l) => (
            <button
              key={l}
              type="button"
              aria-pressed={req.lang === l}
              disabled={busy}
              onClick={() => {
                if (req.lang === l) return
                setLangChanged(Boolean(latest))
                setReq({ lang: l })
              }}
              className={'h-[28px] rounded-full border px-3 text-[12px] ' + (req.lang === l ? 'border-accent bg-accent-soft text-accent-ink' : 'border-line text-ink-3')}
            >
              {l === 'vi' ? 'Tiếng Việt' : 'English'}
            </button>
          ))}
          <Help text="Agent soạn tin phản hồi cho khách / sếp bằng ngôn ngữ này; báo cáo cho bạn vẫn tiếng Việt. Chỉ lưu lựa chọn — không chạy agent." />
          {langChanged && !running && (
            <button type="button" className={BTN + ' !py-1 text-[12px]'} disabled={busy} onClick={() => (setLangChanged(false), ask(`Viết lại answer_draft bằng ${lang}, giữ nguyên nội dung.`))}>
              Nhờ agent viết lại tin phản hồi bằng {lang}
            </button>
          )}
          <span className="ml-auto rounded bg-surface-2 px-2 py-0.5 text-[12px] font-semibold">{REQUEST_STATE_LABEL[req.state]}{req.to ? ` · ${req.to}` : ''}</span>
        </div>
        {!latest && (
          <>
            <label className="flex flex-col gap-1">
              <span className="text-[12.5px] font-medium">Ghi chú thêm cho agent (tuỳ chọn) — nội dung yêu cầu, PDF, ảnh để ở bước 1</span>
              <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} className={INPUT} placeholder="vd: khách là đối tác X, cần trả lời trước thứ 6; tập trung vào app Lite…" />
            </label>
            <div className="flex items-center gap-2">
              <button type="button" className={BTN_PRI} disabled={busy || running} onClick={() => ask(note)}>
                {running ? 'Agent đang xem…' : 'Cho agent xem yêu cầu'}
              </button>
              <Help align="left" text="Chạy agent (tốn chi phí), chỉ đọc: đọc yêu cầu + tài liệu bước 1 + code các repo đã chọn, trả lời từng câu, liệt kê việc cần làm kèm ước lượng và soạn tin phản hồi. Không sửa file, không tạo nhánh, không gửi gì cho ai." />
            </div>
          </>
        )}
        {running && latest && <div className="text-[12.5px] text-accent-ink">Agent đang cập nhật…</div>}
        {msg && <span className="text-[12px] text-crit">{msg}</span>}
      </section>
      {latest?.result && (
        <>
          <section className={CARD + ' flex flex-col gap-2'}>
            <div className="flex items-center gap-2">
              <h3 className="text-[14px] font-semibold">Tin phản hồi ({lang})</h3>
              <span className="text-[12px] text-ink-3">bản nháp — bạn sửa rồi tự gửi</span>
              {latest.result.answerDraft && <CopyButton text={latest.result.answerDraft} label="Copy" className="ml-auto" />}
            </div>
            {latest.result.answerDraft ? <Markdown text={latest.result.answerDraft} doc /> : <p className="text-[12.5px] text-ink-3">Chưa có bản nháp.</p>}
          </section>
          <section className={CARD + ' flex flex-col gap-2'}>
            <label className="flex flex-col gap-1">
              <span className="text-[12.5px] font-medium">Khách / sếp trả lời lại — dán vào, agent đọc rồi cập nhật báo cáo và tin phản hồi</span>
              <textarea value={back} onChange={(e) => setBack(e.target.value)} rows={4} className={INPUT} placeholder="Dán nguyên văn phản hồi (file / ảnh mới thì thêm ở bước 1)…" />
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className={BTN_PRI} disabled={busy || running || !back.trim()} onClick={() => ask(`Khách / sếp trả lời:\n"""\n${back.trim()}\n"""\nĐọc phản hồi này: cập nhật report và soạn answer_draft mới (câu đã trả lời thì không hỏi lại).`)}>
                Cho agent đọc phản hồi
              </button>
              <Help align="left" text="Gửi phản hồi bạn dán cho agent của yêu cầu (một lượt, tốn phí): cập nhật báo cáo, soạn tin phản hồi mới. Tài liệu mới thêm ở bước 1 agent cũng đọc." />
              <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Hoặc hỏi / nhờ agent điều khác…" className={INPUT + ' min-w-[240px] flex-1'} />
              <button type="button" className={BTN} disabled={busy || running || !note.trim()} onClick={() => ask(note.trim())}>
                Gửi agent
              </button>
            </div>
          </section>
          <section className={CARD + ' flex flex-col gap-2'}>
            <div className="flex items-center gap-2">
              <h3 className="text-[14px] font-semibold">Báo cáo cho bạn</h3>
              <Link href={`/m/coding/t/${latest.id}`} className={BTN + ' ml-auto'}>
                Mở trang trao đổi với agent
              </Link>
            </div>
            <Markdown text={latest.result.report || latest.result.summary} doc />
          </section>
          <section className={CARD + ' flex flex-col gap-2'}>
            <h3 className="text-[14px] font-semibold">Quyết định</h3>
            {req.state === 'now' && req.toId ? (
              <div className="flex items-center gap-2 text-[12.5px]">
                Đã chuyển thành việc{' '}
                <Link href={`/m/coding/${req.toId}`} className="font-semibold text-accent-ink hover:underline">
                  {req.to}
                </Link>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
                <select value={kind} onChange={(e) => setKind(e.target.value as ItemKind)} className={INPUT + ' w-auto'} aria-label="Loại việc">
                  {(['feature', 'improve', 'bugfix', 'hotfix'] as ItemKind[]).map((k) => (
                    <option key={k} value={k}>
                      {KIND_LABEL[k]}
                    </option>
                  ))}
                </select>
                <Link href={`/m/coding?${new URLSearchParams({ view: 'new', kind, title: f.title, from: String(f.id), fromKey: f.jiraKey })}`} className={BTN_PRI}>
                  Làm luôn — tạo việc
                </Link>
                <Help align="left" text="Mở form tạo việc (cần mã Jira, repo, nhánh cha như thường). Khi tạo: tài liệu bước 1 và bản trả lời mới nhất của yêu cầu chép vào docs/refs/ của việc mới để bước phân tích đọc; yêu cầu này ghi «Đã chuyển thành việc»." />
                <button type="button" className={req.state === 'later' ? BTN_PRI : BTN} disabled={busy} onClick={() => setReq({ state: req.state === 'later' ? 'open' : 'later' })}>
                  {req.state === 'later' ? '✓ Để làm sau' : 'Để làm sau'}
                </button>
                <button type="button" className={req.state === 'closed' ? BTN_PRI : BTN} disabled={busy} onClick={() => setReq({ state: req.state === 'closed' ? 'open' : 'closed' })}>
                  {req.state === 'closed' ? '✓ Chỉ trả lời, không làm' : 'Chỉ trả lời, không làm'}
                </button>
                <Help text="Chỉ ghi trạng thái cho yêu cầu (bấm lại để bỏ). Không chạy agent, không xoá gì — báo cáo vẫn trong thư mục requests/." />
              </div>
            )}
          </section>
        </>
      )}
      <TaskTable feature={f} tasks={list} />
    </>
  )
}

/** Prefill from "Tạo task này" in an analysis: ?add=1&repo=…&key=…&title=…&note=… */
/** Jira keys typed or prefilled, comma / space separated. */
function splitKeys(v: string): string[] {
  return [...new Set(v.split(/[\s,;]+/).map((x) => x.trim().toUpperCase()).filter((x) => /^[A-Z][A-Z0-9]+-\d+$/.test(x)))]
}

/**
 * The task list first — it is what the step is used for day to day. Adding a
 * task (or bringing in existing branches) is occasional, so its form stays
 * folded behind a button; it opens on its own when there is no task yet or
 * when a link (Chia task Jira → «Tạo task code») brings prefilled values.
 */
/**
 * The work's open branches against each other and their base: files two of them change differently (a conflict
 * when the second merges), with what to do per case and the agent to ask. Read by the app (no agent, no cost).
 */
function ConflictsPanel({ featureId }: { featureId: number }) {
  const router = useRouter()
  const [busy, start] = useTransition()
  const [data, setData] = useState<{ list: BranchConflict[]; checked: number; at: number } | null>(null)
  const [msg, setMsg] = useState('')
  const load = useCallback(async (fetch = false) => {
    const r = await branchConflictsAction(featureId, fetch)
    if (r.ok) setData({ list: r.data ?? [], checked: r.checked ?? 0, at: Date.now() })
    else setMsg(r.message)
  }, [featureId])
  useEffect(() => {
    void load()
  }, [load])
  const short = (p: string) => p.split('/').slice(-2).join('/')
  return (
    <section aria-label="Kiểm tra conflict" className={'flex flex-col gap-2 rounded-md border px-3 py-2.5 text-[12.5px] ' + (data?.list.some((c) => c.kind === 'conflict') ? 'border-warn/50 bg-warn-soft/40' : 'border-line')}>
      <div className="flex flex-wrap items-center gap-2">
        <b className="text-[13px]">Kiểm tra conflict giữa các nhánh</b>
        {data === null ? (
          <span className="text-ink-3">Đang so các nhánh…</span>
        ) : data.list.length ? (
          <span>
            {data.list.some((c) => c.kind === 'conflict') && <span className="text-warn">⚠ {data.list.filter((c) => c.kind === 'conflict').length} chỗ sẽ conflict khi merge vào nhánh cha</span>}
            {data.list.some((c) => c.kind === 'pick') && <span className="ml-2 text-blue-ink">{data.list.filter((c) => c.kind === 'pick').length} task code chưa lấy UI mockup</span>}
          </span>
        ) : (
          <span className="text-good">✓ Không thấy conflict ({data.checked} cặp / nhánh đã so)</span>
        )}
        <span className="ml-auto" />
        <button type="button" className={BTN + ' !py-1 text-[12px]'} disabled={busy} onClick={() => start(() => load(true))}>
          {busy ? 'Đang fetch & so…' : '↻ Fetch & kiểm tra lại'}
        </button>
        <Help text="App so các nhánh task chưa merge của cùng repo (cả nhánh mockup UI) với nhau và với nhánh cha hiện tại: file hai bên cùng sửa mà nội dung khác nhau thì merge cái sau sẽ conflict. Chỉ đọc git (phần đã commit; phần chưa commit trong worktree không tính), không chạy agent." />
      </div>
      {data?.list.map((c) => (
        <div key={c.key} className="flex flex-col gap-1.5 rounded-md border border-line bg-surface px-3 py-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-ink-3">{c.repo} ·</span>
            <Link href={`/m/coding/t/${c.a.id}`} className="font-semibold hover:text-accent-ink">
              {c.a.label}
            </Link>
            <span className="text-ink-3">↔</span>
            {c.b ? (
              <Link href={`/m/coding/t/${c.b.id}`} className="font-semibold hover:text-accent-ink">
                {c.b.label}
              </Link>
            ) : (
              <span className="font-mono">{c.base}</span>
            )}
            {c.kind === 'pick' ? <span className="rounded bg-blue-soft px-1.5 text-[11px] font-medium text-blue-ink">chưa lấy UI mockup · {c.mockupLeft} commit</span> : <span className="text-warn">· {c.files.length} file khác nhau</span>}
            {c.same.length > 0 && <span className="text-ink-3">· {c.same.length} file giống hệt (merge sạch)</span>}
          </div>
          <ul className="flex flex-col gap-0.5 pl-1">
            {c.files.map((p) => (
              <li key={p} className="truncate font-mono text-[11.5px] text-ink-2" title={p}>
                {short(p)}
              </li>
            ))}
          </ul>
          <div className="flex flex-col gap-1">
            <span className="font-semibold">Hướng xử lý:</span>
            {c.advice.map((x, i) => (
              <span key={i} className="text-ink">
                {x}
              </span>
            ))}
          </div>
          {c.askTaskId && (
            <div className="flex flex-wrap items-center gap-2">
              {c.kind === 'pick' && (
                <>
                  <button
                    type="button"
                    className={BTN_PRI + ' !py-1 text-[12px]'}
                    disabled={busy}
                    onClick={() =>
                      start(async () => {
                        const r = await pickMockupAction(c.askTaskId!)
                        setMsg(r.message)
                        await load()
                        router.refresh()
                      })
                    }
                  >
                    Lấy code mockup vào {c.b?.label}
                  </button>
                  <Help text="Cherry-pick các commit UI mockup chưa có vào nhánh task code (nhánh task phải sạch — không file chưa commit), rồi agent của task làm tiếp trên UI đó; xung đột thì app huỷ cherry-pick và nhờ agent gộp tay. Một lượt agent, tốn chi phí." />
                </>
              )}
              <button
                type="button"
                className={BTN + ' !py-1 text-[12px]'}
                disabled={busy}
                onClick={() =>
                  start(async () => {
                    const r = await askConflictAction(featureId, c.key)
                    if (r.taskId && r.ok !== false) router.push(`/m/coding/t/${r.taskId}`)
                    else setMsg(r.message)
                  })
                }
              >
                Nhờ agent {c.askTaskId === c.a.id ? c.a.label : (c.b?.label ?? '')} xem & đề xuất
              </button>
              <Help text="Gửi conflict này (file, hướng xử lý của app) cho agent của task phải thay đổi: agent so từng file, nói giữ / gộp thế nào, đề xuất thứ tự merge — chưa rebase / merge / push khi bạn chưa duyệt. Một lượt agent, tốn chi phí." />
            </div>
          )}
        </div>
      ))}
      {msg && <span className="text-crit">{msg}</span>}
    </section>
  )
}

function TasksStep({ feature: f, tasks, unmerged, skipped }: { feature: FeatureInfo; tasks: TaskView[]; unmerged: TaskView[]; skipped: NonNullable<FeatureSteps['skipped']> }) {
  const router = useRouter()
  const code = tasks.filter((t) => t.mode === 'code')
  const investigating = f.kind === 'investigate'
  const [adding, setAdding] = useState(code.length === 0)
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('add') === '1') setAdding(true)
  }, [])
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-[14px] font-semibold">{investigating ? 'Lượt điều tra' : 'Task'} · {code.length}</h2>
        <span className="ml-auto" />
        {!investigating && <SplitButton featureId={f.id} kind={f.kind} split={f.split} skipped={skipped} />}
        {!investigating && <ImportBranches featureId={f.id} />}
        {!adding && (
          <>
            <button type="button" className={BTN_PRI} onClick={() => setAdding(true)}>
              + {investigating ? 'Lượt điều tra mới' : 'Task mới'}
            </button>
            <Help text={investigating ? 'Mở form lượt điều tra mới (hiện tượng, log, bước tái hiện). Chưa lưu gì cho tới khi bạn xác nhận.' : 'Mở form task code mới: mã Jira, repo, nhánh ctalk/task/*, task phải đợi. Chưa lưu gì cho tới khi bạn xác nhận; nhánh chỉ tạo khi cho agent chạy.'} />
          </>
        )}
      </div>
      {!investigating && code.some((t) => t.state !== 'merged' && t.branch) && <ConflictsPanel featureId={f.id} />}
      {adding && (
        <AddTask
          feature={f}
          unmerged={unmerged}
          tasks={tasks}
          onClose={code.length ? () => setAdding(false) : undefined}
          onAdded={(id, start) => {
            if (start) router.push(`/m/coding/t/${id}?start=1`)
            else {
              setAdding(false)
              router.refresh()
            }
          }}
        />
      )}
      <TaskTable feature={f} tasks={code} />
    </>
  )
}

function useAddPrefill(set: { key: (v: string) => void; title: (v: string) => void; note: (v: string) => void; keys?: (v: string) => void; wait?: (v: string) => void; pair?: (v: string) => void }) {
  useEffect(() => {
    const q = new URLSearchParams(window.location.search)
    if (q.get('add') !== '1') return
    if (q.get('keys')) set.keys?.(q.get('keys') ?? '')
    if (q.get('wait')) set.wait?.(q.get('wait') ?? '')
    if (q.get('pair')) set.pair?.(q.get('pair') ?? '')
    if (q.get('key')) set.key(q.get('key') ?? '')
    if (q.get('title')) set.title(q.get('title') ?? '')
    if (q.get('note')) set.note(q.get('note') ?? '')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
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
        <Help text="Fetch lại các repo, đọc PR nhánh cha để cập nhật dấu ✓ code đã lên môi trường nào, và thử merge nhánh cha vào từng môi trường chưa có (trong bộ nhớ, bằng git trên máy) để biết trước có conflict không. Chỉ đọc." />
      </div>
      <p className="text-[12px] text-ink-3">
        {f.kind === 'improve' ? 'Mỗi task đã PR thẳng vào ctalk/develop.' : `Task merge hết vào nhánh cha → PR nhánh cha vào ${f.kind === 'hotfix' ? 'staging' : 'ctalk/develop'} (Soạn PR theo quy tắc, bạn tạo & merge trên GitHub).`} Dấu ✓ = code đã có ở môi trường đó.
      </p>
      {rows === null ? (
        <span className="text-[12.5px] text-ink-3">{msg || 'Đang đọc nhánh…'}</span>
      ) : (
        rows.map((r) => (
          <div key={`${r.repoId} ${r.base}`} className="flex flex-col gap-2.5 rounded-[12px] border border-line bg-surface-2/40 p-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <span className="text-[13.5px] font-semibold">{r.repo}</span>
              <span className="min-w-0 max-w-full truncate font-mono text-[11.5px] text-ink-3" title={`${r.parent ? `${r.parent.key} ${r.parent.title}\n` : ''}${r.base}`}>
                {f.split?.parents.length ? (r.parent ? `${r.parent.key} · ` : 'nhánh chung · ') : ''}
                {r.base}
              </span>
              <span className="ml-auto flex items-center gap-1.5">
                {r.pr ? (
                  <a href={r.pr.url} target="_blank" rel="noreferrer" className={'rounded-full px-2.5 py-[2px] text-[12px] hover:underline ' + (r.pr.merged ? 'bg-good-soft text-good' : r.pr.state === 'open' ? 'bg-blue-soft text-blue' : 'bg-surface-2 text-ink-3')}>
                    PR #{r.pr.number} → {r.target} · {r.pr.merged ? 'đã merge' : r.pr.state === 'open' ? 'đang mở' : 'đã đóng'}
                  </a>
                ) : (
                  r.compose && (
                    <>
                      <a href={r.compose} className={BTN}>
                        Soạn PR → {r.target}
                      </a>
                      <Help text={`Mở màn soạn PR của Code review với nhánh cha → ${r.target} điền sẵn, để soạn nội dung PR theo quy tắc. Bấm ở đây chưa tạo PR — bạn tạo & merge trên GitHub.`} />
                    </>
                  )
                )}
              </span>
            </div>
            <EnvPipeline featureId={f.id} row={r} labels={ENV_LABEL} />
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
          <span className="inline-flex items-center gap-1.5">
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
          <Help align="left" text="Tạo task Rút bài học và chạy agent chỉ đọc (tốn chi phí) trên thư mục chung và các repo, rồi mở trang task. Bài học bạn chọn ở đó mới được lưu vào Code review cho các lần review sau." />
          </span>
        )}
        {f.status === 'released' ? (
          <span className="inline-flex items-center gap-1.5">
            <button type="button" className={BTN} disabled={busy} onClick={() => start(async () => { const r = await reopenAction(f.id); setMsg(r.message); router.refresh() })}>
              Mở lại việc
            </button>
            <Help align="left" text="Đưa việc về trạng thái đang làm (bỏ «đã release») và cập nhật file trạng thái trong thư mục chung. Worktree đã dọn không được tạo lại." />
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5">
            <button type="button" className={BTN_PRI} disabled={busy} onClick={() => (setMsg(''), setAsk(true))}>
              Đánh dấu đã release…
            </button>
            <Help align="left" text="Sau khi xác nhận: đánh dấu việc đã release và xoá worktree của các task (nhánh git giữ nguyên; worktree còn thay đổi chưa commit thì giữ lại). Thư mục Drive không bị đụng — xoá tay khi bản release ổn định." />
          </span>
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

/** Subtasks already on Jira whose content the breakdown agent rewrote after a requirement change: apply or drop each. */
/** `from`: the breakdown is a teammate's (their status file) — decided here all the same; their app takes it in. */
function PlanEdits({ featureId, edits, from, onDone }: { featureId: number; edits: PlanEdit[]; from?: string; onDone: () => Promise<void> }) {
  const router = useRouter()
  const [busy, start] = useTransition()
  const [msg, setMsg] = useState('')
  const [open, setOpen] = useState('')
  const act = (e: PlanEdit, apply: boolean) =>
    start(async () => {
      const r = await planEditAction(featureId, e.itemId, apply)
      setMsg(r.message)
      await onDone()
      router.refresh()
    })
  const Field = ({ label, a, b }: { label: string; a: string; b: string }) =>
    a.trim() === b.trim() ? null : (
      <div className="grid gap-1 md:grid-cols-2">
        <div>
          <div className="text-[11px] text-ink-3">{label} — trên Jira</div>
          <div className="rounded bg-crit-soft/40 px-2 py-1 whitespace-pre-wrap">{a || '—'}</div>
        </div>
        <div>
          <div className="text-[11px] text-ink-3">{label} — đề xuất</div>
          <div className="rounded bg-good-soft/50 px-2 py-1 whitespace-pre-wrap">{b || '—'}</div>
        </div>
      </div>
    )
  return (
    <section className="flex flex-col gap-2 rounded-[9px] border border-warn/50 bg-warn-soft/40 px-3 py-2.5 text-[12.5px]">
      <div className="flex items-center gap-2">
        <b className="text-warn">⚠ Yêu cầu đổi — agent{from ? ` của ${from}` : ''} đề xuất sửa {edits.length} subtask đã tạo trên Jira</b>
        <Help text={from ? `Bản chia task nằm trên máy ${from}: agent ở đó thấy các subtask này cần đổi nội dung sau khi tài liệu đổi. Bạn quyết như ${from}: «Cập nhật lên Jira» ghi tiêu đề (giữ tiền tố [..]), mô tả và DoD mới vào issue từ máy này; «Bỏ qua» nếu không đổi. Quyết định ghi vào file trạng thái của bạn — máy ${from} tự nhận và cập nhật lô của họ, đề xuất mất ở mọi máy.` : "Sau khi tài liệu đổi, agent chia task xem lại và thấy các subtask này cần đổi nội dung (không cần tạo task mới). Bấm «Cập nhật lên Jira» để ghi tiêu đề (giữ tiền tố [..]), mô tả và DoD mới vào đúng issue; «Bỏ qua» nếu không muốn đổi. Không bấm thì Jira giữ nguyên — task code vẫn làm theo tài liệu mới."} />
      </div>
      {edits.map((e) => (
        <div key={e.itemId} className="flex flex-col gap-1.5 rounded-md border border-line bg-surface px-3 py-2">
          <div className="flex flex-wrap items-center gap-2">
            {e.url ? (
              <a href={e.url} target="_blank" rel="noreferrer" className="font-mono text-accent-ink hover:underline">
                {e.key}
              </a>
            ) : (
              <span className="font-mono">{e.key}</span>
            )}
            <span className="min-w-0 flex-1">{e.next.title}</span>
            {e.repo && <span className="text-ink-3">{e.repo}</span>}
            <button type="button" className={BTN_GHOST + ' !py-1 text-[12px]'} onClick={() => setOpen(open === e.itemId ? '' : e.itemId)}>
              {open === e.itemId ? 'Ẩn so sánh' : 'Xem khác gì'}
            </button>
            <button type="button" className={BTN_PRI + ' !py-1 text-[12px]'} disabled={busy} onClick={() => act(e, true)}>
              Cập nhật lên Jira
            </button>
            <button type="button" className={BTN + ' !py-1 text-[12px]'} disabled={busy} onClick={() => act(e, false)}>
              Bỏ qua
            </button>
          </div>
          {open === e.itemId && (
            <div className="flex flex-col gap-1.5">
              <Field label="Tiêu đề" a={e.now.title} b={e.next.title} />
              <Field label="Mô tả" a={e.now.description} b={e.next.description} />
              <Field label="DoD" a={e.now.dod} b={e.next.dod} />
              {e.next.points !== null && e.next.points !== e.now.points && (
                <div className="text-warn">
                  Point đề xuất {e.next.points} (đang {e.now.points ?? '—'}) — point không tự ghi, sửa trên board nếu đồng ý.
                </div>
              )}
              {e.why && <div className="text-ink-3">Lý do: {e.why}</div>}
            </div>
          )}
        </div>
      ))}
      {msg && <div className="text-ink-2">{msg}</div>}
    </section>
  )
}

/** «Tạo công đoạn tiếp theo»: the parent task (a new one by default) and which subtasks still have work, before anything goes to Jira. */
function StageDialog({ who, taken, info, busy, onClose, onGo }: { who: string; taken: boolean; info: StageInfo; busy: boolean; onClose: () => void; onGo: (c: StageChoice) => void }) {
  const left = info.rows.filter((r) => !r.mine)
  const had = info.rows.filter((r) => r.mine)
  const [parent, setParent] = useState(info.chosen)
  const [keys, setKeys] = useState(() => new Set(left.map((r) => r.key)))
  const originals = [...new Map(left.filter((r) => keys.has(r.key)).map((r) => [r.parentKey, r.parentTitle]))]
  return (
    <ConfirmDialog
      title="Tạo công đoạn tiếp theo"
      intro={`Phần của ${who} giữ nguyên trên Jira: task cha, subtask, người làm, trạng thái và log work. App tạo phần làm tiếp giao cho bạn, link với bản gốc.`}
      rows={[]}
      notes={['Subtask mới: «… (làm tiếp VT-xxxx)», cùng mô tả và DoD với bản gốc, point để trống. Log work phần bạn làm vào đó.', ...(taken ? [] : [`App cũng nhận phần này của ${who} về máy bạn để làm tiếp.`])]}
      actions={[{ label: `Tạo ${keys.size} subtask trên Jira`, primary: true, disabled: !keys.size, onClick: () => onGo({ parent, keys: [...keys] }) }]}
      busy={busy}
      onClose={onClose}
    >
      <fieldset className="flex flex-col gap-1.5 text-[12.5px]">
        <legend className="mb-1 font-semibold">Task cha (trong {info.epic})</legend>
        <label className="flex items-start gap-2">
          <input type="radio" name="stage-parent" className="mt-0.5" checked={!parent} onChange={() => setParent('')} />
          <span>
            Tạo task cha mới
            {originals.map(([k, title]) => (
              <span key={k} className="block text-ink-3">
                {title} (làm tiếp {k})
              </span>
            ))}
          </span>
        </label>
        {info.parents.map((p) => (
          <label key={p.key} className="flex items-start gap-2">
            <input type="radio" name="stage-parent" className="mt-0.5" checked={parent === p.key} onChange={() => setParent(p.key)} />
            <span>
              <span className="font-mono">{p.key}</span> {p.summary} <span className="text-ink-3">· {p.status}{p.key === info.chosen ? ' · đã chọn lần trước' : ''}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <fieldset className="flex flex-col gap-1.5 text-[12.5px]">
        <legend className="mb-1 font-semibold">Subtask cần làm tiếp</legend>
        {left.map((r) => (
          <label key={r.key} className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={keys.has(r.key)}
              onChange={() =>
                setKeys((cur) => {
                  const next = new Set(cur)
                  if (!next.delete(r.key)) next.add(r.key)
                  return next
                })
              }
            />
            <span>
              <span className="font-mono">{r.key}</span> {r.title}
            </span>
          </label>
        ))}
        {!left.length && <span className="text-ink-3">Tất cả đã có subtask của bạn.</span>}
        {had.length > 0 && <span className="text-ink-3">Đã có: {had.map((r) => `${r.key} → ${r.mine}`).join(', ')}</span>}
      </fieldset>
    </ConfirmDialog>
  )
}

function JiraStep({ feature: f, tasks }: { feature: FeatureInfo; tasks: TaskView[] }) {
  const router = useRouter()
  const [data, setData] = useState<{ batchId?: number; rows: JiraRow[]; hasWaits?: boolean; edits: PlanEdit[]; from?: string; holders: Record<string, { member: string; state?: string; taskId?: number; left?: string }>; mine: string[]; assignees: Record<string, string> } | null>(null)
  /** Subtasks ticked to be done together in one code task (one branch, one PR). */
  const [pick, setPick] = useState<Set<string>>(new Set())
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const plan = tasks.find((t) => t.mode === 'plan')
  // The table comes from the server (batch, team files on Drive, assignees on Jira): said while it loads, and when it fails.
  const [loadErr, setLoadErr] = useState('')
  const load = useCallback(async () => {
    try {
      const r = await jiraBatchAction(f.id)
      if (!r.ok) setLoadErr(r.message || 'Không đọc được bảng chia task.')
      else setLoadErr('')
      setData({ batchId: r.batchId, rows: r.rows ?? [], hasWaits: r.hasWaits, edits: r.edits ?? [], from: r.from, holders: r.holders ?? {}, mine: r.mine ?? [], assignees: r.assignees ?? {} })
    } catch (err) {
      setLoadErr(`Không đọc được bảng chia task: ${err instanceof Error ? err.message : String(err)} — tải lại trang (Cmd+Shift+R) rồi thử lại.`)
    }
  }, [f.id])
  useEffect(() => {
    void load()
  }, [load, plan?.state, plan?.updatedAt])
  const run = () =>
    start(async () => {
      const r = await jiraPlanAction(f.id)
      setMsg(r.ok ? '' : r.message)
      router.refresh()
    })
  const repoId = (name: string) => f.repos.find((r) => r.name.toLowerCase() === name.toLowerCase())?.repoId ?? f.repos.find((r) => name.toLowerCase().includes(r.name.toLowerCase()))?.repoId ?? ''
  const created = data?.rows.some((r) => r.key) ?? false
  const subtasks = data?.rows.filter((r) => !r.parent) ?? []
  const keyOfItem = (id: string) => data?.rows.find((x) => x.id === id)?.key ?? ''
  const taskOf = (key: string | null) => (key ? tasks.find((t) => t.mode === 'code' && t.keys.includes(key)) : undefined)
  /** A teammate holds it (their code task doing it, or their pick): not to be taken here too. */
  const holderOf = (key: string | null) => (key && !taskOf(key) ? data?.holders[key] : undefined)
  const minePick = (key: string | null) => Boolean(key && data?.mine.includes(key))
  /** Take the subtasks (assigned on Jira, marked in the team file) — those not taken yet — then open the task form. */
  const take = (rows: JiraRow[], takeOver = false, stage?: StageChoice) =>
    start(async () => {
      let mine: string[] = []
      const keys = rows.map((r) => r.key!).filter((k) => k && (takeOver || !minePick(k)))
      if (keys.length) {
        const r = await pickSubtasksAction(f.id, keys, takeOver, stage)
        // Made on Jira: said before leaving the page (keys made, links, what failed).
        if (stage && r.message) window.alert(r.message)
        setStageOf(null)
        mine = Object.values(r.mine ?? {})
        if (!r.ok) {
          setMsg(r.message)
          await load()
          return
        }
        // Taken over with the teammate's code task: carry on in that task (same branch).
        if (r.taskId) {
          router.push(`/m/coding/t/${r.taskId}`)
          return
        }
      }
      window.location.href = addHref(rows, mine)
    })
  /** A subtask a teammate holds, carried on here while they are away: asked first (it moves their work here). Jira unchanged. */
  const takeOverRow = (r: JiraRow) => {
    const h = holderOf(r.key)
    if (!h) return
    const what = h.taskId ? `task code của ${h.member} (cùng nhánh, kèm tóm tắt và trao đổi gần nhất)` : `subtask ${h.member} đã nhận`
    if (window.confirm(`Làm tiếp ${r.key} từ ${h.member}?\n\nApp nhận ${what} về máy bạn; máy ${h.member} tự dừng agent của task này khi Drive đồng bộ để hai máy không cùng sửa.\n\nJira không đổi gì. Cần log work phần bạn làm thì bấm «Tạo công đoạn tiếp theo».`)) take([r], true)
  }
  /** The next stage of a teammate's subtasks: this member's own parent task and subtasks on Jira, chosen in a dialog first. */
  const [stageOf, setStageOf] = useState<{ row: JiraRow; who: string; taken: boolean; info: StageInfo } | null>(null)
  const openStage = (r: JiraRow) =>
    start(async () => {
      setMsg('')
      const t = taskOf(r.key)
      const x = await nextStageAction(f.id, r.key!)
      if (!x.ok || !x.stage) return setMsg(x.message)
      setStageOf({ row: r, who: holderOf(r.key)?.member ?? t?.fromTeam.split(':')[0] ?? '', taken: Boolean(t), info: x.stage })
    })
  const giveBack = (key: string) =>
    start(async () => {
      const r = await releasePickAction(f.id, key)
      setMsg(r.ok ? '' : r.message)
      await load()
    })
  /**
   * The task form, filled from one subtask or several done together: their keys and what the breakdown puts before
   * them (not among them). Before them in the same repo: wait for its merge (one chunk at a time). In another repo
   * (the SDK before the app): coded and tested together with the local SDK — «đi cùng», not a wait for its merge.
   */
  const addHref = (rows: JiraRow[], mine: string[] = []) => {
    const keys = rows.map((r) => r.key!).filter(Boolean)
    const before = rows.flatMap((r) => r.after).map((id) => data?.rows.find((x) => x.id === id)).filter((x): x is JiraRow => Boolean(x?.key && !keys.includes(x.key)))
    const wait = [...new Set(before.filter((x) => x.repo === rows[0].repo).map((x) => x.key!))]
    const pair = [...new Set(before.filter((x) => x.repo !== rows[0].repo).map((x) => x.key!))]
    const q = new URLSearchParams({
      step: 'tasks',
      add: '1',
      repo: repoId(rows[0].repo),
      key: keys[0],
      title: rows.length > 1 ? rows.map((r) => r.title).join(' + ').slice(0, 200) : rows[0].title,
      note: rows.length > 1 ? rows.map((r) => `${r.key}: ${r.title}${r.description ? `\n${r.description}` : ''}`).join('\n\n') : rows[0].description,
    })
    if (keys.length + mine.length > 1) q.set('keys', [...keys.slice(1), ...mine].join(', '))
    if (wait.length) q.set('wait', wait.join(', '))
    if (pair.length) q.set('pair', pair.join(', '))
    return `/m/coding/${f.id}?${q}`
  }
  const picked = subtasks.filter((r) => pick.has(r.id))
  const pickOk = picked.length > 1 && picked.every((r) => r.key && !taskOf(r.key) && !holderOf(r.key) && r.repo === picked[0].repo)
  const [waitMsg, setWaitMsg] = useState('')
  const askWaits = () =>
    start(async () => {
      const r = await planWaitsAction(f.id)
      setWaitMsg(r.ok ? 'Đã nhờ agent — xong thì cột «Đợi» tự hiện.' : r.message)
      router.refresh()
    })
  return (
    <>
      {stageOf && <StageDialog who={stageOf.who} taken={stageOf.taken} info={stageOf.info} busy={busy} onClose={() => setStageOf(null)} onGo={(c) => take([stageOf.row], true, c)} />}
      <div className="flex flex-wrap items-center gap-2">
        {!plan && data?.from ? (
          <span className="inline-flex items-center gap-1.5 text-[12.5px] text-ink-2">
            <span className="rounded bg-blue-soft px-1.5 py-[1px] text-[11px] font-semibold text-blue-ink">{data.from}</span>
            đã chia task — bản chia đọc từ file trạng thái của {data.from}. Bấm «Nhận làm» ở subtask muốn làm.
            <Help align="left" text={`Bản chia nằm trên máy ${data.from}; ở đây chỉ xem. «Nhận làm» gán subtask cho bạn trên Jira, ghi vào file trạng thái của bạn để cả team thấy, rồi mở form task code điền sẵn. Subtask đã có người nhận thì không nhận trùng được.`} />
          </span>
        ) : !plan ? (
          <span className="inline-flex items-center gap-1.5">
            <button type="button" className={BTN_PRI} disabled={busy} onClick={run}>
              Nhờ agent chia task Jira
            </button>
            <Help align="left" text="Tạo task chia việc và chạy agent chỉ đọc (tốn chi phí) trên tài liệu và repo: chia task cha / subtask, point, repo và lưu thành một lô ở Task board. Jira chưa có gì cho tới khi bạn bấm tạo ở Task board." />
          </span>
        ) : plan.state === 'running' ? (
          <Link href={`/m/coding/t/${plan.id}`} className={BTN}>
            Xem agent đang chia task
          </Link>
        ) : (
          <>
            {data?.batchId && (
              <>
                <Link href={`/new/batch?id=${data.batchId}`} className={BTN_PRI}>
                  {created ? 'Mở lô trên Task board' : 'Xem lại & tạo trên Jira (Task board) →'}
                </Link>
                <Help align="left" text={created ? 'Mở lô task này ở màn Tạo hàng loạt của Task board để xem các issue đã tạo trên Jira.' : 'Mở lô ở màn Tạo hàng loạt của Task board: sửa lại rồi bấm tạo ở đó mới ghi lên Jira. Mở trang này chưa tạo gì.'} />
              </>
            )}
            <button type="button" className={BTN} disabled={busy} onClick={run} title={created ? 'Đã có task được tạo — giữ nguyên lô; subtask mới thêm vào lô, subtask đã tạo mà đổi nội dung thành đề xuất sửa' : 'Viết lại bản chia (lô cũ chưa tạo gì sẽ được thay)'}>
              Chia lại
            </button>
            <Help text="Chạy lại agent chia task (tốn chi phí) theo tài liệu / quyết định mới nhất. Nếu lô chưa tạo gì trên Jira thì bị thay. Nếu đã tạo thì lô giữ nguyên: subtask mới được thêm vào lô (chờ bạn tạo), subtask đã tạo mà đổi nội dung hiện thành «đề xuất sửa» để bạn cập nhật lên Jira hoặc bỏ qua. Không tự sửa gì trên Jira." />
            <Link href={`/m/coding/t/${plan.id}`} className={BTN_GHOST}>
              Trao đổi với agent
            </Link>
          </>
        )}
        {msg && <span className="text-[12px] text-crit">{msg}</span>}
      </div>
      {plan?.state === 'question' && plan.result?.question && (
        <div className="rounded-md border border-warn/40 bg-warn-soft px-3 py-2 text-[12.5px]">
          Agent hỏi: {plan.result.question} —{' '}
          <Link href={`/m/coding/t/${plan.id}`} className="font-semibold underline">
            trả lời
          </Link>
        </div>
      )}
      {plan?.result?.summary && plan.state !== 'running' && <p className="text-[12.5px] text-ink-2">{plan.result.summary}</p>}
      {!data && !loadErr && <div className="text-[12.5px] text-ink-3">Đang tải bảng chia task…</div>}
      {loadErr && (
        <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-crit">
          {loadErr}
          <button type="button" className={BTN} onClick={() => void load()}>
            Thử lại
          </button>
        </div>
      )}
      {data && data.edits.length > 0 && <PlanEdits featureId={f.id} edits={data.edits} from={plan ? undefined : data.from} onDone={load} />}
      {pick.size > 0 && (
        // Ticked subtasks: one code task for all of them — said where the ticks are, not under the table.
        <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 rounded-md border border-accent/40 bg-accent-soft px-3 py-2 text-[12.5px]">
          <span>
            Đã chọn <b>{picked.length}</b> subtask: <span className="font-mono">{picked.map((r) => r.key).join(', ')}</span> — làm chung một task (một nhánh, một PR).
          </span>
          {!pickOk && (
            <span className="text-warn">
              {picked.length < 2 ? 'Chọn thêm ít nhất 1 subtask nữa.' : picked.some((r) => r.repo !== picked[0].repo) ? 'Các subtask phải cùng một repo.' : picked.some((r) => holderOf(r.key)) ? 'Có subtask member khác đã nhận.' : 'Có subtask đã có task code.'}
            </span>
          )}
          <span className="ml-auto flex gap-2">
            <span className="inline-flex items-center gap-1.5">
            <button type="button" disabled={!pickOk || busy} onClick={() => take(picked)} className={BTN_PRI}>
              Nhận {picked.length} subtask → Task &amp; code
            </button>
            <Help text="Nhận các subtask đã chọn (gán cho bạn trên Jira, cả team thấy bạn đã nhận) rồi sang bước 6 «Task & code» với form task mới điền sẵn: mã các subtask (làm chung một nhánh, một PR), tên, repo và các task phải đợi. Task code chưa lưu cho tới khi bạn xác nhận. Các subtask phải cùng repo, chưa có task code và chưa ai nhận." />
            </span>
            <button type="button" className={BTN} onClick={() => setPick(new Set())}>
              Bỏ chọn
            </button>
          </span>
        </div>
      )}
      {data && data.rows.length > 0 && (
        <section className="overflow-x-auto rounded-[9px] border border-line bg-surface">
          <div className="min-w-[760px]">
            {data.rows.map((r) =>
              r.parent ? (
                <div key={r.id} className="border-t border-line bg-surface-2/60 px-4 py-2 text-[13px] font-semibold first:border-t-0">
                  {r.existingKey ? (
                    <>
                      Gắn vào <span className="font-mono">{r.existingKey}</span>
                    </>
                  ) : (
                    r.title
                  )}
                  {r.key && (
                    <a href={r.url ?? '#'} target="_blank" rel="noreferrer" className="ml-2 font-mono text-[12px] font-normal text-accent-ink">
                      {r.key} ↗
                    </a>
                  )}
                </div>
              ) : (
                <div key={r.id} className={'grid grid-cols-[18px_84px_minmax(0,1fr)_44px_96px_300px] items-center gap-3 border-t border-line px-4 py-2 text-[12.5px] ' + (r.include ? '' : 'opacity-50')}>
                  <input
                    type="checkbox"
                    aria-label={`Chọn ${r.key ?? r.title} để làm chung một task`}
                    disabled={!r.key || Boolean(taskOf(r.key)) || Boolean(holderOf(r.key))}
                    checked={pick.has(r.id)}
                    onChange={(e) => setPick((p) => { const n = new Set(p); if (e.target.checked) n.add(r.id); else n.delete(r.id); return n })}
                  />
                  {r.key ? (
                    <a href={r.url ?? '#'} target="_blank" rel="noreferrer" className="font-mono text-[12px] text-accent-ink">
                      {r.key} ↗
                    </a>
                  ) : (
                    <span className="text-ink-3">—</span>
                  )}
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate" title={r.description}>
                      {r.title}
                    </span>
                    {r.key && data?.assignees[r.key] !== undefined && <span className="truncate text-[11.5px] text-ink-3">Jira: {data.assignees[r.key] || 'chưa gán'}</span>}
                    {r.after.length > 0 && (
                      <span className="truncate text-[11.5px] text-ink-3">
                        đợi{' '}
                        {r.after.map((id) => {
                          const k = keyOfItem(id)
                          const done = taskOf(k)?.state === 'merged'
                          return (
                            <span key={id} className={'mr-1 font-mono ' + (done ? 'text-good' : 'text-warn')}>
                              {k || '?'}{done ? ' ✓' : ''}
                            </span>
                          )
                        })}
                      </span>
                    )}
                  </span>
                  <span className="text-ink-3">{r.points != null ? `${r.points} pt` : '—'}</span>
                  <span className="truncate text-ink-3">{r.repo || '—'}</span>
                  {taskOf(r.key) ? (
                    // Already a code task for this subtask (alone or done together with others): open it instead of making another.
                    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                      <Link href={`/m/coding/t/${taskOf(r.key)!.id}`} className={BTN_GHOST + ' text-center'}>
                        Mở task
                      </Link>
                      {taskOf(r.key)!.fromTeam && !taskOf(r.key)!.jiraMine?.[r.key!] && !Object.values(taskOf(r.key)!.jiraMine ?? {}).includes(r.key!) && (
                        <button type="button" disabled={busy} onClick={() => openStage(r)} className={BTN_GHOST + ' !px-1.5 text-[11.5px]'} title="Mở task cha và subtask của bạn cho phần làm tiếp (link với bản gốc) để log work">
                          Tạo công đoạn tiếp theo
                        </button>
                      )}
                      {taskOf(r.key)!.jiraMine?.[r.key!] && (
                        <span className="font-mono text-[11.5px] text-accent-ink" title={`${r.key} đã có log work của người cũ nên vẫn giao cho họ; phần bạn làm log vào ${taskOf(r.key)!.jiraMine![r.key!]} (đã link với ${r.key})`}>
                          bạn: {taskOf(r.key)!.jiraMine![r.key!]}
                        </span>
                      )}
                    </span>
                  ) : holderOf(r.key) ? (
                    // A teammate holds it: who, and how far (their code task's state when they have one).
                    <span className="inline-flex flex-wrap items-center gap-1.5 whitespace-nowrap text-[12px]">
                      <span className="rounded bg-blue-soft px-1.5 py-[1px] text-[11px] font-semibold text-blue-ink">{holderOf(r.key)!.member}</span>
                      {holderOf(r.key)!.left ? (
                        // Left the work: their agent stopped for good — nothing to wait on or answer there, carry it on here.
                        <span className="rounded bg-surface-2 px-1.5 py-[1px] text-[11px] font-semibold text-ink-2" title={`Trạng thái lúc ${holderOf(r.key)!.member} rời: ${holderOf(r.key)!.state ?? 'đã nhận'}`}>
                          đã rời
                        </span>
                      ) : holderOf(r.key)!.state ? (
                        <StatePill s={holderOf(r.key)!.state as TaskView['state']} mode="code" who={holderOf(r.key)!.member} />
                      ) : (
                        <span className="text-ink-3">đã nhận</span>
                      )}
                      {holderOf(r.key)!.state !== 'merged' && (
                        <>
                          <button type="button" disabled={busy} onClick={() => takeOverRow(r)} className={BTN_GHOST + ' !px-1.5 text-[11.5px]'} title={`Làm tiếp phần của ${holderOf(r.key)!.member} ở máy bạn (cùng nhánh). Jira không đổi.`}>
                            Làm tiếp
                          </button>
                          <button type="button" disabled={busy} onClick={() => openStage(r)} className={BTN_GHOST + ' !px-1.5 text-[11.5px]'} title={`Làm tiếp, và mở task cha + subtask của bạn cho phần làm tiếp (link với bản gốc) để log work — bản gốc vẫn của ${holderOf(r.key)!.member}`}>
                            Tạo công đoạn tiếp theo
                          </button>
                        </>
                      )}
                      {holderOf(r.key)!.state === 'question' && !holderOf(r.key)!.left && holderOf(r.key)!.taskId && (
                        <button
                          type="button"
                          className={BTN_GHOST + ' !px-1.5 text-[11.5px]'}
                          title={`Xem câu agent của ${holderOf(r.key)!.member} đang hỏi và trả lời thay (mục «Member khác đang làm»)`}
                          onClick={() => {
                            // Teammates' code tasks show at step 6: go there, to the question.
                            const id = `mate-ask-${holderOf(r.key)!.member}-${holderOf(r.key)!.taskId}`
                            const el = document.getElementById(id)
                            if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' })
                            else window.location.href = `/m/coding/${f.id}?step=tasks#${id}`
                          }}
                        >
                          Trả lời
                        </button>
                      )}
                    </span>
                  ) : r.key ? (
                    // A full load: the page reads ?step= and ?add= when it opens.
                    pick.has(r.id) ? (
                      // Ticked: this row is part of the combined task.
                      <button type="button" disabled={!pickOk || busy} onClick={() => take(picked)} className={BTN_PRI + ' text-center'}>
                        Nhận {picked.length} → Task &amp; code
                      </button>
                    ) : minePick(r.key) ? (
                      <span className="inline-flex items-center gap-1.5">
                        <button type="button" disabled={busy} onClick={() => take([r])} className={BTN + ' text-center'} title="Bạn đã nhận subtask này: mở form task code điền sẵn">
                          Tạo task code
                        </button>
                        <button type="button" disabled={busy} onClick={() => giveBack(r.key!)} className={BTN_GHOST + ' !px-1.5 text-[11.5px]'} title="Trả lại để member khác nhận (assignee trên Jira giữ nguyên)">
                          Trả lại
                        </button>
                      </span>
                    ) : (
                      <button type="button" disabled={busy} onClick={() => take([r])} className={BTN + ' text-center'} title="Gán subtask này cho bạn trên Jira, cả team thấy bạn đã nhận, rồi mở form task code — muốn làm chung thì tick các subtask rồi bấm «Nhận N subtask → Task & code»">
                        Nhận làm
                      </button>
                    )
                  ) : (
                    <span className="text-[11.5px] text-ink-3">chưa tạo trên Jira</span>
                  )}
                </div>
              ),
            )}
          </div>
        </section>
      )}
      {created && subtasks.some((r) => r.key) && (
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-ink-3">
          <span>Subtask đã có mã Jira: bấm «Nhận làm» để gán cho bạn trên Jira (cả team thấy bạn đã nhận) và mở form task điền sẵn mã, tên, repo và task phải đợi. Tick nhiều subtask cùng repo rồi bấm «Nhận N subtask → Task &amp; code» để làm chung một task ở bước 6 (một nhánh, một PR). Subtask member khác đã nhận hiện tên họ.</span>
          {!data?.hasWaits && plan && plan.state !== 'running' && (
            <button type="button" className={BTN} disabled={busy} onClick={askWaits} title="Agent chia task xem subtask nào phải đợi subtask nào merge (kể cả repo khác) — bản chia giữ nguyên">
              Nhờ agent xác định phụ thuộc
            </button>
          )}
          {!data?.hasWaits && plan && plan.state !== 'running' && <Help text="Gửi agent chia task một lượt (tốn chi phí) chỉ để xác định subtask nào phải đợi subtask nào merge (kể cả repo khác). Bản chia và Jira giữ nguyên; xong thì cột «đợi» tự hiện." />}
          {waitMsg && <span className="text-ink-2">{waitMsg}</span>}
        </div>
      )}
    </>
  )
}

/** A document already on Confluence (written before this module): use that page instead of writing a new one. */
function ImportDocPage({ featureId, repoId, kind }: { featureId: number; repoId: string; kind: 'spec' | 'tdd' }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [url, setUrl] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  if (!open)
    return (
      <>
        <button type="button" className={BTN_GHOST} onClick={() => setOpen(true)} title="Tài liệu đã viết sẵn trên Confluence: lấy trang đó làm tài liệu này, cập nhật sau ghi vào chính trang đó">
          Dùng trang Confluence có sẵn…
        </button>
        <Help text="Mở ô dán link trang Confluence đã viết sẵn để lấy làm tài liệu này thay vì cho agent viết mới. Chưa đọc / ghi gì cho tới khi bấm «Dùng trang này»." />
      </>
    )
  return (
    <div className="flex w-full flex-col gap-1.5 rounded-md border border-line px-2.5 py-2 text-[12.5px]">
      <input value={url} onChange={(e) => setUrl(e.target.value)} autoFocus placeholder={`Link trang ${kind === 'spec' ? 'mô tả chức năng' : 'TDD'} có sẵn trên Confluence`} className={INPUT + ' text-[12.5px]'} aria-label="Link trang Confluence" />
      <span className="text-[11.5px] text-ink-3">App đọc trang (không ghi gì), lấy làm bản hiện tại của tài liệu và nhớ trang này là nơi đăng. Sau đó agent đối chiếu với bản phân tích &amp; code để cập nhật chỗ thiếu / lệch; đăng lại vẫn qua review, duyệt từng phần và xác nhận.</span>
      <div className="flex items-center gap-2">
        <button
          type="button"
          className={BTN_PRI}
          disabled={busy || !url.trim()}
          onClick={() =>
            start(async () => {
              const r = await importDocPageAction(featureId, repoId, kind, url)
              setMsg(r.message)
              if (r.ok && r.taskId) router.push(`/m/coding/t/${r.taskId}`)
            })
          }
        >
          {busy ? 'Đang đọc trang…' : 'Dùng trang này'}
        </button>
        <Help align="left" text="Đọc trang Confluence (không ghi gì lên đó), lưu nội dung + ảnh làm bản hiện tại của tài liệu trong thư mục chung và nhớ trang này là nơi đăng, rồi mở trang tài liệu. Trang trống thì chỉ đặt làm nơi đăng." />
        <button type="button" className={BTN_GHOST} disabled={busy} onClick={() => setOpen(false)}>
          Huỷ
        </button>
        {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
      </div>
    </div>
  )
}

/**
 * Where a document goes on Confluence, set any time (before it is written,
 * too): a page to update, or the parent of a new page. Publishing still waits
 * for a clean review, every part approved, and the confirm dialog.
 */
function DocTarget({ task: t }: { task: TaskView }) {
  const router = useRouter()
  const pub = t.publish
  const target = pub?.target
  const [edit, setEdit] = useState(false)
  const [mode, setMode] = useState<'update' | 'create'>(target?.mode ?? 'update')
  const [url, setUrl] = useState(target?.url ?? '')
  const [title, setTitle] = useState(target?.newTitle ?? '')
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  if (!pub?.pageId && t.mateDoc && !edit) {
    return (
      <div className="flex w-full items-center gap-2 pl-1 text-[12px] text-ink-3">
        <span>Confluence ({t.mateDoc.by} đăng):</span>
        <a href={t.mateDoc.url} target="_blank" rel="noreferrer" className="truncate text-accent-ink hover:underline">
          {t.mateDoc.title} (bản {t.mateDoc.version}) ↗
        </a>
      </div>
    )
  }
  if (pub?.pageId && pub.url && !edit) {
    return (
      <div className="flex w-full items-center gap-2 pl-1 text-[12px] text-ink-3">
        <span>Confluence:</span>
        <a href={pub.url} target="_blank" rel="noreferrer" className="truncate text-accent-ink hover:underline">
          {pub.title} (bản {pub.version}) ↗
        </a>
      </div>
    )
  }
  if (!edit) {
    return (
      <div className="flex w-full flex-wrap items-center gap-2 pl-1 text-[12px] text-ink-3">
        <span>Đăng lên:</span>
        {target ? (
          <a href={target.url} target="_blank" rel="noreferrer" className="truncate text-accent-ink hover:underline">
            {target.mode === 'update' ? `cập nhật “${target.pageTitle}”` : `trang con mới${target.newTitle ? ` “${target.newTitle}”` : ''} dưới “${target.pageTitle}”`} ↗
          </a>
        ) : (
          <span>chưa chọn trang Confluence</span>
        )}
        <button type="button" className={BTN_GHOST + ' text-[12px]'} onClick={() => setEdit(true)}>
          {target ? 'Đổi' : 'Chọn trang…'}
        </button>
        <Help text="Mở ô chọn nơi đăng tài liệu trên Confluence: cập nhật một trang có sẵn hoặc tạo trang con mới dưới một trang. Chỉ ghi lại trang đích — đăng thật ở màn tài liệu." />
        {msg && <span className="text-ink-2">{msg}</span>}
      </div>
    )
  }
  return (
    <div className="flex w-full flex-col gap-1.5 rounded-md border border-line px-2.5 py-2 text-[12.5px]">
      <div className="flex gap-2">
        {(['update', 'create'] as const).map((m) => (
          <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)} className={'h-[26px] rounded-full border px-2.5 text-[12px] ' + (mode === m ? 'border-accent text-accent-ink' : 'border-line text-ink-3')}>
            {m === 'update' ? 'Cập nhật trang có sẵn' : 'Tạo trang con mới'}
          </button>
        ))}
      </div>
      <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder={mode === 'update' ? 'Link trang Confluence sẽ cập nhật' : 'Link trang cha (trang mới nằm dưới trang này)'} className={INPUT + ' text-[12.5px]'} aria-label="Link Confluence" />
      {mode === 'create' && <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Tiêu đề trang mới (trống = theo tiêu đề tài liệu)" className={INPUT + ' text-[12.5px]'} aria-label="Tiêu đề trang mới" />}
      <div className="flex items-center gap-2">
        <button
          type="button"
          className={BTN_PRI}
          disabled={busy || !url.trim()}
          onClick={() =>
            start(async () => {
              const r = await setDocTargetAction(t.id, { mode, url, newTitle: title })
              setMsg(r.message)
              if (r.ok) {
                setEdit(false)
                router.refresh()
              }
            })
          }
        >
          Lưu
        </button>
        <Help align="left" text="Đọc link Confluence để kiểm tra trang rồi lưu làm trang đích của tài liệu này (trong DB của app). Không ghi gì lên Confluence — đăng thật ở màn tài liệu, sau khi review sạch, duyệt đủ phần và xác nhận." />
        {target && (
          <>
            <button
              type="button"
              className={BTN_GHOST}
              disabled={busy}
              onClick={() =>
                start(async () => {
                  const r = await setDocTargetAction(t.id, { mode, url: '' })
                  setMsg(r.message)
                  setEdit(false)
                  router.refresh()
                })
              }
            >
              Bỏ trang đích
            </button>
            <Help align="left" text="Xoá trang đích đã chọn của tài liệu này (chỉ trong app) — trang trên Confluence không bị đụng." />
          </>
        )}
        <button type="button" className={BTN_GHOST} onClick={() => setEdit(false)}>
          Huỷ
        </button>
        <span className="text-[11.5px] text-ink-3">Chỉ ghi lại trang đích — đăng thật ở màn tài liệu, sau khi review sạch, duyệt đủ phần và xác nhận.</span>
        {msg && <span className="text-[12px] text-crit">{msg}</span>}
      </div>
    </div>
  )
}

/**
 * What the functional description is written after, right where it is
 * written: Confluence pages as templates, a Code review template, the
 * language. The same settings as Cấu hình → Mẫu tài liệu (for every work).
 */
function SpecTemplateBox() {
  const [data, setData] = useState<Awaited<ReturnType<typeof specTemplatesAction>> | null>(null)
  const [url, setUrl] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const load = useCallback(async () => setData(await specTemplatesAction()), [])
  useEffect(() => {
    void load()
  }, [load])
  if (!data?.ok) return null
  const pages = data.pages ?? []
  const templates = data.templates ?? []
  const none = !pages.length && !data.templateId
  return (
    <section aria-labelledby="spec-tpl-h" className={'flex flex-col gap-2 rounded-md border px-3 py-2.5 ' + (none ? 'border-warn/40 bg-warn-soft' : 'border-line bg-surface-2')}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 id="spec-tpl-h" className="text-[13px] font-semibold">
          Mẫu &amp; cách viết
        </h3>
        <span className="text-[12px] text-ink-3">dùng cho mọi việc — agent viết bắt chước cấu trúc, cách viết; reviewer soát theo mẫu</span>
      </div>
      {none && <span className="text-[12px]">Chưa có mẫu nào: agent chỉ viết theo hướng dẫn US–AC chung. Dán link một trang mô tả chức năng có sẵn trên Confluence để agent viết theo.</span>}
      {pages.map((p) => (
        <div key={p.pageId} className="flex items-center gap-2 text-[12.5px]">
          <span className="rounded bg-blue-soft px-1.5 py-[1px] text-[11px] font-medium text-blue-ink">Confluence</span>
          <a href={p.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate hover:text-accent-ink hover:underline">
            {p.title} ↗
          </a>
          <button
            type="button"
            className={BTN_GHOST + ' text-[12px]'}
            disabled={busy}
            title="Tải lại trang (khi trang mẫu trên Confluence vừa được sửa)"
            onClick={() =>
              start(async () => {
                const r = await addTemplatePageAction({ kind: 'spec', repoId: '', url: p.url })
                setMsg(r.message)
                await load()
              })
            }
          >
            Tải lại
          </button>
          <Help text="Đọc lại trang mẫu từ Confluence và ghi đè bản lưu trên máy này — dùng khi trang mẫu vừa được sửa. Không ghi gì lên Confluence." />
          <button
            type="button"
            className={BTN_GHOST + ' text-[12px]'}
            disabled={busy}
            onClick={() =>
              start(async () => {
                const r = await removeTemplatePageAction({ kind: 'spec', repoId: '', pageId: p.pageId })
                setMsg(r.message)
                await load()
              })
            }
          >
            Bỏ
          </button>
          <Help text="Bỏ trang này khỏi danh sách mẫu mô tả chức năng (cấu hình chung cho mọi việc) và xoá bản lưu trên máy. Trang Confluence không bị đụng." />
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Link trang Confluence làm mẫu (mô tả chức năng có sẵn)" className={INPUT + ' min-w-[260px] flex-1 text-[12.5px]'} aria-label="Link trang mẫu" />
        <button
          type="button"
          className={BTN}
          disabled={busy || !url.trim()}
          onClick={() =>
            start(async () => {
              const r = await addTemplatePageAction({ kind: 'spec', repoId: '', url })
              setMsg(r.message)
              if (r.ok) setUrl('')
              await load()
            })
          }
        >
          {busy ? 'Đang tải trang…' : 'Thêm mẫu'}
        </button>
        <Help text="Đọc trang Confluence (chỉ đọc), lưu thành mẫu trên máy này và thêm vào cấu hình chung — agent viết mô tả chức năng của mọi việc bắt chước cấu trúc, cách viết của mẫu; reviewer soát theo mẫu." />
      </div>
      <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
        <label className="flex items-center gap-1.5">
          <span className="whitespace-nowrap text-ink-3">Mẫu Code review</span>
          <select
            value={data.templateId ?? ''}
            disabled={busy}
            onChange={(e) =>
              start(async () => {
                const r = await setSpecTemplateAction({ templateId: e.target.value })
                setMsg(r.message)
                await load()
              })
            }
            className={INPUT + ' max-w-[260px] py-1 text-[12.5px]'}
          >
            <option value="">Không dùng</option>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1.5">
          <span className="whitespace-nowrap text-ink-3">Ngôn ngữ</span>
          <select
            value={data.lang ?? 'vi'}
            disabled={busy}
            onChange={(e) =>
              start(async () => {
                const r = await setSpecTemplateAction({ lang: e.target.value as 'vi' | 'en' })
                setMsg(r.message)
                await load()
              })
            }
            className={INPUT + ' py-1 text-[12.5px]'}
          >
            <option value="vi">Tiếng Việt</option>
            <option value="en">English</option>
          </select>
        </label>
        {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
      </div>
      <span className="text-[11.5px] text-ink-3">Tài liệu tham khảo riêng của việc này (đặc tả khách, thiết kế web…) thêm ở bước 1 “Mô tả &amp; tài liệu”. Bản đã viết thì góp ý theo từng phần để sửa cách viết.</span>
    </section>
  )
}

function SpecPanel({ feature: f, tasks, gaps = [], noMockup = {}, noSpec = {}, activity = {}, team = [], remock = [] }: { noSpec?: NonNullable<FeatureSteps['noSpec']>; feature: FeatureInfo; tasks: TaskView[]; gaps?: MockupGap[]; noMockup?: Record<string, string[]>; activity?: Record<string, MockupActivity>; team?: TeamTaskView[]; remock?: Remock }) {
  const router = useRouter()
  const [busy, start] = useTransition()
  const [msg, setMsg] = useState('')
  const [preset, setPreset] = useState<{ repoId: string; note: string; at: number } | null>(null)
  const apps = f.repos.filter((r) => !isLibraryRepo(r.name))
  return (
    <section className={CARD + ' flex flex-col gap-2.5'}>
      <p className="text-[12.5px] text-ink-2">
        Mỗi app một tài liệu (UI hai app có thể khác nhau — mỗi tài liệu bám thiết kế của app đó). User Story “Là &lt;vai trò&gt;, tôi muốn &lt;…&gt; để &lt;…&gt;” kèm Acceptance Criteria kiểm tra được. Agent đọc bản phân tích, tài liệu ở bước 1, code và ảnh màn hình của đúng app, và mẫu bên dưới. Repo thư viện (SDK) không có mô tả chức năng riêng.
      </p>
      <SpecTemplateBox />
      <h3 className="mt-1 text-[13px] font-semibold">1. Tài liệu (chữ trước)</h3>
      {apps.map((r) => {
        const t = tasks.find((x) => x.mode === 'doc' && x.docKind === 'spec' && x.repoId === r.repoId)
        const off = noSpec[r.name]
        const setOff = (skip: boolean) =>
          start(async () => {
            const res = await setNoSpecAction(f.id, r.name, skip)
            setMsg(res.ok ? '' : res.message)
            router.refresh()
          })
        if (off)
          return (
            <div key={r.repoId} className="flex flex-wrap items-center gap-2 text-[12.5px]">
              <span className="min-w-0 flex-1 truncate font-medium text-ink-3">{r.name}</span>
              <span className="rounded-full bg-surface-2 px-2 py-[1px] text-[12px] text-ink-2" title={`${off.by} chọn lúc ${new Date(off.at).toLocaleString('vi-VN')}`}>
                Không cần mô tả chức năng
              </span>
              {t && (
                <Link href={`/m/coding/t/${t.id}`} className={BTN}>
                  Mở
                </Link>
              )}
              <button type="button" className={BTN} disabled={busy} onClick={() => setOff(false)}>
                Cần mô tả lại
              </button>
              <Help text="Bước «Mô tả chức năng» lại chờ tài liệu và mockup của app này." />
            </div>
          )
        return (
          <div key={r.repoId} className="flex flex-wrap items-center gap-2 text-[12.5px]">
            <span className="min-w-0 flex-1 truncate font-medium">{r.name}</span>
            {!t?.publish?.hash && t?.state !== 'running' && t?.state !== 'reviewing' && (
              <span className="inline-flex items-center gap-1.5">
                <button type="button" className={BTN_GHOST + ' text-[12px]'} disabled={busy} onClick={() => setOff(true)}>
                  Không cần mô tả
                </button>
                <Help text={`App ${r.name} không cần mô tả chức năng trong việc này: bước «Mô tả chức năng» không chờ tài liệu và mockup của app này nữa (app khác vẫn phải xong). Bản nháp đang có giữ nguyên. Ghi vào quyết định của việc và chia sẻ với team; bấm «Cần mô tả lại» để bỏ.`} />
              </span>
            )}
            {t ? (
              <>
                <StatePill s={t.state} mode={t.mode} blocked={t.result?.status === 'blocked'} docStage={t.docStage} docReview={t.docReview} mockup={t.uiMockup} cases={!!t.casesPrev} />
                <HoldChip task={t} />
                {t.publish?.url && (
                  <a href={t.publish.url} target="_blank" rel="noreferrer" className="text-[12px] text-accent-ink hover:underline">
                    Confluence ↗
                  </a>
                )}
                <Link href={`/m/coding/t/${t.id}`} className={BTN_PRI}>
                  Mở tài liệu
                </Link>
                <OwnerOf task={t} team={team} />
              </>
            ) : team.some((x) => (x.repoId !== '' && x.repoId === r.repoId) || x.repo.toLowerCase() === r.name.toLowerCase()) ? (
              <MateDoc task={team.find((x) => (x.repoId !== '' && x.repoId === r.repoId) || x.repo.toLowerCase() === r.name.toLowerCase())!} />
            ) : (
              <span className="inline-flex items-center gap-1.5">
              <button
                type="button"
                className={BTN}
                disabled={busy}
                onClick={() =>
                  start(async () => {
                    const res = await specTaskAction(f.id, r.repoId)
                    if (res.taskId) router.push(`/m/coding/t/${res.taskId}`)
                    else setMsg(res.message)
                  })
                }
              >
                Viết mô tả chức năng
              </button>
              <Help text={`Tạo task tài liệu «Mô tả chức năng ${r.name}» và chạy agent viết ngay (tốn chi phí), rồi mở trang tài liệu. Agent viết → tự review → bạn duyệt từng phần mới đăng Confluence.`} />
              </span>
            )}
            {!t && <ImportDocPage featureId={f.id} repoId={r.repoId} kind="spec" />}
            {t && <DocTarget task={t} />}
          </div>
        )
      })}
      {msg && <span className="text-[12px] text-crit">{msg}</span>}
      <h3 id="mockups" className="mt-2 scroll-mt-4 text-[13px] font-semibold">2. Màn hình cần thiết kế / chỉnh sửa &amp; mockup</h3>
      {gaps.length > 0 && (
        // One line: how many, per app; each screen is marked in the list below.
        <div className="flex items-center gap-2 rounded-md border border-crit/40 bg-crit-soft px-3 py-1.5 text-[12.5px]" title="Mỗi màn: “Làm mockup” → chốt phương án → ảnh tự chèn vào tài liệu. Màn không cần hình thì bấm “Không cần mockup”.">
          <span aria-hidden className="text-crit">⚠</span>
          <span className="min-w-0 flex-1 truncate">
            <b>
              {[gaps.some((g) => !g.unplaced.length) ? `Còn ${gaps.filter((g) => !g.unplaced.length).length} màn chưa có mockup` : '', gaps.some((g) => g.unplaced.length) ? `${gaps.filter((g) => g.unplaced.length).length} màn có ảnh chưa chèn vào tài liệu (mở màn → «Nhờ agent chèn vào tài liệu»)` : ''].filter(Boolean).join(' · ')}
            </b>{' '}
            <span className="text-ink-2">
              ({[...new Set(gaps.map((g) => g.app))].map((app) => `${app} ${gaps.filter((g) => g.app === app).length}`).join(', ')}) — các bước sau đang khoá mềm
            </span>
          </span>
        </div>
      )}
      {apps.some((r) => !noSpec[r.name]) && <ScreensPanel feature={{ ...f, repos: f.repos.filter((r) => !noSpec[r.name]) }} tasks={tasks} gaps={gaps} noMockup={noMockup} activity={activity} remock={remock} onMockup={(repoId, note) => setPreset({ repoId, note, at: Date.now() })} />}
      <UiMockupForm feature={f} tasks={tasks} preset={preset} />
    </section>
  )
}

/**
 * The screens to design or change, per app: from the app's functional
 * description once written (the agent refines them there), else from the
 * analysis. Each one: ask the description's agent for design options, or
 * code a UI mockup for it.
 */
function ScreensPanel({ feature: f, tasks, gaps = [], noMockup = {}, activity = {}, remock = [], onMockup }: { feature: FeatureInfo; tasks: TaskView[]; gaps?: MockupGap[]; noMockup?: Record<string, string[]>; activity?: Record<string, MockupActivity>; remock?: Remock; onMockup: (repoId: string, note: string) => void }) {
  const router = useRouter()
  // An agent at work on a screen: the list follows it.
  const live = Object.values(activity).some((a) => a.state === 'sketching' || a.state === 'coding' || a.state === 'queued')
  usePoll(live, 8000)

  const [busy, start] = useTransition()
  const [msg, setMsg] = useState('')
  const analysis = tasks.find((t) => t.mode === 'analyze')?.result?.screens ?? []
  const apps = f.repos.filter((r) => !isLibraryRepo(r.name))
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
  const rows = apps.map((r) => {
    const spec = tasks.find((x) => x.mode === 'doc' && x.docKind === 'spec' && x.repoId === r.repoId)
    const fromSpec = spec?.result?.screens ?? []
    return { app: r, spec, source: fromSpec.length ? 'spec' : 'analysis', screens: fromSpec.length ? fromSpec : analysis.filter((x) => same(x.app, r.name) || (apps.length === 1 && !x.app)) }
  })
  if (rows.every((x) => !x.screens.length)) {
    return (
      <p className="rounded-md border border-line bg-surface-2 px-3 py-2 text-[12.5px] text-ink-2">
        Chưa có danh sách màn hình. Viết mô tả chức năng trước — agent liệt kê các màn cần thiết kế mới / chỉnh sửa của từng app, rồi làm mockup từng màn ở đây. (Bản phân tích từ nay cũng liệt kê màn; bản cũ chưa có.)
      </p>
    )
  }
  return (
    <div className="flex flex-col gap-2.5">
      {rows.map(({ app, spec, source, screens }) => (
        <div key={app.repoId} className="flex flex-col gap-1.5 rounded-md border border-line px-3 py-2.5">
          <div className="flex items-center gap-2 text-[12.5px]">
            <span className="font-semibold">{app.name}</span>
            <span className="text-ink-3">{screens.length ? `${screens.length} màn · theo ${source === 'spec' ? 'mô tả chức năng' : 'bản phân tích (mô tả chức năng sẽ chỉnh lại)'}` : 'chưa có'}</span>
            {source === 'spec' && screens.length > 0 && (() => {
              const gap = (n: string) => gaps.some((g) => g.repoId === app.repoId && same(g.screen, n))
              const skip = (n: string) => (noMockup[app.name] ?? []).some((x) => same(x, n))
              const done = screens.filter((x) => !gap(x.name) && !skip(x.name)).length
              const need = screens.filter((x) => !skip(x.name)).length
              return (
                <span className={'rounded px-1.5 py-[1px] text-[11px] font-semibold ' + (done === need ? 'bg-good-soft text-good' : 'bg-surface-2 text-ink-2')} title="Màn có ảnh mockup đã chốt và đã nằm trong mô tả chức năng / số màn cần mockup">
                  {done === need ? `✓ đủ mockup trong tài liệu (${done}/${need})` : `mockup đã vào tài liệu ${done}/${need}`}
                </span>
              )
            })()}
          </div>
          {screens.map((sc, i) => {
            const detail = `/m/coding/${f.id}/mockup?${new URLSearchParams({ repo: app.repoId, screen: sc.name })}`
            return (
              <div key={i} className="flex flex-wrap items-center gap-2 border-t border-line pt-1.5 text-[12.5px] first-of-type:border-t-0">
                <span className={'rounded px-1.5 py-[1px] text-[11px] font-semibold ' + (sc.change === 'new' ? 'bg-accent-soft text-accent-ink' : 'bg-warn-soft text-warn')}>{sc.change === 'new' ? 'Mới' : 'Sửa'}</span>
                <div className="min-w-0 flex-1">
                  {/* Name and state only; what the screen shows, its states and how to reach it open on click. */}
                  <Link href={detail} className="flex w-full min-w-0 items-center gap-1.5 text-left font-medium hover:text-accent-ink" title={sc.what}>
                    <span className="min-w-0 truncate">{sc.name}</span>
                    {(() => {
                      const a = activity[`${app.repoId}:${sc.name.trim().toLowerCase()}`]
                      if (!a) return null
                      const A = {
                        sketching: { cls: 'bg-accent-soft text-accent-ink', text: 'agent đang phác thảo…', dot: true },
                        coding: { cls: 'bg-accent-soft text-accent-ink', text: 'agent đang code mockup…', dot: true },
                        queued: { cls: 'bg-blue-soft text-blue-ink', text: 'đang xếp hàng chờ agent', dot: false },
                        question: { cls: 'bg-warn-soft text-warn', text: '❓ agent đang hỏi bạn', dot: true },
                        'choose-sketch': { cls: 'bg-warn-soft text-warn', text: 'chờ bạn chốt phác thảo', dot: false },
                        'choose-mockup': { cls: 'bg-warn-soft text-warn', text: 'chờ bạn chốt mockup', dot: false },
                        recheck: { cls: 'bg-warn-soft text-warn', text: `⚠ cần kiểm tra lại · ${a.rules?.length ?? 0} quy ước mới`, dot: false },
                        review: { cls: 'bg-warn-soft text-warn', text: `mockup làm lại xong — chốt ở task ${a.taskId}`, dot: false },
                        'not-started': { cls: 'bg-warn-soft text-warn', text: 'mockup lại — chưa chạy agent', dot: false },
                      }[a.state]
                      return (
                        <span
                          className={'flex shrink-0 items-center gap-1 rounded px-1.5 py-[1px] text-[11px] font-semibold ' + A.cls}
                          title={a.state === 'recheck' ? `Màn này chốt trước khi có quy ước chung mới (chốt ở màn khác) — mở màn để nhờ agent kiểm tra hoặc bỏ qua:\n${(a.rules ?? []).map((r) => `• ${r}`).join('\n')}` : undefined}
                        >
                          {A.dot && <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-current" />}
                          {A.text}
                        </span>
                      )
                    })()}
                    {remock.some((r) => r.repoId === app.repoId && same(r.screen, sc.name)) && (
                      <span className="shrink-0 rounded bg-warn-soft px-1.5 py-[1px] text-[11px] font-semibold text-warn" title="Mô tả chức năng đổi chỗ có màn này sau khi mockup đã merge — mở màn xem UI có phải chỉnh không; phải chỉnh thì mockup lại.">
                        ⚠ mô tả đổi — xem cần mockup lại
                      </span>
                    )}
                    {source === 'spec' &&
                      (gaps.some((g) => g.repoId === app.repoId && same(g.screen, sc.name) && g.unplaced.length) ? (
                        <span className="shrink-0 rounded bg-warn-soft px-1.5 py-[1px] text-[11px] font-semibold text-warn">có ảnh — chưa chèn vào tài liệu</span>
                      ) : gaps.some((g) => g.repoId === app.repoId && same(g.screen, sc.name)) ? (
                        <span className="shrink-0 rounded bg-crit-soft px-1.5 py-[1px] text-[11px] font-semibold text-crit">thiếu mockup</span>
                      ) : (noMockup[app.name] ?? []).some((x) => same(x, sc.name)) ? (
                        <span className="shrink-0 rounded bg-surface-2 px-1.5 py-[1px] text-[11px] font-semibold text-ink-2">không cần mockup</span>
                      ) : activity[`${app.repoId}:${sc.name.trim().toLowerCase()}`] ? null : (
                        <span className="shrink-0 rounded bg-good-soft px-1.5 py-[1px] text-[11px] font-semibold text-good" title="Ảnh mockup đã chốt và đã chèn vào mô tả chức năng">✓ mockup đã vào tài liệu</span>
                      ))}
                  </Link>
                </div>
                <Link href={detail} className={BTN_PRI + ' shrink-0 !py-1 text-[12px]'} title="Mở trang của màn: mô tả đầy đủ, ảnh, ghi chú + ảnh đính kèm gửi cho agent mockup">
                  Làm mockup
                </Link>
                <Help text="Mở trang của màn này: mô tả đầy đủ, ảnh, phác thảo / code mockup với agent. Bấm ở đây chưa chạy agent." />
                {/* Screens listed by the analysis (no description of this app yet) can be ruled out too, before any picture exists. */}
                {(source === 'analysis' || gaps.some((g) => g.repoId === app.repoId && same(g.screen, sc.name)) || (noMockup[app.name] ?? []).some((x) => same(x, sc.name))) && (
                  <button
                    type="button"
                    className={BTN + ' !py-1 text-[12px]'}
                    disabled={busy}
                    title="Màn này không cần hình (chỉ đổi logic / một chữ trên màn đang có) — ghi quyết định, không tính thiếu nữa"
                    onClick={() =>
                      start(async () => {
                        const off = (noMockup[app.name] ?? []).some((x) => same(x, sc.name))
                        const r = await setNoMockupAction(f.id, app.name, sc.name, !off)
                        if (!r.ok) setMsg(r.message)
                        router.refresh()
                      })
                    }
                  >
                    {(noMockup[app.name] ?? []).some((x) => same(x, sc.name)) ? 'Cần mockup lại' : 'Không cần mockup'}
                  </button>
                )}
                {source === 'spec' && (gaps.some((g) => g.repoId === app.repoId && same(g.screen, sc.name)) || (noMockup[app.name] ?? []).some((x) => same(x, sc.name))) && (
                  <Help
                    text={
                      (noMockup[app.name] ?? []).some((x) => same(x, sc.name))
                        ? 'Bỏ đánh dấu «không cần mockup»: màn này lại tính là thiếu mockup và bước mô tả chức năng chờ nó.'
                        : 'Đánh dấu màn này không cần hình (chỉ đổi logic / một chữ trên màn đang có): lưu vào việc, ghi quyết định vào thư mục chung, không tính là thiếu mockup nữa.'
                    }
                  />
                )}

              </div>
            )
          })}
        </div>
      ))}
      {msg && <span className="text-[12px] text-crit">{msg}</span>}
    </div>
  )
}

/** Code the UI first on its own task branch, screenshot it, use the images in the functional description. */
function UiMockupForm({ feature: f, tasks, preset }: { feature: FeatureInfo; tasks: TaskView[]; preset?: { repoId: string; note: string; at: number } | null }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [repoId, setRepoId] = useState((f.repos.find((r) => !isLibraryRepo(r.name)) ?? f.repos[0])?.repoId ?? '')
  const [note, setNote] = useState('')
  const formRef = useRef<HTMLDivElement>(null)
  // A screen's "Code UI mockup": open the form filled for that screen.
  useEffect(() => {
    if (!preset) return
    setRepoId(preset.repoId)
    setNote(preset.note)
    setOpen(true)
    setTimeout(() => formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50)
  }, [preset])
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const existing = tasks.filter((t) => t.uiMockup)
  return (
    <div ref={formRef} className="flex flex-col gap-2 rounded-md border border-line px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[13px] font-medium">Ảnh minh hoạ</span>
        <span className="text-[12px] text-ink-3">Code UI trước vào source (task riêng) rồi chụp ảnh thật — hoặc để agent viết tài liệu tự vẽ wireframe nếu chưa code UI được.</span>
        {!open && (
          <button type="button" className={BTN + ' ml-auto'} onClick={() => setOpen(true)}>
            Code UI mockup (task riêng)…
          </button>
        )}
        {!open && <Help text="Mở form tạo task code UI mockup riêng (chọn repo, mô tả màn / trạng thái). Chưa tạo gì cho tới khi bấm tạo task." />}
      </div>
      {existing.map((t) => (
        <div key={t.id} className="flex items-center gap-2 text-[12.5px]">
          <span className="font-mono text-[12px] text-ink-3">{t.branch}</span>
          <StatePill s={t.state} mode={t.mode} blocked={t.result?.status === 'blocked'} docStage={t.docStage} docReview={t.docReview} mockup={t.uiMockup} cases={!!t.casesPrev} />
          <HoldChip task={t} />
          <Link href={`/m/coding/t/${t.id}`} className={BTN + ' ml-auto'}>
            Mở
          </Link>
        </div>
      ))}
      {open && (
        <div className="flex flex-col gap-2">
          {f.repos.length > 1 && (
            <select value={repoId} onChange={(e) => setRepoId(e.target.value)} className={INPUT + ' max-w-xs'} aria-label="Repo">
              {f.repos.map((r) => (
                <option key={r.repoId} value={r.repoId}>
                  {r.name}
                </option>
              ))}
            </select>
          )}
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} className={INPUT} placeholder="Màn / trạng thái cần ảnh, vd: màn Chỉnh sửa thư mục có mục Loại phòng chat — trạng thái mặc định, đã chọn 2 loại, loại bị chặn vì đã ở Ngoại trừ" aria-label="Mô tả mockup" />
          <p className="text-[11.5px] text-ink-3">
            Agent code UI theo đúng UI đang có với dữ liệu mẫu (không đụng logic), viết test chụp ảnh → app tự lấy ảnh vào docs/mockups/. Nhánh <span className="font-mono">ctalk/task/{f.jiraKey}_ui-mockup</span> — bạn quyết định giữ (commit) hay bỏ; không chặn thứ tự merge các task khác.
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className={BTN_PRI}
              disabled={busy || !note.trim()}
              onClick={() =>
                start(async () => {
                  const r = await uiMockupTaskAction(f.id, repoId, note)
                  if (r.id) router.push(`/m/coding/t/${r.id}?start=1`)
                  else setMsg(r.message)
                })
              }
            >
              Tạo task &amp; sang bước tạo nhánh
            </button>
            <Help align="left" text={`Lưu task code UI mockup (nhánh …task/${f.jiraKey}_ui-mockup trong repo đã chọn) rồi mở trang task để xác nhận tạo nhánh và cho agent chạy. Bấm ở đây chưa tạo nhánh, chưa chạy agent.`} />
            <button type="button" className={BTN_GHOST} onClick={() => setOpen(false)}>
              Huỷ
            </button>
            {msg && <span className="text-[12px] text-crit">{msg}</span>}
          </div>
        </div>
      )}
    </div>
  )
}

/** A teammate's document as their file says: on Confluence, or approved and waiting to be published. */
function mateStage(x: Pick<TeamTaskView, 'mode' | 'published' | 'approved'>): string | undefined {
  return x.mode !== 'doc' ? undefined : x.published ? 'published' : x.approved ? 'publish' : undefined
}

/**
 * When each teammate's status file was last written: what is shown here is as of then. Old (2 days+) while they are
 * working means their machine is not reaching the shared folder (Drive sync paused, another folder…).
 */
function MateFiles({ tasks }: { tasks: TeamTaskView[] }) {
  const files = [...new Map(tasks.map((t) => [t.member, t.fileAt])).entries()]
  const now = useNow(60)
  if (!files.length || now === null) return null
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-ink-3">
      {files.map(([member, at]) => {
        const old = at > 0 && now - at > 2 * 86_400
        return (
          <span key={member} className={old ? 'text-warn' : ''}>
            File của {member}: {at ? <Ago epoch={at} prefix="ghi lần cuối " /> : 'chưa rõ lúc ghi'}
            {old && ` — lâu chưa cập nhật: nếu ${member} vẫn đang làm, kiểm tra Google Drive trên máy họ còn đồng bộ và app đang mở đúng thư mục chung`}
          </span>
        )
      })}
    </div>
  )
}

/**
 * A document of this repo a teammate is writing (their status file): theirs, not one more to start here — who and
 * where it stands; taking it over is in «Member khác đang làm» below.
 */
function MateDoc({ task: x }: { task: TeamTaskView }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <span className="rounded bg-blue-soft px-1.5 py-[1px] text-[11px] font-semibold text-blue-ink">{x.member}</span>
      <StatePill s={x.state as TaskView['state']} mode={x.mode as TaskView['mode']} docStage={mateStage(x)} who={x.member} />
      <span className="text-[12px] text-ink-3">{x.member} đang làm — xem hoặc nhận làm tiếp ở «Member khác đang làm» bên dưới</span>
    </span>
  )
}

/**
 * A teammate's agent waits on a question: answered from here as they would (same rights). The answer reaches their
 * machine through this member's status file; their agent carries on with it.
 */
function MateAsk({ featureId, task: t }: { featureId: number; task: TeamTaskView }) {
  const router = useRouter()
  const [busy, start] = useTransition()
  const [text, setText] = useState('')
  const [msg, setMsg] = useState('')
  const id = `mate-ask-${t.member}-${t.id}`
  // Opened from the breakdown's «Trả lời»: brought into view once the list is drawn.
  useEffect(() => {
    if (window.location.hash === `#${id}`) document.getElementById(id)?.scrollIntoView({ block: 'center' })
  }, [id])
  const ask = askOf(t)
  if (!ask) return null
  const send = (said: string) => {
    if (!window.confirm(`Trả lời thay ${t.member}?\n\n«${said}»\n\nAgent của ${t.member} chạy tiếp với câu trả lời này khi Drive đồng bộ (máy ${t.member} cần app bản có tính năng này). Câu trả lời ghi trong trao đổi của task bên ${t.member}.`)) return
    start(async () => {
      const r = await answerMateAction(featureId, t.member, t.id, ask.at, said)
      setMsg(r.message)
      if (r.ok) setText('')
      router.refresh()
    })
  }
  return (
    <div id={id} className="flex scroll-mt-24 flex-col gap-1.5 rounded-md border border-warn/40 bg-warn-soft px-3 py-2">
      <div className="text-[12px] font-semibold text-warn">Agent của {t.member} đang hỏi — bạn trả lời thay được</div>
      <Markdown text={ask.text} />
      {ask.options.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {ask.options.map((o) => (
            <button key={o} type="button" className={BTN} disabled={busy} onClick={() => send(o)}>
              {o}
            </button>
          ))}
        </div>
      )}
      <div className="flex items-start gap-1.5">
        <textarea className={INPUT + ' min-h-[56px] flex-1'} placeholder={`Câu trả lời của bạn (thay ${t.member})…`} value={text} onChange={(e) => setText(e.target.value)} />
        <button type="button" className={BTN_PRI} disabled={busy || !text.trim()} onClick={() => send(text.trim())}>
          Trả lời thay {t.member}
        </button>
      </div>
      {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
    </div>
  )
}

/** Who works the task between machines: a teammate on this machine's task (or gave it back), or this machine gave it back. */
function HoldChip({ task: t }: { task: TaskView }) {
  if (t.handedBack)
    return (
      <span className="rounded bg-surface-2 px-1.5 py-[1px] text-[11px] text-ink-2" title="Agent ở máy này không chạy nữa — mở task, bấm «Nhận lại» nếu cần">
        đã trả lại cho {t.handedBack.to}
      </span>
    )
  const h = t.mateHold
  if (!h || h.resumed) return null
  return h.handedBack ? (
    <span className="rounded bg-good-soft px-1.5 py-[1px] text-[11px] font-semibold text-good" title="Mở task, bấm «Làm tiếp» để nhận code / tài liệu, kết quả và trao đổi gần nhất của họ">
      {h.member} đã trả lại — mở để làm tiếp
    </span>
  ) : (
    <span className="rounded bg-warn-soft px-1.5 py-[1px] text-[11px] text-warn" title="Tránh chạy agent cùng lúc ở hai máy">
      {h.member} đang làm tiếp
    </span>
  )
}

/** A task this machine took over: where its owner's own copy stands now (their status file), beside ours. */
function OwnerOf({ task: t, team }: { task: TaskView; team: TeamTaskView[] }) {
  const x = t.fromTeam ? team.find((m) => `${m.member}:${m.id}` === t.fromTeam) : undefined
  if (!x) return null
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5" title={`Bản của ${x.member} (file trạng thái của họ) — máy này đã nhận làm tiếp`}>
      <span className="rounded bg-blue-soft px-1.5 py-[1px] text-[11px] font-semibold text-blue-ink">{x.member}</span>
      <StatePill s={x.state as TaskView['state']} mode={x.mode as TaskView['mode']} docStage={mateStage(x)} who={x.member} />
      {x.updatedAt > 0 && <Ago epoch={x.updatedAt} />}
    </span>
  )
}

function DocsPanel({ feature: f, tasks, team = [], noTdd = {} }: { feature: FeatureInfo; tasks: TaskView[]; team?: TeamTaskView[]; noTdd?: NonNullable<FeatureSteps['noTdd']> }) {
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
        const off = noTdd[r.name]
        const setOff = (skip: boolean) =>
          start(async () => {
            const res = await setNoTddAction(f.id, r.name, skip)
            setMsg(res.ok ? '' : res.message)
            router.refresh()
          })
        if (off)
          return (
            <div key={r.repoId} className="flex flex-wrap items-center gap-2 text-[12.5px]">
              <span className="min-w-0 flex-1 truncate font-medium text-ink-3">{r.name}</span>
              <span className="rounded-full bg-surface-2 px-2 py-[1px] text-[12px] text-ink-2" title={`${off.by} chọn lúc ${new Date(off.at).toLocaleString('vi-VN')}${off.reason ? ` — ${off.reason}` : ''}`}>
                Không cần TDD
              </span>
              {t && (
                <Link href={`/m/coding/t/${t.id}`} className={BTN}>
                  Mở
                </Link>
              )}
              <button type="button" className={BTN} disabled={busy} onClick={() => setOff(false)}>
                Cần TDD lại
              </button>
              <Help text="Bước «Tài liệu TDD» lại chờ TDD của repo này được đăng Confluence." />
            </div>
          )
        return (
          <div key={r.repoId} className="flex flex-wrap items-center gap-2 text-[12.5px]">
            <span className="min-w-0 flex-1 truncate font-medium">{r.name}</span>
            {!t?.publish?.hash && (
              <span className="inline-flex items-center gap-1.5">
                <button type="button" className={BTN_GHOST + ' text-[12px]'} disabled={busy} onClick={() => setOff(true)}>
                  Không cần TDD
                </button>
                <Help text={`Repo ${r.name} không cần TDD trong việc này: bước «Tài liệu TDD» không chờ repo này nữa (các repo khác vẫn phải đăng). Ghi vào quyết định của việc và chia sẻ với team; bấm «Cần TDD lại» để bỏ.`} />
              </span>
            )}
            {t ? (
              <>
                <StatePill s={t.state} mode={t.mode} blocked={t.result?.status === 'blocked'} docStage={t.docStage} docReview={t.docReview} mockup={t.uiMockup} cases={!!t.casesPrev} />
                <HoldChip task={t} />
                {t.publish?.url && (
                  <a href={t.publish.url} target="_blank" rel="noreferrer" className="text-[12px] text-accent-ink hover:underline">
                    Confluence ↗
                  </a>
                )}
                <Link href={`/m/coding/t/${t.id}`} className={BTN}>
                  Mở
                </Link>
                <OwnerOf task={t} team={team} />
              </>
            ) : team.some((x) => (x.repoId !== '' && x.repoId === r.repoId) || x.repo.toLowerCase() === r.name.toLowerCase()) ? (
              <MateDoc task={team.find((x) => (x.repoId !== '' && x.repoId === r.repoId) || x.repo.toLowerCase() === r.name.toLowerCase())!} />
            ) : (
              <span className="inline-flex items-center gap-1.5">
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
              <Help text={`Tạo task tài liệu «TDD ${r.name}» và chạy agent viết ngay (tốn chi phí), rồi mở trang tài liệu. Agent viết theo mẫu Code review → tự review → bạn duyệt mới đăng Confluence.`} />
              </span>
            )}
            {!t && <ImportDocPage featureId={f.id} repoId={r.repoId} kind="tdd" />}
            {t && <DocTarget task={t} />}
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
              <Help text="Đọc lại bản mới nhất của trang từ Confluence và ghi đè bản trong docs/refs/ — agent đọc bản mới từ lượt sau. Không ghi gì lên Confluence." />
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Link trang Confluence" className={INPUT + ' min-w-0 flex-1'} aria-label="Link Confluence" />
        <span className="inline-flex items-center gap-1.5">
          <button type="button" className={BTN} disabled={busy || !url.trim()} onClick={() => run(() => addSourceAction(f.id, url), () => setUrl(''))}>
            Thêm
          </button>
          <Help text="Đọc trang Confluence (chỉ đọc), lưu thành markdown kèm ảnh vào docs/refs/ trong thư mục của việc và thêm vào danh sách tài liệu — mọi agent của việc đọc từ lượt sau." />
        </span>
      </div>
      <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} className={INPUT} placeholder="Thông tin thêm cho agent: yêu cầu khách hàng, quyết định của PO, link Figma (mô tả lại)…" aria-label="Thông tin thêm" />
      <span className="inline-flex items-center gap-1.5 self-start">
        <button type="button" className={BTN + ' self-start'} disabled={busy || !note.trim()} onClick={() => run(() => addNoteAction(f.id, note), () => setNote(''))}>
          Lưu thông tin
        </button>
        <Help align="left" text="Lưu nội dung đã gõ thành một file ghi chú mới mang tên bạn trong docs/refs/ của thư mục việc — mọi agent của việc này đọc từ lượt sau." />
      </span>
      {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
    </section>
  )
}

function AddTask({ feature: f, unmerged: unmergedAll, tasks, onAdded, onClose }: { feature: FeatureInfo; unmerged: TaskView[]; tasks: TaskView[]; onAdded: (id: number, start: boolean) => void; onClose?: () => void }) {
  const [key, setKey] = useState('')
  const [title, setTitle] = useState('')
  const [note, setNote] = useState('')
  /** A QA bug fixed inside this work: bug-fix stage (reproducing test first). */
  const [bug, setBug] = useState(false)
  /** Other subtasks done in this task, and the tasks (any repo) merged before its branch is cut — Jira keys, comma separated. */
  const [extraKeys, setExtraKeys] = useState('')
  const [waitFor, setWaitFor] = useState('')
  const [pairWith, setPairWith] = useState('')
  useAddPrefill({ key: setKey, title: setTitle, note: setNote, keys: setExtraKeys, wait: setWaitFor, pair: setPairWith })
  const [branch, setBranch] = useState('')
  const [branchTouched, setBranchTouched] = useState(false)
  const [repoId, setRepoId] = useState(f.repos[0]?.repoId ?? '')
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('repo')
    if (q && f.repos.some((r) => r.repoId === q)) setRepoId(q)
  }, [f.repos])
  const shared = f.repos.find((r) => r.repoId === repoId)?.baseRef ?? f.baseRef
  // One branch per parent task: the parent task's branch it hangs off ('' = the repo's shared branch).
  const [parentBase, setParentBase] = useState('')
  const [parentTouched, setParentTouched] = useState(false)
  const parentChoices = (f.split?.parents ?? []).filter((p) => p.branches[repoId])
  const base = parentChoices.some((p) => p.branches[repoId] === parentBase) ? parentBase : shared
  const baseOf = (t: TaskView) => (parentOfBranch(f.split, t.repoId, t.baseRef) ? t.baseRef : (f.repos.find((r) => r.repoId === t.repoId)?.baseRef ?? t.baseRef))
  // One chunk at a time per parent branch: only its unmerged tasks hold the new branch back.
  const unmerged = unmergedAll.filter((t) => t.repoId === repoId && baseOf(t) === base)
  const waitRows = splitKeys(waitFor).map((k) => ({ key: k, task: tasks.find((t) => t.mode === 'code' && t.keys.includes(k)) }))
  // The repo's own branch prefix (iOS Classic: none → task/…); ctalk/ always allowed.
  const prefix = f.repos.find((r) => r.repoId === repoId)?.prefix ?? 'ctalk/'
  const prefixes = [...new Set(['ctalk/', prefix])]
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()

  useEffect(() => {
    if (!branchTouched && (key || title)) setBranch(f.kind === 'improve' ? suggestBranch('', key || f.jiraKey, title, '', prefix) : suggestBranch(base, key, title, f.jiraKey, prefix))
  }, [key, title, base, branchTouched, f.jiraKey, f.kind])

  // The ticket's parent (a subtask picked with its siblings: the branch can be named after the parent).
  const [parent, setParent] = useState<{ key: string; summary: string } | null>(null)
  useEffect(() => {
    if (!/^[A-Z][A-Z0-9]+-\d+$/.test(key)) return setParent(null)
    const id = setTimeout(() => {
      void ticketAction(key).then((r) => {
        if (!r.ok) return
        setParent(r.parentKey ? { key: r.parentKey, summary: r.parentSummary ?? '' } : null)
        setTitle((cur) => cur || r.summary || '')
      })
    }, 500)
    return () => clearTimeout(id)
  }, [key])
  // The ticket's parent task has its own branch here: hang the task off it (until the user picks another).
  useEffect(() => {
    if (parentTouched || !f.split) return
    const p = f.split.parents.find((x) => x.branches[repoId] && (x.key === parent?.key || x.key === key))
    setParentBase(p ? p.branches[repoId] : '')
  }, [parent, key, repoId, parentTouched, f.split])
  // Task branches already on origin (as of the last fetch): a teammate's branch to carry on.
  const [remote, setRemote] = useState<string[]>([])
  useEffect(() => {
    void branchesAction(repoId, false).then((r) => setRemote((r.branches ?? []).map((b) => b.replace(/^origin\//, ''))))
  }, [repoId])
  const head = `${prefix.replace(/\/$/, '') ? `${prefix.replace(/\/$/, '')}/` : ''}task/`
  const allKeys = [...new Set([key, ...splitKeys(extraKeys)].filter(Boolean))]
  const branchChoices = [
    ...allKeys.map((k) => ({ name: `${head}${k}`, label: `theo ${k}`, why: 'Theo mã subtask này' })),
    ...(parent ? [{ name: `${head}${parent.key}`, label: `theo task cha ${parent.key}`, why: `Nhận hết subtask của ${parent.key}${parent.summary ? ` (${parent.summary})` : ''}: đặt nhánh theo mã task cha` }] : []),
    ...remote
      .filter((b) => [...allKeys, ...(parent ? [parent.key] : [])].some((k) => new RegExp(`(^|/)task/${k}(?!\\d)`).test(b)))
      .map((b) => ({ name: b, label: `có sẵn: ${b}`, why: 'Nhánh đã có trên origin (vd member đã tạo) — agent làm tiếp từ code trên đó' })),
  ].filter((c, i, all) => all.findIndex((x) => x.name === c.name) === i)
  const onOrigin = remote.includes(branch)
  // The task of this work that has the branch already: what is saved goes into it (one branch, one task).
  const owner = tasks.find((t) => t.branch === branch && t.repoId === repoId && t.state !== 'merged')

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
      const r = await addTaskAction({ featureId: f.id, repoId, key, title, note, branch, bug, extraKeys: splitKeys(extraKeys), waitFor: splitKeys(waitFor), pairWith: splitKeys(pairWith), mergeInto: owner?.id, baseRef: base === shared ? '' : base })
      if (!r.ok || !r.id) return setAskErr(r.message)
      setAsk(null)
      onAdded(r.id, run)
    })
  const investigating = f.kind === 'investigate'
  const ruleBranch = f.kind === 'improve' ? suggestBranch('', key || f.jiraKey, title, '', prefix) : suggestBranch(base, key, title, f.jiraKey, prefix)

  return (
    <section className={CARD + ' flex flex-col gap-3'}>
      <div className="flex items-center gap-2">
        <h2 className="text-[14px] font-semibold">{investigating ? 'Lượt điều tra mới' : 'Task mới'}</h2>
        {onClose && (
          <button type="button" className={BTN_GHOST + ' ml-auto text-[12px]'} onClick={onClose}>
            Đóng
          </button>
        )}
      </div>
      {unmerged.length > 0 && f.kind !== 'improve' && !investigating && (
        <div className="truncate rounded-md border border-warn/40 bg-warn-soft px-2.5 py-1.5 text-[12.5px]" title={`${unmerged.map((t) => t.jiraKey || t.title).join(', ')} — task cùng task cha (hoặc đợi nhau trong bản chia task) thì tách nhánh sau khi chúng merge. Task thuộc task cha khác, không đợi nhau trong bản chia task thì code song song được ngay.`}>
          ⚠ Còn {unmerged.length} task {f.repos.find((r) => r.repoId === repoId)?.name ?? ''} chưa merge vào <span className="font-mono">{base}</span> — task cùng task cha phải đợi chúng merge; task cha khác, không phụ thuộc thì làm song song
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
        <span className="inline-flex items-center gap-1.5">
          <button type="button" className={BTN} disabled={busy || !key} onClick={read}>
            Đọc từ Jira
          </button>
          <Help text="Đọc ticket từ Jira (chỉ đọc) để kiểm tra mã và điền tên task nếu ô tên đang trống." />
        </span>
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
            <span className="text-[12px] text-ink-2">Làm chung subtask (mã Jira, cách nhau dấu phẩy — cùng nhánh, cùng PR)</span>
            <input value={extraKeys} onChange={(e) => setExtraKeys(e.target.value.toUpperCase())} placeholder="VT-7443, VT-7444" className={INPUT + ' font-mono text-[12px]'} />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[12px] text-ink-2">Đợi task (merge xong mới tách nhánh — repo nào cũng được)</span>
            <input value={waitFor} onChange={(e) => setWaitFor(e.target.value.toUpperCase())} placeholder="VT-7444" className={INPUT + ' font-mono text-[12px]'} />
          </label>
          <label className="flex flex-col gap-1 sm:col-span-2">
            <span className="text-[12px] text-ink-2">Đi cùng task (repo khác, code và test chung trước khi merge — vd task iOS dùng API mới của task SDK)</span>
            <input value={pairWith} onChange={(e) => setPairWith(e.target.value.toUpperCase())} placeholder="VT-7442" className={INPUT + ' font-mono text-[12px]'} />
          </label>
          {waitRows.length > 0 && (
            <div className="flex flex-wrap gap-1.5 text-[12px] sm:col-span-2">
              {waitRows.map((w) => (
                <span key={w.key} className={'rounded px-1.5 py-[1px] ' + (w.task?.state === 'merged' ? 'bg-good-soft text-good' : 'bg-warn-soft text-warn')}>
                  {w.key} · {w.task ? `${f.repos.find((r) => r.repoId === w.task!.repoId)?.name ?? ''} — ${w.task.state === 'merged' ? 'đã merge' : 'chưa merge'}` : 'chưa có task code'}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
      {!investigating && (
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="flex flex-col gap-1">
          <span className="text-[12px] text-ink-2">Nhánh của task (chỉ {prefixes.map((x) => `${x}task/<MÃ-TASK>`).join(' hoặc ')}, sửa được)</span>
          <input
            value={branch}
            onChange={(e) => {
              setBranch(e.target.value)
              setBranchTouched(true)
            }}
            className={INPUT + ' font-mono text-[12px]'}
          />
          {branchChoices.length > 1 && (
            <span className="flex flex-wrap gap-1">
              {branchChoices.map((c) => (
                <button
                  key={c.name}
                  type="button"
                  title={`${c.why}: ${c.name}`}
                  onClick={() => {
                    setBranch(c.name)
                    setBranchTouched(true)
                  }}
                  className={'rounded-full border px-2 py-[1px] font-mono text-[11px] ' + (branch === c.name ? 'border-accent bg-accent-soft text-accent-ink' : 'border-line text-ink-2 hover:text-ink')}
                >
                  {c.label}
                  {remote.includes(c.name) && !c.label.startsWith('có sẵn') ? ' · có trên origin' : ''}
                </button>
              ))}
            </span>
          )}
          {owner && (
            <span className="text-[11.5px] text-warn">
              Nhánh này là của task {owner.jiraKey || owner.title} ({owner.title.slice(0, 60)}) — lưu sẽ <b>gộp</b> các subtask và lời dặn vào task đó, không tạo task mới.
            </span>
          )}
          {onOrigin && <span className="text-[11.5px] text-good">✓ Nhánh này đã có trên origin — agent làm tiếp từ code đã push trên đó (không tách nhánh mới, không phải đợi task khác merge).</span>}
        </label>
        {parentChoices.length > 0 ? (
          <label className="flex flex-col gap-1">
            <span className="text-[12px] text-ink-2">Thuộc task cha (tách từ nhánh của nó → PR về đó)</span>
            <select
              value={base === shared ? '' : base}
              onChange={(e) => {
                setParentBase(e.target.value)
                setParentTouched(true)
              }}
              className={INPUT + ' font-mono text-[12px]'}
            >
              {parentChoices.map((p) => (
                <option key={p.key} value={p.branches[repoId]}>
                  {p.key} · {p.branches[repoId]}
                </option>
              ))}
              <option value="">Nhánh chung · {shared}</option>
            </select>
            {parent && !parentChoices.some((p) => p.key === parent.key) && <span className="text-[11.5px] text-warn">Task cha {parent.key} chưa có nhánh riêng ở repo này — thêm ở «Nhánh theo task cha», hoặc chọn tay.</span>}
          </label>
        ) : (
          <div className="flex flex-col gap-1">
            <span className="text-[12px] text-ink-2">Tách từ (cố định) → PR vào</span>
            <span className="rounded-md border border-line bg-surface-2 px-2.5 py-1.5 font-mono text-[12px]">
              {base} → {prTarget(f.kind, base)}
            </span>
          </div>
        )}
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
        <Help
          align="left"
          text={
            investigating
              ? 'Hỏi xác nhận rồi lưu lượt điều tra và mở trang task để agent chạy (chỉ đọc code, không tạo nhánh; tốn chi phí agent).'
              : 'Hỏi xác nhận rồi lưu task (tên nhánh chỉ được lưu, chưa tạo) và mở trang task — ở đó app hỏi xác nhận lần nữa trước khi tạo nhánh / worktree và cho agent code (tốn chi phí).'
          }
        />
        <button type="button" className={BTN} disabled={busy || (!investigating && !branch)} onClick={() => (setAskErr(''), setAsk({ run: false }))}>
          Chỉ thêm
        </button>
        <Help align="left" text="Hỏi xác nhận rồi chỉ lưu task vào danh sách để lên kế hoạch — chưa tạo nhánh, chưa chạy agent. Cho agent chạy sau ở trang task." />
        {msg && <span className="text-[12px] text-crit">{msg}</span>}
      </div>
      {ask && (
        <ConfirmDialog
          title={investigating ? 'Xác nhận lượt điều tra' : owner ? `Gộp vào task ${owner.jiraKey || owner.title}` : 'Xác nhận task và tên nhánh'}
          intro={investigating ? 'Agent chỉ đọc code (bản mới nhất trên origin), không sửa file, không tạo nhánh.' : owner ? 'Không tạo task mới: các subtask và lời dặn dưới đây vào task đã có nhánh này.' : 'Tên nhánh được lưu cùng task; nhánh CHƯA được tạo ở bước này.'}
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
                  ...(splitKeys(extraKeys).length ? [{ label: 'Làm chung', value: splitKeys(extraKeys).join(', '), mono: true }] : []),
                  ...(waitRows.length ? [{ label: 'Đợi task', value: waitRows.map((w) => `${w.key} (${w.task ? (w.task.state === 'merged' ? 'đã merge' : 'chưa merge') : 'chưa có task'})`).join(', ') }] : []),
                  { label: 'Tên nhánh', value: branch, mono: true },
                  { label: 'Theo quy tắc', value: isTaskBranch(branch, prefixes) ? (branch === ruleBranch ? `✓ ${prefix}task/*, đúng quy tắc` : `đúng dạng nhánh task, nhưng quy tắc gợi ý: ${ruleBranch}`) : `✗ chỉ được dùng nhánh ${prefixes.map((x) => `${x}task/<MÃ-TASK>`).join(' hoặc ')}` },
                  { label: 'Tách từ', value: base, mono: true },
                  { label: 'PR vào', value: prTarget(f.kind, base), mono: true },
                  ...(note ? [{ label: 'Dặn agent', value: note }] : []),
                ]
          }
          notes={
            investigating
              ? []
              : [
                  owner ? `Nhánh ${branch} đã là của task ${owner.jiraKey || owner.title}: mã subtask (${[key, ...splitKeys(extraKeys)].filter(Boolean).join(', ')}) thêm vào «Làm chung» của task đó, lời dặn nối vào ghi chú của nó — không tạo task mới.` : '',
                  ask.run ? 'Bước sau: app hỏi xác nhận lần nữa trước khi tạo nhánh trên máy và cho agent chạy.' : 'Nhánh chỉ được tạo khi bạn cho agent chạy (có hỏi xác nhận).',
                  f.kind === 'improve' ? '' : `PR của task này vào ${base}; merge xong mới tách được task tiếp theo của repo này.`,
                ].filter(Boolean)
          }
          warnings={[!investigating && isTaskBranch(branch, prefixes) && branch !== ruleBranch ? 'Tên nhánh khác gợi ý theo quy tắc — kiểm tra lại trước khi lưu.' : ''].filter(Boolean)}
          error={askErr}
          busy={busy}
          actions={[{ label: investigating ? (ask.run ? 'Lưu & cho agent điều tra' : 'Lưu') : owner ? `Gộp vào task ${owner.jiraKey || owner.title}${ask.run ? ', mở task' : ''}` : ask.run ? 'Lưu task, sang bước tạo nhánh' : 'Lưu task', primary: true, onClick: () => add(ask.run), disabled: !investigating && !isTaskBranch(branch, prefixes) }]}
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

/** The agents following a change in this step: what they follow, for how long, and where to watch them. */
function StepAgents({ items, tasks, plan }: { items: ChainItem[]; tasks: TaskView[]; plan: boolean }) {
  const now = useNow(1)
  const own = plan ? tasks.find((t) => t.mode === 'plan' && t.state === 'running') : undefined
  const rows = [
    ...items.map((c) => ({ id: c.taskId, title: c.title, what: c.what })),
    // The breakdown run by the user (not following a change).
    ...(own && !items.some((c) => c.taskId === own.id) ? [{ id: own.id, title: own.title, what: 'đang chia task' }] : []),
  ]
  if (!rows.length) return null
  return (
    <div role="status" className="flex flex-col gap-1.5 rounded-md border border-blue/40 bg-blue-soft px-3 py-2 text-[12.5px]">
      {rows.map((r) => {
        const t = tasks.find((x) => x.id === r.id)
        const live = t?.state === 'running' || t?.state === 'reviewing'
        const secs = live && now ? Math.max(0, now - t!.updatedAt) : 0
        return (
          <div key={r.id} className="flex items-center gap-2">
            <span aria-hidden className="size-2.5 shrink-0 animate-pulse rounded-full bg-blue" />
            <span className="min-w-0 flex-1">
              <b>{live ? 'Agent đang chạy' : 'App đang gửi cho agent'}</b>
              {live && now ? ` · ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}` : ''} — {r.title}: {r.what}. Xong trang tự cập nhật.
            </span>
            <Link href={`/m/coding/t/${r.id}`} className={BTN + ' shrink-0 !py-1 text-[12px]'}>
              Xem trực tiếp
            </Link>
          </div>
        )
      })}
      <div className="h-1 w-full animate-pulse rounded-full bg-blue/70" />
    </div>
  )
}

/** What a step has to look at again, in a few words (the full list is in the tooltip and on the step). */
function staleLine(step: StepId, st: { count: number; what: string[] }): string {
  void step
  return staleLabel(st.what).label
}

/** A merged task whose inputs changed after it: only the user can tell whether a new task is needed. */
function ChainAct({ item }: { item: ChainItem }) {
  const router = useRouter()
  const [busy, start] = useTransition()
  const [showDiff, setShowDiff] = useState(false)
  const mc = item.mockupChange
  const ack = () =>
    start(async () => {
      await acknowledgeChainAction(item.taskId)
      router.refresh()
    })
  // A merged UI mockup whose description changed, with no code task of the app to carry the change yet: what to press.
  if (mc)
    return (
      <div className="flex flex-col gap-1.5 rounded-md border border-crit/30 bg-surface/40 px-3 py-2 text-[13px]">
        <div>
          <span aria-hidden className="mr-1.5 text-crit">⚠</span>
          <b>Mockup {mc.app}</b>{' '}
          <span className="text-ink-2">
            — mô tả chức năng {mc.app} đổi sau khi mockup đã merge, nên mockup có thể không còn khớp. Xem các màn dưới: màn nào UI phải chỉnh thì mockup lại{mc.coder ? ` (task code ${mc.coder} code theo mô tả mới, mockup là hình để đối chiếu)` : ''}.
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pl-5 text-[12.5px]">
          {mc.screens.length > 0 ? (
            <span>
              <span className="text-ink-3">Màn có trong chỗ đổi (cần xem lại mockup):</span> <b>{mc.screens.join(' · ')}</b>
            </span>
          ) : (
            <span className="text-ink-3">Không thấy tên màn nào trong chỗ đổi — có thể chỉ đổi chữ / logic. Xem chỗ đổi để chắc.</span>
          )}
          {mc.diff && (
            <button type="button" className="text-[12px] text-accent-ink hover:underline" onClick={() => setShowDiff((x) => !x)}>
              {showDiff ? 'Ẩn chỗ đổi' : 'Xem chỗ đổi'}
            </button>
          )}
        </div>
        {showDiff && <pre className="ml-5 max-h-[320px] overflow-auto rounded bg-surface p-2 font-mono text-[11.5px] whitespace-pre-wrap">{mc.diff}</pre>}
        <div className="flex flex-col gap-1.5 pl-5 text-[12.5px]">
          <div className="font-semibold">Bạn chọn một trong hai:</div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={BTN_PRI + ' !py-1 text-[12px]'} disabled={busy} onClick={ack}>
              Mockup vẫn đúng — không cần làm lại
            </button>
            <span className="text-ink-3">Chọn khi chỗ đổi không làm khác UI (chỉ logic / chữ). Cảnh báo tắt, không tạo gì.</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {mc.screens.length > 0 ? (
              mc.screens.map((sc) => (
                <Link key={sc} href={`/m/coding/${mc.featureId}/mockup?${new URLSearchParams({ repo: mc.repoId, screen: sc, why: 'changed' })}`} className={BTN + ' !py-1 text-[12px]'} title={sc}>
                  Mockup lại «{sc.length > 40 ? sc.slice(0, 40) + '…' : sc}»
                </Link>
              ))
            ) : (
              <a href="#mockups" className={BTN + ' !py-1 text-[12px]'}>
                Chọn màn để mockup lại
              </a>
            )}
            <span className="text-ink-3">UI phải chỉnh: mở trang mockup của màn, gửi agent phác thảo / code mockup theo mô tả mới rồi chốt — ảnh mới thay vào tài liệu. Trong lúc đó cảnh báo chuyển thành «đang mockup lại».</span>
          </div>
        </div>
      </div>
    )
  return (
    <div className="flex items-center gap-2 text-[13px]" title={item.what}>
      <span aria-hidden className="text-crit">⚠</span>
      <span className="min-w-0 flex-1 truncate">
        <b>{item.title}</b> <span className="text-ink-2">— {item.what}</span>
      </span>
      <a href={`/m/coding/t/${item.taskId}`} className={BTN + ' shrink-0 !py-1 text-[12px]'}>
        Mở task
      </a>
      {/đã merge/.test(item.what) && (
        <button type="button" className={BTN + ' shrink-0 !py-1 text-[12px]'} disabled={busy} onClick={ack}>
          Đã xem — không cần task bổ sung
        </button>
      )}
      {/đã merge/.test(item.what) && <Help text="Ghi nhận bạn đã xem thay đổi đầu vào của task đã merge này và không cần task bổ sung — cảnh báo này tắt. Không tạo / sửa task nào." />}
    </div>
  )
}

/**
 * New code from master scanned for impact on this work: while the agent reads
 * it, and its result until looked at — so a sync never passes unnoticed.
 */
function ImpactScans({ featureId, tasks, wait, checked = [] }: { featureId: number; tasks: TaskView[]; wait?: ChainItem['scanWait']; checked?: ChainItem[] }) {
  const router = useRouter()
  const [busy, start] = useTransition()
  const [msg, setMsg] = useState('')
  const fetchScan = (now: boolean) =>
    start(async () => {
      const r = await fetchScanAction(featureId, now)
      setMsg(r.message)
      router.refresh()
    })
  // Read (opened / "Đã xem") or turned into a change request: handled, off the banner.
  const scans = tasks.filter((t) => t.mode === 'impact' && !t.seen && !t.impactCr && t.state !== 'stopped')
  const running = scans.some((t) => t.state === 'running')
  // The page follows the scan by itself.
  usePoll(running, 8000)
  if (!scans.length && !wait && !checked.length) return null
  return (
    // One short line per item — what it is and its state; the long text is in the tooltip and on the task.
    <section aria-label="Quét ảnh hưởng và kiểm tra theo thay đổi" className="flex flex-col gap-1 rounded-[10px] border border-blue/40 bg-blue-soft/50 px-3.5 py-2">
      {wait && (
        <div className="flex items-center gap-2 text-[13px]" title={`Đã đồng bộ ${wait.synced.join(', ')}; còn ${wait.behind.join(', ')} có code master mới chưa đồng bộ. Đồng bộ xong là quét một lượt cho tất cả (tối đa chờ 24 giờ; app tự fetch 10 phút một lần).`}>
          <span aria-hidden>⏳</span>
          <span className="min-w-0 flex-1 truncate">
            <b>Chờ quét code mới</b> <span className="text-ink-2">— còn {wait.behind.join(', ')} chưa sync</span>
          </span>
          <button type="button" className={BTN + ' shrink-0 !py-1 text-[12px]'} disabled={busy} title="Fetch mọi repo của việc rồi kiểm tra lại" onClick={() => fetchScan(false)}>
            {busy ? 'Đang fetch…' : '↻ Fetch'}
          </button>
          <Help text="git fetch mọi repo của việc rồi kiểm tra lại: repo nào đã sync. Sync đủ thì lượt quét ảnh hưởng tự bắt đầu; chưa đủ thì vẫn chờ." />
          <button type="button" className={BTN_PRI + ' shrink-0 !py-1 text-[12px]'} disabled={busy} title="Fetch rồi quét ngay các repo đã đồng bộ, không chờ repo còn lại" onClick={() => fetchScan(true)}>
            Quét ngay
          </button>
          <Help text="Fetch rồi cho agent quét ảnh hưởng ngay các repo đã sync (chỉ đọc, tốn chi phí agent), không chờ các repo còn lại." />
        </div>
      )}
      {scans.map((t) => {
        const live = t.state === 'running'
        const follow = t.result?.followups.length ?? 0
        const state = live ? 'đang quét…' : t.state === 'question' ? 'agent đang hỏi' : t.state === 'failed' ? 'quét bị lỗi — mở để gửi lại' : follow ? `${follow} việc cần xử lý` : 'không ảnh hưởng'
        return (
          <div key={t.id} className="flex items-center gap-2 text-[13px]" title={t.result?.summary ?? ''}>
            {live ? <span aria-hidden className="size-2.5 shrink-0 animate-pulse rounded-full bg-blue" /> : <span aria-hidden className={follow || t.state === 'failed' ? 'text-warn' : 'text-good'}>{follow || t.state === 'failed' ? '⚠' : '✓'}</span>}
            <span className="min-w-0 flex-1 truncate">
              <b>{t.title}</b> <span className={'font-semibold ' + (live ? 'text-ink-2' : follow || t.state === 'failed' ? 'text-warn' : 'text-good')}>— {state}</span>
            </span>
            <a href={`/m/coding/t/${t.id}`} className={BTN + ' shrink-0 !py-1 text-[12px]'}>
              {live ? 'Xem tiến độ' : 'Xem'}
            </a>
            {!live && (follow > 0 || (t.result?.decisions.length ?? 0) > 0 || t.impactCr) && <ImpactApply featureId={t.featureId} taskId={t.id} cr={t.impactCr} small />}
            {!live && (
              <button type="button" className={BTN + ' shrink-0 !py-1 text-[12px]'} disabled={busy} onClick={() => start(async () => { try { const r = await seenTaskAction(t.id); if (!r.ok) setMsg(r.message) } catch (err) { setMsg(`Chưa ghi được «Đã xem»: ${err instanceof Error ? err.message : String(err)} — tải lại trang (Cmd+Shift+R) rồi bấm lại.`) } router.refresh() })}>
                Đã xem
              </button>
            )}
            {!live && <Help text="Đánh dấu đã đọc kết quả quét này — dòng biến khỏi thanh thông báo. Task quét vẫn còn, không áp dụng gì vào việc." />}
          </div>
        )
      })}
      {checked.length > 0 && (
        <div className="text-[12px] font-semibold text-blue-ink">
          Agent đã đối chiếu từng tài liệu với chỗ đổi ở bước trước — chỉ là kết quả đối chiếu, phần đã sửa vẫn duyệt ở từng bước
        </div>
      )}
      {checked.map((c) => (
        <div key={c.taskId} className="flex items-center gap-2 text-[13px]" title={`${c.title}\n${c.what}`}>
          <span aria-hidden className={c.verdict === 'clean' ? 'text-good' : c.verdict === 'changed' || c.verdict === 'ask' ? 'text-warn' : 'text-ink-3'}>
            {c.verdict === 'clean' ? '✓' : c.verdict === 'changed' ? '✎' : c.verdict === 'ask' ? '?' : '•'}
          </span>
          {/* The state is what the user acts on: it is never cut — a long name is, and the state then goes to the next line. */}
          <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1.5">
            <b className="max-w-full truncate">{shortTitle(c.title)}</b>
            <span className="text-ink-3">theo {c.what.split(' — ')[0]}:</span>
            <span className={'font-semibold ' + (c.verdict === 'clean' ? 'text-good' : c.verdict === 'changed' || c.verdict === 'ask' ? 'text-warn' : 'text-ink-2')}>
              {c.verdict === 'clean' ? 'không cần sửa thêm' : c.verdict === 'changed' ? 'đã sửa thêm, chờ bạn duyệt' : c.verdict === 'ask' ? 'chưa sửa — có điểm cần bạn quyết, mở để trả lời' : 'agent chưa nói rõ có đổi gì không — mở để đọc'}
            </span>
          </span>
          <a href={`/m/coding/t/${c.taskId}`} className={c.verdict !== 'clean' ? BTN_PRI + ' shrink-0 !py-1 text-[12px]' : BTN + ' shrink-0 !py-1 text-[12px]'}>
            Mở
          </a>
          <button type="button" className={BTN + ' shrink-0 !py-1 text-[12px]'} disabled={busy} onClick={() => start(async () => { try { const r = await seenTaskAction(c.taskId); if (!r.ok) setMsg(r.message) } catch (err) { setMsg(`Chưa ghi được «Đã xem»: ${err instanceof Error ? err.message : String(err)} — tải lại trang (Cmd+Shift+R) rồi bấm lại.`) } router.refresh() })}>
            Đã xem
          </button>
          <Help text="Đánh dấu đã đọc kết quả kiểm tra theo thay đổi này — dòng biến khỏi thanh thông báo. Không duyệt hay đổi gì trong task." />
        </div>
      ))}
      {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
    </section>
  )
}

/**
 * Before the mockup agent starts on a screen: what the user wants it to know —
 * a note, and images (screenshots, a sketch, a reference from web / Figma),
 * pasted, dropped or picked. Images go to docs/refs/ and are named in the ask.
 */
export function MockupAsk({
  featureId,
  screen,
  busy,
  onSend,
  onCancel,
  label = 'Gửi cho agent mockup',
  title,
  placeholder,
  alt,
}: {
  featureId: number
  screen: string
  busy: boolean
  onSend: (extra: string) => void | Promise<boolean>
  onCancel?: () => void
  label?: string
  title?: string
  placeholder?: string
  /** A second way to send the same note (e.g. ask vs. redraw). */
  alt?: { label: string; onSend: (extra: string) => Promise<boolean> }
}) {
  const [note, setNote] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [msg, setMsg] = useState('')
  const [sending, setSending] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const add = (list: File[]) => setFiles((cur) => [...cur, ...list.filter((x) => /\.(png|jpe?g)$/i.test(x.name) && !cur.some((c) => c.name === x.name && c.size === x.size))])
  const send = async (fn: (extra: string) => void | Promise<boolean> = onSend) => {
    setSending(true)
    setMsg('')
    try {
      let rels: string[] = []
      if (files.length) {
        const form = new FormData()
        form.set('featureId', String(featureId))
        for (const x of files) form.append('files', x)
        const r = (await fetch('/api/coding/upload', { method: 'POST', body: form }).then((x) => x.json()).catch(() => ({ ok: false, message: 'Không gửi được ảnh.' }))) as { ok: boolean; message: string; files?: string[] }
        if (!r.ok) return setMsg(r.message)
        rels = r.files ?? []
      }
      const extra = [
        note.trim() ? `\nNgười dùng ghi chú: ${note.trim()}` : '',
        rels.length ? `\nẢnh người dùng đính kèm (đọc kỹ trước khi đề xuất — ảnh màn hiện có / phác thảo / tham khảo): ${rels.map((r) => `\`${r}\``).join(', ')} (trong thư mục chung)` : '',
      ].join('')
      // Sent: the box empties, so it is clear the ask went (a refused one keeps its text).
      const ok = await fn(extra)
      if (ok !== false) {
        setNote('')
        setFiles([])
      }
    } finally {
      setSending(false)
    }
  }
  return (
    <div
      className="flex basis-full flex-col gap-2 rounded-md border border-accent/40 bg-surface px-3 py-2.5"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        add(Array.from(e.dataTransfer.files))
      }}
    >
      <span className="text-[12.5px] font-medium">{title ?? `Gửi kèm cho agent mockup · ${screen}`}</span>
      <textarea
        value={note}
        onChange={(e) => setNote(e.target.value)}
        onPaste={(e) => {
          // A screenshot pasted from the clipboard becomes an attachment.
          const imgs = Array.from(e.clipboardData.files).filter((x) => x.type.startsWith('image/'))
          if (!imgs.length) return
          e.preventDefault()
          add(imgs.map((x, i) => new File([x], `dan-${Date.now()}-${i}.${x.type.includes('jpeg') ? 'jpg' : 'png'}`, { type: x.type })))
        }}
        rows={3}
        className={INPUT + ' text-[12.5px]'}
        placeholder={placeholder ?? 'Ghi chú (không bắt buộc): muốn bố trí thế nào, giữ / bỏ gì, giống màn nào… Dán ảnh chụp (⌘V) hoặc kéo thả ảnh vào khung này.'}
        aria-label="Ghi chú cho agent mockup"
      />
      <div className="flex flex-wrap items-center gap-2 text-[12px]">
        <button type="button" className={BTN + ' !py-1 text-[12px]'} onClick={() => input.current?.click()}>
          Đính kèm ảnh…
        </button>
        <input ref={input} type="file" multiple accept=".png,.jpg,.jpeg" className="hidden" onChange={(e) => { add(Array.from(e.target.files ?? [])); e.target.value = '' }} />
        {files.map((x) => (
          <span key={x.name + x.size} className="flex items-center gap-1 rounded-full bg-surface-2 px-2 py-[2px]">
            {x.name}
            <button type="button" aria-label={`Bỏ ${x.name}`} className="text-ink-3 hover:text-crit" onClick={() => setFiles((cur) => cur.filter((c) => c !== x))}>
              ×
            </button>
          </span>
        ))}
        <span className="ml-auto flex gap-2">
          {onCancel && (
            <button type="button" className={BTN + ' !py-1 text-[12px]'} onClick={onCancel}>
              Huỷ
            </button>
          )}
          {alt && (
            <span className="inline-flex items-center gap-1.5">
              <button type="button" className={BTN + ' !py-1 text-[12px]'} disabled={busy || sending} onClick={() => void send(alt.onSend)}>
                {alt.label}
              </button>
              <Help text={`«${alt.label}»: gửi cùng ghi chú và ảnh (ảnh lưu vào docs/refs/ trong thư mục chung) cho agent mockup theo cách này — agent chạy một lượt, tốn chi phí; agent đang bận thì xếp hàng.`} />
            </span>
          )}
          <span className="inline-flex items-center gap-1.5">
            <button type="button" className={BTN_PRI + ' !py-1 text-[12px]'} disabled={busy || sending} onClick={() => void send()}>
              {sending ? 'Đang gửi…' : label}
            </button>
            <Help text={`«${label}»: gửi ghi chú và ảnh đính kèm (ảnh lưu vào docs/refs/ trong thư mục chung) cho agent mockup — agent chạy một lượt, tốn chi phí; agent đang bận thì xếp hàng. Gửi xong khung được xoá trống.`} />
          </span>
        </span>
      </div>
      {msg && <span className="text-[12px] text-crit">{msg}</span>}
    </div>
  )
}

/**
 * Step «Testing»: every code task with its cases — what the agent / the app
 * ran, what the user checks by hand — and whether it may go to PR.
 */
function TestingStep({ featureId }: { featureId: number }) {
  const [data, setData] = useState<TaskTesting[] | null>(null)
  const [err, setErr] = useState('')
  const load = useCallback(async () => {
    const r = await featureTestingAction(featureId)
    if (!r.ok) return setErr(r.message)
    setData(r.data ?? [])
  }, [featureId])
  useEffect(() => {
    void load()
  }, [load])
  // An agent rewriting cases or reading a case's log: the row follows it, open or not.
  const writing = Boolean(data?.some((t) => casesBusy(t) || logBusy(t)))
  useEffect(() => {
    if (!writing) return
    const id = setInterval(() => document.visibilityState === 'visible' && void load(), 15_000)
    return () => clearInterval(id)
  }, [writing, load])
  if (err) return <div className="text-[12.5px] text-crit">{err}</div>
  if (!data) return <LoadingPanel bare lines={6} note="Đang đọc case test của các task…" />
  if (!data.length)
    return (
      <div className="flex flex-col gap-4">
        <div className="text-[12.5px] text-ink-3">Máy này chưa có task code nào.</div>
        <MatesTesting featureId={featureId} />
      </div>
    )
  const open = data.filter((t) => t.state !== 'merged')
  // The agent at work holds the push too: not a case that failed.
  const held = open.filter((t) => t.coded && t.pushBlocked && !t.agentBusy).length
  const atWork = open.filter((t) => t.coded && t.agentBusy).length
  const draft = open.filter((t) => t.coded && !t.pushBlocked && t.prBlocked).length
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-ink-2">
        <span>
          {data.length} task · {open.filter((t) => t.coded && !t.prBlocked).length} đủ test · {draft} được tạo PR Draft (còn test manual) · {held} còn case auto chưa pass{atWork ? ` · ${atWork} agent đang làm` : ''} · {data.filter((t) => t.state === 'merged').length} đã merge
        </span>
        <button type="button" className="ml-auto text-[12px] text-ink-3 hover:text-ink" onClick={() => void load()}>
          Tải lại
        </button>
      </div>
      <DepsPanel featureId={featureId} />
      <ul className="flex flex-col divide-y divide-line rounded-md border border-line">
        {data.map((t) => (
          <TestingRow key={t.taskId} t={t} featureId={featureId} onChanged={() => void load()} />
        ))}
      </ul>
      <MatesTesting featureId={featureId} />
    </div>
  )
}

/** Teammates' tasks to test, on the same screen as one's own: the tool runs here, results and requests go to their machine. */
function MatesTesting({ featureId }: { featureId: number }) {
  const [mates, setMates] = useState<MateTesting[]>([])
  const load = useCallback(async () => {
    const r = await mateTestingAction(featureId)
    if (r.ok) setMates(r.mates ?? [])
  }, [featureId])
  useEffect(() => {
    void load()
  }, [load])
  // Something of theirs is under way (a request not taken yet, their agent at work): their file is read again.
  const busy = mates.some((m) => m.waiting > 0 || m.tasks.some((t) => casesBusy(t) || logBusy(t) || t.rerun))
  useEffect(() => {
    if (!busy) return
    const id = setInterval(() => document.visibilityState === 'visible' && void load(), 30_000)
    return () => clearInterval(id)
  }, [busy, load])
  return mates.map((m) => (
    <MateScope.Provider key={m.member} value={{ featureId, member: m.member }}>
      <section aria-label={`Task của ${m.member}`} className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-ink-2">
          <b className="text-[13.5px] text-ink">Task của {m.member}</b>
          <span className="text-ink-3">
            {m.member} chia sẻ <Ago epoch={Math.floor(Date.parse(m.updatedAt) / 1000) || 0} />
          </span>
          {m.waiting > 0 && <span className="rounded-full bg-accent-soft px-2 py-[1px] text-[12px] text-accent-ink">{m.waiting} yêu cầu chờ máy {m.member} nhận</span>}
          <Help text={`Bạn test được các case này ngay trên máy mình, tool test cũng chạy trên máy bạn. Kết quả và yêu cầu cho agent gửi về máy ${m.member} qua thư mục chung, máy đó đang mở app thì nhận sau khi Drive đồng bộ. Agent chạy trên máy ${m.member}.`} />
        </div>
        {m.refused.map((x, i) => (
          <div key={i} className="text-[12.5px] text-crit">
            Máy {m.member} không làm được: {x}
          </div>
        ))}
        <ul className="flex flex-col divide-y divide-line rounded-md border border-line">
          {m.tasks.map((t) => (
            <TestingRow key={t.taskId} t={t} featureId={featureId} onChanged={() => void load()} />
          ))}
        </ul>
      </section>
    </MateScope.Provider>
  ))
}

/** One task / PR in the step Testing: a line with where it stands; its cases open below on a click. */
function TestingRow({ t, featureId, onChanged }: { t: TaskTesting; featureId: number; onChanged: () => void }) {
  const [open, setOpen] = useState(false)
  const all = [...t.cases, ...t.foreign]
  const left = all.filter((c) => c.state !== 'pass' && c.state !== 'skip')
  const manualLeft = left.filter((c) => c.kind === 'manual').length
  const logLeft = left.filter((c) => c.kind === 'manual' && c.logCheck && c.logRead?.state !== 'done' && !c.needs.some((n) => !n.ready)).length
  const status =
    t.state === 'merged'
      ? { text: 'đã merge', cls: 'bg-good-soft text-good' }
      : t.rerun
        ? { text: `● đang chạy lại ${t.rerun.count} case auto`, cls: 'bg-accent-soft text-accent-ink' }
      : casesBusy(t)
        ? { text: t.casesTurn?.state === 'queued' ? 'chờ agent viết case test' : t.casesTurn?.guideOnly ? '● đang viết mô tả để test' : t.casesTurn?.title ? '● agent đang xem 1 case test' : '● đang viết lại case test', cls: 'bg-accent-soft text-accent-ink' }
      : !t.coded
        ? { text: 'chờ code xong', cls: 'bg-surface-2 text-ink-3' }
        : t.reqChange
          ? { text: '⚠ yêu cầu đổi — đang cập nhật', cls: 'bg-warn-soft text-warn' }
          : t.pushBlocked
          ? { text: '🔒 chưa được tạo PR', cls: 'bg-warn-soft text-warn' }
          : t.prBlocked
            ? { text: 'được tạo PR Draft · còn test manual', cls: 'bg-accent-soft text-accent-ink' }
            : { text: '✓ đủ test — PR Ready được', cls: 'bg-good-soft text-good' }
  return (
    <li className="flex flex-col">
      <button type="button" onClick={() => setOpen((x) => !x)} aria-expanded={open} className="grid grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 px-3 py-2.5 text-left hover:bg-surface-2">
        <span className="text-ink-3">{open ? '▾' : '▸'}</span>
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-2">
            <span className="shrink-0 font-mono text-[12.5px] text-ink-3">{t.label}</span>
            <span className="truncate text-[13.5px] font-medium">{t.title}</span>
          </span>
          <span className="truncate text-[12px] text-ink-3">
            {t.repoName}
            {t.branch ? ` · ${t.branch}` : ''}
            {all.length ? ` · ${caseCounts(all)}` : t.coded ? ' · agent chưa ghi case' : ''}
            {manualLeft ? ` · ${manualLeft} case manual chờ bạn` : ''}
            {logLeft ? ` · ${logLeft} case cần ghi log cho agent đọc` : ''}
            {t.debugTemp.length ? ` · ${t.debugTemp.length} dòng log debug tạm` : ''}
          </span>
        </span>
        <span className={'shrink-0 rounded-full px-2 py-[1px] text-[12px] whitespace-nowrap ' + status.cls}>{status.text}</span>
      </button>
      {open && (
        <div className="border-t border-line px-3 py-3">
          <TaskCases t={t} featureId={featureId} showHeader={false} onChanged={onChanged} />
          <OwnLink href={`/m/coding/t/${t.taskId}?tab=testing`} className="mt-2 inline-block text-[12px] text-accent-ink hover:underline">
            Mở trang task →
          </OwnLink>
        </div>
      )}
    </li>
  )
}
