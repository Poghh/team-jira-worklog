'use client'

import Link from 'next/link'
import { useEffect, useState, useTransition } from 'react'

import { ADVICE, ALL_READONLY, type Advice, type OutsidePart, type StorageItem, adviceOf } from '@/lib/storage-ids'

import { BTN, BTN_GHOST, BTN_PRI, CARD, CopyButton } from '../../m/code-review/ui'
import { ConfirmDialog } from '../../m/coding/confirm'
import { type EjectCheck, type StorageView, autoCleanNowAction, moveAllAction, cleanAction, ejectAction, measureAction, prepareEjectAction, setAutoCleanAction, storageViewAction } from './actions'

const GB = 1024 ** 3
const size = (b: number) => (b >= GB ? `${(b / GB).toFixed(b >= 10 * GB ? 0 : 1)} GB` : b >= 1024 ** 2 ? `${Math.round(b / 1024 ** 2)} MB` : b > 0 ? `${Math.round(b / 1024)} KB` : '—')

const GROUPS: Array<{ id: StorageItem['group']; title: string; note: string }> = [
  { id: 'task', title: 'Worktree và build của task', note: 'Build Xcode / Rust xoá được bất cứ lúc nào agent không chạy (build lại được). Worktree chỉ gỡ được khi task đã merge / việc đã release, hoặc khi còn ở thư mục cũ.' },
  { id: 'readonly', title: 'Worktree đọc của agent', note: 'Bản code chỉ để agent đọc (phân tích, so sánh, review). Lượt sau cần thì app tạo lại.' },
  { id: 'logs', title: 'Log', note: '' },
  { id: 'sim', title: 'Simulator của agent', note: '' },
  { id: 'next', title: 'Cache của app', note: '' },
  { id: 'other', title: 'Không rõ', note: 'Thư mục trong thư mục worktree mà app không biết của ai — app không dọn.' },
  { id: 'outside', title: 'Ngoài app (chỉ xem)', note: 'Không phải của app — app không tự xoá. Cách dọn tay ghi ở từng dòng.' },
]

export function StorageManager({ initial }: { initial: StorageView }) {
  const [v, setV] = useState(initial)
  const [ask, setAsk] = useState<StorageItem | null>(null)
  const [msg, setMsg] = useState('')
  const [error, setError] = useState('')
  const [busy, start] = useTransition()
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const r = v.report

  // Only while a measure or a move runs, every 15 s (local disk only).
  const moving = !!v.move?.running
  useEffect(() => {
    if (!v.measuring && !moving) return
    const t = setInterval(() => void storageViewAction().then(setV), 15_000)
    return () => clearInterval(t)
  }, [v.measuring, moving])
  const toMove = (r?.items ?? []).filter((x) => x.action === 'move')
  const moveBytes = toMove.reduce((a, x) => a + x.bytes, 0)

  const measure = () => start(async () => setV(await measureAction()))
  // Per row: cleaning now, or how it went (shown on the row itself and in a toast, not only at the top of the page).
  const [doing, setDoing] = useState<Record<string, boolean>>({})
  const [done, setDone] = useState<Record<string, { ok: boolean; text: string }>>({})
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null)
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 6000)
    return () => clearTimeout(t)
  }, [toast])
  const clean = (it: StorageItem) => {
    setAsk(null)
    setError('')
    setDoing((d) => ({ ...d, [it.id]: true }))
    setDone(({ [it.id]: _, ...rest }) => rest)
    setToast({ ok: true, text: `Đang dọn: ${it.label}…` })
    void cleanAction(it.id)
      .then((res) => {
        setV(res)
        setDone((d) => ({ ...d, [it.id]: { ok: res.ok, text: res.message } }))
        setToast({ ok: res.ok, text: res.message })
        if (res.ok) setMsg(res.message)
      })
      .catch((err) => {
        const text = `Không dọn được: ${err instanceof Error ? err.message : err}`
        setDone((d) => ({ ...d, [it.id]: { ok: false, text } }))
        setToast({ ok: false, text })
      })
      .finally(() => setDoing(({ [it.id]: _, ...rest }) => rest))
  }

  // What cleaning frees: old logs only for a log folder; .next only on the next start.
  const gain = (x: StorageItem) => (x.group === 'logs' ? (x.freeable ?? 0) : x.bytes)
  const byAdvice = (['now', 'later', 'locked', 'view'] as Advice[]).map((a) => ({ a, bytes: (r?.items ?? []).filter((x) => adviceOf(x) === a).reduce((t, x) => t + (a === 'now' || a === 'later' ? gain(x) : x.bytes), 0) }))
  const free = byAdvice[0].bytes
  const allBytes = Math.max(1, byAdvice.reduce((t, x) => t + x.bytes, 0))
  const byGroup = GROUPS.map((g) => ({ ...g, items: (r?.items ?? []).filter((x) => x.group === g.id) })).filter((g) => g.items.length)
  const max = Math.max(1, ...byGroup.map((g) => g.items.reduce((a, x) => a + x.bytes, 0)))

  return (
    <div className="flex flex-col gap-4">
      <section className={CARD + ' flex flex-col gap-3'}>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[15px] font-semibold">Ổ đĩa</h2>
          <span className="text-[12.5px] text-ink-3">{r ? `đo lúc ${new Date(r.at).toLocaleString('vi-VN')}` : 'chưa đo lần nào'}</span>
          <button type="button" className={BTN_PRI + ' ml-auto'} disabled={busy || !!v.measuring} onClick={measure}>
            {v.measuring ? 'Đang đo… (1–3 phút)' : r ? 'Đo lại' : 'Đo dung lượng'}
          </button>
        </div>
        {r?.disks.map((d) => {
          const used = d.total - d.free
          const pct = d.total ? Math.round((used / d.total) * 100) : 0
          return (
            <div key={d.path} className="flex flex-col gap-1">
              <div className="flex flex-wrap items-baseline gap-2 text-[13px]">
                <b>{d.label}</b>
                <span className="text-ink-2">
                  còn trống <b className={d.free < 40 * GB ? 'text-warn' : ''}>{size(d.free)}</b> / {size(d.total)}
                </span>
              </div>
              <div role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={`${d.label}: dùng ${pct}%`} title={`Đã dùng ${size(used)} (${pct}%)`} className="h-2.5 overflow-hidden rounded-full bg-surface-2">
                <div className={'h-full rounded-full ' + (d.free < 40 * GB ? 'bg-warn' : 'bg-accent')} style={{ width: `${pct}%` }} />
              </div>
            </div>
          )
        })}
        {r && (
          <div className="flex flex-col gap-1.5" aria-label="Dung lượng app và các thư mục liên quan, theo việc dọn được hay không">
            <div className="text-[13px]">
              Dọn được ngay: <b className="text-good">{size(free)}</b>
              {byAdvice[1].bytes > 0 && (
                <>
                  {' '}
                  · chưa nên dọn: <b className="text-warn">{size(byAdvice[1].bytes)}</b>
                </>
              )}
            </div>
            <div className="flex h-3 w-full gap-[2px] overflow-hidden rounded-full">
              {byAdvice
                .filter((x) => x.bytes > 0)
                .map((x) => (
                  <div key={x.a} className={ADVICE[x.a].dot + ' h-full first:rounded-l-full last:rounded-r-full'} style={{ width: `${(x.bytes / allBytes) * 100}%` }} title={`${ADVICE[x.a].label}: ${size(x.bytes)}`} />
                ))}
            </div>
            <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-ink-2">
              {byAdvice.map((x) => (
                <li key={x.a} className="flex items-center gap-1.5">
                  <span className={'size-2.5 rounded-full ' + ADVICE[x.a].dot} aria-hidden />
                  {ADVICE[x.a].label} <span className="font-mono">{size(x.bytes)}</span>
                </li>
              ))}
            </ul>
            <p className="text-[12px] text-ink-3">
              <b>Dọn được ngay</b>: xong việc / tạo lại được, dọn không ảnh hưởng gì. <b>Chưa nên dọn</b>: dọn được nhưng việc đang làm sẽ phải build lại (lâu) — chỉ dọn khi cần chỗ gấp. <b>Đang khoá</b>: agent / build đang dùng, hoặc còn code chưa commit. <b>Ngoài app</b>: app chỉ cho xem.
            </p>
          </div>
        )}
        {msg && <div className="text-[12.5px] text-good">{msg}</div>}
      </section>

      <AutoCard v={v} onChange={setV} />

      {r && <DriveCard root={r.root} drive={r.drive} />}

      {(toMove.length > 0 || v.move) && (
        <section className={CARD + ' flex flex-col gap-2 text-[13px]'} aria-live="polite">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[15px] font-semibold">Chuyển worktree sang thư mục mới</h2>
            {toMove.length > 0 && !moving && (
              <button
                type="button"
                className={BTN_PRI + ' ml-auto'}
                disabled={busy}
                onClick={() =>
                  start(async () => {
                    const res = await moveAllAction()
                    setV(res)
                    setMsg(res.message)
                  })
                }
              >
                Chuyển tất cả ({toMove.length}{moveBytes ? ` · ${size(moveBytes)}` : ''})
              </button>
            )}
          </div>
          {toMove.length > 0 && !moving && (
            <p className="text-ink-2">
              {toMove.length} worktree của task đang làm còn ở chỗ cũ (ổ máy). Chuyển = chép code, cả file chưa commit, sang <span className="font-mono text-[12px]">{r?.root}</span>, kiểm tra git ở chỗ mới khớp rồi mới xoá chỗ cũ — trả lại dung lượng ổ máy. Build Xcode / Rust không chép (lần build sau build lại). Trong lúc chuyển, agent tạm dừng; xong tự chạy lại. Worktree của task đã xong thì gỡ luôn ở mục bên dưới, không cần chuyển.
            </p>
          )}
          {moving && (
            <span className="text-ink-2">
              Đang chuyển {v.move!.moved.length + v.move!.failed.length + 1}/{v.move!.total}: <b>{v.move!.current}</b> — agent đang tạm dừng.
            </span>
          )}
          {v.move && !moving && (v.move.moved.length > 0 || v.move.failed.length > 0) && (
            <span className="text-[12.5px]">
              Lần chuyển {new Date(v.move.at).toLocaleString('vi-VN')}: <span className="text-good">đã chuyển {v.move.moved.length}</span>
              {v.move.failed.length > 0 && <span className="text-warn"> · không chuyển được: {v.move.failed.join(' · ')}</span>}
            </span>
          )}
        </section>
      )}

      {r && byGroup.length > 0 && (
        <section className={CARD + ' flex flex-col gap-2'} aria-labelledby="sum-h">
          <h2 id="sum-h" className="text-[15px] font-semibold">
            Theo nhóm
          </h2>
          <table className="w-full text-[12.5px]">
            <tbody>
              {byGroup.map((g) => {
                const total = g.items.reduce((a, x) => a + x.bytes, 0)
                return (
                  <tr key={g.id} title={`${g.title}: ${size(total)}`}>
                    <th scope="row" className="w-[220px] py-1 pr-3 text-left font-normal text-ink-2">
                      {g.title}
                    </th>
                    <td className="py-1">
                      <div className="flex h-2.5 gap-[2px]" style={{ width: `${Math.max(1, (total / max) * 100)}%` }}>
                        {(['now', 'later', 'locked', 'view'] as Advice[]).map((a) => {
                          const b = g.items.filter((x) => adviceOf(x) === a).reduce((t, x) => t + x.bytes, 0)
                          return b > 0 ? <div key={a} className={ADVICE[a].dot + ' h-full last:rounded-r-[4px]'} style={{ width: `${(b / total) * 100}%` }} title={`${ADVICE[a].label}: ${size(b)}`} /> : null
                        })}
                      </div>
                    </td>
                    <td className="w-[80px] py-1 pl-3 text-right font-mono">{size(total)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </section>
      )}

      {byGroup.map((g) => (
        <section key={g.id} className={CARD + ' flex flex-col gap-2'}>
          <div className="flex flex-wrap items-baseline gap-2">
            <h2 className="text-[15px] font-semibold">{g.title}</h2>
            <span className="font-mono text-[12.5px] text-ink-3">{size(g.items.reduce((a, x) => a + x.bytes, 0))}</span>
            {g.id === 'readonly' && g.items.filter((x) => x.id.startsWith('readonly:') && !x.locked).length > 1 && (
              <button
                type="button"
                className={BTN + ' ml-auto !py-0.5 text-[12px]'}
                disabled={busy}
                onClick={() => {
                  const all = g.items.filter((x) => x.id.startsWith('readonly:') && !x.locked)
                  setError('')
                  setAsk({ id: ALL_READONLY, group: 'readonly', label: `${all.length} worktree đọc`, detail: 'Mọi worktree đọc không có agent nào đang dùng (giữ worktree «so với master»). Lượt sau cần thì app tạo lại.', paths: [], bytes: all.reduce((a, x) => a + x.bytes, 0), action: 'readonly', actionLabel: 'Dọn tất cả', locked: '' })
                }}
              >
                Dọn tất cả ({size(g.items.filter((x) => x.id.startsWith('readonly:') && !x.locked).reduce((a, x) => a + x.bytes, 0))})
              </button>
            )}
          </div>
          {g.note && <p className="text-[12.5px] text-ink-3">{g.note}</p>}
          <ul className="flex flex-col divide-y divide-line">
            {(open[g.id] ? g.items : g.items.slice(0, 8)).map((it) => (
              <li key={it.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-[13px]">
                <span className={'size-2.5 shrink-0 rounded-full ' + ADVICE[adviceOf(it)].dot} aria-hidden />
                <span className="w-[64px] shrink-0 text-right font-mono text-ink-2">{size(it.bytes)}</span>
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="font-medium">{it.label}</span>
                  <span className="text-[12px] text-ink-3">{it.detail}</span>
                  {it.hint && !it.parts?.length && <span className="text-[12px] text-ink-2">{it.hint}</span>}
                  {it.parts && it.parts.length > 0 && <OutsideParts parts={it.parts} hint={it.hint ?? ''} />}
                  {it.group === 'logs' && (it.freeable ?? 0) > 0 && <span className="text-[12px] text-ink-2">Log hơn 30 ngày: {size(it.freeable ?? 0)}</span>}
                  {it.later && !it.locked && <span className="text-[12px] text-warn">Chưa nên: {it.later}</span>}
                </div>
                {adviceOf(it) !== 'view' && <span className={'rounded-full px-2 py-[1px] text-[11.5px] ' + ADVICE[adviceOf(it)].chip}>{ADVICE[adviceOf(it)].label}</span>}
                {done[it.id] && <span className={'w-full text-right text-[12px] ' + (done[it.id].ok ? 'text-good' : 'text-crit')}>{done[it.id].ok ? '✓ ' : '✕ '}{done[it.id].text}</span>}
                {doing[it.id] ? (
                  <span className="flex items-center gap-1.5 text-[12px] text-ink-2" role="status">
                    <span className="inline-block size-3 animate-spin rounded-full border-[1.5px] border-line-strong border-t-accent" aria-hidden />
                    Đang dọn…
                  </span>
                ) : it.locked ? (
                  <span className="text-[12px] text-ink-3">🔒 {it.locked}</span>
                ) : it.action ? (
                  <button type="button" className={BTN + ' !py-0.5 text-[12px]'} disabled={busy || (it.group === 'logs' && !(it.freeable ?? 0))} onClick={() => (setError(''), setAsk(it))}>
                    {it.actionLabel}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
          {g.items.length > 8 && (
            <button type="button" className="self-start text-[12.5px] text-accent-ink hover:underline" onClick={() => setOpen((o) => ({ ...o, [g.id]: !o[g.id] }))}>
              {open[g.id] ? '▴ Thu gọn' : `▸ Xem tất cả ${g.items.length} mục`}
            </button>
          )}
        </section>
      ))}

      {!r && !v.measuring && <div className={CARD + ' text-[13px] text-ink-3'}>Bấm «Đo dung lượng» để xem app đang chiếm bao nhiêu và dọn được gì.</div>}

      {ask && (
        <ConfirmDialog
          title={ask.actionLabel}
          intro={ask.detail}
          rows={[
            { label: 'Mục', value: ask.label },
            { label: ask.group === 'logs' ? 'Giải phóng' : 'Dung lượng', value: size(ask.group === 'logs' ? (ask.freeable ?? 0) : ask.bytes) },
            ...ask.paths.map((p) => ({ label: 'Đường dẫn', value: p, mono: true })),
          ]}
          warnings={
            ask.later
              ? [`Chưa nên dọn: ${ask.later}.`]
              : ask.action === 'sim'
              ? ['Mọi app và dữ liệu trên simulator này mất (như máy mới).']
              : ask.action === 'cargo'
                ? ['Build Rust (SDK) lại khá lâu.']
                : ask.action === 'worktree' || ask.action === 'move'
                  ? ['Worktree có thay đổi chưa commit thì git từ chối — không mất code.']
                  : []
          }
          actions={[
            { label: busy ? 'Đang dọn…' : ask.actionLabel, primary: true, onClick: () => clean(ask), disabled: busy },
          ]}
          busy={busy}
          error={error}
          onClose={() => setAsk(null)}
        />
      )}
      {toast && (
        <div role="status" aria-live="polite" className={'fixed bottom-4 right-4 z-50 max-w-[420px] rounded-md border px-3 py-2 text-[13px] shadow-lg ' + (toast.ok ? 'border-line bg-surface text-ink' : 'border-crit/50 bg-crit-soft text-crit')}>
          {toast.text}
        </div>
      )}
    </div>
  )
}

/** Where the worktrees (and their builds — the biggest part) live, and how to keep them on a removable drive. */
function DriveCard({ root, drive }: { root: string; drive: { name: string; mounted: boolean } }) {
  return (
    <section className={CARD + ' flex flex-col gap-2 text-[13px]'} aria-labelledby="drive-h">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="drive-h" className="text-[15px] font-semibold">
          Thư mục worktree
        </h2>
        <span className="font-mono text-[12.5px] text-ink-2">{root}</span>
        {drive.name && <span className={'rounded-full px-2 py-[1px] text-[12px] ' + (drive.mounted ? 'bg-good-soft text-good' : 'bg-warn-soft text-warn')}>{drive.mounted ? `ổ rời «${drive.name}» đang cắm` : `ổ rời «${drive.name}» chưa cắm`}</span>}
        <Link href="/m/coding?view=config" className={BTN_GHOST + ' ml-auto !py-0.5 text-[12px]'}>
          Đổi ở Coding → Cấu hình
        </Link>
      </div>
      <p className="text-ink-2">
        Worktree của task và build Xcode / Rust của nó (phần nặng nhất) nằm ở đây. Muốn để trên <b>ổ cứng rời</b>: đặt «Thư mục worktree» thành một thư mục trên ổ đó (vd <span className="font-mono">/Volumes/TenO/jira-logwork-coding</span>). Sau đó:
      </p>
      <ul className="ml-4 list-disc text-ink-2">
        <li>Worktree cũ của task đang làm: bấm «Chuyển tất cả» ở khung «Chuyển worktree sang thư mục mới» — chép code (cả file chưa commit) sang chỗ mới rồi xoá chỗ cũ. Task đã xong: gỡ luôn.</li>
        <li>Rút ổ: bấm «Chuẩn bị rút ổ» bên dưới — app tạm dừng mọi agent, kiểm còn chương trình nào mở file trên ổ, rồi tháo ổ an toàn. Cắm lại: app tự chạy tiếp. (Rút ngang không bấm: app cũng tự tạm dừng, nhưng build / agent đang chạy dở có thể hỏng file trên ổ.)</li>
        <li>Database, log và cache của app vẫn ở trên máy — chúng nhỏ, và app cần chúng cả khi không cắm ổ.</li>
        <li>Xcode DerivedData của bạn (không phải của agent) chuyển được trong Xcode → Settings → Locations → Derived Data → Custom; rút ổ thì Xcode tự build lại ở chỗ mặc định.</li>
      </ul>
      {drive.name && drive.mounted && <EjectPanel />}
    </section>
  )
}

/** Before unplugging: agents paused, who still has a file open on the drive, then a safe eject. */
function EjectPanel() {
  const [c, setC] = useState<EjectCheck | null>(null)
  const [busy, start] = useTransition()
  const run = (fn: typeof prepareEjectAction) => start(async () => setC(await fn()))
  const ours = c?.holders.filter((h) => h.ours) ?? []
  const others = c?.holders.filter((h) => !h.ours) ?? []
  return (
    <div className="flex flex-col gap-2 rounded-md border border-line bg-surface-2/40 px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <b>Rút ổ an toàn</b>
        <button type="button" className={BTN + ' !py-0.5 text-[12px]'} disabled={busy} onClick={() => run(prepareEjectAction)}>
          {busy ? 'Đang kiểm…' : c ? 'Kiểm lại' : 'Chuẩn bị rút ổ'}
        </button>
        {c && !c.holders.length && c.name && !/Đã tháo/.test(c.message) && (
          <button type="button" className={BTN_PRI + ' !py-0.5 text-[12px]'} disabled={busy} onClick={() => run(ejectAction)}>
            Tháo ổ «{c.name}»
          </button>
        )}
      </div>
      {!c && <span className="text-[12.5px] text-ink-3">Tạm dừng mọi agent (việc dở xếp hàng lại) rồi xem còn gì đang mở file trên ổ.</span>}
      {c && c.stopped.length > 0 && <span className="text-[12.5px] text-ink-2">Đã tạm dừng: {c.stopped.join(', ')}.</span>}
      {c && c.holders.length > 0 && (
        <div className="flex flex-col gap-1 text-[12.5px]">
          <span className="text-warn">Còn {c.holders.length} chương trình mở file trên ổ — đóng rồi bấm «Kiểm lại»:</span>
          <ul className="ml-4 list-disc">
            {[...ours, ...others].map((h) => (
              <li key={h.pid}>
                <b>{h.command}</b> <span className="text-ink-3">(pid {h.pid})</span> — <span className="font-mono text-[11.5px]">{h.file}</span>
                {h.ours ? <span className="text-ink-3"> · build / agent / git — đợi vài giây cho nó dừng hẳn</span> : /^(zsh|bash|fish|login|Terminal|iTerm)/i.test(h.command) ? <span className="text-ink-3"> · cửa sổ Terminal đang mở ở thư mục trên ổ — cd ra chỗ khác hoặc đóng</span> : /Xcode|SourceKit|Code|Cursor/i.test(h.command) ? <span className="text-ink-3"> · trình sửa code đang mở worktree trên ổ — đóng project</span> : null}
              </li>
            ))}
          </ul>
        </div>
      )}
      {c?.message && <span className={'text-[12.5px] ' + (/Đã tháo|Không còn gì/.test(c.message) ? 'text-good' : 'text-ink-2')}>{c.message}</span>}
    </div>
  )
}

/** Cleaning by itself: only «Dọn được ngay», by the app's rules (no agent, no tokens). */
function AutoCard({ v, onChange }: { v: StorageView; onChange: (v: StorageView) => void }) {
  const [busy, start] = useTransition()
  const [msg, setMsg] = useState('')
  const [gb, setGb] = useState(String(v.auto.minFreeGb))
  const a = v.auto
  const set = (patch: { on?: boolean; minFreeGb?: number }) => start(async () => onChange(await setAutoCleanAction(patch)))
  return (
    <section className={CARD + ' flex flex-col gap-2 text-[13px]'} aria-labelledby="auto-h">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="auto-h" className="text-[15px] font-semibold">
          Tự dọn
        </h2>
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={a.on} disabled={busy} onChange={(e) => set({ on: e.target.checked })} />
          {a.on ? 'Đang bật' : 'Đang tắt'}
        </label>
        <button
          type="button"
          className={BTN + ' ml-auto !py-0.5 text-[12px]'}
          disabled={busy}
          onClick={() =>
            start(async () => {
              const r = await autoCleanNowAction()
              onChange(r)
              setMsg(r.message)
            })
          }
        >
          {busy ? 'Đang dọn…' : 'Dọn các mục «Dọn được ngay» bây giờ'}
        </button>
      </div>
      <p className="text-ink-2">
        App tự xoá <b className="text-good">chỉ các mục «Dọn được ngay»</b>: build và worktree của task đã merge / việc đã release, worktree đọc không ai dùng, build mồ côi, log hơn 30 ngày, và hẹn dọn .next khi khởi động lại. Không bao giờ đụng mục «Chưa nên dọn», «Đang khoá», simulator, hay thứ ngoài app. App tự quyết theo quy tắc (task đã merge chưa, có agent / build nào đang dùng, còn code chưa commit không) — không cần agent, không tốn token.
      </p>
      <div className="flex flex-wrap items-center gap-2 text-ink-2">
        Chạy 6 tiếng một lần; khi ổ máy còn dưới
        <input
          type="number"
          min={5}
          max={500}
          value={gb}
          onChange={(e) => setGb(e.target.value)}
          onBlur={() => Number(gb) !== a.minFreeGb && set({ minFreeGb: Number(gb) })}
          className="w-16 rounded-md border border-line bg-surface px-1.5 py-0.5 text-right font-mono"
          aria-label="Ngưỡng dung lượng trống (GB)"
        />
        GB trống thì 10 phút một lần.
        {a.lastAt > 0 && <span className="text-ink-3">Lần gần nhất: {new Date(a.lastAt).toLocaleString('vi-VN')}.</span>}
      </div>
      {a.history.length > 0 && (
        <details className="text-[12.5px]">
          <summary className="cursor-pointer text-ink-2">Lịch sử tự dọn ({a.history.length})</summary>
          <ul className="mt-1 flex flex-col gap-1">
            {a.history.map((h) => (
              <li key={h.at}>
                <span className="text-ink-3">{new Date(h.at).toLocaleString('vi-VN')}</span> · {size(h.bytes)} · {h.items.join(', ') || '—'}
                {h.failed.length > 0 && <span className="text-warn"> · không dọn được: {h.failed.join(' · ')}</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
      {msg && <span className="text-[12.5px] text-good">{msg}</span>}
    </section>
  )
}

const PART: Record<OutsidePart['advice'], { label: string; chip: string; dot: string }> = {
  now: { label: 'Nên dọn', chip: 'bg-good-soft text-good', dot: 'bg-good' },
  later: { label: 'Khi cần chỗ', chip: 'bg-warn-soft text-warn', dot: 'bg-warn' },
  keep: { label: 'Giữ', chip: 'bg-surface-2 text-ink-3', dot: 'bg-ink-3' },
}

/** Outside the app: which parts are worth cleaning and the commands to do it (the app does not run them). */
function OutsideParts({ parts, hint }: { parts: OutsidePart[]; hint: string }) {
  const now = parts.filter((p) => p.advice === 'now')
  const nowBytes = now.reduce((a, p) => a + p.bytes, 0)
  return (
    <details className="mt-1 text-[12px]">
      <summary className="cursor-pointer text-ink-2">
        {nowBytes > 0 ? (
          <>
            Gợi ý: <b className="text-good">nên dọn {size(nowBytes)}</b> ({now.length}/{parts.length} phần)
          </>
        ) : (
          <>Gợi ý: chưa có phần nào nên dọn ({parts.length} phần)</>
        )}
      </summary>
      <div className="mt-1.5 flex flex-col gap-1.5">
        <span className="text-ink-3">{hint} App không tự chạy các lệnh này — copy và chạy trong Terminal khi bạn chắc.</span>
        {now.length > 1 && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-ink-2">Dọn tất cả phần «Nên dọn» ({size(nowBytes)}):</span>
            <CopyButton text={now.map((p) => p.cmd).join('\n')} label="Copy lệnh" className={BTN + ' !py-0 text-[11.5px]'} />
          </div>
        )}
        <ul className="flex flex-col divide-y divide-line rounded-md border border-line">
          {parts.map((p) => (
            <li key={p.cmd} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-2 py-1.5">
              <span className={'size-2 shrink-0 rounded-full ' + PART[p.advice].dot} aria-hidden />
              <span className="w-[56px] shrink-0 text-right font-mono text-ink-2">{size(p.bytes)}</span>
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{p.label}</span>
                <span className="text-ink-3">{p.note}</span>
              </div>
              <span className={'rounded-full px-2 py-[1px] text-[11px] ' + PART[p.advice].chip}>{PART[p.advice].label}</span>
              {p.advice !== 'keep' && <CopyButton text={p.cmd} label="Copy lệnh" className={BTN_GHOST + ' !py-0 text-[11px]'} />}
            </li>
          ))}
        </ul>
      </div>
    </details>
  )
}
