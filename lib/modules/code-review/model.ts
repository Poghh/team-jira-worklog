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
  /** Where the repo's PRs / MRs live: GitHub (default) or GitLab — the way back stays open by switching this. */
  forge?: 'github' | 'gitlab'
  /** The project's path on GitLab (`group/subgroup/name`), with `forge: 'gitlab'`. */
  gitlabProject?: string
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
  /** Computed for the screens, never saved: the web address of its PRs / MRs (`webRepo` — see `webBase`). */
  web?: string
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

/** The repo's web address as the screens get it ('' = no PR / MR forge: branches only). */
export const repoWeb = (r: Pick<RepoPreset, 'githubRepo' | 'web'>) => (r.web !== undefined ? r.web : r.githubRepo)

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

/**
 * A repo's web address from what the screens are handed (`webRepo` on the server): `owner/name` is GitHub, a full
 * `https://…/group/name/-` is GitLab. `<base>/blob/…`, `/tree/…`, `/commit/…` read the same on both.
 */
export const webBase = (repo: string) => (/^https?:\/\//.test(repo) ? repo.replace(/\/+$/, '') : `https://github.com/${repo}`)
export const isGitlabWeb = (repo: string) => /^https?:\/\//.test(repo)
/** Where one PR / MR of the repo lives. */
export const reviewUrl = (repo: string, n: number) => (isGitlabWeb(repo) ? `${webBase(repo)}/merge_requests/${n}` : `${webBase(repo)}/pull/${n}`)

/** A `raised_by` from Claude, kept only if it points at a comment on this repo's PRs. */
export function cleanRaisedBy(v: unknown, githubRepo: string): RaisedBy | null {
  if (!v || typeof v !== 'object' || !githubRepo) return null
  const r = v as Record<string, unknown>
  const url = String(r.url ?? '').trim()
  const author = String(r.author ?? '').trim().replace(/^@/, '')
  if (!author || !url.startsWith(isGitlabWeb(githubRepo) ? `${webBase(githubRepo)}/merge_requests/` : `https://github.com/${githubRepo}/pull/`)) return null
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
  // GitHub `/pull/12`, GitLab `/-/merge_requests/12`.
  const m = /\/(?:pull|merge_requests)\/(\d+)/.exec(url)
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
  /** The latest round's open findings by severity. */
  openBySeverity: Record<Severity, number>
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
  const to = f.endLine && f.endLine > f.line! ? (isGitlabWeb(githubRepo) ? `-${f.endLine}` : `-L${f.endLine}`) : ''
  const anchor = f.line ? `#L${f.line}${to}` : ''
  return `${webBase(githubRepo)}/blob/${sha}/${f.file}${anchor}`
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

/* ── rebuttals (self review) ───────────────────────────────────────────── */

/** How the review session answered a rebuttal from the Claude fixing the code. */
export const STANCE_LABEL = { agree: 'Đồng ý', partly: 'Đồng ý một phần', hold: 'Giữ ý kiến' } as const
export type Stance = keyof typeof STANCE_LABEL

export const isStance = (v: unknown): v is Stance => typeof v === 'string' && v in STANCE_LABEL

/** A finding and the earlier rounds' versions of it (via prevId), newest first. */
export function findingChain(f: { id: number; prevId: number | null }, all: Array<{ id: number; prevId: number | null }>): number[] {
  const byId = new Map(all.map((x) => [x.id, x]))
  const out: number[] = []
  let cur: { id: number; prevId: number | null } | undefined = f
  while (cur && !out.includes(cur.id)) {
    out.push(cur.id)
    cur = cur.prevId ? byId.get(cur.prevId) : undefined
  }
  return out
}

/* ── Copilot on the PR ──────────────────────────────────────────────────── */

/**
 * GitHub's Copilot code review: "copilot-pull-request-reviewer" (GraphQL, and
 * REST reviews with "[bot]"), "Copilot" on its REST inline comments.
 */
export const isCopilot = (login: string) => /^copilot(-pull-request-reviewer)?(\[bot\])?$/i.test(login.trim())

/**
 * How Copilot took the author's answer in a review thread. `doubt` wins over
 * `accept`: "makes sense, but this needs a closer look" is not a yes.
 * `unclear` — neither — is left for the review to read.
 */
export function copilotReplyStance(body: string): 'accept' | 'doubt' | 'unclear' {
  const t = body.replace(/\s+/g, ' ')
  if (
    /closer look|take (another|a second) look|double[- ]check|worth (verifying|checking)|not (entirely )?sure|unclear|still (a|an|the|some)? ?(risk|concern|issue|problem)|may still|could still|might still|recommend|consider|however|xem (kỹ|lại)|kiểm tra lại/i.test(t)
  )
    return 'doubt'
  if (/makes sense|understood|got it|sounds good|that works|fair (point|enough)|i agree|agreed|thanks for (the )?(clarif|explain)|no (further )?(change|action)s? (is |are )?needed|hợp lý|đồng ý/i.test(t)) return 'accept'
  return 'unclear'
}

/**
 * Copilot's review summary is HTML for github.com (pictures, <details>,
 * marker comments). Keep the words: drop comments and images, unwrap tags.
 */
export function plainBotBody(body: string): string {
  return body
    .replace(/<!--[\s\S]*?-->/g, '')
    // Severity is drawn as an image: keep its alt text ("Medium severity").
    .replace(/<picture>[\s\S]*?<\/picture>/gi, (p) => {
      const alt = /alt="([^"]*)"/i.exec(p)?.[1]
      return alt ? `[${alt}]` : ''
    })
    .replace(/<img\b[^>]*>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(details|summary|strong|b|em|i|p|div|span|sub|sup|code)\b[^>]*>/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Claude's take on one Copilot comment. */
export type CopilotVerdictKind = 'fix' | 'partly' | 'wrong' | 'done'

/**
 * What to do about it — the triage that stops the back-and-forth: fix it in
 * this PR, answer Copilot and move on, or talk it through with someone.
 */
export type CopilotAction = 'fix' | 'reply' | 'discuss'

export interface CopilotVerdict {
  /** The thread's first comment (Copilot's) — GitHub databaseId; 0 for an issue with no thread. */
  commentId: number
  /** An issue with no thread ("previously missed"): its title, as Copilot wrote it. */
  title: string
  verdict: CopilotVerdictKind
  action: CopilotAction
  /** Correct but out of proportion (too strict, theoretical, nit, process) — worth a reply, not a fix. */
  tooStrict: boolean
  reason: string
  /** A reply for the thread on the PR; may be ''. */
  reply: string
  /** When the review missed a real issue: the general rule to remember for later PRs; may be ''. */
  lesson: string
}

export const COPILOT_ACTION_LABEL: Record<CopilotAction, string> = {
  fix: '🛠 Cần fix',
  reply: '💬 Reply rồi bỏ qua',
  discuss: '🗣 Cần trao đổi',
}

export const isCopilotAction = (v: unknown): v is CopilotAction => v === 'fix' || v === 'reply' || v === 'discuss'

export const COPILOT_VERDICT_LABEL: Record<CopilotVerdictKind, string> = {
  fix: 'Đúng — cần fix',
  partly: 'Đúng một phần',
  wrong: 'Copilot sai',
  done: 'Đã sửa rồi',
}

export function parseCopilotVerdicts(raw: unknown): CopilotVerdict[] {
  let v = raw
  if (typeof v === 'string') {
    try {
      v = v ? JSON.parse(v) : []
    } catch {
      return []
    }
  }
  if (!Array.isArray(v)) return []
  return v.flatMap((x) => {
    const n = Number(x?.comment_id ?? x?.commentId ?? 0)
    const id = Number.isInteger(n) && n > 0 ? n : 0
    const title = id ? '' : String(x?.title ?? '').trim()
    const verdict = String(x?.verdict ?? '')
    if ((!id && !title) || !(verdict in COPILOT_VERDICT_LABEL)) return []
    const kind = verdict as CopilotVerdictKind
    // Older turns had no triage: right → fix, wrong / already fixed → reply.
    const action: CopilotAction = isCopilotAction(x?.action) ? x.action : kind === 'fix' || kind === 'partly' ? 'fix' : 'reply'
    return [{ commentId: id, title, verdict: kind, action, tooStrict: x?.too_strict === true || x?.tooStrict === true, reason: String(x?.reason ?? '').trim(), reply: String(x?.reply ?? '').trim(), lesson: String(x?.lesson ?? '').trim() }]
  })
}

/** One key for a verdict: its Copilot comment, or the title of an issue with no thread. */
export const verdictKey = (v: { commentId: number; title: string }) => (v.commentId ? `c${v.commentId}` : `t${v.title.trim().toLowerCase()}`)

/** A Copilot comment's id from its link (`…/pull/2056#discussion_r4752188866`); 0 if not one. */
export function copilotCommentId(url: string): number {
  const m = /#discussion_r(\d+)$/.exec(url.trim())
  return m ? Number(m[1]) : 0
}

/** Claude's latest verdict per Copilot comment, across every finished chat turn. */
export function latestCopilotVerdicts(turns: Array<{ state: string; copilot: CopilotVerdict[] }>): Map<string, CopilotVerdict> {
  const out = new Map<string, CopilotVerdict>()
  for (const t of turns) if (t.state === 'done') for (const v of t.copilot) out.set(verdictKey(v), v)
  return out
}

/* ── Copilot's overview: what it still sees, what it saw fixed ─────────── */

export interface CopilotIssue {
  severity: string
  title: string
  /** Its thread's first comment; 0 for an issue with no thread (a "missed" one). */
  commentId: number
  /** First raised in this review. */
  isNew: boolean
  /** Missed issues only: `file:line` and the text, which has no thread to live in. */
  where: string
  body: string
}

export interface CopilotOverview {
  /** "Changes recommended", "Looks good"… ('' if not stated). */
  verdict: string
  summary: string
  open: CopilotIssue[]
  /** Raised now on code that did not change since its last review. */
  missed: CopilotIssue[]
  resolved: CopilotIssue[]
  /** Copilot could not review (quota…): its message. */
  failed: string
}

const decode = (s: string) =>
  s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/​/g, '')

/**
 * Copilot's review summary ("ccr-overview"), read into lists. Its sections
 * are <details> blocks headed "N open issues", "N previously missed issue(s)",
 * "N resolved since last review"; each issue a line `[Severity] [Title](…#discussion_rID) · New`.
 * null when the body is not such a summary.
 */
export function parseCopilotOverview(body: string): CopilotOverview | null {
  if (/unable to review/i.test(body) && !/ccr-overview/.test(body)) {
    return { verdict: '', summary: '', open: [], missed: [], resolved: [], failed: plainBotBody(body) }
  }
  if (!/ccr-overview/.test(body)) return null
  const text = plainBotBody(body)
  const verdict = /^###\s*(?:\S+\s+)?(.+)$/m.exec(text)?.[1]?.trim() ?? ''
  const afterVerdict = text.split(/^###.*$/m)[1] ?? ''
  const summary = afterVerdict.trim().split(/\n\s*\n/)[0]?.trim() ?? ''

  // Sections by their "N <heading>" line (the <summary> text, unwrapped).
  const section = (re: RegExp): string => {
    const lines = body.split('\n')
    const i = lines.findIndex((l) => re.test(plainBotBody(l)))
    if (i < 0) return ''
    const out: string[] = []
    let depth = 1
    for (const l of lines.slice(i + 1)) {
      depth += (l.match(/<details\b/gi) ?? []).length - (l.match(/<\/details>/gi) ?? []).length
      if (depth <= 0) break
      out.push(l)
    }
    return out.join('\n')
  }
  const sev = (s: string) => /\[([^\]]*severity)\]/i.exec(s)?.[1] ?? ''
  const listed = (block: string): CopilotIssue[] =>
    plainBotBody(block)
      .split('\n')
      .flatMap((l) => {
        const m = /\[((?:[^\[\]]|\[[^\]]*\])+)\]\((https?:[^)]*#discussion_r(\d+))\)(.*)$/.exec(l)
        if (!m) return []
        return [{ severity: sev(l), title: decode(m[1]), commentId: Number(m[3]), isNew: /·\s*New\b/i.test(m[4]), where: '', body: '' }]
      })
  const missedBlock = section(/^\d+\s+previously missed issues?/i)
  const missed: CopilotIssue[] = []
  for (const m of missedBlock.matchAll(/<summary>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/gi)) {
    const head = decode(plainBotBody(m[1]))
    const rest = decode(plainBotBody(m[2]))
    const where = /`([^`]+:\d+)`/.exec(rest)?.[1] ?? ''
    missed.push({
      severity: sev(head),
      title: head.replace(/^\[[^\]]*\]\s*/, '').trim(),
      commentId: 0,
      isNew: true,
      where,
      body: rest.replace(/`[^`]+:\d+`/, '').trim(),
    })
  }
  return {
    verdict: decode(verdict),
    summary: decode(summary),
    open: listed(section(/^\d+\s+open issues?/i)),
    missed,
    resolved: listed(section(/^\d+\s+resolved since last review/i)),
    failed: '',
  }
}

/** Where one Copilot issue stands against the review's findings. */
export type CopilotSyncKind =
  /** Copilot sees it fixed; the finding is still open → mark it fixed. */
  | 'resolved-open'
  /** Copilot sees it fixed, and so does the review (or there was no finding). */
  | 'resolved-ok'
  /** Still open, and a finding tracks it. */
  | 'open-tracked'
  /** Still open for Copilot, but the review marked its finding fixed → look again. */
  | 'open-but-fixed'
  /** Still open; the reviewer chose to skip its finding → answer Copilot. */
  | 'open-skipped'
  /** Open (or newly "missed") and no finding yet → have Claude check it. */
  | 'untracked'
  /** No finding, but Claude has triaged it — its label says what to do. */
  | 'triaged'
  /** Still open on Copilot's side, but the reviewer answered it already and no finding asks for a fix → settled. */
  | 'replied'

export interface CopilotSyncRow {
  issue: CopilotIssue
  section: 'open' | 'missed' | 'resolved'
  finding: FindingView | null
  kind: CopilotSyncKind
  /** Claude's latest triage of it, if any. */
  verdict: CopilotVerdict | null
}

const STILL_OPEN: FindingStatus[] = ['open', 'partial', 'not_fixed']

/** Copilot's latest overview against a round's findings, matched by the Copilot comment a finding names. */
export function copilotSync(
  ov: CopilotOverview,
  findings: FindingView[],
  opts: {
    /** Copilot comments whose thread the reviewer has answered. */
    replied?: Set<number>
    verdicts?: Map<string, CopilotVerdict>
  } = {},
): CopilotSyncRow[] {
  const byComment = new Map<number, FindingView>()
  const byTitle = new Map<string, FindingView>()
  for (const f of findings) {
    if (!f.raisedBy || !isCopilot(f.raisedBy.author)) continue
    const id = copilotCommentId(f.raisedBy.url)
    if (id) byComment.set(id, f)
    // An issue with no thread is named by its title in the note.
    else if (f.raisedBy.note) byTitle.set(f.raisedBy.note.trim().toLowerCase(), f)
  }
  const row = (issue: CopilotIssue, section: CopilotSyncRow['section']): CopilotSyncRow => {
    const f = (issue.commentId ? byComment.get(issue.commentId) : byTitle.get(issue.title.trim().toLowerCase())) ?? null
    const verdict = opts.verdicts?.get(verdictKey(issue)) ?? null
    const answered = Boolean(issue.commentId && opts.replied?.has(issue.commentId))
    let kind: CopilotSyncKind
    if (section === 'resolved') kind = f && STILL_OPEN.includes(f.status) ? 'resolved-open' : 'resolved-ok'
    else if (answered && (!f || f.status === 'dismissed') && verdict?.action !== 'fix') kind = 'replied'
    else if (!f) kind = verdict ? 'triaged' : 'untracked'
    else if (f.status === 'fixed') kind = 'open-but-fixed'
    else if (f.status === 'dismissed') kind = 'open-skipped'
    else kind = 'open-tracked'
    return { issue, section, finding: f, kind, verdict }
  }
  return [...ov.open.map((i) => row(i, 'open')), ...ov.missed.map((i) => row(i, 'missed')), ...ov.resolved.map((i) => row(i, 'resolved'))]
}

/** The newest Copilot review that is an overview (or a "could not review"), with when and on which commit. */
export function latestCopilotOverview(
  reviews: Array<{ author: string; body: string; submittedAt: string; commit: string; url: string }>,
): { overview: CopilotOverview; at: string; commit: string; url: string } | null {
  const mine = reviews.filter((r) => isCopilot(r.author)).sort((a, b) => a.submittedAt.localeCompare(b.submittedAt))
  for (const r of mine.reverse()) {
    const overview = parseCopilotOverview(r.body)
    if (overview) return { overview, at: r.submittedAt, commit: r.commit, url: r.url }
  }
  return null
}

/**
 * What a Copilot check should look at: every point still open that Claude
 * has not triaged yet (with or without a finding), and any where the review
 * says fixed but Copilot does not. Triaged once, a point is not re-argued.
 */
export const needsTriage = (r: CopilotSyncRow) => r.section !== 'resolved' && r.kind !== 'replied' && (!r.verdict || r.kind === 'open-but-fixed')

/* ── "Đã chốt ở PR trước": a PR description section for promotion PRs ───── */

/** One review thread of an earlier PR that was answered or resolved. */
export interface CarryPoint {
  path: string
  line: number | null
  raisedBy: string
  raised: string
  decidedBy: string
  /** The last human reply, or '' when the thread was only resolved. */
  decision: string
  url: string
  resolved: boolean
  /**
   * Fixed on that PR (a "fixed" reply, or resolved with no word after the code
   * under it changed), not argued against. Still carried: a promotion PR gets
   * the same comments again in its first review, and "already fixed there"
   * is what stops them.
   */
  fixed?: boolean
}

/**
 * A thread reply that says the point was fixed ("đã sửa", "fixed in abc1234")
 * rather than argued against. "Đã review ở PR trước" carries only the points
 * the author pushed back on and kept — a fixed point needs no reminder. Words
 * that keep the code as is win: "không sửa, đã thêm comment" is a rebuttal.
 */
export function isFixReply(body: string): boolean {
  // A note that the point went into the description's settled section ("(Đã thêm vào mục
  // "Đã chốt".)", "Đã sửa điểm 7 trong mục Đã chốt") is bookkeeping, not a code fix.
  const t = body.replace(SETTLED_NOTE, ' ').replace(/\s+/g, ' ')
  // It opens by saying it was fixed: that is the call. "không đổi", "giữ nguyên" further down describe the fix.
  const opening = t.replace(/`[^`]*`/g, '`').trim().split(/[.:;!]/)[0]!
  if (/^(đúng|chính xác|nhận xét đúng|ok)?[\s,]*đã (tái hiện[^,]* và )?(sửa|fix|siết|bổ sung)(?![^,]*(comment|chú thích|ghi chú))/i.test(opening) && !/không|giữ nguyên/i.test(opening)) return true
  if (/không (cần )?(sửa|fix|đổi|thêm|xử lý)|giữ nguyên|không đáng|won'?t fix|will not fix|not (going to|gonna) (fix|change)|no (code )?change|not needed|by design|intended|as designed|keep (it )?as is/i.test(t)) return false
  return /đã (sửa|fix|cập nhật|thêm|đổi|bỏ|xoá|xóa|xử lý|chuyển|tách|update)|(sửa|fix) (rồi|xong|ở commit|trong commit|in )|\b(fixed|done|addressed|updated|applied|changed|resolved in|good catch)\b|(?:^|[\s(,:;])(ở|tại|in|trong|at|commit)\s+`?(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/i.test(t)
}

/** A sentence or parenthesis that only points at the settled section of a PR description. */
const SETTLED_NOTE = /\(?[^.()\n]*(mục\s*["“]?đã chốt|mô tả PR|PR description|settled (section|points))[^.()\n]*[.)]*/gi

/**
 * Turns `@name` into code so a description written for Copilot doesn't notify
 * that person (or whoever owns a handle like `@MainActor`) on every edit. Code
 * spans are left alone, and `a@b` (an email) isn't a mention.
 */
export function defuseMentions(s: string): string {
  return s
    .split('`')
    .map((part, i) => (i % 2 ? part : part.replace(/(^|[^\w/.-])@([A-Za-z0-9][\w-]*)/g, '$1`@$2`')))
    .join('`')
}

/** A work branch (`ctalk/feature/…`, `…/task/…`): other PRs may have been merged into it. */
export const isWorkBranch = (ref: string) => /^[a-z0-9-]+\/(feature|bugfix|task|hotfix|resolve)\//i.test(ref.trim())

/**
 * Where a review thread on an earlier PR ended, for the review of the PR that
 * carries its code further:
 * - `settled` — the author argued and kept the code (and Copilot did not push back);
 * - `doubt` — Copilot answered the author back still unsure ("needs a closer look");
 * - `answered` — Copilot answered back in words that read neither way;
 * - `fixed` — the author said it was fixed, or the thread was resolved without a word;
 * - `open` — nobody answered.
 */
export type ChildThreadState = 'settled' | 'doubt' | 'answered' | 'fixed' | 'open'

export interface ChildThread {
  path: string
  line: number | null
  raisedBy: string
  raised: string
  replies: Array<{ author: string; body: string }>
  state: ChildThreadState
  url: string
}

/** A PR merged into the branch under review (task → feature…), with its review threads. */
export interface ChildPr {
  number: number
  url: string
  title: string
  head: string
  base: string
  threads: ChildThread[]
}

export function childThreadState(
  comments: Array<{ author: string; bot: boolean; body: string }>,
  o: { resolved: boolean; prAuthor: string },
): ChildThreadState {
  const [first, ...rest] = comments
  if (!first) return 'open'
  const humans = rest.filter((c) => !c.bot && !isCopilot(c.author))
  // The PR author's word is the call; a reviewer's "ok" after it is not.
  const last = humans.filter((c) => c.author.toLowerCase() === o.prAuthor.toLowerCase()).at(-1) ?? humans.at(-1)
  if (!last) return o.resolved ? 'fixed' : 'open'
  if (isFixReply(last.body)) return 'fixed'
  if (isCopilot(first.author) && !o.resolved) {
    const answer = rest.slice(rest.indexOf(last) + 1).filter((c) => isCopilot(c.author)).at(-1)
    const stance = answer ? copilotReplyStance(answer.body) : 'accept'
    if (stance === 'doubt') return 'doubt'
    if (stance === 'unclear') return 'answered'
  }
  return 'settled'
}

/** First sentence-ish of a comment, without quotes, code blocks or markdown noise. */
export function gist(text: string, max = 220): string {
  const flat = text
    .replace(/```[\s\S]*?```/g, ' ')
    .split('\n')
    .filter((l) => !l.trim().startsWith('>'))
    .join(' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[*_#]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (flat.length <= max) return flat
  const cut = flat.slice(0, max)
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '))
  return end > max * 0.5 ? cut.slice(0, end + 1) : `${cut.replace(/\s+\S*$/, '')}…`
}

/** Heading of the settled-points section, so the review prompt can find it in a PR description. */
export const SETTLED_HEADING = '## Đã review ở PR trước'
/** Same heading when the PR description is written in English. */
export const SETTLED_HEADING_EN = '## Already reviewed in the previous PR'

/** A level-2 heading of a settled-points section: the one this app writes, or a hand-written "## Đã chốt…". */
const SETTLED_SECTION = /^##\s+(Đã review ở PR trước|Đã chốt|Already reviewed)/i

/**
 * Splits a PR description into its settled-points sections and the rest. The
 * review prompt shows the settled part whole and on its own, with the rule not
 * to raise those points again — left inside the description, it is cut with the
 * rest of a long body, and it usually sits at the end.
 */
export function splitSettled(body: string): { rest: string; settled: string } {
  const lines = body.split('\n')
  const rest: string[] = []
  const settled: string[] = []
  let inSettled = false
  for (const line of lines) {
    const t = line.trim()
    if (/^##\s/.test(t)) inSettled = SETTLED_SECTION.test(t)
    if (inSettled) settled.push(line)
    else rest.push(line)
  }
  return { rest: rest.join('\n').trim(), settled: settled.join('\n').trim() }
}

/**
 * Where settled points come from: an earlier PR on GitHub, or this app's
 * reviews of a branch (`number` null, `label` says which).
 */
export interface CarryPr {
  number: number | null
  url: string
  /** Branch that PR went into; '' for a branch review. */
  base: string
  /** Shown instead of the PR number for a branch review. */
  label?: string
  /** The PR's title and head branch, when it is a PR. */
  title?: string
  head?: string
  points: CarryPoint[]
  dismissed: { where: string; title: string }[]
}

const carrySource = (p: CarryPr, en: boolean) =>
  p.number ? `[#${p.number}](${p.url})${p.base ? ` (→ \`${p.base}\`)` : ''}` : (p.label ?? (en ? 'an earlier review' : 'review trước'))

/** A point's file, from `path` or a `where` like `a/b.swift:12-14`; '' when it has none. */
const fileOf = (where: string) => where.replace(/:\d+(-\d+)?$/, '')

/** The decision as words, so the same answer pasted on two PRs reads the same. */
const sameDecision = (s: string) => s.replace(SETTLED_NOTE, ' ').replace(/\s+/g, ' ').trim().toLowerCase()

/**
 * The points worth carrying into a PR's description:
 * - only in the files its diff has (`files`; `null`/absent keeps all) — Copilot
 *   comments on diff lines only, so a point elsewhere can't stop a thread. A
 *   point with no file stays;
 * - each once: the same decision on the same file, carried by several earlier
 *   PRs (a task PR, then the feature PR that brought it up), is kept on the
 *   latest of them — a branch review counts as the latest.
 */
export function trimCarried(prs: CarryPr[], files?: string[] | null): CarryPr[] {
  const inDiff = (file: string) => !files || !file || files.includes(file)
  const latestFirst = [...prs.keys()].sort((a, b) => (prs[b]!.number ?? Infinity) - (prs[a]!.number ?? Infinity))
  const seen = new Set<string>()
  const keep = new Map<number, { points: Set<number>; dismissed: Set<number> }>()
  for (const i of latestFirst) {
    const pr = prs[i]!
    const k = { points: new Set<number>(), dismissed: new Set<number>() }
    pr.points.forEach((p, j) => {
      if (!inDiff(p.path)) return
      const key = `p|${p.fixed ? 'f' : 'k'}|${p.path}|${sameDecision(p.decision) || sameDecision(p.raised)}`
      if (seen.has(key)) return
      seen.add(key)
      k.points.add(j)
    })
    pr.dismissed.forEach((d, j) => {
      if (!inDiff(fileOf(d.where))) return
      const key = `d|${fileOf(d.where)}|${sameDecision(d.title)}`
      if (seen.has(key)) return
      seen.add(key)
      k.dismissed.add(j)
    })
    keep.set(i, k)
  }
  return prs.map((pr, i) => ({
    ...pr,
    points: pr.points.filter((_, j) => keep.get(i)!.points.has(j)),
    dismissed: pr.dismissed.filter((_, j) => keep.get(i)!.dismissed.has(j)),
  }))
}

/**
 * Markdown for the description of a PR that carries already-reviewed code to
 * another branch: each point settled on the earlier PRs, where it is, what was
 * decided and the thread — so Copilot and reviewers see it was discussed.
 *
 * The decision is kept long enough to hold its premise: a settled point that
 * loses its "only when …" reads as a blanket claim, and the next review raises
 * the case the premise excluded.
 */
export function carryoverMarkdown(o: { base: string; prs: CarryPr[]; lang?: 'vi' | 'en'; files?: string[] | null; max?: number }): string {
  // Many points: every one stays, each said shorter, so the description still fits (GitHub: 65 536 characters).
  const sizes = [[500, 160], [320, 130], [220, 110], [150, 90]] as const
  let md = ''
  for (const [decision, raised] of sizes) {
    md = carryoverText(o, decision, raised)
    if (!o.max || md.length <= o.max) break
  }
  return md
}

function carryoverText(o: { base: string; prs: CarryPr[]; lang?: 'vi' | 'en'; files?: string[] | null }, decisionMax: number, raisedMax: number): string {
  const en = o.lang === 'en'
  const prs = trimCarried(o.prs, o.files).filter((p) => p.points.length || p.dismissed.length)
  const refs = prs.map((p) => carrySource(p, en)).join(', ')
  const out = [
    en ? SETTLED_HEADING_EN : SETTLED_HEADING,
    en
      ? `The code in this PR was reviewed and discussed in ${refs}. This PR brings it to \`${o.base}\`. The points below were discussed and settled — no need to raise them again while the code at these places is unchanged. A new issue is only worth raising when it falls outside the condition stated in the matching point.`
      : `Code trong PR này đã được review và trao đổi ở ${refs}. PR này đưa code đó lên \`${o.base}\`. Các điểm dưới đây đã trao đổi và chốt — không cần nêu lại nếu code ở các chỗ này không đổi. Một vấn đề mới chỉ đáng nêu khi nó nằm ngoài điều kiện đã ghi ở điểm tương ứng.`,
  ]
  const sub = prs.length > 1 ? '####' : '###'
  for (const pr of prs) {
    if (prs.length > 1) out.push('', `### ${en ? 'From' : 'Từ'} ${pr.number ? `#${pr.number}${pr.base ? ` (→ \`${pr.base}\`)` : ''}` : carrySource(pr, en)}`)
    const line = (p: CarryPoint) => {
      const at = p.path ? `\`${p.path}${p.line ? `:${p.line}` : ''}\`` : en ? 'General comment' : 'Comment chung'
      const label = p.fixed ? (en ? 'Fixed' : 'Đã sửa') : en ? 'Settled' : 'Đã chốt'
      const decision = p.decision
        ? defuseMentions(`${p.decidedBy ? ` (${p.decidedBy})` : ''}: ${gist(p.decision, decisionMax)}`)
        : p.fixed
          ? en ? ' there; the code here has the fix' : ' ở PR đó; code ở đây đã gồm bản sửa'
          : en ? ': kept as is (resolved without a code change)' : ': giữ nguyên (đã resolve, không đổi code)'
      return [`- ${at} — ${defuseMentions(`${p.raisedBy}: ${gist(p.raised, raisedMax)}`)}`, `  → ${label}${decision}${p.url ? ` ([thread](${p.url}))` : ''}`]
    }
    const kept = pr.points.filter((p) => !p.fixed)
    const fixed = pr.points.filter((p) => p.fixed)
    if (kept.length) out.push('', ...kept.flatMap(line))
    if (fixed.length) out.push('', `${sub} ${en ? 'Already fixed there' : 'Đã sửa ở PR trước'}`, ...fixed.flatMap(line))
    if (pr.dismissed.length) {
      out.push('', `${sub} ${en ? 'Considered and kept as is' : 'Đã cân nhắc và giữ nguyên'}`)
      for (const d of pr.dismissed) out.push(`- ${d.where ? `\`${d.where}\` — ` : ''}${defuseMentions(d.title)}`)
    }
  }
  return out.join('\n')
}
