'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useRef, useState, useTransition } from 'react'

import type { ChangeAttachment } from '@/lib/modules/coding/changes'
import { REF_ACCEPT, REF_FORMATS } from '@/lib/modules/coding/model'

import { BACK_BTN, BTN, BTN_GHOST, BTN_PRI, CARD, CopyButton, INPUT, Markdown } from '../../code-review/ui'
import { ConfirmDialog } from '../confirm'
import { Help } from '../help'
import { type ChangeView, type HistoryEvent, type TakeOverDoc, takeOverAndApplyAction, setChangeAutoAction, undoChangeAction, dedupeChangesAction, setChangeItemAction, threadAction, updateChangeItemsAction, applyAllDocItemsAction, changeLinkAction, changeRequestsAction, createChangeAction, historyAction, historyFileAction } from '../actions'

const KIND = { doc: 'Sửa tài liệu', update: 'Sửa code đã làm', task: 'Việc code mới' } as const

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

/** Open requests that ask for the same things: one button has an agent merge them. */
function OverlapBar({ featureId, ids, onDone }: { featureId: number; ids: string[]; onDone: () => Promise<void> }) {
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-warn/40 bg-warn-soft px-3 py-2 text-[12.5px]">
      <span className="min-w-0 flex-1">{ids.join(', ')} cùng sửa một số chỗ. Gộp trước khi áp dụng để không sửa hai lần.</span>
      <button
        type="button"
        className={BTN_PRI}
        disabled={busy}
        onClick={() =>
          start(async () => {
            const r = await dedupeChangesAction(featureId)
            setMsg(r.message)
            await onDone()
          })
        }
      >
        {busy ? 'Đang gửi…' : 'Bỏ phần trùng'}
      </button>
      <Help text="Agent của CR trùng nhiều nhất đối chiếu các CR này (một lượt, tốn phí): gộp mục trùng về CR đó, đánh dấu bỏ mục cũ (mở lại được). Chỗ hai CR trái nhau thì agent hỏi bạn. Chưa sửa tài liệu nào." />
      {msg && <span className="basis-full text-ink-2">{msg}</span>}
    </div>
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
        Yêu cầu đổi sau khi đã phân tích, đang code hay đã code xong: ghi lại thành CR (lưu trong thư mục <span className="font-mono">changes/</span> trên Drive, cả team thấy) → agent chỉ đọc tìm mọi chỗ phải sửa theo → bạn áp từng mục (hoặc tất cả mục tài liệu một lần). Tài liệu chỉ đổi khi áp dụng, và được sửa thẳng theo yêu cầu mới (không ghi lại quyết định cũ hay ngày đổi — lịch sử nằm ở đây và ở màn Lịch sử).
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
      {(() => {
        const ids = (list ?? []).filter((c) => c.overlap.length).map((c) => c.id)
        return ids.length > 1 && list?.some((c) => c.mine && c.overlap.length) ? <OverlapBar featureId={f.id} ids={ids} onDone={load} /> : null
      })()}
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
    if (c?.status !== 'scanning' && c?.scan?.state !== 'running') return
    const t = setInterval(() => void load(), 5000)
    return () => clearInterval(t)
  }, [c?.status, c?.scan?.state, load])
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
  const [stopsCode, setStopsCode] = useState(true)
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
        <span className="text-ink-3">hoặc kéo thả vào đây · {REF_FORMATS} (≤ 25 MB) — lưu vào docs/refs/</span>
        <input ref={fileInput} type="file" multiple accept={REF_ACCEPT} className="hidden" onChange={(e) => { addFiles(e.target.files); e.target.value = '' }} />
        {files.map((x) => (
          <span key={x.name + x.size} className="flex items-center gap-1 rounded-full bg-surface-2 px-2 py-[2px] text-[12px]">
            {x.name}
            <button type="button" aria-label={`Bỏ ${x.name}`} className="text-ink-3 hover:text-crit" onClick={() => setFiles((cur) => cur.filter((c) => c !== x))}>
              ×
            </button>
          </span>
        ))}
      </div>
      <label className="flex items-center gap-2 text-[12.5px]">
        <input type="checkbox" checked={stopsCode} onChange={(e) => setStopsCode(e.target.checked)} />
        Dừng code tới khi tài liệu sửa xong
        <Help align="left" text="Bật khi thay đổi ảnh hưởng hướng làm: mọi agent code của việc này dừng, tự chạy tiếp khi tài liệu review sạch và bạn duyệt hết. Bỏ chọn khi thay đổi nhỏ, code vẫn làm tiếp được." />
      </label>
      <div className="flex items-center gap-2">
        <button
          type="button"
          className={BTN_PRI}
          disabled={busy || text.trim().length < 10}
          onClick={() =>
            start(async () => {
              const atts = await attach()
              if (typeof atts === 'string') return setMsg(atts)
              const r = await createChangeAction(featureId, title, text, atts, stopsCode)
              setMsg(r.message)
              if (r.ok) onCreated(r.base ?? '')
            })
          }
        >
          {busy ? 'Đang ghi…' : 'Ghi thay đổi & phân tích ảnh hưởng'}
        </button>
        <Help align="left" text="Lưu CR mới vào thư mục changes/ trên Drive (cả team thấy), file đính kèm vào docs/refs/, rồi chạy agent (tốn phí) chỉ đọc tìm mọi chỗ phải sửa theo. Tài liệu chưa đổi cho tới khi bạn áp dụng." />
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

const THREAD = {
  draft: { label: 'Nháp — chưa gửi', cls: 'bg-surface-2 text-ink-2' },
  sent: { label: 'Đã gửi — chờ phản hồi', cls: 'bg-accent-soft text-accent-ink' },
  answered: { label: 'Đã phản hồi', cls: 'bg-warn-soft text-warn' },
  agreed: { label: '✓ Đã chốt', cls: 'bg-good-soft text-good' },
} as const

/**
 * The talk with other teams (web, desktop, BE, PO…) about the change, one
 * thread per topic: what went out, what came back, notes — a history to
 * follow — until every thread is agreed; then the agreements go into the
 * items in one go.
 */
function TeamThreads({ featureId, c, reload }: { featureId: number; c: ChangeView; reload: () => Promise<void> }) {
  const threads = c.threads ?? []
  const [adding, setAdding] = useState(false)
  const [to, setTo] = useState('')
  const [topic, setTopic] = useState('')
  const [text, setText] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const run = (input: Parameters<typeof threadAction>[2], after?: () => void) =>
    start(async () => {
      const r = await threadAction(featureId, c.base, input)
      setMsg(r.message)
      if (r.ok) after?.()
      await reload()
    })
  const open = threads.filter((t) => t.status !== 'agreed').length
  /** The change's agent is at work (reading answers, updating items). */
  const reading = c.scan?.state === 'running' || c.status === 'scanning'
  /** Every talk agreed and the items already carry exactly these outcomes: nothing to fold in. */
  const agreedKey = threads
    .filter((t) => t.status === 'agreed')
    .map((t) => `${t.id}:${t.outcome}`)
    .join('\n')
  const synced = open === 0 && Boolean(c.syncedOutcomes) && agreedKey === c.syncedOutcomes
  /** Threads whose latest answer from the team the agent has not read yet. */
  const fresh = threads.filter((t) => {
    const from = t.messages.map((m) => m.from)
    return t.status !== 'agreed' && from.lastIndexOf('team') > from.lastIndexOf('agent')
  }).length
  return (
    // Stands out while something is still waiting on another team; calm once everything is agreed.
    <section
      aria-labelledby={`thr-${c.base}`}
      className={
        'flex flex-col gap-2 rounded-[10px] border-2 px-3.5 py-3 ' +
        (!threads.length ? 'border-line bg-surface' : open ? 'border-blue-ink/50 bg-blue-soft/60 shadow-sm' : 'border-good/40 bg-good-soft/60')
      }
    >
      <div className="flex flex-wrap items-center gap-2">
        <span aria-hidden className="text-[16px]">
          💬
        </span>
        <h3 id={`thr-${c.base}`} className={'text-[14.5px] font-semibold ' + (threads.length && open ? 'text-blue-ink' : '')}>
          Trao đổi với các team
        </h3>
        {reading && <span className="rounded-full bg-blue-ink px-2 py-[1px] text-[11.5px] font-semibold text-surface">Agent đang đọc…</span>}
        {threads.length > 0 && (
          <span className={'rounded-full px-2 py-[1px] text-[11.5px] font-semibold ' + (open ? 'bg-blue-ink text-surface' : 'bg-good text-surface')}>
            {open ? `${open} chưa chốt` : `Đã chốt ${threads.length}/${threads.length}`}
          </span>
        )}
        <span className="text-[12px] text-ink-3">{threads.length ? `${threads.length - open}/${threads.length} đã chốt` : 'Web / Desktop / BE / PO… — mỗi chủ đề một cuộc trao đổi'}</span>
        {c.mine && !adding && (
          <button type="button" className={BTN_GHOST + ' ml-auto text-[12px]'} onClick={() => setAdding(true)}>
            + Chủ đề mới
          </button>
        )}
      </div>
      {c.mine && threads.length > 0 && (
        <label className="flex items-start gap-2 text-[12px] text-ink-2">
          <input
            type="checkbox"
            className="mt-[3px]"
            checked={c.auto !== false}
            disabled={busy}
            onChange={(e) =>
              start(async () => {
                await setChangeAutoAction(featureId, c.base, e.target.checked)
                await reload()
              })
            }
          />
          <span>
            <b>Tự động:</b> agent quét phản hồi xong, cuộc nào không còn vấn đề thì tự chốt (kèm kết luận, mở lại được); khi mọi cuộc đã chốt thì tự cập nhật danh sách mục và áp dụng vào tài liệu (hoàn tác được). Cuộc còn vấn đề thì agent soạn tin hỏi tiếp để bạn gửi.
          </span>
        </label>
      )}
      {!threads.length && !adding && <p className="text-[12px] text-ink-3">Chưa có. Nhờ agent (khung chat) soạn tin cho team khác — tin soạn ra thành một cuộc trao đổi ở đây; hoặc tự thêm chủ đề.</p>}
      {adding && (
        <div className="flex flex-col gap-1.5 rounded-md bg-surface-2 px-2.5 py-2">
          <div className="flex gap-2">
            <input value={to} onChange={(e) => setTo(e.target.value)} placeholder="Gửi ai: Web, BE, PO…" className={INPUT + ' w-[140px] text-[12.5px]'} aria-label="Gửi ai" />
            <input value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="Chủ đề" className={INPUT + ' flex-1 text-[12.5px]'} aria-label="Chủ đề" />
          </div>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} placeholder="Tin đã / sẽ gửi" className={INPUT + ' text-[12.5px]'} aria-label="Nội dung" />
          <div className="flex gap-2">
            <button type="button" className={BTN_PRI} disabled={busy || !to.trim() || !text.trim()} onClick={() => run({ op: 'new', to, topic, text }, () => { setAdding(false); setTo(''); setTopic(''); setText('') })}>
              Thêm
            </button>
            <Help align="left" text="Tạo cuộc trao đổi mới (trạng thái Nháp) trong CR trên Drive với tin bạn ghi. App không gửi tin đi đâu — bạn tự gửi cho team rồi bấm «Đã gửi»." />
            <button type="button" className={BTN_GHOST} onClick={() => setAdding(false)}>
              Huỷ
            </button>
          </div>
        </div>
      )}
      {c.mine && reading && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-blue-ink/50 bg-blue-soft px-3 py-2 text-[12.5px]">
          <span className="size-2.5 animate-pulse rounded-full bg-blue-ink" aria-hidden />
          <span className="min-w-0 flex-1 font-medium text-blue-ink">
            Agent đang đọc phản hồi{c.auto !== false ? ' — cuộc nào ổn sẽ tự chốt' : ''}… (thường vài phút, màn này tự cập nhật)
          </span>
          {c.scan && (
            <Link href={`/m/coding/t/${c.scan.id}`} className={BTN}>
              Xem agent đang làm →
            </Link>
          )}
        </div>
      )}
      {c.mine && !reading && fresh > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-blue-ink/40 bg-surface px-3 py-2 text-[12.5px]">
          <span className="min-w-0 flex-1">
            <b>{fresh} phản hồi mới</b> chưa cho agent đọc. Dán xong hết thì bấm — agent đọc tất cả trong một lượt, nhận xét vào từng cuộc trao đổi (đủ chốt chưa, đề xuất câu kết luận, cần hỏi tiếp gì).
          </span>
          <button type="button" className={BTN_PRI} disabled={busy} onClick={() => run({ op: 'scan' })}>
            {busy ? 'Đang gửi cho agent…' : `Cho agent quét phản hồi (${fresh})`}
          </button>
          <Help text="Gửi mọi phản hồi mới chưa đọc cho agent của CR trong một lượt (tốn phí): nhận xét từng cuộc trao đổi, đề xuất kết luận hoặc soạn tin hỏi tiếp. Không đổi danh sách mục." />
        </div>
      )}
      {threads.map((t) => (
        <Thread key={t.id} t={t} mine={c.mine} busy={busy} run={run} reading={c.scan?.state === 'running' && ['team', 'note'].includes(t.messages[t.messages.length - 1]?.from ?? '')} />
      ))}
      {c.mine && c.scan && threads.length > 0 && synced && (
        <div className="flex flex-wrap items-center gap-2 rounded-md bg-good-soft px-3 py-2 text-[12.5px] text-good">
          ✓ Các bên đã chốt hết, danh sách mục đã cập nhật theo các kết luận. Mở lại / chốt lại một cuộc trao đổi thì cập nhật lại được.
        </div>
      )}
      {c.mine && c.scan && threads.length > 0 && !synced && !reading && (
        <div className={'flex flex-wrap items-center gap-2 rounded-md px-3 py-2 text-[12.5px] ' + (open ? 'bg-surface-2' : 'bg-good-soft')}>
          <span className="min-w-0 flex-1">{open ? `Còn ${open} cuộc trao đổi chưa chốt — chốt hết rồi cập nhật danh sách mục (hoặc cập nhật luôn, phần chưa chốt giữ là câu hỏi mở).` : 'Các bên đã chốt hết.'}</span>
          <button
            type="button"
            className={open ? BTN : BTN_PRI}
            disabled={busy || c.status === 'scanning'}
            onClick={() =>
              start(async () => {
                const r = await updateChangeItemsAction(featureId, c.base)
                setMsg(r.message)
                await reload()
              })
            }
          >
            {open ? 'Cập nhật danh sách mục theo trao đổi' : 'Các bên đã chốt hết — cập nhật danh sách mục'}
          </button>
          <Help text="Chạy agent của CR (một lượt, tốn phí) cập nhật danh sách mục theo các kết luận đã chốt, cuộc chưa chốt giữ là câu hỏi mở; kết luận được ghi vào file quyết định. Chưa sửa tài liệu — áp dụng là bước sau." />
        </div>
      )}
      {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
    </section>
  )
}

function Thread({ t, mine, busy, run, reading }: { t: NonNullable<ChangeView['threads']>[number]; mine: boolean; busy: boolean; run: (input: Parameters<typeof threadAction>[2], after?: () => void) => void; reading?: boolean }) {
  const [open, setOpen] = useState(t.status !== 'agreed')
  const [mode, setMode] = useState<'reply' | 'note' | 'agree' | 'ask' | null>(null)
  const [text, setText] = useState('')
  const lastMine = [...t.messages].reverse().find((m) => m.from === 'me')
  const st = THREAD[t.status]
  const done = () => {
    setMode(null)
    setText('')
  }
  return (
    <div className={'flex flex-col gap-1.5 rounded-md border bg-surface px-2.5 py-2 ' + (t.status === 'answered' ? 'border-warn/50' : t.status === 'draft' ? 'border-line-strong' : 'border-line')}>
      <button type="button" className="flex items-center gap-2 text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="text-ink-3">{open ? '▾' : '▸'}</span>
        <span className="font-mono text-[11.5px] text-ink-3">{t.id}</span>
        <span className="rounded bg-blue-soft px-1.5 py-[1px] text-[11px] font-semibold text-blue-ink">{t.to}</span>
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{t.topic}</span>
        <span className={'rounded px-1.5 py-[1px] text-[11px] font-semibold ' + st.cls}>{st.label}</span>
      </button>
      {!open && t.outcome && <div className="pl-6 text-[12px] text-good">Chốt{t.byAgent ? ' (agent)' : ''}: {t.outcome}</div>}
      {open && (
        <div className="flex flex-col gap-1.5 pl-6">
          {t.messages.map((m, i) => (
            <div key={i} className={'flex flex-col gap-0.5 rounded-[10px] px-3 py-2 text-[12.5px] ' + (m.from === 'me' ? 'mr-10 bg-accent-soft' : m.from === 'team' ? 'ml-10 bg-surface-2' : m.from === 'agent' ? 'border border-blue-ink/30 bg-blue-soft' : 'border border-dashed border-line text-ink-2')}>
              <div className="flex items-center gap-2 text-[11px] text-ink-3">
                <span className="font-semibold">{m.from === 'me' ? `Mình → ${t.to}${m.agent ? ' (agent soạn)' : ''}` : m.from === 'team' ? `${t.to} trả lời` : m.from === 'agent' ? 'Agent nhận xét' : 'Ghi chú'}</span>
                <span>{new Date(m.at).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
                {m.from === 'me' && <CopyButton text={m.text} label="Copy" className="ml-auto" />}
              </div>
              {m.from === 'agent' ? <Markdown text={m.text} /> : <div className="whitespace-pre-wrap">{m.text}</div>}
            </div>
          ))}
          {reading && <div className="rounded-[10px] border border-dashed border-blue-ink/40 px-3 py-2 text-[12.5px] italic text-blue-ink">Agent đang đọc phản hồi…</div>}
          {t.outcome && (
            <div className="rounded-md bg-good-soft px-3 py-1.5 text-[12.5px] text-good">
              Đã chốt{t.byAgent ? ' (agent chốt — xem lại, sai thì “Mở lại”)' : ''}: {t.outcome}
            </div>
          )}
          {mine && (
            <>
              <div className="flex flex-wrap gap-1.5">
                {t.status === 'draft' && lastMine && (
                  <button type="button" className={BTN_PRI} disabled={busy} onClick={() => run({ op: 'sent', thread: t.id })}>
                    Đã gửi
                  </button>
                )}
                {t.status === 'draft' && lastMine && (
                  <Help align="left" text="Đánh dấu tin nháp đã được bạn gửi cho team (chỉ đổi trạng thái trong CR, app không gửi gì)." />
                )}
                {t.status !== 'agreed' && (
                  <>
                    <button type="button" className={mode === 'reply' ? BTN_PRI : BTN} onClick={() => setMode(mode === 'reply' ? null : 'reply')}>
                      Dán phản hồi của {t.to}
                    </button>
                    <button type="button" className={mode === 'ask' ? BTN_PRI : BTN} title="Agent đọc lại cả cuộc trao đổi (vd phản hồi đã dán trước đây): nghĩa là gì, đủ chốt chưa; cần hỏi tiếp thì soạn tin vào đây" onClick={() => setMode(mode === 'ask' ? null : 'ask')}>
                      {t.status === 'answered' ? 'Cho agent quét lại phản hồi' : 'Hỏi agent'}
                    </button>
                    <button type="button" className={mode === 'agree' ? BTN_PRI : BTN} onClick={() => setMode(mode === 'agree' ? null : 'agree')}>
                      Chốt…
                    </button>
                  </>
                )}
                <button type="button" className={BTN_GHOST} onClick={() => setMode(mode === 'note' ? null : 'note')}>
                  Ghi chú
                </button>
                {t.status === 'agreed' && (
                  <button type="button" className={BTN_GHOST} disabled={busy} onClick={() => run({ op: 'reopen', thread: t.id })}>
                    Mở lại
                  </button>
                )}
                {t.status === 'agreed' && <Help align="left" text="Bỏ kết luận đã chốt, cuộc trao đổi quay lại chờ / đã phản hồi để trao đổi tiếp. Danh sách mục không tự đổi — chốt lại rồi cập nhật lại." />}
              </div>
              {mode && (
                <div className="flex flex-col gap-1.5">
                  <textarea
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    rows={mode === 'agree' ? 2 : 3}
                    autoFocus
                    className={INPUT + ' text-[12.5px]'}
                    placeholder={mode === 'reply' ? `Dán nguyên câu trả lời của ${t.to}` : mode === 'agree' ? 'Kết luận đã chốt, vd: BE nhận 2 key mới, mảng cũ vẫn reject giá trị mới; deploy trước 12/12' : mode === 'ask' ? 'Hỏi agent (trống = "phản hồi này nghĩa là gì, đủ chốt chưa, cần hỏi tiếp gì")' : 'Ghi chú của mình'}
                  />
                  <div className="flex gap-2">
                    <button
                      type="button"
                      className={BTN_PRI}
                      disabled={busy || (mode !== 'ask' && !text.trim())}
                      onClick={() =>
                        run(mode === 'agree' ? { op: 'agree', thread: t.id, outcome: text } : mode === 'ask' ? { op: 'ask', thread: t.id, text } : { op: mode, thread: t.id, text }, done)
                      }
                    >
                      {mode === 'reply' ? 'Lưu phản hồi' : mode === 'agree' ? 'Chốt' : mode === 'ask' ? 'Gửi cho agent' : 'Lưu'}
                    </button>
                    <Help
                      align="left"
                      text={
                        mode === 'reply'
                          ? 'Lưu nguyên văn phản hồi của team vào cuộc trao đổi (trạng thái Đã phản hồi), chưa chạy agent. Dán xong hết thì bấm «Cho agent quét phản hồi».'
                          : mode === 'agree'
                            ? 'Chốt cuộc trao đổi với kết luận này (lưu trong CR, mở lại được). Chốt hết thì cập nhật danh sách mục theo các kết luận.'
                            : mode === 'ask'
                              ? 'Gửi cả cuộc trao đổi cho agent của CR (một lượt, tốn phí): phản hồi nghĩa là gì, đủ chốt chưa; cần hỏi tiếp thì agent soạn tin vào đây.'
                              : 'Thêm ghi chú của bạn vào cuộc trao đổi (lưu trong CR, không gửi ai, không chạy agent).'
                      }
                    />
                    <button type="button" className={BTN_GHOST} onClick={done}>
                      Huỷ
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}

function ChangeCard({ featureId, c, reload, defaultOpen, detail }: { featureId: number; c: ChangeView; reload: () => Promise<void>; defaultOpen?: boolean; detail?: boolean }) {
  const [open, setOpen] = useState(defaultOpen || c.items.some((i) => i.state === 'todo') || c.status === 'scanning')
  const [msg, setMsg] = useState('')
  /** The last action failed: its message shows in red, right under the buttons. */
  const [bad, setBad] = useState(false)
  /** Documents the last apply could not reach because a teammate writes them: «take over and apply» for each. */
  const [takeOver, setTakeOver] = useState<TakeOverDoc[]>([])
  const [takeAsk, setTakeAsk] = useState<TakeOverDoc | null>(null)
  const [undoAsk, setUndoAsk] = useState(false)
  const [busy, start] = useTransition()
  const done = c.items.filter((i) => i.state !== 'todo').length
  /** Talks with other teams not agreed yet: document items wait for them. */
  const waiting = (c.threads ?? []).filter((t) => t.status !== 'agreed').length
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
          <TeamThreads featureId={featureId} c={c} reload={reload} />
          {c.mine && c.overlap.length > 0 && <OverlapBar featureId={featureId} ids={[c.id, ...c.overlap]} onDone={reload} />}
          {c.mine && c.items.some((i) => i.state === 'todo') && (
            <div className={'flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-[12.5px] ' + (waiting ? 'border-line bg-surface-2' : 'border-accent/40 bg-accent-soft')}>
              <span className="min-w-0 flex-1">
                {waiting
                  ? `Còn ${waiting} cuộc trao đổi với team chưa chốt — chốt xong${c.auto !== false ? ', app tự áp dụng' : ' thì áp dụng'}.`
                  : `${c.items.filter((i) => i.state === 'todo' && !i.waitDocs).length} mục chờ áp dụng. Áp dụng: sửa tài liệu → agent sửa đúng các phần; việc code mới → để bước Chia task Jira; sửa code đã làm → gửi cho task đó.${c.auto !== false ? ' (Chế độ tự động: app tự làm khi các bên đã chốt.)' : ''} Lỡ tay thì hoàn tác được.`}
              </span>
              <button
                type="button"
                className={BTN_PRI}
                disabled={busy || waiting > 0}
                onClick={() =>
                  start(async () => {
                    setMsg('')
                    const r = await applyAllDocItemsAction(featureId, c.base)
                    setTakeOver(r.takeOver ?? [])
                    setBad(!r.ok)
                    setMsg(r.message || (r.ok ? 'Đã áp dụng.' : 'Không áp dụng được.'))
                    await reload()
                  })
                }
              >
                {busy ? 'Đang áp dụng…' : 'Áp dụng thay đổi'}
              </button>
              <Help text="Áp mọi mục chờ: mục tài liệu gửi cho agent của từng tài liệu sửa đúng các phần (mỗi tài liệu một lượt, tốn phí; bản trước được lưu để hoàn tác); sửa code đã làm gửi cho task đó; việc code mới để bước Chia task Jira." />
            </div>
          )}
          {c.mine && c.undo.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-line px-3 py-2 text-[12.5px]">
              <span className="min-w-0 flex-1 text-ink-2">
                Đã sửa theo {c.id}: {c.undo.map((x) => x.replace(/^docs\//, '')).join(', ')}. Hoàn tác = trả các tài liệu này về như trước {c.id} (bản hiện tại vẫn lưu trong Lịch sử); góp ý khác làm sau đó trên các tài liệu này cũng mất.
              </span>
              <button type="button" className={BTN} disabled={busy} onClick={() => setUndoAsk(true)}>
                Hoàn tác trên tài liệu…
              </button>
              <Help text="Hỏi xác nhận rồi trả các tài liệu CR đã sửa về bản ngay trước khi áp dụng (bản hiện tại lưu vào docs/history/); các mục tài liệu chuyển lại chưa làm. Chỉnh sửa khác sau đó trên các tài liệu này cũng mất." />
            </div>
          )}
          {undoAsk && (
            <ConfirmDialog
              title={`Hoàn tác ${c.id} trên tài liệu`}
              rows={[
                { label: 'Tài liệu', value: c.undo.join('\n'), mono: true },
                { label: 'Trả về', value: `bản ngay trước khi áp dụng ${c.id}` },
              ]}
              notes={['Bản hiện tại của mỗi tài liệu được lưu vào docs/history/ (xem ở màn Lịch sử). Góp ý của CR này chưa chạy thì huỷ. Các mục tài liệu chuyển lại "chưa làm" — áp dụng lại được.']}
              warnings={['Mọi chỉnh sửa khác trên các tài liệu này sau khi áp dụng CR (góp ý theo phần, sửa theo review…) cũng mất.']}
              busy={busy}
              actions={[
                {
                  label: 'Hoàn tác',
                  primary: true,
                  onClick: () =>
                    start(async () => {
                      const r = await undoChangeAction(featureId, c.base)
                      setTakeOver([])
                      setBad(!r.ok)
                      setMsg(r.message)
                      setUndoAsk(false)
                      await reload()
                    }),
                },
              ]}
              onClose={() => setUndoAsk(false)}
            />
          )}
          {msg && (
            <div role="status" className={'flex flex-col gap-2 rounded-md border px-3 py-2 text-[12.5px] ' + (bad || takeOver.length ? 'border-crit/40 bg-crit-soft text-crit' : 'border-good/40 bg-good-soft text-good')}>
              <span>{msg}</span>
              {c.mine &&
                takeOver.map((d) => (
                  <span key={`${d.member}-${d.id}`} className="flex flex-wrap items-center gap-1.5">
                    <button type="button" className={BTN + ' !py-1 text-[12px] text-ink'} disabled={busy} onClick={() => setTakeAsk(d)}>
                      {d.member} vắng — nhận làm tiếp {d.name} và áp dụng {d.items} mục
                    </button>
                    <Help text={`Tạo trên máy này task viết ${d.name} (như «Nhận làm tiếp» ở khung Member khác đang làm), rồi gửi ngay các mục của ${c.id} cho agent của nó — agent chỉ sửa đúng các phần đó trên tài liệu hiện có, không viết lại. Từ đó tài liệu này do máy bạn viết: báo ${d.member} dừng agent của tài liệu này.`} />
                  </span>
                ))}
            </div>
          )}
          {takeAsk && (
            <ConfirmDialog
              title={`Nhận làm tiếp ${takeAsk.name} và áp dụng ${c.id}`}
              rows={[
                { label: 'Của', value: takeAsk.member },
                { label: 'Tài liệu', value: takeAsk.doc || takeAsk.name, mono: Boolean(takeAsk.doc) },
                { label: 'Áp dụng', value: `${takeAsk.items} mục của ${c.id}` },
              ]}
              notes={[
                `Máy này tạo task viết ${takeAsk.name}, kèm tóm tắt và trao đổi gần nhất của ${takeAsk.member}. Agent sửa đúng các phần mà ${c.id} nêu trên tài liệu hiện có trong thư mục chung (một lượt agent, tốn phí). Bản trước được lưu để hoàn tác.`,
              ]}
              warnings={[`Báo ${takeAsk.member} dừng agent của tài liệu này để hai máy không cùng sửa một file.`]}
              busy={busy}
              actions={[
                {
                  label: 'Nhận làm tiếp & áp dụng',
                  primary: true,
                  onClick: () =>
                    start(async () => {
                      const d = takeAsk
                      const r = await takeOverAndApplyAction(featureId, c.base, d.member, d.id)
                      setTakeAsk(null)
                      setTakeOver(r.takeOver ?? [])
                      setBad(!r.ok)
                      setMsg(r.message)
                      await reload()
                    }),
                },
              ]}
              onClose={() => setTakeAsk(null)}
            />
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
                {it.state === 'skipped' && it.why && <div className="text-[12px] text-ink-3">{it.mergedInto ? it.why : `Không cần: ${it.why}`}</div>}
                {it.state === 'done' && it.why && <div className="text-[12px] text-good">✓ {it.why}</div>}
                {it.state === 'todo' && it.waitDocs ? <div className="text-[12px] text-ink-2">⏳ {it.why}</div> : null}

              </div>
              {it.mergedInto && c.mine && c.status === 'ready' && (
                <button
                  type="button"
                  className={BTN_GHOST}
                  disabled={busy}
                  title="Mục này lại chờ áp dụng riêng ở CR này"
                  onClick={() =>
                    start(async () => {
                      const r = await setChangeItemAction(featureId, c.base, it.n, 'todo')
                      setBad(!r.ok)
                      setMsg(r.message)
                      await reload()
                    })
                  }
                >
                  Mở lại
                </button>
              )}
              <span className={'shrink-0 rounded px-1.5 py-[1px] text-[11px] font-semibold ' + (it.state === 'done' ? 'bg-good-soft text-good' : it.state === 'skipped' ? 'bg-surface-2 text-ink-3' : waiting ? 'bg-surface-2 text-ink-2' : 'bg-warn-soft text-warn')}>
                {it.state === 'done' ? 'Đã áp dụng' : it.state === 'skipped' ? (it.mergedInto ? 'Đã gộp / bỏ trùng' : 'Không làm') : waiting ? 'Chờ chốt trao đổi' : it.waitDocs ? 'Chờ duyệt tài liệu' : 'Chờ áp dụng'}
              </span>
            </div>
          ))}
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
  // Items being updated from the discussion: follow until the agent is done.
  useEffect(() => {
    if (c?.status !== 'scanning' && c?.scan?.state !== 'running') return
    const t = setInterval(() => void load(), 5000)
    return () => clearInterval(t)
  }, [c?.status, c?.scan?.state, load])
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
