import 'server-only'

/** Item id → PR head sha / count of new replies, as last read from GitHub. */
export interface Updates {
  /** Item id → PR head sha, when it moved past the latest round. */
  commits: Record<number, string>
  /** Item id → comments by other people since the discussion was last read. */
  replies: Record<number, number>
}

/**
 * The last GitHub check of the tracked PRs, kept in the server process so the
 * list draws with it straight away — rows land in their group on the first
 * paint instead of jumping once the fresh check returns.
 */
const store = globalThis as unknown as { __crUpdates?: Updates }

export const lastUpdates = (): Updates => store.__crUpdates ?? { commits: {}, replies: {} }

export function rememberUpdates(u: Updates) {
  store.__crUpdates = u
}
