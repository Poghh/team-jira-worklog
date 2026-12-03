import 'server-only'

import { desc, eq, sql } from 'drizzle-orm'

import { db } from '../db'
import { taskBatches } from '../db/schema'
import type { BatchItem, BatchSettings } from './model'

export interface Batch {
  id: number
  name: string
  source: string
  items: BatchItem[]
  settings: BatchSettings
  updatedAt: number
}

const DEFAULT_SETTINGS: BatchSettings = { epicKey: null, sprintId: null, prefixes: [], assignToMe: true }

function parse<T>(json: string, fallback: T): T {
  try {
    return JSON.parse(json) as T
  } catch {
    return fallback
  }
}

function toBatch(row: typeof taskBatches.$inferSelect): Batch {
  return {
    id: row.id,
    name: row.name,
    source: row.source,
    items: parse<BatchItem[]>(row.items, []),
    settings: { ...DEFAULT_SETTINGS, ...parse<Partial<BatchSettings>>(row.settings, {}) },
    updatedAt: row.updatedAt,
  }
}

export function getBatch(id: number): Batch | null {
  const row = db.select().from(taskBatches).where(eq(taskBatches.id, id)).get()
  return row ? toBatch(row) : null
}

export function listBatches(limit = 12) {
  return db
    .select()
    .from(taskBatches)
    .orderBy(desc(taskBatches.updatedAt))
    .limit(limit)
    .all()
    .map((r) => {
      const b = toBatch(r)
      const live = b.items.filter((i) => i.include && !(i.parentId === null && i.existingKey))
      return {
        id: b.id,
        name: b.name || b.items.find((i) => i.parentId === null)?.title || 'Lô chưa đặt tên',
        total: live.length,
        created: live.filter((i) => i.key).length,
        updatedAt: b.updatedAt,
      }
    })
}

/**
 * Saves what the review screen holds — except a Jira key, which only the
 * create step writes. An edit from a tab opened before the create must never
 * wipe the key, or a retry would create the issue a second time.
 */
export function saveBatch(input: { id?: number; name: string; source: string; items: BatchItem[]; settings: BatchSettings }): number {
  const existing = input.id ? getBatch(input.id) : null
  const keys = new Map((existing?.items ?? []).filter((i) => i.key).map((i) => [i.id, i]))
  const items = input.items.map((i) => {
    const done = keys.get(i.id)
    return done ? { ...i, key: done.key, url: done.url, error: null } : i
  })
  const values = {
    name: input.name,
    source: input.source,
    items: JSON.stringify(items),
    settings: JSON.stringify(input.settings),
    updatedAt: sql`(strftime('%s','now'))` as unknown as number,
  }
  if (existing) {
    db.update(taskBatches).set(values).where(eq(taskBatches.id, existing.id)).run()
    return existing.id
  }
  return db.insert(taskBatches).values(values).returning({ id: taskBatches.id }).get().id
}

/** Records the outcome of creating one item. */
export function recordItem(batchId: number, itemId: string, patch: Pick<BatchItem, 'key' | 'url' | 'error'>) {
  const b = getBatch(batchId)
  if (!b) return
  const items = b.items.map((i) => (i.id === itemId ? { ...i, ...patch } : i))
  db.update(taskBatches)
    .set({ items: JSON.stringify(items), updatedAt: sql`(strftime('%s','now'))` as unknown as number })
    .where(eq(taskBatches.id, batchId))
    .run()
}

export function deleteBatch(id: number) {
  db.delete(taskBatches).where(eq(taskBatches.id, id)).run()
}
