'use client'

import Link from 'next/link'
import { useRef, useState } from 'react'

import { type ItemKind, KIND_LABEL, STEP_LABEL, type StepId, type StepStatus, type TaskState, taskStateLabel } from '@/lib/modules/coding/model'

import { BACK_BTN, BTN, BTN_PRI, CARD, Markdown } from '../../code-review/ui'
import { KIND_TONE } from '../home'
import { Help } from '../help'
import { CodeChanges } from '../t/[taskId]/work-view'

export interface TeamWorkData {
  kind: ItemKind
  name: string
  key: string
  title: string
  released: boolean
  repos: Array<{ name: string; baseRef: string; scope?: string }>
  steps: StepId[]
  progress: { current: StepId; index: number; total: number; state: StepStatus; steps?: Partial<Record<StepId, StepStatus>> } | null
  members: Array<{
    member: string
    updatedAt: string
    approvedAnalysis: { at: string; by: string } | null
    tasks: TeamTaskData[]
  }>
  docs: Array<{ file: string; title: string; text: string; parts: Array<{ id: string; title: string; state: 'todo' | 'ok' | 'fix' | 'changed'; by: string; at: string }> }>
  changes: Array<{
    id: string
    title: string
    owner: string
    created: string
    status: string
    summary: string
    threads: Array<{ id: string; to: string; topic: string; status: string; outcome: string }>
    done: number
    total: number
  }>
  decisions: Array<{ name: string; title: string }>
  localId: number | null
}

export interface TeamTaskData {
  id: number
  mode: string
  docKind: string
  uiMockup: boolean
  repo: string
  jiraKey: string
  title: string
  note: string
  branch: string
  baseRef: string
  state: string
  summary: string
  doc: string
  published: boolean
  costUsd: number
  updatedAt: number
  recent: Array<{ role: string; text: string; at: number }>
  /** Code tasks: null = the member's app does not share cases yet (older version). */
  cases: Array<{ title: string; kind: string; status: string }> | null
  report: string
}

const STEP_STATE: Record<StepStatus, { label: string; tone: string }> = {
  done: { label: 'xong', tone: 'border-good/40 text-good' },
  approved: { label: 'đã duyệt — chưa đăng', tone: 'border-good/40 text-good' },
  skipped: { label: 'bỏ qua', tone: 'border-line text-ink-3 line-through' },
  active: { label: 'đang làm', tone: 'border-accent bg-accent-soft font-semibold text-accent-ink' },
  waiting: { label: 'chờ duyệt', tone: 'border-warn/60 bg-warn-soft text-warn' },
  todo: { label: 'chưa tới', tone: 'border-line text-ink-3' },
}

const PART_STATE: Record<string, { label: string; tone: string }> = {
  ok: { label: 'đã duyệt', tone: 'bg-good-soft text-good' },
  fix: { label: 'đã góp ý, chờ sửa', tone: 'bg-warn-soft text-warn' },
  changed: { label: 'đã sửa, chờ duyệt lại', tone: 'bg-warn-soft text-warn' },
  todo: { label: 'chưa duyệt', tone: 'bg-ground text-ink-3' },
}

const CASE_STATE: Record<string, { label: string; tone: string }> = {
  pass: { label: 'đạt', tone: 'text-good' },
  fail: { label: 'lỗi', tone: 'text-crit' },
  skip: { label: 'bỏ qua', tone: 'text-ink-3' },
  todo: { label: 'chưa test', tone: 'text-ink-3' },
}

const MODE = { analyze: 'Phân tích', doc: 'Tài liệu', code: 'Code', change: 'Thay đổi yêu cầu', plan: 'Chia task Jira', investigate: 'Điều tra', lessons: 'Bài học' } as Record<string, string>

/** A teammate's work, read-only: where it stands, its documents, who does what, change requests, decisions. */
export function TeamWorkView({ work: w }: { work: TeamWorkData }) {
  const [doc, setDoc] = useState(w.docs[0]?.file ?? '')
  const shown = w.docs.find((d) => d.file === doc)
  const docsRef = useRef<HTMLElement>(null)
  /** Open a document below and bring it into view (from a doc task). */
  const openDoc = (file: string) => {
    setDoc(file)
    requestAnimationFrame(() => docsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
  }
  return (
    <div className="flex flex-col gap-[18px]">
      <header className="flex flex-col gap-2.5 border-b border-line pb-4">
        <Link href="/m/coding" className={BACK_BTN}>
          ← Danh sách việc
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-[22px] font-semibold tracking-tight">
            <span className={'mr-2 rounded px-1.5 py-[1px] align-middle text-[12px] font-semibold ' + KIND_TONE[w.kind]}>{KIND_LABEL[w.kind]}</span>
            <span className="font-mono font-normal text-ink-3">{w.key}</span> {w.title}
          </h1>
          <div className="ml-auto flex gap-2">
            {w.localId ? (
              <Link href={`/m/coding/${w.localId}`} className={BTN_PRI}>
                Mở việc (đã tham gia)
              </Link>
            ) : (
              <Link href={`/m/coding?view=new&join=${w.kind}/${encodeURIComponent(w.name)}`} className={BTN_PRI} title="Thêm việc này vào máy bạn để làm chung (chọn repo / nhánh theo việc của member)">
                Tham gia làm chung
              </Link>
            )}
            {!w.localId && <Help text="Mở form Thêm việc ở chế độ Tham gia, chọn sẵn thư mục chung của việc này và điền repo / nhánh cha theo việc của member. Chỉ khi bấm Tham gia ở đó mới tạo việc trên máy bạn." />}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-ink-3">
          <span className="rounded bg-blue-soft px-1.5 py-[1px] text-[11.5px] font-semibold text-blue-ink">Chỉ xem</span>
          {w.repos.map((r) => (
            <span key={r.name} className={'rounded border px-1.5 py-[1px] text-[12px] ' + (r.scope ? 'border-warn/60 text-ink' : 'border-line text-ink-2')} title={r.scope ? `Phạm vi riêng: ${r.scope}` : r.baseRef}>
              {r.name}
              {r.scope ? ' *' : ''}
            </span>
          ))}
          {w.released && <span className="text-good">Đã release</span>}
        </div>
      </header>

      <section aria-label="Tiến độ" className={CARD + ' flex flex-col gap-2'}>
        <h2 className="text-[14px] font-semibold">Tiến độ</h2>
        <ol className="flex flex-wrap gap-1.5">
          {w.steps.map((s, i) => {
            const cur = w.progress?.current === s
            const st = w.progress?.steps?.[s] ?? (w.progress ? (i + 1 < w.progress.index ? 'done' : cur ? 'active' : 'todo') : 'todo')
            const look = STEP_STATE[st]
            return (
              <li key={s} className={'rounded-full border px-2.5 py-[3px] text-[12px] ' + (cur ? STEP_STATE.active.tone : look.tone)} title={look.label}>
                {st === 'done' ? '✓ ' : ''}
                {i + 1}. {STEP_LABEL[s]}
                <span className="ml-1 text-[11px] font-normal opacity-80">· {look.label}</span>
              </li>
            )
          })}
        </ol>
        {w.progress && (
          <span className="text-[12.5px] text-ink-2">
            Đang ở bước {w.progress.index}/{w.progress.total}: <b>{STEP_LABEL[w.progress.current]}</b> — {STEP_STATE[w.progress.state].label}.
          </span>
        )}
      </section>

      <section aria-label="Ai đang làm" className={CARD + ' flex flex-col gap-2.5'}>
        <h2 className="text-[14px] font-semibold">
          Ai đang làm gì <span className="text-[12px] font-normal text-ink-3">— bấm vào từng task để xem chi tiết (chỉ xem)</span>
        </h2>
        {w.members.length === 0 && <span className="text-[12.5px] text-ink-3">Chưa có member nào ghi trạng thái.</span>}
        {w.members.map((m) => (
          <div key={m.member} className="flex flex-col gap-1">
            <div className="text-[13px]">
              <span className="font-semibold">{m.member}</span> <span className="text-[12px] text-ink-3">· cập nhật {m.updatedAt ? new Date(m.updatedAt).toLocaleString('vi-VN') : '—'}</span>
              {m.approvedAnalysis && <span className="ml-2 text-[12px] text-good">✓ đã duyệt bản phân tích</span>}
            </div>
            {m.tasks.map((t) => (
              <TaskDetail key={t.id} t={t} member={m.member} kind={w.kind} name={w.name} docs={w.docs} onOpenDoc={openDoc} />
            ))}
          </div>
        ))}
      </section>

      {w.changes.length > 0 && (
        <section aria-label="Thay đổi yêu cầu" className={CARD + ' flex flex-col gap-2'}>
          <h2 className="text-[14px] font-semibold">Thay đổi yêu cầu · {w.changes.length}</h2>
          {w.changes.map((c) => (
            <details key={c.id} className="border-t border-line pt-1.5 text-[12.5px] first-of-type:border-t-0">
              <summary className="cursor-pointer">
                <span className="font-mono font-semibold">{c.id}</span> {c.title}{' '}
                <span className="text-ink-3">
                  · {c.owner} · {c.total ? `${c.done}/${c.total} mục` : c.status} · {c.threads.filter((t) => t.status === 'agreed').length}/{c.threads.length} trao đổi đã chốt
                </span>
              </summary>
              <div className="mt-1.5 flex flex-col gap-1 pl-3">
                {c.summary && <span className="text-ink-2">{c.summary}</span>}
                {c.threads.map((t) => (
                  <span key={t.id}>
                    <span className="font-mono text-ink-3">{t.id}</span> {t.to} — {t.topic}: <span className={t.status === 'agreed' ? 'text-good' : 'text-warn'}>{t.status === 'agreed' ? `chốt: ${t.outcome}` : ({ draft: 'nháp', sent: 'đã gửi', answered: 'đã phản hồi' } as Record<string, string>)[t.status] ?? t.status}</span>
                  </span>
                ))}
              </div>
            </details>
          ))}
        </section>
      )}

      {w.docs.length > 0 && (
        <section ref={docsRef} aria-label="Tài liệu" className={CARD + ' flex scroll-mt-4 flex-col gap-2.5'}>
          <h2 className="text-[14px] font-semibold">Tài liệu · {w.docs.length}</h2>
          <div className="flex flex-wrap gap-1.5">
            {w.docs.map((d) => {
              const ok = d.parts.filter((x) => x.state === 'ok').length
              return (
                <button key={d.file} type="button" aria-pressed={doc === d.file} onClick={() => setDoc(d.file)} className={'h-[28px] rounded-full border px-3 text-[12px] ' + (doc === d.file ? 'border-accent text-accent-ink' : 'border-line text-ink-3')}>
                  {d.title}
                  {d.parts.length > 0 && <span className={'ml-1.5 ' + (ok === d.parts.length ? 'text-good' : 'text-ink-3')}>{ok === d.parts.length ? '✓' : `${ok}/${d.parts.length}`}</span>}
                </button>
              )
            })}
          </div>
          {shown && shown.parts.length > 0 && <DocParts parts={shown.parts} />}
          {shown && <Markdown text={shown.text} doc imageBase={`/api/coding/file?team=${w.kind}/${encodeURIComponent(w.name)}&rel=docs/`} />}
        </section>
      )}

      {w.decisions.length > 0 && (
        <section aria-label="Quyết định" className={CARD + ' flex flex-col gap-1'}>
          <h2 className="text-[14px] font-semibold">Quyết định · {w.decisions.length}</h2>
          {w.decisions.map((d) => (
            <span key={d.name} className="text-[12.5px]">
              <span className="font-mono text-[11.5px] text-ink-3">{d.name.slice(0, 13)}</span> {d.title}
            </span>
          ))}
        </section>
      )}
      {!w.localId && (
        <p className="text-[12px] text-ink-3">
          Đang xem chỉ đọc — không có gì được tạo trên máy bạn hay ghi lên thư mục chung. Muốn làm chung thì “Tham gia làm chung”. <Link href="/m/coding" className={BTN + ' ml-1'}>Quay lại</Link>
        </p>
      )}
    </div>
  )
}

/** Where each part of a document stands in review: approved, feedback sent, rewritten since approval, not looked at. */
function DocParts({ parts }: { parts: TeamWorkData['docs'][number]['parts'] }) {
  const count = (k: string) => parts.filter((p) => p.state === k).length
  return (
    <details className="rounded-md border border-line px-3 py-2 text-[12.5px]">
      <summary className="cursor-pointer">
        Duyệt từng phần: <span className="text-good">{count('ok')} đã duyệt</span>
        {count('changed') > 0 && <span className="text-warn"> · {count('changed')} đã sửa chờ duyệt lại</span>}
        {count('fix') > 0 && <span className="text-warn"> · {count('fix')} đã góp ý chờ sửa</span>}
        {count('todo') > 0 && <span className="text-ink-3"> · {count('todo')} chưa duyệt</span>} <span className="text-ink-3">/ {parts.length} phần</span>
      </summary>
      <ul className="mt-1.5 flex flex-col gap-1">
        {parts.map((p) => (
          <li key={p.id} className="flex items-center gap-2">
            <span className={'shrink-0 rounded px-1.5 py-[1px] text-[11px] ' + PART_STATE[p.state].tone}>{PART_STATE[p.state].label}</span>
            <span className="min-w-0 flex-1 truncate">{p.title}</span>
            {p.by && p.state !== 'todo' && <span className="shrink-0 text-[11.5px] text-ink-3">{p.by}{p.at ? ` · ${new Date(p.at).toLocaleDateString('vi-VN')}` : ''}</span>}
          </li>
        ))}
      </ul>
    </details>
  )
}

/** Times in the status file are in seconds (the database's), older ones may be ms. */
const msOf = (t: number) => (t > 0 && t < 1e12 ? t * 1000 : t)

const ago = (t: number) => {
  const ms = msOf(t)
  if (!ms) return ''
  const m = Math.round((Date.now() - ms) / 60_000)
  return m < 1 ? 'vừa xong' : m < 60 ? `${m} phút trước` : m < 48 * 60 ? `${Math.round(m / 60)} giờ trước` : new Date(ms).toLocaleDateString('vi-VN')
}

/** One task of a member, read-only: what it is for, where it stands, and what it produced (doc, code, tests, report, recent talk). */
function TaskDetail({ t, member, kind, name, docs, onOpenDoc }: { t: TeamTaskData; member: string; kind: string; name: string; docs: TeamWorkData['docs']; onOpenDoc: (file: string) => void }) {
  const [code, setCode] = useState(false)
  const doc = t.doc ? docs.find((d) => d.file === t.doc) : undefined
  const isCode = t.mode === 'code'
  const cases = t.cases ?? []
  const n = (k: string) => cases.filter((c) => c.status === k).length
  return (
    <details className="group border-t border-line text-[12.5px]">
      <summary className="grid cursor-pointer list-none grid-cols-[14px_110px_minmax(0,1fr)_150px] gap-3 py-1.5 pl-1 hover:bg-ground/60">
        <span className="text-ink-3 transition-transform group-open:rotate-90">›</span>
        <span className="text-ink-3">
          {t.uiMockup ? 'Mockup UI' : (MODE[t.mode] ?? t.mode)}
          {t.repo ? ` · ${t.repo}` : ''}
        </span>
        <span className="min-w-0">
          <span className="block truncate font-medium">
            {t.jiraKey && <span className="font-mono font-normal text-ink-3">{t.jiraKey} </span>}
            {t.title}
          </span>
          {t.branch && <span className="block truncate font-mono text-[11.5px] text-ink-3">{t.branch}</span>}
          {t.summary && <span className="line-clamp-2 text-ink-2 group-open:hidden">{t.summary}</span>}
        </span>
        <span className="flex flex-col text-[12px] text-ink-2">
          {taskStateLabel(t.state as TaskState, t.mode, t.uiMockup)}
          {doc && doc.parts.length > 0 && (
            <span className="text-[11.5px] text-ink-3">
              {doc.parts.filter((p) => p.state === 'ok').length}/{doc.parts.length} phần đã duyệt{t.published ? ' · đã lên Confluence' : ''}
            </span>
          )}
          {isCode && cases.length > 0 && (
            <span className="text-[11.5px] text-ink-3">
              test {n('pass')}/{cases.length} đạt{n('fail') ? ` · ${n('fail')} lỗi` : ''}
            </span>
          )}
          {t.updatedAt > 0 && <span className="text-[11px] text-ink-3">{ago(t.updatedAt)}</span>}
        </span>
      </summary>
      <div className="mb-2 ml-[26px] flex flex-col gap-2.5 rounded-md bg-ground/50 px-3 py-2.5">
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-ink-3">
          {t.branch && (
            <span>
              Nhánh <span className="font-mono text-ink-2">{t.branch}</span>
              {t.baseRef ? (
                <>
                  {' '}
                  → <span className="font-mono text-ink-2">{t.baseRef}</span>
                </>
              ) : null}
            </span>
          )}
          {t.costUsd > 0 && <span>Chi phí agent ${t.costUsd.toFixed(2)}</span>}
          {t.updatedAt > 0 && <span>Cập nhật {new Date(msOf(t.updatedAt)).toLocaleString('vi-VN')}</span>}
        </div>
        {t.note && (
          <div className="flex flex-col gap-0.5">
            <span className="text-[11.5px] font-semibold uppercase tracking-wide text-ink-3">Yêu cầu của task</span>
            <Markdown text={t.note} />
          </div>
        )}
        {t.summary && (
          <div className="flex flex-col gap-0.5">
            <span className="text-[11.5px] font-semibold uppercase tracking-wide text-ink-3">Agent báo lần cuối</span>
            <Markdown text={t.summary} />
          </div>
        )}
        {doc && (
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={BTN} onClick={() => onOpenDoc(doc.file)}>
              Xem tài liệu «{doc.title}»
            </button>
            <span className="text-[12px] text-ink-3">mở bên dưới, kèm trạng thái duyệt từng phần</span>
          </div>
        )}
        {isCode && !t.uiMockup && (
          <div className="flex flex-col gap-1">
            <span className="text-[11.5px] font-semibold uppercase tracking-wide text-ink-3">Test case</span>
            {t.cases === null ? (
              <span className="text-[12px] text-ink-3">App của {member} chưa chia sẻ test case (cần bản app mới).</span>
            ) : cases.length === 0 ? (
              <span className="text-[12px] text-ink-3">Chưa có test case.</span>
            ) : (
              <ul className="flex flex-col gap-0.5">
                {cases.map((c, i) => (
                  <li key={i} className="flex gap-2">
                    <span className={'w-[70px] shrink-0 ' + (CASE_STATE[c.status]?.tone ?? 'text-ink-3')}>{CASE_STATE[c.status]?.label ?? c.status}</span>
                    <span className="w-[44px] shrink-0 text-ink-3">{c.kind === 'auto' ? 'tự động' : 'tay'}</span>
                    <span className="min-w-0">{c.title}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {t.report && (
          <details className="rounded-md border border-line bg-surface px-3 py-2">
            <summary className="cursor-pointer text-[12px] font-semibold">Báo cáo của agent</summary>
            <div className="mt-1.5">
              <Markdown text={t.report} doc />
            </div>
          </details>
        )}
        {t.recent.length > 0 && (
          <details className="rounded-md border border-line bg-surface px-3 py-2">
            <summary className="cursor-pointer text-[12px] font-semibold">Trao đổi gần đây với agent · {t.recent.length}</summary>
            <ul className="mt-1.5 flex flex-col gap-1.5">
              {t.recent.map((r, i) => (
                <li key={i} className="flex flex-col">
                  <span className="text-[11.5px] text-ink-3">
                    {r.role === 'agent' ? 'Agent' : member} · {new Date(msOf(r.at)).toLocaleString('vi-VN')}
                  </span>
                  <span className="whitespace-pre-wrap text-ink-2">{r.text}</span>
                </li>
              ))}
            </ul>
          </details>
        )}
        {isCode && t.branch && (
          <div className="flex flex-col gap-2">
            {!code ? (
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className={BTN} onClick={() => setCode(true)}>
                  Xem code
                </button>
                <span className="text-[12px] text-ink-3">đọc nhánh đã push lên origin từ clone repo trên máy bạn (chỉ fetch, không checkout) — phần chưa push nằm trên máy {member}</span>
              </div>
            ) : (
              <CodeChanges taskId={t.id} version={0} team={{ kind, name, member }} />
            )}
          </div>
        )}
      </div>
    </details>
  )
}
