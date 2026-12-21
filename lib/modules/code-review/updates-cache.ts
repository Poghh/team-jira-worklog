import 'server-only'

import type { ItemSummary } from './model'

/** Item id → PR head sha / count of new replies, as last read from GitHub. */
export interface Updates {
  /** Item id → PR head sha, when it moved past the latest round. */
  commits: Record<number, string>
  /** Item id → comments by other people since the discussion was last read. */
  replies: Record<number, number>
  /** Items archived by this check: their PRs are merged. */
  archived?: number[]
}

/**
 * The last GitHub check of the tracked PRs, kept in the server process so the
 * list draws with it straight away — rows land in their group on the first
 * paint instead of jumping once the fresh check returns.
 */
const store = globalThis as unknown as { __crUpdatesV2?: { at: number; value: Updates } }

/**
 * What is still true of the last check: a commit already reviewed, or replies
 * read since (opening a PR's page reads its discussion), no longer count.
 */
export function lastUpdates(items: ItemSummary[]): Updates {
  const c = store.__crUpdatesV2
  const out: Updates = { commits: {}, replies: {} }
  if (!c?.value?.commits || !c.value.replies) return out
  for (const i of items) {
    const sha = c.value.commits[i.id]
    if (sha && i.latest?.headSha !== sha) out.commits[i.id] = sha
    const n = c.value.replies[i.id]
    if (n && !(i.seenAt && i.seenAt >= c.at)) out.replies[i.id] = n
  }
  return out
}

/** The last stored value, for keeping a repo's rows when its check fails this time. */
export const previousUpdates = (): Updates => store.__crUpdatesV2?.value ?? { commits: {}, replies: {} }

export function rememberUpdates(u: Updates) {
  store.__crUpdatesV2 = { at: Math.floor(Date.now() / 1000), value: u }
}

/** The PR's discussion was just read: its replies are no longer new. */
export function forgetReplies(itemId: number) {
  const c = store.__crUpdatesV2
  if (c) delete c.value.replies[itemId]
}
