'use client'

import { useCallback, useEffect, useRef, useState, useTransition } from 'react'

import { BTN, BTN_GHOST, BTN_PRI, INPUT, Markdown } from '../code-review/ui'
import { lineDiff } from '@/lib/modules/coding/line-diff'

import { AskSelection } from './ask-selection'
import { DocDiff } from './doc-diff'
import { HandDiff } from './hand-diff'
import { RichEdit } from './rich-edit'
import { type SectionTarget, type SectionView, editPartAction, manualReviewAction, reviewSectionAction, sectionTalkAction, sectionsAction, undoHunkAction, undoPartEditAction } from './actions'

const PILL: Record<SectionView['state'], { label: string; cls: string }> = {
  todo: { label: 'Chưa xem', cls: 'bg-surface-2 text-ink-3' },
  ok: { label: '✓ Đã duyệt', cls: 'bg-good-soft text-good' },
  fix: { label: 'Đã góp ý', cls: 'bg-warn-soft text-warn' },
  changed: { label: 'Đã đổi sau khi duyệt', cls: 'bg-crit-soft text-crit' },
}

/**
 * A document (analysis, functional description, TDD) as parts to read one at
 * a time: approve each part as it reads now, or send feedback on just that
 * part (the agent rewrites only it). Approved parts fold away; a part
 * rewritten after approval opens again.
 */
export function DocSections({
  target,
  agentBusy,
  onChange,
  onAgentDone,
  imageBase,
  version,
  activity,
}: {
  target: SectionTarget
  agentBusy: boolean
  /**
   * What the document's agent is doing right now, when the page knows: reading it over (self-review) or
   * writing it (a turn, a fix after review). Shown above the parts, so the user reviewing knows the text may
   * change under them, and when it is done.
   */
  activity?: AgentActivity | null
  onChange?: (left: number) => void
  /** The agent finished a part edit: the page around refreshes too (task state, cost, chat). */
  onAgentDone?: () => void
  imageBase?: string
  version?: unknown
}) {
  const key = JSON.stringify(target)
  const [parts, setParts] = useState<SectionView[] | null>(null)
  const [msg, setMsg] = useState('')
  const [edited, setEdited] = useState(0)
  const [sending, startSend] = useTransition()
  // The parts as they were when the agent started, to say what it changed once it is done.
  const before = useRef<{ hashes: Map<string, string>; kind: AgentActivity['kind'] } | null>(null)
  const ended = useRef(false)
  const [finished, setFinished] = useState<{ at: number; kind: AgentActivity['kind']; changed: string[] } | null>(null)
  const load = useCallback(async () => {
    const r = await sectionsAction(JSON.parse(key) as SectionTarget)
    setEdited(r.manualEdits ?? 0)
    if (r.parts) {
      if (ended.current && before.current) {
        const was = before.current
        setFinished({ at: Date.now(), kind: was.kind, changed: r.parts.filter((p) => was.hashes.get(p.id) !== p.hash).map((p) => p.title) })
        before.current = null
        ended.current = false
      }
      setParts(r.parts)
      onChange?.(r.parts.filter((p) => p.state !== 'ok').length)
    } else setMsg(r.message)
  }, [key, onChange])
  useEffect(() => {
    void load()
  }, [load, agentBusy, version])
  // While the agent rewrites (or feedback waits for it), follow its progress — the page around may not know.
  const editing = Boolean(parts?.some((p) => p.thread.some((x) => x.running)))
  useEffect(() => {
    if (!agentBusy && !editing) return
    const t = setInterval(() => void load(), 4000)
    return () => clearInterval(t)
  }, [agentBusy, editing, load])
  const was = useRef(false)
  useEffect(() => {
    if (was.current && !editing) onAgentDone?.()
    was.current = editing
  }, [editing, onAgentDone])
  // Agent started: remember the parts as they read now. Agent ended: the next load says what changed.
  const kind = activity?.kind ?? null
  useEffect(() => {
    if (kind && parts && !before.current) {
      before.current = { hashes: new Map(parts.map((p) => [p.id, p.hash])), kind }
      ended.current = false
      setFinished(null)
    } else if (kind && before.current) before.current.kind = kind === 'write' ? 'write' : before.current.kind
    else if (!kind && before.current && !ended.current) {
      ended.current = true
      void load()
    }
  }, [kind, parts, load])

  // Which parts are open: the next one to review (and any changed after approval) at first; approving a part
  // folds it and opens the next unreviewed one below it, scrolled into view.
  const [opened, setOpened] = useState<Set<string> | null>(null)
  const seen = useRef<Record<string, string>>({})
  useEffect(() => {
    if (!parts) return
    setOpened((cur) => {
      const next = new Set(cur ?? [])
      if (!cur) {
        const first = parts.find((x) => x.state !== 'ok')
        if (first) next.add(first.id)
      }
      // A part rewritten / sent back since last seen opens again.
      for (const x of parts) if ((x.state === 'changed' || x.state === 'fix') && seen.current[x.id] !== x.hash) next.add(x.id)
      for (const x of parts) seen.current[x.id] = x.hash
      return next
    })
  }, [parts])
  const toggle = (id: string) =>
    setOpened((cur) => {
      const n = new Set(cur ?? [])
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
  const approved = (id: string) => {
    if (!parts) return
    const i = parts.findIndex((x) => x.id === id)
    const next = parts.slice(i + 1).find((x) => x.state !== 'ok') ?? parts.find((x, j) => j !== i && x.state !== 'ok')
    setOpened((cur) => {
      const n = new Set(cur ?? [])
      n.delete(id)
      if (next) n.add(next.id)
      return n
    })
    if (next) setTimeout(() => document.getElementById(`part-${next.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50)
  }

  if (!parts) return <span className="text-[12.5px] text-ink-3">{msg || 'Đang tải…'}</span>
  if (!parts.length) return null
  const done = parts.filter((p) => p.state === 'ok').length
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center gap-2 text-[12.5px]">
        <span className="font-medium">
          Duyệt từng phần · {done}/{parts.length}
        </span>
        <div className="h-1.5 w-32 overflow-hidden rounded-full bg-surface-2">
          <div className="h-full bg-good" style={{ width: `${(done / parts.length) * 100}%` }} />
        </div>
        <span className="text-ink-3">Góp ý ở phần nào thì agent chỉ sửa phần đó; phần đã duyệt giữ nguyên. Muốn tự sửa: “Sửa tay”.</span>
      </div>
      {edited > 0 && (
        <div className="flex items-center gap-2 rounded-md border border-warn/50 bg-warn-soft px-3 py-1.5 text-[12.5px]">
          <span className="min-w-0 flex-1 truncate" title="Agent xem bạn đã đổi gì, phần khác có phải đổi theo không, chỗ nào mâu thuẫn — phản hồi trong khung trao đổi — và ghi lại bài học cách viết cho lần sau.">
            ⚠ <b>{edited}</b> phần bạn sửa tay chưa nhờ agent check — chưa check thì chưa đăng Confluence được
          </span>
          <button
            type="button"
            className={BTN_PRI + ' shrink-0 !py-1 text-[12px]'}
            disabled={sending || agentBusy}
            onClick={() =>
              startSend(async () => {
                const r = await manualReviewAction(JSON.parse(key) as SectionTarget)
                setMsg(r.message)
                await load()
                onAgentDone?.()
              })
            }
          >
            Xong — check tất cả
          </button>
        </div>
      )}
      {msg && parts.length > 0 && <span className="text-[12px] text-ink-2">{msg}</span>}
      {editing ? <EditProgress parts={parts} /> : activity ? <AgentBar activity={activity} /> : null}
      {!editing && !activity && finished && <DoneBar done={finished} onClose={() => setFinished(null)} />}
      {parts.map((p, i) => (
        <Part key={p.id} target={target} part={p} open={opened?.has(p.id) ?? i === parts.findIndex((x) => x.state !== 'ok')} onToggle={() => toggle(p.id)} onApproved={() => approved(p.id)} agentBusy={agentBusy} reload={load} imageBase={imageBase} />
      ))}
    </div>
  )
}

function Part({
  target,
  part: p,
  open,
  onToggle,
  onApproved,
  agentBusy,
  reload,
  imageBase,
}: {
  target: SectionTarget
  part: SectionView
  open: boolean
  onToggle: () => void
  onApproved: () => void
  agentBusy: boolean
  reload: () => Promise<void>
  imageBase?: string
}) {
  // A part changed since it was last reviewed opens on what changed.
  const [showDiff, setShowDiff] = useState(p.before !== undefined && p.state !== 'ok')
  // The change drawn as the document reads; the markdown line diff on demand.
  const [rawDiff, setRawDiff] = useState(false)
  const [text, setText] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  const [editMode, setEditMode] = useState<'rich' | 'md'>('rich')
  const readRich = useRef<(() => string) | null>(null)
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const pill = PILL[p.state]
  const running = p.thread.some((x) => x.running)
  return (
    <section id={`part-${p.id}`} className={'scroll-mt-4 rounded-[9px] border bg-surface ' + (p.manual ? 'border-warn/50' : p.state === 'ok' ? 'border-line' : p.state === 'changed' ? 'border-crit/40' : 'border-line-strong')}>
      <button type="button" className="flex w-full items-center gap-2 px-3.5 py-2.5 text-left" onClick={onToggle} aria-expanded={open}>
        <span className="text-ink-3">{open ? '▾' : '▸'}</span>
        <span className="min-w-0 flex-1 truncate text-[14px] font-semibold">{p.title}</span>
        {p.thread.length > 0 && <span className="text-[11.5px] text-ink-3">{p.thread.filter((x) => x.role === 'user').length} góp ý</span>}
        {p.manual && (
          <span className="rounded bg-warn-soft px-1.5 py-[1px] text-[11px] font-semibold text-warn" title="Bạn đã sửa tay phần này nhưng chưa nhờ agent check">
            ⚠ sửa tay · chưa check
          </span>
        )}
        <span className={'rounded px-1.5 py-[1px] text-[11px] font-semibold ' + pill.cls}>{running ? 'Agent đang sửa…' : p.state === 'ok' && p.reviewedBy ? `${pill.label} · ${p.reviewedBy}` : pill.label}</span>
      </button>
      {open && (
        <div className="flex flex-col gap-3 border-t border-line px-3.5 py-3">
          {p.before !== undefined && (
            <div className="flex items-center gap-2 text-[12px]">
              <span className={p.state === 'ok' ? 'text-ink-3' : 'text-warn'}>
                {p.state === 'ok' ? `Có bản trước (${p.beforeAt})` : `Đã đổi kể từ lần bạn duyệt / góp ý (so với bản ${p.beforeAt})`}
              </span>
              <button type="button" aria-pressed={showDiff} className={BTN_GHOST + ' text-[12px]'} onClick={() => setShowDiff(!showDiff)}>
                {showDiff ? 'Xem bản hiện tại' : 'Xem chỗ đã đổi so với bản trước'}
              </button>
              {showDiff && (
                <button type="button" aria-pressed={rawDiff} className={BTN_GHOST + ' text-[12px]'} onClick={() => setRawDiff(!rawDiff)}>
                  {rawDiff ? 'Dạng tài liệu' : 'Dạng markdown'}
                </button>
              )}
            </div>
          )}
          {editing === null && p.hand && p.hand.count > 0 && (
            <div className="flex items-center gap-2 text-[12px]">
              <span className="min-w-0 flex-1 text-ink-2">
                Bạn đã sửa tay {p.hand.count} chỗ — vạch màu bên trái đánh dấu từng chỗ (xanh lá: thêm, xanh dương: sửa, đỏ: xoá); bấm vào để xem trước / sau và hoàn tác riêng chỗ đó.
              </span>
              <button
                type="button"
                className={BTN_GHOST + ' text-[12px]'}
                disabled={busy || agentBusy}
                title={agentBusy ? 'Agent đang sửa tài liệu này — đợi xong rồi hoàn tác' : 'Đưa cả phần về bản trước khi bạn sửa tay — các phần khác giữ nguyên'}
                onClick={() =>
                  start(async () => {
                    if (!window.confirm(`Hoàn tác mọi chỗ bạn sửa tay ở phần «${p.title}»?`)) return
                    const r = await undoPartEditAction(target, p.id)
                    setMsg(r.message)
                    await reload()
                  })
                }
              >
                Hoàn tác cả phần
              </button>
            </div>
          )}
          {editing !== null ? (
            // Edited as it reads (default), or as the part's markdown (heading included); saved as markdown either way.
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center gap-1 text-[12px]">
                {(['rich', 'md'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    aria-pressed={editMode === m}
                    className={'rounded px-2 py-0.5 ' + (editMode === m ? 'bg-surface-2 font-semibold' : 'text-ink-3 hover:text-ink')}
                    onClick={() => {
                      if (m === editMode) return
                      // Switching carries what was typed: the rich view read back as markdown, or the markdown drawn again.
                      if (editMode === 'rich' && readRich.current) setEditing(readRich.current())
                      setEditMode(m)
                    }}
                  >
                    {m === 'rich' ? 'Trực quan' : 'Markdown'}
                  </button>
                ))}
              </div>
              {editMode === 'rich' ? (
                <RichEdit markdown={editing} imageBase={imageBase} read={readRich} label={`Sửa phần «${p.title}»`} />
              ) : (
                <textarea value={editing} onChange={(e) => setEditing(e.target.value)} rows={Math.min(30, Math.max(8, editing.split('\n').length + 1))} className={INPUT + ' font-mono text-[12.5px] leading-relaxed'} aria-label={`Sửa phần «${p.title}»`} />
              )}
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 text-[12px] text-ink-3">{editMode === 'rich' ? 'Gõ thẳng vào nội dung; chữ dán vào giữ dạng chữ thường.' : 'Markdown.'} Lưu bao nhiêu lần cũng được; phần này tính là bạn đã duyệt. Sửa xong thì “Nhờ agent check phần này”, hoặc “Xong — check tất cả” ở đầu danh sách.</span>
                <button type="button" className={BTN + ' !py-1 text-[12px]'} disabled={busy} onClick={() => setEditing(null)}>
                  Huỷ
                </button>
                <button
                  type="button"
                  className={BTN_PRI + ' !py-1 text-[12px]'}
                  disabled={busy || agentBusy}
                  title={agentBusy ? 'Agent đang sửa tài liệu này — đợi xong' : ''}
                  onClick={() =>
                    start(async () => {
                      const text = editMode === 'rich' && readRich.current ? readRich.current() : editing
                      if (text === p.body) {
                        setMsg('Chưa đổi gì.')
                        setEditing(null)
                        return
                      }
                      const r = await editPartAction(target, p.id, p.hash, text)
                      setMsg(r.message)
                      if (r.ok) setEditing(null)
                      await reload()
                    })
                  }
                >
                  Lưu chỉnh sửa
                </button>
              </div>
            </div>
          ) : (
            // Words selected in the part: ask the agent about them, or have them changed.
            <AskSelection
              onSend={async (quote, ask, kind) => {
                const body =
                  kind === 'ask'
                    ? `Về đoạn: «${quote}»\nCâu hỏi: ${ask}\n(Đây là câu hỏi: trả lời trong \`reply\`. Chỉ sửa phần này khi câu trả lời cho thấy đoạn đó sai / thiếu, và nói rõ đã sửa gì.)`
                    : `Sửa đoạn: «${quote}»\nYêu cầu: ${ask}\n(Chỉ sửa đúng đoạn này — và chỗ khác bắt buộc phải đổi theo; giữ nguyên phần còn lại.)`
                const r = await sectionTalkAction(target, p.id, body)
                setMsg(r.message)
                await reload()
                return r
              }}
            >
              {showDiff && p.before !== undefined ? (
                rawDiff ? (
                  <LineDiff before={p.before} after={p.body} />
                ) : (
                  <DocDiff before={p.before} after={p.body} imageBase={imageBase} />
                )
              ) : p.hand && p.hand.count > 0 ? (
                <HandDiff
                  before={p.hand.before}
                  after={p.hand.after}
                  imageBase={imageBase}
                  disabled={busy || agentBusy}
                  onRevert={(ids) =>
                    start(async () => {
                      const r = await undoHunkAction(target, p.id, ids)
                      setMsg(r.message)
                      await reload()
                    })
                  }
                />
              ) : (
                <Markdown text={p.body} doc imageBase={imageBase} />
              )}
            </AskSelection>
          )}
          {p.thread.length > 0 && (
            <div className="flex flex-col gap-1.5 rounded-md bg-surface-2 px-3 py-2">
              {p.thread.map((x, i) => (
                <div key={i} className="text-[12.5px]">
                  <span className={'font-semibold ' + (x.role === 'user' ? 'text-accent-ink' : 'text-ink-2')}>{x.role === 'user' ? 'Bạn' : 'Agent'}: </span>
                  <span className="whitespace-pre-wrap">{x.text}</span>
                </div>
              ))}
            </div>
          )}
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} className={INPUT + ' text-[13px]'} placeholder={`Góp ý / hỏi về phần «${p.title}» — agent chỉ sửa phần này`} />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={BTN}
              disabled={busy || !text.trim()}
              onClick={() =>
                start(async () => {
                  const r = await sectionTalkAction(target, p.id, text)
                  setMsg(r.message)
                  if (r.ok) setText('')
                  await reload()
                })
              }
            >
              {agentBusy ? 'Gửi (agent đọc khi xong việc đang làm)' : 'Gửi góp ý'}
            </button>
            {editing === null && (
              <button type="button" className={BTN} disabled={busy || agentBusy} title={agentBusy ? 'Agent đang sửa tài liệu này — đợi xong rồi sửa tay' : 'Tự sửa phần này — gõ thẳng vào nội dung'} onClick={() => {
                setEditMode('rich')
                setEditing(p.body)
              }}>
                Sửa tay
              </button>
            )}
            {editing === null && p.manual && (
              <button
                type="button"
                className={BTN_PRI}
                disabled={busy || agentBusy}
                title="Agent xem bạn đã đổi gì ở phần này, phần khác có phải đổi theo không, chỗ nào mâu thuẫn — và ghi bài học cách viết"
                onClick={() =>
                  start(async () => {
                    const r = await manualReviewAction(target, p.title)
                    setMsg(r.message)
                    await reload()
                  })
                }
              >
                Nhờ agent check phần này
              </button>
            )}
            {p.state === 'ok' ? (
              <button
                type="button"
                className={BTN_GHOST + ' ml-auto'}
                disabled={busy}
                onClick={() =>
                  start(async () => {
                    const r = await reviewSectionAction(target, p.id, p.hash, false)
                    setMsg(r.message)
                    await reload()
                  })
                }
              >
                Bỏ duyệt
              </button>
            ) : (
              <button
                type="button"
                className={BTN_PRI + ' ml-auto'}
                disabled={busy || running}
                title={running ? 'Agent đang sửa phần này — đợi xong rồi đọc lại' : ''}
                onClick={() =>
                  start(async () => {
                    const r = await reviewSectionAction(target, p.id, p.hash, true)
                    setMsg(r.message)
                    await reload()
                    if (r.ok) onApproved()
                  })
                }
              >
                Duyệt phần này
              </button>
            )}
          </div>
          {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
        </div>
      )}
    </section>
  )
}

/**
 * While feedback is in flight: how many parts the agent is rewriting (or that
 * wait for it), and for how long — a turn over several parts reads the code
 * again and takes minutes; without this the page looks like nothing happens.
 */
function EditProgress({ parts }: { parts: SectionView[] }) {
  const writing = parts.filter((p) => p.thread.some((x) => x.role === 'agent' && x.running))
  const waiting = parts.filter((p) => !writing.includes(p) && p.thread.some((x) => x.role === 'user' && x.running))
  const since = Math.min(...writing.flatMap((p) => p.thread.filter((x) => x.role === 'agent' && x.running).map((x) => x.at)))
  const elapsed = useElapsed(since)
  return (
    <div role="status" className="sticky top-0 z-10 flex flex-col gap-1.5 rounded-md border border-blue/40 bg-blue-soft px-3 py-2 text-[12.5px]">
      <div className="flex flex-wrap items-center gap-2">
        <span aria-hidden className="size-2.5 shrink-0 animate-pulse rounded-full bg-blue" />
        <span className="min-w-0 flex-1">
          {writing.length > 0 && (
            <>
              <b>Agent đang sửa {writing.length} phần</b> · đã chạy {elapsed}
            </>
          )}
          {writing.length > 0 && waiting.length > 0 && ' · '}
          {waiting.length > 0 && <>{waiting.length} góp ý chờ agent xong việc đang làm</>}
          {' — '}xong là các phần tự cập nhật, không cần tải lại.
        </span>
      </div>
      <div className="h-1 w-full overflow-hidden rounded-full bg-surface-2">
        <div className="h-full w-full animate-pulse rounded-full bg-blue/70" />
      </div>
      {writing.length > 1 && <span className="text-ink-3">{writing.map((p) => p.title).join(' · ')}</span>}
    </div>
  )
}

export interface AgentActivity {
  /** `review`: reading the document over, nothing written yet; `write`: writing it (a turn, a fix after review). */
  kind: 'review' | 'write'
  /** When it started (unix seconds). */
  since: number
}

function useElapsed(since: number): string {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const secs = Number.isFinite(since) ? Math.max(0, Math.floor(now / 1000 - since)) : 0
  return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`
}

/** The document's agent at work (not on feedback to one part): self-review, or writing / fixing. */
function AgentBar({ activity }: { activity: AgentActivity }) {
  const elapsed = useElapsed(activity.since)
  return (
    <div role="status" className="sticky top-0 z-10 flex flex-col gap-1.5 rounded-md border border-blue/40 bg-blue-soft px-3 py-2 text-[12.5px]">
      <div className="flex flex-wrap items-center gap-2">
        <span aria-hidden className="size-2.5 shrink-0 animate-pulse rounded-full bg-blue" />
        <span className="min-w-0 flex-1">
          {activity.kind === 'review' ? (
            <>
              <b>Agent đang tự review tài liệu</b> · đã chạy {elapsed} — đang đọc, chưa sửa gì. Còn điểm cần sửa thì agent sửa tiếp ngay sau đó; phần nào bị sửa sẽ mở lại để bạn xem.
            </>
          ) : (
            <>
              <b>Agent đang sửa tài liệu</b> · đã chạy {elapsed} — các phần có thể đổi trong lúc bạn đọc; nên đợi xong rồi duyệt tiếp.
            </>
          )}
        </span>
      </div>
      <div className="h-1 w-full overflow-hidden rounded-full bg-surface-2">
        <div className="h-full w-full animate-pulse rounded-full bg-blue/70" />
      </div>
    </div>
  )
}

/** The agent just finished: when, and which parts it changed (they open again on what changed). */
function DoneBar({ done, onClose }: { done: { at: number; kind: AgentActivity['kind']; changed: string[] }; onClose: () => void }) {
  const at = new Date(done.at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })
  return (
    <div role="status" className="flex items-start gap-2 rounded-md border border-good/40 bg-good-soft px-3 py-2 text-[12.5px]">
      <span aria-hidden className="text-good">✓</span>
      <span className="min-w-0 flex-1">
        <b>Agent {done.kind === 'review' ? 'tự review' : 'sửa'} xong lúc {at}</b>
        {done.changed.length ? (
          <>
            {' '}— đã sửa {done.changed.length} phần (đã mở lại, có nút xem chỗ đổi): {done.changed.join(' · ')}
          </>
        ) : (
          ' — không đổi phần nào.'
        )}
      </span>
      <button type="button" className={BTN_GHOST + ' !px-1.5 !py-0 text-[12px]'} aria-label="Ẩn" onClick={onClose}>
        ✕
      </button>
    </div>
  )
}

/** Lines removed (red, struck) and added (green) between two versions of a part, a line only edited shown once with the changed words marked; unchanged lines kept for context. */
function LineDiff({ before, after }: { before: string; after: string }) {
  const rows = lineDiff(before, after)
  return (
    <div className="overflow-x-auto rounded-md border border-line font-mono text-[12px] leading-relaxed">
      {rows.map((r, x) =>
        r.k === '~' ? (
          // One line edited: the line once, only the words that changed marked.
          <div key={x} className="whitespace-pre-wrap bg-warn-soft/40 px-2 text-ink">
            <span className="mr-2 select-none opacity-60">~</span>
            {r.parts.map((w, y) =>
              w.k === '-' ? (
                <del key={y} className="rounded-sm bg-crit-soft text-ink-2">
                  {w.t}
                </del>
              ) : w.k === '+' ? (
                <ins key={y} className="rounded-sm bg-good-soft no-underline">
                  {w.t}
                </ins>
              ) : (
                <span key={y}>{w.t}</span>
              ),
            )}
          </div>
        ) : (
          <div key={x} className={'whitespace-pre-wrap px-2 ' + (r.k === '+' ? 'bg-good-soft text-ink' : r.k === '-' ? 'bg-crit-soft text-ink-2 line-through' : 'text-ink-3')}>
            <span className="mr-2 select-none opacity-60">{r.k}</span>
            {r.t || ' '}
          </div>
        ),
      )}
    </div>
  )
}
