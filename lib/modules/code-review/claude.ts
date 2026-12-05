import 'server-only'

import { type ClaudeCheck as BaseCheck, probeClaude, resolveClaudeBin } from '@/lib/ai/cli'

import { listClaudeAccounts, withAccount } from './accounts'
import { accountFallback, getReviewConfig } from './config'

/**
 * Whether this machine can run a review at all.
 *
 * The module has one engine — the Claude Code CLI the reviewer already uses by
 * hand — and no fallback, so nothing is queued before the CLI has been found
 * and found signed in. The looking and the asking live in `lib/ai/cli.ts`,
 * shared with "Task mới", which runs on the same binary; what is left here is
 * the module's own cache around it.
 */

export interface ClaudeCheck extends BaseCheck {
  /** `cca` account the CLI runs as ('' = the server's own environment). */
  profile: string
  /** Accounts to pick from, with the email each is signed in as. */
  profiles: Array<{ name: string; label: string; email: string }>
  /** The chosen account ran out of credit: runs use the default account until then (epoch seconds). */
  fallback?: { from: string; until: number } | null
}
export { resolveClaudeBin }

const CACHE_MS = 60_000
const g = globalThis as unknown as { __codeReviewClaudeCheck?: ClaudeCheck }

export async function checkClaude(force = false): Promise<ClaudeCheck> {
  const cached = g.__codeReviewClaudeCheck
  // The fallback changes on its own (credit runs out mid-review): always read it fresh.
  if (!force && cached && Date.now() - cached.checkedAt < CACHE_MS) return { ...cached, fallback: accountFallback() }

  const result = await probe()
  g.__codeReviewClaudeCheck = result
  return { ...result, fallback: accountFallback() }
}

async function probe(): Promise<ClaudeCheck> {
  const { claudeBin, claudeAccount } = getReviewConfig()
  const accounts = listClaudeAccounts()
  const extra = { profile: claudeAccount, profiles: accounts.map((a) => ({ name: a.name, label: a.label, email: a.email })) }
  if (claudeAccount && !accounts.some((a) => a.name === claudeAccount)) {
    return {
      ok: false,
      bin: '',
      version: '',
      account: '',
      authMethod: '',
      problem: `Tài khoản Claude "${claudeAccount}" không còn trong danh sách cca — chọn tài khoản khác.`,
      checkedAt: Date.now(),
      ...extra,
    }
  }
  const signIn = claudeAccount && claudeAccount !== 'default' ? `\`cca ${claudeAccount}\` rồi gõ /login` : '`claude auth login`'
  return { ...(await probeClaude(claudeBin, { env: withAccount(process.env, claudeAccount), signIn })), ...extra }
}
