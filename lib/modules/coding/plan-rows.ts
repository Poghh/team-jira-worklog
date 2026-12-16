import 'server-only'

import { getBatch } from '@/lib/batch/store'

import type { FeatureSteps } from './model'
import type { PlanEdit, PlanRow } from './team-model'

/** This machine's Jira breakdown of the work (its Task board batch), as rows; null when it has none. */
export function planRows(steps: FeatureSteps): { batchId: number; rows: PlanRow[]; edits: PlanEdit[] } | null {
  const plan = steps.jiraPlan
  const b = plan ? getBatch(plan.batchId) : null
  if (!plan || !b) return null
  return {
    batchId: b.id,
    rows: b.items.map((i) => ({ id: i.id, parent: i.parentId === null, title: i.title, existingKey: i.existingKey, points: i.points, key: i.key, url: i.url, repo: plan.repoByItem[i.id] ?? '', include: i.include, description: i.description, after: plan.waitByItem?.[i.id] ?? [] })),
    edits: Object.entries(plan.edits ?? {}).flatMap(([id, e]) => {
      const i = b.items.find((x) => x.id === id)
      return i?.key ? [{ itemId: id, key: i.key, url: i.url, repo: plan.repoByItem[id] ?? '', now: { title: i.title, description: i.description, dod: i.dod, points: i.points }, next: { title: e.title, description: e.description, dod: e.dod, points: e.points }, why: e.why }] : []
    }),
  }
}

/** What of the breakdown teammates read (rows, keys): rewriting the team file when this changes. */
export function planSignature(steps: FeatureSteps): string {
  const p = planRows(steps)
  return p ? JSON.stringify([p.rows.map((r) => [r.id, r.key, r.title, r.include, r.repo, r.after]), p.edits.map((e) => [e.itemId, e.next.title, e.next.description, e.next.dod])]) : ''
}
