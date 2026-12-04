'use client'

import Link from 'next/link'
import { useEffect, useState, useTransition } from 'react'

import type { RepoPreset } from '@/lib/modules/code-review/model'

import { type LessonRow, deleteLessonAction, listLessonsAction, saveLessonAction, updateLessonAction } from './actions'
import { BTN, BTN_PRI, CARD, INPUT } from './ui'

/**
 * Every repo's lessons: what other reviewers caught that this module missed.
 * Each code review of the repo reads its newest 40, so a wrong or stale one
 * is worth editing or deleting here.
 */
export function LessonsManager({ repos }: { repos: RepoPreset[] }) {
  const [rows, setRows] = useState<LessonRow[] | null>(null)
  const [repoId, setRepoId] = useState(repos[0]?.id ?? '')
  const [draft, setDraft] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()

  const load = () => void listLessonsAction().then((r) => setRows(r.lessons))
  useEffect(load, [])

  const mine = (rows ?? []).filter((l) => l.repoId === repoId)

  return (
    <div className={CARD}>
      <h2 className="text-[15px] font-semibold">Bài học từ các lần bỏ sót</h2>
      <p className="mb-3 mt-0.5 text-[12px] text-ink-3">
        Lỗi Copilot / đồng nghiệp đã bắt mà bản review của mình bỏ sót, viết thành quy tắc chung. Mỗi lần review code của repo, Claude đọc 40 bài học mới nhất và chủ động kiểm tra PR có mắc lại không.
        Lưu từ finding có <b>@… cũng nêu</b> (nút “Lưu thành bài học”), hoặc thêm tay ở đây.
      </p>
      <div className="mb-2 flex flex-wrap gap-1.5">
        {repos.map((r) => {
          const n = (rows ?? []).filter((l) => l.repoId === r.id).length
          return (
            <button
              key={r.id}
              type="button"
              onClick={() => setRepoId(r.id)}
              className={
                'rounded-full border px-2.5 py-0.5 text-[12px] ' +
                (r.id === repoId ? 'border-accent bg-accent-soft font-medium text-accent-ink' : 'border-line text-ink-2 hover:border-line-strong')
              }
            >
              {r.name} <span className="font-mono text-ink-3">{n}</span>
            </button>
          )
        })}
      </div>

      {rows === null ? (
        <p className="text-[12px] text-ink-3">Đang tải…</p>
      ) : !mine.length ? (
        <p className="mb-2 text-[12px] text-ink-3">Repo này chưa có bài học nào.</p>
      ) : (
        <ul className="mb-2 flex flex-col gap-1.5">
          {mine.map((l) => (
            <LessonItem key={l.id} l={l} onChanged={load} />
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-start gap-2">
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          rows={2}
          className={INPUT + ' min-w-[260px] flex-1 text-[12.5px]'}
          placeholder="Kiểu lỗi tổng quát + dấu hiệu nhận ra, vd: cell reuse trong lúc animation chạy làm zPosition bị ghi đè…"
        />
        <button
          type="button"
          className={BTN_PRI}
          disabled={busy || !draft.trim() || !repoId}
          onClick={() =>
            start(async () => {
              const r = await saveLessonAction({ repoId, text: draft })
              setMsg(r.ok ? '' : r.message)
              if (r.ok) {
                setDraft('')
                load()
              }
            })
          }
        >
          + Thêm
        </button>
      </div>
      {msg && <p className="mt-1 text-[12px] text-crit">{msg}</p>}
    </div>
  )
}

function LessonItem({ l, onChanged }: { l: LessonRow; onChanged: () => void }) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(l.text)
  const [arm, setArm] = useState(false)
  const [busy, start] = useTransition()
  return (
    <li className="rounded-md border border-line px-2.5 py-1.5 text-[12.5px]">
      {editing ? (
        <div className="flex flex-col gap-1.5">
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} className={INPUT + ' text-[12.5px]'} />
          <div className="flex gap-2">
            <button
              type="button"
              className={BTN_PRI}
              disabled={busy || !text.trim()}
              onClick={() =>
                start(async () => {
                  const r = await updateLessonAction(l.id, text)
                  if (r.ok) {
                    setEditing(false)
                    onChanged()
                  }
                })
              }
            >
              Lưu
            </button>
            <button type="button" className={BTN} onClick={() => setEditing(false)}>
              Huỷ
            </button>
          </div>
        </div>
      ) : (
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <div>{l.text}</div>
            {(l.sourceUrl || l.itemId) && (
              <div className="mt-0.5 flex flex-wrap gap-2 text-[11px] text-ink-3">
                {l.sourceUrl && (
                  <a href={l.sourceUrl} target="_blank" rel="noreferrer" className="hover:text-accent-ink">
                    từ: {l.sourceTitle || 'comment'} ↗
                  </a>
                )}
                {l.itemId && (
                  <Link href={`/m/code-review/${l.itemId}`} className="hover:text-accent-ink">
                    hồ sơ review
                  </Link>
                )}
              </div>
            )}
          </div>
          <button type="button" className="shrink-0 text-[11.5px] text-ink-3 hover:text-ink" onClick={() => setEditing(true)}>
            sửa
          </button>
          {arm ? (
            <button
              type="button"
              className="shrink-0 text-[11.5px] text-crit"
              disabled={busy}
              onClick={() =>
                start(async () => {
                  await deleteLessonAction(l.id)
                  onChanged()
                })
              }
            >
              xoá?
            </button>
          ) : (
            <button type="button" className="shrink-0 text-[11.5px] text-ink-3 hover:text-crit" onClick={() => setArm(true)}>
              ✕
            </button>
          )}
        </div>
      )}
    </li>
  )
}
