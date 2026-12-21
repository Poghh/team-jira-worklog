'use client'

import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'

import type { MateHold, TaskView } from '@/lib/modules/coding/store'
import { TASK_STATE_LABEL, type TaskState } from '@/lib/modules/coding/model'

import { Ago, BTN, BTN_PRI } from '../../../code-review/ui'
import { handBackAction, reclaimAction, resumeFromMateAction } from '../../actions'

const stateLabel = (s: string) => TASK_STATE_LABEL[s as TaskState] ?? s

/**
 * Who works the task between two machines. On the machine that took it over: «Trả lại cho …» when done helping, or
 * «Nhận lại» after. On the owner's: the teammate still on it, or gave it back — then «Làm tiếp» from their copy.
 */
export function HandBackBanner({ task: t, hold, running, onChanged }: { task: TaskView; hold?: MateHold | null; running: boolean; onChanged: () => Promise<void> | void }) {
  const router = useRouter()
  const [busy, start] = useTransition()
  const [msg, setMsg] = useState('')
  const run = (act: () => Promise<{ ok: boolean; message: string }>, ask?: string) => {
    if (ask && !window.confirm(ask)) return
    start(async () => {
      const r = await act()
      setMsg(r.message)
      await onChanged()
      router.refresh()
    })
  }
  const owner = t.fromTeam ? t.fromTeam.split(':')[0] : ''
  const note = msg ? <span className="basis-full text-[12px] text-ink-2">{msg}</span> : null

  // This machine took it over and gave it back.
  if (owner && t.handedBack)
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-surface-2 px-3 py-2 text-[12.5px]">
        <span className="min-w-0 flex-1">
          Đã trả lại task cho <b>{t.handedBack.to}</b> <Ago epoch={Math.floor(Date.parse(t.handedBack.at) / 1000)} /> — agent ở máy này không chạy nữa.
        </span>
        <button type="button" className={BTN} disabled={busy} onClick={() => run(() => reclaimAction(t.id), `Nhận lại task này về máy bạn?\n\nBáo ${owner} trước để hai máy không cùng chạy agent.`)}>
          Nhận lại
        </button>
        {note}
      </div>
    )
  // This machine took it over and is still on it.
  if (owner)
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-md border border-blue/40 bg-blue-soft px-3 py-2 text-[12.5px]">
        <span className="min-w-0 flex-1">
          Bạn đang làm tiếp task của <b>{owner}</b>. Hỗ trợ xong thì trả lại để {owner} làm tiếp từ bản của bạn.
        </span>
        <button
          type="button"
          className={BTN_PRI}
          disabled={busy || running}
          title={running ? 'Agent đang chạy — đợi xong rồi trả lại' : undefined}
          onClick={() => run(() => handBackAction(t.id), `Trả lại task cho ${owner}?\n\n${t.mode === 'code' ? 'Code phải đã commit và push hết. ' : ''}Agent ở máy bạn dừng hẳn; ${owner} bấm «Làm tiếp» để làm tiếp từ bản của bạn (kết quả và trao đổi gần nhất đi kèm).`)}
        >
          Trả lại cho {owner}
        </button>
        {note}
      </div>
    )
  if (!hold || hold.resumed) return null
  // A teammate gave this machine's task back.
  if (hold.handedBack)
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-md border border-good/40 bg-good-soft px-3 py-2 text-[12.5px]">
        <span className="min-w-0 flex-1">
          <b>{hold.member}</b> đã trả lại task <Ago epoch={Math.floor(Date.parse(hold.handedBack) / 1000)} /> (bên họ: {stateLabel(hold.state)}).
          {hold.summary && <span className="mt-0.5 block text-ink-2">Kết quả gần nhất: {hold.summary.length > 300 ? `${hold.summary.slice(0, 300)}…` : hold.summary}</span>}
        </span>
        <button type="button" className={BTN_PRI} disabled={busy || running} onClick={() => run(() => resumeFromMateAction(t.id))}>
          Làm tiếp từ bản của {hold.member}
        </button>
        {note}
      </div>
    )
  // A teammate is on it now: the owner decides to take it back — no click needed on their side.
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-warn/40 bg-warn-soft px-3 py-2 text-[12.5px]">
      <span className="min-w-0 flex-1">
        <b>{hold.member}</b> đang làm tiếp task này trên máy họ (bên họ: {stateLabel(hold.state)}{hold.updatedAt ? <> · <Ago epoch={hold.updatedAt} /></> : null}).
        {hold.summary && <span className="mt-0.5 block text-ink-2">Kết quả gần nhất: {hold.summary.length > 300 ? `${hold.summary.slice(0, 300)}…` : hold.summary}</span>}
      </span>
      <button
        type="button"
        className={BTN_PRI}
        disabled={busy || running}
        onClick={() => run(() => resumeFromMateAction(t.id), `Nhận task về làm tiếp ở máy bạn?\n\nKhông cần ${hold.member} bấm gì: máy ${hold.member} tự dừng task này khi Drive đồng bộ file trạng thái. ${t.mode === 'code' ? `Code ${hold.member} chưa push thì chưa về được — nên nhắn ${hold.member} push trước. ` : ''}Agent bên bạn mở phiên mới, kèm kết quả và trao đổi gần nhất của ${hold.member}.`)}
      >
        Nhận về làm tiếp
      </button>
      {note}
    </div>
  )
}
