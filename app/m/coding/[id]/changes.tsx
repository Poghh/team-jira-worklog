'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useRef, useState, useTransition } from 'react'

import type { ChangeAttachment } from '@/lib/modules/coding/changes'

import { BACK_BTN, BTN, BTN_GHOST, BTN_PRI, CARD, INPUT, Markdown } from '../../code-review/ui'
import { type ChangeView, type HistoryEvent, applyAllDocItemsAction, applyChangeItemAction, changeLinkAction, changeRequestsAction, createChangeAction, historyAction, historyFileAction, setChangeItemAction } from '../actions'

const KIND = { doc: 'Tài liệu', update: 'Sửa task', task: 'Việc mới' } as const
const DOC = { analysis: 'Bản phân tích', spec: 'Mô tả chức năng', tdd: 'TDD', '': '' } as const

type FeatureHead = { id: number; jiraKey: string; title: string }

function Head({ feature: f, title, back }: { feature: FeatureHead; title: string; back: { href: string; label: string } }) {
  return (
    <header className="flex flex-col gap-2 border-b border-line pb-4">
      <Link href={back.href} className={BACK_BTN}>
        ← {back.label}
      </Link>
      <h1 className="text-[22px] font-semibold tracking-tight">
        <span className="font-mono font-normal text-ink-3">{f.jiraKey}</span> {title}
      </h1>
    </header>
  )
}

const statusPill = (c: ChangeView) => {
  const done = c.items.filter((i) => i.state !== 'todo').length
  return {
    cls: c.status === 'scanning' ? 'bg-accent-soft text-accent-ink' : c.status === 'failed' ? 'bg-crit-soft text-crit' : done === c.items.length ? 'bg-good-soft text-good' : 'bg-warn-soft text-warn',
    text: c.status === 'scanning' ? 'Đang phân tích…' : c.status === 'failed' ? 'Phân tích lỗi' : c.items.length ? (done === c.items.length ? `Xong ${done}/${c.items.length}` : `${done}/${c.items.length} mục`) : 'Không có gì phải sửa',
  }
}

/**
 * The requirement changed (after the analysis, while coding, after it): every
 * change request of the work as a list — open one to see and apply it — and
 * a form to raise a new one (CR-<n> in changes/, the whole team sees it).
 */
export function ChangesScreen({ feature: f }: { feature: FeatureHead }) {
  const router = useRouter()
  const [list, setList] = useState<ChangeView[] | null>(null)
  const [adding, setAdding] = useState(false)
  const [msg, setMsg] = useState('')
  const load = useCallback(async () => {
    const r = await changeRequestsAction(f.id)
    if (r.changes) setList(r.changes)
    else setMsg(r.message)
  }, [f.id])
  useEffect(() => {
    void load()
  }, [load])
  const scanning = Boolean(list?.some((c) => c.mine && c.status === 'scanning'))
  useEffect(() => {
    if (!scanning) return
    const t = setInterval(() => void load(), 5000)
    return () => clearInterval(t)
  }, [scanning, load])
  useEffect(() => {
    if (list && !list.length) setAdding(true)
  }, [list])
  return (
    <div className="flex flex-col gap-[18px]">
      <Head feature={f} title="Thay đổi yêu cầu" back={{ href: `/m/coding/${f.id}`, label: f.title }} />
      <p className="text-[12.5px] text-ink-2">
        Yêu cầu đổi sau khi đã phân tích, đang code hay đã code xong: ghi lại thành CR (lưu trong thư mục <span className="font-mono">changes/</span> trên Drive, cả team thấy) → agent chỉ đọc tìm mọi chỗ phải sửa theo → bạn áp từng mục (hoặc tất cả mục tài liệu một lần). Tài liệu chỉ đổi khi áp dụng; sửa theo CR tự thêm một dòng vào “Lịch sử thay đổi”.
      </p>
      {adding ? (
        <NewChangeForm
          featureId={f.id}
          onCancel={list?.length ? () => setAdding(false) : undefined}
          onCreated={(base) => (base ? router.push(`/m/coding/${f.id}/changes/${base}`) : void load())}
        />
      ) : (
        <button type="button" className={BTN_PRI + ' self-start'} onClick={() => setAdding(true)}>
          + Thay đổi yêu cầu mới
        </button>
      )}
      <section aria-label="Danh sách thay đổi yêu cầu" className="overflow-hidden rounded-[9px] border border-line bg-surface">
        {list === null ? (
          <div className="p-4 text-[12.5px] text-ink-3">{msg || 'Đang đọc…'}</div>
        ) : !list.length ? (
          <div className="p-4 text-[12.5px] text-ink-3">Chưa có thay đổi nào.</div>
        ) : (
          list.map((c) => {
            const pill = statusPill(c)
            return (
              <Link key={c.base} href={`/m/coding/${f.id}/changes/${c.base}`} className="flex items-center gap-3 border-t border-line px-4 py-3 first:border-t-0 hover:bg-surface-2">
                <span className="font-mono text-[12.5px] font-semibold">{c.id}</span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13.5px] font-medium">{c.title}</div>
                  <div className="truncate text-[12px] text-ink-3">{c.summary || c.text.split('\n')[0]}</div>
                </div>
                <span className="shrink-0 text-[12px] text-ink-3">
                  {c.owner} · {new Date(c.created).toLocaleDateString('vi-VN')}
                </span>
                <span className={'shrink-0 rounded px-1.5 py-[1px] text-[11px] font-semibold ' + pill.cls}>{pill.text}</span>
              </Link>
            )
          })
        )}
      </section>
    </div>
  )
}

/** One change request on its own screen: the change, its items to apply, the report, and the agent to talk to. */
export function ChangeDetailScreen({ feature: f, base }: { feature: FeatureHead; base: string }) {
  const [c, setC] = useState<ChangeView | null | undefined>(undefined)
  const load = useCallback(async () => {
    const r = await changeRequestsAction(f.id)
    setC(r.changes?.find((x) => x.base === base) ?? null)
  }, [f.id, base])
  useEffect(() => {
    void load()
  }, [load])
  useEffect(() => {
    if (c?.status !== 'scanning') return
    const t = setInterval(() => void load(), 5000)
    return () => clearInterval(t)
  }, [c?.status, load])
  return (
    <div className="flex flex-col gap-[18px]">
      <Head feature={f} title={c ? `${c.id} · ${c.title}` : 'Thay đổi yêu cầu'} back={{ href: `/m/coding/${f.id}/changes`, label: 'Danh sách thay đổi yêu cầu' }} />
      {c === undefined ? (
        <span className="text-[12.5px] text-ink-3">Đang đọc…</span>
      ) : c === null ? (
        <span className="text-[12.5px] text-crit">Không thấy thay đổi này (Drive chưa đồng bộ, hoặc đã bị xoá).</span>
      ) : (
        <ChangeCard featureId={f.id} c={c} reload={load} defaultOpen detail />
      )}
    </div>
  )
}

function NewChangeForm({ featureId, onCancel, onCreated }: { featureId: number; onCancel?: () => void; onCreated: (base: string) => void }) {
  const [title, setTitle] = useState('')
  const [text, setText] = useState('')
  const [links, setLinks] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const fileInput = useRef<HTMLInputElement>(null)
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const addFiles = (list: FileList | null) => list && setFiles((cur) => [...cur, ...Array.from(list).filter((x) => !cur.some((c) => c.name === x.name && c.size === x.size))])
  /** Files into docs/refs/, Confluence pages saved there too, other links kept as links. */
  const attach = async (): Promise<ChangeAttachment[] | string> => {
    const out: ChangeAttachment[] = []
    if (files.length) {
      const form = new FormData()
      form.set('featureId', String(featureId))
      for (const x of files) form.append('files', x)
      const r = (await fetch('/api/coding/upload', { method: 'POST', body: form }).then((x) => x.json()).catch(() => ({ ok: false, message: 'Không gửi được file.' }))) as { ok: boolean; message: string; files?: string[] }
      if (!r.ok) return r.message
      for (const [i, rel] of (r.files ?? []).entries()) out.push({ label: files[i]?.name ?? rel, rel })
    }
    for (const url of links.split(/\s+/).map((x) => x.trim()).filter(Boolean)) {
      const r = await changeLinkAction(featureId, url)
      if (!r.ok || !r.attachment) return `${url}: ${r.message}`
      out.push(r.attachment)
    }
    return out
  }
  return (
    <section aria-labelledby="new-cr-h" className={CARD + ' flex flex-col gap-2'}>
      <h2 id="new-cr-h" className="text-[14px] font-semibold">
        Thay đổi yêu cầu mới
      </h2>
      <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Tên ngắn, vd: Bỏ giới hạn 2 option ở Exclude" className={INPUT} aria-label="Tên thay đổi" />
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={5} className={INPUT} placeholder="Đổi gì, vì sao, ai yêu cầu (PO / khách / QC)." aria-label="Mô tả thay đổi" />
      <textarea value={links} onChange={(e) => setLinks(e.target.value)} rows={2} className={INPUT + ' font-mono text-[12px]'} placeholder="Link liên quan, mỗi dòng một link — trang Confluence được lưu về cho agent đọc; link khác (Figma, Slack…) giữ nguyên" aria-label="Link liên quan" />
      <div
        className="flex flex-wrap items-center gap-2 rounded-md border border-dashed border-line-strong px-3 py-2 text-[12.5px]"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          addFiles(e.dataTransfer.files)
        }}
      >
        <button type="button" className={BTN} onClick={() => fileInput.current?.click()}>
          Đính kèm file…
        </button>
        <span className="text-ink-3">hoặc kéo thả vào đây · PDF, Markdown, text, PNG, JPG (≤ 25 MB) — lưu vào docs/refs/</span>
        <input ref={fileInput} type="file" multiple accept=".pdf,.md,.txt,.png,.jpg,.jpeg" className="hidden" onChange={(e) => { addFiles(e.target.files); e.target.value = '' }} />
        {files.map((x) => (
          <span key={x.name + x.size} className="flex items-center gap-1 rounded-full bg-surface-2 px-2 py-[2px] text-[12px]">
            {x.name}
            <button type="button" aria-label={`Bỏ ${x.name}`} className="text-ink-3 hover:text-crit" onClick={() => setFiles((cur) => cur.filter((c) => c !== x))}>
              ×
            </button>
          </span>
        ))}
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          className={BTN_PRI}
          disabled={busy || text.trim().length < 10}
          onClick={() =>
            start(async () => {
              const atts = await attach()
              if (typeof atts === 'string') return setMsg(atts)
              const r = await createChangeAction(featureId, title, text, atts)
              setMsg(r.message)
              if (r.ok) onCreated(r.base ?? '')
            })
          }
        >
          {busy ? 'Đang ghi…' : 'Ghi thay đổi & phân tích ảnh hưởng'}
        </button>
        {onCancel && (
          <button type="button" className={BTN_GHOST} disabled={busy} onClick={onCancel}>
            Huỷ
          </button>
        )}
        {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
      </div>
    </section>
  )
}

function ChangeCard({ featureId, c, reload, defaultOpen, detail }: { featureId: number; c: ChangeView; reload: () => Promise<void>; defaultOpen?: boolean; detail?: boolean }) {
  const router = useRouter()
  const [open, setOpen] = useState(defaultOpen || c.items.some((i) => i.state === 'todo') || c.status === 'scanning')
  const [msg, setMsg] = useState('')
  const [skip, setSkip] = useState<{ n: number; why: string } | null>(null)
  const [busy, start] = useTransition()
  const done = c.items.filter((i) => i.state !== 'todo').length
  return (
    <div className="flex flex-col gap-2 rounded-md border border-line-strong px-3 py-2.5">
      <button type="button" className="flex items-center gap-2 text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="text-ink-3">{open ? '▾' : '▸'}</span>
        <span className="font-mono text-[12.5px] font-semibold">{c.id}</span>
        <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">{c.title}</span>
        <span className="text-[11.5px] text-ink-3">
          {c.owner} · {new Date(c.created).toLocaleDateString('vi-VN')}
        </span>
        <span className={'rounded px-1.5 py-[1px] text-[11px] font-semibold ' + (c.status === 'scanning' ? 'bg-accent-soft text-accent-ink' : c.status === 'failed' ? 'bg-crit-soft text-crit' : done === c.items.length ? 'bg-good-soft text-good' : 'bg-warn-soft text-warn')}>
          {c.status === 'scanning' ? 'Đang phân tích…' : c.status === 'failed' ? 'Phân tích lỗi' : c.items.length ? `${done}/${c.items.length} mục` : 'Không có gì phải sửa'}
        </span>
      </button>
      {open && (
        <div className="flex flex-col gap-2.5">
          <div className="whitespace-pre-wrap rounded-md bg-surface-2 px-3 py-2 text-[12.5px]">{c.text}</div>
          {c.attachments && c.attachments.length > 0 && (
            <div className="flex flex-wrap gap-1.5 text-[12px]">
              {c.attachments.map((a, i) =>
                a.url ? (
                  <a key={i} href={a.url} target="_blank" rel="noreferrer" className="rounded-full bg-surface-2 px-2 py-[2px] hover:text-accent-ink" title={a.rel || a.url}>
                    🔗 {a.label}
                  </a>
                ) : (
                  <span key={i} className="rounded-full bg-surface-2 px-2 py-[2px]" title={a.rel}>
                    📎 {a.label}
                  </span>
                ),
              )}
            </div>
          )}
          {c.scan && (
            <Link href={`/m/coding/t/${c.scan.id}`} className={BTN + ' self-start'}>
              {c.status === 'scanning' ? 'Xem agent đang phân tích →' : '💬 Trao đổi với agent về thay đổi này →'}
            </Link>
          )}
          {!c.mine && <span className="text-[12px] text-ink-3">CR của {c.owner} — máy họ áp dụng và đánh dấu; ở đây chỉ xem.</span>}
          {c.summary && <div className="text-[13px]">{c.summary}</div>}
          {c.report && (
            <details className="text-[12.5px]">
              <summary className="cursor-pointer text-ink-2">Báo cáo ảnh hưởng</summary>
              <div className="mt-2">
                <Markdown text={c.report} doc />
              </div>
            </details>
          )}
          {c.mine && c.items.some((i) => i.kind === 'doc' && i.state === 'todo') && (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-accent/40 bg-accent-soft px-3 py-2 text-[12.5px]">
              <span className="min-w-0 flex-1">
                {c.items.filter((i) => i.kind === 'doc' && i.state === 'todo').length} mục sửa tài liệu chưa áp dụng — tài liệu chỉ đổi khi áp dụng. Áp tất cả: mỗi tài liệu một lượt agent sửa đúng các phần đó (phần đã đổi sẽ cần duyệt lại).
              </span>
              <button
                type="button"
                className={BTN_PRI}
                disabled={busy}
                onClick={() =>
                  start(async () => {
                    const r = await applyAllDocItemsAction(featureId, c.base)
                    setMsg(r.message)
                    await reload()
                  })
                }
              >
                Áp dụng tất cả mục tài liệu
              </button>
            </div>
          )}
          {c.items.map((it) => (
            <div key={it.n} className={'flex flex-wrap items-start gap-2 border-t border-line pt-2 text-[12.5px] ' + (it.state !== 'todo' ? 'opacity-60' : '')}>
              <span className={'mt-0.5 rounded px-1.5 py-[1px] text-[11px] font-semibold ' + (it.kind === 'doc' ? 'bg-blue-soft text-blue-ink' : it.kind === 'update' ? 'bg-warn-soft text-warn' : 'bg-accent-soft text-accent-ink')}>{KIND[it.kind]}</span>
              <div className="min-w-0 flex-1">
                <div className="font-medium">
                  {it.state === 'done' ? '✓ ' : it.state === 'skipped' ? '⤼ ' : ''}
                  {it.title}
                </div>
                <div className="text-[12px] text-ink-3">
                  {[it.kind === 'doc' ? `${DOC[it.doc]}${it.repo ? ` ${it.repo}` : ''}${it.part ? ` — phần «${it.part}»` : ''}` : '', it.task ? `task ${it.task}` : '', it.kind === 'task' && it.repo ? it.repo : ''].filter(Boolean).join(' · ')}
                </div>
                <div className="whitespace-pre-wrap text-ink-2">{it.note}</div>
                {it.state === 'skipped' && it.why && <div className="text-[12px] text-ink-3">Bỏ qua: {it.why}</div>}
                {skip?.n === it.n && (
                  <div className="mt-1.5 flex gap-2">
                    <input value={skip.why} onChange={(e) => setSkip({ n: it.n, why: e.target.value })} placeholder="Lý do bỏ qua" className={INPUT + ' flex-1 text-[12.5px]'} autoFocus />
                    <button
                      type="button"
                      className={BTN}
                      disabled={busy || skip.why.trim().length < 3}
                      onClick={() =>
                        start(async () => {
                          const r = await setChangeItemAction(featureId, c.base, it.n, 'skipped', skip.why)
                          setMsg(r.message)
                          setSkip(null)
                          await reload()
                        })
                      }
                    >
                      Bỏ qua
                    </button>
                  </div>
                )}
              </div>
              {c.mine && (
                <div className="flex gap-1.5">
                  {it.state === 'todo' ? (
                    <>
                      <button
                        type="button"
                        className={BTN_PRI}
                        disabled={busy}
                        title={it.kind === 'doc' ? 'Gửi cho agent của tài liệu như góp ý ở đúng phần (kèm mã CR)' : it.kind === 'update' ? 'Gửi vào chat của task' : 'Mở form task đã điền sẵn'}
                        onClick={() =>
                          start(async () => {
                            const r = await applyChangeItemAction(featureId, c.base, it.n)
                            setMsg(r.message)
                            await reload()
                            if (r.href && (it.kind === 'task' || r.ok)) router.push(r.href)
                          })
                        }
                      >
                        {it.kind === 'doc' ? 'Sửa phần này' : it.kind === 'update' ? 'Nhắn cho task' : 'Tạo task'}
                      </button>
                      <button type="button" className={BTN_GHOST} disabled={busy} title="Đã làm ở chỗ khác" onClick={() => start(async () => { const r = await setChangeItemAction(featureId, c.base, it.n, 'done'); setMsg(r.message); await reload() })}>
                        Đã làm
                      </button>
                      <button type="button" className={BTN_GHOST} disabled={busy} onClick={() => setSkip({ n: it.n, why: '' })}>
                        Bỏ qua…
                      </button>
                    </>
                  ) : (
                    <button type="button" className={BTN_GHOST} disabled={busy} onClick={() => start(async () => { await setChangeItemAction(featureId, c.base, it.n, 'todo'); await reload() })}>
                      Mở lại
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}
          {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
        </div>
      )}
    </div>
  )
}

/** One change request, where its scan's result is shown (the scan task's page): the items to apply, right there. */
export function ChangeRequestItems({ featureId, taskId }: { featureId: number; taskId: number }) {
  const [c, setC] = useState<ChangeView | null>(null)
  const load = useCallback(async () => {
    const r = await changeRequestsAction(featureId)
    setC(r.changes?.find((x) => x.scan?.id === taskId) ?? null)
  }, [featureId, taskId])
  useEffect(() => {
    void load()
  }, [load])
  if (!c) return null
  return <ChangeCard featureId={featureId} c={c} reload={load} defaultOpen />
}

const EV = {
  change: { icon: '⚑', label: 'Thay đổi yêu cầu' },
  decision: { icon: '✔', label: 'Quyết định' },
  version: { icon: '⟲', label: 'Phiên bản tài liệu' },
  ref: { icon: '📎', label: 'Tài liệu bổ sung' },
  approve: { icon: '✓', label: 'Duyệt' },
  skip: { icon: '⤼', label: 'Bỏ qua bước' },
  publish: { icon: '↑', label: 'Confluence' },
  commit: { icon: '●', label: 'Git' },
} as const

/** The work's timeline: change requests, decisions, document versions (old text readable), approvals, publishes, commits. */
export function HistoryPanel({ featureId }: { featureId: number }) {
  const [events, setEvents] = useState<HistoryEvent[] | null>(null)
  const [kind, setKind] = useState<'all' | HistoryEvent['kind']>('all')
  const [view, setView] = useState<{ rel: string; title: string; text: string } | null>(null)
  const [msg, setMsg] = useState('')
  useEffect(() => {
    void historyAction(featureId).then((r) => (r.events ? setEvents(r.events) : setMsg(r.message)))
  }, [featureId])
  const shown = (events ?? []).filter((e) => kind === 'all' || e.kind === kind)
  const kinds = [...new Set((events ?? []).map((e) => e.kind))]
  return (
    <section aria-labelledby="hist-h" className={CARD + ' flex flex-col gap-3'}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="hist-h" className="text-[15px] font-semibold">
          Lịch sử
        </h2>
        <div className="ml-auto flex flex-wrap gap-1.5">
          {(['all', ...kinds] as const).map((k) => (
            <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)} className={'h-[26px] rounded-full border px-2.5 text-[12px] ' + (kind === k ? 'border-accent text-accent-ink' : 'border-line text-ink-3')}>
              {k === 'all' ? 'Tất cả' : EV[k].label}
            </button>
          ))}
        </div>
      </div>
      {events === null ? (
        <span className="text-[12.5px] text-ink-3">{msg || 'Đang đọc…'}</span>
      ) : !shown.length ? (
        <span className="text-[12.5px] text-ink-3">Chưa có gì.</span>
      ) : (
        <ol className="flex flex-col">
          {shown.map((e, i) => (
            <li key={i} className="flex gap-3 border-l border-line py-1.5 pl-3 text-[12.5px]">
              <span className="w-[112px] shrink-0 text-[11.5px] text-ink-3">{new Date(e.at).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
              <span className="w-4 shrink-0 text-center" title={EV[e.kind].label} aria-hidden>
                {EV[e.kind].icon}
              </span>
              <div className="min-w-0 flex-1">
                <span className="font-medium">{e.title}</span> <span className="text-ink-3">· {e.who}</span>
                {e.detail && <div className="text-ink-2">{e.detail}</div>}
              </div>
              {e.rel && (
                <button
                  type="button"
                  className={BTN_GHOST + ' text-[12px]'}
                  onClick={() => void historyFileAction(featureId, e.rel!).then((r) => (r.text ? setView({ rel: e.rel!, title: e.title, text: r.text }) : setMsg(r.message)))}
                >
                  Xem
                </button>
              )}
              {e.href && (
                <a href={e.href} target={e.href.startsWith('http') ? '_blank' : undefined} rel="noreferrer" className={BTN_GHOST + ' text-[12px]'}>
                  Mở
                </a>
              )}
            </li>
          ))}
        </ol>
      )}
      {view && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4" onMouseDown={(ev) => ev.target === ev.currentTarget && setView(null)}>
          <div role="dialog" aria-modal="true" aria-label={view.title} className="flex max-h-[88vh] w-full max-w-[860px] flex-col gap-2 overflow-y-auto rounded-[12px] border border-line-strong bg-surface p-5 shadow-2xl">
            <div className="flex items-center gap-2">
              <h3 className="text-[14px] font-semibold">{view.title}</h3>
              <span className="font-mono text-[11.5px] text-ink-3">{view.rel}</span>
              <button type="button" className={BTN + ' ml-auto'} onClick={() => setView(null)}>
                Đóng
              </button>
            </div>
            <Markdown text={view.text} doc />
          </div>
        </div>
      )}
    </section>
  )
}
