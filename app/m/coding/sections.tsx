'use client'

import { useCallback, useEffect, useRef, useState, useTransition } from 'react'
import { createPortal } from 'react-dom'

import { BTN, BTN_GHOST, BTN_PRI, INPUT, Markdown } from '../code-review/ui'

import { AskSelection } from './ask-selection'
import { OldImages } from './doc-diff'
import { HandDiff } from './hand-diff'
import { RichEdit } from './rich-edit'
import { type PointMark, anchorOf, nearLine, usePointMarks } from './point-marks'
import { talksByPoint } from '@/lib/modules/coding/point-talks'
import { impactAsk } from '@/lib/modules/coding/sections'
import { type SectionTarget, type SectionView, applyEverywhereAction, dismissEverywhereAction, dismissImpactAction, editPartAction, manualReviewAction, resolvePointAction, reviewPartAction, reviewSectionAction, sectionsAction, sectionTalkAction, undoHunkAction, undoPartAction } from './actions'
import { ZoomImg } from './zoom'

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
  talkAt,
}: {
  target: SectionTarget
  agentBusy: boolean
  /**
   * The talk with the agent happens on another page (the analysis page): here the parts are read and approved only —
   * no box to write in; `talkAt` is where to go to talk.
   */
  talkAt?: string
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
  const editing = Boolean(parts?.some((p) => p.thread.some((x) => x.running || x.elsewhere?.sweep?.some((w) => w.state === 'queued' || w.state === 'running'))))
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
  // The part's last drawing time counts too: with turns queued back to back the agent is never «done» in between.
  const imagesOf = (p: SectionView) => (imageBase && (bust || p.drawnAt) ? imageBase.replace(/([?&])rel=/, `$1v=${bust}-${p.drawnAt ?? 0}&rel=`) : imageBase)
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
  // A message in some part's talk shown: that part opened, then scrolled to and flashed.
  const showTalk = (partId: string, i: number) => {
    setOpened((cur) => new Set([...(cur ?? []), partId]))
    // The part's talk may be folded: unfolded first, so the message is there to scroll to.
    window.dispatchEvent(new CustomEvent('coding:show-talk', { detail: partId }))
    setTimeout(() => {
      const el = document.getElementById(`talk-${partId}-${i}`)
      if (!el) return
      el.scrollIntoView({ behavior: 'smooth', block: 'center' })
      el.classList.add('bg-warn-soft')
      setTimeout(() => el.classList.remove('bg-warn-soft'), 2000)
    }, 80)
  }
  // "Xem chỗ sửa" of a point the agent fixed in another part: that part opened on what changed, scrolled to and flashed.
  const showChange = (title: string) => {
    const q = parts?.find((x) => x.title === title)
    if (!q) return
    setOpened((cur) => new Set([...(cur ?? []), q.id]))
    setTimeout(() => window.dispatchEvent(new CustomEvent('coding:show-change', { detail: q.id })), 60)
  }
  // «N phần khác bản trên Confluence» (above the parts): that part opened on what differs from the published page.
  useEffect(() => {
    const on = (e: Event) => {
      const q = parts?.find((x) => x.title === (e as CustomEvent<string>).detail)
      if (!q) return
      setOpened((cur) => new Set([...(cur ?? []), q.id]))
      setTimeout(() => window.dispatchEvent(new CustomEvent('coding:pub-diff', { detail: q.id })), 60)
    }
    window.addEventListener('coding:show-published', on)
    return () => window.removeEventListener('coding:show-published', on)
  }, [parts])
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
        <span className="text-ink-3">
          {target.kind === 'analysis'
            ? talkAt
              ? (
                  <>
                    Bản chốt phạm vi. Trao đổi và duyệt từng phần ở{' '}
                    <a href={talkAt} className="text-accent-ink hover:underline">
                      trang phân tích →
                    </a>
                  </>
                )
              : 'Trao đổi với agent ngay trong từng phần: hỏi thì agent trả lời, chốt thì agent cập nhật phần đó.'
            : 'Góp ý ở phần nào thì agent chỉ sửa phần đó; phần đã duyệt giữ nguyên. Muốn tự sửa: “Sửa tay”.'}
        </span>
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
        <Part key={p.id} target={target} part={p} open={opened?.has(p.id) ?? i === parts.findIndex((x) => x.state !== 'ok' || x.partReview?.items.some((y) => y.state === 'open' && y.status !== 'minor'))} onToggle={() => toggle(p.id)} onApproved={() => approved(p.id)} agentBusy={agentBusy} reload={load} onStarted={() => onAgentDone?.()} onShowTalk={showTalk} onShowChange={showChange} imageBase={imagesOf(p)} talkAt={talkAt} />
      ))}
    </div>
  )
}

const IMPACT_KIND = { conflict: 'đang mâu thuẫn', unneeded: 'có thể không còn cần', update: 'nên cập nhật theo' } as const

/** Another part was just edited and this one no longer fits: shown until the user edits / approves it, asks the agent, or closes it. */
/** `busy`: the agent is at work — an ask sent now waits in its queue (read when the step it is on is done). */
function ImpactWarnings({ target, part: p, busy, reload, onStarted }: { target: SectionTarget; part: SectionView; busy: boolean; reload: () => Promise<void>; onStarted?: () => void }) {
  const running = p.thread.some((x) => x.running)
  // Asked already (sent, waiting or being done): the warning stays until the part changes, but is not sent twice.
  const [sent, setSent] = useState<string[]>([])
  const [pending, setPending] = useState('')
  const [msg, setMsg] = useState('')
  const run = async (key: string, fn: () => Promise<{ ok: boolean; message?: string }>) => {
    setPending(key)
    const r = await fn()
    setPending('')
    setMsg(r.ok ? '' : r.message ?? '')
    await reload()
    if (r.ok) onStarted?.()
  }
  // Asked here or from another screen (the server knows the asks no turn answered yet): not sent twice.
  const isSent = (x: NonNullable<SectionView['impacts']>[number]) => x.asked || sent.includes(x.key)
  // Not asked yet: what "sửa tất cả" sends.
  const waiting = p.impacts!.filter((x) => !isSent(x))
  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-warn/40 bg-warn-soft px-3 py-2 text-[12.5px]" role="status">
      {waiting.length > 1 && (
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={Boolean(pending)}
            className={BTN_PRI + ' !py-0.5 text-[12px]'}
            title={`Gộp ${waiting.length} cảnh báo thành một yêu cầu — agent sửa một lượt${busy ? ' (xếp hàng sau việc đang làm)' : ''}`}
            onClick={() =>
              run('all', async () => {
                const r = await sectionTalkAction(target, p.id, impactAsk(waiting))
                if (r.ok) setSent((cur) => [...cur, ...waiting.map((x) => x.key)])
                return r
              })
            }
          >
            {pending === 'all' ? 'Đang gửi…' : `Nhờ AI sửa tất cả (${waiting.length})${busy ? ' · xếp hàng' : ''}`}
          </button>
        </div>
      )}
      {p.impacts!.map((x) => (
        <div key={x.key} className="flex flex-wrap items-start gap-2">
          <span className="min-w-0 flex-1 text-ink">
            <b className="text-warn">⚠ {IMPACT_KIND[x.kind]}</b> — do vừa sửa «{x.from.join('», «')}»: {x.why}
          </span>
          <span className="flex shrink-0 gap-1">
            <button
              type="button"
              disabled={Boolean(pending) || isSent(x)}
              className={BTN + ' !py-0.5 text-[12px]'}
              title={busy ? 'Agent đang làm việc khác — yêu cầu này xếp hàng, agent làm khi xong' : 'Nhờ agent sửa phần này cho khớp (chỉ phần này)'}
              onClick={() =>
                run(x.key, async () => {
                  const r = await sectionTalkAction(target, p.id, impactAsk([x]))
                  if (r.ok) setSent((cur) => [...cur, x.key])
                  return r
                })
              }
            >
              {pending === x.key ? 'Đang gửi…' : isSent(x) ? (running ? 'Agent đang sửa…' : busy ? 'Đã xếp hàng' : 'Đã gửi') : x.kind === 'unneeded' ? 'Nhờ AI xem bỏ / gọn lại' : busy ? 'Nhờ AI sửa (xếp hàng)' : 'Nhờ AI sửa cho khớp'}
            </button>
            <button type="button" disabled={Boolean(pending)} className={BTN_GHOST + ' !py-0.5 text-[12px]'} title="Bạn đã xem — không cần sửa" onClick={() => run(x.key + ':x', () => dismissImpactAction(target, p.title, x.key))}>
              Bỏ qua
            </button>
          </span>
        </div>
      ))}
      {msg && <span className="text-[12px] text-crit">{msg}</span>}
    </div>
  )
}

/**
 * Images of the part the agent redrew: the text showing them did not change, so the text diff has nothing — the
 * drawing as it was (the part's base) shows next to the one now.
 */
function Redrawn({ items, imageBase }: { items: NonNullable<SectionView['redrawn']>; imageBase?: string }) {
  return (
    <div className="flex flex-col gap-2">
      {items.map((x) => (
        <div key={x.name} data-change className="flex flex-col gap-1.5 rounded-md border border-blue/50 bg-blue-soft/40 p-2">
          <span className="text-[12px] text-ink-2">
            Hình «{x.name}» agent vẽ lại lúc {x.atText}
          </span>
          {/* As every change is marked here (one diff style for the whole app): before and after side by side. */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <figure className="flex min-w-0 flex-col gap-1">
              <figcaption className="text-[11.5px] font-semibold text-ink-3">Trước · {x.fromText}</figcaption>
              {/* eslint-disable-next-line @next/next/no-img-element -- an SVG drawn by the agent, kept in the turn's result */}
              <img src={svgUrl(x.before)} alt={`${x.name} — trước`} className="w-full bg-white" />
            </figure>
            <figure className="flex min-w-0 flex-col gap-1">
              <figcaption className="text-[11.5px] font-semibold text-blue-ink">Sau · {x.atText}</figcaption>
              {/* eslint-disable-next-line @next/next/no-img-element -- the file in docs/mockups/ */}
              <img src={imageBase ? `${imageBase}mockups/${x.name}.svg` : svgUrl(x.after)} alt={`${x.name} — sau`} className="w-full bg-white" />
            </figure>
          </div>
        </div>
      ))}
    </div>
  )
}

/** What a part shows: one of its diffs or the text as it reads now — the choices side by side, the one in use filled. */
function DiffSwitch<K extends string>({ value, options, onChange }: { value: K; options: Array<{ key: K; label: string }>; onChange: (k: K) => void }) {
  return (
    <span role="group" aria-label="Xem diff" className="inline-flex overflow-hidden rounded-md border border-line-strong">
      {options.map((o, i) => (
        <button
          key={o.key}
          type="button"
          aria-pressed={value === o.key}
          className={'px-2.5 py-0.5 text-[12px] ' + (i ? 'border-l border-line-strong ' : '') + (value === o.key ? 'bg-blue-soft font-medium text-blue-ink' : 'text-ink-3 hover:bg-surface-2 hover:text-ink')}
          onClick={() => onChange(o.key)}
        >
          {o.label}
        </button>
      ))}
    </span>
  )
}

const svgUrl = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`

function Part({
  target,
  part: p,
  open,
  onToggle,
  onApproved,
  agentBusy,
  reload,
  onStarted,
  onShowTalk,
  onShowChange,
  imageBase,
  talkAt,
}: {
  target: SectionTarget
  talkAt?: string
  part: SectionView
  open: boolean
  onToggle: () => void
  onApproved: () => void
  agentBusy: boolean
  reload: () => Promise<void>
  /** A review / turn started from this part: the page around refreshes (task state → shows the agent at work). */
  onStarted?: () => void
  /** Scroll to a message of some part's talk (opening that part). */
  onShowTalk?: (partId: string, i: number) => void
  /** Open another part on what changed there (a point fixed in it). */
  onShowChange?: (title: string) => void
  imageBase?: string
}) {
  // A part changed since its base (staged, approved, first tracked) opens on what changed — the user's own hand
  // edit too (it counts as approved, but they look at what they changed).
  // Read as the settled text (the analysis outside its own page): no diff — what changed is looked at where it is talked about.
  const settledView = Boolean(talkAt)
  const diffable = !settledView && p.before !== undefined && (p.state !== 'ok' || p.changedBy === 'hand')
  const [showDiff, setShowDiff] = useState(diffable)
  // A new change came in (the agent fixed the part, a fix landed on a staged one): shown as what changed, to check —
  // not only when the part first appears. Staged / approved again (no change left): back to the text as it reads.
  const changeKey = diffable ? `${p.beforeAt}|${p.hash}` : ''
  const lastChange = useRef(changeKey)
  useEffect(() => {
    if (changeKey === lastChange.current) return
    lastChange.current = changeKey
    setShowDiff(Boolean(changeKey))
  }, [changeKey])
  // The part's talk: folded to its last messages (a long one clamped) until opened.
  const [talkAll, setTalkAll] = useState(false)
  useEffect(() => {
    const on = (e: Event) => {
      if ((e as CustomEvent<string>).detail === p.id) setTalkAll(true)
    }
    window.addEventListener('coding:show-talk', on)
    return () => window.removeEventListener('coding:show-talk', on)
  }, [p.id])
  // Another part's point was fixed here: shown on what changed (see showFix below).
  const showFixRef = useRef<() => void>(() => undefined)
  useEffect(() => {
    const on = (e: Event) => {
      if ((e as CustomEvent<string>).detail === p.id) showFixRef.current()
    }
    window.addEventListener('coding:show-change', on)
    return () => window.removeEventListener('coding:show-change', on)
  }, [p.id])
  // The part's text: "Xem chỗ sửa" in the points panel scrolls here, to the first marked change.
  const bodyRef = useRef<HTMLDivElement>(null)
  const showFix = () => {
    if (p.before !== undefined) setShowDiff(true)
    setTimeout(() => {
      const root = bodyRef.current
      if (!root) return
      const el = root.querySelector<HTMLElement>('[data-change]') ?? root
      el.scrollIntoView({ behavior: 'smooth', block: 'center' })
      el.classList.add('ring-2', 'ring-warn')
      setTimeout(() => el.classList.remove('ring-2', 'ring-warn'), 2000)
    }, 120)
  }
  showFixRef.current = showFix
  // A reviewer point opens in a box on document.body: only once the page runs in the browser.
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])
  // The change drawn as the document reads; the markdown line diff on demand.
  // The part against the text on Confluence (its last publish), instead of against its base here: shown by default
  // when nothing here waits for review (an approved part that the page does not have yet), like any other diff.
  const pubKey = p.published !== undefined && !diffable ? `${p.publishedAt}|${p.hash}` : ''
  const [pubDiff, setPubDiff] = useState(Boolean(pubKey))
  const lastPub = useRef(pubKey)
  useEffect(() => {
    if (pubKey === lastPub.current) return
    lastPub.current = pubKey
    setPubDiff(Boolean(pubKey))
  }, [pubKey])
  useEffect(() => {
    const on = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== p.id) return
      setPubDiff(true)
      setTimeout(() => document.getElementById(`part-${p.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50)
    }
    window.addEventListener('coding:pub-diff', on)
    return () => window.removeEventListener('coding:pub-diff', on)
  }, [p.id])
  const pubDiffOn = pubDiff && p.published !== undefined && !settledView
  const [editing, setEditing] = useState<string | null>(null)
  const [editMode, setEditMode] = useState<'rich' | 'md'>('rich')
  const readRich = useRef<(() => string) | null>(null)
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  // Whatever changed since the base (the user's hand, the agent at their ask, its own loop): put back whole, after
  // they see what talk it touches.
  const undoable = p.before !== undefined && Boolean(p.before.trim())
  const [undoAsk, setUndoAsk] = useState(false)
  const touched = p.undoTalk ?? []
  // The reviewer's points: talked about, fixed, resolved — from the side panel or from the words marked on the text.
  const talkPoint = (x: Point, text: string) =>
    new Promise<boolean>((done) =>
      start(async () => {
        const body = `Về góp ý ${x.id} của reviewer: ${x.title}\n${x.comment}${x.quote ? `\nĐoạn: «${x.quote}»` : ''}\nÝ của tôi: ${text}\n(Đây là trao đổi về góp ý này: trả lời trong \`reply\` đúng điều tôi vừa nói — xem mục "Trả lời trao đổi về góp ý". Chỉ sửa khi tôi nhờ sửa rõ ràng — khi sửa thì sửa mọi phần góp ý cần đổi.)`
        const r = await sectionTalkAction(target, p.id, body)
        setMsg(r.message)
        await reload()
        if (r.ok) onStarted?.()
        done(r.ok)
      }),
    )
  /** `agreed`: the agent's last answer on the point — its proposal, which the user takes as it is. */
  const fixPoints = (items: Point[], agreed?: string) =>
    start(async () => {
      const body =
        items.length === 1 && agreed
          ? `Sửa theo góp ý ${items[0]!.id} của reviewer: ${items[0]!.title}\n${items[0]!.comment}${items[0]!.quote ? `\nĐoạn: «${items[0]!.quote}»` : ''}\nTôi đồng ý đề xuất bạn vừa nêu — sửa đúng theo nó, không hỏi lại:\n«${agreed}»\n(Sửa ở mọi phần đề xuất này cần đổi, kể cả phần đã duyệt; ngoài ra giữ nguyên.)`
          : items.length === 1
          ? `Sửa theo góp ý ${items[0]!.id} của reviewer: ${items[0]!.title}\n${items[0]!.comment}${items[0]!.quote ? `\nĐoạn: «${items[0]!.quote}»` : ''}\n(Sửa theo góp ý này ở mọi phần nó cần đổi, kể cả phần đã duyệt; ngoài ra giữ nguyên. Góp ý sai với quyết định đã chốt / UI thật thì không sửa, nói lý do trong \`reply\`. Góp ý có nhiều hướng mà chưa chốt hướng nào thì hỏi lại, chưa sửa.)`
          : `Sửa theo các góp ý của reviewer:\n${items.map((x) => `- ${x.id} · ${x.title}: ${x.comment.replace(/\s+/g, ' ')}`).join('\n')}\n(Sửa theo các góp ý này ở mọi phần chúng cần đổi, kể cả phần đã duyệt; ngoài ra giữ nguyên. Góp ý nào sai với quyết định đã chốt / UI thật thì không sửa, nói lý do trong \`reply\`. Góp ý có nhiều hướng mà chưa chốt hướng nào thì hỏi lại, chưa sửa.)`
      const r = await sectionTalkAction(target, p.id, body)
      setMsg(r.message)
      await reload()
      if (r.ok) onStarted?.()
    })
  const resolvePoint =
    target.kind === 'doc'
      ? (x: Point, resolved: boolean, skip?: boolean) =>
          start(async () => {
            const r = await resolvePointAction(target.taskId, x.id, resolved, skip)
            setMsg(r.message)
            await reload()
          })
      : undefined
  // The reviewer's points marked on the text where their words read; a click on the words opens the point there. Done
  // ones (fixed, resolved) stay marked, greyed — unless the user hides them.
  // Only this batch's talks: each batch numbers its points from R1 again (an older R17 is another point).
  const pointTalks = talksByPoint(p.partReview?.since ? p.thread.filter((x) => x.at >= p.partReview!.since) : p.thread, p.title)
  const points = !p.reviewing ? (p.partReview?.items ?? []) : []
  const pointDone = (x: Point) => x.state !== 'open'
  // Approving waits for every reviewer point to be fixed or resolved (the server checks it too).
  const unsettled = points.filter((x) => !pointDone(x))
  const [showDone, setShowDone] = useState(true)
  const marks: PointMark[] =
    editing === null
      ? points.filter((x) => showDone || !pointDone(x)).map((x) => ({ id: x.id, quote: x.quote, anchor: anchorOf(x.title), near: x.quote && p.before !== undefined ? nearLine(p.before, p.body, x.quote) : undefined, tone: pointDone(x) ? 'done' : x.status === 'minor' ? 'minor' : 'open' }))
      : []
  // The text's element as state (not only a ref): it comes and goes as the part opens, and marks follow it.
  const [bodyEl, setBodyEl] = useState<HTMLDivElement | null>(null)
  const bodyRefCb = useCallback((el: HTMLDivElement | null) => {
    bodyRef.current = el
    setBodyEl(el)
  }, [])
  const { found: marked, hit, rectOf, tops, outdated } = usePointMarks(bodyEl, marks)
  const [pop, setPop] = useState<{ id: string; x: number; y: number } | null>(null)
  // Asked before undoing: what talk the change touches.
  const undoBox = (
    <div className="flex flex-col gap-2 rounded-md border border-warn/40 bg-warn-soft px-3 py-2.5 text-[12.5px]" role="alertdialog" aria-label="Xác nhận hoàn tác">
      <b className="text-warn">Hoàn tác cả phần «{p.title}» về bản {p.beforeAt}?</b>
      {touched.length ? (
        <>
          <span className="text-ink">Hoàn tác sẽ làm các trao đổi sau đây không còn khớp với nội dung (agent đã trả lời dựa trên các thay đổi này). Trao đổi vẫn giữ lại, app ghi thêm một dòng “đã hoàn tác” để agent biết và không đưa lại các thay đổi đó:</span>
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
        <span className="text-ink">App ghi thêm một dòng “đã hoàn tác” vào trao đổi của phần này để agent biết và không đưa lại các thay đổi đó.</span>
      )}
      <span className="text-ink-2">Mọi thay đổi sau bản đó bị bỏ (của bạn và của agent); góp ý của reviewer đã sửa sau bản đó mở lại. Phần này thành phần của bạn: vòng tự review không tự sửa lại nó (chỉ hỏi lại). Phần cần bạn duyệt lại.</span>
      <span className="flex gap-2">
        <button
          type="button"
          className={BTN}
          disabled={busy || agentBusy}
          onClick={() =>
            start(async () => {
              const r = await undoPartAction(target, p.id, p.hash)
              setMsg(r.message)
              setUndoAsk(false)
              await reload()
            })
          }
        >
          Chấp nhận hoàn tác
        </button>
        <button type="button" className={BTN_GHOST} onClick={() => setUndoAsk(false)}>
          Huỷ
        </button>
      </span>
    </div>
  )
  const pill = PILL[p.state]
  const running = p.thread.some((x) => x.running)
  // After the part changed by the user's own hand or a new ask of theirs: the reviewer looks at this part only —
  // feedback, no rewrite. Not after fixes of the reviewer's points, an undo, or the agent's own loop (part-state needsReview).
  // The analysis settles the scope — its parts are read and approved, not reviewed and fixed: the diff shows what
  // changed, without the editing tools (undo, the reviewer, the markdown view).
  const scopeOnly = target.kind === 'analysis'
  const canReview = !scopeOnly && editing === null && !p.reviewing && Boolean(p.needsReview)
  const reviewBtn = !canReview ? null : (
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
        {(() => {
          // Points still to settle (the final review's "chờ bạn xác nhận" too): shown on a part even once approved.
          const left = p.reviewing ? 0 : (p.partReview?.items ?? []).filter((x) => x.state === 'open' && x.status !== 'minor').length
          return left ? (
            <span className="rounded bg-accent-soft px-1.5 py-[1px] text-[11px] font-semibold text-accent-ink" title="Điểm reviewer nêu ở phần này chưa xử lý — mở phần để sửa theo đề xuất, trao đổi, hoặc đánh dấu đã giải quyết">
              {left} điểm chờ xác nhận
            </span>
          ) : null
        })()}
        {p.published !== undefined && !talkAt ? (
          <span className="rounded bg-blue-soft px-1.5 py-[1px] text-[11px] font-semibold text-blue-ink" title={`Khác trang trên Confluence (đăng ${p.publishedAt}) — đăng lại để đưa lên`}>
            Khác bản đã đăng
          </span>
        ) : null}
        {p.redrawn?.length ? (
          <span className="rounded bg-warn-soft px-1.5 py-[1px] text-[11px] font-semibold text-warn" title={`Agent vẽ lại: ${p.redrawn.map((x) => x.name).join(', ')}`}>
            Hình vẽ lại
          </span>
        ) : null}
        {p.impacts?.length ? (
          <span className="rounded bg-warn-soft px-1.5 py-[1px] text-[11px] font-semibold text-warn" title={p.impacts.map((x) => `Do sửa «${x.from.join('», «')}»: ${x.why}`).join('\n')}>
            {p.impacts.every((x) => x.asked) ? `↻ đã nhờ sửa: ${IMPACT_KIND[p.impacts[0].kind]}` : `⚠ ${IMPACT_KIND[p.impacts[0].kind]}`}
          </span>
        ) : null}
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
          {p.impacts?.length ? <ImpactWarnings target={target} part={p} busy={agentBusy} reload={reload} onStarted={onStarted} /> : null}
          {(() => {
            // A redrawn drawing whose line also changed shows in the diff, at its place (old picture | new): not twice.
            const base = pubDiffOn ? p.published : showDiff && !settledView ? p.before : undefined
            const lineOf = (text: string, name: string) => text.split('\n').find((l) => l.includes(`(mockups/${name}.svg)`))
            // Diff turned off («Xem bản hiện tại»): the part as it reads now, no before / after anywhere.
            const off = !settledView && (p.before !== undefined || p.published !== undefined) && !showDiff && !pubDiffOn
            const left = off ? [] : (p.redrawn ?? []).filter((x) => base === undefined || lineOf(base, x.name) === lineOf(p.body, x.name))
            return left.length ? <Redrawn items={left} imageBase={imageBase} /> : null
          })()}
          {p.reviewing ? null : p.partReview && !p.partReview.items.length ? (
            <div className="rounded-md bg-good-soft px-3 py-1.5 text-[12.5px] text-good" role="status">
              Góp ý gần nhất cho phần này: không còn gì phải sửa.
            </div>
          ) : null}
          {/* One bar for what the part can be compared with (its base here, the text on Confluence): one switch picks. */}
          {(p.before !== undefined || p.published !== undefined) && !settledView && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px]">
              {p.before !== undefined && (
                <span className={p.state === 'ok' && p.changedBy !== 'hand' ? 'text-ink-3' : 'text-warn'}>
                  {p.state === 'ok' && p.changedBy !== 'hand'
                    ? `Có bản trước (${p.beforeAt})`
                    : p.beforeWhy === 'stage'
                      ? `Đã đổi kể từ lúc bấm “Góp ý phần này” (bản ${p.beforeAt})`
                      : p.beforeWhy === 'approve'
                        ? `Đã đổi kể từ lần bạn duyệt (bản ${p.beforeAt})`
                        : `Đã đổi (so với bản ${p.beforeAt})`}
                </span>
              )}
              {p.before !== undefined && p.changedBy && (p.state !== 'ok' || p.changedBy === 'hand') && (
                <span className="rounded bg-surface-2 px-1.5 py-[1px] text-[11px] text-ink-3" title="Ai đổi phần này lần gần nhất">
                  {p.changeNote ? `Đổi ${p.changeNote}` : p.alongWith?.length ? `AI đổi kéo theo khi sửa «${p.alongWith.join('», «')}»` : p.changedBy === 'ai' ? 'AI tự review & sửa' : p.changedBy === 'request' ? 'AI sửa theo yêu cầu của bạn' : 'Bạn tự sửa'}
                </span>
              )}
              {p.published !== undefined && (
                <span className="text-blue-ink">
                  {p.before !== undefined ? '· ' : ''}Khác bản trên Confluence (đăng {p.publishedAt}){p.published ? '' : ' — phần này chưa có trên trang'}
                  {p.publishedImages?.length ? ` · ${p.publishedImages.length} ảnh vẽ / chụp lại sau lần đăng` : ''}
                </span>
              )}
              <DiffSwitch
                value={pubDiffOn ? 'pub' : showDiff && p.before !== undefined ? 'before' : 'now'}
                options={[
                  ...(p.before !== undefined ? [{ key: 'before' as const, label: p.published !== undefined ? 'So với lần duyệt' : 'Chỗ đã đổi' }] : []),
                  ...(p.published !== undefined ? [{ key: 'pub' as const, label: 'So với bản đã đăng' }] : []),
                  { key: 'now' as const, label: 'Bản hiện tại' },
                ]}
                onChange={(k) => {
                  setShowDiff(k === 'before')
                  setPubDiff(k === 'pub')
                }}
              />
              {undoable && !scopeOnly && (
                <button type="button" className={BTN_GHOST + ' text-[12px]'} disabled={busy || agentBusy} title={agentBusy ? 'Agent đang sửa tài liệu này — đợi xong rồi hoàn tác' : `Đưa cả phần về bản ${p.beforeAt} — bỏ mọi thay đổi sau bản đó`} onClick={() => setUndoAsk(true)}>
                  ↶ Hoàn tác về bản trước
                </button>
              )}
              {/* Without a base here, the bar below («Bạn đã sửa tay phần này») carries it. */}
              {p.before !== undefined && reviewBtn && <span className="ml-auto">{reviewBtn}</span>}
            </div>
          )}
          {undoAsk && undoable && undoBox}
          {editing === null && p.manual && (
            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              <span className="min-w-0 flex-1 text-ink-2">Bạn đã sửa tay phần này.</span>
              {/* Shown here when the bar above (changed since the base) does not show it already. */}
              {p.before === undefined && reviewBtn}
            </div>
          )}
          <div>
          <div className="min-w-0">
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
                <span className="min-w-0 flex-1 text-[12px] text-ink-3">{editMode === 'rich' ? 'Gõ thẳng vào nội dung; chữ dán vào giữ dạng chữ thường.' : 'Markdown.'} Lưu bao nhiêu lần cũng được; phần này tính là bạn đã duyệt. Sửa xong thì “✦ Góp ý phần này” ở đầu phần, hoặc “Xong — check tất cả” ở đầu danh sách.</span>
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
            <div
              ref={bodyRefCb}
              className={'relative scroll-mt-24 rounded transition-colors' + (marked.length ? ' pr-12' : '')}
              onClick={(e) => {
                // A selection being made is AskSelection's; a plain click on marked words opens that point.
                if (!marked.length || window.getSelection()?.toString()) return
                const id = hit(e.clientX, e.clientY)
                if (id) setPop({ id, x: e.clientX, y: e.clientY })
              }}
            >
            {marked.length > 0 &&
              // Like a review comment's marker: the point's code in the margin, on the line its words start.
              Object.entries(
                tops.reduce<Record<number, string[]>>((acc, t) => {
                  const k = Object.keys(acc).map(Number).find((y) => Math.abs(y - t.top) < 6) ?? t.top
                  ;(acc[k] ??= []).push(t.id)
                  return acc
                }, {}),
              ).map(([top, ids]) => (
                <div key={top} className="absolute right-0 z-10 flex w-11 flex-col items-end gap-0.5" style={{ top: Number(top) }} data-no-mark>
                  {ids.map((id) => {
                    const x = points.find((y) => y.id === id)
                    const done = x ? pointDone(x) : false
                    return (
                      <button
                        key={id}
                        type="button"
                        className={'rounded-full border px-1.5 py-[1px] font-mono text-[10.5px] leading-tight hover:brightness-95 ' + (done ? 'border-line bg-surface-2 text-ink-3' : x?.status === 'minor' ? 'border-blue/40 bg-blue-soft text-blue-ink shadow-sm' : 'border-warn/50 bg-warn-soft text-warn shadow-sm')}
                        title={(done ? `${x?.title} — ${x?.state === 'resolved' ? 'đã giải quyết' : 'đã sửa'}` : x?.title) + (outdated.includes(id) ? ' (đoạn được góp ý đã đổi — đã cũ)' : '')}
                        onClick={(e) => {
                          e.stopPropagation()
                          const r = rectOf(id) ?? e.currentTarget.getBoundingClientRect()
                          setPop({ id, x: r.left + Math.min(r.width, 300) / 2, y: r.bottom })
                        }}
                      >
                        {done ? '✓' : '💬'} {id}
                        {outdated.includes(id) && <span className="ml-0.5 italic opacity-70">cũ</span>}
                      </button>
                    )
                  })}
                </div>
              ))}
            {(() => {
              // Every point is on the text (general ones on its first line): only the one-click fix of them all is left here.
              const live = points.filter((x) => !pointDone(x))
              const toFix = live.filter((x) => x.status !== 'minor')
              const minor = live.length - toFix.length
              const done = points.length - live.length
              return live.length > 0 || done > 0 ? (
                // Says what the badges in the margin are: the yellow ones go in the one-click fix, the blue ones are left to pick, the grey ones are done.
                <div className="mb-1 flex flex-wrap items-center justify-end gap-2 text-[12px] text-ink-3" data-no-mark>
                  {toFix.length > 0 && (
                    <span>
                      <span className="rounded-full border border-warn/50 bg-warn-soft px-1.5 font-mono text-[10.5px] text-warn">💬</span> {toFix.length} nên sửa
                    </span>
                  )}
                  {minor > 0 && (
                    <span>
                      <span className="rounded-full border border-blue/40 bg-blue-soft px-1.5 font-mono text-[10.5px] text-blue-ink">💬</span> {minor} góp ý nhỏ (bấm từng cái nếu muốn sửa)
                    </span>
                  )}
                  {toFix.length > 1 && (
                    <button type="button" className={BTN_GHOST + ' !px-2 !py-0.5 text-[12px] text-accent-ink'} disabled={busy || agentBusy || running} title={`Gửi cho agent ${toFix.length} điểm nên sửa (nhãn vàng: ${toFix.map((x) => x.id).join(', ')}) trong một lượt. Góp ý nhỏ (nhãn xanh) không gửi kèm.`} onClick={() => fixPoints(toFix)}>
                      Sửa theo {toFix.length} điểm nên sửa
                    </button>
                  )}
                  {done > 0 && (
                    <span>
                      · <span className="rounded-full border border-line bg-surface-2 px-1.5 font-mono text-[10.5px] text-ink-3">✓</span> {done} đã xong{' '}
                      <button type="button" aria-pressed={!showDone} className="rounded px-1 text-[12px] text-accent-ink hover:underline" onClick={() => setShowDone(!showDone)}>
                        {showDone ? 'ẩn' : 'hiện'}
                      </button>
                    </span>
                  )}
                </div>
              ) : null
            })()}
            <AskSelection
              onSend={async (quote, ask, kind) => {
                const body =
                  kind === 'ask'
                    ? `Về đoạn: «${quote}»\nCâu hỏi: ${ask}\n(Đây là câu hỏi: trả lời trong \`reply\`. Chỉ sửa phần này khi câu trả lời cho thấy đoạn đó sai / thiếu, và nói rõ đã sửa gì.)`
                    : `Sửa đoạn: «${quote}»\nYêu cầu: ${ask}\n(Chỉ sửa đúng đoạn này — và chỗ khác bắt buộc phải đổi theo; giữ nguyên phần còn lại.)`
                const r = await sectionTalkAction(target, p.id, body)
                setMsg(r.message)
                // The task's chat shows the question too: tell the page now, not when it next polls (idle: never).
                if (r.ok) onStarted?.()
                await reload()
                return r
              }}
            >
              <OldImages.Provider value={(src) => { const x = p.redrawn?.find((r) => src === `mockups/${r.name}.svg`); return x ? svgUrl(x.before) : undefined }}>
              {pubDiffOn ? (
                <div className="flex flex-col gap-2">
                  <HandDiff before={p.published!} after={p.body} imageBase={imageBase} who="đổi sau lần đăng" />
                  {p.publishedImages?.some((x) => !x.old) ? <PublishedImages items={p.publishedImages.filter((x) => !x.old)} at={p.publishedAt ?? ''} imageBase={imageBase} /> : null}
                </div>
              ) : showDiff && p.before !== undefined && !settledView ? (
                <HandDiff
                  before={p.before}
                  after={p.body}
                  imageBase={imageBase}
                  disabled={busy || agentBusy}
                  who={p.changeNote ? `đổi ${p.changeNote}` : p.changedBy === 'hand' ? 'bạn sửa tay' : p.changedBy === 'request' ? 'AI sửa theo yêu cầu' : p.changedBy === 'ai' ? 'AI tự sửa' : 'đổi'}
                  onRevert={
                    scopeOnly
                      ? undefined
                      : (ids) =>
                          start(async () => {
                            const r = await undoHunkAction(target, p.id, p.hash, ids)
                            setMsg(r.message)
                            await reload()
                          })
                  }
                />
              ) : (
                <Markdown text={p.body} doc imageBase={imageBase} />
              )}
              </OldImages.Provider>
            </AskSelection>
            </div>
          )}
          </div>
          {pop && mounted && (() => {
            const x = points.find((y) => y.id === pop.id)
            return x
              ? createPortal(
                  <PointPop
                    point={x}
                    talks={pointTalks.get(x.id)}
                    outdated={outdated.includes(x.id)}
                    at={pop}
                    disabled={busy || agentBusy || running}
                    onClose={() => setPop(null)}
                    onTalk={talkPoint}
                    onFix={(y, agreed) => {
                      fixPoints([y], agreed)
                      setPop(null)
                    }}
                    onResolve={resolvePoint ? (y, resolved, skip) => {
                      resolvePoint(y, resolved, skip)
                      setPop(null)
                    } : undefined}
                    partTitle={p.title}
                    onShowChange={(title) => {
                      setPop(null)
                      if (title === p.title) showFix()
                      else onShowChange?.(title)
                    }}
                  />,
                  document.body,
                )
              : null
          })()}
          </div>
          {p.thread.length > 0 && !settledView && (
            <div className="flex flex-col gap-1.5 rounded-md bg-surface-2 px-3 py-2">
              <div className="flex items-center gap-2 text-[12px] text-ink-3">
                <span className="flex-1 font-semibold">Trao đổi về phần này ({p.thread.length} tin)</span>
                {p.thread.length > 2 || p.thread.some((x) => x.text.length > 240 || x.text.split('\n').length > 3) ? (
                  <button type="button" className="rounded px-1.5 py-0.5 hover:bg-surface hover:text-ink" aria-expanded={talkAll} onClick={() => setTalkAll(!talkAll)}>
                    {talkAll ? '▾ Thu gọn' : p.thread.length > 2 ? `▸ Xem cả ${p.thread.length} tin` : '▸ Xem đầy đủ'}
                  </button>
                ) : null}
              </div>
              {p.thread.map((x, i) =>
                talkAll || i >= p.thread.length - 2 || (x.elsewhere && !x.elsewhere.sent) ? (
                  <div key={i} id={`talk-${p.id}-${i}`} className="scroll-mt-24 rounded text-[12.5px] transition-colors">
                    <div className={talkAll ? '' : 'line-clamp-3'}>
                      <span className={'font-semibold ' + (x.role === 'user' ? 'text-accent-ink' : 'text-ink-2')}>{x.role === 'user' ? 'Bạn' : 'Agent'}: </span>
                      <span className="whitespace-pre-wrap">{x.text}</span>
                    </div>
                    {x.elsewhere && x.msgId && target.kind === 'doc' && <Elsewhere taskId={target.taskId} msgId={x.msgId} e={x.elsewhere} onSent={reload} />}
                  </div>
                ) : null,
              )}
            </div>
          )}
          <FeedBox
            title={p.title}
            talk={scopeOnly}
            elsewhere={talkAt}
            disabled={busy}
            agentBusy={agentBusy}
            onSend={(body) =>
              new Promise<boolean>((done) =>
                start(async () => {
                  const r = await sectionTalkAction(target, p.id, body)
                  setMsg(r.message)
                  done(r.ok)
                  if (r.ok) onStarted?.()
                  await reload()
                }),
              )
            }
          >
            {editing === null && !scopeOnly && (
              <button type="button" className={BTN} disabled={busy || agentBusy} title={agentBusy ? 'Agent đang sửa tài liệu này — đợi xong rồi sửa tay' : 'Tự sửa phần này — gõ thẳng vào nội dung'} onClick={() => {
                setEditMode('rich')
                setEditing(p.body)
              }}>
                Sửa tay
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
                disabled={busy || running || unsettled.length > 0}
                title={running ? 'Agent đang sửa phần này — đợi xong rồi đọc lại' : unsettled.length ? `Còn ${unsettled.length} góp ý của reviewer chưa xử lý (${unsettled.map((x) => x.id).join(', ')}): sửa, hoặc bấm “Đã giải quyết” ở từng góp ý` : ''}
                onClick={() =>
                  start(async () => {
                    const r = await reviewSectionAction(target, p.id, p.hash, true)
                    setMsg(r.message)
                    await reload()
                    if (r.ok) onApproved()
                  })
                }
              >
                {unsettled.length ? `Duyệt (còn ${unsettled.length} góp ý)` : 'Duyệt phần này'}
              </button>
            )}
          </FeedBox>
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


const POINT_TONE: Record<string, { cls: string; text: string }> = {
  open: { cls: 'bg-crit-soft text-crit', text: 'nên sửa' },
  partial: { cls: 'bg-warn-soft text-warn', text: 'sửa một phần' },
  ask: { cls: 'bg-accent-soft text-accent-ink', text: 'Chờ bạn xác nhận' },
  minor: { cls: 'bg-surface text-ink-2', text: 'góp ý nhỏ' },
}

/** What the last "Góp ý phần này" left on this part: one point, marked on the part's text where its words are. */
type Point = NonNullable<SectionView['partReview']>['items'][number]

/** hh:mm dd/mm of a unix time. */
const when = (at: number) => {
  const d = new Date(at * 1000)
  const p2 = (n: number) => String(n).padStart(2, '0')
  return `${p2(d.getHours())}:${p2(d.getMinutes())} ${p2(d.getDate())}/${p2(d.getMonth() + 1)}`
}

/** One reviewer point opened from its words marked on the text: what it says, the talk on it, and a word back. */
function PointPop({
  point: x,
  talks,
  outdated,
  at,
  disabled,
  onClose,
  onTalk,
  onFix,
  onResolve,
  partTitle,
  onShowChange,
}: {
  point: Point
  talks?: { talks: Array<{ who: 'user' | 'agent'; text: string; running?: boolean; fix?: boolean }>; fixing: boolean }
  /** The words it was about are no longer in the text: shown as they read, marked outdated. */
  outdated?: boolean
  at: { x: number; y: number }
  disabled?: boolean
  onClose: () => void
  onTalk: (item: Point, text: string) => Promise<boolean>
  /** `agreed`: "Sửa theo đề xuất" — the agent's last answer, taken as it is. */
  onFix: (item: Point, agreed?: string) => void
  /** "Đã giải quyết" (true) / "Mở lại" (false) — the user's own word on the point. */
  onResolve?: (item: Point, resolved: boolean, skip?: boolean) => void
  /** The part the point is on. */
  partTitle: string
  /** "Xem chỗ sửa": a part the agent's fix changed, shown on what changed (this part, or another one). */
  onShowChange: (title: string) => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    const down = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) onClose()
    }
    window.addEventListener('keydown', key)
    // After the click that opened it.
    const t = setTimeout(() => window.addEventListener('mousedown', down), 0)
    return () => {
      clearTimeout(t)
      window.removeEventListener('keydown', key)
      window.removeEventListener('mousedown', down)
    }
  }, [onClose])
  // Below the click, kept inside the window.
  const w = Math.min(440, window.innerWidth - 24)
  const left = Math.max(12, Math.min(at.x - w / 2, window.innerWidth - w - 12))
  const below = at.y + 16 + 360 < window.innerHeight
  const send = async () => {
    if (!text.trim() || sending) return
    setSending(true)
    const ok = await onTalk(x, text.trim())
    setSending(false)
    if (ok) setText('')
  }
  const done = x.state !== 'open'
  // The agent answered last (not mid-turn): its answer is a proposal the user can take with one press.
  const last = talks?.talks.at(-1)
  // An answer to a fix asked for is not a proposal (it reports the fix) — only an answer to a talk is.
  const proposal = !done && last?.who === 'agent' && !last.running && !last.fix ? last.text : undefined
  // Fixed by an agent turn the app recorded: the parts it changed (none: it changed no text). Fixed before that
  // was recorded (or by the reviewer's word): the change shows on this part.
  const fixedIn = x.state === 'fixed' ? (x.parts ?? [partTitle]) : []
  return (
    <div
      ref={box}
      role="dialog"
      aria-label={`Góp ý ${x.id}`}
      className="fixed z-50 flex max-h-[min(520px,70vh)] flex-col gap-2 overflow-y-auto rounded-lg border border-line-strong bg-surface p-3 text-[12.5px] shadow-2xl"
      style={{ width: w, left, ...(below ? { top: at.y + 16 } : { bottom: window.innerHeight - at.y + 16 }) }}
    >
      <div className="flex items-center gap-1.5">
        <span className="font-mono text-[11.5px] text-ink-3">{x.id}</span>
        {done ? (
          <span className="rounded bg-good-soft px-1.5 py-[1px] text-[11px] font-semibold text-good">
            {x.state === 'resolved' ? (x.skip ? '✓ Bỏ qua — không sửa' : '✓ Đã giải quyết') : x.parts ? '✓ Agent đã sửa' : '✓ Đã sửa'}
            {x.at ? ` · ${when(x.at)}` : ''}
          </span>
        ) : (
          <span className={'rounded px-1.5 py-[1px] text-[11px] font-semibold ' + (POINT_TONE[x.status]?.cls ?? 'bg-surface text-ink-2')}>{POINT_TONE[x.status]?.text ?? x.status}</span>
        )}
        <span className="flex-1" />
        <button type="button" className="rounded px-1.5 text-[15px] leading-none text-ink-3 hover:bg-surface-2 hover:text-ink" aria-label="Đóng" onClick={onClose}>
          ✕
        </button>
      </div>
      <div className={'font-semibold ' + (done ? 'text-ink-2' : 'text-ink')}>{x.title}</div>
      <Clamp text={x.comment} />
      {outdated && x.quote && (
        <div className="rounded border border-dashed border-line px-2 py-1 text-[12px] text-ink-3">
          <span className="mr-1 rounded bg-surface-2 px-1 text-[10.5px] font-semibold uppercase">đã cũ</span>
          Đoạn được góp ý đã đổi: <span className="line-through">«{x.quote}»</span>
        </div>
      )}
      {(talks?.talks ?? []).map((t, i) => (
        <div key={i} className={'whitespace-pre-wrap rounded px-2 py-1 text-[12px] ' + (t.who === 'user' ? 'ml-4 bg-accent-soft text-ink' : 'mr-4 bg-surface-2 text-ink-2') + (t.running ? ' animate-pulse' : '')}>
          <span className="mr-1 text-[11px] font-semibold text-ink-3">{t.who === 'user' ? 'Bạn' : 'Agent'}:</span>
          {t.text}
          {proposal && i === talks!.talks.length - 1 && (
            <div className="mt-1.5 flex justify-end">
              <button type="button" className={BTN_PRI + ' !px-2.5 !py-1 text-[12px]'} disabled={disabled || talks?.fixing} title="Đồng ý với câu trả lời này của agent — sửa đúng theo đề xuất đó" onClick={() => onFix(x, proposal)}>
                {talks?.fixing ? 'Đang sửa…' : 'Sửa theo đề xuất'}
              </button>
            </div>
          )}
        </div>
      ))}
      {x.state === 'fixed' && (
        // Under the agent's answer: where it changed the text — this part or another one (a point is often fixed where it is felt).
        <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-good/30 bg-good-soft/50 px-2 py-1.5 text-[12px]">
          {fixedIn.length ? (
            fixedIn.map((t) => (
              <button key={t} type="button" className={BTN_GHOST + ' !px-2 !py-0.5 text-[12px] text-accent-ink'} onClick={() => onShowChange(t)}>
                {t === partTitle ? 'Xem chỗ sửa →' : `Xem chỗ sửa ở «${t}» →`}
              </button>
            ))
          ) : (
            <span className="text-ink-2">Agent không đổi chữ nào — nó cho rằng tài liệu đã xử lý góp ý này. Không đồng ý thì “Mở lại”.</span>
          )}
        </div>
      )}
      <textarea
        className="min-h-[60px] w-full rounded-md border border-line bg-surface px-2 py-1.5 text-[12.5px] outline-none focus:border-accent"
        placeholder="Trao đổi về góp ý này: không đồng ý, hỏi lại, bổ sung…"
        value={text}
        disabled={disabled || sending}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault()
            void send()
          }
        }}
      />
      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" className={BTN_PRI + ' !px-2.5 !py-1 text-[12px]'} disabled={disabled || sending || !text.trim()} onClick={() => void send()}>
          {sending ? 'Đang gửi…' : 'Gửi'}
        </button>
        {done ? (
          onResolve && (
            <button type="button" className={BTN + ' !px-2.5 !py-1 text-[12px]'} disabled={disabled} title="Chưa xong — mở lại góp ý này (lại phải xử lý trước khi duyệt)" onClick={() => onResolve(x, false)}>
              Mở lại
            </button>
          )
        ) : (
          <>
            {/* The talk has a proposal to take (in the agent's message): fixing by the reviewer's words or closing it as dealt with would skip it. */}
            {!proposal && (
              <button type="button" className={BTN + ' !px-2.5 !py-1 text-[12px]'} disabled={disabled || talks?.fixing} title="Sửa theo góp ý của reviewer" onClick={() => onFix(x)}>
                {talks?.fixing ? 'Đang sửa…' : 'Nhờ agent sửa'}
              </button>
            )}
            {onResolve && !proposal && (
              <button type="button" className={BTN_GHOST + ' !px-2.5 !py-1 text-[12px]'} disabled={disabled} title="Bạn đã xử lý theo cách của mình — đóng góp ý này" onClick={() => onResolve(x, true)}>
                Đã giải quyết
              </button>
            )}
            {onResolve && (
              <button type="button" className={BTN_GHOST + ' !px-2.5 !py-1 text-[12px] text-ink-3'} disabled={disabled} title="Không cần sửa — đóng góp ý này, tài liệu giữ nguyên" onClick={() => onResolve(x, true, true)}>
                Bỏ qua
              </button>
            )}
          </>
        )}
      </div>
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
        <>
          <div className="text-[12px] text-ink-3">{e.covered ? 'Một quy tắc tương tự đã gửi cho agent rà và sửa cả tài liệu (mọi app).' : 'Đã gửi cho agent rà và sửa cả tài liệu (mọi app).'}</div>
          {e.sweep?.length ? (
            <ul className="flex flex-col gap-0.5 text-[12px]">
              {e.sweep.map((w, i) => (
                <li key={i}>
                  <span className={w.state === 'done' ? 'text-good' : w.state === 'failed' ? 'text-crit' : 'text-warn'}>
                    {w.state === 'queued' ? '⏳ Chờ agent xong việc đang làm' : w.state === 'running' ? '⟳ Agent đang rà…' : w.state === 'done' ? '✓ Đã rà xong' : '✗ Không chạy xong'}
                  </span>{' '}
                  — {w.title}
                  {w.reply && <div className="ml-4 line-clamp-2 text-ink-3">{w.reply}</div>}
                </li>
              ))}
            </ul>
          ) : null}
        </>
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
            {busy ? 'Đang gửi…' : 'Cho agent rà và sửa cả tài liệu (mọi app)'}
          </button>
          <button
            type="button"
            className="rounded px-2 py-1 text-[12px] text-ink-3 hover:bg-surface hover:text-ink"
            disabled={busy}
            onClick={() =>
              start(async () => {
                const r = await dismissEverywhereAction(taskId, msgId)
                if (!r.ok) setMsg(r.message)
                await onSent()
              })
            }
          >
            Bỏ qua
          </button>
          <span className="text-[11.5px] text-ink-3">Agent của từng tài liệu cùng loại (vd mô tả chức năng iOS Lite và iOS Classic) rà toàn bộ và sửa theo quy tắc này. Quy tắc cũng đã thành bài học cách viết.</span>
        </div>
      )}
      {msg && <div className="text-[12px] text-ink-2">{msg}</div>}
    </div>
  )
}

/**
 * A part's feedback box and its row of buttons. The text being typed lives here, not in the part: a keystroke
 * redraws this box only, not the part's whole text and diff (a long part made typing lag).
 */
/** `talk`: the analysis — a conversation with the agent about the part (ask, answer, settle), not feedback to fix. */
function FeedBox({ title, talk, elsewhere, disabled, agentBusy, onSend, children }: { title: string; talk?: boolean; elsewhere?: string; disabled: boolean; agentBusy: boolean; onSend: (text: string) => Promise<boolean>; children: React.ReactNode }) {
  const [text, setText] = useState('')
  // Talked about and approved on another page: nothing to do here.
  if (elsewhere) return null
  return (
    <>
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} className={INPUT + ' text-[13px]'} placeholder={talk ? `Trao đổi với agent về «${title}» — hỏi lại, trả lời câu hỏi, chốt hướng…` : `Góp ý / hỏi về phần «${title}» — agent chỉ sửa phần này`} />
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={BTN}
          disabled={disabled || !text.trim()}
          onClick={async () => {
            if (await onSend(text)) setText('')
          }}
        >
          {agentBusy ? 'Gửi (agent đọc khi xong việc đang làm)' : talk ? 'Gửi' : 'Gửi góp ý'}
        </button>
        {children}
      </div>
    </>
  )
}

/** Images of a part that differ from the last publish: the one published (kept at that publish) beside the one now. */
function PublishedImages({ items, at, imageBase }: { items: NonNullable<SectionView['publishedImages']>; at: string; imageBase?: string }) {
  const src = (rel: string) => (imageBase ? `${imageBase}${encodeURIComponent(rel)}` : '')
  return (
    <div className="flex flex-col gap-2">
      <span className="text-[12px] font-semibold text-blue-ink">{items.length} ảnh khác bản đã đăng</span>
      {items.map((x) => (
        <div key={x.rel} className="flex flex-col gap-1.5 rounded-md border border-blue-ink/30 bg-blue-soft/30 px-2.5 py-2">
          <span className="font-mono text-[11.5px] text-ink-2">{x.rel.replace(/^mockups\//, '')}</span>
          <div className="grid grid-cols-2 gap-3">
            <figure className="flex min-w-0 flex-col gap-1 rounded-md border border-crit/30 bg-surface p-2">
              <figcaption className="text-[11.5px] font-semibold text-crit">Bản đã đăng · {at}</figcaption>
              {x.old ? (
                <ZoomImg src={src(x.old)} alt={`${x.rel} — bản đã đăng`} className="max-h-[520px] w-full bg-white object-contain" />
              ) : (
                <span className="py-6 text-center text-[12px] text-ink-3">Không có ảnh này trong bản đã đăng (ảnh mới, hoặc không lấy được)</span>
              )}
            </figure>
            <figure className="flex min-w-0 flex-col gap-1 rounded-md border border-good/30 bg-surface p-2">
              <figcaption className="text-[11.5px] font-semibold text-good">Bây giờ</figcaption>
              <ZoomImg src={src(x.rel)} alt={`${x.rel} — bây giờ`} className="max-h-[520px] w-full bg-white object-contain" />
            </figure>
          </div>
        </div>
      ))}
    </div>
  )
}
