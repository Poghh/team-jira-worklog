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

export interface LintCheck {
  /** Nothing to block: every check passed, or what fails was already so where the branch left its base. */
  ok: boolean
  /** Files where the task made it worse (or a check whose output names no file): these block a push. */
  own: string[]
  /** Files that fail the same way at the base (e.g. merged into the feature branch earlier): CI is red, not the task's doing. */
  inherited: string[]
  /** Files a formatter can fix by itself (own and inherited): swiftformat, cargo fmt. */
  fixable: string[]
  /** The commands that fix them (run by «Tự format»). */
  fixes: string[]
  /** What failed, cut short, for the thread / the dialog. */
  text: string
}

const PASS: LintCheck = { ok: true, own: [], inherited: [], fixable: [], fixes: [], text: '' }

function env(repoId: string) {
  return { ...process.env, ...xcodeEnv(getCodingConfig(), repoId), PATH: `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH ?? ''}` }
}

/** file → count of findings in a check's output: `file:line:col: error|warning` (swiftformat, swiftlint) or `Diff in file:line:` (cargo fmt --check). */
function byFile(out: string, worktree: string): Map<string, number> {
  const m = new Map<string, number>()
  for (const l of out.split('\n')) {
    const line = l.replace(worktree + '/', '')
    const r = /^(.+?):\d+:\d+: (?:error|warning)/.exec(line) ?? /^Diff in (.+?):\d+:?\s*$/.exec(line)
    if (r) m.set(r[1], (m.get(r[1]) ?? 0) + 1)
  }
  return m
}

/** How a check fixes what it reports, when it can: swiftformat on the files, cargo fmt without --check. */
function fixOf(cmd: string, files: string[]): string {
  if (/^swiftformat\b/.test(cmd)) return files.length ? `swiftformat ${files.map((f) => `'${f.replace(/'/g, `'\\''`)}'`).join(' ')}` : ''
  if (/\bcargo (?:\+\S+ )?fmt\b.*--check/.test(cmd)) return cmd.replace(/\s+--check\b/, '').replace(/\s+--\s*$/, '')
  return ''
}

/** The same swiftformat check on the base's copy of a file (piped in, no checkout): how many it reports there. */
async function swiftformatAtBase(worktree: string, mb: string, file: string, repoId: string): Promise<number | null> {
  const src = await run('git', ['show', `${mb}:${file}`], { cwd: worktree, maxBuffer: 32 << 20 }).then((r) => r.stdout, () => null)
  if (src === null) return null
  return new Promise((resolve) => {
    const p = execFile('swiftformat', ['--lint', '--stdin-path', file], { cwd: worktree, env: env(repoId), timeout: 60_000, maxBuffer: 8 << 20 }, (_err, stdout, stderr) => {
      resolve(`${stdout}\n${stderr}`.split('\n').filter((l) => /: (?:error|warning)/.test(l)).length)
    })
    p.stdin?.end(src)
  })
}

/**
 * Runs those checks in the worktree, as CI does, and tells the task's own failures from those it found at `base`
 * (where the branch left it): only the first block a push. Run by the app, not the agent.
 */
export async function lintCheck(repoId: string, worktree: string, base: string): Promise<LintCheck> {
  const cmds = lintCommands(repoId)
  if (!cmds.length) return PASS
  const mb = base
    ? (await run('git', ['merge-base', `origin/${base}`, 'HEAD'], { cwd: worktree }).then((r) => r.stdout.trim(), () => '')) ||
      (await run('git', ['merge-base', base, 'HEAD'], { cwd: worktree }).then((r) => r.stdout.trim(), () => ''))
    : ''
  // Files the branch touched (committed or not): a finding elsewhere was there before it.
  const touched = new Set<string>()
  if (mb) {
    for (const f of (await run('git', ['diff', '--name-only', mb], { cwd: worktree, maxBuffer: 32 << 20 }).then((r) => r.stdout, () => '')).split('\n')) if (f) touched.add(f)
    for (const f of (await run('git', ['ls-files', '--others', '--exclude-standard'], { cwd: worktree, maxBuffer: 32 << 20 }).then((r) => r.stdout, () => '')).split('\n')) if (f) touched.add(f)
  }
  const own = new Set<string>()
  const inherited = new Set<string>()
  const fixable = new Set<string>()
  const fixes: string[] = []
  const texts: string[] = []
  for (const cmd of cmds) {
    let out = ''
    try {
      await run('/bin/zsh', ['-lc', cmd], { cwd: worktree, env: env(repoId), timeout: 15 * 60_000, maxBuffer: 32 << 20 })
      continue
    } catch (err) {
      const e = err as { stdout?: string; stderr?: string; code?: number | string }
      if (e.code === 'ENOENT' || /command not found/.test(e.stderr ?? '')) {
        texts.push(`\`${cmd}\`: chưa cài công cụ trên máy (vd brew install swiftformat swiftlint).`)
        own.add(cmd)
        continue
      }
      out = `${e.stdout ?? ''}\n${e.stderr ?? ''}`
    }
    const files = byFile(out, worktree)
    const isSwiftformat = /^swiftformat\b/.test(cmd)
    if (!files.size) own.add(cmd)
    const fix = fixOf(cmd, [...files.keys()])
    if (fix) {
      fixes.push(fix)
      for (const f of files.keys()) fixable.add(f)
    }
    for (const [f, n] of files) {
      if (mb && !touched.has(f)) {
        inherited.add(f)
        continue
      }
      // A file the task changed: no worse than at the base, where the same check runs on a single piped file (swiftformat).
      const atBase = isSwiftformat && mb ? await swiftformatAtBase(worktree, mb, f, repoId) : null
      if (atBase !== null && n <= atBase) inherited.add(f)
      else own.add(f)
    }
    const lines = out
      .split('\n')
      .map((l) => l.replace(worktree + '/', ''))
      .filter((l) => l.trim() && !/^Running SwiftFormat|^Reading config|^SwiftFormat completed|^Linting /.test(l))
    texts.push(`\`${cmd}\`:\n${lines.slice(0, 20).join('\n')}${lines.length > 20 ? `\n… (${lines.length - 20} dòng nữa)` : ''}`)
  }
  for (const f of own) inherited.delete(f)
  return { ok: own.size === 0, own: [...own], inherited: [...inherited], fixable: [...fixable], fixes, text: texts.join('\n\n') }
}

/** The formatters' own fixes (swiftformat <files>, cargo fmt) in the worktree: the user reviews the diff, then commits. */
export async function runFixes(repoId: string, worktree: string, fixes: string[]): Promise<void> {
  for (const cmd of fixes) await run('/bin/zsh', ['-lc', cmd], { cwd: worktree, env: env(repoId), timeout: 10 * 60_000, maxBuffer: 16 << 20 })
}
