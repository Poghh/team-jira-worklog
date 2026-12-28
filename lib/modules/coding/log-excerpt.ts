/** What the agent concluded from a log, by the first line of its answer; `why`: the rest of that line. Null: not clear from the log. */
export function logVerdict(summary: string): { verdict: 'pass' | 'fail'; why: string } | null {
  const m = /^[\s*#>]*KẾT LUẬN\s*:\s*\**\s*(PASS|FAIL)\b\**\s*[—–:.-]*\s*(.*)/i.exec(summary)
  return m ? { verdict: m[1]!.toLowerCase() as 'pass' | 'fail', why: m[2]!.replace(/\*\*/g, '').trim() } : null
}

/*
 * The part of a recorded app log an agent reads. One warning can repeat hundreds
 * of times and fill the whole excerpt before the test itself begins, so each kind
 * of problem is shown a few times and counted, and what does not fit is dropped by
 * importance, never by "the rest of the test".
 */

const PROBLEM = /\bERROR\b|\bWARN\b|panicked/
const SHOWN = 3
const LINE = 600

/** The same message with other ids, times, numbers: one kind. */
const kindOf = (l: string) =>
  l
    .replace(/^(\[nse\] )?\S+Z\s+/, '')
    .replace(/[^\s"'(){}=,]*\d[^\s"'(){}=,]*/g, '#')
    .slice(0, 110)

export function excerptOf(text: string, cap = 48_000): string {
  const lines = text.split('\n').filter(Boolean)
  const kinds = new Map<string, number[]>()
  const marked: number[] = []
  const steps: number[] = []
  lines.forEach((l, i) => {
    if (l.includes('DEBUG-TEMP')) marked.push(i)
    else if (PROBLEM.test(l)) kinds.set(kindOf(l), [...(kinds.get(kindOf(l)) ?? []), i])
    // The app's own lines: which screen, which account, what it did.
    else if (/\bINFO\s+elementx\b/.test(l)) steps.push(i)
  })
  const near = (i: number) => [i - 1, i, i + 1].filter((k) => k >= 0 && k < lines.length)
  // First ones and the last one of a kind: it may start before the test and still happen in it.
  const shown = [...kinds.values()].map((at) => (at.length <= SHOWN ? at : [...at.slice(0, SHOWN - 1), at.at(-1)!]))
  const tail = lines.map((_, i) => i).slice(-120)
  const cost = (i: number) => Math.min(lines[i]!.length, LINE) + 4
  const pick = new Set<number>()
  let size = 0
  const add = (list: number[], upTo: number) => {
    for (const i of list) {
      if (pick.has(i)) continue
      if (size + cost(i) > upTo) return
      pick.add(i)
      size += cost(i)
    }
  }
  const spread = (list: number[], room: number) => {
    const every = Math.max(1, Math.ceil(list.reduce((n, i) => n + cost(i), 0) / Math.max(1, room)))
    return list.filter((_, k) => k % every === 0)
  }
  const room = Math.floor(cap * 0.92) // the counts below take the rest
  add(marked, room * 0.5)
  add(shown.flat(), room * 0.7)
  add(tail.toReversed(), room * 0.85)
  add(spread(steps, room - size), room)
  add(shown.flat().flatMap(near), room)
  const often = [...kinds].filter(([, at]) => at.length > SHOWN).sort((a, b) => b[1].length - a[1].length).slice(0, 20)
  const out = often.length ? ['Lặp nhiều (chỉ trích vài dòng mỗi loại):', ...often.map(([k, at]) => `  ${at.length} lần: ${k}`), ''] : []
  let last = -1
  for (const i of [...pick].sort((a, b) => a - b)) {
    if (i !== last + 1) out.push('…')
    out.push(lines[i]!.length > LINE ? `${lines[i]!.slice(0, LINE)}…` : lines[i]!)
    last = i
  }
  return out.join('\n')
}

/** The accounts the app opened in a test's log, as «@name», the one opened last first. */
export function accountsIn(log: string): string[] {
  const out = new Set<string>()
  // The app's own account id: every sign outside [a-z0-9] as _xx (hex), then the homeserver and the device.
  for (const m of [...log.matchAll(/Successfully (?:switched to account|opened account client): (_40\S+?_3a)/g)].reverse()) {
    const id = m[1].replace(/_([0-9a-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
    out.add(id.slice(0, -1))
  }
  return [...out]
}
