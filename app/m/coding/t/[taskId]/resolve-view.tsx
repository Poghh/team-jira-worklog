'use client'

import { useCallback, useEffect, useMemo, useState, useTransition } from 'react'

import { BTN, BTN_PRI, CARD, INPUT } from '../../../code-review/ui'
import { type ResolveView, commitResolveAction, dropResolveAction, fixCiAction, pushResolveAction, resolveFileAction, resolveViewAction, testResolveAction } from '../../actions'
import { ConfirmDialog } from '../../confirm'
import { Help } from '../../help'
import { type MergeLineKind, parseMergeDiff } from '@/lib/modules/coding/combined-diff'

/**
 * A resolve task: the environment merged into the resolve branch, the conflicted files (still with markers or
 * settled), the combined diff of what the agent made of them, then the user's merge commit, push and PR.
 */
export function ResolvePanel({ taskId, running, stamp, onChanged }: { taskId: number; running: boolean; stamp: string; onChanged: () => Promise<void> }) {
  const [v, setV] = useState<ResolveView | null>(null)
  const [message, setMessage] = useState('')
  /** The file shown in the tree's detail (picked there, or from the conclusion's list). */
  const [pick, setPick] = useState('')
  const [fixMessage, setFixMessage] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const [asking, setAsking] = useState(false)
  const load = useCallback(async () => {
    const r = await resolveViewAction(taskId)
    if (r.ok && r.data) {
      setV(r.data)
      setMessage((m) => m || r.data!.message)
      setFixMessage((m) => (r.data!.fix.length ? m || r.data!.fixMessage : ''))
    } else setMsg(r.message)
  }, [taskId])
  useEffect(() => {
    void load()
  }, [load, stamp, running])
  const act = (fn: () => Promise<{ ok: boolean; message: string }>) =>
    start(async () => {
      const r = await fn()
      setMsg(r.message)
      await onChanged()
      await load()
    })

  if (!v) return <div className={CARD + ' text-[12.5px] text-ink-3'}>{msg || 'Đang đọc worktree…'}</div>
  const open = v.files.filter((f) => f.open)
  const finished = Boolean(v.prMerged || v.dropped)
  const started = v.merging || v.merged || finished
  const settled = v.files.length - open.length
  const tested = Boolean(v.tests && v.tests.passed > 0 && !v.tests.failed)
  // Where the task stands: 0 settle the files · 1 commit the merge · 2 push · 3 the PR · 4 delete the branch (PR merged) · 5 all done.
  const at = v.dropped ? 5 : v.prMerged ? 4 : !started ? 0 : v.merging ? (open.length ? 0 : 1) : v.unpushed > 0 || !v.pushedOnce ? 2 : 3
  const steps = ['Sửa conflict', 'Commit merge', 'Push nhánh', 'Tạo PR', 'Xoá nhánh']
  return (
    <section aria-labelledby="rs-h" className={CARD + ' flex flex-col gap-3'}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="rs-h" className="text-[14px] font-semibold">
          Resolve conflict → {v.env}
        </h2>
        <span className="rounded-full bg-surface-2 px-2 py-[1px] font-mono text-[11.5px] text-ink-2">{v.branch}</span>
        <button type="button" className="ml-auto text-[12px] text-ink-3 hover:text-ink" disabled={busy} onClick={() => void load()}>
          Tải lại
        </button>
      </div>

      <ol className="grid grid-cols-2 gap-1.5 md:grid-cols-5" aria-label="Các bước">
        {steps.map((label, i) => (
          <li key={label} className={'flex items-center gap-2 rounded-[9px] border px-2.5 py-1.5 text-[12.5px] ' + (i < at ? 'border-good/40 bg-good-soft/50 text-good' : i === at ? 'border-accent/60 bg-accent-soft/60 font-medium text-accent-ink' : 'border-line text-ink-3')}>
            <span className={'flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] ' + (i < at ? 'bg-good text-surface' : i === at ? 'bg-accent text-surface' : 'bg-surface-2')}>{i < at ? '✓' : i + 1}</span>
            {label}
          </li>
        ))}
      </ol>
      {at === 4 && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-good/40 bg-good-soft/50 px-3 py-2 text-[12.5px]">
          <span className="min-w-0 flex-1">PR đã merge vào {v.env}. Theo quy tắc, xoá nhánh resolve.</span>
          <button type="button" className={BTN_PRI} disabled={busy || running} onClick={() => setAsking(true)}>
            Xoá nhánh resolve…
          </button>
          <Help text={`Mở hộp xác nhận để xoá ${v.branch}: worktree, build Xcode, nhánh trên máy và trên origin. Code đã vào ${v.env} qua PR nên không mất gì.`} />
        </div>
      )}
      {at === 5 && <p className="rounded-md bg-good-soft/50 px-3 py-2 text-[12.5px] text-good">✓ Xong — PR đã merge vào {v.env}, nhánh resolve đã xoá.</p>}
      {asking && (
        <ConfirmDialog
          title="Xoá nhánh resolve"
          intro={`PR của nhánh này đã merge vào ${v.env}; theo quy tắc nhánh resolve được xoá.`}
          rows={[
            { label: 'Nhánh', value: v.branch, mono: true },
            { label: 'Xoá', value: 'Worktree + build Xcode của nó, nhánh trên máy, nhánh trên origin (nếu GitHub chưa tự xoá)' },
            { label: 'Giữ', value: `Code trong ${v.env}, task và lịch sử resolve trong app` },
          ]}
          warnings={['Xoá nhánh trên origin không hoàn tác bằng app được (khôi phục được trên GitHub ở PR đã merge).']}
          busy={busy}
          onClose={() => setAsking(false)}
          actions={[
            {
              label: busy ? 'Đang xoá…' : 'Xoá nhánh',
              primary: true,
              disabled: busy,
              onClick: () =>
                act(async () => {
                  const r = await dropResolveAction(taskId)
                  if (r.ok) setAsking(false)
                  return r
                }),
            },
          ]}
        />
      )}

      {!started ? (
        <p className="rounded-md bg-surface-2 px-3 py-2 text-[12.5px] text-ink-2">Chưa merge {v.env} vào nhánh. Bấm «Cho agent làm»: app tách nhánh, merge {v.env} vào, rồi agent sửa conflict.</p>
      ) : (
        <>
          {v.ci && v.ci.state !== 'ok' && (
            <div className={'flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-[12.5px] ' + (v.ci.state === 'fail' ? 'border-crit/40 bg-crit-soft/50' : 'border-line text-ink-2')} role="status">
              {v.ci.state === 'run' ? (
                <span>CI của PR đang chạy.</span>
              ) : (
                <>
                  <span className="min-w-0 flex-1">
                    <span className="font-medium text-crit">CI của PR fail:</span>{' '}
                    {v.ci.failed.map((j, i) => (
                      <span key={j.id}>
                        {i > 0 && ', '}
                        <a href={j.url} target="_blank" rel="noreferrer" className="text-accent-ink hover:underline">
                          {j.name}
                        </a>
                      </span>
                    ))}
                    {(v.fix.length > 0 || v.unpushed > 0) && <span className="block text-ink-2">Đã có phần sửa ở máy: {v.fix.length > 0 ? 'commit rồi push' : 'push'} để CI chạy lại.</span>}
                  </span>
                  {!v.fix.length && !v.unpushed && (
                    <button type="button" className={BTN_PRI} disabled={busy || running} onClick={() => act(() => fixCiAction(taskId))}>
                      Nhờ agent sửa
                    </button>
                  )}
                </>
              )}
            </div>
          )}
          {v.fix.length > 0 && (
            <div className="flex flex-col gap-1.5 rounded-md border border-line p-2.5">
              <span className="text-[12.5px] font-medium">Sửa thêm sau merge, chưa commit · {v.fix.length} file</span>
              <ul className="font-mono text-[12px] text-ink-2">
                {v.fix.map((f) => (
                  <li key={f} className="truncate" title={f}>
                    {f}
                  </li>
                ))}
              </ul>
              <label className="text-[12px] font-medium text-ink-2" htmlFor="rs-fix-msg">
                Message commit
              </label>
              <textarea id="rs-fix-msg" className={INPUT + ' min-h-[40px] font-mono text-[12px]'} value={fixMessage} onChange={(e) => setFixMessage(e.target.value)} />
              <div className="flex items-center gap-1.5">
                <button type="button" className={BTN_PRI} disabled={busy || running || !fixMessage.trim()} onClick={() => act(() => commitResolveAction(taskId, fixMessage))}>
                  Commit phần sửa thêm
                </button>
                <Help text="Tạo một commit riêng sau merge commit, bằng tài khoản git của bạn. Xem diff ở tab Code thay đổi. Chưa push." />
              </div>
            </div>
          )}
          <ImpactCard view={v} onTest={finished || open.length || at === 2 ? undefined : () => act(() => testResolveAction(taskId))} busy={busy || running} onPick={(f) => (setPick(f), document.getElementById('rs-files')?.scrollIntoView({ behavior: 'smooth', block: 'start' }))} />
          {v.adapts.length > 0 && <AdaptCard view={v} />}
          {v.files.length + v.extra.length > 0 && (
            <div id="rs-files" className="flex scroll-mt-4 flex-col gap-2">
              <div className="flex items-center gap-2 text-[12.5px]">
                <span className="font-medium">
                  {settled}/{v.files.length} file conflict đã sửa
                </span>
                <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-2">
                  <span className={'block h-full rounded-full ' + (open.length ? 'bg-warn' : 'bg-good')} style={{ width: `${v.files.length ? Math.round((settled / v.files.length) * 100) : 100}%` }} />
                </span>
                {v.extra.length > 0 && <span className="text-ink-3">+{v.extra.length} file sửa thêm</span>}
                {!v.merging && <span className="text-good">đã commit merge</span>}
              </div>
              <ResolveFiles taskId={taskId} view={v} stamp={stamp} pick={pick || v.files.find((f) => f.open)?.path || v.files[0]?.path || v.extra[0] || ''} onPick={setPick} />
            </div>
          )}
          {v.merging && (
            <div className="flex flex-col gap-1.5 rounded-md border border-line p-2.5">
              <label className="text-[12px] font-medium text-ink-2" htmlFor="rs-msg">
                Message commit merge
              </label>
              <textarea id="rs-msg" className={INPUT + ' min-h-[48px] font-mono text-[12px]'} value={message} onChange={(e) => setMessage(e.target.value)} />
              <div className="flex flex-wrap items-center gap-1.5">
                <button type="button" className={BTN_PRI} disabled={busy || running || open.length > 0 || !message.trim()} onClick={() => act(() => commitResolveAction(taskId, message))}>
                  Commit merge
                </button>
                <Help text="Stage đúng các file conflict (và file agent sửa thêm) rồi tạo merge commit bằng tài khoản git của bạn. Chưa push. Bị chặn khi còn file có dấu conflict hoặc agent đang chạy." />
                {open.length > 0 && <span className="text-[12px] text-warn">Còn {open.length} file chưa sửa — trả lời / nhắn agent làm tiếp.</span>}
              </div>
            </div>
          )}
          {at === 2 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {/* Tests first: what CI would refuse is found here, before the PR shows it red. */}
              {!tested && (
                <button type="button" className={BTN_PRI} disabled={busy || running} onClick={() => act(() => testResolveAction(taskId))}>
                  Chạy test trước khi push
                </button>
              )}
              <button type="button" className={tested ? BTN_PRI : BTN} disabled={busy || running} onClick={() => act(() => pushResolveAction(taskId))}>
                {tested ? 'Push nhánh resolve' : 'Push luôn, không chờ test'}
              </button>
              <Help text={`${tested ? 'Test sau merge đã pass. ' : 'Chưa có lần test nào pass sau merge: agent chạy các test ở phần hai phía cùng đổi, lỗi lộ ra trước khi lên CI. '}Push ${v.branch} lên origin (không force). Chưa tạo PR.`} />
            </div>
          )}
          {at === 3 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <a href={v.compose} className={BTN_PRI}>
                Soạn PR → {v.env}
              </a>
              <Help text="Mở màn soạn PR của Code review với nhánh resolve → môi trường điền sẵn. Bạn tạo PR trên GitHub." />
            </div>
          )}
        </>
      )}
      {v.ruleNote && <p className="text-[12px] text-ink-3">{v.ruleNote}</p>}
      {msg && <span className="text-[12.5px] text-ink-2">{msg}</span>}
    </section>
  )
}

type Node = { name: string; path: string; dirs: Node[]; files: string[] }

/** Paths as a folder tree; a folder with one folder in it and no files is shown as one row («a/b/c»). */
function treeOf(paths: string[]): Node {
  const root: Node = { name: '', path: '', dirs: [], files: [] }
  for (const p of [...paths].sort()) {
    const parts = p.split('/')
    let at = root
    for (const part of parts.slice(0, -1)) {
      let d = at.dirs.find((x) => x.name === part)
      if (!d) at.dirs.push((d = { name: part, path: at.path ? `${at.path}/${part}` : part, dirs: [], files: [] }))
      at = d
    }
    at.files.push(p)
  }
  const squash = (n: Node): Node => {
    n.dirs = n.dirs.map(squash)
    if (n.name && n.dirs.length === 1 && !n.files.length) {
      const c = n.dirs[0]
      return { ...c, name: `${n.name}/${c.name}` }
    }
    return n
  }
  return squash(root)
}

type FileState = 'open' | 'done' | 'extra' | 'gone'
const STATE_ICON: Record<FileState, string> = { open: '⚠', done: '✓', extra: '+', gone: '−' }
const STATE_TONE: Record<FileState, string> = { open: 'text-warn', done: 'text-good', extra: 'text-blue', gone: 'text-ink-3' }
const STATE_WORD: Record<FileState, string> = { open: 'Còn conflict', done: 'Đã resolve', extra: 'Sửa thêm để build được', gone: 'Đã xoá' }

/**
 * The resolve's files as a folder tree (conflicted, and those changed beside them), each with where it stands; the
 * one picked shows what collided, what the agent decided and the diff it left.
 */
export function ResolveFiles({ taskId, view: v, stamp, pick, onPick: setPick }: { taskId: number; view: ResolveView; stamp: string; pick: string; onPick: (f: string) => void }) {
  const stateOf = useCallback(
    (p: string): FileState => {
      const f = v.files.find((x) => x.path === p)
      if (!f) return 'extra'
      return f.gone ? 'gone' : f.open ? 'open' : 'done'
    },
    [v.files],
  )
  const all = useMemo(() => [...v.files.map((f) => f.path), ...v.extra], [v.files, v.extra])
  const tree = useMemo(() => treeOf(all), [all])
  const [shut, setShut] = useState<Set<string>>(new Set())
  const [diff, setDiff] = useState<{ file: string; text: string; cut: boolean } | null>(null)
  useEffect(() => {
    if (!pick) return
    let live = true
    void resolveFileAction(taskId, pick).then((r) => live && setDiff({ file: pick, text: r.ok ? (r.diff ?? '') : r.message, cut: Boolean(r.cut) }))
    return () => {
      live = false
    }
  }, [taskId, pick, stamp])

  const openIn = (n: Node): number => n.files.filter((f) => stateOf(f) === 'open').length + n.dirs.reduce((s, d) => s + openIn(d), 0)
  const renderNode = (n: Node, depth: number): React.ReactNode => (
    <>
      {n.dirs.map((d) => {
        const closed = shut.has(d.path)
        const left = openIn(d)
        return (
          <li key={d.path}>
            <button
              type="button"
              onClick={() => setShut((s) => (s.has(d.path) ? new Set([...s].filter((x) => x !== d.path)) : new Set([...s, d.path])))}
              className="flex w-full min-w-0 items-center gap-1.5 rounded px-1.5 py-1 text-left text-[12px] leading-[1.4] text-ink-2 hover:bg-surface-2"
              style={{ paddingLeft: 6 + depth * 14 }}
              aria-expanded={!closed}
            >
              <span className="w-3 shrink-0 text-[10px] text-ink-3">{closed ? '▸' : '▾'}</span>
              <span aria-hidden className="shrink-0 text-ink-3">📁</span>
              <span className="min-w-0 truncate font-mono" title={d.path}>
                {d.name}
              </span>
              {left > 0 && <span className="ml-auto shrink-0 rounded-full bg-warn-soft px-1.5 text-[10.5px] text-warn">{left}</span>}
            </button>
            {!closed && <ul>{renderNode(d, depth + 1)}</ul>}
          </li>
        )
      })}
      {n.files.map((f) => {
        const st = stateOf(f)
        const active = pick === f
        return (
          <li key={f}>
            <button
              type="button"
              onClick={() => setPick(f)}
              aria-current={active}
              className={'flex w-full min-w-0 items-center gap-1.5 rounded px-1.5 py-1 text-left text-[12px] leading-[1.4] ' + (active ? 'bg-accent-soft text-ink' : 'text-ink hover:bg-surface-2')}
              style={{ paddingLeft: 6 + depth * 14 + 15 }}
              title={f}
            >
              <span className={'w-3 shrink-0 text-center text-[11px] ' + STATE_TONE[st]}>{STATE_ICON[st]}</span>
              <span className="min-w-0 truncate font-mono">{f.split('/').pop()}</span>
              {v.decisions[f]?.review && <span className="ml-auto shrink-0 text-[10.5px] text-warn" title="Có chỗ cần xem kỹ">●</span>}
            </button>
          </li>
        )
      })}
    </>
  )

  const d = v.decisions[pick]
  const st = pick ? stateOf(pick) : 'done'
  return (
    <div className="grid overflow-hidden rounded-[10px] border border-line md:grid-cols-[minmax(220px,300px)_minmax(0,1fr)]">
      <div className="min-w-0 border-b border-line bg-surface-2/40 md:border-b-0 md:border-r">
        <div className="py-1.5 md:sticky md:top-2">
        <div className="flex items-center gap-2 px-2.5 pb-1 text-[11px] text-ink-3">
          <span className="uppercase tracking-wide">File</span>
          <span className="ml-auto inline-flex gap-2">
            <span className="text-warn">⚠ còn</span>
            <span className="text-good">✓ xong</span>
            <span className="text-blue">+ thêm</span>
          </span>
        </div>
        <ul className="px-1 pb-1">{renderNode(tree, 0)}</ul>
        </div>
      </div>
      <div className="flex min-w-0 flex-col gap-2.5 p-3">
        {!pick ? (
          <span className="text-[12.5px] text-ink-3">Chọn một file bên trái.</span>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 truncate font-mono text-[12.5px] font-medium" title={pick}>
                {pick}
              </span>
              <span className={'rounded-full px-2 py-[1px] text-[11.5px] ' + (st === 'open' ? 'bg-warn-soft text-warn' : st === 'done' ? 'bg-good-soft text-good' : st === 'extra' ? 'bg-blue-soft text-blue' : 'bg-surface-2 text-ink-3')}>{STATE_WORD[st]}</span>
            </div>
            {d?.conflict && (
              <div className="flex flex-col gap-0.5">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-ink-3">Conflict</span>
                <p className="text-[12.5px] leading-relaxed text-ink-2">{d.conflict}</p>
              </div>
            )}
            <div className="flex flex-col gap-0.5">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-ink-3">{st === 'open' ? 'Agent để ngỏ vì' : 'Cách resolve'}</span>
              <p className="whitespace-pre-wrap text-[12.5px] leading-relaxed">{d?.decision || <span className="text-ink-3">Agent chưa ghi quyết định cho file này.</span>}</p>
            </div>
            {d?.review && (
              <div className="rounded-md border border-warn/40 bg-warn-soft/50 px-2.5 py-1.5 text-[12.5px]">
                <span className="font-medium text-warn">Nên xem kỹ: </span>
                {d.review}
              </div>
            )}
            <div className="flex flex-col gap-1">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-ink-3">Kết quả sau khi resolve</span>
              {diff?.file !== pick ? (
                <span className="text-[12px] text-ink-3">Đang đọc diff…</span>
              ) : !diff.text.trim() ? (
                <span className="text-[12px] text-ink-3">{st === 'open' ? 'Còn dấu conflict — chưa có kết quả gộp.' : 'Kết quả giống hệt một phía — không có gì để so.'}</span>
              ) : (
                <MergeDiffView text={diff.text} cut={diff.cut} env={v.env} swap={v.swap} />
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

const KIND: Record<MergeLineKind, { label: string; row: string; tag: string; bar: string }> = {
  ctx: { label: '', row: '', tag: '', bar: 'bg-transparent' },
  work: { label: 'nhánh việc', row: 'bg-accent-soft/80', tag: 'bg-accent-soft text-accent-ink', bar: 'bg-accent' },
  env: { label: '', row: 'bg-blue-soft/90', tag: 'bg-blue-soft text-blue', bar: 'bg-blue' },
  new: { label: 'agent viết', row: 'bg-warn-soft/80', tag: 'bg-warn-soft text-warn', bar: 'bg-warn' },
  dropWork: { label: 'bỏ (nhánh việc)', row: 'bg-crit-soft/40 text-ink-3 line-through decoration-crit/60', tag: 'bg-crit-soft text-crit', bar: 'bg-crit' },
  dropEnv: { label: '', row: 'bg-crit-soft/40 text-ink-3 line-through decoration-crit/60', tag: 'bg-crit-soft text-crit', bar: 'bg-crit' },
  dropBoth: { label: 'bỏ', row: 'bg-crit-soft/40 text-ink-3 line-through decoration-crit/60', tag: 'bg-crit-soft text-crit', bar: 'bg-crit' },
}

/** A rebase's diff: column 1 (HEAD) is the new code, column 2 the branch's commit — the two sides' kinds swapped. */
function swapSides(d: ReturnType<typeof parseMergeDiff>): ReturnType<typeof parseMergeDiff> {
  const k: Partial<Record<MergeLineKind, MergeLineKind>> = { work: 'env', env: 'work', dropWork: 'dropEnv', dropEnv: 'dropWork' }
  return {
    ...d,
    hunks: d.hunks.map((h) => ({ ...h, lines: h.lines.map((l) => ({ ...l, kind: k[l.kind] ?? l.kind })) })),
    counts: { ...d.counts, work: d.counts.env, env: d.counts.work, dropWork: d.counts.dropEnv, dropEnv: d.counts.dropWork },
  }
}

/**
 * The resolved file, hunk by hunk, each line told by where it came from — kept from the work's branch, kept from
 * the environment, written while resolving, or dropped — instead of git's two-column +/- signs.
 */
function MergeDiffView({ text, cut, env, swap = false }: { text: string; cut: boolean; env: string; swap?: boolean }) {
  const d = useMemo(() => (swap ? swapSides(parseMergeDiff(text)) : parseMergeDiff(text)), [text, swap])
  const label = (k: MergeLineKind) => (!d.combined ? (k === 'new' ? 'thêm' : 'bỏ') : k === 'env' ? env : k === 'dropEnv' ? `bỏ (${env})` : KIND[k].label)
  if (d.binary) return <span className="text-[12px] text-ink-3">File nhị phân — không hiện được nội dung.</span>
  const dropped = d.counts.dropWork + d.counts.dropEnv + d.counts.dropBoth
  const chips: Array<{ k: MergeLineKind; n: number; text: string }> = d.combined
    ? [
        { k: 'work', n: d.counts.work, text: 'giữ từ nhánh việc' },
        { k: 'env', n: d.counts.env, text: `giữ từ ${env}` },
        { k: 'new', n: d.counts.new, text: 'agent viết mới' },
        { k: 'dropBoth', n: dropped, text: 'bỏ đi' },
      ]
    : [
        { k: 'new', n: d.counts.new, text: 'thêm' },
        { k: 'dropBoth', n: dropped, text: 'bỏ đi' },
      ]
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
        {chips.map((c) => (
          <span key={c.k} className={'inline-flex items-center gap-1.5 rounded-full px-2 py-[2px] ' + (c.n ? KIND[c.k].tag : 'bg-surface-2 text-ink-3')}>
            <span className={'size-2 rounded-full ' + (c.n ? KIND[c.k].bar : 'bg-line-strong')} />
            {c.n} dòng {c.text}
          </span>
        ))}
        {d.combined && <span className="text-ink-3">· Dòng trắng = hai phía giống nhau</span>}
      </div>
      {d.hunks.map((h, hi) => (
        <div key={hi} className="overflow-hidden rounded-md border border-line">
          <div className="flex min-w-0 items-center gap-2 border-b border-line bg-surface-2 px-2.5 py-1 text-[11.5px]">
            <span className="shrink-0 font-medium text-ink-2">
              Dòng {h.from}–{h.to}
            </span>
            {h.scope && <span className="min-w-0 truncate font-mono text-ink-3">{h.scope}</span>}
          </div>
          <div className="max-h-[440px] overflow-auto">
            <table className="w-full border-collapse font-mono text-[11.5px] leading-[1.6]">
              <tbody>
                {h.lines.map((l, i) => {
                  const start = l.kind !== 'ctx' && h.lines[i - 1]?.kind !== l.kind
                  return (
                    <tr key={i} className={KIND[l.kind].row}>
                      <td className="w-[1%] select-none whitespace-nowrap border-r border-line px-2 text-right text-[10.5px] text-ink-3">{l.n ?? '−'}</td>
                      <td className={'w-[3px] p-0 ' + KIND[l.kind].bar} />
                      <td className="w-[1%] select-none whitespace-nowrap px-1.5 align-top">
                        {start && <span className={'rounded px-1 py-[1px] font-sans text-[10px] font-medium ' + KIND[l.kind].tag}>{label(l.kind)}</span>}
                      </td>
                      <td className="whitespace-pre pr-3">{l.text || ' '}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      ))}
      {cut && <span className="text-[12px] text-ink-3">… file dài, phần còn lại xem trong Terminal (git diff).</span>}
    </div>
  )
}

const ADAPT_KIND = {
  logic: { text: 'Logic', cls: 'bg-warn-soft text-warn' },
  test: { text: 'Test', cls: 'bg-blue-soft text-blue' },
  config: { text: 'Cấu hình', cls: 'bg-surface-2 text-ink-2' },
}

/** Code changed so the work fits the environment, in files that did not conflict: what, why, and its diff. */
function AdaptCard({ view: v }: { view: ResolveView }) {
  // A few files: the first one is open already.
  const [open, setOpen] = useState<string | null>(null)
  const at = open ?? v.adapts[0]?.path
  return (
    <section aria-labelledby="rs-adapt" className="flex flex-col gap-2 rounded-[10px] border border-line p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id="rs-adapt" className="text-[13.5px] font-semibold">
          Sửa cho {v.env} · {v.adapts.length} file
        </h3>
        <Help text={`Code sửa thêm ngoài file conflict để hai phía chạy đúng với nhau: so với bản git tự gộp nhánh việc và ${v.env}. Chỉ nằm ở nhánh resolve, nhánh của việc không đổi.`} />
      </div>
      <ul className="flex flex-col gap-1.5">
        {v.adapts.map((f) => {
          const on = at === f.path
          const why = v.decisions[f.path]
          return (
            <li key={f.path} className="overflow-hidden rounded-md border border-line">
              <button type="button" aria-expanded={on} onClick={() => setOpen(on ? '' : f.path)} title={f.path} className="flex w-full min-w-0 items-center gap-2 px-2.5 py-1.5 text-left text-[12.5px] hover:bg-surface-2">
                <span aria-hidden className="w-3 shrink-0 text-[10px] text-ink-3">{on ? '▾' : '▸'}</span>
                <span className={'shrink-0 rounded-full px-2 py-[1px] text-[11.5px] font-medium ' + ADAPT_KIND[f.kind].cls}>{ADAPT_KIND[f.kind].text}</span>
                <span className="min-w-0 flex-1 truncate font-mono">{f.path}</span>
                {v.fix.includes(f.path) && <span className="shrink-0 rounded-full bg-warn-soft px-2 text-[11px] text-warn">chưa commit</span>}
                <span className="shrink-0 text-good">+{f.added}</span>
                <span className="shrink-0 text-crit">−{f.removed}</span>
              </button>
              {on && (
                <div className="flex flex-col gap-2 border-t border-line p-2.5">
                  {why?.decision && <p className="whitespace-pre-wrap text-[12.5px] leading-relaxed">{why.decision}</p>}
                  {why?.review && <p className="text-[12.5px] text-warn">Nên xem kỹ: {why.review}</p>}
                  <MergeDiffView text={f.diff} cut={f.cut} env={v.env} />
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/**
 * After resolving: did it change how either side behaves? The app's own reading of the diffs (files merged word for
 * word, lines written or dropped while resolving, files changed beside the merge) and the agent's conclusion.
 */
export function ImpactCard({ view: v, onPick, onTest, busy }: { view: ResolveView; onPick: (file: string) => void; onTest?: () => void; busy?: boolean }) {
  const ran = v.tests && v.tests.passed + v.tests.failed > 0 ? v.tests : null
  const open = v.files.filter((f) => f.open).length
  const risky = v.impact.filter((f) => f.written || f.dropped || f.extra)
  const pure = v.impact.filter((f) => !f.extra && !f.written && !f.dropped)
  const written = v.impact.reduce((n, f) => n + f.written, 0)
  const dropped = v.impact.reduce((n, f) => n + f.dropped, 0)
  const moved = v.impact.reduce((n, f) => n + f.moved, 0)
  const followed = v.impact.reduce((n, f) => n + f.followed, 0)
  const extra = v.impact.filter((f) => f.extra).length + v.adapts.length
  const logic = v.adapts.some((f) => f.kind === 'logic')
  const verdict = open
    ? { tone: 'bg-surface-2 text-ink-2', text: `Chưa xong — còn ${open} file conflict`, icon: '…' }
    : !risky.length && v.adapts.length
      ? { tone: 'bg-warn-soft text-warn', text: `Có sửa ${logic ? 'logic' : v.adapts.some((f) => f.kind === 'test') ? 'test' : 'cấu hình'} cho ${v.env} — cần xem`, icon: '!' }
    : risky.length
      ? { tone: 'bg-warn-soft text-warn', text: 'Có chỗ đổi code khi resolve — cần xem', icon: '!' }
      : { tone: 'bg-good-soft text-good', text: 'Gộp thuần — chỉ ghép nguyên văn code hai phía', icon: '✓' }
  const ai = v.agentImpact
  return (
    <section aria-labelledby="rs-impact" className="flex flex-col gap-2.5 rounded-[10px] border border-line bg-surface-2/40 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id="rs-impact" className="text-[13.5px] font-semibold">
          Kết luận sau resolve
        </h3>
        <span className={'inline-flex items-center gap-1.5 rounded-full px-2.5 py-[2px] text-[12px] font-medium ' + verdict.tone}>
          <span aria-hidden>{verdict.icon}</span>
          {verdict.text}
        </span>
      </div>

      <div className="grid gap-2.5 md:grid-cols-2">
        <div className="flex flex-col gap-1.5 rounded-md border border-line bg-surface p-2.5">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-ink-3">App đọc diff</span>
          <div className="flex flex-wrap gap-1.5 text-[12px]">
            <span className="rounded-full bg-good-soft px-2 py-[1px] text-good">{pure.length} file ghép nguyên văn</span>
            <span className={'rounded-full px-2 py-[1px] ' + (written ? 'bg-warn-soft text-warn' : 'bg-surface-2 text-ink-3')}>{written} dòng agent viết mới</span>
            <span className={'rounded-full px-2 py-[1px] ' + (dropped ? 'bg-crit-soft text-crit' : 'bg-surface-2 text-ink-3')}>{dropped} dòng bị bỏ hẳn</span>
            <span className={'rounded-full px-2 py-[1px] ' + (extra ? 'bg-blue-soft text-blue' : 'bg-surface-2 text-ink-3')}>{extra} file sửa thêm</span>
            {followed > 0 && <span className="rounded-full bg-surface-2 px-2 py-[1px] text-ink-2" title="Dòng có sẵn ở bản gốc chung, một phía đã sửa / xoá — kết quả đi theo thay đổi đó (cách resolve bình thường)">{followed} dòng theo thay đổi của phía kia</span>}
            {moved > 0 && <span className="rounded-full bg-surface-2 px-2 py-[1px] text-ink-2" title="Cùng nội dung, chỉ đổi vị trí (vd sắp xếp lại) — không tính là viết / bỏ">{moved} dòng dời chỗ</span>}
          </div>
          {risky.length ? (
            <ul className="flex flex-col gap-1">
              {risky.map((f) => (
                <li key={f.path}>
                  <button type="button" onClick={() => onPick(f.path)} className="flex w-full min-w-0 items-center gap-2 rounded px-1.5 py-1 text-left text-[12px] hover:bg-surface-2" title={f.path}>
                    <span className="min-w-0 flex-1 truncate font-mono">{f.path.split('/').pop()}</span>
                    {f.written > 0 && <span className="shrink-0 text-warn">+{f.written} viết</span>}
                    {f.dropped > 0 && <span className="shrink-0 text-crit">−{f.dropped} bỏ</span>}
                    {f.extra && <span className="shrink-0 text-blue">sửa thêm</span>}
                    <span aria-hidden className="shrink-0 text-ink-3">›</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[12px] text-ink-3">{v.impact.length ? `Mọi dòng trong ${v.adapts.length ? 'file conflict' : 'kết quả'} đều lấy nguyên từ một trong hai phía — không có dòng nào do agent tự viết hay bỏ đi.${v.adapts.length ? ` Phần sửa thêm ở khối «Sửa cho ${v.env}».` : ''}` : 'Chưa có file nào resolve xong.'}</p>
          )}
        </div>

        <div className="flex flex-col gap-1.5 rounded-md border border-line bg-surface p-2.5">
          <span className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wide text-ink-3">
            Agent nhận định
            {ai && <span className={'rounded-full px-2 py-[1px] text-[11px] font-medium normal-case tracking-normal ' + (ai.level === 'behavior' ? 'bg-warn-soft text-warn' : 'bg-good-soft text-good')}>{ai.level === 'behavior' ? 'Có đổi hành vi' : 'Không đổi hành vi'}</span>}
          </span>
          {ai ? (
            <p className="whitespace-pre-wrap text-[12.5px] leading-relaxed">{ai.text}</p>
          ) : (
            <p className="text-[12px] text-ink-3">Agent chưa đưa kết luận — có từ lượt agent tới (hoặc nhắn agent: «kết luận ảnh hưởng sau resolve»).</p>
          )}
        </div>
      </div>
      {ran ? (
        <p className={'text-[12.5px] ' + (ran.failed ? 'text-crit' : 'text-good')} title={ran.command}>
          {ran.failed ? `✕ Test sau merge: ${ran.failed} fail, ${ran.passed} pass` : `✓ Test sau merge: ${ran.passed} pass`}
        </p>
      ) : (
        !open &&
        v.tests && (
          <div className="flex flex-wrap items-center gap-2 rounded-md bg-warn-soft px-2.5 py-1.5 text-[12.5px] text-warn">
            <span className="min-w-0 flex-1">Chưa chạy test sau merge. Hai phía có thể trái nhau ở file không conflict, chỉ test mới thấy.</span>
            {onTest && (
              <button type="button" className={BTN + ' !py-1 text-[12px]'} disabled={busy} onClick={onTest}>
                Cho agent chạy test
              </button>
            )}
          </div>
        )
      )}
    </section>
  )
}
