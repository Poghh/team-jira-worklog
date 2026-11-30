/**
 * Shapes and pure helpers for the code-review module — no server imports, so
 * the client components render comments with exactly the same code that the
 * server uses.
 */

import { extractIssueKeys } from '@/lib/jira/branch-keys'

export type ItemKind = 'pr' | 'doc' | 'self'

/**
 * Hồ sơ này là code hay tài liệu.
 *
 * `kind === 'pr'` từng trả lời cả hai câu hỏi cùng lúc — "đây có phải code
 * không" và "có PR trên GitHub không" — vì lúc ấy hai câu ấy trùng nhau. Self
 * review là code mà không có PR, nên chúng tách ra, và mỗi chỗ phải nói rõ nó
 * đang hỏi câu nào. Hỏi sai câu thì self review hoặc mất hẳn phần diff, hoặc
 * mọc ra một nút gửi comment lên một PR không tồn tại.
 */
export function isCode(kind: ItemKind): boolean {
  return kind !== 'doc'
}

export type RoundState =
  | 'queued'
  | 'preparing'
  | 'running'
  /** Claude has finished; one server process is storing its findings. */
  | 'finalizing'
  | 'done'
  | 'failed'
  | 'cancelled'
  | 'lost'

export const LIVE_STATES: RoundState[] = ['queued', 'preparing', 'running', 'finalizing']

export const ROUND_LABEL: Record<RoundState, string> = {
  queued: 'Đang chờ',
  preparing: 'Chuẩn bị',
  running: 'Đang review',
  finalizing: 'Đang lưu',
  done: 'Xong',
  failed: 'Lỗi',
  cancelled: 'Đã huỷ',
  lost: 'Mất dấu',
}

export type Severity = 'blocker' | 'major' | 'minor' | 'nit'
export const SEVERITIES: Severity[] = ['blocker', 'major', 'minor', 'nit']
export const SEVERITY_LABEL: Record<Severity, string> = {
  blocker: 'Chặn merge',
  major: 'Quan trọng',
  minor: 'Nhỏ',
  nit: 'Góp ý vặt',
}

export type DocCategory = 'missing' | 'wrong' | 'unreasonable' | 'mismatch'
export const DOC_CATEGORIES: DocCategory[] = ['missing', 'wrong', 'unreasonable', 'mismatch']
export const DOC_CATEGORY_LABEL: Record<DocCategory, string> = {
  missing: 'Thiếu',
  wrong: 'Sai',
  unreasonable: 'Chưa hợp lý',
  mismatch: 'Lệch với code / spec',
}

export type FindingStatus = 'open' | 'fixed' | 'partial' | 'not_fixed' | 'dismissed'
export const FINDING_STATUS_LABEL: Record<FindingStatus, string> = {
  open: 'Mới',
  fixed: 'Đã sửa',
  partial: 'Sửa chưa hết',
  not_fixed: 'Chưa sửa',
  dismissed: 'Bỏ qua',
}

export type Verdict = 'approve' | 'request_changes' | 'comment'
export const VERDICT_LABEL: Record<Verdict, string> = {
  approve: 'Ổn, có thể duyệt',
  request_changes: 'Cần sửa',
  comment: 'Góp ý',
}

export type DocRole = 'spec' | 'tdd' | 'other'
export const DOC_ROLE_LABEL: Record<DocRole, string> = {
  spec: 'Mô tả chức năng',
  tdd: 'TDD',
  other: 'Khác',
}

export interface DocFile {
  name: string
  role: DocRole
  /** Absolute path on this machine, under data/code-review/docs. */
  path: string
  /** Doc reviews: the template this file must follow (TDD iOS / TDD SDK…); none = the item's default. */
  templateId?: string
  /** Set when the file is a Confluence page, saved as Markdown for this round. */
  source?: ConfluencePage
  /** Set when the file is a Jira ticket, saved as Markdown for this round. */
  ticket?: JiraTicket
}

/** One Jira ticket, as a round saw it. */
export interface JiraTicket {
  key: string
  url: string
  /** The ticket's `updated` timestamp — a change means the requirements may have moved. */
  updated: string
  /** Read because its key was in the branch / title / PR description, not pasted. */
  auto?: boolean
}

/** The Jira tickets a code review reads, fetched afresh by every round. */
export interface JiraContext {
  /** Pasted by the reviewer. */
  keys: string[]
  /** Also read the tickets named in the branch, the title and the PR description. */
  auto: boolean
}

export const NO_JIRA: JiraContext = { keys: [], auto: true }

/** Things shaped like a ticket key that never are one. */
const NOT_TICKETS = new Set(['UTF', 'ISO', 'SHA', 'RFC', 'HTTP', 'TLS', 'SSL', 'AES', 'RSA', 'IPV', 'MD', 'CVE', 'GMT', 'UTC', 'COVID', 'ES', 'PR'])

/**
 * Ticket keys in pasted text: Jira links (…/browse/KEY-1, ?selectedIssue=KEY-1)
 * and bare keys. Strict upper case, so prose like "step-2" is not a ticket.
 */
export function parseJiraKeys(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(/(?:^|[^A-Za-z0-9])([A-Z][A-Z0-9]{1,9})-(\d{1,7})(?![0-9])/g)) {
    if (NOT_TICKETS.has(m[1])) continue
    const key = `${m[1]}-${m[2]}`
    if (!out.includes(key)) out.push(key)
  }
  return out
}

/**
 * The tickets a PR names on its own: the branch (`feature/VTL-286_login`,
 * any case) first, then the title and the description. A guess — whatever
 * Jira does not know is dropped quietly when the round fetches them.
 */
export function detectJiraKeys(input: { branch: string; title: string; body?: string }): string[] {
  const out = extractIssueKeys(input.branch, []).filter((k) => !NOT_TICKETS.has(k.split('-')[0]))
  for (const k of [...parseJiraKeys(input.title), ...parseJiraKeys(input.body ?? '')]) if (!out.includes(k)) out.push(k)
  return out.slice(0, 6)
}

/** Every ticket a round would read for this PR — pasted ones first. */
export function ticketPlan(jira: JiraContext, pr: { branch: string; title: string; body?: string }): Array<{ key: string; auto: boolean }> {
  const out = jira.keys.slice(0, 10).map((key) => ({ key, auto: false }))
  if (jira.auto) for (const key of detectJiraKeys(pr)) if (!out.some((o) => o.key === key)) out.push({ key, auto: true })
  return out
}

/** The Jira tickets of a round. */
export const jiraTickets = (docs: DocFile[]) => docs.filter((d): d is DocFile & { ticket: JiraTicket } => Boolean(d.ticket))

/** Fetched afresh every round (Confluence page or Jira ticket), as opposed to an uploaded file. */
export const isFetched = (d: DocFile) => Boolean(d.source || d.ticket)

/**
 * A Confluence page the reviewer pasted a link to. A round fetches it (and,
 * with `children`, every page under it) afresh, so "Review tiếp" always reads
 * the latest version.
 */
export interface ConfluenceRef {
  url: string
  pageId: string
  /** Title when the link was added — the round records the current one. */
  title: string
  /** Also read every subpage under it. */
  children: boolean
  role: DocRole
  /** Template the pasted page must follow; '' = none / the item's default. */
  templateId: string
  /**
   * Per subpage, by page id: its own role / template, or `skip` to leave it
   * out. A subpage not listed (added after the link was pasted) is guessed
   * from its title.
   */
  pages?: Record<string, SubpageChoice>
}

export interface SubpageChoice {
  role: DocRole
  templateId: string
  skip?: boolean
}

/** A page under a pasted one, as listed for the reviewer to classify. */
export interface SubpageInfo {
  pageId: string
  title: string
  /** Titles between the pasted page and this one (folders included). */
  trail: string[]
}

/**
 * The role a page most likely plays, from its title: a TDD / design / iOS /
 * SDK / Android page is a TDD, anything else a functional spec.
 */
export function guessRole(title: string): DocRole {
  return /tdd|design|thi[eế]t.?k[eế]|\bios\b|\bsdk\b|android|backend|\bweb\b/i.test(title) ? 'tdd' : 'spec'
}

/** One fetched page, as a round saw it. */
export interface ConfluencePage {
  pageId: string
  url: string
  version: number
  /** The pasted page this one was reached from; equal to pageId for the page itself. */
  rootId: string
  /** Titles from the pasted page down to this one's parent. */
  trail: string[]
}

/** The Confluence pages of a round, in the order Claude was given them. */
export const confluencePages = (docs: DocFile[]) => docs.filter((d): d is DocFile & { source: ConfluencePage } => Boolean(d.source))

/**
 * The template a picked file most likely follows: a TDD whose name says "sdk"
 * gets the template whose name says "SDK", "ios" likewise; otherwise the
 * fallback (the repo's default). Specs and other files follow none.
 */
export function guessTemplate(
  file: { name: string; role: DocRole },
  templates: Array<{ id: string; name: string }>,
  fallback: string,
): string {
  if (file.role !== 'tdd') return ''
  for (const key of ['sdk', 'ios', 'android', 'backend', 'web']) {
    if (new RegExp(key, 'i').test(file.name)) {
      const hit = templates.find((t) => new RegExp(key, 'i').test(t.name))
      if (hit) return hit.id
    }
  }
  return fallback
}

/** A repository the reviewer keeps a dedicated clone of. */
/**
 * Một nhánh trong clone làm việc, kèm nó có ở origin hay chỉ có dưới máy.
 *
 * Ở đây chứ không ở `git.ts`: `git.ts` là `server-only`, mà form tự review
 * chạy ở client và cần đúng hình này để vẽ dấu "chưa push".
 */
export interface WorkBranch {
  name: string
  /** False khi origin chưa hề có nhánh này — đúng thứ tự review sinh ra để soi. */
  onRemote: boolean
}

export interface RepoPreset {
  id: string
  name: string
  /** Absolute path of the clone. The app fetches into it; nothing is checked out there. */
  localPath: string
  /**
   * Các clone bạn thật sự viết code trong đó — nguồn của tự review.
   *
   * Danh sách, không phải một: đo trên máy thật, hai clone cùng trỏ về
   * `atthetalk/viptalk-ios-x` và hai clone nữa cùng trỏ về SDK — bốn clone,
   * hai repo. Gom theo repo giữ được luật review riêng của repo, thứ mà một
   * danh sách đường dẫn phẳng không mang theo được.
   *
   * Tách khỏi `localPath` vì hai bên làm hai việc khác nhau: `localPath` là
   * clone review, sân sau của app, nơi nó fetch và dựng worktree thoải mái —
   * và nó chỉ phục vụ review PR / nhánh đã push. Clone làm việc là nơi bạn
   * đang gõ, app **chỉ đọc** từ đó.
   */
  workPaths: string[]
  /** `owner/name` on github.com — empty to review branches by hand only. */
  githubRepo: string
  /** Project-specific review checklist, appended to every prompt for this repo. */
  rules: string
  /**
   * Repo khác mà mỗi lần review code của repo này Claude đọc kèm để đối chiếu.
   *
   * Thật: app Classic (`viptalk-ios`) và app Lite (`viptalk-ios-x`) làm cùng
   * những tính năng trên hai codebase. Review một PR bên Classic thì bản Lite
   * đã chạy là chuẩn để so — cùng API, cùng luồng, cùng case lỗi. Chỉ đọc code
   * ở nhánh khai ở đây; không có diff, không review repo kia.
   */
  refs: RepoRef[]
}

/** Một repo đối chiếu của {@link RepoPreset}: đọc code ở nhánh nào. */
export interface RepoRef {
  repoId: string
  /** Nhánh trên origin, vd `ctalk/develop`. */
  branch: string
}

/**
 * Link đối chiếu tự thêm vào mỗi vòng review code của `repo` — mỗi repo khai
 * trong `refs` một link, chỉ có nhánh (không base → không diff). Bỏ qua repo
 * mà người dùng đã tự liên kết ở hồ sơ này: thứ họ chọn cụ thể hơn.
 */
export function referenceLinks(repo: RepoPreset, repos: RepoPreset[], chosen: PrLink[]): PrLink[] {
  return repo.refs
    .filter((r) => r.repoId !== repo.id && r.branch && !chosen.some((l) => l.repoId === r.repoId))
    .flatMap((r) => {
      const other = repos.find((x) => x.id === r.repoId)
      return other
        ? [{ repoId: r.repoId, prNumber: null, headRef: r.branch, baseRef: '', title: `${other.name} · ${r.branch}`, url: '', reference: true }]
        : []
    })
}

/**
 * A PR in another repo reviewed alongside this one — typically the SDK change
 * an iOS PR builds on, or the other way round. Claude reads its code and diff
 * for context; findings still land on this PR.
 */
export interface PrLink {
  repoId: string
  /** GitHub PR number; null for a branch pair picked by hand. */
  prNumber: number | null
  baseRef: string
  headRef: string
  title: string
  url: string
  /**
   * Clone làm việc, khi vế kia cũng đang dở **dưới máy** chứ không phải trên
   * GitHub.
   *
   * Đây là trường hợp thường gặp nhất khi sửa hai repo cùng lúc: đổi một API
   * trong SDK rồi sửa chỗ gọi bên iOS, cả hai đều chưa commit. Link theo PR
   * không chạm tới được trạng thái đó — `prepareLinks` hỏi `origin`, mà origin
   * thì chưa thấy gì.
   *
   * Khi trường này có giá trị, `headRef` và `baseRef` là **sha đã chốt** lúc
   * xếp hàng (ảnh chụp và HEAD của nó), không phải tên nhánh.
   */
  workPath?: string
  /**
   * Link tự thêm từ {@link RepoPreset.refs}: code để đối chiếu cách làm, không
   * phải vế kia của cùng một thay đổi — prompt nói với Claude khác hẳn.
   */
  reference?: boolean
  /**
   * PR đã đóng / đã merge: đỉnh nhánh đích lúc PR còn mở, để diff đo từ đó —
   * xem `PullSummary.baseSha`.
   */
  baseSha?: string
}

/**
 * Một nhánh chọn được để đối chiếu, kèm chỗ app sẽ đọc nó ra.
 *
 * Danh sách chỉ-origin không có nhánh bạn đang làm dở: nó chưa push. Nhưng
 * nhánh ấy mới là thứ đáng đối chiếu tài liệu nhất, nên nó phải chọn được —
 * và app phải biết đọc nó từ clone làm việc nào.
 */
export interface LocalBranch {
  name: string
  /** Clone làm việc chứa nhánh này. */
  workPath: string
}

/** Vế kia cũng đang sửa dở dưới máy, chưa push. */
export const isLocalLink = (l: Pick<PrLink, 'workPath'>) => Boolean(l.workPath)

/** A link as one round resolved it: what was actually compared, and where. */
export interface RoundLink extends PrLink {
  repoName: string
  baseSha: string
  headSha: string
  /** Worktree of the linked PR's head, readable by Claude via --add-dir. */
  workdir: string
  /** `git diff base head` of the linked PR, written out for Claude to Read. */
  diffPath: string
  /** Why it could not be prepared, when it could not. */
  error: string
  /** The linked PR had its own review queued or running at the same time (reviewed as a pair). */
  together?: boolean
}

export function linkLabel(l: Pick<PrLink, 'prNumber' | 'headRef' | 'title'>, repoName: string): string {
  return `${repoName} ${l.prNumber ? `#${l.prNumber}` : l.headRef}`
}

/**
 * How a comment speaks to the PR author. Vietnamese needs a pronoun that
 * encodes seniority: someone younger is simply mentioned (`@login`), someone
 * older gets "anh" / "chị" before the mention.
 */
export type Honorific = 'em' | 'anh' | 'chi'
export const HONORIFICS: Honorific[] = ['em', 'anh', 'chi']
export const HONORIFIC_LABEL: Record<Honorific, string> = { em: 'Em', anh: 'Anh', chi: 'Chị' }

export interface Addressee {
  /** GitHub username, without the @. */
  handle: string
  honorific: Honorific
}

/** The words that stand for the author in a comment: "@x", "anh @x", "chị @x". */
export function addressOf(a: Addressee): string {
  const at = `@${a.handle}`
  return a.honorific === 'anh' ? `anh ${at}` : a.honorific === 'chi' ? `chị ${at}` : at
}

export const cleanHandle = (h: string) => h.trim().replace(/^@+/, '')
export const validHandle = (h: string) => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(h)

/**
 * A document template — what a TDD iOS / TDD SDK is supposed to look like.
 * A doc review checks the document against it: sections present, in order,
 * filled in, and the checklist met.
 */
export interface DocTemplate {
  id: string
  name: string
  /** Required sections / rules in prose — the checklist the files may not spell out. */
  note: string
  /** The template itself: PDF / Markdown / text, stored under data/code-review/docs/templates. */
  files: DocFile[]
  /** Repos this template is the default for when reviewing their documents. */
  repoIds: string[]
}

/**
 * A test Claude suggests the reviewer run on their own machine to confirm or
 * rule out a finding. Suggested only — the app never runs it.
 */
export interface TestSuggestion {
  /** What the run would show. */
  purpose: string
  /** Shell command, from the repository root. */
  command: string
  /** How to read the result: what a pass / a failure means for the review. */
  expect: string
  /** Titles of the findings it bears on. */
  findings: string[]
}

/** Category of a finding the reviewer wrote on a line in "Thay đổi code", not Claude. */
export const OWN_CATEGORY = 'Bạn viết'

export interface FindingView {
  id: number
  roundId: number
  prevId: number | null
  file: string
  line: number | null
  endLine: number | null
  location: string
  severity: Severity
  category: string
  title: string
  body: string
  snippet: string
  snippetStart: number
  inDiff: boolean
  origin: 'new' | 'carried'
  status: FindingStatus
  followNote: string
  /** The GitHub comment this finding was posted as — replies hang off it. */
  ghCommentId: number | null
  ghUrl: string
  /** Carried findings already on GitHub: the reply Claude drafted for that thread. */
  followReply: string
  /** Set once that reply is posted. */
  followSentUrl: string
  /** Doc findings on Confluence: the page it is about ('' = not known). */
  docRef: string
  /** Doc findings: the exact text the comment hangs on, for an inline comment. */
  quote: string
  /** Once posted to Confluence: 'inline' | 'footer' — replies go to the same kind. */
  commentKind: '' | 'inline' | 'footer'
  /** Someone else already said this on the PR — not sent by default. */
  raisedBy: RaisedBy | null
}

/** Who already raised a finding on the PR, and where. */
export interface RaisedBy {
  author: string
  /** That comment on GitHub. */
  url: string
  /** What this finding adds, or "trùng" — Claude's words. */
  note: string
}

/** A `raised_by` from Claude, kept only if it points at a comment on this repo's PRs. */
export function cleanRaisedBy(v: unknown, githubRepo: string): RaisedBy | null {
  if (!v || typeof v !== 'object' || !githubRepo) return null
  const r = v as Record<string, unknown>
  const url = String(r.url ?? '').trim()
  const author = String(r.author ?? '').trim().replace(/^@/, '')
  if (!author || !url.startsWith(`https://github.com/${githubRepo}/pull/`)) return null
  return { author: author.slice(0, 80), url: url.slice(0, 300), note: String(r.note ?? '').trim().slice(0, 500) }
}

export interface RoundView {
  id: number
  itemId: number
  round: number
  state: RoundState
  baseSha: string
  headSha: string
  /** Branch `headSha` came from (origin/<ref>, fetched for the round); '' for rounds before this was kept. */
  headRef: string
  prevHeadSha: string
  docs: DocFile[]
  links: RoundLink[]
  testPlan: TestSuggestion[]
  verdict: Verdict | ''
  summary: string
  message: string
  costUsd: number
  createdAt: number
  startedAt: number | null
  endedAt: number | null
}

export interface ItemView {
  id: number
  kind: ItemKind
  repoId: string
  title: string
  prNumber: number | null
  baseRef: string
  headRef: string
  author: string
  url: string
  /**
   * Clone làm việc hồ sơ này đọc ra — rỗng khi nó đọc từ `origin`.
   *
   * Tự review luôn có: nó soi ảnh chụp dưới máy. Review tài liệu có khi người
   * dùng chọn một nhánh **chưa push** để đối chiếu — `origin/<nhánh>` lúc ấy
   * không tồn tại, và chỉ clone làm việc mới có nó.
   *
   * Lưu trên hồ sơ chứ không suy lại từ repo: một repo khai nhiều clone, và
   * vòng review sau phải soi đúng cái clone vòng trước đã soi.
   */
  workPath: string
  /**
   * Tự review: tên nhánh clone làm việc đang đứng lúc xếp hàng.
   *
   * `headRef` của tự review là một sha, nên tên nhánh phải giữ riêng — đó là
   * chỗ `detectJiraKeys` tìm mã ticket. Rỗng với PR và tài liệu, vốn đã có
   * `headRef` là tên nhánh.
   */
  headBranch: string
  note: string
  status: 'open' | 'archived'
  seenAt: number | null
  links: PrLink[]
  /** Set on this PR; null = fall back to what is remembered for the author. */
  addressee: Addressee | null
  /** Doc reviews: the template it is checked against; '' = none. */
  templateId: string
  /** Confluence pages fetched afresh by every round (doc reviews, and PR reviews as context). */
  sources: ConfluenceRef[]
  /** PR reviews: Jira tickets to read as requirements. */
  jira: JiraContext
  /** PRs this review followed before, oldest first — the member closed one and reopened the work as another. */
  movedFrom: MovedPr[]
  /**
   * The reviewer's own PR: they read the findings and fix the code themselves,
   * then run the next round. Findings are written as fix-it notes and nothing
   * is offered for posting to GitHub.
   */
  selfReview: boolean
  updatedAt: number
}

export interface MovedPr {
  prNumber: number
  url: string
  /** Epoch seconds the review moved off it. */
  at: number
}

/** The PR a GitHub comment / review link sits on, from its URL. */
export function ghPrNumber(url: string): number | null {
  const m = /\/pull\/(\d+)/.exec(url)
  return m ? Number(m[1]) : null
}

/**
 * Whether a finding is on the PR the review follows now. One posted on a PR
 * the review moved off still shows its old link, but counts as not posted:
 * its thread cannot be replied to from here and it can go to the new PR.
 */
export function postedHere(f: Pick<FindingView, 'ghUrl'>, prNumber: number | null): boolean {
  if (!f.ghUrl) return false
  const on = ghPrNumber(f.ghUrl)
  return on === null || prNumber === null || on === prNumber
}

/** A row on the dashboard: the item plus where its latest round stands. */
export interface ItemSummary extends ItemView {
  latest: RoundView | null
  rounds: number
  openFindings: number
}

export const shortSha = (sha: string) => sha.slice(0, 7)

export function where(f: Pick<FindingView, 'file' | 'line' | 'endLine' | 'location'>): string {
  if (f.location && !f.file) return f.location
  if (!f.file) return ''
  if (!f.line) return f.file
  return f.endLine && f.endLine > f.line
    ? `${f.file}:${f.line}-${f.endLine}`
    : `${f.file}:${f.line}`
}

/** What goes into the clipboard for one finding — the comment itself, nothing else. */
export function findingClipboard(f: FindingView, kind: ItemKind): string {
  if (kind === 'doc') {
    const cat = DOC_CATEGORY_LABEL[f.category as DocCategory] ?? f.category
    const loc = f.location ? ` (${f.location})` : ''
    return `**[${cat}]${loc} ${f.title}**\n${f.body}`.trim()
  }
  return f.body.trim()
}

/**
 * Every still-relevant finding as one markdown comment, for reviewers who would
 * rather paste once than twenty times. Inline-able findings go first by file.
 */
export function allClipboard(kind: ItemKind, findings: FindingView[]): string {
  const live = findings.filter((f) => f.status !== 'dismissed' && f.status !== 'fixed')
  const parts: string[] = []
  if (live.length) {
    const lines = live.map((f, i) => {
      const loc = kind === 'doc' ? f.location : where(f)
      const tag =
        kind === 'doc'
          ? DOC_CATEGORY_LABEL[f.category as DocCategory] ?? f.category
          : SEVERITY_LABEL[f.severity]
      const head = `${i + 1}. **[${tag}]${loc ? ` \`${loc}\`` : ''}** ${f.title}`
      return `${head}\n${indent(f.body.trim())}`
    })
    parts.push(lines.join('\n\n'))
  }
  return parts.join('\n\n---\n\n')
}

const indent = (s: string) =>
  s
    .split('\n')
    .map((l) => (l ? `   ${l}` : l))
    .join('\n')

/** GitHub link to a line at the reviewed sha, when the item is a GitHub PR. */
export function blobUrl(githubRepo: string, sha: string, f: FindingView): string {
  if (!githubRepo || !sha || !f.file) return ''
  const anchor = f.line ? `#L${f.line}${f.endLine && f.endLine > f.line ? `-L${f.endLine}` : ''}` : ''
  return `https://github.com/${githubRepo}/blob/${sha}/${f.file}${anchor}`
}

/**
 * Where a finding can sit on GitHub's diff, or null when it cannot.
 *
 * GitHub accepts a comment only on lines inside a diff hunk, and a multi-line
 * one only when its first and last line are inside the SAME hunk — otherwise
 * it answers "could not be resolved". A finding often spans a few lines past
 * the hunk's edge (the closing brace of a function), so the range is trimmed
 * to the part that overlaps the best hunk instead of being refused.
 *
 * `ranges` are the new-side [start, end] line ranges of the file's hunks.
 */
export function anchorInDiff(
  ranges: Array<[number, number]> | undefined,
  line: number | null,
  endLine: number | null,
): { line: number; startLine?: number } | null {
  if (!ranges?.length || !line) return null
  const from = line
  const to = endLine && endLine > line ? endLine : line
  let best: [number, number] | null = null
  let overlap = 0
  for (const [a, b] of ranges) {
    const o = Math.min(b, to) - Math.max(a, from) + 1
    // Prefer the hunk holding the first line — where the finding points.
    if (o > overlap || (o === overlap && o > 0 && from >= a && from <= b)) {
      best = [Math.max(a, from), Math.min(b, to)]
      overlap = o
    }
  }
  if (!best || overlap <= 0) return null
  const [s, e] = best
  return e > s ? { line: e, startLine: s } : { line: s }
}
