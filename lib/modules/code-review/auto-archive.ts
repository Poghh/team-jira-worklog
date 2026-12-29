import 'server-only'

import { getRepo } from './config'
import { forgeOf } from '../forge'
import { pullState } from '../forge/review'
import { findBranchItem, findPrItem, getItem, hasLiveRound, patchItem } from './store'

/**
 * A review is archived by itself once its PRs are merged — nobody has to come
 * to Code review to click «Lưu trữ». Every PR it follows (the main one and the
 * linked ones) must be merged. Not when a round is running, nor when the review
 * was touched after the merge (opened again by hand, a round started on it):
 * that was on purpose.
 */

/** PR → when it was last asked (merged ones are not asked again). At most once every 10 minutes per PR. */
const asked = ((globalThis as { __crMergeAsked?: Map<string, { at: number; mergedAt: string | null }> }).__crMergeAsked ??= new Map())

async function mergedAt(repoId: string, number: number, known: Map<string, string>): Promise<string | null> {
  const key = `${repoId}#${number}`
  if (known.has(key)) return known.get(key)!
  const hit = asked.get(key)
  if (hit?.mergedAt || (hit && Date.now() - hit.at < 10 * 60_000)) return hit.mergedAt
  const repo = getRepo(repoId)
  if (!repo || !forgeOf(repo)) return null
  try {
    const s = await pullState(repo, number)
    asked.set(key, { at: Date.now(), mergedAt: s.mergedAt })
    return s.mergedAt
  } catch {
    return null
  }
}

/** `known`: PRs already known merged («repoId#number» → merged at, ISO), so they are not asked again. */
export async function archiveIfMerged(itemId: number, known = new Map<string, string>()): Promise<boolean> {
  const item = getItem(itemId)
  if (!item || item.status !== 'open' || item.kind !== 'pr' || !item.prNumber || hasLiveRound(item.id)) return false
  const prs = new Map<string, { repoId: string; number: number }>()
  for (const p of [{ repoId: item.repoId, prNumber: item.prNumber }, ...item.links])
    if (p.prNumber) prs.set(`${p.repoId}#${p.prNumber}`, { repoId: p.repoId, number: p.prNumber })
  let last = 0
  for (const p of prs.values()) {
    const at = await mergedAt(p.repoId, p.number, known)
    if (!at) return false
    last = Math.max(last, Math.floor(Date.parse(at) / 1000))
  }
  if (item.updatedAt > last) return false
  patchItem(item.id, { status: 'archived' })
  return true
}

/**
 * For the Coding module, when a task's PR is seen merged: its review (and the
 * self-review of its branch, which has no PR) is archived. Local reads only,
 * plus a GitHub read for a linked PR of another repo not known yet.
 */
export async function archiveMergedTask(repoId: string, prNumber: number, mergedAtIso: string, branch: string): Promise<void> {
  const known = new Map([[`${repoId}#${prNumber}`, mergedAtIso]])
  const item = findPrItem(repoId, prNumber)
  if (item) await archiveIfMerged(item.id, known).catch(() => false)
  const self = branch ? findBranchItem(repoId, branch) : null
  if (self && !hasLiveRound(self.id) && self.updatedAt <= Math.floor(Date.parse(mergedAtIso) / 1000)) patchItem(self.id, { status: 'archived' })
}
