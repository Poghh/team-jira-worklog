import type { AgentResult } from './model'

/**
 * The cases a turn wrote over the ones the task had. Each stays in its place, new ones go last: a list being tested must
 * not move under the tester. One left out of the answer stays; an auto case keeps its run.
 */
export function mergeCases(old: AgentResult['cases'], now: AgentResult['cases'], drop: string[] = []): AgentResult['cases'] {
  const key = (t: string) => t.trim().toLowerCase()
  const had = new Set(old.map((c) => key(c.title)))
  const got = new Map(now.map((c) => [key(c.title), c]))
  const gone = new Set(drop.map(key))
  return [
    ...old.flatMap((o) => {
      const c = got.get(key(o.title))
      if (c) return [{ ...c, kind: o.kind, needs: c.needs.length ? c.needs : o.needs, command: c.command || o.command, result: c.result ?? o.result, needsProxy: c.needsProxy ?? o.needsProxy }]
      return gone.has(key(o.title)) ? [] : [o]
    }),
    ...now.filter((c) => !had.has(key(c.title))),
  ]
}
