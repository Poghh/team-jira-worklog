'use client'

import { useCallback, useEffect, useRef, useState, useTransition } from 'react'

import { BTN, BTN_GHOST, BTN_PRI, INPUT, Markdown } from '../code-review/ui'
import { type SectionTarget, type SectionView, reviewSectionAction, sectionTalkAction, sectionsAction } from './actions'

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
}: {
  target: SectionTarget
  agentBusy: boolean
  onChange?: (left: number) => void
  /** The agent finished a part edit: the page around refreshes too (task state, cost, chat). */
  onAgentDone?: () => void
  imageBase?: string
  version?: unknown
}) {
  const key = JSON.stringify(target)
  const [parts, setParts] = useState<SectionView[] | null>(null)
  const [msg, setMsg] = useState('')
  const load = useCallback(async () => {
    const r = await sectionsAction(JSON.parse(key) as SectionTarget)
    if (r.parts) {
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
        <span className="text-ink-3">Góp ý ở phần nào thì agent chỉ sửa phần đó; phần đã duyệt giữ nguyên.</span>
      </div>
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
  const [text, setText] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const pill = PILL[p.state]
  const running = p.thread.some((x) => x.running)
  return (
    <section id={`part-${p.id}`} className={'scroll-mt-4 rounded-[9px] border bg-surface ' + (p.state === 'ok' ? 'border-line' : p.state === 'changed' ? 'border-crit/40' : 'border-line-strong')}>
      <button type="button" className="flex w-full items-center gap-2 px-3.5 py-2.5 text-left" onClick={onToggle} aria-expanded={open}>
        <span className="text-ink-3">{open ? '▾' : '▸'}</span>
        <span className="min-w-0 flex-1 truncate text-[14px] font-semibold">{p.title}</span>
        {p.thread.length > 0 && <span className="text-[11.5px] text-ink-3">{p.thread.filter((x) => x.role === 'user').length} góp ý</span>}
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
            </div>
          )}
          {showDiff && p.before !== undefined ? <LineDiff before={p.before} after={p.body} /> : <Markdown text={p.body} doc imageBase={imageBase} />}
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

/** Lines removed (red, struck) and added (green) between two versions of a part; unchanged lines kept for context. */
function LineDiff({ before, after }: { before: string; after: string }) {
  const a = before.split('\n')
  const b = after.split('\n')
  // Longest common subsequence of lines — parts are short, the table is small.
  const n = a.length
  const m = b.length
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  const rows: Array<{ k: ' ' | '-' | '+'; t: string }> = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      rows.push({ k: ' ', t: a[i] })
      i++
      j++
    } else if (dp[i + 1][j] >= dp[i][j + 1]) rows.push({ k: '-', t: a[i++] })
    else rows.push({ k: '+', t: b[j++] })
  }
  while (i < n) rows.push({ k: '-', t: a[i++] })
  while (j < m) rows.push({ k: '+', t: b[j++] })
  return (
    <div className="overflow-x-auto rounded-md border border-line font-mono text-[12px] leading-relaxed">
      {rows.map((r, x) => (
        <div key={x} className={'whitespace-pre-wrap px-2 ' + (r.k === '+' ? 'bg-good-soft text-ink' : r.k === '-' ? 'bg-crit-soft text-ink-2 line-through' : 'text-ink-3')}>
          <span className="mr-2 select-none opacity-60">{r.k}</span>
          {r.t || ' '}
        </div>
      ))}
    </div>
  )
}
