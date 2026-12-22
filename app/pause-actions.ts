'use server'

import { type PauseState, pauseState, setPauseState } from '@/lib/pause'

export interface PauseView {
  paused: PauseState | null
  /** Agents / review rounds running now (what pausing would stop). */
  running: number
  /** What waits in line (starts on «Chạy lại»). */
  waiting: number
}

async function counts(): Promise<{ running: number; waiting: number }> {
  const { runningAgents, tasksWithQueue } = await import('@/lib/modules/coding/store')
  const { roundsIn } = await import('@/lib/modules/code-review/store')
  return { running: runningAgents().length + roundsIn(['preparing', 'running']).length, waiting: tasksWithQueue().length + roundsIn(['queued']).length }
}

export async function pauseViewAction(): Promise<PauseView> {
  return { paused: pauseState(), ...(await counts()) }
}

/**
 * Before shutting the machine down / putting it to sleep: nothing new starts, and what runs is stopped and put back
 * in line — Coding turns carry on where they were, self-reviews and Code review rounds run again, chat replies are
 * sent again by hand.
 */
export async function pauseAllAction(): Promise<PauseView & { message: string }> {
  const at = Date.now()
  // Set first: a tick / click meanwhile queues instead of starting.
  setPauseState({ at, stopped: [] })
  const { pauseCodingAgents } = await import('@/lib/modules/coding/runner')
  const { pauseDiscuss } = await import('@/lib/modules/coding/discuss')
  const { pauseRounds } = await import('@/lib/modules/code-review/runner')
  const { pauseChats } = await import('@/lib/modules/code-review/chat')
  const tasks = await pauseCodingAgents()
  const rounds = await pauseRounds()
  const chats = (await pauseDiscuss()) + (await pauseChats())
  const stopped = [...tasks, ...(rounds ? [`${rounds} vòng Code review`] : []), ...(chats ? [`${chats} câu trả lời trao đổi (gửi lại sau)`] : [])]
  setPauseState({ at, stopped })
  return { paused: pauseState(), ...(await counts()), message: stopped.length ? `Đã dừng: ${stopped.join(', ')}.` : 'Không có gì đang chạy — đã khoá, không việc nào tự chạy cho tới khi bấm «Chạy lại».' }
}

export async function resumeAllAction(): Promise<PauseView & { message: string }> {
  setPauseState(null)
  const { ensureCodingTicker } = await import('@/lib/modules/coding/runner')
  const { ensureTicker } = await import('@/lib/modules/code-review/runner')
  ensureCodingTicker()
  ensureTicker()
  const c = await counts()
  return { paused: null, ...c, message: c.waiting ? `Chạy lại — ${c.waiting} việc trong hàng đợi tự chạy dần (theo số agent tối đa).` : 'Đã chạy lại — không có việc nào chờ.' }
}
