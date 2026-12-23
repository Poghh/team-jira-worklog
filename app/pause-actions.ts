'use server'

import { type PauseState, pauseEverything, pauseState, resumeEverything } from '@/lib/pause'
import { type ServerHealth, serverHealth } from '@/lib/server-health'

export interface PauseView {
  paused: PauseState | null
  /** Agents / review rounds running now (what pausing would stop). */
  running: number
  /** What waits in line (starts on «Chạy lại»). */
  waiting: number
  /** The app server: memory, and the work a restart would cut off (local only, no external API). */
  server: ServerHealth
}

async function counts(): Promise<{ running: number; waiting: number; server: ServerHealth }> {
  const { runningAgents, tasksWithQueue } = await import('@/lib/modules/coding/store')
  const { roundsIn } = await import('@/lib/modules/code-review/store')
  return { running: runningAgents().length + roundsIn(['preparing', 'running']).length, waiting: tasksWithQueue().length + roundsIn(['queued']).length, server: await serverHealth() }
}

export async function pauseViewAction(): Promise<PauseView> {
  return { paused: pauseState(), ...(await counts()) }
}

/** Before shutting the machine down / putting it to sleep (see `pauseEverything`). */
export async function pauseAllAction(): Promise<PauseView & { message: string }> {
  const stopped = await pauseEverything()
  return { paused: pauseState(), ...(await counts()), message: stopped.length ? `Đã dừng: ${stopped.join(', ')}.` : 'Không có gì đang chạy — đã khoá, không việc nào tự chạy cho tới khi bấm «Chạy lại».' }
}

export async function resumeAllAction(): Promise<PauseView & { message: string }> {
  const { getCodingConfig } = await import('@/lib/modules/coding/config')
  const { rootProblem } = await import('@/lib/storage')
  const why = rootProblem(getCodingConfig().worktreeRoot)
  if (why) return { paused: pauseState(), ...(await counts()), message: why }
  await resumeEverything()
  const c = await counts()
  return { paused: null, ...c, message: c.waiting ? `Chạy lại — ${c.waiting} việc trong hàng đợi tự chạy dần (theo số agent tối đa).` : 'Đã chạy lại — không có việc nào chờ.' }
}
