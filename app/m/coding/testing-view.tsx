'use client'

import type { CaseState, CaseView, TaskTesting } from '@/lib/modules/coding/testing'
import type { LogTarget } from '@/lib/modules/coding/test-logs'
import { caseGaps, groupCases, pairSteps } from '@/lib/modules/coding/test-groups'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState, useTransition } from 'react'

import { BTN, BTN_GHOST, BTN_PRI, INPUT, Markdown } from '../code-review/ui'
import { caseLogAction, fixAfterMergeAction, caseLogTextAction, logTargetsAction } from './actions'
import { StatePill } from './home'
import { OwnLink, useCaseActs, useMate } from './mate-context'
import { Help } from './help'
import { RunApp } from './run-view'
import { CaseTool, TestTools, ToolsScope } from './test-tools-view'
import { shortSetup } from '@/lib/modules/coding/test-tool-model'

const STATE: Record<CaseState, { text: string; cls: string }> = {
  pass: { text: 'Pass', cls: 'bg-good-soft text-good' },
  fail: { text: 'Fail', cls: 'bg-crit-soft text-crit' },
  skip: { text: 'Bỏ qua', cls: 'bg-surface-2 text-ink-3' },
  todo: { text: 'Chưa test', cls: 'bg-warn-soft text-warn' },
  stale: { text: 'Cần test lại', cls: 'bg-warn-soft text-warn' },
  blocked: { text: 'Chờ task khác', cls: 'bg-surface-2 text-ink-2' },
  running: { text: 'Đang chạy', cls: 'bg-accent-soft text-accent-ink' },
}

export function CasePill({ s }: { s: CaseState }) {
  return <span className={'inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2 py-[1px] text-[12px] ' + STATE[s].cls}>{STATE[s].text}</span>
}

/** Counts for a line like «3 pass · 1 chưa test · 1 chờ task khác». */
export function caseCounts(cases: CaseView[]): string {
  const order: CaseState[] = ['fail', 'todo', 'running', 'stale', 'blocked', 'pass', 'skip']
  return order
    .map((s) => [s, cases.filter((c) => c.state === s).length] as const)
    .filter(([, n]) => n > 0)
    .map(([s, n]) => `${n} ${STATE[s].text.toLowerCase()}`)
    .join(' · ')
}

const open = (c: CaseView) => c.state !== 'pass' && c.state !== 'skip'

/** The cases of one code task (its own, and the ones of other tasks that need its code), in Manual / Auto tabs, with the PR gate. */
export function TaskCases({ t, featureId, onChanged, showHeader = true, compact = false }: { t: TaskTesting; featureId: number; onChanged: () => void; showHeader?: boolean; compact?: boolean }) {
  const mate = useMate()
  // Compact (the task page): only what needs a look — failing, not run, to run again; the passed ones folded.
  const [all_, setAll] = useState(!compact)
  const all = [...t.cases, ...t.foreign]
  // An SDK task's manual cases run on the app that goes with it: tested (and shown) on that app task's page.
  // The app's own manual cases that need this SDK are tested there too (they show on the app task's page).
  const onApp = t.library ? [...t.cases.filter((c) => c.kind === 'manual' && c.needs.some((n) => n.taskId && n.taskId !== t.taskId)), ...t.foreign.filter((c) => c.kind === 'manual')] : []
  const apps = [
    ...new Map([
      ...onApp.filter((c) => c.taskId === t.taskId).flatMap((c) => c.needs.filter((n) => n.taskId && n.taskId !== t.taskId).map((n) => [n.taskId!, { taskId: n.taskId!, key: n.key }] as const)),
      ...onApp.filter((c) => c.taskId !== t.taskId).map((c) => [c.taskId, { taskId: c.taskId, key: c.ownerLabel.split(',')[0] }] as const),
    ]).values(),
  ]
  const manual = all.filter((c) => c.kind === 'manual' && !onApp.includes(c))
  const auto = all.filter((c) => c.kind === 'auto')
  const [tab, setTab] = useState<'manual' | 'auto'>(manual.some(open) || !auto.some(open) ? 'manual' : 'auto')
  const shown = tab === 'manual' ? manual : auto
  const logLeft = manual.filter((c) => c.source === 'agent' && c.logCheck && open(c) && !c.needs.some((n) => !n.ready) && c.logRead?.state !== 'done')
  const embedded = [...new Set(all.flatMap((c) => c.needs.filter((n) => n.via === 'local').map((n) => n.key)))]
  const thin = t.cases.filter((c) => c.source === 'agent' && c.kind === 'manual' && open(c) && caseGaps(c).length > 0).length
  const runApp = !(t.iosApp && t.coded) ? null : mate ? (
    <div className="rounded-md border border-line px-3 py-2 text-[12.5px]">
      <b className="text-[13px]">Chạy app trên máy</b>
      <p className="text-ink-2">
        Máy này chưa có code của task. Build app từ nhánh <span className="font-mono">{t.branch}</span>
        {embedded.length ? ` kèm SDK local của ${embedded.join(', ')}` : ''}, hoặc cài bản build {mate} gửi, rồi test như bên dưới.
      </p>
    </div>
  ) : (
    <RunApp taskId={t.taskId} repoId={t.repoId} worktreeName={t.worktreeName} />
  )
  return (
    <ToolsScope key={t.casesTurn?.state ?? ''} featureId={featureId}>
    <div className="flex flex-col gap-2">
      {showHeader && (
        <div className="flex flex-wrap items-center gap-2">
          <Link href={`/m/coding/t/${t.taskId}?tab=testing`} className="font-mono text-[12.5px] text-ink-3 hover:text-accent-ink">
            {t.label}
          </Link>
          <Link href={`/m/coding/t/${t.taskId}?tab=testing`} className="min-w-0 truncate text-[13.5px] font-medium hover:underline">
            {t.title}
          </Link>
          <span className="text-[12px] text-ink-3">
            {t.repoName}
            {t.branch ? ` · ${t.branch}` : ''}
          </span>
          <StatePill s={t.state} cases={t.casesTurn?.state === 'running'} />
        </div>
      )}
      <CasesTurnBar t={t} follow={compact} onChanged={onChanged} />
      {!onlyWaitsRun(t) && <Gate t={t} />}
      {t.state === 'merged' && manual.some(open) && <MergedLeft t={t} left={manual.filter(open)} />}
      <RetestBar t={t} sdkBelow={compact} onChanged={onChanged} />
      {logLeft.length > 0 && (
        <div className="rounded-md border border-warn/50 bg-warn-soft/40 px-3 py-2 text-[12.5px]">
          <b className="text-warn">{logLeft.length} case manual cần log</b> — test có ghi log rồi gửi agent đọc mới Pass được: {logLeft.map((c) => `«${c.title.length > 60 ? c.title.slice(0, 60) + '…' : c.title}»`).join(', ')}. Mở case (tab Manual) và làm theo khung vàng.
        </div>
      )}
      {t.debugTemp.length > 0 && <DebugLines t={t} onChanged={onChanged} />}
      {!all.length && runApp}
      {!t.coded && !all.length ? (
        <div className="text-[12.5px] text-ink-3">Agent chưa code xong — case test có khi agent xong lượt code.</div>
      ) : !all.length ? (
        <div className="text-[12.5px] text-ink-3">Agent chưa ghi case test nào — nhắn agent liệt kê case (auto / manual) cho task này.</div>
      ) : (
        <>
          <div role="tablist" aria-label="Loại case" className="flex flex-wrap items-center gap-1 border-b border-line">
            {(
              [
                ['manual', `Manual · bạn test (${manual.length})`, manual.filter(open).length],
                ['auto', `Auto · agent / app chạy (${auto.length})`, auto.filter(open).length],
              ] as const
            ).map(([id, label, left]) => (
              <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={'-mb-px border-b-2 px-3 py-1.5 text-[13px] ' + (tab === id ? 'border-accent font-medium text-ink' : 'border-transparent text-ink-3 hover:text-ink')}>
                {label}
                {left > 0 && <span className="ml-1.5 rounded-full bg-warn-soft px-1.5 text-[11px] text-warn">{left} chưa xong</span>}
              </button>
            ))}
            {tab === 'manual' && t.coded && !casesBusy(t) && t.cases.some((c) => c.source === 'agent' && c.kind === 'manual') && <AskDetail taskId={t.taskId} thin={thin} onChanged={onChanged} />}
          </div>
          {tab === 'manual' && manual.length > 0 && <Guide canRun={!!runApp && !mate} />}
          {tab === 'manual' && manual.length > 0 && <TestAbout t={t} own={manual.some((c) => c.taskId === t.taskId && c.source === 'agent')} onChanged={onChanged} />}
          {tab === 'manual' && manual.length > 0 && <TestTools t={t} featureId={featureId} onChanged={onChanged} />}
          {/* Kept mounted on the Auto tab: a build in progress stays followed. */}
          {runApp && <div className={tab === 'manual' ? '' : 'hidden'}>{runApp}</div>}
          {tab === 'manual' && onApp.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-surface-2/40 px-3 py-2 text-[12.5px]">
              <span>
                <b>{onApp.length} case manual test trên app</b> ({onApp.filter(open).length} chưa xong; {onApp.filter((c) => c.taskId === t.taskId).length} của SDK, {onApp.filter((c) => c.taskId !== t.taskId).length} của app cần SDK này) — SDK không tự chạy được, làm hết ở trang task app (đã nhúng SDK này). Kết quả ở đó tính cho cả hai task:
              </span>
              {apps.map((n) => (
                <OwnLink key={n.key} plain={<b>{n.key}</b>} href={`/m/coding/t/${n.taskId}?tab=testing`} className={BTN + ' !py-0.5 text-[12px]'}>
                  Test ở {n.key} →
                </OwnLink>
              ))}
            </div>
          )}
          {!all_ && shown.some((c) => !open(c)) && (
            <button type="button" className="self-start text-[12px] text-ink-3 hover:text-ink" onClick={() => setAll(true)}>
              ▸ Xem tất cả {shown.length} case ({shown.filter((c) => !open(c)).length} đã pass / bỏ qua đang ẩn)
            </button>
          )}
          {all_ && compact && (
            <button type="button" className="self-start text-[12px] text-ink-3 hover:text-ink" onClick={() => setAll(false)}>
              ▾ Chỉ hiện case cần xử lý
            </button>
          )}
          {!all_ && shown.length > 0 && !shown.some(open) && <div className="text-[12.5px] text-good">✓ Không còn case {tab === 'manual' ? 'manual' : 'auto'} nào cần xử lý.</div>}
          {!shown.length ? (
            <div className="text-[12.5px] text-ink-3">{tab === 'manual' && onApp.length ? 'Không còn case manual nào test riêng ở SDK.' : `Không có case ${tab === 'manual' ? 'manual' : 'auto'}.`}</div>
          ) : tab === 'manual' ? (
            <ManualGroups cases={manual} showDone={all_} t={t} featureId={featureId} onChanged={onChanged} />
          ) : (
            <ul className="flex flex-col gap-2">
              {shown.filter((c) => all_ || open(c)).map((c) => (
                <CaseRow key={`${c.taskId}:${c.id}`} c={c} featureId={featureId} foreign={c.taskId !== t.taskId} ownKeys={t.keys} agentBusy={t.agentBusy} onChanged={onChanged} />
              ))}
            </ul>
          )}
        </>
      )}
    </div>
    </ToolsScope>
  )
}

/** The agent is rewriting this task's cases, or will when it is free. */
/**
 * The PR was merged while manual cases were still open: the code is on the parent branch (and its builds) untested.
 * Testing goes on here on that build; what fails is fixed on a new task branch from the parent branch.
 */
function MergedLeft({ t, left }: { t: TaskTesting; left: CaseView[] }) {
  const mate = useMate()
  const router = useRouter()
  const [busy, start] = useTransition()
  const [msg, setMsg] = useState('')
  const failed = left.filter((c) => c.state === 'fail').length
  const make = () =>
    start(async () => {
      const r = await fixAfterMergeAction(t.taskId)
      if (r.ok && r.id) router.push(`/m/coding/t/${r.id}`)
      else setMsg(r.message)
    })
  return (
    <div role="status" className="flex flex-col gap-1.5 rounded-md border border-warn/50 bg-warn-soft/40 px-3 py-2 text-[12.5px]">
      <div>
        <b className="text-warn">PR đã merge khi còn {left.length} case manual chưa xong</b> — code đã vào <span className="font-mono">{t.prBase}</span> (và các bản build từ nhánh đó) khi chưa test tay xong.
      </div>
      <div className="text-ink-2">
        Test tiếp các case dưới đây trên bản build của <span className="font-mono">{t.prBase}</span> và đánh pass / fail như thường. Case fail thì không sửa trên nhánh này nữa (PR đã đóng): tạo task sửa lỗi — nhánh mới cắt từ{' '}
        <span className="font-mono">{t.prBase}</span>, có PR riêng vào lại nhánh đó, case fail ghi sẵn cho agent. Sửa xong và merge thì test lại các case ở đây.
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {!mate && <button type="button" disabled={busy} onClick={make} className={(failed ? BTN_PRI : BTN) + ' !py-0.5 text-[12px]'}>
          {busy ? 'Đang tạo…' : `Tạo task sửa lỗi${failed ? ` (${failed} case fail)` : ''}`}
        </button>}
        {msg && <span className="text-crit">{msg}</span>}
      </div>
    </div>
  )
}

export const casesBusy = (t: TaskTesting) => t.casesTurn?.state === 'running' || t.casesTurn?.state === 'queued'

/** An agent is reading the log of one of these cases: its answer shows at the case. */
export const logBusy = (t: TaskTesting) => [...t.cases, ...t.foreign].some((c) => c.logRead?.state === 'running')

/** The turn rewriting the cases: under way (the list below is still the old one), then how it ended. */
function CasesTurnBar({ t, follow, onChanged }: { t: TaskTesting; /** Reload while waiting (the list of step Testing does it itself). */ follow: boolean; onChanged: () => void }) {
  const c = t.casesTurn
  const waiting = casesBusy(t)
  const poll = waiting && follow
  const reload = useRef(onChanged)
  useEffect(() => {
    reload.current = onChanged
  })
  useEffect(() => {
    if (!poll) return
    const id = setInterval(() => document.visibilityState === 'visible' && reload.current(), 15_000)
    return () => clearInterval(id)
  }, [poll])
  if (!c) return null
  const what = c.tool ? 'tool test' : c.guideOnly ? 'mô tả để test' : c.title ? `case «${c.title}»` : 'cả danh sách case test'
  const time = new Date(c.at * 1000).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })
  return (
    <div role="status" className={'flex flex-col gap-1 rounded-md border px-3 py-2 text-[12.5px] ' + (waiting ? 'border-accent/50 bg-accent-soft/60' : c.state === 'failed' ? 'border-crit/40 bg-crit-soft/50' : 'border-good/40 bg-good-soft/50')}>
      {c.state === 'running' ? (
        <span>
          <span className="mr-1.5 inline-block h-2 w-2 animate-pulse rounded-full bg-accent" aria-hidden />
          <b>Agent đang {c.guideOnly || c.tool ? 'viết' : c.title ? 'xem / viết lại' : 'viết lại'} {what}</b> (từ {time}), {c.tool ? 'không đụng code. Xong thì tool hiện ở khung «Tool test», phần chuẩn bị của các case dùng tool cũng đổi theo.' : c.guideOnly ? 'không đụng code và các case — xong thì hiện ngay bên dưới.' : 'không đụng code. Danh sách bên dưới vẫn là bản cũ, xong sẽ tự đổi — nên đợi xong rồi test tiếp.'}
        </span>
      ) : c.state === 'queued' ? (
        <span>
          <b>Đang chờ agent rảnh để viết {c.guideOnly || c.tool ? '' : 'lại '}{what}.</b>{c.guideOnly || c.tool ? '' : ' Danh sách bên dưới vẫn là bản cũ.'}
        </span>
      ) : c.state === 'failed' ? (
        <span>
          <b className="text-crit">Lượt viết {c.guideOnly || c.tool ? '' : 'lại '}{what} bị lỗi / dừng</b> lúc {time}
          {c.reply ? `: ${c.reply}` : ''}. {c.guideOnly ? 'Các case vẫn giữ nguyên' : 'Danh sách giữ bản cũ'} — gửi lại nếu cần.
        </span>
      ) : (
        <details>
          <summary className="cursor-pointer">
            <b className="text-good">✓ Agent làm xong {what}</b> lúc {time} — xem agent trả lời
          </summary>
          <div className="mt-1 text-ink-2">
            <Markdown text={c.reply} doc />
          </div>
        </details>
      )}
      {waiting && c.note && <span className="whitespace-pre-wrap text-ink-3">Ý của bạn: {c.note}</span>}
    </div>
  )
}

const GUIDE_KEY = 'coding.testGuide'

/** How to test by hand, for whoever opens the list the first time; folded once read (remembered in this browser). */
function Guide({ canRun }: { canRun: boolean }) {
  // Read at once: the cases only come after the page is up (never rendered on the server).
  const [show, setShow] = useState(() => {
    try {
      return localStorage.getItem(GUIDE_KEY) !== 'closed'
    } catch {
      return true
    }
  })
  const toggle = () => {
    setShow(!show)
    try {
      localStorage.setItem(GUIDE_KEY, show ? 'closed' : 'open')
    } catch {}
  }
  return (
    <section aria-label="Hướng dẫn test" className="flex flex-col gap-2 rounded-md border border-accent/40 bg-accent-soft/50 px-3 py-2 text-[13px]">
      <button type="button" onClick={toggle} aria-expanded={show} className="flex items-center gap-1.5 text-left font-semibold">
        <span className="text-ink-3">{show ? '▾' : '▸'}</span>
        Cách test manual
        <span className="ml-auto text-[12px] font-normal text-ink-3">{show ? 'Đã hiểu, thu gọn' : 'Xem hướng dẫn'}</span>
      </button>
      {show && (
        <>
          <ol className="flex list-decimal flex-col gap-1 pl-5 leading-relaxed">
            <li>
              <b>Mở app đúng code của task.</b> {canRun ? 'Chọn một trong hai cách, đừng build cả hai cùng lúc:' : 'Build và chạy app từ nhánh của task này.'}
              {canRun && (
                <ul className="mt-0.5 flex list-disc flex-col gap-0.5 pl-5">
                  <li>
                    <b>Ngay trên trang:</b> ở khung «Chạy app trên máy» bên dưới, chọn máy rồi bấm «Build & chạy».
                  </li>
                  <li>
                    <b>Bằng Xcode</b> (khi cần xem console, đặt breakpoint): bấm «Mở trong Xcode» cũng ở khung đó, chọn scheme và máy rồi Run (⌘R).
                  </li>
                  <li>Đừng chọn simulator có tên bắt đầu bằng «Agent», máy đó để agent chạy test.</li>
                </ul>
              )}
            </li>
            <li>
              <b>Test theo từng nhóm, từ trên xuống.</b> Các case trong một nhóm cần chuẩn bị giống nhau nên làm liền một lượt.
            </li>
            <li>
              <b>Mở từng case</b>, chuẩn bị xong thì làm từng bước; dòng xanh «→» dưới mỗi bước là thứ phải thấy.
            </li>
            <li>
              <b>Tự bấm kết quả</b> (agent không thấy màn hình nên không đánh giùm được):
              <ul className="mt-0.5 flex list-disc flex-col gap-0.5 pl-5">
                <li>
                  <b className="text-good">✓ Pass</b>: đúng hết như mong đợi. Case kế tiếp tự mở ra.
                </li>
                <li>
                  <b className="text-crit">✗ Fail</b>: ghi ngắn lỗi bạn thấy. Rồi nhắn agent của task để sửa, có log thì bấm «Nhờ agent … đọc log».
                </li>
                <li>
                  <b>Bỏ qua…</b>: case không cần cho PR này, phải ghi lý do.
                </li>
              </ul>
            </li>
          </ol>
          <div className="text-[12.5px] text-ink-2">
            Nên test sau khi review xong: code sửa sau lúc bạn test thì case chuyển «Cần test lại». Case manual không chặn push hay PR Draft, chỉ chặn chuyển PR sang Ready for review.
          </div>
        </>
      )}
    </section>
  )
}

/** The manual cases in groups by what they need; the group and the case to do next are open, the rest folded. */
function ManualGroups({ cases, showDone, t, featureId, onChanged }: { cases: CaseView[]; showDone: boolean; t: TaskTesting; featureId: number; onChanged: () => void }) {
  const [picked, setPicked] = useState<Record<string, boolean>>({})
  const groups = groupCases(cases)
  const keyOf = (c: CaseView) => `${c.taskId}:${c.id}`
  const todo = groups.flatMap((g) => g.cases).find((c) => (c.state === 'todo' || c.state === 'stale') && !c.needs.some((n) => !n.ready))
  const next = todo ? keyOf(todo) : ''
  const done = cases.filter((c) => !open(c)).length
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2 text-[12.5px] text-ink-2">
        <span className="shrink-0">
          Đã xong <b>{done}/{cases.length}</b> case
        </span>
        <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-2" aria-hidden>
          <span className="block h-full rounded-full bg-good" style={{ width: `${(done / cases.length) * 100}%` }} />
        </span>
      </div>
      {groups.map((g) => {
        const left = g.cases.filter(open)
        const list = showDone ? g.cases : left
        const show = picked[g.id] ?? g.cases.some((c) => keyOf(c) === next)
        const failed = g.cases.filter((c) => c.state === 'fail').length
        return (
          <section key={g.id} aria-label={g.title} className="rounded-md border border-line">
            <button type="button" onClick={() => setPicked((p) => ({ ...p, [g.id]: !show }))} aria-expanded={show} className="flex w-full items-start gap-2 rounded-md bg-surface-2/60 px-3 py-2 text-left hover:bg-surface-2">
              <span className="text-ink-3">{show ? '▾' : '▸'}</span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-[13.5px] font-semibold">{g.title}</span>
                <span className="text-[12px] text-ink-3">{g.prepare}</span>
              </span>
              {failed > 0 && <span className="shrink-0 rounded-full bg-crit-soft px-2 py-[1px] text-[12px] text-crit">{failed} fail</span>}
              <span className={'shrink-0 rounded-full px-2 py-[1px] text-[12px] ' + (left.length ? 'bg-warn-soft text-warn' : 'bg-good-soft text-good')}>{left.length ? `${g.cases.length - left.length}/${g.cases.length} xong` : `✓ xong ${g.cases.length}`}</span>
            </button>
            {show &&
              (list.length ? (
                <ul className="flex flex-col gap-2 p-2">
                  {list.map((c) => (
                    <CaseRow key={keyOf(c)} c={c} next={keyOf(c) === next} featureId={featureId} foreign={c.taskId !== t.taskId} ownKeys={t.keys} agentBusy={t.agentBusy} onChanged={onChanged} />
                  ))}
                </ul>
              ) : (
                <div className="px-3 py-2 text-[12.5px] text-good">✓ Nhóm này xong hết.</div>
              ))}
          </section>
        )
      })}
    </div>
  )
}

const ABOUT_KEY = 'coding.testAbout'

/** What the feature's tester must know first: what is tested, what each sample name stands for, the feature's own words. */
function TestAbout({ t, own, onChanged }: { t: TaskTesting; /** The task has manual cases of its own here. */ own: boolean; onChanged: () => void }) {
  const { askAgent } = useCaseActs()
  const mate = useMate()
  const [busy, start] = useTransition()
  const [msg, setMsg] = useState('')
  const key = `${ABOUT_KEY}.${mate}${t.taskId}`
  const [show, setShow] = useState(() => {
    try {
      return localStorage.getItem(key) !== 'closed'
    } catch {
      return true
    }
  })
  const toggle = () => {
    setShow(!show)
    try {
      localStorage.setItem(key, show ? 'closed' : 'open')
    } catch {}
  }
  const guides = [...(t.guide ? [{ label: t.label.split(',')[0], guide: t.guide }] : []), ...t.foreignGuides]
  return (
    <>
      {guides.length > 0 && (
        <section aria-label="Mô tả để test" className="flex flex-col gap-3 rounded-md border border-line px-3 py-2 text-[13px]">
          <button type="button" onClick={toggle} aria-expanded={show} className="flex items-center gap-1.5 text-left font-semibold">
            <span className="text-ink-3">{show ? '▾' : '▸'}</span>
            Mô tả và dữ liệu dùng để test
            <span className="ml-auto text-[12px] font-normal text-ink-3">{show ? 'Thu gọn' : `${guides.reduce((n, g) => n + g.guide.data.length, 0)} tên dữ liệu mẫu`}</span>
          </button>
          {show &&
            guides.map(({ label, guide: g }) => (
              <div key={label} className="flex flex-col gap-2">
                {guides.length > 1 && <div className="text-[12px] font-semibold text-ink-3">Case của {label}</div>}
                {g.about && <p className="leading-relaxed whitespace-pre-wrap">{g.about}</p>}
                {g.data.length > 0 && (
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-left text-[12.5px]">
                      <thead>
                        <tr className="text-[12px] text-ink-3">
                          <th className="py-1 pr-3 font-medium">Tên trong case</th>
                          <th className="py-1 pr-3 font-medium">Là gì</th>
                          <th className="py-1 font-medium">Cách chuẩn bị</th>
                        </tr>
                      </thead>
                      <tbody>
                        {g.data.map((d) => (
                          <tr key={d.name} className="border-t border-line align-top">
                            <td className="py-1.5 pr-3 font-medium">{d.name}</td>
                            <td className="py-1.5 pr-3">{d.what}</td>
                            <td className="py-1.5 whitespace-pre-wrap text-ink-2">{d.how || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {g.terms.length > 0 && (
                  <dl className="flex flex-col gap-1 text-[12.5px]">
                    {g.terms.map((x) => (
                      <div key={x.term}>
                        <dt className="inline font-medium">{x.term}</dt>
                        <dd className="inline text-ink-2">: {x.meaning}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </div>
            ))}
          {show && own && t.guide && t.coded && !casesBusy(t) && (
            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              <button
                type="button"
                className={BTN_GHOST + ' !py-0.5 text-[12px]'}
                disabled={busy}
                onClick={() =>
                  start(async () => {
                    const r = await askAgent(t.taskId, '', 'guide')
                    setMsg(r.ok ? 'Đã gửi — agent đang viết lại mô tả.' : r.message)
                    onChanged()
                  })
                }
              >
                Nhờ agent viết lại mô tả
              </button>
              <Help text="Mô tả khó hiểu (không rõ một tên là gì, tạo ra sao): agent viết lại theo mẫu — mỗi tên nói trước nó là gì trên app, rồi cách tạo từng bước. Một lượt agent (tốn token), không sửa code, không đổi case nào." />
              {msg && <span className="text-ink-3">{msg}</span>}
            </div>
          )}
        </section>
      )}
      {own && !t.guide && t.coded && !casesBusy(t) && (
        <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-ink-2">
          <span>Task này chưa có mô tả để test: tên dữ liệu mẫu trong case là gì, chuẩn bị ra sao.</span>
          <button
            type="button"
            className={BTN + ' !py-0.5 text-[12px]'}
            disabled={busy}
            onClick={() =>
              start(async () => {
                const r = await askAgent(t.taskId, '', 'guide')
                setMsg(r.ok ? '' : r.message)
                onChanged()
              })
            }
          >
            Nhờ agent viết mô tả
          </button>
          <Help text="Một lượt agent (tốn token), không sửa code, không đổi case nào. Muốn đổi luôn các tên khó hiểu trong case thì dùng «Nhờ agent viết lại cả danh sách» — lượt đó viết cả mô tả." />
          {msg && <span className="text-crit">{msg}</span>}
        </div>
      )}
    </>
  )
}

function AskDetail({ taskId, thin, onChanged }: { taskId: number; thin: number; onChanged: () => void }) {
  const { askAgent } = useCaseActs()
  const [busy, start] = useTransition()
  const [msg, setMsg] = useState('')
  const [writing, setWriting] = useState(false)
  const [text, setText] = useState('')
  const send = () =>
    start(async () => {
      const r = await askAgent(taskId, '', 'detail', undefined, text)
      setMsg(r.ok ? 'Đã gửi — agent đang viết lại.' : r.message)
      if (r.ok) {
        setWriting(false)
        setText('')
      }
      onChanged()
    })
  if (writing)
    return (
      <div className="flex w-full flex-col gap-1.5 pb-2 text-[12.5px]">
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={3}
          className={INPUT + ' w-full text-[12.5px]'}
          placeholder="Muốn viết lại thế nào (không bắt buộc) — vd: phần chuẩn bị ngắn hơn, mỗi case tối đa 4 bước, tách riêng phần iPad"
          aria-label="Ý của bạn khi agent viết lại cả danh sách case"
          autoFocus
        />
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={BTN_PRI + ' text-[12px]'} disabled={busy} onClick={send}>
            Gửi agent viết lại
          </button>
          <button type="button" className={BTN_GHOST + ' text-[12px]'} onClick={() => setWriting(false)}>
            Thôi
          </button>
          <span className="text-ink-3">Để trống thì agent viết theo mẫu có sẵn: gọn, mỗi bước một dòng kèm kết quả mong đợi, case dài thì tách ra.</span>
          {msg && <span className="text-crit">{msg}</span>}
        </div>
      </div>
    )
  return (
    <span className="ml-auto inline-flex items-center gap-1.5 pb-1">
      {msg && <span className="text-[12px] text-ink-3">{msg}</span>}
      <button
        type="button"
        className={(thin ? BTN : BTN_GHOST) + ' !py-0.5 text-[12px]'}
        onClick={() => {
          setMsg('')
          setWriting(true)
        }}
      >
        {thin ? `Nhờ agent viết lại cả danh sách (${thin} case chưa đủ chi tiết)` : 'Nhờ agent viết lại cả danh sách'}
      </button>
      <Help text="Mở ô để ghi bạn muốn viết lại thế nào, rồi gửi. Một lượt agent (tốn token), không sửa code. Kết quả test đã ghi của case giữ nguyên nếu tiêu đề không đổi. Case cũ được giữ, trừ case agent gom vào case khác hoặc thấy không test được trên app (agent ghi tên từng case bỏ); case không cần thì cũng bấm «Bỏ qua» được. Chỉ một case chưa ưng thì mở case đó → «Trao đổi / nhờ viết lại case này»." />
    </span>
  )
}

function DebugLines({ t, onChanged }: { t: TaskTesting; onChanged: () => void }) {
  const { debugOff } = useCaseActs()
  const [busy, start] = useTransition()
  const [msg, setMsg] = useState('')
  const files = [...new Set(t.debugTemp.map((d) => d.file))]
  return (
    <div className="flex flex-col gap-1 rounded-md border border-warn/50 bg-warn-soft/40 px-3 py-2 text-[12.5px]">
      <div className="flex flex-wrap items-center gap-2">
        <span>
          🪲 <b>{t.debugTemp.length} dòng log debug tạm</b> (DEBUG-TEMP) trong {files.length} file — chưa commit được tới khi gỡ.
        </span>
        <button
          type="button"
          className={BTN + ' ml-auto !py-0.5 text-[12px]'}
          disabled={busy}
          onClick={() =>
            start(async () => {
              const r = await debugOff(t.taskId)
              setMsg(r.message)
              onChanged()
            })
          }
        >
          Gỡ log debug
        </button>
        <Help text="App xoá đúng các dòng có đánh dấu DEBUG-TEMP trong worktree (không chạy agent, không tốn token). Gỡ sau khi đã test xong và lấy log; muốn trace tiếp thì nhờ agent thêm lại." />
      </div>
      <details>
        <summary className="cursor-pointer text-[12px] text-ink-3">Xem các dòng</summary>
        <div className="mt-1 flex flex-col gap-0.5 font-mono text-[11.5px] text-ink-2">
          {t.debugTemp.map((d) => (
            <div key={`${d.file}:${d.line}`} className="break-all">
              {d.file}:{d.line} · {d.text}
            </div>
          ))}
        </div>
      </details>
      {msg && <div className="text-ink-3">{msg}</div>}
    </div>
  )
}

/** The next step to a PR, one click away: push first (task page), else the PR composer (Code review) on this branch. */
export function PrQuick({ t }: { t: TaskTesting }) {
  if (t.state === 'merged' || t.state === 'pr' || !t.coded || t.pushBlocked) return null
  // The PR is there already (the task went back to «ready» while fixing review points): push the fix, the PR follows.
  if (t.openPr)
    return (
      <span className="inline-flex flex-wrap items-center gap-1.5 text-[12px]">
        <a href={t.openPr.url} target="_blank" rel="noreferrer" className="text-accent-ink underline">
          PR #{t.openPr.number}
          {t.openPr.draft ? ' (Draft)' : ''} đã có ↗
        </a>
        <span className="text-ink-3">— duyệt commit & push bản sửa là PR tự cập nhật, không tạo PR mới.</span>
      </span>
    )
  const draft = Boolean(t.prBlocked)
  // Read live from git: the PR is made from what is on origin, so everything must be committed and pushed first.
  const g = t.git
  const why = !g
    ? 'không đọc được trạng thái nhánh'
    : [g.dirty ? `${g.dirty} file chưa commit` : '', !g.pushed ? 'nhánh chưa push lên GitHub' : g.ahead ? `${g.ahead} commit chưa push` : ''].filter(Boolean).join(', ')
  if (why)
    return (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        <span className="text-[12px] text-warn">Chưa soạn PR được: {why}.</span>
        <Link href={`/m/coding/t/${t.taskId}?tab=approve`} className={BTN + ' !py-0.5 text-[12px]'} title="Duyệt commit rồi push nhánh ở tab «Duyệt & commit» — PR tạo từ code đã có trên GitHub">
          Duyệt commit & push →
        </Link>
      </span>
    )
  const q = new URLSearchParams({ view: 'carry', repo: t.repoId, head: t.branch, base: t.prBase, ...(draft ? { draft: '1' } : {}) })
  return (
    <Link href={`/m/code-review?${q}`} className={BTN_PRI + ' !py-0.5 text-[12px]'} title={`Mở Soạn PR (Code review) với nhánh ${t.branch} → ${t.prBase}: tiêu đề, mô tả, label theo quy tắc; rồi bấm tạo trên GitHub${draft ? ' dạng Draft' : ''}. App không tự tạo PR.`}>
      {draft ? 'Soạn PR Draft →' : 'Soạn PR →'}
    </Link>
  )
}

/** Auto cases with no result on the code as it is now. */
export const waitRun = (t: TaskTesting) => t.cases.filter((c) => c.kind === 'auto' && (c.state === 'stale' || c.state === 'todo'))
/** …of which the app's own SDK test run settles these. */
export const bySdkRun = (cs: CaseView[]) => cs.filter((c) => c.link?.href.includes('tab=test'))

/** Push is held by nothing but auto cases waiting on a run: RetestBar says it all, no second box. */
const onlyWaitsRun = (t: TaskTesting) => {
  const left = [...t.cases, ...t.foreign].filter((c) => c.kind === 'auto' && open(c))
  return t.coded && !t.rerun && left.length > 0 && left.length === waitRun(t).length && Boolean(t.pushBlocked?.startsWith('Còn '))
}

/** The names of the cases, folded: there can be a hundred. */
function CaseNames({ cases }: { cases: CaseView[] }) {
  return (
    <details>
      <summary className="cursor-pointer text-ink-3">Xem {cases.length} case</summary>
      <ul className="mt-1 max-h-60 list-disc overflow-y-auto pl-5 text-ink-2">
        {cases.map((c) => (
          <li key={c.id}>{c.title}</li>
        ))}
      </ul>
    </details>
  )
}

/**
 * The auto cases waiting on a run (code changed since, or never run), each kind with the button that runs it:
 * the SDK's own suite the app runs (Test toàn bộ), the rest by the task's agent (a turn, tokens).
 * `sdkBelow`: the page has the SDK's test box with that button (the task page): this points to it, no second button.
 */
function RetestBar({ t, sdkBelow = false, onChanged }: { t: TaskTesting; sdkBelow?: boolean; onChanged: () => void }) {
  const { retest, sdkTest } = useCaseActs()
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  if (t.state === 'merged') return null
  if (t.rerun) return <Rerunning since={t.rerun.since} count={t.rerun.count} taskId={t.taskId} />
  if (!t.coded) return null
  const left = waitRun(t)
  if (!left.length) return null
  const bySdk = bySdkRun(left)
  const byAgent = left.filter((c) => c.source === 'agent' && !bySdk.includes(c))
  const stale = left.some((c) => c.state === 'stale')
  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-warn/50 bg-warn-soft/40 px-3 py-2 text-[12.5px]">
      <div>
        <b className="text-warn">{left.length} case auto cần chạy{stale ? ' lại' : ''}</b>
        {stale ? ' — code đã đổi sau lần chạy trước (commit / sửa mới), kết quả cũ không còn tính.' : ' — chưa có kết quả.'}
        {onlyWaitsRun(t) && ' Pass hết mới push / tạo PR draft được.'}
      </div>
      {bySdk.length > 0 && sdkBelow && (
        <div className="text-ink-2">
          Bấm{' '}
          <button type="button" className="font-medium text-accent-ink hover:underline" onClick={() => document.getElementById('step-sdk-test')?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>
            «Test toàn bộ» ở khung SDK local bên dưới ↓
          </button>{' '}
          — pass thì {bySdk.length} case này tự chuyển Pass.
        </div>
      )}
      {bySdk.length > 0 && !sdkBelow && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-ink-2">App chạy ({bySdk.length})</span>
          <button
            type="button"
            className={BTN_PRI + ' !py-0.5 text-[12px]'}
            disabled={busy}
            onClick={() =>
              start(async () => {
                const r = await sdkTest(t.taskId)
                setMsg(r.message)
                onChanged()
              })
            }
          >
            Chạy «Test toàn bộ» SDK
          </button>
          <Help align="left" text="App chạy toàn bộ test của SDK trong worktree trên máy bạn (không tốn token, mất vài phút). Xong mà pass thì các case này tự chuyển Pass. Theo dõi ở tab «Test & build SDK»." />
        </div>
      )}
      {byAgent.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-ink-2">Agent chạy ({byAgent.length})</span>
          <button
            type="button"
            className={BTN + ' !py-0.5 text-[12px]'}
            disabled={busy}
            onClick={() =>
              start(async () => {
                const r = await retest(t.taskId)
                setMsg(r.message)
                onChanged()
              })
            }
          >
            Nhờ agent chạy lại {byAgent.length} case
          </button>
          <Help align="left" text="Gửi agent của task chạy lại các case này trên code hiện tại và báo kết quả từng case; fail thì agent tìm nguyên nhân. Một lượt agent, tốn token." />
        </div>
      )}
      <CaseNames cases={left} />
      {msg && <span className="text-ink-2">{msg}</span>}
    </div>
  )
}

/** The agent is running the auto cases again: how many, for how long, where to follow it. */
function Rerunning({ since, count, taskId }: { since: number; count: number; taskId: number }) {
  const mate = useMate()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  const s = Math.max(0, Math.floor(now / 1000) - since)
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 rounded-md border border-accent/40 bg-accent-soft px-3 py-2 text-[12.5px]">
      <span className="size-2 animate-pulse rounded-full bg-accent" aria-hidden />
      <span>
        <b className="text-accent-ink">Agent đang chạy lại {count} case auto</b> · <span suppressHydrationWarning>{s >= 60 ? `${Math.floor(s / 60)} phút ${s % 60} giây` : `${s} giây`}</span>. Push khoá tới khi chạy xong và pass.
      </span>
      {!mate && (
        <a href={`/m/coding/t/${taskId}?tab=result`} className="ml-auto text-accent-ink hover:underline">
          Xem agent đang làm →
        </a>
      )}
    </div>
  )
}

function Gate({ t }: { t: TaskTesting }) {
  const mate = useMate()
  if (t.state === 'merged') return <div className="text-[12.5px] text-good">✓ Đã merge vào nhánh cha.</div>
  if (!t.coded) return null
  return t.pushBlocked ? (
    <div className="flex items-start gap-2 rounded-md border border-warn/50 bg-warn-soft/50 px-3 py-2 text-[12.5px]">
      <span>
        🔒 <b>Chưa được push / tạo PR draft.</b> {t.pushBlocked}
      </span>
      <Help text="Push và PR Draft cần: mọi case AUTO (của task này và của task khác cần code của nó) đã Pass / bỏ qua có lý do, không còn log debug tạm, yêu cầu đổi đã cập nhật. Case manual không chặn bước này: tạo PR Draft để Copilot / Code review xem code trước, sửa xong rồi mới test manual." />
    </div>
  ) : t.prBlocked ? (
    <div className="flex items-start gap-2 rounded-md border border-accent/40 bg-accent-soft px-3 py-2 text-[12.5px]">
      <span>
        ✓ <b>Được push và tạo PR Draft</b> — để Copilot / Code review xem code và sửa trước. <b>Chưa chuyển Ready for review</b>: {t.prBlocked}
      </span>
      {!mate && <PrQuick t={t} />}
      <Help text="Thứ tự: case auto pass → push, tạo PR Draft → Copilot review, agent sửa → test manual (code đã ổn định, đỡ phải test lại) → chuyển PR sang Ready for review. Code đổi sau khi đã test thì case bị ảnh hưởng chuyển «cần test lại»." />
    </div>
  ) : (
    <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-good">
      <span>✓ Đủ test — được push, tạo PR vào nhánh cha và chuyển Ready for review.</span>
      {!mate && <PrQuick t={t} />}
    </div>
  )
}

function Section({ label, text }: { label: string; text: string }) {
  if (!text) return null
  return (
    <div className="flex flex-col gap-0.5">
      <div className="text-[11.5px] font-semibold tracking-wide text-ink-3 uppercase">{label}</div>
      <div className="text-[13px] leading-relaxed whitespace-pre-wrap text-ink">{text}</div>
    </div>
  )
}

/** Each step with what must be seen right under it, so the tester does not jump between two lists. */
function StepList({ pairs }: { pairs: NonNullable<ReturnType<typeof pairSteps>> }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="text-[11.5px] font-semibold tracking-wide text-ink-3 uppercase">Các bước và kết quả mong đợi</div>
      <ol className="flex flex-col gap-2">
        {pairs.lines.map((l, i) =>
          l.n === null ? (
            <li key={i} className="text-[13px] font-semibold text-ink">
              {l.text}
            </li>
          ) : (
            <li key={i} className="flex gap-2 text-[13px] leading-relaxed">
              <span className="w-5 shrink-0 text-right font-semibold text-ink-3">{l.n}.</span>
              <div className="min-w-0 flex-1">
                <div className="whitespace-pre-wrap text-ink">{l.text}</div>
                {l.expect && (
                  <div className="mt-0.5 flex gap-1.5 text-good">
                    <span aria-hidden>→</span>
                    <span className="sr-only">Phải thấy:</span>
                    <div className="min-w-0 whitespace-pre-wrap">{l.expect}</div>
                  </div>
                )}
              </div>
            </li>
          )
        )}
      </ol>
      {pairs.rest && <div className="text-[13px] leading-relaxed whitespace-pre-wrap text-ink">{pairs.rest}</div>}
    </div>
  )
}

/** Talk with the agent about one case: what to change or ask; its answer shows here and the case is rewritten in place. */
function CaseTalk({ c, onChanged }: { c: CaseView; onChanged: () => void }) {
  const { askAgent } = useCaseActs()
  const mate = useMate()
  const [writing, setWriting] = useState(false)
  const [text, setText] = useState('')
  const [err, setErr] = useState('')
  const [busy, start] = useTransition()
  const at = c.talk?.state
  const waiting = at === 'queued' || at === 'running'
  // The page follows the task being looked at; the case may be another task's (the SDK's), or wait in line.
  const reload = useRef(onChanged)
  useEffect(() => {
    reload.current = onChanged
  })
  useEffect(() => {
    if (!waiting) return
    const id = setInterval(() => reload.current(), 15_000)
    return () => clearInterval(id)
  }, [waiting])
  const send = () =>
    start(async () => {
      const r = await askAgent(c.taskId, c.id, 'rewrite', undefined, text)
      if (!r.ok) return setErr(r.message)
      setErr('')
      setText('')
      setWriting(false)
      onChanged()
    })
  return (
    <div className="flex flex-col gap-1.5 text-[12.5px]">
      {c.talk && (
        <div className="flex flex-col gap-1 rounded-md border border-line bg-surface-2/40 px-3 py-2">
          <div className="whitespace-pre-wrap text-ink-3">{mate || 'Bạn'}: {c.talk.ask}</div>
          {waiting ? (
            <div className="text-accent-ink">{at === 'running' ? 'Agent đang xem — xong thì trả lời ở đây, case tự đổi theo.' : 'Đang chờ agent rảnh.'}</div>
          ) : at === 'failed' ? (
            <div className="text-crit">Lượt này lỗi / bị dừng{c.talk.reply ? `: ${c.talk.reply}` : ''} — gửi lại.</div>
          ) : (
            <div className="text-ink">
              <b>Agent:</b>
              <Markdown text={c.talk.reply} doc />
            </div>
          )}
        </div>
      )}
      {writing ? (
        <div className="flex flex-wrap items-start gap-2">
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} className={INPUT + ' min-w-[260px] flex-1 text-[12.5px]'} placeholder="Chưa ưng chỗ nào, muốn đổi ra sao, hay hỏi gì — vd: bước 2 chưa rõ chọn loại nào, liệt kê hết ra" aria-label="Trao đổi với agent về case này" autoFocus />
          <button type="button" className={BTN_PRI + ' text-[12px]'} disabled={busy || text.trim().length < 3} onClick={send}>
            Gửi agent {c.ownerLabel.split(',')[0]}
          </button>
          <button type="button" className={BTN_GHOST + ' text-[12px]'} onClick={() => setWriting(false)}>
            Thôi
          </button>
        </div>
      ) : (
        !waiting && (
          <span className="inline-flex items-center gap-1.5">
            <button type="button" className={BTN + ' !py-0.5 text-[12px]'} onClick={() => setWriting(true)}>
              {c.talk ? 'Trao đổi tiếp về case này' : 'Trao đổi / nhờ viết lại case này'}
            </button>
            <Help text="Một lượt agent (tốn token) trên máy có task, không sửa code, không chạy lại test. Agent trả lời ngay tại case; cần thì viết lại đúng case này, các case khác giữ nguyên. Kết quả đã ghi (Pass / Fail) vẫn còn — case đổi nhiều thì bấm «Xoá kết quả» rồi test lại." />
          </span>
        )
      )}
      {err && <span className="text-crit">{err}</span>}
    </div>
  )
}

/** How long a turn has been going, counted on the page. */
function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000))
  useEffect(() => {
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000)
    return () => clearInterval(id)
  }, [])
  const s = Math.max(0, now - since)
  return <span className="tabular-nums">{s < 60 ? `${s} giây` : `${Math.floor(s / 60)} phút ${s % 60} giây`}</span>
}

/** Where the agent stands with a case's log, and what it said. */
function LogAnswer({ read, log = true }: { read: CaseView['logRead']; /** false: asked from the user's words only. */ log?: boolean }) {
  const doing = log ? 'Agent đọc log' : 'Agent tìm lỗi'
  if (!read) return null
  const at = new Date(read.at * 1000).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })
  if (read.state === 'running') return <div className="text-[12.5px] text-accent-ink">Agent đang {log ? 'đọc log và đối chiếu code' : 'tìm lỗi theo mô tả của bạn (không có log)'}: <Elapsed since={read.at} />, thường mất 1–2 phút. Trả lời sẽ hiện ở đây.</div>
  if (read.state === 'failed') return <div className="text-[12.5px] text-crit">{doing}: lượt bị lỗi / dừng — gửi lại.</div>
  const [first = '', ...more] = read.text.split('\n')
  const rest = more.join('\n').trim()
  return (
    <div className={'flex flex-col gap-1 rounded border px-3 py-2 text-[12.5px] ' + (read.verdict === 'fail' ? 'border-crit/40' : read.verdict === 'pass' ? 'border-good/40' : 'border-warn/50')}>
      <div>
        <b className={read.verdict === 'fail' ? 'text-crit' : read.verdict === 'pass' ? 'text-good' : 'text-warn'}>{`${doing}: ${read.verdict === 'fail' ? 'Fail' : read.verdict === 'pass' ? 'Pass' : 'chưa rõ nguyên nhân / kết quả, xem chi tiết'}`}</b>
        <span className="text-ink-3"> · gửi lúc {at}</span>
      </div>
      <Markdown text={first.replace(/^[\s*#>]*KẾT LUẬN\s*:\s*\**\s*(PASS|FAIL|CHƯA RÕ)\**\s*[—–:.-]*\s*/i, '')} />
      <details>
        <summary className="cursor-pointer text-ink-2">Xem chi tiết</summary>
        <div className="mt-1">
          {rest && <Markdown text={rest} doc />}
          <OwnLink href={`/m/coding/t/${read.taskId}`} className="text-accent-ink hover:underline">
            Xem cả lượt →
          </OwnLink>
        </div>
      </details>
    </div>
  )
}

function CaseRow({ c, next = false, featureId, foreign, ownKeys = [], agentBusy = false, onChanged }: { c: CaseView; /** The manual case to do next: open by itself. */ next?: boolean; featureId: number; foreign: boolean; ownKeys?: string[]; /** The task's agent is at work: a request to it waits until it is done. */ agentBusy?: boolean; onChanged: () => void }) {
  const { setCase, askAgent } = useCaseActs()
  const mate = useMate()
  const manual = c.kind === 'manual'
  const pairs = manual ? pairSteps(c) : null
  const [toggled, setToggled] = useState<boolean | null>(null)
  const expanded = toggled ?? (next || c.state === 'fail' || (!manual && c.state === 'blocked'))
  const [ask, setAsk] = useState<'' | 'fail' | 'skip'>('')
  const [note, setNote] = useState('')
  const [err, setErr] = useState('')
  const [info, setInfo] = useState('')
  const [busy, start] = useTransition()
  const set = (status: 'pass' | 'fail' | 'skip' | null, why = '') =>
    start(async () => {
      const r = await setCase(c.taskId, c.id, status, why)
      if (!r.ok) return setErr(r.message)
      setErr(status === 'fail' && !r.asked ? r.message : '')
      setAsk('')
      setNote('')
      onChanged()
    })
  const agent = (kind: 'log' | 'debug', to?: number) =>
    start(async () => {
      const r = await askAgent(c.taskId, c.id, kind, to)
      setInfo(r.ok && !mate ? 'Đã gửi cho agent — xem ở trang task.' : r.message)
      onChanged()
    })
  const waiting = c.needs.filter((n) => !n.ready)
  const logNeeded = manual && c.source === 'agent' && !!c.logCheck
  const logStep: 'record' | 'send' | 'reading' | 'done' = !c.log?.file ? 'record' : !c.logRead || c.logRead.state === 'failed' ? 'send' : c.logRead.state === 'running' ? 'reading' : 'done'
  const canMark = c.source === 'agent' && manual
  // Who can be asked: this case's task, and the tasks it needs that have code (the fault may be on either side).
  // One per task: a needed key that is another subtask of the same task (VT-7447 inside VT-7446's task) is that task.
  const agents = [{ id: c.taskId, label: c.ownerLabel.split(',')[0] }, ...c.needs.filter((n) => n.ready && n.taskId).map((n) => ({ id: n.taskId!, label: n.key }))].filter((a, i, all) => all.findIndex((x) => x.id === a.id) === i)
  return (
    <li className="flex flex-col gap-2 rounded-md border border-line px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="min-w-0 flex-1 text-left text-[13.5px] font-medium hover:underline" onClick={() => setToggled(!expanded)} aria-expanded={expanded}>
          <span className="mr-1.5 text-ink-3">{expanded ? '▾' : '▸'}</span>
          {c.title}
        </button>
        {foreign && (
          <span className="text-[11.5px] text-ink-3" title={`Case do task ${c.ownerLabel} ghi; cần code của task đang xem nên test ở đây`}>
            case của {c.ownerLabel.split(',')[0]}
          </span>
        )}
        {/* What else the case rests on — the task being looked at is not listed (it is here). */}
        {c.needs
          .filter((n) => !ownKeys.includes(n.key))
          .filter((n, i, l) => !n.taskId || l.findIndex((x) => x.taskId === n.taskId) === i)
          .map((n) => (
            <span
              key={n.key}
              className={'shrink-0 rounded-full border px-1.5 py-[1px] font-mono text-[11px] ' + (n.ready ? 'border-good/40 text-good' : 'border-warn/50 text-warn')}
              title={`${n.key} · ${n.title || 'chưa có task'}${n.repoName ? ` (${n.repoName})` : ''}${n.via === 'local' ? ' — SDK local của task này đã nhúng vào app, build app là có code của nó' : n.via === 'release' ? ' — app đã ghim bản SDK phát hành của task này' : n.ready ? ' — task đã code xong; build cùng code của nó để test' : ' — task chưa code xong: chưa test được'}`}
            >
              {n.via === 'local' ? `✓ SDK local ${n.key}` : n.via === 'release' ? `✓ SDK ${n.key} (bản phát hành)` : n.ready ? `+ code ${n.key}` : `chờ ${n.key}`}
            </span>
          ))}
        {logNeeded && c.state !== 'pass' && c.state !== 'skip' && (
          <span className="shrink-0 rounded-full bg-warn-soft px-2 py-[1px] text-[11.5px] text-warn" title="Phải ghi log khi test và gửi agent đọc trước khi Pass">
            {logStep === 'record' ? '● cần ghi log' : logStep === 'send' ? '● gửi agent đọc log' : logStep === 'reading' ? 'agent đang đọc log' : 'agent đã đọc log'}
          </span>
        )}
        {(c.talk?.state === 'running' || c.talk?.state === 'queued') && <span className="shrink-0 rounded-full bg-accent-soft px-2 py-[1px] text-[11.5px] text-accent-ink">{c.talk.state === 'running' ? 'agent đang xem case này' : 'chờ agent rảnh'}</span>}
        <CasePill s={c.state} />
      </div>
      {expanded && (
        <div className="flex flex-col gap-2 pl-4">
          {mate && logNeeded && c.state !== 'skip' && <div className="text-[12.5px] text-warn">Case này cần log mới Pass được. Log chỉ ghi được ở máy {mate}: nhờ họ test, hoặc nhận task về máy này.</div>}
          {!mate && logNeeded && !waiting.length && c.state !== 'skip' && (
            <div className="flex flex-col gap-1.5 rounded-md border border-warn/50 bg-warn-soft/40 px-3 py-2 text-[12.5px]">
              <div className="font-semibold text-warn">Case này cần log để xác nhận — làm đủ 3 bước rồi mới Pass được</div>
              <div className="text-ink-2">Agent sẽ tìm trong log: {c.logCheck}</div>
              <ol className="flex flex-col gap-1">
                <li className={logStep === 'record' ? 'font-semibold' : 'text-ink-3'}>
                  {logStep === 'record' ? '①' : '✓'} Chọn máy / app ở khung «Log khi test» bên dưới → «Bắt đầu ghi log» → làm theo các bước → «Xong, lấy log».
                  {c.log?.error ? <span className="text-crit"> Lần ghi trước lỗi: {c.log.error}</span> : ''}
                </li>
                <li className={logStep === 'send' ? 'font-semibold' : 'text-ink-3'}>
                  {logStep === 'record' || logStep === 'send' ? '②' : '✓'} Gửi log cho agent đọc{' '}
                  {logStep === 'send' && (
                    <button type="button" className={BTN_PRI + ' ml-1 !py-0.5 text-[12px]'} disabled={busy} onClick={() => agent('log', c.taskId)}>
                      Gửi log cho agent {agents[0].label} đọc
                    </button>
                  )}
                </li>
                <li className={logStep === 'reading' || logStep === 'done' ? 'font-semibold' : 'text-ink-3'}>
                  ③ Agent đọc xong tự ghi Pass / Fail. Log chưa đủ rõ thì bạn tự ghi.
                  {logStep === 'reading' && <span className="text-ink-3"> Agent đang đọc…</span>}
                </li>
              </ol>
              <LogAnswer read={c.logRead} log={!!c.log?.file} />
            </div>
          )}
          {manual && c.source === 'agent' && open(c) && caseGaps(c).length > 0 && (
            <div className="text-[12.5px] text-warn">
              Case chưa đủ chi tiết để test: {caseGaps(c).join('; ')}. Bấm «Trao đổi / nhờ viết lại case này» bên dưới, hoặc viết lại cả danh sách {foreign ? `ở trang task ${c.ownerLabel}` : 'bằng nút ở đầu tab Manual'}.
            </div>
          )}
          <CaseTool c={manual ? c : null}>{(has, panel) => <Section label="Chuẩn bị" text={has ? shortSetup(c.setup, panel) : c.setup} />}</CaseTool>
          {pairs ? (
            <StepList pairs={pairs} />
          ) : (
            <>
              <Section label={manual ? 'Các bước' : 'Test / lệnh'} text={c.steps} />
              <Section label="Kết quả mong đợi" text={c.expect} />
            </>
          )}
          <Section label="Kiểm tra thêm" text={c.verify} />
          {c.command && <div className="font-mono text-[12px] break-all text-ink-3">$ {c.command}</div>}
          {c.detail.length > 0 && (
            <div className="flex flex-col gap-0.5 text-[12.5px] text-ink-2">
              {c.detail.map((d, i) => (
                <div key={i} className="break-words">
                  {d}
                </div>
              ))}
            </div>
          )}
          {c.result && (
            <div className="text-[12.5px] text-ink-3">
              Kết quả: {c.result.status === 'pass' ? 'Pass' : c.result.status === 'fail' ? 'Fail' : 'Bỏ qua'}
              {c.result.by ? ` · ${c.result.by}` : ''}
              {c.result.note ? ` — “${c.result.note}”` : ''}
            </div>
          )}
          {waiting.map((n) => (
            <div key={n.key} className="flex flex-wrap items-center gap-2 text-[12.5px] text-warn">
              <span>
                Cần code của <b>{n.key}</b>
                {n.title ? ` · ${n.title}` : ''}
                {n.repoName ? ` (${n.repoName})` : ''} — {n.taskId ? 'task chưa code xong.' : 'chưa có task code.'}
              </span>
              {n.taskId ? (
                <OwnLink href={`/m/coding/t/${n.taskId}`} className={BTN + ' !py-0.5 text-[12px]'}>
                  Mở task {n.key}
                </OwnLink>
              ) : (
                !mate && n.createHref && (
                  <>
                    <Link href={n.createHref} className={BTN_PRI + ' !py-0.5 text-[12px]'}>
                      Tạo task code {n.key}
                    </Link>
                    <Help text={`Mở form Task mới ở bước Task & code, điền sẵn ${n.key} và repo. Chưa tạo gì cho tới khi bạn lưu; tạo xong cho agent code phần đó rồi quay lại test case này cùng task hiện tại.`} />
                  </>
                )
              )}
            </div>
          ))}
          {c.source === 'agent' && c.id.startsWith('a:') && <CaseTalk c={c} onChanged={onChanged} />}
          {c.link && (
            <OwnLink href={c.link.href} className="self-start text-[12px] text-accent-ink hover:underline">
              {c.link.label} →
            </OwnLink>
          )}
          {!mate && manual && c.source === 'agent' && !waiting.length && <LogBox c={c} featureId={featureId} onChanged={onChanged} />}
          {manual && c.source === 'agent' && !waiting.length && (
            <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
              {agents.map((a) => (
                <span key={a.id} className="inline-flex items-center gap-1.5">
                  {c.log?.file && (
                    <button type="button" className={BTN + ' !py-0.5 text-[12px]'} disabled={busy || agentBusy} onClick={() => agent('log', a.id)}>
                      Nhờ agent {a.label} đọc log
                    </button>
                  )}
                  <button type="button" className={BTN_GHOST + ' !py-0.5 text-[12px]'} disabled={busy || agentBusy} onClick={() => agent('debug', a.id)}>
                    Nhờ agent {a.label} gắn log debug
                  </button>
                </span>
              ))}
              <Help text="Mỗi nút là một lượt agent (tốn token). «Đọc log»: gửi case, ghi chú của bạn và trích log lần test (dòng ERROR / WARN / DEBUG-TEMP + các dòng cuối) để agent đối chiếu code, tìm nguyên nhân — lỗi ở task mình thì sửa, ở task khác thì chỉ ra. «Gắn log debug»: agent thêm log tạm (đánh dấu DEBUG-TEMP, không đổi logic) dọc luồng của case; test lại có ghi log rồi nhờ đọc. Log tạm không commit được — gỡ bằng «Gỡ log debug»." />
              {info && !c.logRead && <span className="text-ink-3">{info}</span>}
            </div>
          )}
          {!(logNeeded && !waiting.length && c.state !== 'skip') && <LogAnswer read={c.logRead} log={!!c.log?.file} />}
        </div>
      )}
      {manual && !expanded ? null : ask ? (
        <div className="flex flex-wrap items-start gap-2">
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} className={INPUT + ' min-w-[260px] flex-1 text-[12.5px]'} placeholder={ask === 'fail' ? 'Thấy lỗi gì (ngắn gọn)' : 'Vì sao không cần test case này'} aria-label={ask === 'fail' ? 'Lỗi thấy được' : 'Lý do bỏ qua'} autoFocus />
          <button type="button" className={BTN_PRI + ' text-[12px]'} disabled={busy} onClick={() => set(ask, note)}>
            {busy ? 'Đang ghi…' : ask === 'skip' ? 'Bỏ qua case' : 'Ghi fail, nhờ agent tìm lỗi'}
          </button>
          <button type="button" className={BTN_GHOST + ' text-[12px]'} onClick={() => setAsk('')}>
            Thôi
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-1.5">
          {canMark && c.state !== 'pass' && !waiting.length && (
            <>
              <button type="button" className={BTN + ' !py-0.5 text-[12px]'} disabled={busy || (logNeeded && logStep !== 'done')} title={logNeeded && logStep !== 'done' ? 'Ghi log và cho agent đọc trước' : undefined} onClick={() => set('pass')}>
                ✓ Pass{logNeeded && logStep !== 'done' ? ' (cần agent đọc log)' : ''}
              </button>
              <button type="button" className={BTN + ' !py-0.5 text-[12px]'} disabled={busy} onClick={() => setAsk('fail')}>
                ✗ Fail
              </button>
              <Help text="Bạn tự làm theo các bước rồi ghi kết quả. Kết quả gắn với code lúc test: code của task (hoặc task nó cần) sửa sau đó thì case chuyển «Cần test lại». Fail: ghi lỗi thấy được. Agent tự tìm nguyên nhân (đọc log nếu case đã ghi log) và sửa nếu lỗi ở code task này (một lượt agent)." />
            </>
          )}
          {c.state === 'pass' && c.result?.auto && (
            <button type="button" className={BTN + ' !py-0.5 text-[12px]'} disabled={busy} title="Agent ghi Pass theo log. Màn hình không đúng như mong đợi thì đổi ở đây." onClick={() => setAsk('fail')}>
              Đổi thành Fail
            </button>
          )}
          {c.state !== 'skip' && c.state !== 'pass' && (
            <>
              <button type="button" className={BTN_GHOST + ' !py-0.5 text-[12px]'} disabled={busy} onClick={() => setAsk('skip')}>
                Bỏ qua…
              </button>
              <Help text="Case không cần cho PR này (vd đã có test khác phủ, môi trường chưa có): ghi lý do — lý do lưu lại cùng case. Case bỏ qua không chặn push / PR nữa." />
            </>
          )}
          {c.result && (
            <button type="button" className="text-[12px] text-ink-3 hover:text-ink" disabled={busy} onClick={() => set(null)}>
              Xoá kết quả
            </button>
          )}
          {err && <span className="text-[12px] text-crit">{err}</span>}
        </div>
      )}
    </li>
  )
}

/**
 * The devices / apps to record from, scanned once for every log box of the page (a task has many cases; each
 * scan runs simctl + devicectl). Kept 30 s; «Quét lại» forces a new scan.
 */
let targetScan: { featureId: number; at: number; p: Promise<Awaited<ReturnType<typeof logTargetsAction>>> } | null = null
function scanTargets(featureId: number, fresh = false) {
  if (fresh || !targetScan || targetScan.featureId !== featureId || Date.now() - targetScan.at > 30_000) targetScan = { featureId, at: Date.now(), p: logTargetsAction(featureId) }
  return targetScan.p
}

/** Record the app's logs while testing a case by hand: pick the device and the app, start, test, stop. */
function LogBox({ c, featureId, onChanged }: { c: CaseView; featureId: number; onChanged: () => void }) {
  const [targets, setTargets] = useState<LogTarget[] | null>(null)
  const [pick, setPick] = useState('')
  const [busy, start] = useTransition()
  const [msg, setMsg] = useState('')
  const [text, setText] = useState<string | null>(null)
  const log = c.log
  const recording = !!log && log.end === null
  const scan = (fresh = false) =>
    start(async () => {
      const r = await scanTargets(featureId, fresh)
      const ts = r.targets ?? []
      setTargets(ts)
      let saved = ''
      try {
        saved = localStorage.getItem('coding.logTarget') ?? ''
      } catch {}
      const keys = ts.flatMap((t) => t.apps.map((a) => `${t.kind}|${t.id}|${a.bundleId}`))
      setPick(keys.includes(saved) ? saved : keys[0] ?? '')
      if (!keys.length) setMsg('Không thấy simulator đang chạy hay iPhone đang cắm có cài app của việc này.')
    })
  useEffect(() => {
    if (targets === null && !recording) scan()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const begin = () =>
    start(async () => {
      const [kind, id, bundleId] = pick.split('|')
      const t = targets?.find((x) => x.kind === kind && x.id === id)
      try {
        localStorage.setItem('coding.logTarget', pick)
      } catch {}
      const r = await caseLogAction(c.taskId, c.id, 'start', { kind: kind as 'sim' | 'device', id, name: t?.name ?? id, bundleId })
      setMsg(r.message)
      onChanged()
    })
  const finish = () =>
    start(async () => {
      setMsg('Đang lấy log từ máy…')
      const r = await caseLogAction(c.taskId, c.id, 'finish')
      setMsg(r.message)
      setText(null)
      onChanged()
    })
  const view = () =>
    start(async () => {
      const r = await caseLogTextAction(c.taskId, c.id)
      setText(r.ok ? (r.text ?? '') : r.message)
    })
  return (
    <div className="flex flex-col gap-1.5 rounded-md bg-surface-2 px-3 py-2 text-[12.5px]">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">Log khi test</span>
        <Help text="App lấy file log của chính app (log SDK + MXLog, kể cả dòng DEBUG-TEMP agent gắn) trong đúng khoảng thời gian bạn test — từ simulator đang chạy hoặc iPhone đang cắm (bản dev cài từ Xcode). Không cài gì lên máy, không gửi đi đâu; log lưu trong data/ của app. Có log thì nhờ agent đọc để tìm nguyên nhân." align="left" />
        {recording ? (
          <>
            <span className="text-accent-ink">● Đang ghi từ {new Date(log!.start * 1000).toLocaleTimeString('vi-VN')} trên {log!.target.name} ({log!.target.bundleId}) — test xong bấm:</span>
            <button type="button" className={BTN_PRI + ' !py-0.5 text-[12px]'} disabled={busy} onClick={finish}>
              Xong, lấy log
            </button>
            <button type="button" className="text-[12px] text-ink-3 hover:text-ink" disabled={busy} onClick={() => start(async () => (await caseLogAction(c.taskId, c.id, 'drop'), onChanged()))}>
              Huỷ
            </button>
          </>
        ) : (
          <>
            {targets && targets.some((t) => t.apps.length) && (
              <select value={pick} onChange={(e) => setPick(e.target.value)} className={INPUT + ' !w-auto !py-0.5 text-[12px]'} aria-label="Máy và app lấy log">
                {targets.map((t) => (
                  <optgroup key={t.id} label={t.name}>
                    {t.apps.map((a) => (
                      <option key={a.bundleId} value={`${t.kind}|${t.id}|${a.bundleId}`}>
                        {a.name} · {a.bundleId}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            )}
            <button type="button" className={BTN + ' !py-0.5 text-[12px]'} disabled={busy || !pick} onClick={begin}>
              {log?.file ? 'Ghi log lại' : 'Bắt đầu ghi log'}
            </button>
            <button type="button" className="text-[12px] text-ink-3 hover:text-ink" disabled={busy} onClick={() => scan(true)}>
              Tìm lại máy
            </button>
          </>
        )}
      </div>
      {log?.file && !recording && (
        <div className="flex flex-wrap items-center gap-2 text-ink-2">
          <span>
            Log {new Date(log.start * 1000).toLocaleTimeString('vi-VN')}–{log.end ? new Date(log.end * 1000).toLocaleTimeString('vi-VN') : ''} · {log.target.name}: {log.lines} dòng · <span className={log.errors ? 'text-crit' : ''}>{log.errors} ERROR</span> · {log.warnings} WARN{log.marked ? ` · ${log.marked} DEBUG-TEMP` : ''}
          </span>
          <button type="button" className="text-[12px] text-accent-ink hover:underline" disabled={busy} onClick={() => (text === null ? view() : setText(null))}>
            {text === null ? 'Xem log' : 'Ẩn log'}
          </button>
        </div>
      )}
      {log?.error && !recording && <div className="text-crit">{log.error}</div>}
      {msg && <div className="text-ink-3">{msg}</div>}
      {text !== null && <pre className="max-h-[360px] overflow-auto rounded bg-surface px-2 py-1.5 font-mono text-[11px] leading-snug whitespace-pre-wrap break-all text-ink-2">{text}</pre>}
    </div>
  )
}
