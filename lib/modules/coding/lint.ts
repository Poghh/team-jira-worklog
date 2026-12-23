import 'server-only'

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { getCodingConfig, xcodeEnv } from '@/lib/modules/coding/config'

const run = promisify(execFile)

/** The format / lint checks set for a repo (Coding → Cấu hình → Build & test riêng từng repo), one per line. */
export function lintCommands(repoId: string): string[] {
  return (getCodingConfig().repoTests[repoId]?.lint ?? '')
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean)
}

/**
 * Runs those checks in the worktree, as CI would. '' when all pass (or none set); else what failed, cut short.
 * Run by the app (before a push), not the agent.
 */
export async function lintFailure(repoId: string, worktree: string): Promise<string> {
  const cmds = lintCommands(repoId)
  const env = { ...process.env, ...xcodeEnv(getCodingConfig(), repoId), PATH: `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH ?? ''}` }
  for (const cmd of cmds) {
    try {
      await run('/bin/zsh', ['-lc', cmd], { cwd: worktree, env, timeout: 15 * 60_000, maxBuffer: 32 << 20 })
    } catch (err) {
      const e = err as { stdout?: string; stderr?: string; message?: string; code?: number | string }
      if (e.code === 'ENOENT' || /command not found/.test(e.stderr ?? '')) return `\`${cmd}\`: chưa cài công cụ trên máy (vd brew install swiftformat swiftlint).`
      const out = `${e.stdout ?? ''}\n${e.stderr ?? ''}`
        .split('\n')
        .map((l) => l.replace(worktree + '/', ''))
        .filter((l) => l.trim() && !/^Running SwiftFormat|^Reading config|^SwiftFormat completed|^Linting /.test(l))
      return `\`${cmd}\` báo lỗi:\n${out.slice(0, 25).join('\n')}${out.length > 25 ? `\n… (${out.length - 25} dòng nữa)` : ''}`
    }
  }
  return ''
}
