/*
 * A work mocks up the same app several times; each merged mockup task is checked against the description on its own,
 * so one changed screen came back once per task. Said once: the item naming the most screens speaks for those whose
 * screens it already names (`also`: their tasks), and settling it settles them. Pure.
 */
interface Item {
  taskId: number
  kind: string
  mockupChange?: { repoId: string; screens: string[]; diff: string }
  also?: number[]
}

export function mockupOnce<T extends Item>(items: T[]): T[] {
  // The widest first; of equals, the longest diff: it is counted from the oldest description, so it holds the others'.
  const wide = items.filter((x) => x.kind === 'act' && x.mockupChange).sort((a, b) => b.mockupChange!.screens.length - a.mockupChange!.screens.length || b.mockupChange!.diff.length - a.mockupChange!.diff.length)
  const kept: Array<{ item: T; also: number[] }> = []
  for (const x of wide) {
    const by = kept.find((k) => k.item.mockupChange!.repoId === x.mockupChange!.repoId && x.mockupChange!.screens.every((s) => k.item.mockupChange!.screens.includes(s)) && (x.mockupChange!.screens.length > 0 || !k.item.mockupChange!.screens.length))
    if (by) by.also.push(x.taskId)
    else kept.push({ item: x, also: [] })
  }
  return items.flatMap((x) => {
    if (x.kind !== 'act' || !x.mockupChange) return [x]
    const k = kept.find((y) => y.item === x)
    return k ? [k.also.length ? { ...x, also: k.also } : x] : []
  })
}

/**
 * A redone mockup the user settled («Chốt mockup làm lại» / an option chosen), nothing asked of its agent since —
 * apart from the final shots of the option chosen («[Chốt mockup]»), which that choice itself starts.
 */
export function remockSettled(at: string | undefined, msgs: Array<{ role: string; body: string; createdAt: number }>): boolean {
  const t = at ? Math.floor(Date.parse(at) / 1000) : NaN
  return Number.isFinite(t) && !msgs.some((m) => m.role === 'user' && m.createdAt >= t && !m.body.startsWith('[Chốt mockup]'))
}
