import 'server-only'

import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * Claude accounts set up with `cca` (multi-account-claude): each one is a
 * Claude Code config directory of its own, `~/.claude-accounts/<name>/cli`,
 * listed in `accounts.txt`. Running the CLI with `CLAUDE_CONFIG_DIR` pointed
 * there runs it as that account — its sign-in, settings and sessions.
 *
 * `default` is the normal setup (`~/.claude`, no `CLAUDE_CONFIG_DIR`), always
 * present. The chosen name '' means "not chosen": the CLI runs with whatever
 * environment the server was started with, as before this existed.
 */

export interface ClaudeAccount {
  name: string
  /** Display name: the one the Claude Multi-Account VS Code extension gives this config dir, else `name`. */
  label: string
  /** CLAUDE_CONFIG_DIR for this account; '' for default. */
  configDir: string
  /** Signed-in email, read from its `.claude.json`; '' when signed out. */
  email: string
}

export const DEFAULT_ACCOUNT = 'default'
const NAME = /^[A-Za-z0-9_-]+$/

export function accountsHome(): string {
  return process.env.CCA_HOME || path.join(os.homedir(), '.claude-accounts')
}

function emailIn(file: string): string {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8')) as { oauthAccount?: { emailAddress?: string } }
    return v.oauthAccount?.emailAddress ?? ''
  } catch {
    return ''
  }
}

/**
 * Names the Claude Multi-Account VS Code extension gives config dirs, from its
 * `accounts` file (`name<TAB>dir` per line), keyed by absolute dir. Lets the
 * picker here show the same names as VS Code; empty when it is not set up.
 */
function extensionLabels(): Map<string, string> {
  const home = os.homedir()
  const base = process.env.CLAUDE_MULTI_ACCOUNT_HOME || path.join(home, '.claude-multi-account')
  const out = new Map<string, string>()
  let lines: string[] = []
  try {
    lines = readFileSync(path.join(base, 'accounts'), 'utf8').split('\n')
  } catch {
    return out
  }
  for (const line of lines) {
    if (/^\s*#/.test(line)) continue
    const [name, dir] = line.split('\t').map((s) => s?.trim())
    if (!name || !dir) continue
    const abs = dir === '~' ? home : dir.startsWith('~/') ? path.join(home, dir.slice(2)) : dir
    out.set(path.resolve(abs), name)
  }
  return out
}

export function listClaudeAccounts(): ClaudeAccount[] {
  const home = accountsHome()
  const labels = extensionLabels()
  const labelOf = (name: string, dir: string) => labels.get(path.resolve(dir)) || name
  const out: ClaudeAccount[] = [
    {
      name: DEFAULT_ACCOUNT,
      label: labelOf(DEFAULT_ACCOUNT, path.join(os.homedir(), '.claude')),
      configDir: '',
      email: emailIn(path.join(os.homedir(), '.claude.json')),
    },
  ]
  let names: string[] = []
  try {
    names = readFileSync(path.join(home, 'accounts.txt'), 'utf8').split('\n').map((s) => s.trim())
  } catch {
    /* cca not set up: only default */
  }
  for (const name of names) {
    if (!NAME.test(name) || out.some((a) => a.name === name)) continue
    const configDir = path.join(home, name, 'cli')
    out.push({ name, label: labelOf(name, configDir), configDir, email: emailIn(path.join(configDir, '.claude.json')) })
  }
  return out
}

export function findAccount(name: string): ClaudeAccount | undefined {
  return listClaudeAccounts().find((a) => a.name === name)
}

/**
 * `env` set up to run the CLI as account `name`. '' leaves it as it is; an
 * account that no longer exists also does, and the caller reports it.
 */
export function withAccount(env: NodeJS.ProcessEnv, name: string): NodeJS.ProcessEnv {
  if (!name) return env
  const acc = findAccount(name)
  if (!acc) return env
  const out = { ...env }
  if (acc.configDir) out.CLAUDE_CONFIG_DIR = acc.configDir
  else delete out.CLAUDE_CONFIG_DIR
  return out
}
