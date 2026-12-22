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
