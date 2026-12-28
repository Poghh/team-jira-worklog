'use client'

import { LoadingPanel } from '@/app/skeleton'
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react'

import type { BranchDiff, DiffRange } from '@/lib/modules/coding/branch-diff'
import { type ReviewResult, mustFix } from '@/lib/modules/coding/model'
import type { TaskTesting } from '@/lib/modules/coding/testing'
import type { SdkLocalView } from '@/lib/modules/coding/sdk-local'
import { fullSuitePassed, rerunNote } from '@/lib/modules/coding/test-rerun'
import type { TaskView } from '@/lib/modules/coding/store'

import { useOnWorktreeChanged } from '../../worktree-event'
import { Ago, CARD } from '../../../code-review/ui'
import { branchDiffAction, teamTaskDiffAction } from '../../actions'

export type WorkTab = 'review' | 'self' | 'result' | 'diff' | 'test' | 'testing' | 'approve'

type Tone = 'good' | 'warn' | 'crit' | 'run' | 'idle'
const TONE: Record<Tone, string> = {
  good: 'border-good/40 bg-good-soft/50',
  warn: 'border-warn/50 bg-warn-soft/60',
  crit: 'border-crit/50 bg-crit-soft/60',
  run: 'border-accent/50 bg-accent-soft/60',
  idle: 'border-line bg-surface',
}
const DOT: Record<Tone, string> = { good: 'bg-good', warn: 'bg-warn', crit: 'bg-crit', run: 'bg-accent animate-pulse', idle: 'bg-line-strong' }

interface Step {
  title: string
  status: string
  tone: Tone
  tab: WorkTab
}

/**
 * Where the task is, at a glance, and the page's one tab bar: what the agent did, what was tested (by the
 * agent, by the app), the review, the local build, the user's own checks, and how far toward the feature
 * branch it has gone. Each step opens its tab; the open one is outlined.
 */
export function TaskProgress({ task: t, takenFrom = '', running, review, sdk, testing, sdkRepo = false, onGo }: { task: TaskView; /** A teammate's code is on the branch, not checked here yet. */ takenFrom?: string; running: boolean; review: ReviewResult | null; sdk: SdkLocalView | null; testing: TaskTesting | null; sdkRepo?: boolean; onGo: (tab: WorkTab) => void }) {
  // Steps whose data loads after the page: shown at once ("đang tải…") so the row does not grow and shift.
  const sdkWait = !sdk && sdkRepo
  const LOADING = 'đang tải…'
  const r = t.result
  const steps: Step[] = []
  steps.push(
    running && t.state !== 'reviewing'
      ? // Written already: the turn running now is said on the agent's tab, not the task back at step 1.
        r
        ? { title: 'Code', status: 'đã có code — agent đang sửa thêm', tone: 'good', tab: 'result' }
        : { title: 'Code', status: 'agent đang viết', tone: 'run', tab: 'result' }
      : t.state === 'new'
        ? { title: 'Code', status: takenFrom ? `đã có code của ${takenFrom}, chờ kiểm tra` : 'chưa làm', tone: takenFrom ? 'warn' : 'idle', tab: 'result' }
        : t.state === 'question'
          ? { title: 'Code', status: 'agent đang hỏi bạn', tone: 'warn', tab: 'result' }
          : t.state === 'failed'
            ? { title: 'Code', status: r?.status === 'blocked' ? 'bị vướng' : 'lỗi', tone: 'crit', tab: 'result' }
            : { title: 'Code', status: 'đã code xong', tone: 'good', tab: 'result' },
  )
  // The app ran the whole suite again after the agent, on the current code, and all passed: the agent's failures
  // (a port taken on the Mac…) are settled — nothing to run again.
  const fullOk = fullSuitePassed(sdk)
  // A UI mockup is only looked at and chosen: no test — no step for it.
  if (!t.uiMockup) steps.push(
    r?.tests && r.tests.failed && fullOk
      ? { title: 'Agent tự test', status: rerunNote(sdk, r.tests.failed), tone: 'good', tab: 'test' }
      : r?.tests && !r.tests.failed && testing?.cases.some((c) => c.kind === 'auto' && c.source === 'agent' && c.state === 'stale')
      ? { title: 'Agent tự test', status: 'code đổi sau lần chạy — chạy lại', tone: 'warn', tab: 'testing' }
      : r?.tests && t.mode === 'code' && (r.tests.failed ? sdkWait : !testing)
      ? // Whether the run still holds (code changed since, run again by the app) is not known yet: no ✓ to take back.
        { title: 'Agent tự test', status: LOADING, tone: 'idle', tab: 'result' }
      : r?.tests
      ? { title: 'Agent tự test', status: r.tests.failed ? `chưa pass · ${r.tests.failed}/${r.tests.passed + r.tests.failed} lỗi` : `pass hết · ${r.tests.passed} test`, tone: r.tests.failed ? 'warn' : 'good', tab: 'result' }
      : { title: 'Agent tự test', status: 'chưa báo', tone: 'idle', tab: 'result' },
  )
  if (sdkWait) steps.push({ title: 'Chạy lại test', status: LOADING, tone: 'idle', tab: 'test' })
  if (sdk?.supported) {
    const j = [sdk.jobs.test, sdk.jobs.testAll].filter(Boolean).sort((a, b) => b!.startedAt - a!.startedAt)[0]
    steps.push(
      !j
        ? { title: 'Chạy lại test', status: 'chưa chạy', tone: 'idle', tab: 'test' }
        : j.state === 'running'
          ? { title: 'Chạy lại test', status: 'đang chạy', tone: 'run', tab: 'test' }
          : sdk.codeChangedAt > j.startedAt
            ? { title: 'Chạy lại test', status: 'code đã sửa sau lần chạy — chạy lại', tone: 'warn', tab: 'test' }
            : j.tests && j.tests.failed === 0 && j.state === 'ok' && j.skipped.some((x) => x.reason === 'port')
              ? { title: 'Chạy lại test', status: `${j.tests.passed} pass · ${j.skipped.filter((x) => x.reason === 'port').length} test chưa chạy`, tone: 'warn', tab: 'test' }
              : j.tests && j.tests.failed === 0 && j.state === 'ok'
              ? { title: 'Chạy lại test', status: `pass hết · ${j.tests.passed} test${j.skipped.length ? ` · bỏ ${j.skipped.length} trybuild` : ''}`, tone: 'good', tab: 'test' }
              : j.tests && j.tests.failed > 0
                ? { title: 'Chạy lại test', status: `chưa pass · ${j.tests.failed} test lỗi`, tone: 'crit', tab: 'test' }
                : { title: 'Chạy lại test', status: 'không chạy được — xem log', tone: 'crit', tab: 'test' },
    )
  }
  // A UI mockup is not reviewed after each round (it is redrawn many times): only when the user asks.
  steps.push(
    t.state === 'reviewing'
      ? { title: 'Tự review', status: 'đang review', tone: 'run', tab: 'self' }
      : review
      ? mustFix(review).length
        ? { title: 'Tự review', status: `còn ${mustFix(review).length} điểm phải sửa`, tone: 'crit', tab: 'self' }
        : { title: 'Tự review', status: review.findings.length ? `ổn · ${review.findings.length} góp ý nhỏ` : 'ổn', tone: 'good', tab: 'self' }
      : { title: 'Tự review', status: t.uiMockup ? 'chưa review · bấm để review' : 'chưa review', tone: 'idle', tab: 'self' },
  )
  if (sdkWait) steps.push({ title: 'Build SDK local', status: LOADING, tone: 'idle', tab: 'test' })
  if (sdk?.supported) {
    const b = sdk.jobs.build
    steps.push(
      b?.state === 'running'
        ? { title: 'Build SDK local', status: 'đang build', tone: 'run', tab: 'test' }
        : sdk.packageReady && b && sdk.codeChangedAt > b.startedAt
          ? { title: 'Build SDK local', status: 'bản build cũ hơn code — build lại', tone: 'warn', tab: 'test' }
          : sdk.packageReady
          ? { title: 'Build SDK local', status: 'có bản build · gắn vào iOS Lite', tone: 'good', tab: 'test' }
          : b?.state === 'failed'
            ? { title: 'Build SDK local', status: 'build lỗi', tone: 'crit', tab: 'test' }
            : { title: 'Build SDK local', status: 'chưa build', tone: 'idle', tab: 'test' },
    )
  }
  if (!t.uiMockup && !testing && t.mode === 'code') steps.push({ title: 'Case cần kiểm', status: LOADING, tone: 'idle', tab: 'testing' })
  if (!t.uiMockup && testing) {
    const all = [...testing.cases, ...testing.foreign]
    const n = (...s: string[]) => all.filter((c) => s.includes(c.state)).length
    steps.push(
      t.state === 'merged'
        ? { title: 'Case cần kiểm', status: 'đã xong', tone: 'good', tab: 'testing' }
        : !all.length
          ? { title: 'Case cần kiểm', status: testing.coded ? 'agent chưa ghi case' : 'chờ code xong', tone: 'idle', tab: 'testing' }
          : n('fail')
            ? { title: 'Case cần kiểm', status: `${n('fail')} case fail`, tone: 'crit', tab: 'testing' }
            : n('running')
              ? { title: 'Case cần kiểm', status: `đang chạy ${n('running')} case`, tone: 'run', tab: 'testing' }
            : testing.casesTurn?.state === 'running'
              ? { title: 'Case cần kiểm', status: testing.casesTurn.guideOnly ? 'đang viết mô tả để test' : testing.casesTurn.title ? 'agent đang xem 1 case' : 'đang viết lại case test', tone: 'run', tab: 'testing' }
            : testing.prBlocked
              ? { title: 'Case cần kiểm', status: [n('todo', 'stale') ? `${n('todo', 'stale')} chưa test` : '', n('blocked') ? `${n('blocked')} chờ task khác` : ''].filter(Boolean).join(' · ') || 'chưa xong', tone: 'warn', tab: 'testing' }
              : { title: 'Case cần kiểm', status: `đủ test · ${n('pass')} pass${n('skip') ? ` · ${n('skip')} bỏ qua` : ''}`, tone: 'good', tab: 'testing' },
    )
  }
  const git: Record<string, [string, Tone]> = {
    ready: ['chưa commit', 'idle'],
    committed: ['đã commit · chưa push', 'warn'],
    pushed: ['đã push · chưa có PR', 'warn'],
    pr: ['PR đang mở', 'run'],
    merged: ['đã merge vào nhánh cha', 'good'],
  }
  const g = git[t.casesPrev ?? t.state]
  steps.push({ title: 'Commit → PR → merge', status: g ? g[0] : 'chưa tới', tone: g ? g[1] : 'idle', tab: 'approve' })

  // Several steps share the tab «Test»: a click goes to the step's own part of it.
  const go = (s: Step) => {
    onGo(s.tab)
    requestAnimationFrame(() => {
      const el = document.getElementById(s.tab === 'test' ? (s.title === 'Build SDK local' ? 'step-sdk-build' : 'step-sdk-test') : s.tab === 'testing' ? 'step-cases' : '')
      if (el && (s.tab === 'test' || el.getBoundingClientRect().top < 0)) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
    })
  }
  // One slim bar: a done step is its name with ✓ (its status on hover); a step that needs a look says why.
  return (
    <nav aria-label="Tiến độ task" className="flex flex-wrap items-center gap-y-1 rounded-md border border-line bg-surface px-1.5 py-1 text-[12.5px]">
      {steps.map((s, i) => (
        <span key={s.title} className="flex items-center">
          {i > 0 && <span className="px-0.5 text-ink-3/60" aria-hidden>›</span>}
          <button
            type="button"
            onClick={() => go(s)}
            title={`${i + 1} · ${s.title}: ${s.status}${HINT[s.title] ? `\n${HINT[s.title]}` : ''}`}
            className={'flex items-center gap-1.5 rounded px-2 py-1 hover:bg-surface-2 ' + (s.tone === 'good' || s.tone === 'idle' ? '' : CHIP[s.tone])}
          >
            <span className={'flex size-4 shrink-0 items-center justify-center rounded-full text-[10px] font-bold leading-none ' + MARK[s.tone]}>{s.tone === 'good' ? '✓' : s.tone === 'warn' || s.tone === 'crit' ? '!' : s.tone === 'run' ? '' : i + 1}</span>
            <span className={s.tone === 'idle' ? 'text-ink-3' : s.tone === 'good' ? 'text-ink-2' : 'font-medium text-ink'}>{SHORT[s.title] ?? s.title}</span>
            {s.tone !== 'good' && <span className={'text-[11.5px] ' + (s.tone === 'idle' ? 'text-ink-3' : 'text-ink-2')}>· {s.status}</span>}
          </button>
        </span>
      ))}
    </nav>
  )
}

const SHORT: Record<string, string> = { 'Build SDK local': 'Build SDK', 'Commit → PR → merge': 'Commit · PR' }
/** Three steps about tests: who runs each, said on hover. */
const HINT: Record<string, string> = {
  'Agent tự test': 'Test tự động agent chạy trong lượt code, kết quả do agent báo.',
  'Chạy lại test': 'App chạy lại test độc lập khi bạn bấm, không dựa vào lời agent.',
  'Case cần kiểm': 'Danh sách case của task: Auto (agent / app chạy) và Manual (bạn thử trên máy).',
}
const CHIP: Record<Tone, string> = { good: '', idle: '', warn: 'bg-warn-soft/60', crit: 'bg-crit-soft/60', run: 'bg-accent-soft/60' }
const MARK: Record<Tone, string> = { good: 'bg-good-soft text-good', warn: 'bg-warn text-ground', crit: 'bg-crit text-ground', run: 'bg-accent animate-pulse', idle: 'border border-line-strong text-ink-3' }

export function WorkTabs({ tab, onTab, tabs }: { tab: WorkTab; onTab: (t: WorkTab) => void; tabs: Array<{ id: WorkTab; label: string; icon?: string; badge?: string; tone?: 'warn' | 'good' | 'idle'; quiet?: boolean }> }) {
  return (
    <div role="tablist" className="sticky top-0 z-[5] -mx-1 flex flex-wrap items-end gap-0.5 border-b border-line bg-ground/95 px-1 pt-1 backdrop-blur">
      {tabs.map((x) => (
        <button
          key={x.id}
          type="button"
          role="tab"
          aria-selected={tab === x.id}
          onClick={() => onTab(x.id)}
          className={
            '-mb-px flex items-center gap-1.5 rounded-t-md border-b-2 px-3.5 py-2 text-[13px] transition-colors ' +
            (tab === x.id ? 'border-accent bg-surface font-semibold text-ink' : 'border-transparent hover:bg-surface/60 hover:text-ink ' + (x.quiet ? 'text-ink-3' : 'text-ink-2')) +
            (x.quiet ? ' ml-auto' : '')
          }
        >
          {x.icon && <span aria-hidden>{x.icon}</span>}
          {x.label}
          {x.badge && <span className={'rounded-full px-1.5 text-[11px] ' + (x.tone === 'warn' ? 'bg-warn-soft text-warn' : x.tone === 'good' ? 'bg-good-soft text-good' : 'bg-surface-2 text-ink-3')}>{x.badge}</span>}
        </button>
      ))}
    </div>
  )
}

const KIND_CLS: Record<string, string> = { A: 'text-good', D: 'text-crit', R: 'text-blue-ink', M: 'text-warn' }

/** A unified diff as rows with old / new line numbers. */
function diffRows(diff: string) {
  const rows: Array<{ kind: 'hunk' | 'add' | 'del' | 'ctx' | 'meta'; text: string; a?: number; b?: number }> = []
  let a = 0
  let b = 0
  let inBody = false
  for (const l of diff.split('\n')) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(l)
    if (h) {
      a = Number(h[1])
      b = Number(h[2])
      inBody = true
      rows.push({ kind: 'hunk', text: l })
    } else if (!inBody) {
      if (/^(Binary files|new file|deleted file|rename )/.test(l)) rows.push({ kind: 'meta', text: l })
    } else if (l.startsWith('+')) rows.push({ kind: 'add', text: l.slice(1), b: b++ })
    else if (l.startsWith('-')) rows.push({ kind: 'del', text: l.slice(1), a: a++ })
    else if (l.startsWith('\\')) rows.push({ kind: 'meta', text: l })
    else if (l || rows.length) rows.push({ kind: 'ctx', text: l.slice(1), a: a++, b: b++ })
  }
  return rows
}

/**
 * The agent's code, read file by file: the whole branch against its base
 * (its commits and what is still uncommitted), with line numbers.
 */
export function CodeChanges({ taskId, version, team }: { taskId: number; version: number; team?: { kind: string; name: string; member: string } }) {
  const [d, setD] = useState<BranchDiff | null>(null)
  const [err, setErr] = useState('')
  const [pick, setPick] = useState('')
  const [only, setOnly] = useState(false)
  /** Which part of the branch: all of it (none), one commit, what came after a commit, what is not committed. */
  const [range, setRange] = useState<DiffRange | null>(null)
  const tk = team?.kind
  const tn = team?.name
  const tm = team?.member
  const load = useCallback(async () => {
    // A teammate's task: its branch as pushed to origin (their worktree is on their machine).
    const r = tk && tn && tm ? await teamTaskDiffAction(tk, tn, tm, taskId) : await branchDiffAction(taskId, range ?? undefined)
    if (r.diff) {
      setD(r.diff)
      setErr('')
      setPick((p) => (r.diff!.files.some((f) => f.path === p) ? p : (r.diff!.files[0]?.path ?? '')))
    } else setErr(r.message)
  }, [taskId, tk, tn, tm, range])
  useEffect(() => {
    void load()
  }, [load, version])
  useOnWorktreeChanged(taskId, load)
  const same = (r: DiffRange | null) => JSON.stringify(r) === JSON.stringify(range)
  const files = useMemo(() => (d?.files ?? []).filter((f) => !only || f.uncommitted), [d, only])
  const cur = d?.files.find((f) => f.path === pick)
  const rows = useMemo(() => (cur ? diffRows(cur.diff) : []), [cur])

  if (err) return <div className={CARD + ' text-[12.5px] text-crit'}>{err}</div>
  if (!d) return <LoadingPanel title="Thay đổi code" lines={6} note={team ? 'Đang fetch origin và đọc nhánh của member…' : 'Đang đọc thay đổi của nhánh…'} />
  const add = d.files.reduce((s, f) => s + f.added, 0)
  const del = d.files.reduce((s, f) => s + f.removed, 0)
  return (
    <section aria-label="Thay đổi code" className="flex flex-col gap-3">
      <div className={CARD + ' flex flex-col gap-1.5'}>
        <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
          <span className="font-medium">
            {d.files.length} file · <span className="text-good">+{add}</span> <span className="text-crit">−{del}</span>
          </span>
          <span className="text-ink-3">
            {!range
              ? `so với ${d.base}`
              : range.kind === 'commit'
                ? `trong commit ${range.sha}`
                : range.kind === 'since'
                  ? `sau commit ${range.sha} (cả phần chưa commit)`
                  : 'chưa commit'}
            {team ? ' · bản đã push lên origin' : ''}
          </span>
          {team || range ? (
            <span className="ml-auto" />
          ) : (
            <label className="ml-auto flex items-center gap-1.5 text-[12px] text-ink-2">
              <input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} />
              Chỉ file chưa commit
            </label>
          )}
          <button type="button" className="text-[12px] text-ink-3 hover:text-ink" onClick={() => void load()}>
            Tải lại
          </button>
        </div>
        {!team && (
          <div role="tablist" aria-label="Xem phần nào của nhánh" className="flex flex-wrap items-center gap-1 text-[12px]">
            <span className="text-ink-3">Xem:</span>
            {(
              [
                [null, 'Toàn bộ nhánh', `Mọi thay đổi so với ${d.base}`],
                ...(d.reviewSha ? [[{ kind: 'since', sha: d.reviewSha }, 'Sau lần tự review', `Những gì đổi sau commit ${d.reviewSha} — HEAD lúc tự review gần nhất chạy (kể cả phần chưa commit)`]] : []),
                [{ kind: 'uncommitted' }, 'Chưa commit', 'Chỉ phần agent sửa mà chưa commit'],
              ] as Array<[DiffRange | null, string, string]>
            ).map(([r, label, help]) => (
              <button key={label} type="button" role="tab" aria-selected={same(r)} title={help} onClick={() => setRange(r)} className={'rounded-full border px-2.5 py-0.5 ' + (same(r) ? 'border-accent bg-accent-soft text-accent-ink' : 'border-line text-ink-2 hover:border-accent')}>
                {label}
              </button>
            ))}
            <span className="text-ink-3">· hoặc bấm một commit bên dưới</span>
          </div>
        )}
        {d.commits.length > 0 && (
          <div className="flex flex-col gap-0.5 text-[12px]">
            {d.commits.map((c) => {
              const on = range?.kind === 'commit' && range.sha === c.sha
              const after = d.reviewSha && d.reviewAt && c.at && c.at > d.reviewAt
              return team ? (
                <span key={c.sha} className="truncate">
                  <span className="font-mono text-ink-3">{c.sha}</span> {c.subject}
                </span>
              ) : (
                <button key={c.sha} type="button" onClick={() => setRange(on ? null : { kind: 'commit', sha: c.sha })} title={on ? 'Bấm lại để xem toàn bộ nhánh' : 'Chỉ xem thay đổi của commit này'} className={'flex items-center gap-2 truncate rounded px-1.5 py-0.5 text-left ' + (on ? 'bg-accent-soft text-accent-ink' : 'hover:bg-surface-2')}>
                  <span className="font-mono text-ink-3">{c.sha}</span>
                  <span className="truncate">{c.subject}</span>
                  {after && <span className="shrink-0 rounded bg-warn-soft px-1.5 text-[11px] text-warn">sau tự review</span>}
                  {c.at ? <span className="ml-auto shrink-0 text-[11px] text-ink-3"><Ago epoch={c.at} /></span> : null}
                </button>
              )
            })}
          </div>
        )}
      </div>
      {d.files.length === 0 ? (
        <div className={CARD + ' text-[12.5px] text-ink-3'}>{range ? 'Phần này không có thay đổi nào.' : `Nhánh chưa đổi gì so với ${d.base}.`}</div>
      ) : (
        <div className="flex flex-wrap items-start gap-3">
          <FileTree files={files} pick={pick} onPick={setPick} />
          <div className={CARD + ' min-w-0 flex-[999_1_420px] !p-0'}>
            {cur && (
              <>
                <div className="flex items-center gap-2 border-b border-line px-3 py-2 text-[12.5px]">
                  <span className="min-w-0 flex-1 truncate font-mono">{cur.path}</span>
                  {cur.uncommitted && <span className="rounded-full bg-warn-soft px-2 text-[11px] text-warn">chưa commit</span>}
                </div>
                <div className="max-h-[75vh] overflow-auto">
                  <table className="w-full border-collapse font-mono text-[11.5px] leading-[1.5]">
                    <tbody>
                      {rows.map((x, i) =>
                        x.kind === 'hunk' || x.kind === 'meta' ? (
                          <tr key={i} className="bg-blue-soft/40 text-ink-3">
                            <td colSpan={3} className="px-3 py-0.5">
                              {x.text}
                            </td>
                          </tr>
                        ) : (
                          <tr key={i} className={x.kind === 'add' ? 'bg-good-soft/50' : x.kind === 'del' ? 'bg-crit-soft/50' : ''}>
                            <td className="w-10 select-none px-1.5 text-right text-ink-3">{x.a ?? ''}</td>
                            <td className="w-10 select-none px-1.5 text-right text-ink-3">{x.b ?? ''}</td>
                            <td className="whitespace-pre px-2">
                              <span className={'select-none ' + (x.kind === 'add' ? 'text-good' : x.kind === 'del' ? 'text-crit' : 'text-ink-3')}>{x.kind === 'add' ? '+' : x.kind === 'del' ? '−' : ' '}</span>
                              {x.text}
                            </td>
                          </tr>
                        ),
                      )}
                    </tbody>
                  </table>
                </div>
                {d.cut && cur.diff.length >= 120_000 && <div className="px-3 py-2 text-[12px] text-warn">… file quá dài, đã cắt — mở trong Xcode / Terminal để xem đủ.</div>}
              </>
            )}
          </div>
        </div>
      )}
    </section>
  )
}

type ChangeFile = BranchDiff['files'][number]
interface Dir {
  name: string
  key: string
  dirs: Dir[]
  files: ChangeFile[]
}

/** Folders of the changed files, a chain of single folders folded into one row (a/b/c) like GitHub. */
function buildTree(files: ChangeFile[]): Dir {
  const root: Dir = { name: '', key: '', dirs: [], files: [] }
  for (const f of files) {
    const parts = f.path.split('/')
    let d = root
    for (const p of parts.slice(0, -1)) {
      const key = d.key ? `${d.key}/${p}` : p
      let sub = d.dirs.find((x) => x.name === p)
      if (!sub) d.dirs.push((sub = { name: p, key, dirs: [], files: [] }))
      d = sub
    }
    d.files.push(f)
  }
  const fold = (d: Dir): Dir => {
    d.dirs = d.dirs.map(fold).sort((a, b) => a.name.localeCompare(b.name))
    d.files.sort((a, b) => a.path.localeCompare(b.path))
    if (d.key && d.files.length === 0 && d.dirs.length === 1) {
      const only = d.dirs[0]
      return { ...only, name: `${d.name}/${only.name}` }
    }
    return d
  }
  return fold(root)
}

function FileTree({ files, pick, onPick }: { files: ChangeFile[]; pick: string; onPick: (path: string) => void }) {
  const tree = useMemo(() => buildTree(files), [files])
  const [closed, setClosed] = useState<Set<string>>(new Set())
  const toggle = (key: string) =>
    setClosed((c) => {
      const n = new Set(c)
      if (n.has(key)) n.delete(key)
      else n.add(key)
      return n
    })
  const rows = (d: Dir, depth: number): ReactNode[] => {
    const out: ReactNode[] = []
    for (const sub of d.dirs) {
      const shut = closed.has(sub.key)
      out.push(
        <li key={`d:${sub.key}`}>
          <button type="button" onClick={() => toggle(sub.key)} title={sub.key} style={{ paddingLeft: 6 + depth * 12 }} className="flex w-full items-center gap-1 rounded py-[3px] pr-2 text-left font-mono text-[11.5px] text-ink-3 hover:bg-surface-2">
            <span className="w-3 shrink-0">{shut ? '▸' : '▾'}</span>
            <span className="min-w-0 truncate">📁 {sub.name}</span>
          </button>
        </li>,
      )
      if (!shut) out.push(...rows(sub, depth + 1))
    }
    for (const f of d.files)
      out.push(
        <li key={f.path}>
          <button
            type="button"
            onClick={() => onPick(f.path)}
            title={f.path}
            style={{ paddingLeft: 6 + depth * 12 }}
            className={'flex w-full items-center gap-2 rounded py-1 pr-2 text-left text-[12px] ' + (pick === f.path ? 'bg-accent-soft' : 'hover:bg-surface-2')}
          >
            <span className={'w-3 shrink-0 font-mono ' + (KIND_CLS[f.kind] ?? '')}>{f.kind}</span>
            <span className="min-w-0 flex-1 truncate font-mono">{f.path.slice(f.path.lastIndexOf('/') + 1)}</span>
            {f.uncommitted && <span className="size-1.5 shrink-0 rounded-full bg-warn" title="Có thay đổi chưa commit" />}
            <span className="shrink-0 font-mono text-[11px]">
              <span className="text-good">+{f.added}</span> <span className="text-crit">−{f.removed}</span>
            </span>
          </button>
        </li>,
      )
    return out
  }
  return <ul className={CARD + ' flex min-w-[220px] max-w-[360px] flex-[1_1_240px] flex-col gap-0.5 !p-1.5 lg:sticky lg:top-2 lg:max-h-[80vh] lg:overflow-y-auto'}>{rows(tree, 0)}</ul>
}
