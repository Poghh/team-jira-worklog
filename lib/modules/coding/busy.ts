import 'server-only'

import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'

/*
 * Heavy builds running on this Mac now (xcodebuild, cargo, Xcode's own build):
 * the app tells the user to wait instead of starting another one on top —
 * two or three at once freeze the machine.
 */

const run = promisify(execFile)

export interface BusyJob {
  kind: 'xcodebuild' | 'cargo' | 'xcode'
  pid: number
  /** Seconds running. */
  secs: number
  /** What it is, in a few words (scheme / command, worktree). */
  what: string
  /** The worktree folder name it runs in, when it shows ('' = unknown, e.g. the Xcode app). */
  worktree: string
}

const etime = (s: string) => {
  // [[dd-]hh:]mm:ss
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(s.trim())
  return m ? Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3]) * 60 + Number(m[4]) : 0
}

// The folder a build runs in, under the worktree folder (any place — a removable drive too) or its .derived-<name>.
const worktreeOf = (cmd: string) => /jira-logwork-coding\/(?:\.derived-)?([\w.-]+)/.exec(cmd)?.[1] ?? /\/\.derived-([\w.-]+)/.exec(cmd)?.[1] ?? /-derivedDataPath\s+'?[^'\s]*\/\.derived-([\w.-]+)/.exec(cmd)?.[1] ?? ''

export async function busyBuilds(): Promise<BusyJob[]> {
  const out = await run('ps', ['-axo', 'pid=,etime=,command='], { maxBuffer: 16 << 20, timeout: 10_000 })
    .then((r) => r.stdout)
    .catch(() => '')
  const jobs: BusyJob[] = []
  let compilers = 0
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(line)
    if (!m) continue
    const [, pid, et, cmd] = m
    const exe = path.basename(cmd.split(/\s+/)[0])
    if (exe === 'xcodebuild' && !/\s-(list|showBuildSettings|showdestinations|version|showsdks)\b/.test(cmd)) {
      const scheme = /-scheme\s+'?([^'\s]+)/.exec(cmd)?.[1] ?? ''
      const action = /\b(test|build|archive)\b/.exec(cmd)?.[1] ?? 'build'
      jobs.push({ kind: 'xcodebuild', pid: Number(pid), secs: etime(et), what: `xcodebuild ${action}${scheme ? ` ${scheme}` : ''}`, worktree: worktreeOf(cmd) })
    } else if (exe === 'cargo' && /\s(test|build|run|xtask|nextest)\b/.test(cmd)) {
      jobs.push({ kind: 'cargo', pid: Number(pid), secs: etime(et), what: cmd.split(/\s+/).slice(0, 3).join(' '), worktree: worktreeOf(cmd) })
    } else if (exe === 'swift-frontend' || (exe === 'clang' && /\s-c\s/.test(cmd))) compilers++
  }
  // Compilers with no xcodebuild / cargo behind them: a build from the Xcode app (or swift build).
  if (!jobs.length && compilers >= 3) jobs.push({ kind: 'xcode', pid: 0, secs: 0, what: `Xcode đang build (${compilers} tiến trình biên dịch)`, worktree: '' })
  // A cargo run spawns cargo children: one line per worktree is enough.
  const seen = new Set<string>()
  return jobs.filter((j) => {
    const k = `${j.kind}|${j.worktree || j.pid}`
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

/** A line for the user: what is running, or '' when nothing is. */
export function busyText(jobs: BusyJob[]): string {
  if (!jobs.length) return ''
  const mins = (s: number) => (s >= 60 ? `${Math.floor(s / 60)} phút` : `${s}s`)
  return `Đang có ${jobs.length} tiến trình build khác chạy: ${jobs.map((j) => `${j.what}${j.worktree ? ` (${j.worktree})` : ''}${j.secs ? ` · ${mins(j.secs)}` : ''}`).join('; ')}. Chạy chồng dễ đơ máy — chờ xíu cho xong rồi chạy.`
}
