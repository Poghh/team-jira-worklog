import 'server-only'

import { getBatch, saveBatch } from '@/lib/batch/store'

import type { FeatureSteps } from './model'
import { patchFeature } from './store'
import { type PlanEdit, type PlanRow, type TeamFile, planEditKey, teamPlan } from './team-model'

/** This machine's Jira breakdown of the work (its Task board batch), as rows; null when it has none. */
export function planRows(steps: FeatureSteps): { batchId: number; rows: PlanRow[]; edits: PlanEdit[] } | null {
  const plan = steps.jiraPlan
  const b = plan ? getBatch(plan.batchId) : null
  if (!plan || !b) return null
  // Each task followed by its own subtasks: rows added later sat at the end, under whichever task came last.
  const tops = b.items.filter((i) => i.parentId === null)
  const items = [...tops.flatMap((t) => [t, ...b.items.filter((i) => i.parentId === t.id)]), ...b.items.filter((i) => i.parentId !== null && !tops.some((t) => t.id === i.parentId))]
  return {
    batchId: b.id,
    rows: items.map((i) => ({ id: i.id, parent: i.parentId === null, title: i.title, existingKey: i.existingKey, points: i.points, key: i.key, url: i.url, repo: plan.repoByItem[i.id] ?? '', include: i.include, description: i.description, after: plan.waitByItem?.[i.id] ?? [], parentOf: i.parentId })),
    edits: Object.entries(plan.edits ?? {}).flatMap(([id, e]) => {
      const i = b.items.find((x) => x.id === id)
      return i?.key ? [{ itemId: id, key: i.key, url: i.url, repo: plan.repoByItem[id] ?? '', now: { title: i.title, description: i.description, dod: i.dod, points: i.points }, next: { title: e.title, description: e.description, dod: e.dod, points: e.points }, why: e.why, at: e.at }] : []
    }),
  }
}

/** What of the breakdown teammates read (rows, keys): rewriting the team file when this changes. */
export function planSignature(steps: FeatureSteps): string {
  const p = planRows(steps)
  return p ? JSON.stringify([p.rows.map((r) => [r.id, r.key, r.title, r.include, r.repo, r.after]), p.edits.map((e) => [e.itemId, e.next.title, e.next.description, e.next.dod])]) : ''
}

/** Subtask rewrites still to decide: this machine's breakdown, or a teammate's; one decided on any machine is gone. */
export function openPlanEdits(steps: FeatureSteps, team: TeamFile[]): { edits: PlanEdit[]; from?: string } {
  const done = new Set([steps.planDone, ...team.map((m) => m.planDone)].flatMap((d) => Object.keys(d ?? {})))
  const own = planRows(steps)
  const t = own ? null : teamPlan(team)
  const edits = (own?.edits ?? t?.edits ?? []).filter((e) => !done.has(planEditKey(e)))
  return t ? { edits, from: t.member } : { edits }
}

/**
 * Rewrites a teammate decided on their machine (their status file): off this machine's breakdown, and the batch
 * takes the new content of the ones they wrote to Jira — as if decided here. True when anything changed.
 */
export function absorbTeamPlanDone(featureId: number, steps: FeatureSteps, team: TeamFile[]): boolean {
  const plan = steps.jiraPlan
  if (!plan?.edits) return false
  const done: NonNullable<FeatureSteps['planDone']> = Object.assign({}, ...team.map((m) => m.planDone ?? {}))
  const hit = Object.entries(plan.edits).filter(([id, e]) => done[planEditKey({ itemId: id, at: e.at })])
  if (!hit.length) return false
  const applied = new Set(hit.filter(([id, e]) => done[planEditKey({ itemId: id, at: e.at })].apply).map(([id]) => id))
  const b = getBatch(plan.batchId)
  if (b && applied.size) {
    saveBatch({ id: b.id, name: b.name, source: b.source, settings: b.settings, items: b.items.map((i) => { const e = plan.edits![i.id]; return applied.has(i.id) && e ? { ...i, title: e.title, description: e.description, dod: e.dod, points: e.points ?? i.points } : i }) })
  }
  const edits = { ...plan.edits }
  for (const [id] of hit) delete edits[id]
  patchFeature(featureId, { steps: JSON.stringify({ ...steps, jiraPlan: { ...plan, edits } }) })
  return true
}
