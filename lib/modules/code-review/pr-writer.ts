import 'server-only'

import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { withAccount } from './accounts'
import { checkClaude } from './claude'
import { getReviewConfig, isQuotaError, markAccountExhausted, runAccount } from './config'
import { DISALLOWED_TOOLS, ISOLATION_FLAGS, reviewEnv } from './guard'
import type { PrPlan } from './pr-rules'

const run = promisify(execFile)

export type PrLang = 'vi' | 'en'

const SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string', description: 'PR title, following the title rule exactly' },
    body: { type: 'string', description: 'PR description in GitHub markdown' },
  },
  required: ['title', 'body'],
  additionalProperties: false,
}

/** Diff text past this is cut — the commits and file list still say what the rest is. */
const DIFF_MAX = 90_000

/**
 * Claude writes the PR's title and description from what the branch actually
 * changes: commits, diff, tickets, the team's rules for this kind of PR and
 * the skeleton the rules ask for. Text only — run in an empty directory, no
 * tools, nothing posted anywhere. The reviewer edits the result.
 */
export async function writePr(input: {
  head: string
  base: string
  plan: PrPlan
  /** The rules' title for this PR, as the starting point. */
  draftTitle: string
  /** The rules' skeleton for the description: its headings are kept. */
  skeleton: string
  tickets: { key: string; summary: string; url: string }[]
  commits: { title: string; body: string }[]
  files: { path: string; added: number; removed: number }[]
  diff: string
  lang: PrLang
}): Promise<{ ok: true; title: string; body: string; cost: number } | { ok: false; message: string }> {
  const claude = await checkClaude()
  if (!claude.ok) return { ok: false, message: claude.problem }
  const cfg = getReviewConfig()
  const account = runAccount()

  const diff = input.diff.length > DIFF_MAX ? `${input.diff.slice(0, DIFF_MAX)}\n… (diff cut at ${DIFF_MAX} characters)` : input.diff
  const language = input.lang === 'vi' ? 'Vietnamese (code identifiers, file names and commit types stay as they are)' : 'English'
  const prompt = [
    `Write the title and description of a GitHub pull request from branch \`${input.head}\` into \`${input.base}\`.`,
    '',
    '## The team’s rules for this PR',
    `- Kind: ${input.plan.kind}. Title prefix: \`${input.plan.prefix || '(none)'}\`. ${input.plan.keyRequired ? 'The title MUST end with the task keys in parentheses, e.g. "(VT-123)" or "(VT-1, VT-2)".' : 'Task keys in the title only if there are any.'}`,
    `- Title format: \`${input.plan.prefix ? `${input.plan.prefix} ` : ''}<Title>${input.plan.kind === 'env' ? '' : ' (<KEYS>)'}\` — the <Title> is a short English sentence in imperative mood saying what the change does for the user or the code (not "Update files", not the branch name), no trailing period. Keep it under ~90 characters.`,
    `- Starting point for the title (improve it, keep prefix and keys): ${input.draftTitle}`,
    `- Description language: ${language}.`,
    '- Description: keep EVERY heading of the skeleton below, in that order, and fill each section from the commits and the diff:',
    '  - say WHAT changed and WHY, grouped by area / task, concrete (screens, types, behaviour), short bullets; not a commit list;',
    '  - "how to test": concrete steps a reviewer or QA can follow on a device / simulator, and which unit tests cover it;',
    '  - a section you cannot know from the code (screenshots, root cause of a production bug, rollback, conflict details…): leave its `<!-- … -->` placeholder so the author fills it;',
    '  - keep the Jira links exactly as given; do not invent tickets, numbers, measurements or test results.',
    '- No closing remarks, no "this PR" filler, no emoji.',
    '',
    '## Description skeleton (keep the headings)',
    '```markdown',
    input.skeleton,
    '```',
    '',
    '## Tickets',
    input.tickets.length ? input.tickets.map((t) => `- ${t.key}: ${t.summary || '(no summary)'} — ${t.url}`).join('\n') : '(none found)',
    '',
    '## Commits (oldest first)',
    input.commits.map((c) => `- ${c.title}${c.body ? `\n  ${c.body.replace(/\n/g, '\n  ')}` : ''}`).join('\n'),
    '',
    `## Files changed (${input.files.length})`,
    input.files.map((f) => `- ${f.path} (+${f.added} −${f.removed})`).join('\n'),
    '',
    '## Diff (lock files, project file, assets and generated code left out)',
    '```diff',
    diff,
    '```',
  ].join('\n')

  // An empty directory: no CLAUDE.md, no repo, nothing to read or touch.
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jira-logwork-prwrite-'))
  try {
    const { stdout } = await run(
      claude.bin,
      [
        '-p',
        prompt,
        '--output-format',
        'json',
        '--json-schema',
        JSON.stringify(SCHEMA),
        '--disallowedTools',
        [...DISALLOWED_TOOLS, 'Bash', 'Read', 'Grep', 'Glob'].join(','),
        ...ISOLATION_FLAGS,
        ...(cfg.model ? ['--model', cfg.model] : []),
      ],
      { cwd: dir, timeout: 300_000, maxBuffer: 16 * 1024 * 1024, env: withAccount(reviewEnv(process.env), account) },
    )
    const res = JSON.parse(stdout) as { is_error?: boolean; result?: string; structured_output?: { title?: string; body?: string }; total_cost_usd?: number }
    const out = res.structured_output
    if (res.is_error && isQuotaError(String(res.result ?? '')) && markAccountExhausted(account)) return writePr(input)
    if (res.is_error || !out?.title || !out.body) return { ok: false, message: `Claude không trả về tiêu đề / mô tả${res.result ? `: ${res.result.slice(0, 300)}` : '.'}` }
    return { ok: true, title: out.title.trim(), body: out.body.trim(), cost: res.total_cost_usd ?? 0 }
  } catch (e) {
    const err = e as { killed?: boolean; stderr?: string; message?: string; stdout?: string }
    // Out of credit: once onto the default account, then the same request again.
    if (isQuotaError(`${err.stdout ?? ''} ${err.stderr ?? ''}`) && markAccountExhausted(account)) return writePr(input)
    return { ok: false, message: err.killed ? 'Claude viết quá 5 phút — thử lại, hoặc PR quá lớn.' : `Không chạy được claude: ${(err.stderr || err.message || '').slice(0, 300)}` }
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}
