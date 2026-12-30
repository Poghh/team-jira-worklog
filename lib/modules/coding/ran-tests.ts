import 'server-only'

import { existsSync } from 'node:fs'

import { readLog } from '../code-review/proc'

/*
 * Whether an agent turn really ran tests, read from its own log (the commands
 * it executed), not from what it reports: every turn repeats the full list of
 * cases with their old results, so a turn that only answered a question looks
 * the same in the result as one that ran the suite.
 */

const RUNNER = /^(?:\S*\/)?(?:xcodebuild|xcrun|swift|cargo|gradle|gradlew|npm|npx|pnpm|yarn|bun|node|jest|vitest|playwright|pytest|python3?|go|flutter|make|just|fastlane|bundle)\b/
const TEST = /(?:^|[\s:_-])(?:tests?|nextest|jest|vitest|pytest|test-without-building)(?=$|[\s:_-])|\bconnected\w*Test\b|\btest\w*UnitTest\b/

/** A shell command that runs tests: one of its steps starts with a test runner and asks for tests (not a grep / build for testing). */
export function isTestCommand(command: string): boolean {
  return command
    .replace(/\\\n/g, ' ')
    // What is quoted is an argument (a destination, a pattern to grep), never the step itself.
    .replace(/'[^']*'|"[^"]*"/g, 'Q')
    .split(/&&|\|\||[;|\n&(){}]/)
    .map((s) =>
      s
        .trim()
        .replace(/^(?:(?:if|then|do|else|time|nohup|exec|env|command|caffeinate|!)\s+|timeout\s+(?:-\S+\s+)*\S+\s+|[A-Za-z_]\w*=\S*\s+)+/, ''),
    )
    .some((s) => {
      if (!RUNNER.test(s) || /\s--no-run\b/.test(s)) return false
      // Flags' values name targets and paths («-scheme AppTests»): only bare words tell what is asked.
      const words = s.split(/\s+/).slice(1).filter((w, i, all) => !w.startsWith('-') && !/^-(?:scheme|project|workspace|target|p|derivedDataPath|resultBundlePath)$/.test(all[i - 1] ?? ''))
      return /^(?:\S*\/)?(?:jest|vitest|pytest)\b/.test(s) || words.some((w) => w !== 'build-for-testing' && !w.includes('/') && TEST.test(w))
    })
}

/** What a turn ran, from its log: its shell commands, and whether one of them (or a test tool) ran tests. */
export function logRuns(log: string): { tests: boolean; commands: string[] } {
  const commands: string[] = []
  let tests = false
  for (const line of log.split('\n')) {
    if (!line.includes('"tool_use"') || !line.startsWith('{')) continue
    try {
      const e = JSON.parse(line) as { type?: string; message?: { content?: Array<{ type?: string; name?: string; input?: { command?: unknown } }> } }
      if (e.type !== 'assistant' || !Array.isArray(e.message?.content)) continue
      for (const c of e.message.content) {
        if (c.type !== 'tool_use') continue
        if (c.name === 'Bash' && typeof c.input?.command === 'string') {
          commands.push(c.input.command)
          if (isTestCommand(c.input.command)) tests = true
        }
        if (c.name?.startsWith('mcp__') && /(?:^|_)(?:run_)?tests?(?:_|$)/i.test(c.name.split('__').at(-1) ?? '')) tests = true
      }
    } catch {}
  }
  return { tests, commands }
}

/** The log of a turn holds a command that ran tests. */
export const logRanTests = (log: string): boolean => logRuns(log).tests

const steps = (command: string) => command.replace(/\\\n/g, ' ').split(/&&|\n/).map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean)

/** A case's own command is among those run, whole: `-p matrix-sdk` is not `-p matrix-sdk-ffi`. */
export function ranCommand(commands: string[], command: string): boolean {
  const wanted = steps(command)
  const ran = commands.flatMap(steps)
  const holds = (r: string, w: string) => {
    const i = r.indexOf(w)
    return i >= 0 && /^(?:$|\s*(?:[;|&)]|\d?>))/.test(r.slice(i + w.length))
  }
  return wanted.length > 0 && wanted.every((w) => ran.some((r) => holds(r, w)))
}

type Turn = { id: number; logPath: string; result: string; createdAt: number; endedAt: number | null }

// A finished turn's log does not change: read once.
const seen = new Map<number, { tests: boolean; commands: string[] }>()

async function runsOf(m: Turn): Promise<{ tests: boolean; commands: string[] }> {
  const hit = seen.get(m.id)
  if (hit) return hit
  let runs = { tests: false, commands: [] as string[] }
  if (m.logPath && existsSync(m.logPath)) runs = logRuns(await readLog(m.logPath))
  else
    try {
      runs.tests = Boolean((JSON.parse(m.result || '{}') as { tests?: unknown }).tests)
    } catch {}
  seen.set(m.id, runs)
  return runs
}

/** When the last turn that ran tests ended (seconds), 0 = none. A turn whose log is gone counts when it reported tests. */
export async function lastTestedAt(turns: Turn[]): Promise<number> {
  for (const m of [...turns].sort((a, b) => b.id - a.id)) if ((await runsOf(m)).tests) return m.endedAt ?? m.createdAt
  return 0
}

/**
 * When a case's own command last ran, after `since`; 0 = not again. For a check that is no test (cargo clippy, a lint):
 * the turn that ran it makes this case's result newer, not the other cases'.
 */
export async function commandRanAt(turns: Turn[], command: string, since: number): Promise<number> {
  if (!command.trim()) return 0
  for (const m of [...turns].sort((a, b) => b.id - a.id)) {
    const at = m.endedAt ?? m.createdAt
    if (at > since && ranCommand((await runsOf(m)).commands, command)) return at
  }
  return 0
}
