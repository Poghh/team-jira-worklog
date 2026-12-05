'use client'

import Link from 'next/link'
import { useEffect, useMemo, useRef, useState } from 'react'

import {
  type BatchItem,
  type BatchSettings,
  type JiraCheck,
  type RowIssue,
  blankItem,
  composeSummary,
  indent,
  ordered,
  outdent,
  parseBatchMarkdown,
  removeItem,
  toCreate,
  validateBatch,
} from '@/lib/batch/model'
import type { Batch } from '@/lib/batch/store'

import { Working } from '../../spinner'
import { ParentPicker } from '../parent-picker'
import { PrefixPicker } from '../prefix-picker'
import {
  batchDoneAction,
  checkJiraAction,
  createBatchItemAction,
  deleteBatchAction,
  geminiReviewAction,
  geminiRewriteAction,
  geminiStructureAction,
  saveBatchAction,
} from './actions'

const CARD = 'rounded-[9px] border border-line bg-surface p-[17px]'
const BTN = 'rounded-md border border-line-strong bg-surface px-[9px] py-1 text-[12.5px] hover:bg-surface-2 disabled:opacity-60'
const BTN_PRI = 'rounded-md bg-accent px-3 py-1 text-[12.5px] font-medium text-white hover:bg-accent-2 disabled:opacity-60'
const BTN_AI = 'rounded-md bg-accent-soft px-[9px] py-1 text-[12.5px] font-medium text-accent-ink hover:brightness-95 disabled:opacity-60'
const INPUT = 'w-full rounded-md border border-line bg-ground px-[10px] py-[7px] text-[13px]'
const ICON = 'rounded px-1.5 py-0.5 text-[12px] text-ink-3 hover:bg-surface-2 hover:text-ink disabled:opacity-40'
const LABEL = 'mb-1 block text-xs font-medium text-ink-2'
const SECTION = 'mb-3 font-mono text-[10.5px] uppercase tracking-[0.09em] text-ink-3'

interface SavedBatch {
  id: number
  name: string
  total: number
  created: number
  updatedAt: number
}

type Note = { ok: boolean; text: string } | null

export function BatchComposer({
  batch,
  epics,
  sprints,
  currentSprintId,
  sprintPrefix,
  team,
  prefixLibrary,
  hasSubtaskType,
  saved,
}: {
  batch: Batch | null
  epics: Array<{ key: string; summary: string }>
  sprints: Array<{ id: number; name: string; current: boolean }>
  currentSprintId: number | null
  sprintPrefix: string | null
  team: { label: string | null; prefix: string | null }
  prefixLibrary: string[]
  hasSubtaskType: boolean
  saved: SavedBatch[]
}) {
  const [batchId, setBatchId] = useState<number | undefined>(batch?.id)
  const [name, setName] = useState(batch?.name ?? '')
  const [source, setSource] = useState(batch?.source ?? '')
  const [items, setItems] = useState<BatchItem[]>(batch?.items ?? [])
  const [settings, setSettings] = useState<BatchSettings>(() => {
    const defaults: BatchSettings = { epicKey: null, sprintId: currentSprintId, prefixes: sprintPrefix ? [sprintPrefix] : [], assignToMe: true }
    if (!batch) return defaults
    // A batch the Coding module drafted carries only its epic: this sprint and its prefix as for a new batch.
    const drafted = batch.source.startsWith('Chia task từ module Coding') && batch.settings.sprintId === null && !batch.settings.prefixes.length && !batch.items.some((i) => i.key)
    return drafted ? { ...defaults, epicKey: batch.settings.epicKey } : batch.settings
  })
  const [showSource, setShowSource] = useState(!batch?.items.length)
  const [general, setGeneral] = useState<string[]>([])
  const [check, setCheck] = useState<JiraCheck | null>(null)
  const [note, setNote] = useState<Note>(null)
  const [busy, setBusy] = useState<'' | 'structure' | 'review' | 'check' | 'create'>('')
  const [rewriting, setRewriting] = useState<string | null>(null)
  const [running, setRunning] = useState<string | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [editing, setEditing] = useState<Set<string>>(new Set())
  const [savedAt, setSavedAt] = useState<string>('')
  const stopRef = useRef(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const list = useMemo(() => ordered(items), [items])
  const created = list.some((i) => i.key)
  const { rows, global } = useMemo(() => validateBatch(list, settings, check), [list, settings, check])
  const pending = useMemo(() => toCreate(list), [list])
  const errors = global.filter((g) => g.level === 'error').length + [...rows.values()].flat().filter((r) => r.level === 'error').length
  const warns = [...rows.values()].flat().filter((r) => r.level === 'warn').length
  const tasks = list.filter((i) => i.parentId === null)
  const newTasks = pending.filter((i) => i.parentId === null).length
  const newSubs = pending.length - newTasks
  const pointSum = pending.reduce((s, i) => s + (i.parentId ? (i.points ?? 0) : 0), 0)
  const epic = epics.find((e) => e.key === settings.epicKey)
  const sprint = sprints.find((s) => s.id === settings.sprintId)

  // ---------------------------------------------------------------- saving

  const snapshot = useRef({ name, source, items, settings, batchId })
  snapshot.current = { name, source, items, settings, batchId }

  async function persist(): Promise<number | undefined> {
    const s = snapshot.current
    if (!s.items.length && !s.source.trim()) return s.batchId
    const r = await saveBatchAction({ id: s.batchId, name: s.name, source: s.source, items: s.items, settings: s.settings })
    if (!r.ok) {
      setNote({ ok: false, text: `Không lưu được nháp: ${r.message}` })
      return s.batchId
    }
    if (r.id !== s.batchId) {
      setBatchId(r.id)
      snapshot.current.batchId = r.id
      window.history.replaceState(null, '', `/new/batch?id=${r.id}`)
    }
    setSavedAt(new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }))
    return r.id
  }

  // Drafts keep themselves: closing the tab mid-review loses nothing.
  useEffect(() => {
    if (busy === 'create') return
    if (!items.length && !source.trim()) return
    const t = setTimeout(() => void persist(), 1200)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, source, items, settings, busy])

  // ---------------------------------------------------------------- input

  function replaceItems(next: BatchItem[], label: string) {
    if (created) {
      setNote({ ok: false, text: 'Lô này đã có issue tạo trên Jira — mở lô mới để đọc lại file khác.' })
      return false
    }
    setItems(next)
    setCheck(null)
    setGeneral([])
    setEditing(new Set())
    setConfirm(false)
    setShowSource(false)
    setNote({ ok: true, text: label })
    return true
  }

  function parse(md = source) {
    const r = parseBatchMarkdown(md)
    if (!r.items.length) {
      setNote({ ok: false, text: 'Không thấy cấu trúc task nào trong file — thử “✨ Gemini đọc & viết lại”.' })
      return
    }
    if (!name.trim() && r.name) setName(r.name)
    const t = r.items.filter((i) => i.parentId === null).length
    replaceItems(r.items, `Đọc thẳng từ file: ${t} Task · ${r.items.length - t} Subtask. Sai chỗ nào thì sửa ở dưới, hoặc nhờ Gemini đọc lại.`)
  }

  async function loadFile(file: File) {
    const text = await file.text()
    setSource(text)
    if (!name.trim()) setName(file.name.replace(/\.(md|markdown|txt)$/i, ''))
    if (!items.length) parse(text)
  }

  async function geminiStructure() {
    if (created) return replaceItems([], '')
    setBusy('structure')
    setNote(null)
    const r = await geminiStructureAction(source)
    setBusy('')
    if (!r.ok) return setNote({ ok: false, text: `${r.message} — bạn vẫn dùng được bản đọc thẳng từ file.` })
    const t = r.items.filter((i) => i.parentId === null).length
    // Every row is Gemini's wording; the line it came from shows under ✏️.
    if (replaceItems(r.items, `Gemini tách ${t} Task · ${r.items.length - t} Subtask${r.calls > 1 ? ` (${r.calls} lần gọi)` : ''} · ${r.model}`)) {
      setGeneral(r.notes)
    }
  }

  // ---------------------------------------------------------------- rows

  const patch = (id: string, p: Partial<BatchItem>) => setItems((xs) => xs.map((x) => (x.id === id ? { ...x, ...p } : x)))

  function toggle(it: BatchItem) {
    const on = !it.include
    // A task's subtasks follow it — creating them without their task cannot work.
    setItems((xs) => xs.map((x) => (x.id === it.id || (it.parentId === null && x.parentId === it.id && !x.key) ? { ...x, include: on } : x)))
  }

  async function rewrite(it: BatchItem) {
    setRewriting(it.id)
    const parent = it.parentId ? list.find((x) => x.id === it.parentId) : null
    const r = await geminiRewriteAction(it, parent ? parent.title || parent.existingKey : null)
    setRewriting(null)
    if (!r.ok) return setNote({ ok: false, text: r.message })
    patch(it.id, {
      title: r.title,
      description: r.description,
      dod: r.dod,
      // A point the file or the user set is kept; Gemini only fills a blank.
      points: it.parentId ? (it.points ?? r.points) : null,
      orig: it.orig ?? { title: it.title, description: it.description, dod: it.dod, points: it.points },
    })
  }

  function restore(it: BatchItem) {
    if (!it.orig) return
    patch(it.id, { ...it.orig, title: it.orig.title || it.title, orig: null })
  }

  const setEdit = (id: string, on: boolean) =>
    setEditing((s) => {
      const n = new Set(s)
      if (on) n.add(id)
      else n.delete(id)
      return n
    })

  function addTask() {
    const t = blankItem(null)
    setItems((xs) => [...ordered(xs), t])
    setEdit(t.id, true)
  }

  function addSub(taskId: string) {
    const s = blankItem(taskId)
    setItems((xs) => ordered([...xs, s]))
    setEdit(s.id, true)
  }

  async function review() {
    setBusy('review')
    const r = await geminiReviewAction(list)
    setBusy('')
    if (!r.ok) return setNote({ ok: false, text: r.message })
    setItems((xs) => xs.map((x) => ({ ...x, note: r.notes[x.id] ?? '' })))
    setGeneral(r.general)
    const n = Object.keys(r.notes).length
    setNote({ ok: true, text: n || r.general.length ? `Gemini góp ý ${n} dòng${r.general.length ? ' + ý chung' : ''} · ${r.model}` : `Gemini thấy lô ổn · ${r.model}` })
  }

  // ---------------------------------------------------------------- create

  async function runCheck(): Promise<JiraCheck | null> {
    setBusy('check')
    const r = await checkJiraAction(list)
    setBusy('')
    if (!r.ok) {
      setNote({ ok: false, text: `Không kiểm tra được Jira: ${r.message}` })
      return null
    }
    setCheck(r.check)
    const dups = Object.keys(r.check.dups).length
    const missing = Object.values(r.check.existing).filter((x) => x === null).length
    setNote(
      dups || missing
        ? { ok: false, text: [dups && `${dups} dòng giống task đang mở trên Jira (⚠)`, missing && `${missing} mã task cha không có trên Jira (⛔)`].filter(Boolean).join(' · ') }
        : { ok: true, text: 'Không thấy task trùng trên Jira.' },
    )
    return r.check
  }

  async function askConfirm() {
    setNote(null)
    const c = await runCheck()
    if (!c) return
    const v = validateBatch(list, settings, c)
    const bad = v.global.some((g) => g.level === 'error') || [...v.rows.values()].flat().some((r) => r.level === 'error')
    if (bad) return setNote({ ok: false, text: 'Còn dòng ⛔ — sửa xong mới tạo được.' })
    setConfirm(true)
  }

  async function run() {
    setConfirm(false)
    setBusy('create')
    stopRef.current = false
    const id = await persist()
    if (!id) {
      setBusy('')
      return
    }
    let ok = 0
    let failed = 0
    const warnings: string[] = []
    const keyOf = new Map(list.map((i) => [i.id, i.key ?? (i.parentId === null ? i.existingKey : null)]))

    const one = async (it: BatchItem) => {
      setRunning(it.id)
      const r = await createBatchItemAction(id, it.id)
      if (r.ok) {
        ok++
        keyOf.set(it.id, r.key)
        if (r.warning) warnings.push(r.warning)
        patch(it.id, { key: r.key, url: r.url, error: null })
      } else {
        failed++
        patch(it.id, { error: r.message })
      }
    }

    for (const t of list.filter((i) => i.parentId === null)) {
      if (stopRef.current) break
      if (t.include && !t.key && !t.existingKey) await one(t)
      for (const s of list.filter((i) => i.parentId === t.id && i.include && !i.key)) {
        if (stopRef.current) break
        if (!keyOf.get(t.id)) {
          patch(s.id, { error: 'Task cha chưa tạo được — bỏ qua' })
          failed++
          continue
        }
        await one(s)
      }
    }
    setRunning(null)
    setBusy('')
    await batchDoneAction()
    setNote({
      ok: !failed,
      text: [
        `Đã tạo ${ok} issue`,
        failed ? `${failed} dòng lỗi — sửa rồi bấm tạo lại, chỉ các dòng chưa có key được gửi` : '',
        stopRef.current ? 'đã dừng giữa chừng' : '',
        ...warnings,
      ]
        .filter(Boolean)
        .join(' · '),
    })
  }

  // ---------------------------------------------------------------- render

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="flex min-w-0 flex-col gap-4">
        <section className={CARD}>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <div className={SECTION + ' mb-0'}>1 · File nguồn</div>
            {savedAt && <span className="text-[11px] text-ink-3">đã lưu nháp {savedAt}</span>}
            {items.length > 0 && (
              <button type="button" className="ml-auto text-[12px] text-ink-3 hover:text-ink" onClick={() => setShowSource((v) => !v)}>
                {showSource ? 'Thu gọn' : 'Hiện nội dung file'}
              </button>
            )}
          </div>
          <label className={LABEL}>Tên lô</label>
          <input value={name} onChange={(e) => setName(e.target.value)} className={INPUT + ' mb-3'} placeholder="vd. Thread v2 — sprint 67" />

          {showSource && (
            <>
              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault()
                  const f = e.dataTransfer.files[0]
                  if (f) void loadFile(f)
                }}
                className="mb-2 flex flex-wrap items-center gap-2 rounded-md border border-dashed border-line-strong bg-surface-2/50 px-3 py-2.5 text-[12.5px] text-ink-3"
              >
                Thả file <code className="font-mono">.md</code> vào đây, hoặc
                <button type="button" className={BTN} onClick={() => fileRef.current?.click()}>
                  Chọn file…
                </button>
                hoặc dán nội dung bên dưới.
                <input
                  ref={fileRef}
                  type="file"
                  accept=".md,.markdown,.txt,text/markdown,text/plain"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    if (f) void loadFile(f)
                    e.target.value = ''
                  }}
                />
              </div>
              <textarea
                value={source}
                onChange={(e) => setSource(e.target.value)}
                rows={10}
                className={INPUT + ' resize-y font-mono text-[12px] leading-[1.55]'}
                placeholder={'## Màn hình Thread\n- Layout cell reply (2)\n- Highlight khi nhấn giữ (1)\n\n## Fix crash timeline\n- …'}
              />
            </>
          )}

          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <button type="button" className={BTN} disabled={!source.trim() || Boolean(busy)} onClick={() => parse()}>
              Đọc cấu trúc
            </button>
            <button type="button" className={BTN_AI} disabled={!source.trim() || Boolean(busy)} onClick={geminiStructure}>
              {busy === 'structure' ? <Working>Gemini đang đọc file…</Working> : '✨ Gemini đọc & viết lại'}
            </button>
            <span className="text-[11.5px] leading-relaxed text-ink-3">
              Đọc cấu trúc: lấy đúng heading / gạch đầu dòng trong file. Gemini: đọc file viết tự do và viết lại title, mô tả, DoD, point.
            </span>
          </div>
        </section>

        <section className={CARD}>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <div className={SECTION + ' mb-0'}>2 · Xem lại trước khi tạo</div>
            {list.length > 0 && (
              <span className="text-[12px] text-ink-2">
                {tasks.length} Task · {list.length - tasks.length} Subtask
                {pointSum > 0 && ` · ${pointSum} point mới`}
              </span>
            )}
            <div className="ml-auto flex flex-wrap gap-1.5">
              {list.length > 0 && (
                <button type="button" className={BTN_AI} disabled={Boolean(busy)} onClick={review} title="Gemini chỉ ra việc quá lớn, trùng, mơ hồ — không tự sửa">
                  {busy === 'review' ? <Working>Gemini đang xem…</Working> : '🔎 Gemini góp ý'}
                </button>
              )}
              <button type="button" className={BTN} disabled={busy === 'create'} onClick={addTask}>
                + Task
              </button>
            </div>
          </div>

          {general.length > 0 && (
            <ul className="mb-3 flex flex-col gap-1 rounded-md bg-accent-soft/60 px-3 py-2 text-[12.5px] text-ink-2">
              {general.map((g, i) => (
                <li key={i}>💡 {g}</li>
              ))}
            </ul>
          )}

          {!list.length ? (
            <p className="text-[12.5px] text-ink-3">Chưa có dòng nào — dán file rồi bấm “Đọc cấu trúc”.</p>
          ) : (
            <div className="flex flex-col">
              {list.map((it, idx) => (
                <Row
                  key={it.id}
                  it={it}
                  issues={rows.get(it.id) ?? []}
                  summary={composeSummary(it.title, settings.prefixes, team.prefix)}
                  check={check}
                  editing={editing.has(it.id)}
                  running={running === it.id}
                  rewriting={rewriting === it.id}
                  locked={busy === 'create'}
                  canIndent={it.parentId === null && tasks[0]?.id !== it.id && !list.some((x) => x.parentId === it.id && x.key)}
                  hasSubtaskType={hasSubtaskType}
                  onPatch={(p) => patch(it.id, p)}
                  onToggle={() => toggle(it)}
                  onEdit={(on) => setEdit(it.id, on)}
                  onIndent={() => setItems((xs) => indent(xs, it.id))}
                  onOutdent={() => setItems((xs) => outdent(xs, it.id))}
                  onRewrite={() => void rewrite(it)}
                  onRestore={() => restore(it)}
                  onRemove={() => setItems((xs) => removeItem(xs, it.id))}
                  onAddSub={() => addSub(it.parentId ?? it.id)}
                  showAddSub={(list[idx + 1]?.parentId ?? null) === null}
                />
              ))}
            </div>
          )}
        </section>
      </div>

      <aside className="flex flex-col gap-3.5 lg:sticky lg:top-4">
        <section className={CARD}>
          <div className={SECTION}>Thuộc tính chung</div>
          <label className={LABEL}>
            Epic <span className="font-normal text-ink-3">· cho các Task mới</span>
          </label>
          <div className="mb-3">
            <ParentPicker
              parents={epics.map((e) => ({
                key: e.key,
                summary: e.summary,
                epicName: null,
                sprintId: null,
                sprintName: null,
                inCurrentSprint: false,
                statusName: '',
                isDone: false,
              }))}
              value={settings.epicKey}
              onChange={(epicKey) => setSettings((s) => ({ ...s, epicKey }))}
              currentSprintId={null}
              epicMode
            />
          </div>
          <label className={LABEL}>
            Sprint <span className="font-normal text-ink-3">· subtask theo task cha</span>
          </label>
          <select
            value={settings.sprintId ?? ''}
            onChange={(e) => setSettings((s) => ({ ...s, sprintId: e.target.value ? Number(e.target.value) : null }))}
            className={INPUT + ' mb-3'}
          >
            <option value="">Không gán sprint</option>
            {sprints.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
                {s.current ? ' (đang chạy)' : ''}
              </option>
            ))}
          </select>
          <PrefixPicker
            library={prefixLibrary}
            sprintPrefix={sprintPrefix}
            teamPrefix={team.prefix}
            teamLabel={team.label}
            picked={settings.prefixes}
            onChange={(prefixes) => setSettings((s) => ({ ...s, prefixes }))}
          />
          <label className="flex items-center gap-2 text-[12.5px]">
            <input type="checkbox" checked={settings.assignToMe} onChange={(e) => setSettings((s) => ({ ...s, assignToMe: e.target.checked }))} />
            Gán cho tôi
          </label>
        </section>

        <section className={CARD}>
          <div className={SECTION}>3 · Tạo trên Jira</div>
          <div className="mb-2 text-[12.5px] text-ink-2">
            Sẽ tạo <b>{newTasks}</b> Task + <b>{newSubs}</b> Subtask
            {errors > 0 && <span className="text-crit"> · {errors} lỗi ⛔</span>}
            {warns > 0 && <span className="text-warn"> · {warns} cảnh báo ⚠</span>}
          </div>
          {global.map((g, i) => (
            <p key={i} className={'mb-1 text-[12px] ' + (g.level === 'error' ? 'text-crit' : 'text-warn')}>
              {g.level === 'error' ? '⛔' : '⚠'} {g.text}
            </p>
          ))}

          {confirm ? (
            <div className="mt-2 rounded-md border border-accent/50 bg-accent-soft/60 p-2.5 text-[12.5px]">
              <p className="mb-1.5">
                Tạo <b>{newTasks} Task</b> + <b>{newSubs} Subtask</b>
                {newTasks > 0 && (
                  <>
                    {' '}
                    vào epic <b className="font-mono">{epic ? `${epic.key} ${epic.summary}` : settings.epicKey}</b>
                    {sprint ? `, sprint ${sprint.name}` : ', không gán sprint'}
                  </>
                )}
                {settings.assignToMe ? ', gán cho bạn' : ''}.
              </p>
              {warns > 0 && <p className="mb-1.5 text-warn">Còn {warns} cảnh báo ⚠ (trùng / thiếu point) — vẫn tạo được.</p>}
              <div className="flex gap-2">
                <button type="button" className={BTN_PRI} onClick={run}>
                  Xác nhận tạo {pending.length} issue
                </button>
                <button type="button" className={BTN} onClick={() => setConfirm(false)}>
                  Huỷ
                </button>
              </div>
            </div>
          ) : busy === 'create' ? (
            <div className="mt-2 flex items-center gap-2 text-[12.5px]">
              <Working>Đang tạo… {list.filter((i) => i.key).length} đã có key</Working>
              <button type="button" className={BTN + ' ml-auto'} onClick={() => (stopRef.current = true)}>
                Dừng
              </button>
            </div>
          ) : (
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" className={BTN_PRI} disabled={!pending.length || Boolean(busy)} onClick={askConfirm}>
                {busy === 'check' ? <Working>Đang kiểm tra Jira…</Working> : `Tạo ${pending.length} issue`}
              </button>
              <button type="button" className={BTN} disabled={!list.length || Boolean(busy)} onClick={() => void runCheck()} title="Chỉ đọc Jira: tìm task đang mở trùng title, kiểm tra mã task cha có sẵn">
                Kiểm tra trùng
              </button>
            </div>
          )}
          {note && <p className={'mt-2 text-[12px] leading-relaxed ' + (note.ok ? 'text-good' : 'text-crit')}>{note.text}</p>}
          <p className="mt-2 text-[11.5px] leading-relaxed text-ink-3">
            Tạo lần lượt: mỗi Task rồi tới Subtask của nó. Dòng nào đã có key thì không gửi lại — lỗi giữa chừng cứ bấm tạo lại.
          </p>
        </section>

        <SavedList saved={saved} activeId={batchId} />
      </aside>
    </div>
  )
}

function Row({
  it,
  issues,
  summary,
  check,
  editing,
  running,
  rewriting,
  locked,
  canIndent,
  hasSubtaskType,
  onPatch,
  onToggle,
  onEdit,
  onIndent,
  onOutdent,
  onRewrite,
  onRestore,
  onRemove,
  onAddSub,
  showAddSub,
}: {
  it: BatchItem
  issues: RowIssue[]
  summary: string
  check: JiraCheck | null
  editing: boolean
  running: boolean
  rewriting: boolean
  locked: boolean
  canIndent: boolean
  hasSubtaskType: boolean
  onPatch: (p: Partial<BatchItem>) => void
  onToggle: () => void
  onEdit: (on: boolean) => void
  onIndent: () => void
  onOutdent: () => void
  onRewrite: () => void
  onRestore: () => void
  onRemove: () => void
  onAddSub: () => void
  /** Last row of its task's group: the place to add another subtask. */
  showAddSub: boolean
}) {
  const isTask = it.parentId === null
  const done = Boolean(it.key)
  const frozen = done || locked
  const prefix = summary.slice(0, summary.length - it.title.trim().length)
  const existing = it.existingKey ? check?.existing[it.existingKey] : undefined

  return (
    <div className={(isTask ? 'mt-2 border-t border-line pt-2 first:mt-0 first:border-0 first:pt-0' : 'ml-6 border-l border-line pl-3') + (it.include || done ? '' : ' opacity-50')}>
      <div className="flex items-start gap-2 py-1">
        <input type="checkbox" className="mt-1" checked={it.include || done} disabled={frozen} onChange={onToggle} />
        <span
          className={
            'mt-0.5 shrink-0 rounded px-1.5 py-px font-mono text-[10.5px] font-semibold ' +
            (isTask ? (it.existingKey ? 'bg-surface-2 text-ink-2' : 'bg-blue-soft text-blue') : 'bg-accent-soft text-accent-ink')
          }
        >
          {isTask ? (it.existingKey ? 'có sẵn' : 'Task') : 'Sub'}
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[13px] leading-snug">
            {isTask && it.existingKey ? (
              <>
                <b className="font-mono">{it.existingKey}</b>{' '}
                <span className="text-ink-2">{existing ? existing.summary : it.title}</span>
              </>
            ) : (
              <>
                {prefix && <span className="font-mono text-[12px] text-ink-3">{prefix}</span>}
                <span className={it.title.trim() ? '' : 'italic text-ink-3'}>{it.title.trim() || '(chưa có title)'}</span>
              </>
            )}
            {it.orig && !done && <span className="ml-1.5 rounded bg-accent-soft px-1 py-px text-[10.5px] text-accent-ink">✨ Gemini</span>}
          </div>
          {issues.map((r, i) => (
            <div key={i} className={'text-[11.5px] ' + (r.level === 'error' ? 'text-crit' : 'text-warn')}>
              {r.level === 'error' ? '⛔' : '⚠'} {r.text}
            </div>
          ))}
          {it.note && !done && <div className="text-[11.5px] text-ink-2">💡 {it.note}</div>}
          {it.error && !done && <div className="text-[11.5px] text-crit">✗ {it.error}</div>}
          {running && (
            <div className="text-[11.5px] text-ink-2">
              <Working>đang tạo…</Working>
            </div>
          )}
        </div>

        {!isTask && !done && (
          <div className="flex shrink-0 gap-0.5">
            {[1, 2, 3].map((p) => (
              <button
                key={p}
                type="button"
                disabled={frozen}
                onClick={() => onPatch({ points: it.points === p ? null : p })}
                className={
                  'size-6 rounded font-mono text-[11.5px] ' +
                  (it.points === p ? 'bg-accent font-semibold text-white' : 'border border-line text-ink-3 hover:border-accent')
                }
              >
                {p}
              </button>
            ))}
            {it.points != null && it.points > 3 && <span className="self-center px-1 font-mono text-[11.5px] text-crit">{it.points}</span>}
          </div>
        )}

        {done ? (
          <a href={it.url ?? '#'} target="_blank" rel="noreferrer" className="shrink-0 font-mono text-[12.5px] font-semibold text-good underline underline-offset-2">
            ✓ {it.key}
          </a>
        ) : (
          <div className="flex shrink-0 items-center">
            <button type="button" className={ICON} disabled={frozen} onClick={() => onEdit(!editing)} title="Sửa">
              ✏️
            </button>
            {isTask ? (
              <button type="button" className={ICON} disabled={frozen || !canIndent || !hasSubtaskType} onClick={onIndent} title="Thành subtask của Task phía trên">
                ⇥
              </button>
            ) : (
              <button type="button" className={ICON} disabled={frozen} onClick={onOutdent} title="Thành Task riêng">
                ⇤
              </button>
            )}
            {!(isTask && it.existingKey) && (
              <button type="button" className={ICON} disabled={frozen || rewriting} onClick={onRewrite} title="Gemini viết lại title, mô tả, DoD cho dòng này">
                {rewriting ? <Working>{''}</Working> : '✨'}
              </button>
            )}
            {it.orig && (
              <button type="button" className={ICON} disabled={frozen} onClick={onRestore} title={`Về bản gốc: ${it.orig.title}`}>
                ↺
              </button>
            )}
            <button type="button" className={ICON + ' hover:text-crit'} disabled={frozen} onClick={onRemove} title={isTask ? 'Xoá dòng này và các subtask' : 'Xoá dòng này'}>
              ✕
            </button>
          </div>
        )}
      </div>

      {editing && !done && (
        <div className="mb-2 ml-6 flex flex-col gap-2 rounded-md bg-surface-2/60 p-2.5">
          {isTask && (
            <label className="text-[12px] text-ink-2">
              Gắn vào task có sẵn trên Jira <span className="text-ink-3">(để trống = tạo Task mới)</span>
              <input
                value={it.existingKey ?? ''}
                disabled={frozen}
                onChange={(e) => onPatch({ existingKey: e.target.value.trim().toUpperCase() || null })}
                className={INPUT + ' mt-1 font-mono'}
                placeholder="vd. VT-626"
              />
            </label>
          )}
          {!(isTask && it.existingKey) && (
            <>
              <label className="text-[12px] text-ink-2">
                Title
                <input value={it.title} disabled={frozen} onChange={(e) => onPatch({ title: e.target.value })} className={INPUT + ' mt-1'} />
              </label>
              <label className="text-[12px] text-ink-2">
                Mô tả
                <textarea value={it.description} disabled={frozen} onChange={(e) => onPatch({ description: e.target.value })} rows={3} className={INPUT + ' mt-1 resize-y font-mono text-[12px]'} />
              </label>
              <label className="text-[12px] text-ink-2">
                DoD
                <textarea value={it.dod} disabled={frozen} onChange={(e) => onPatch({ dod: e.target.value })} rows={2} className={INPUT + ' mt-1 resize-y font-mono text-[12px]'} />
              </label>
            </>
          )}
          {it.source && it.source !== it.title && <div className="text-[11.5px] text-ink-3">Dòng gốc trong file: “{it.source}”</div>}
          {it.orig && (
            <div className="text-[11.5px] text-ink-3">
              Trước khi Gemini viết lại: “{it.orig.title}”{' '}
              <button type="button" className="underline underline-offset-2 hover:text-ink" onClick={onRestore}>
                dùng lại bản này
              </button>
            </div>
          )}
          <div>
            <button type="button" className={BTN} onClick={() => onEdit(false)}>
              Xong
            </button>
          </div>
        </div>
      )}

      {showAddSub && !locked && hasSubtaskType && (
        <button type="button" className={'mb-1 text-[11.5px] text-ink-3 hover:text-accent-ink ' + (isTask ? 'ml-6' : 'ml-3')} onClick={onAddSub}>
          + subtask
        </button>
      )}
    </div>
  )
}

function SavedList({ saved, activeId }: { saved: SavedBatch[]; activeId?: number }) {
  const [arm, setArm] = useState<number | null>(null)
  const [gone, setGone] = useState<Set<number>>(new Set())
  const shown = saved.filter((b) => !gone.has(b.id))
  return (
    <section className={CARD}>
      <div className="mb-2 flex items-center">
        <div className={SECTION + ' mb-0'}>Lô đã lưu</div>
        <Link href="/new/batch" className="ml-auto text-[12px] text-accent-ink hover:underline">
          + Lô mới
        </Link>
      </div>
      {!shown.length ? (
        <p className="text-[12px] text-ink-3">Chưa có lô nào.</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {shown.map((b) => (
            <li key={b.id} className={'flex items-center gap-2 rounded px-1.5 py-1 text-[12.5px] ' + (b.id === activeId ? 'bg-accent-soft' : 'hover:bg-surface-2')}>
              <Link href={`/new/batch?id=${b.id}`} className="min-w-0 flex-1 truncate">
                {b.name}
              </Link>
              <span className={'shrink-0 font-mono text-[11px] ' + (b.created === b.total && b.total ? 'text-good' : 'text-ink-3')}>
                {b.created}/{b.total}
              </span>
              {b.id !== activeId &&
                (arm === b.id ? (
                  <button
                    type="button"
                    className="shrink-0 text-[11px] text-crit"
                    onClick={async () => {
                      const r = await deleteBatchAction(b.id)
                      if (r.ok) setGone((s) => new Set(s).add(b.id))
                      setArm(null)
                    }}
                  >
                    xoá nháp?
                  </button>
                ) : (
                  <button type="button" className="shrink-0 text-[11px] text-ink-3 hover:text-crit" onClick={() => setArm(b.id)} title="Chỉ xoá nháp trong app, không đụng Jira">
                    ✕
                  </button>
                ))}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
