import 'server-only'

import { eq } from 'drizzle-orm'

import { db } from '@/lib/db'
import { settings } from '@/lib/db/schema'

import type { Stage } from './stages'

/**
 * The model each stage really ran with last (the CLI's own report in the turn's log): what a short name such as
 * «opus» resolved to, shown next to the model picker so the user sees which version the agents use.
 */
const KEY = 'mod:coding:modelSeen'

export type ModelSeen = Partial<Record<Stage, { model: string; at: number }>>

export function getModelSeen(): ModelSeen {
  try {
    return JSON.parse(db.select().from(settings).where(eq(settings.key, KEY)).get()?.value || '{}') as ModelSeen
  } catch {
    return {}
  }
}

/** The model the CLI says it started with («system / init» line of a stream-json log). */
export function modelOfLog(log: string): string {
  for (const l of log.split('\n')) {
    if (!l.includes('"subtype":"init"')) continue
    try {
      const e = JSON.parse(l) as { type?: string; subtype?: string; model?: string }
      if (e.type === 'system' && e.subtype === 'init' && e.model) return e.model
    } catch {}
  }
  return ''
}

export function noteModelSeen(stage: Stage, log: string) {
  const model = modelOfLog(log)
  if (!model) return
  const seen = getModelSeen()
  if (seen[stage]?.model === model) return
  const at = Math.floor(Date.now() / 1000)
  const value = JSON.stringify({ ...seen, [stage]: { model, at } })
  db.insert(settings).values({ key: KEY, value, updatedAt: at }).onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: at } }).run()
}
