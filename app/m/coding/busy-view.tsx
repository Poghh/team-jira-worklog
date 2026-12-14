'use client'

import type { BusyJob } from '@/lib/modules/coding/busy'
import { useEffect, useState } from 'react'

import { busyBuildsAction } from './actions'
import { Help } from './help'

const mins = (s: number) => (s >= 60 ? `${Math.floor(s / 60)} phút` : `${s}s`)

/**
 * «Another build is running — wait a bit»: xcodebuild / cargo / the Xcode app
 * building now on this Mac, other than this task's own (`own` = its worktree
 * folder name). Polled while shown. `onBusy` tells the parent, to hold its buttons.
 */
export function BusyNote({ own, onBusy }: { own?: string; onBusy?: (busy: boolean) => void }) {
  const [jobs, setJobs] = useState<BusyJob[]>([])
  useEffect(() => {
    let alive = true
    const tick = () =>
      void busyBuildsAction().then((r) => {
        if (!alive) return
        const others = (r.jobs ?? []).filter((j) => !own || j.worktree !== own)
        setJobs(others)
        onBusy?.(others.length > 0)
      })
    tick()
    const id = setInterval(tick, 6000)
    return () => {
      alive = false
      clearInterval(id)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [own])
  if (!jobs.length) return null
  return (
    <div role="status" className="flex flex-wrap items-start gap-1.5 rounded-md border border-warn/50 bg-warn-soft/40 px-3 py-1.5 text-[12.5px]">
      <span className="font-semibold text-warn">⏳ Đang có tiến trình build khác chạy — chờ xíu rồi bấm:</span>
      <span className="text-ink-2">
        {jobs.map((j) => `${j.what}${j.worktree ? ` (${j.worktree})` : ''}${j.secs ? ` · ${mins(j.secs)}` : ''}`).join('; ')}
      </span>
      <Help text="App xem các tiến trình xcodebuild, cargo và Xcode đang build trên máy Mac (của agent, của task khác, hay chính bạn build trong Xcode). Chạy chồng hai ba bản build dễ đơ máy, nên nút chạy sẽ hỏi lại; vẫn muốn chạy thì bấm «Vẫn chạy». Khung này tự cập nhật, mất khi build kia xong." />
    </div>
  )
}
