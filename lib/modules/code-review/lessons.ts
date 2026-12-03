import 'server-only'

import { and, desc, eq, sql } from 'drizzle-orm'

import { db } from '@/lib/db'
import { reviewLessons } from '@/lib/db/schema'

/**
 * Lessons: what Copilot or a colleague caught on an earlier PR that this
 * module's review missed, kept per repo as one general sentence and fed to
 * every later code review of that repo (see `lessonsBlock` in prompts.ts).
 */
export interface Lesson {
  id: number
  repoId: string
  text: string
  sourceUrl: string
  sourceTitle: string
  itemId: number | null
  createdAt: number
}

/** Newest first. Capped so the prompt stays readable; older ones are still kept. */
export const LESSONS_IN_PROMPT = 40

const touch = sql`(strftime('%s','now'))` as unknown as number

export function listLessons(repoId?: string): Lesson[] {
  const q = db.select().from(reviewLessons)
  const rows = repoId ? q.where(eq(reviewLessons.repoId, repoId)).orderBy(desc(reviewLessons.updatedAt)).all() : q.orderBy(desc(reviewLessons.updatedAt)).all()
  return rows.map((r) => ({
    id: r.id,
    repoId: r.repoId,
    text: r.text,
    sourceUrl: r.sourceUrl,
    sourceTitle: r.sourceTitle,
    itemId: r.itemId,
    createdAt: r.createdAt,
  }))
}

/** One lesson per source comment: saving again from the same comment rewrites it. */
export function saveLesson(input: { repoId: string; text: string; sourceUrl?: string; sourceTitle?: string; itemId?: number | null }): number {
  const text = input.text.trim().replace(/\s+/g, ' ')
  const sourceUrl = input.sourceUrl?.trim() ?? ''
  const existing = sourceUrl
    ? db
        .select({ id: reviewLessons.id })
        .from(reviewLessons)
        .where(and(eq(reviewLessons.repoId, input.repoId), eq(reviewLessons.sourceUrl, sourceUrl)))
        .get()
    : undefined
  if (existing) {
    db.update(reviewLessons).set({ text, updatedAt: touch }).where(eq(reviewLessons.id, existing.id)).run()
    return existing.id
  }
  return db
    .insert(reviewLessons)
    .values({ repoId: input.repoId, text, sourceUrl, sourceTitle: input.sourceTitle?.trim() ?? '', itemId: input.itemId ?? null })
    .returning({ id: reviewLessons.id })
    .get().id
}

export function updateLesson(id: number, text: string) {
  db.update(reviewLessons).set({ text: text.trim().replace(/\s+/g, ' '), updatedAt: touch }).where(eq(reviewLessons.id, id)).run()
}

export function deleteLesson(id: number) {
  db.delete(reviewLessons).where(eq(reviewLessons.id, id)).run()
}
