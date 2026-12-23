'use client'

import Link from 'next/link'
import { useEffect, useState, useTransition } from 'react'

import { ALL_READONLY, type StorageItem } from '@/lib/storage-ids'

import { BTN, BTN_GHOST, BTN_PRI, CARD } from '../../m/code-review/ui'
import { ConfirmDialog } from '../../m/coding/confirm'
import { type StorageView, cleanAction, measureAction, storageViewAction } from './actions'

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

  // Only while a measure runs, every 15 s (local disk only).
  useEffect(() => {
    if (!v.measuring) return
    const t = setInterval(() => void storageViewAction().then(setV), 15_000)
    return () => clearInterval(t)
  }, [v.measuring])

  const measure = () => start(async () => setV(await measureAction()))
  const clean = (it: StorageItem) =>
    start(async () => {
      const res = await cleanAction(it.id)
      setV(res)
      if (res.ok) {
        setAsk(null)
        setMsg(res.message)
        setError('')
      } else setError(res.message)
    })

  const free = r ? r.items.filter((x) => x.action && !x.locked).reduce((a, x) => a + (x.group === 'logs' ? (x.freeable ?? 0) : x.group === 'sim' || x.group === 'next' ? 0 : x.bytes), 0) : 0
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
        {r && free > 0 && <div className="text-[13px] text-ink-2">Dọn được ngay bằng các nút dưới đây: khoảng <b>{size(free)}</b> (chưa tính .next và simulator).</div>}
        {msg && <div className="text-[12.5px] text-good">{msg}</div>}
      </section>

      {r && <DriveCard root={r.root} drive={r.drive} />}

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
                      <div className="h-2.5 rounded-r-[4px] bg-accent" style={{ width: `${Math.max(1, (total / max) * 100)}%` }} />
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
                <span className="w-[72px] shrink-0 text-right font-mono text-ink-2">{size(it.bytes)}</span>
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="font-medium">{it.label}</span>
                  <span className="text-[12px] text-ink-3">{it.detail}</span>
                  {it.hint && <span className="text-[12px] text-ink-2">{it.hint}</span>}
                  {it.group === 'logs' && (it.freeable ?? 0) > 0 && <span className="text-[12px] text-ink-2">Log hơn 30 ngày: {size(it.freeable ?? 0)}</span>}
                </div>
                {it.locked ? (
                  <span className="rounded-full bg-surface-2 px-2 py-[1px] text-[12px] text-ink-3">🔒 {it.locked}</span>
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
            ask.action === 'sim'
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
        <li>Worktree cũ hiện ở nhóm «Worktree và build của task» với nút «Chuyển sang thư mục mới»: gỡ ở chỗ cũ (nhánh giữ nguyên), lượt agent sau app tạo lại trên ổ rời.</li>
        <li>Rút ổ ra: app tự tạm dừng mọi agent (việc đang dở xếp hàng lại) và không tạo worktree ở chỗ khác. Cắm lại: app tự chạy tiếp. Tốt nhất bấm «⏸ Tạm dừng agent» trước khi rút.</li>
        <li>Database, log và cache của app vẫn ở trên máy — chúng nhỏ, và app cần chúng cả khi không cắm ổ.</li>
        <li>Xcode DerivedData của bạn (không phải của agent) chuyển được trong Xcode → Settings → Locations → Derived Data → Custom; rút ổ thì Xcode tự build lại ở chỗ mặc định.</li>
      </ul>
    </section>
  )
}
