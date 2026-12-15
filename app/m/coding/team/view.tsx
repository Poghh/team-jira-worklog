'use client'

import Link from 'next/link'
import { useState } from 'react'

import { type ItemKind, KIND_LABEL, STEP_LABEL, type StepId, type StepStatus, TASK_STATE_LABEL, type TaskState } from '@/lib/modules/coding/model'

import { BACK_BTN, BTN, BTN_PRI, CARD, Markdown } from '../../code-review/ui'
import { KIND_TONE } from '../home'
import { Help } from '../help'

export interface TeamWorkData {
  kind: ItemKind
  name: string
  key: string
  title: string
  released: boolean
  repos: Array<{ name: string; baseRef: string; scope?: string }>
  steps: StepId[]
  progress: { current: StepId; index: number; total: number; state: StepStatus } | null
  members: Array<{
    member: string
    updatedAt: string
    approvedAnalysis: { at: string; by: string } | null
    tasks: Array<{ id: number; mode: string; docKind: string; repo: string; jiraKey: string; title: string; branch: string; state: string; summary: string; doc: string }>
  }>
  docs: Array<{ file: string; title: string; text: string }>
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

const MODE = { analyze: 'Phân tích', doc: 'Tài liệu', code: 'Code', change: 'Thay đổi yêu cầu', plan: 'Chia task Jira', investigate: 'Điều tra', lessons: 'Bài học' } as Record<string, string>

/** A teammate's work, read-only: where it stands, its documents, who does what, change requests, decisions. */
export function TeamWorkView({ work: w }: { work: TeamWorkData }) {
  const [doc, setDoc] = useState(w.docs[0]?.file ?? '')
  const shown = w.docs.find((d) => d.file === doc)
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
            const before = w.progress ? i + 1 < w.progress.index : false
            return (
              <li key={s} className={'rounded-full border px-2.5 py-[3px] text-[12px] ' + (cur ? 'border-accent bg-accent-soft font-semibold text-accent-ink' : before ? 'border-good/40 text-good' : 'border-line text-ink-3')}>
                {before ? '✓ ' : ''}
                {i + 1}. {STEP_LABEL[s]}
              </li>
            )
          })}
        </ol>
      </section>

      <section aria-label="Ai đang làm" className={CARD + ' flex flex-col gap-2.5'}>
        <h2 className="text-[14px] font-semibold">Ai đang làm gì</h2>
        {w.members.length === 0 && <span className="text-[12.5px] text-ink-3">Chưa có member nào ghi trạng thái.</span>}
        {w.members.map((m) => (
          <div key={m.member} className="flex flex-col gap-1">
            <div className="text-[13px]">
              <span className="font-semibold">{m.member}</span> <span className="text-[12px] text-ink-3">· cập nhật {m.updatedAt ? new Date(m.updatedAt).toLocaleString('vi-VN') : '—'}</span>
              {m.approvedAnalysis && <span className="ml-2 text-[12px] text-good">✓ đã duyệt bản phân tích</span>}
            </div>
            {m.tasks.map((t) => (
              <div key={t.id} className="grid grid-cols-[110px_minmax(0,1fr)_140px] gap-3 border-t border-line py-1.5 pl-3 text-[12.5px]">
                <span className="text-ink-3">
                  {MODE[t.mode] ?? t.mode}
                  {t.repo ? ` · ${t.repo}` : ''}
                </span>
                <span className="min-w-0">
                  <span className="block truncate font-medium">
                    {t.jiraKey && <span className="font-mono font-normal text-ink-3">{t.jiraKey} </span>}
                    {t.title}
                  </span>
                  {t.branch && <span className="block truncate font-mono text-[11.5px] text-ink-3">{t.branch}</span>}
                  {t.summary && <span className="line-clamp-2 text-ink-2">{t.summary}</span>}
                </span>
                <span className="text-[12px] text-ink-2">{TASK_STATE_LABEL[t.state as TaskState] ?? t.state}</span>
              </div>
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
        <section aria-label="Tài liệu" className={CARD + ' flex flex-col gap-2.5'}>
          <div className="flex flex-wrap gap-1.5">
            {w.docs.map((d) => (
              <button key={d.file} type="button" aria-pressed={doc === d.file} onClick={() => setDoc(d.file)} className={'h-[28px] rounded-full border px-3 text-[12px] ' + (doc === d.file ? 'border-accent text-accent-ink' : 'border-line text-ink-3')}>
                {d.title}
              </button>
            ))}
          </div>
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
