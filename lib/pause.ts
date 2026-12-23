import 'server-only'

import { eq } from 'drizzle-orm'

import { db } from '@/lib/db'
import { settings } from '@/lib/db/schema'

/**
 * The whole app's agents paused (before shutting the machine down / putting it to sleep): nothing new starts — a
 * click, a queue, a tick — and what was running was stopped and put back in line. Kept in the DB, so it holds
 * across a restart until the user resumes.
 */
const KEY = 'app:paused'

export interface PauseState {
  /** When it was paused (ms). */
  at: number
  /** What was stopped and put back in line, for the banner. */
  stopped: string[]
  /** Why, when the app paused by itself ('' = the user did): the removable drive with the worktrees was unplugged. */
  reason?: string
  /** drive: resumed by itself when that drive is back. eject: paused to unplug it — turns into «drive» once it is out. */
  auto?: 'drive' | 'eject'
}

export function pauseState(): PauseState | null {
  try {
    const v = db.select().from(settings).where(eq(settings.key, KEY)).get()?.value
    return v ? (JSON.parse(v) as PauseState) : null
  } catch {
    return null
  }
}

export const isPaused = () => pauseState() !== null

export function setPauseState(v: PauseState | null) {
  if (!v) {
    db.delete(settings).where(eq(settings.key, KEY)).run()
    return
  }
  const value = JSON.stringify(v)
  db.insert(settings).values({ key: KEY, value }).onConflictDoUpdate({ target: settings.key, set: { value } }).run()
}

export const PAUSED_MSG = 'App đang tạm dừng — việc này đã xếp hàng, tự chạy khi bạn bấm «Chạy lại».'

/**
 * Nothing new starts, and what runs is stopped and put back in line — Coding turns carry on where they were,
 * self-reviews and Code review rounds run again, chat replies are sent again by hand.
 */
export async function pauseEverything(o: { reason?: string; auto?: 'drive' | 'eject' } = {}): Promise<string[]> {
  const at = Date.now()
  // Set first: a tick / click meanwhile queues instead of starting.
  setPauseState({ at, stopped: [], ...o })
  const { pauseCodingAgents } = await import('@/lib/modules/coding/runner')
  const { pauseDiscuss } = await import('@/lib/modules/coding/discuss')
  const { pauseRounds } = await import('@/lib/modules/code-review/runner')
  const { pauseChats } = await import('@/lib/modules/code-review/chat')
  const tasks = await pauseCodingAgents()
  const rounds = await pauseRounds()
  const chats = (await pauseDiscuss()) + (await pauseChats())
  const stopped = [...tasks, ...(rounds ? [`${rounds} vòng Code review`] : []), ...(chats ? [`${chats} câu trả lời trao đổi (gửi lại sau)`] : [])]
  setPauseState({ at, stopped, ...o })
  return stopped
}

export async function resumeEverything() {
  setPauseState(null)
  const { ensureCodingTicker } = await import('@/lib/modules/coding/runner')
  const { ensureTicker } = await import('@/lib/modules/code-review/runner')
  ensureCodingTicker()
  ensureTicker()
}

/**
 * The worktree folder on a removable drive: unplugged → everything paused by itself (an agent there would fail, a
 * new worktree must not be made elsewhere); plugged back → resumed, when the pause was this one. Each tick, cheap.
 */
export async function watchDrive() {
  const { getCodingConfig } = await import('@/lib/modules/coding/config')
  const { driveOf } = await import('@/lib/storage')
  const d = driveOf(getCodingConfig().worktreeRoot)
  const p = pauseState()
  if (d.name && !d.mounted && !p) await pauseEverything({ reason: `Ổ «${d.name}» chứa worktree đã rút ra — app tự tạm dừng, cắm lại thì tự chạy tiếp.`, auto: 'drive' })
  // Paused to unplug, and now it is out: plugged back, it carries on by itself.
  else if (p?.auto === 'eject' && d.name && !d.mounted) setPauseState({ ...p, auto: 'drive', reason: `Ổ «${d.name}» đã rút — cắm lại thì app tự chạy tiếp.` })
  else if (p?.auto === 'drive' && (!d.name || d.mounted)) await resumeEverything()
}
