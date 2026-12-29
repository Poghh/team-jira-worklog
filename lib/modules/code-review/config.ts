import 'server-only'

import { eq } from 'drizzle-orm'

import { db } from '@/lib/db'
import { settings } from '@/lib/db/schema'
import { SETTING_KEYS, getSetting, setSetting } from '@/lib/settings'

import type { Addressee, DocFile, DocTemplate, RepoPreset } from './model'

/**
 * Settings for the code-review module, under `mod:code-review:` in the shared
 * `settings` table like every other module. Two values are not here, for the
 * same reason: the GitHub token is the core `github_token`, and the path to
 * `claude` is the core `claude_bin` — "Task mới" runs the same binary, and one
 * value kept in two places is two places for it to go stale.
 */
const PREFIX = 'mod:code-review:'
const K = {
  repos: `${PREFIX}repos`,
  /** How many reviews may run at once. Each one is a full Claude session. */
  concurrency: `${PREFIX}concurrency`,
  /** `cca` account to run the CLI as; empty = the server's own environment. */
  claudeAccount: `${PREFIX}claude_account`,
  /** `--model` for the CLI; empty = whatever the CLI defaults to. */
  model: `${PREFIX}model`,
  /** `--effort` for review rounds; empty = the CLI's default. */
  effort: `${PREFIX}effort`,
  /** Rules applied to every review, before the per-repo ones. */
  globalRules: `${PREFIX}global_rules`,
  /** Language of finding comments posted to the PR (and follow-up replies). */
  commentLang: `${PREFIX}comment_lang`,
  /** Language of replies drafted for Copilot's threads. */
  copilotLang: `${PREFIX}copilot_lang`,
  /** `{githubLogin: {handle, honorific}}` — how to address each author, remembered across PRs. */
  people: `${PREFIX}people`,
  /** Document templates (TDD iOS / TDD SDK…), JSON DocTemplate[]. */
  templates: `${PREFIX}templates`,
} as const

export const DEFAULT_CONCURRENCY = 3
export const MAX_CONCURRENCY = 6

function getRaw(key: string): string | undefined {
  return db.select().from(settings).where(eq(settings.key, key)).get()?.value
}

function setRaw(key: string, value: string) {
  const stamp = Math.floor(Date.now() / 1000)
  db.insert(settings)
    .values({ key, value, updatedAt: stamp })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: stamp } })
    .run()
}

export interface ReviewConfig {
  repos: RepoPreset[]
  concurrency: number
  claudeBin: string
  claudeAccount: string
  model: string
  effort: Effort | ''
  globalRules: string
  commentLang: Lang
  copilotLang: Lang
}

/** Language of text that goes onto the PR: 'vi' Vietnamese, 'en' English. */
export type Lang = 'vi' | 'en'
const asLang = (v: string | undefined): Lang => (v === 'en' ? 'en' : 'vi')

/** How hard a review round thinks before answering — the CLI's `--effort`. */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type Effort = (typeof EFFORTS)[number]
const isEffort = (v: string): v is Effort => (EFFORTS as readonly string[]).includes(v)

/** Hand-editable JSON, so a bad row reads as empty rather than throwing. */
function readRepos(raw: string | undefined): RepoPreset[] {
  if (!raw) return []
  try {
    const v = JSON.parse(raw)
    if (!Array.isArray(v)) return []
    return v
      .filter((r) => r && typeof r === 'object')
      .map((r) => ({
        id: String(r.id ?? ''),
        name: String(r.name ?? ''),
        localPath: String(r.localPath ?? ''),
        // Các clone bạn viết code trong đó. Tự review đọc từ đây, và chỉ đọc.
        // Nhận cả dạng một chuỗi: bản đầu của trường này chỉ giữ một đường dẫn.
        workPaths: Array.isArray(r.workPaths)
          ? r.workPaths.map((x: unknown) => String(x).trim()).filter(Boolean)
          : String(r.workPath ?? '').trim()
            ? [String(r.workPath).trim()]
            : [],
        githubRepo: String(r.githubRepo ?? ''),
        ...(r.forge === 'gitlab' ? { forge: 'gitlab' as const } : {}),
        ...(typeof r.gitlabProject === 'string' && r.gitlabProject.trim() ? { gitlabProject: r.gitlabProject.trim() } : {}),
        rules: String(r.rules ?? ''),
        refs: Array.isArray(r.refs)
          ? r.refs
              .filter((x: unknown) => x && typeof x === 'object')
              .map((x: { repoId?: unknown; branch?: unknown }) => ({
                repoId: String(x.repoId ?? ''),
                branch: String(x.branch ?? '').trim(),
              }))
              .filter((x: { repoId: string; branch: string }) => x.repoId && x.branch)
          : [],
      }))
      .filter((r) => r.id)
  } catch {
    return []
  }
}

export function getReviewConfig(): ReviewConfig {
  const n = Number(getRaw(K.concurrency))
  return {
    repos: readRepos(getRaw(K.repos)),
    concurrency:
      Number.isInteger(n) && n >= 1 ? Math.min(n, MAX_CONCURRENCY) : DEFAULT_CONCURRENCY,
    claudeBin: (getSetting(SETTING_KEYS.claudeBin) ?? '').trim(),
    claudeAccount: (getRaw(K.claudeAccount) ?? '').trim(),
    model: (getRaw(K.model) ?? '').trim(),
    effort: ((v) => (isEffort(v) ? v : ''))((getRaw(K.effort) ?? '').trim()),
    globalRules: getRaw(K.globalRules) ?? '',
    commentLang: asLang(getRaw(K.commentLang)),
    copilotLang: asLang(getRaw(K.copilotLang)),
  }
}

export function getRepo(id: string): RepoPreset | undefined {
  return getReviewConfig().repos.find((r) => r.id === id)
}

export function setRepos(repos: RepoPreset[]) {
  setRaw(K.repos, JSON.stringify(repos))
}

export function setRunnerConfig(input: {
  concurrency: number
  claudeBin: string
  model: string
  effort?: string
  globalRules: string
  commentLang?: string
  copilotLang?: string
}) {
  const n = Math.max(1, Math.min(MAX_CONCURRENCY, Math.round(input.concurrency) || 1))
  setRaw(K.concurrency, String(n))
  setSetting(SETTING_KEYS.claudeBin, input.claudeBin.trim())
  setRaw(K.model, input.model.trim())
  setRaw(K.effort, isEffort(input.effort ?? '') ? input.effort! : '')
  setRaw(K.globalRules, input.globalRules)
  if (input.commentLang) setRaw(K.commentLang, asLang(input.commentLang))
  if (input.copilotLang) setRaw(K.copilotLang, asLang(input.copilotLang))
}

export function setClaudeAccount(name: string) {
  setRaw(K.claudeAccount, name.trim())
  // Picking an account by hand ends any automatic fallback.
  setRaw(EXHAUSTED, '{}')
}

/* ── out of credit: fall back to the default account ───────────────────── */

const EXHAUSTED = `${PREFIX}exhausted_accounts`
/** How long an account that ran out of credit / hit its limit is skipped before being tried again. */
const EXHAUSTED_FOR = 6 * 3600

function readExhausted(): Record<string, number> {
  try {
    const v = JSON.parse(getRaw(EXHAUSTED) ?? '{}')
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
  } catch {
    return {}
  }
}

/** Claude's answer means the account has no credit / usage left, not that the work failed. */
export function isQuotaError(text: string): boolean {
  return /credit balance is too low|insufficient (credit|balance|funds)|out of credits?|usage limit|limit (reached|exceeded)|reached your .*limit|quota|billing|payment required|rate[ _-]?limit/i.test(text)
}

/**
 * The account runs actually use: the chosen one, unless it ran out of credit
 * recently — then the default account (the user's rule: keep working).
 */
export function runAccount(): string {
  const chosen = getReviewConfig().claudeAccount
  if (!chosen || chosen === 'default') return chosen
  const until = readExhausted()[chosen] ?? 0
  return until > Date.now() / 1000 ? 'default' : chosen
}

/** The account just failed for lack of credit: skip it for a while. Returns whether a fallback now applies. */
export function markAccountExhausted(name: string): boolean {
  const acc = name || getReviewConfig().claudeAccount
  if (!acc || acc === 'default') return false
  const map = readExhausted()
  const already = (map[acc] ?? 0) > Date.now() / 1000
  map[acc] = Math.floor(Date.now() / 1000) + EXHAUSTED_FOR
  setRaw(EXHAUSTED, JSON.stringify(map))
  return !already
}

/** For the UI: the chosen account is being skipped, until when. */
export function accountFallback(): { from: string; until: number } | null {
  const chosen = getReviewConfig().claudeAccount
  const until = chosen ? readExhausted()[chosen] ?? 0 : 0
  return until > Date.now() / 1000 ? { from: chosen, until } : null
}

/* ── how to address each author ────────────────────────────────────────── */

function readPeople(): Record<string, Addressee> {
  try {
    const v = JSON.parse(getRaw(K.people) ?? '{}')
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
  } catch {
    return {}
  }
}

export function rememberPerson(login: string, a: Addressee) {
  if (!login) return
  setRaw(K.people, JSON.stringify({ ...readPeople(), [login.toLowerCase()]: a }))
}

/**
 * Who a comment speaks to on this item: what the reviewer set on it, else what
 * they set for this author before, else the author's login as someone younger
 * ("@login" — the mention alone). Null when there is no author (a doc, or a
 * branch pair without one).
 */
export function resolveAddressee(item: { author: string; addressee: Addressee | null }): Addressee | null {
  if (item.addressee) return item.addressee
  if (!item.author) return null
  return readPeople()[item.author.toLowerCase()] ?? { handle: item.author, honorific: 'em' }
}

/* ── document templates ─────────────────────────────────────────────────── */

export function getTemplates(): DocTemplate[] {
  try {
    const v = JSON.parse(getRaw(K.templates) ?? '[]')
    return Array.isArray(v) ? (v as DocTemplate[]).filter((t) => t && t.id) : []
  } catch {
    return []
  }
}

export function getTemplate(id: string): DocTemplate | undefined {
  return id ? getTemplates().find((t) => t.id === id) : undefined
}

export function setTemplates(list: DocTemplate[]) {
  setRaw(K.templates, JSON.stringify(list))
}

/** The template a repo's documents default to, if one claims it. */
export function defaultTemplateFor(repoId: string): DocTemplate | undefined {
  return repoId ? getTemplates().find((t) => t.repoIds.includes(repoId)) : undefined
}

export interface TemplateUse {
  template: DocTemplate
  /** The documents that must follow it. */
  docs: DocFile[]
}

/**
 * Which template each document is held to: its own, else the item's default.
 * Specs usually have none. Grouped, so a template read once covers every file
 * that follows it.
 */
export function templatesForDocs(docs: DocFile[], fallbackId: string): TemplateUse[] {
  const out = new Map<string, TemplateUse>()
  for (const d of docs) {
    const id = d.templateId || (d.role === 'spec' ? '' : fallbackId)
    const t = getTemplate(id)
    if (!t) continue
    out.set(t.id, { template: t, docs: [...(out.get(t.id)?.docs ?? []), d] })
  }
  return [...out.values()]
}

/**
 * Dọn danh sách repo đối chiếu của một hồ sơ tài liệu, hoặc trả về câu báo lỗi.
 *
 * Dùng chung với route tải tài liệu lên: hai chỗ cùng nhận đúng một thứ từ
 * trình duyệt, và luật kiểm `workPath` chỉ nên có một bản. Đường dẫn clone
 * phải nằm trong Cấu hình của chính repo ấy — nếu không, ô chọn nhánh thành
 * cách đọc bất kỳ repo nào trên máy.
 */
export function pickDocRepos(
  repos: Array<{ repoId?: string; ref?: string; workPath?: string }>,
): Array<{ repoId: string; ref: string; workPath: string }> | string {
  const picked: Array<{ repoId: string; ref: string; workPath: string }> = []
  for (const r of (Array.isArray(repos) ? repos : []).slice(0, 6)) {
    const id = String(r?.repoId ?? '').trim()
    const ref = String(r?.ref ?? '').trim()
    const work = String(r?.workPath ?? '').trim()
    if (!id) continue
    const repo = getRepo(id)
    if (!repo) return 'Không thấy repo.'
    if (!ref) return `Chọn nhánh code để đối chiếu cho ${repo.name}.`
    if (work && !repo.workPaths.includes(work))
      return `Clone "${work}" không còn trong Cấu hình của ${repo.name}.`
    if (!picked.some((p) => p.repoId === id && p.ref === ref)) picked.push({ repoId: id, ref, workPath: work })
  }
  return picked
}
