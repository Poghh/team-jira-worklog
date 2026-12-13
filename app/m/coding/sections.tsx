'use client'

import { useCallback, useEffect, useRef, useState, useTransition } from 'react'
import { createPortal } from 'react-dom'

import { lineDiff } from '@/lib/modules/coding/line-diff'

import { BTN, BTN_GHOST, BTN_PRI, INPUT, Markdown } from '../code-review/ui'
import { AskSelection } from './ask-selection'
import { DocDiff } from './doc-diff'
import { HandDiff } from './hand-diff'
import { Help } from './help'
import { type SectionTarget, type SectionView, applyEverywhereAction, editPartAction, manualReviewAction, resolvePointAction, reviewPartAction, reviewSectionAction, sectionTalkAction, sectionsAction, undoHunkAction, undoPartEditAction, undoRequestedEditAction } from './actions'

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
  // An image redrawn under the same name keeps its URL, and the browser kept showing the old one: each time the
  // agent is done, image URLs change (`v=`) so they are fetched again.
  const busyNow = agentBusy || editing
  const [bust, setBust] = useState(0)
  const wasBusy = useRef(busyNow)
  useEffect(() => {
    if (wasBusy.current && !busyNow) setBust((b) => b + 1)
    wasBusy.current = busyNow
  }, [busyNow])
  const images = imageBase && bust ? imageBase.replace(/([?&])rel=/, `$1v=${bust}&rel=`) : imageBase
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
  // The part whose reviewer points show in the panel at the window's edge ('' = closed by the user; null = not
  // chosen yet: the first open part with points).
  const [pointsOf, setPointsOf] = useState<string | null>(null)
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
  // A message in some part's talk shown: that part opened, then scrolled to and flashed.
  const showTalk = (partId: string, i: number) => {
    setOpened((cur) => new Set([...(cur ?? []), partId]))
    setTimeout(() => {
      const el = document.getElementById(`talk-${partId}-${i}`)
      if (!el) return
      el.scrollIntoView({ behavior: 'smooth', block: 'center' })
      el.classList.add('bg-warn-soft')
      setTimeout(() => el.classList.remove('bg-warn-soft'), 2000)
    }, 80)
  }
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
          <Help text="Gửi mọi chỗ bạn sửa tay (dạng diff) cho agent viết tài liệu: một lượt agent (tốn phí) xem phần khác có phải đổi theo, chỗ nào mâu thuẫn, và ghi bài học cách viết. Phản hồi hiện trong khung trao đổi." />
        </div>
      )}
      {msg && parts.length > 0 && <span className="text-[12px] text-ink-2">{msg}</span>}
      {editing ? <EditProgress parts={parts} /> : activity ? <AgentBar activity={activity} /> : null}
      {!editing && !activity && finished && <DoneBar done={finished} onClose={() => setFinished(null)} />}
      {parts.map((p, i) => (
        <Part key={p.id} target={target} part={p} open={opened?.has(p.id) ?? i === parts.findIndex((x) => x.state !== 'ok')} onToggle={() => toggle(p.id)} onApproved={() => approved(p.id)} agentBusy={agentBusy} reload={load} onStarted={() => onAgentDone?.()} pointsOpen={(pointsOf ?? parts.find((x, j) => Boolean(x.partReview?.items.length) && (opened?.has(x.id) ?? j === parts.findIndex((y) => y.state !== 'ok')))?.id ?? '') === p.id} onPoints={(show) => setPointsOf(show ? p.id : '')} onShowTalk={showTalk} imageBase={images} />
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
  onStarted,
  pointsOpen,
  onPoints,
  onShowTalk,
  imageBase,
}: {
  target: SectionTarget
  part: SectionView
  open: boolean
  onToggle: () => void
  onApproved: () => void
  agentBusy: boolean
  reload: () => Promise<void>
  /** A review / turn started from this part: the page around refreshes (task state → shows the agent at work). */
  onStarted?: () => void
  /** This part's reviewer points are the ones in the panel at the window's edge. */
  pointsOpen?: boolean
  onPoints?: (show: boolean) => void
  /** Scroll to a message of some part's talk (opening that part). */
  onShowTalk?: (partId: string, i: number) => void
  imageBase?: string
}) {
  // A part changed since it was last reviewed opens on what changed.
  const [showDiff, setShowDiff] = useState(p.before !== undefined && p.state !== 'ok')
  // The part's text: "Xem chỗ sửa" in the points panel scrolls here, to the first marked change.
  const bodyRef = useRef<HTMLDivElement>(null)
  const showFix = () => {
    setRawDiff(false)
    if (p.before !== undefined) setShowDiff(true)
    setTimeout(() => {
      const root = bodyRef.current
      if (!root) return
      const el = root.querySelector<HTMLElement>('[data-change]') ?? root
      el.scrollIntoView({ behavior: 'smooth', block: 'center' })
      el.classList.add('bg-warn-soft')
      setTimeout(() => el.classList.remove('bg-warn-soft'), 2000)
    }, 120)
  }
  // The reviewer's points on this part, beside its text (hidden on demand for the full width).
  const [pointsWide, setPointsWide] = useState(false)
  // The panel lives on document.body (outside the document's card): only once the page runs in the browser.
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])
  // The width the user chose last (read after the first render: the server does not know it).
  useEffect(() => setPointsWide(localStorage.getItem('coding.points.wide') === '1'), [])
  const hasPoints = Boolean(p.partReview?.items.length) && !p.reviewing
  const sidePoints = hasPoints && Boolean(pointsOpen) && open
  // The change drawn as the document reads; the markdown line diff on demand.
  const [rawDiff, setRawDiff] = useState(false)
  const [text, setText] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  // An agent change from a turn the user asked for: undone by place or whole, after they see what talk it touches.
  const undoable = Boolean(p.undoAgent) && p.before !== undefined
  const [undoAsk, setUndoAsk] = useState<'all' | null>(null)
  const touched = p.undoAgent?.talk ?? []
  // Asked before undoing: what talk the change touches (shown by the whole-part button, or inside the place undone).
  const undoBox = (ask: number[] | 'all', close: () => void) => (
            <div className="flex flex-col gap-2 rounded-md border border-warn/40 bg-warn-soft px-3 py-2.5 text-[12.5px]" role="alertdialog" aria-label="Xác nhận hoàn tác">
              <b className="text-warn">
                {ask === 'all' ? `Hoàn tác cả phần «${p.title}» về bản ${p.beforeAt}?` : 'Hoàn tác chỗ AI đã đổi này? (các chỗ khác giữ nguyên)'}
              </b>
              {touched.length ? (
                <>
                  <span className="text-ink">Hoàn tác sẽ làm các trao đổi sau đây không còn khớp với nội dung (agent đã trả lời dựa trên thay đổi này). Trao đổi vẫn giữ lại, app ghi thêm một dòng “đã hoàn tác” để agent biết và không đưa lại thay đổi đó:</span>
                  <ul className="flex flex-col gap-0.5">
                    {touched.map((x) => (
                      <li key={`${x.part}-${x.i}`}>
                        <button type="button" className="text-left text-accent-ink underline-offset-2 hover:underline" onClick={() => onShowTalk?.(x.part, x.i)}>
                          {x.part !== p.id && <span className="text-ink-3">[phần «{x.partTitle}»] </span>}
                          {x.role === 'user' ? 'Bạn' : 'Agent'}: {x.text.replace(/\s+/g, ' ').slice(0, 110)}
                          {x.text.length > 110 ? '…' : ''} ↓
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <span className="text-ink">App ghi thêm một dòng “đã hoàn tác” vào trao đổi của phần này để agent biết và không đưa lại thay đổi đó.</span>
              )}
              <span className="text-ink-2">Phần này thành phần của bạn: vòng tự review không tự sửa lại nó (chỉ hỏi lại). Phần cần bạn duyệt lại.</span>
              <span className="flex gap-2">
                <button
                  type="button"
                  className={BTN}
                  disabled={busy || agentBusy}
                  onClick={() =>
                    start(async () => {
                      const r = await undoRequestedEditAction(target, p.id, p.hash, ask)
                      setMsg(r.message)
                      close()
                      await reload()
                    })
                  }
                >
                  Chấp nhận hoàn tác
                </button>
                <Help align="left" text="Ghi bản trước vào file tài liệu (cả phần hoặc chỉ chỗ đã chọn) và thêm dòng «đã hoàn tác» vào trao đổi để agent không đưa lại. Không chạy agent; phần thành của bạn và cần duyệt lại." />
                <button type="button" className={BTN_GHOST} onClick={() => close()}>
                  Huỷ
                </button>
              </span>
            </div>
  )
  const pill = PILL[p.state]
  const running = p.thread.some((x) => x.running)
  // After the part changed (by hand, or by asking the agent): the reviewer looks at this part only — feedback, no rewrite.
  // Not while it reads as it did at the last feedback / review of it ("Đã góp ý" on this very text): nothing new to see.
  const changed = (p.before !== undefined && p.state !== 'ok') || Boolean(p.manual) || (p.hand?.count ?? 0) > 0
  // A change the agent's own review-and-fix loop made has been reviewed by that loop: nothing for the user to ask.
  const canReview = editing === null && changed && p.changedBy !== 'ai' && p.state !== 'fix' && !p.reviewing
  const reviewBtn = !canReview ? null : (
    <span className="inline-flex items-center gap-1.5">
    <button
      type="button"
      className={BTN_PRI + ' !py-1 text-[12px]'}
      disabled={busy || agentBusy}
      title={agentBusy ? 'Agent đang làm tài liệu này — đợi xong' : 'Reviewer chỉ đọc phần này (và chỗ nó lệch với phần khác): điểm góp ý hiện ở khung "Điểm tự review", không tự sửa. Không review cả tài liệu.'}
      onClick={() =>
        start(async () => {
          const r = await reviewPartAction(target, p.id)
          setMsg(r.message)
          await reload()
          if (r.ok) onStarted?.()
        })
      }
    >
      ✦ Góp ý phần này
    </button>
    <Help text="Chạy reviewer (một lượt agent, tốn phí) chỉ đọc phần này và chỗ nó lệch phần khác; điểm góp ý hiện ở khung bên phải, không tự sửa tài liệu." />
    </span>
  )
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
        <span className={'rounded px-1.5 py-[1px] text-[11px] font-semibold ' + (p.reviewing && !running ? 'bg-accent-soft text-accent-ink' : pill.cls)}>{running ? 'Agent đang sửa…' : p.reviewing ? 'Reviewer đang góp ý…' : p.state === 'ok' && p.reviewedBy ? `${pill.label} · ${p.reviewedBy}` : pill.label}</span>
      </button>
      {open && (
        <div className="flex flex-col gap-3 border-t border-line px-3.5 py-3">
          {p.reviewing ? (
            <div className="flex items-center gap-2 rounded-md bg-accent-soft px-3 py-1.5 text-[12.5px] text-accent-ink" role="status">
              <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-accent" aria-hidden />
              Reviewer đang đọc riêng phần này — góp ý sẽ hiện bên cạnh nội dung, không tự sửa.
            </div>
          ) : null}
          {p.reviewing ? null : p.partReview && !p.partReview.items.length ? (
            <div className="rounded-md bg-good-soft px-3 py-1.5 text-[12.5px] text-good" role="status">
              Góp ý gần nhất cho phần này: không còn gì phải sửa.
            </div>
          ) : null}
          {p.before !== undefined && (
            <div className="flex items-center gap-2 text-[12px]">
              <span className={p.state === 'ok' ? 'text-ink-3' : 'text-warn'}>
                {p.state === 'ok' ? `Có bản trước (${p.beforeAt})` : `Đã đổi kể từ lần bạn duyệt / góp ý (so với bản ${p.beforeAt})`}
              </span>
              {p.changedBy && p.state !== 'ok' && (
                <span className="rounded bg-surface-2 px-1.5 py-[1px] text-[11px] text-ink-3" title="Ai đổi phần này lần gần nhất">
                  {p.alongWith?.length ? `AI đổi kéo theo khi sửa «${p.alongWith.join('», «')}»` : p.changedBy === 'ai' ? 'AI tự review & sửa' : p.changedBy === 'request' ? 'AI sửa theo yêu cầu của bạn' : 'Bạn tự sửa'}
                </span>
              )}
              <button type="button" aria-pressed={showDiff} className={BTN_GHOST + ' text-[12px]'} onClick={() => setShowDiff(!showDiff)}>
                {showDiff ? 'Xem bản hiện tại' : 'Xem chỗ đã đổi so với bản trước'}
              </button>
              {showDiff && (
                <button type="button" aria-pressed={rawDiff} className={BTN_GHOST + ' text-[12px]'} onClick={() => setRawDiff(!rawDiff)}>
                  {rawDiff ? 'Dạng tài liệu' : 'Dạng markdown'}
                </button>
              )}
              {undoable && (
                <>
                <button type="button" className={BTN_GHOST + ' text-[12px]'} disabled={busy || agentBusy} title={agentBusy ? 'Agent đang sửa tài liệu này — đợi xong rồi hoàn tác' : `Đưa cả phần về bản ${p.beforeAt} — hoặc mở “Xem chỗ đã đổi” để hoàn tác từng chỗ`} onClick={() => setUndoAsk('all')}>
                  ↶ Hoàn tác về bản trước
                </button>
                <Help text="Hỏi xác nhận rồi đưa cả phần về bản trước lượt AI sửa theo yêu cầu của bạn (ghi vào file tài liệu). Muốn hoàn tác từng chỗ: mở «Xem chỗ đã đổi»." />
                </>
              )}
              {p.state !== 'ok' && reviewBtn && <span className="ml-auto">{reviewBtn}</span>}
            </div>
          )}
          {undoAsk === 'all' && undoBox('all', () => setUndoAsk(null))}
          {editing === null && ((p.hand && p.hand.count > 0) || p.manual) && (
            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              <span className="min-w-0 flex-1 text-ink-2">
                {p.hand && p.hand.count > 0
                  ? `Bạn đã sửa tay ${p.hand.count} chỗ — vạch màu bên trái đánh dấu từng chỗ (xanh lá: thêm, xanh dương: sửa, đỏ: xoá); bấm vào để xem trước / sau và hoàn tác riêng chỗ đó.`
                  : 'Bạn đã sửa tay phần này.'}
              </span>
              {/* Shown here when the bar above (changed since approval) does not show it already. */}
              {!(p.before !== undefined && p.state !== 'ok') && reviewBtn}
              {p.hand && p.hand.count > 0 && (
                <>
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
                <Help text="Hỏi xác nhận rồi ghi lại vào file tài liệu bản trước khi bạn sửa tay, bỏ mọi chỗ sửa tay ở phần này. Không làm nếu phần đã bị agent / người khác đổi sau đó." />
                </>
              )}
            </div>
          )}
          {hasPoints && (
            <button
              type="button"
              aria-pressed={sidePoints}
              className={(sidePoints ? BTN_GHOST : BTN) + ' self-start !py-1 text-[12px]'}
              title={POINTS_SOURCE[p.partReview!.source].hint}
              onClick={() => onPoints?.(!sidePoints)}
            >
              {sidePoints ? 'Đóng khung góp ý' : `${POINTS_SOURCE[p.partReview!.source].label} (${p.partReview!.items.length}) ›`}
            </button>
          )}
          <div>
          <div className="min-w-0">
          {editing !== null ? (
            // The part's markdown, as it is in the document (heading included): the user's own words, saved as written.
            <div className="flex flex-col gap-1.5">
              <textarea value={editing} onChange={(e) => setEditing(e.target.value)} rows={Math.min(30, Math.max(8, editing.split('\n').length + 1))} className={INPUT + ' font-mono text-[12.5px] leading-relaxed'} aria-label={`Sửa phần «${p.title}»`} />
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 text-[12px] text-ink-3">Markdown. Lưu bao nhiêu lần cũng được; phần này tính là bạn đã duyệt. Sửa xong thì “Nhờ agent check phần này” (hoặc “✦ Góp ý phần này” để chỉ xin góp ý), hoặc “Xong — check tất cả” ở đầu danh sách.</span>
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
                      const r = await editPartAction(target, p.id, p.hash, editing)
                      setMsg(r.message)
                      if (r.ok) setEditing(null)
                      await reload()
                    })
                  }
                >
                  Lưu chỉnh sửa
                </button>
                <Help text="Ghi markdown này thẳng vào file tài liệu; phần tính là bạn đã duyệt và vòng tự review không tự sửa nó. Agent chưa xem — sau đó nhờ agent check." />
              </div>
            </div>
          ) : (
            // Words selected in the part: ask the agent about them, or have them changed.
            <div ref={bodyRef} className="scroll-mt-24 rounded transition-colors">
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
                ) : undoable ? (
                  // What the agent changed at the user's request: each place can be put back on its own.
                  <HandDiff before={p.before} after={p.body} imageBase={imageBase} disabled={busy || agentBusy} who={p.alongWith?.length ? "AI đổi kéo theo" : "AI đổi theo yêu cầu"} onRevert={() => undefined} confirm={(ids, close) => undoBox(ids, close)} />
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
            </div>
          )}
          </div>
          {sidePoints && p.partReview && mounted && createPortal(
            // Outside the document's card: a panel on the window's right edge, full height, scrolling on its own.
            <aside
              className={'fixed inset-y-0 right-0 z-40 flex flex-col overflow-y-auto border-l border-line-strong bg-surface p-3 shadow-2xl ' + (pointsWide ? 'w-[min(760px,60vw)]' : 'w-[min(480px,92vw)]')}
              aria-label={`Góp ý của reviewer cho phần «${p.title}»`}
            >
              <div className="mb-2 flex items-center gap-2 text-[12px] text-ink-3">
                <span className="min-w-0 flex-1 truncate">Phần «{p.title}»</span>
                <button type="button" className="rounded px-1.5 py-0.5 text-[16px] leading-none hover:bg-surface-2 hover:text-ink" aria-label="Đóng" onClick={() => onPoints?.(false)}>
                  ✕
                </button>
              </div>
              <PartPoints
                review={p.partReview}
                thread={p.thread}
                title={p.title}
                disabled={busy || agentBusy || running}
                onHide={() => onPoints?.(false)}
                onShowFix={showFix}
                onResolve={
                  target.kind === 'doc'
                    ? (x, resolved) =>
                        start(async () => {
                          const r = await resolvePointAction(target.taskId, x.id, resolved)
                          setMsg(r.message)
                          await reload()
                        })
                    : undefined
                }
                wide={pointsWide}
                onWide={() => {
                  localStorage.setItem('coding.points.wide', pointsWide ? '0' : '1')
                  setPointsWide(!pointsWide)
                }}
                onTalk={(x, text) =>
                  new Promise<boolean>((done) =>
                    start(async () => {
                      const body = `Về góp ý ${x.id} của reviewer: ${x.title}\n${x.comment}\nÝ của tôi: ${text}\n(Đây là trao đổi về góp ý này: trả lời trong \`reply\` — đồng ý hay không, vì sao. Chỉ sửa phần này khi tôi nhờ sửa rõ ràng. Nếu kết luận là giữ nguyên tài liệu, không cần sửa gì: mở đầu \`reply\` bằng \`[Giữ nguyên]\` — app tự đóng điểm này.)`
                      const r = await sectionTalkAction(target, p.id, body)
                      setMsg(r.message)
                      await reload()
                      if (r.ok) onStarted?.()
                      done(r.ok)
                    }),
                  )
                }
                onFix={(items) =>
                  start(async () => {
                    const body =
                      items.length === 1
                        ? `Sửa theo góp ý ${items[0]!.id} của reviewer: ${items[0]!.title}\n${items[0]!.comment}\n(Chỉ sửa theo góp ý này — và chỗ khác bắt buộc phải đổi theo; giữ nguyên phần còn lại. Góp ý sai với quyết định đã chốt / UI thật thì không sửa, nói lý do trong \`reply\`.)`
                        : `Sửa theo các góp ý của reviewer:\n${items.map((x) => `- ${x.id} · ${x.title}: ${x.comment.replace(/\s+/g, ' ')}`).join('\n')}\n(Chỉ sửa theo các góp ý này — và chỗ khác bắt buộc phải đổi theo; giữ nguyên phần còn lại. Góp ý nào sai với quyết định đã chốt / UI thật thì không sửa, nói lý do trong \`reply\`.)`
                    const r = await sectionTalkAction(target, p.id, body)
                    setMsg(r.message)
                    await reload()
                    if (r.ok) onStarted?.()
                  })
                }
              />
            </aside>,
            document.body,
          )}
          </div>
          {p.thread.length > 0 && (
            <div className="flex flex-col gap-1.5 rounded-md bg-surface-2 px-3 py-2">
              {p.thread.map((x, i) => (
                <div key={i} id={`talk-${p.id}-${i}`} className="scroll-mt-24 rounded text-[12.5px] transition-colors">
                  <span className={'font-semibold ' + (x.role === 'user' ? 'text-accent-ink' : 'text-ink-2')}>{x.role === 'user' ? 'Bạn' : 'Agent'}: </span>
                  <span className="whitespace-pre-wrap">{x.text}</span>
                  {x.elsewhere && x.msgId && target.kind === 'doc' && <Elsewhere taskId={target.taskId} msgId={x.msgId} e={x.elsewhere} onSent={reload} />}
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
            <Help align="left" text="Gửi góp ý cho agent viết tài liệu: một lượt agent (tốn phí) chỉ sửa phần này, giữ nguyên phần đã duyệt. Agent đang bận thì góp ý xếp hàng." />
            {editing === null && (
              <>
              <button type="button" className={BTN} disabled={busy || agentBusy} title={agentBusy ? 'Agent đang sửa tài liệu này — đợi xong rồi sửa tay' : 'Tự sửa phần này (markdown)'} onClick={() => setEditing(p.body)}>
                Sửa tay
              </button>
              <Help align="left" text="Mở ô sửa markdown của phần này. Chưa ghi gì cho tới khi bấm «Lưu chỉnh sửa»." />
              </>
            )}
            {editing === null && p.manual && (
              <>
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
              <Help align="left" text="Gửi chỗ bạn sửa tay ở phần này cho agent (một lượt, tốn phí): xem phần khác có phải đổi theo, chỗ mâu thuẫn, ghi bài học cách viết. Chưa check thì chưa đăng Confluence được." />
              </>
            )}
            {p.state === 'ok' ? (
              <>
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
              <Help text="Bỏ dấu đã duyệt của phần này (lưu trong app, team thấy qua trạng thái). Không đổi nội dung tài liệu." />
              </>
            ) : (
              <>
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
              <Help text="Đánh dấu đã duyệt phần này với nội dung hiện tại (lưu trong app, không đổi tài liệu). Phần bị sửa sau đó sẽ mở lại để duyệt lại." />
              </>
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

const POINT_TONE: Record<string, { cls: string; text: string }> = {
  open: { cls: 'bg-crit-soft text-crit', text: 'nên sửa' },
  partial: { cls: 'bg-warn-soft text-warn', text: 'sửa một phần' },
  ask: { cls: 'bg-accent-soft text-accent-ink', text: 'Chờ bạn xác nhận' },
  minor: { cls: 'bg-surface text-ink-2', text: 'góp ý nhỏ' },
}

/** What the last "Góp ý phần này" left on this part: its points beside the part's text, each fixable in one click. */
type Point = NonNullable<SectionView['partReview']>['items'][number]

/**
 * The part's thread split by review point: what was said about R47 (asked to fix — alone or with others —
 * or discussed) and the agent's answers. `fixed`: a fix asked for it was answered by a turn that rewrote this part.
 */
function talksByPoint(thread: SectionView['thread'], title: string): Map<string, { talks: Array<{ who: 'user' | 'agent'; text: string; running?: boolean }>; fixed: boolean; fixing: boolean }> {
  const out = new Map<string, { talks: Array<{ who: 'user' | 'agent'; text: string; running?: boolean }>; fixed: boolean; fixing: boolean }>()
  const of = (id: string) => out.get(id) ?? (out.set(id, { talks: [], fixed: false, fixing: false }), out.get(id)!)
  let cur: string[] = []
  let asked = false
  for (const m of thread) {
    if (m.role === 'user') {
      const talk = /^Về góp ý (R\d+) /.exec(m.text)?.[1]
      const one = /^Sửa theo góp ý (R\d+) /.exec(m.text)?.[1]
      const many = /^Sửa theo các góp ý của reviewer:/.test(m.text) ? [...m.text.matchAll(/^- (R\d+) ·/gm)].map((x) => x[1]!) : []
      cur = talk ? [talk] : one ? [one] : many
      asked = !talk && cur.length > 0
      const said = talk ? (/\nÝ của tôi: ([\s\S]*?)\n\(Đây là trao đổi/.exec(m.text)?.[1] ?? '').trim() : many.length ? `Nhờ sửa theo đề xuất (cùng ${many.join(', ')}).` : 'Nhờ sửa theo đề xuất.'
      for (const id of cur) {
        of(id).talks.push({ who: 'user', text: said, running: m.running })
        // Asked to fix: in progress until the agent's answer to it is in.
        if (asked) of(id).fixing = true
      }
    } else
      for (const id of cur) {
        const it = of(id)
        it.talks.push({ who: 'agent', text: m.running ? 'Agent đang trả lời…' : m.text, running: m.running })
        if (!m.running) it.fixing = false
        if (asked && !m.running && m.parts?.includes(title)) it.fixed = true
      }
  }
  return out
}

/** Where a part's points come from: asked for on this part, or left by the review loop on a part you wrote. */
const POINTS_SOURCE = {
  part: { label: 'Góp ý của reviewer', hint: 'Góp ý bạn xin cho riêng phần này (“✦ Góp ý phần này”).' },
  auto: { label: 'AI hỏi lại bạn', hint: 'Không phải góp ý bạn xin: vòng review thấy điểm này ở phần bạn đã sửa, nên không tự sửa mà hỏi lại bạn.' },
} as const

function PartPoints({
  review,
  thread,
  title,
  disabled,
  wide,
  onWide,
  onResolve,
  onFix,
  onTalk,
  onHide,
  onShowFix,
}: {
  review: NonNullable<SectionView['partReview']>
  thread: SectionView['thread']
  /** The part's title: an agent turn that rewrote it answered a fix. */
  title: string
  disabled?: boolean
  wide: boolean
  onWide: () => void
  /** "Đã giải quyết" / "Mở lại" — the user's own word on a point (absent: not a document task). */
  onResolve?: (item: Point, resolved: boolean) => void
  onFix: (items: Point[]) => void
  /** A word on one point (disagree, ask, add): the agent answers under it. Resolves true when sent. */
  onTalk: (item: Point, text: string) => Promise<boolean>
  onHide: () => void
  /** "Xem chỗ sửa": the part's text shown with what changed marked, scrolled to the first change. */
  onShowFix?: () => void
}) {
  const talks = talksByPoint(thread, title)
  const done = (x: Point) => Boolean(talks.get(x.id)?.fixed)
  const fixing = (x: Point) => Boolean(talks.get(x.id)?.fixing)
  // Fixed by the agent already: the reviewer confirms it at the next "Góp ý phần này".
  const resolved = review.items.filter((x) => x.status === 'resolved')
  const live = review.items.filter((x) => x.status !== 'resolved')
  const toFix = live.filter((x) => x.status !== 'minor' && !done(x))
  const left = toFix.length
  const fixedCount = live.filter(done).length
  const [writing, setWriting] = useState<string | null>(null)
  const [text, setText] = useState('')
  const send = async (x: Point) => {
    if (!text.trim()) return
    if (await onTalk(x, text.trim())) {
      setText('')
      setWriting(null)
    }
  }
  // Dealt with (fixed by the agent, or resolved by the user): gathered below, folded to one line until opened.
  // Fixed while this panel is open: the card stays where it was, its button now "✓ Đã sửa" — not folded away below.
  const doneIds = live.filter(done).map((x) => x.id).join(',')
  const seen = useRef<Set<string> | null>(null)
  const [fresh, setFresh] = useState<Set<string>>(new Set())
  useEffect(() => {
    const now = new Set(doneIds ? doneIds.split(',') : [])
    const prev = seen.current
    seen.current = now
    if (prev && [...now].some((id) => !prev.has(id))) setFresh((cur) => new Set([...cur, ...[...now].filter((id) => !prev.has(id))]))
  }, [doneIds])
  const open = live.filter((x) => !done(x) || fresh.has(x.id))
  const closed = [...live.filter((x) => done(x) && !fresh.has(x.id)), ...resolved]
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const toggle = (id: string) =>
    setExpanded((cur) => {
      const next = new Set(cur)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const card = (x: Point) => <div key={x.id} className={'flex flex-col gap-1.5 rounded-md border bg-surface p-2.5 ' + (done(x) || x.status === 'resolved' ? 'border-good/40' : 'border-line')}>
          <div className="flex items-center gap-1.5">
            {expanded.has(x.id) && (
              <button type="button" className="shrink-0 px-0.5 text-ink-3 hover:text-ink" aria-expanded aria-label="Thu gọn" title="Thu gọn" onClick={() => toggle(x.id)}>
                ▾
              </button>
            )}
            <span className="font-mono text-[11.5px] text-ink-3">{x.id}</span>
            {x.status === 'resolved' ? (
              <span className="rounded bg-good-soft px-1.5 py-[1px] text-[11px] font-semibold text-good">✓ Đã giải quyết</span>
            ) : done(x) ? (
              <span className="rounded bg-good-soft px-1.5 py-[1px] text-[11px] font-semibold text-good" title="Agent đã sửa phần này theo góp ý — reviewer xác nhận ở lần “✦ Góp ý phần này” sau">
                ✓ Đã sửa theo góp ý
              </span>
            ) : (
              <span className={'rounded px-1.5 py-[1px] text-[11px] font-semibold ' + (POINT_TONE[x.status]?.cls ?? 'bg-surface text-ink-2')}>{POINT_TONE[x.status]?.text ?? x.status}</span>
            )}
          </div>
          <div className="font-semibold text-ink">{x.title}</div>
          <Clamp text={x.comment} />
          {(talks.get(x.id)?.talks ?? []).map((t, i) => (
            <div
              key={i}
              className={'whitespace-pre-wrap rounded px-2 py-1 text-[12px] ' + (t.who === 'user' ? 'ml-4 bg-accent-soft text-ink' : 'mr-4 bg-surface text-ink-2') + (t.running ? ' animate-pulse' : '')}
            >
              <span className="mr-1 text-[11px] font-semibold text-ink-3">{t.who === 'user' ? 'Bạn' : 'Agent'}:</span>
              {t.text}
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-1.5">
            {x.status === 'resolved' ? null : done(x) ? (
              <>
                <span className="rounded-md border border-good/40 bg-good-soft px-2.5 py-1 text-[12px] font-semibold text-good">✓ Đã sửa</span>
                {onShowFix && (
                  <button type="button" className={BTN_GHOST + ' !px-2.5 !py-1 text-[12px] text-accent-ink'} title="Mở phần này ở dạng “chỗ đã đổi” và cuộn tới chỗ agent vừa sửa" onClick={onShowFix}>
                    Xem chỗ sửa →
                  </button>
                )}
              </>
            ) : fixing(x) ? (
              <button type="button" className={BTN + ' animate-pulse !px-2.5 !py-1 text-[12px]'} disabled title="Agent đang sửa theo góp ý này">
                Đang sửa…
              </button>
            ) : (
              <>
              <button
                type="button"
                className={BTN + ' !px-2.5 !py-1 text-[12px]'}
                disabled={disabled}
                title="Agent sửa phần này theo đúng góp ý này (góp ý sai với điều đã chốt thì agent nói lý do, không sửa)"
                onClick={() => onFix([x])}
              >
                Sửa theo đề xuất
              </button>
              <Help align="left" text="Gửi đúng góp ý này cho agent viết tài liệu: một lượt agent (tốn phí) sửa phần này. Góp ý sai với điều đã chốt thì agent nói lý do, không sửa." />
              </>
            )}
            <button
              type="button"
              className={BTN_GHOST + ' !px-2.5 !py-1 text-[12px]'}
              disabled={disabled}
              aria-pressed={writing === x.id}
              title="Không đồng ý / hỏi lại / bổ sung ý — agent trả lời ngay dưới điểm này, không sửa"
              onClick={() => {
                setWriting(writing === x.id ? null : x.id)
                setText('')
              }}
            >
              💬 Trao đổi
            </button>
            {onResolve &&
              (x.status === 'resolved' ? (
                <>
                <button type="button" className={BTN_GHOST + ' ml-auto !px-2.5 !py-1 text-[12px]'} disabled={disabled} onClick={() => onResolve(x, false)}>
                  Mở lại
                </button>
                <Help text="Mở lại điểm này: reviewer chấm lại nó ở lần góp ý sau. Chỉ đổi trạng thái điểm, không sửa tài liệu." />
                </>
              ) : (
                <>
                <button
                  type="button"
                  className={BTN_GHOST + ' ml-auto !px-2.5 !py-1 text-[12px] text-good'}
                  disabled={disabled}
                  title="Bạn đã xử lý điểm này (tự sửa, hoặc quyết giữ nguyên): đóng nó lại — reviewer không chấm lại, không nêu lại. Mở lại được."
                  onClick={() => onResolve(x, true)}
                >
                  ✓ Đã giải quyết
                </button>
                <Help text="Đóng điểm này vì bạn đã tự xử lý hoặc quyết giữ nguyên: reviewer không chấm lại, không nêu lại. Không sửa tài liệu; mở lại được." />
                </>
              ))}
          </div>
          {writing === x.id ? (
            <div className="flex flex-col gap-1">
              <textarea
                autoFocus
                rows={2}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void send(x)
                  if (e.key === 'Escape') setWriting(null)
                }}
                className={INPUT + ' text-[12px]'}
                placeholder="Không đồng ý / hỏi lại / bổ sung ý — agent trả lời ngay dưới điểm này"
              />
              <div className="flex items-center gap-1.5">
                <span className="flex-1 text-[11px] text-ink-3">⌘↵ để gửi · agent chỉ trả lời, không sửa trừ khi bạn nhờ</span>
                <button type="button" className={BTN_GHOST + ' !py-0.5 text-[11.5px]'} onClick={() => setWriting(null)}>
                  Huỷ
                </button>
                <button type="button" className={BTN_PRI + ' !py-0.5 text-[11.5px]'} disabled={disabled || !text.trim()} onClick={() => void send(x)}>
                  Gửi
                </button>
                <Help text="Gửi ý của bạn về điểm này cho agent (một lượt, tốn phí): agent trả lời ngay dưới điểm, chỉ sửa khi bạn nhờ rõ. Kết luận giữ nguyên thì điểm tự đóng." />
              </div>
            </div>
          ) : null}
        </div>

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-line bg-surface-2 p-3 text-[13px] leading-relaxed" role="status">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[13.5px] font-semibold" title={POINTS_SOURCE[review.source].hint}>
          {POINTS_SOURCE[review.source].label}
        </span>
        {left > 0 && <span className="rounded-full bg-warn-soft px-2 py-[1px] text-[11.5px] font-semibold text-warn">{left} nên sửa</span>}
        {fixedCount > 0 && <span className="rounded-full bg-good-soft px-2 py-[1px] text-[11.5px] font-semibold text-good">✓ {fixedCount} đã sửa</span>}
        {review.minor > 0 && <span className="text-[11.5px] text-ink-3">{review.minor} góp ý nhỏ</span>}
        {resolved.length > 0 && <span className="text-[11.5px] text-ink-3">· {resolved.length} đã giải quyết</span>}
        <span className="ml-auto flex items-center gap-1">
          <button type="button" className="hidden rounded px-1.5 py-0.5 text-[11.5px] text-ink-3 hover:bg-surface hover:text-ink lg:inline" aria-pressed={wide} title={wide ? 'Thu khung góp ý lại' : 'Mở rộng khung góp ý'} onClick={onWide}>
            {wide ? '⇥ Thu hẹp' : '⇤ Rộng hơn'}
          </button>
          <button type="button" className="rounded px-1.5 py-0.5 text-[11.5px] text-ink-3 hover:bg-surface hover:text-ink" title="Đóng khung góp ý (mở lại bằng nút “Góp ý của reviewer” ở phần)" onClick={onHide}>
            Ẩn
          </button>
        </span>
      </div>
      {toFix.length > 1 && (
        <span className="inline-flex items-center gap-1.5">
        <button
          type="button"
          className={BTN_PRI + ' !py-1 text-[12px]'}
          disabled={disabled}
          title="Gửi cho agent mọi điểm nên sửa của phần này trong một lượt (góp ý nhỏ thì chọn riêng)"
          onClick={() => onFix(toFix)}
        >
          Sửa theo {toFix.length} điểm nên sửa
        </button>
        <Help align="left" text="Gửi mọi điểm nên sửa của phần này cho agent trong một lượt (tốn phí); góp ý nhỏ thì chọn riêng. Điểm sai với điều đã chốt thì agent nói lý do, không sửa." />
        </span>
      )}
      {open.map((x) => card(x))}
      {closed.map((x) =>
        expanded.has(x.id) ? (
          card(x)
        ) : (
          <div key={x.id} className="flex items-center gap-2 rounded-md border border-good/30 bg-surface px-2.5 py-1.5 text-[12px]">
            <button type="button" className="shrink-0 px-0.5 text-ink-3 hover:text-ink" aria-expanded={false} aria-label="Mở rộng" onClick={() => toggle(x.id)}>
              ▸
            </button>
            <span className="font-mono text-[11.5px] text-ink-3">{x.id}</span>
            <span className="shrink-0 rounded bg-good-soft px-1.5 py-[1px] text-[11px] font-semibold text-good">{x.status === 'resolved' ? '✓ Đã giải quyết' : '✓ Đã sửa theo góp ý'}</span>
            <button type="button" className="min-w-0 flex-1 truncate text-left text-ink-3 line-through hover:text-ink" title={x.title} onClick={() => toggle(x.id)}>
              {x.title}
            </button>
            {x.status === 'resolved' && onResolve && (
              <button type="button" className="shrink-0 text-[11.5px] text-accent-ink hover:underline disabled:opacity-50" disabled={disabled} onClick={() => onResolve(x, false)}>
                Mở lại
              </button>
            )}
            {x.status === 'resolved' && onResolve && <Help text="Mở lại điểm này: reviewer chấm lại nó ở lần góp ý sau. Chỉ đổi trạng thái điểm, không sửa tài liệu." />}
            {x.status !== 'resolved' && onShowFix && (
              <button type="button" className="shrink-0 text-[11.5px] text-accent-ink hover:underline" title="Mở phần này ở dạng “chỗ đã đổi” và cuộn tới chỗ agent vừa sửa" onClick={onShowFix}>
                Xem chỗ sửa →
              </button>
            )}
          </div>
        ),
      )}
      <p className="text-[11px] text-ink-3">Agent sửa xong thì “✦ Góp ý phần này” để reviewer xem lại.</p>
    </div>
  )
}

/** A long reviewer comment shown in a few lines first; the rest on demand. */
function Clamp({ text }: { text: string }) {
  const [all, setAll] = useState(false)
  const long = text.length > 280 || text.split('\n').length > 5
  return (
    <div className="text-ink-2">
      <div className={'whitespace-pre-wrap ' + (long && !all ? 'line-clamp-5' : '')}>{text}</div>
      {long && (
        <button type="button" className="text-[12px] text-accent-ink hover:underline" onClick={() => setAll(!all)}>
          {all ? 'Thu gọn' : 'Xem thêm'}
        </button>
      )}
    </div>
  )
}

/** Feedback on one part that is a general rule: where else it applies, and one click to fix every document of that kind. */
function Elsewhere({ taskId, msgId, e, onSent }: { taskId: number; msgId: number; e: NonNullable<SectionView['thread'][number]['elsewhere']>; onSent: () => Promise<void> | void }) {
  const [busy, start] = useTransition()
  const [msg, setMsg] = useState('')
  return (
    <div className="mt-1.5 flex flex-col gap-1 rounded-md border border-warn/40 bg-warn-soft px-2.5 py-2">
      <div className="text-[12px] font-semibold text-warn">⚠ Góp ý này là quy tắc chung — có thể còn ở chỗ khác</div>
      <div className="text-[12px]">Quy tắc: {e.rule}</div>
      {e.spots.length > 0 && (
        <ul className="ml-4 list-disc text-[12px] text-ink-2">
          {e.spots.map((s, i) => (
            <li key={i}>
              «{s.part}»: “{s.quote}”
            </li>
          ))}
        </ul>
      )}
      {e.sent ? (
        <div className="text-[12px] text-ink-3">Đã gửi cho agent rà và sửa cả tài liệu (mọi app).</div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={BTN_PRI}
            disabled={busy}
            onClick={() =>
              start(async () => {
                const r = await applyEverywhereAction(taskId, msgId)
                setMsg(r.message)
                await onSent()
              })
            }
          >
            Cho agent rà và sửa cả tài liệu (mọi app)
          </button>
          <Help align="left" text="Gửi quy tắc này cho agent của mọi tài liệu cùng loại: mỗi tài liệu một lượt agent (tốn phí) rà toàn bộ và sửa file tài liệu, kể cả phần đã duyệt. Phần bạn tự viết thì chỉ nêu, không sửa." />
          <span className="text-[11.5px] text-ink-3">Agent của từng tài liệu cùng loại (vd mô tả chức năng iOS Lite và iOS Classic) rà toàn bộ và sửa theo quy tắc này. Quy tắc cũng đã thành bài học cách viết.</span>
        </div>
      )}
      {msg && <div className="text-[12px] text-ink-2">{msg}</div>}
    </div>
  )
}
