/**
 * Shapes and pure helpers of the Coding module — no server imports, so client
 * components and tests use the same code.
 */
import { TEST_TOOLS_SCHEMA, type TestTool, parseTestTools } from './test-tool-model'
import { type ReplyAction, replyAction } from './pr-left'
import type { Replaced } from './change-overlap'

export type TaskState = 'new' | 'running' | 'reviewing' | 'question' | 'ready' | 'failed' | 'stopped' | 'committed' | 'pushed' | 'pr' | 'merged' | 'reported'

export const TASK_STATE_LABEL: Record<TaskState, string> = {
  new: 'Chưa chạy',
  running: 'Agent đang làm',
  reviewing: 'Đang tự review',
  question: 'Agent hỏi bạn',
  ready: 'Chờ duyệt commit',
  failed: 'Agent lỗi — cần gửi lại',
  stopped: 'Đã dừng',
  committed: 'Đã commit (chưa push)',
  pushed: 'Đã push — cần tạo PR',
  pr: 'PR đang review',
  merged: 'Đã merge vào nhánh cha',
  reported: 'Đã có báo cáo',
}

/** The state as said of this kind of task: a sync (rebase / merge master) or a UI mockup pushed is done — nothing to PR. */
export function taskStateLabel(state: TaskState, mode?: string, uiMockup?: boolean): string {
  if (state === 'pushed' && mode === 'sync') return 'Đã push · xong'
  if (state === 'pushed' && uiMockup) return 'Đã push · không PR'
  return TASK_STATE_LABEL[state] ?? state
}

/** Pushed and nothing left: a sync pushes onto the branch itself, a mockup is never PR'd. */
export const pushedDone = (t: { state: string; mode?: string; uiMockup?: boolean }) => t.state === 'pushed' && (t.mode === 'sync' || !!t.uiMockup)

/* ── kinds of work ───────────────────────────────────────────────────────── */

export type ItemKind = 'feature' | 'bugfix' | 'hotfix' | 'improve' | 'investigate' | 'request'

export const KIND_LABEL: Record<ItemKind, string> = {
  feature: 'Feature',
  bugfix: 'Fix bug',
  hotfix: 'Hotfix',
  improve: 'Improve',
  investigate: 'Điều tra bug',
  request: 'Yêu cầu / Hỏi đáp',
}

export const isItemKind = (v: unknown): v is ItemKind => typeof v === 'string' && v in KIND_LABEL

/** The shared root is grouped by kind: Features/VT-…, Bugs/VT-… */
export const KIND_DIR: Record<ItemKind, string> = {
  feature: 'Features',
  bugfix: 'Bugs',
  hotfix: 'Hotfixes',
  improve: 'Improves',
  investigate: 'Investigations',
  request: 'Requests',
}

/** What a task does: code in its own branch, analyse the requirement, or investigate a bug (both read-only). */
/** resolve: a work's branch merged with an environment it conflicts with, on a resolve branch (rules §5). */
export type TaskMode = 'code' | 'analyze' | 'investigate' | 'doc' | 'lessons' | 'plan' | 'impact' | 'change' | 'resolve' | 'sync'
export const isTaskMode = (v: unknown): v is TaskMode => v === 'code' || v === 'analyze' || v === 'investigate' || v === 'doc' || v === 'lessons' || v === 'plan' || v === 'impact' || v === 'change' || v === 'resolve' || v === 'sync'

/** A TDD draft for one repo, in the shared folder: docs/tdd-ios-lite.md */
export const docFileFor = (repoName: string) => `docs/tdd-${slugify(repoName, 30) || 'repo'}.md`

/** The functional description of one app (UI differs between apps): docs/spec-ios-lite.md */
export const specFileFor = (repoName: string) => `docs/spec-${slugify(repoName, 30) || 'app'}.md`

/** A library without UI (the SDK): no functional description of its own. */
export const isLibraryRepo = (repoName: string) => /\bsdk\b|rust|library|lib\b/i.test(repoName)

/** Where a document was published, and which versions were reviewed / published. */
export interface DocPublish {
  pageId: string
  url: string
  title: string
  /** Confluence version this app last wrote (or saw when it took the page over). */
  version: number
  /** docHash of the text last published. */
  hash: string
  /** docHash of the text the last clean review looked at. */
  reviewedHash: string
  at: string
  /** Where it is meant to go, set before the first publish: a page to update, or the parent of a new page. */
  target?: { mode: 'update' | 'create'; url: string; pageTitle: string; newTitle?: string }
  /**
   * Once on Confluence, the document is reviewed by the Code review module
   * (a doc item reading the page): `itemId` there, the last round whose
   * findings went to the agent, and the last round that found nothing to fix.
   */
  review?: { itemId: number; handledRound: number; cleanRound: number; blockedRound?: number; sent?: Record<string, string>; /** A round whose points the agent answered without changing the document: it keeps them, the user decides. */ kept?: number; /** Kept points the user sent back to the agent, one by one: the others stay to settle. */ sentBack?: number[] }
  /** Brought in from a page that already existed (not written here): the agent has not checked it yet. */
  imported?: boolean
}

/** A document task between written and published (doc-stage.ts). */
export type DocStage = 'review' | 'parts' | 'publish' | 'published'

export function parsePublish(raw: string): DocPublish | null {
  try {
    const v = JSON.parse(raw)
    return v && typeof v === 'object' ? (v as DocPublish) : null
  } catch {
    return null
  }
}

/** One repo the work touches, with its parent branch there (each repo has its own ctalk/feature/* …). */
export interface FeatureRepo {
  repoId: string
  baseRef: string
  /** What this repo does of the work when it is not all of it (e.g. iOS Classic only a part); '' = everything. */
  scope?: string
}

/** Each repo's own scope, as every agent of the work is told it ('' when no repo has one). */
export function scopeLines(repos: Array<{ name: string; scope?: string }>): string {
  const withScope = repos.filter((r) => r.scope?.trim())
  if (!withScope.length) return ''
  return [
    '## Phạm vi riêng của từng repo (BẮT BUỘC theo)',
    ...withScope.map((r) => `- **${r.name}**: ${r.scope!.trim()}`),
    'Repo có phạm vi riêng chỉ làm đúng phần đó: không phân tích / viết tài liệu / chia task / code phần ngoài phạm vi. Ở "Logic dùng chung giữa các app", phần một app không làm theo phạm vi ghi là "không làm (phạm vi)", KHÔNG coi là lệch logic.',
  ].join('\n')
}

/** A Confluence page the user pointed at, saved as markdown into the shared folder (docs/refs/). */
export interface SourceRef {
  url: string
  pageId: string
  title: string
  /** Path inside the shared folder, e.g. docs/refs/confluence-451480597.md */
  file: string
  /** The page's version on Confluence when the copy was saved (ref-watch takes a newer one in). */
  version?: number
  editedAt?: string
  /** Found by the app (ref-watch), not added by a person: where — "gắn trên ticket …", "trang con của «…»", "«…» dẫn link tới". */
  found?: string
}

function parseJson<T>(raw: string, fallback: T): T {
  try {
    const v = JSON.parse(raw)
    return Array.isArray(v) ? (v as T) : fallback
  } catch {
    return fallback
  }
}

export function featureRepos(f: { repos: string; repoId: string; baseRef: string }): FeatureRepo[] {
  const list = parseJson<FeatureRepo[]>(f.repos, [])
    .filter((r) => r && typeof r.repoId === 'string' && typeof r.baseRef === 'string')
    .map((r) => ({ repoId: r.repoId, baseRef: r.baseRef, ...(typeof r.scope === 'string' && r.scope.trim() ? { scope: r.scope.trim() } : {}) }))
  return list.length ? list : f.repoId ? [{ repoId: f.repoId, baseRef: f.baseRef }] : []
}

export const featureRefRepos = (f: { refRepos: string }) => parseJson<string[]>(f.refRepos, []).filter((x) => typeof x === 'string')
export const featureSources = (f: { sources: string }) => parseJson<SourceRef[]>(f.sources, []).filter((x) => x && typeof x.file === 'string')

/**
 * The branch a kind of work hangs from. Feature / bugfix / hotfix branches the
 * user creates (the module only ever creates ctalk/task/*); improve tasks split
 * straight from master; an investigation reads any branch and creates none.
 */
export function parentRule(kind: ItemKind, prefix = 'ctalk/'): { userCreates: boolean; hint: string; matches: (ref: string) => boolean; suggest: (key: string, title: string) => string } {
  const key = '[A-Z][A-Z0-9]+-\\d+'
  // The repo's own prefix (iOS Classic: none — feature/…), and the team's ctalk/ which every repo may use too.
  const p = prefix.trim()
  const any = `(?:ctalk/${p && p !== 'ctalk/' ? `|${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}` : !p ? '|' : ''})`
  switch (kind) {
    case 'feature':
      return { userCreates: true, hint: `${p}feature/<MÃ>_<mo-ta-ngan>`, matches: (r) => new RegExp(`^${any}feature/${key}(_[A-Za-z0-9._-]+)?$`).test(r), suggest: (k, t) => `${p}feature/${k}${slugify(t, 30) ? `_${slugify(t, 30)}` : ''}` }
    case 'bugfix':
      return { userCreates: true, hint: `${p}bugfix/<MÃ>`, matches: (r) => new RegExp(`^${any}bugfix/${key}$`).test(r), suggest: (k) => `${p}bugfix/${k}` }
    case 'hotfix':
      return { userCreates: true, hint: `${p}hotfix/<MÃ>`, matches: (r) => new RegExp(`^${any}hotfix/${key}$`).test(r), suggest: (k) => `${p}hotfix/${k}` }
    case 'improve':
      return { userCreates: false, hint: 'master', matches: (r) => r === 'master', suggest: () => 'master' }
    case 'investigate':
    case 'request':
      return { userCreates: false, hint: 'nhánh bất kỳ để đọc code (thường là master)', matches: (r) => Boolean(r) && !r.includes('..'), suggest: () => 'master' }
  }
}

/** Where a task's PR goes: back into its parent; improve (split from master) goes to ctalk/develop. */
export function prTarget(kind: ItemKind, base: string): string {
  return kind === 'improve' ? 'ctalk/develop' : base
}

/** Commands the user runs to create the parent branch the rules want (the module never creates it). */
export function createParentCommands(branch: string): string {
  // Feature, bugfix and hotfix branches all split from the latest master (rules v6).
  return ['git fetch origin', `git checkout -b ${branch} origin/master`, `git push -u origin ${branch}`].join('\n')
}

/** What an agent run ends with — the JSON schema below, parsed. */
export interface ChangeItemOut {
  /** doc = a part of a document to rewrite · update = a task (in progress or done) to change · task = new work. */
  kind: 'doc' | 'update' | 'task'
  doc: 'analysis' | 'spec' | 'tdd' | ''
  /** Repo / app the item is about ('' for the analysis). */
  repo: string
  /** doc: the part's title exactly as listed. */
  part: string
  /** update: the task's branch (or title). */
  task: string
  title: string
  note: string
  /** A batch of changes held while mocking up: this item only writes down one of them (the mockups already follow it). */
  fromHeld?: boolean
}

export interface Screen {
  app: string
  name: string
  change: 'new' | 'modify'
  what: string
  states: string[]
  reach: string
}

/** What a tester reads before the cases of a task: what is tested, the sample data under its names, the words of this feature. */
export interface TestGuide {
  about: string
  /** `name` is used as is in the cases; `what` = what it stands for, `how` = how to get it. */
  data: Array<{ name: string; what: string; how: string }>
  terms: Array<{ term: string; meaning: string }>
}

/** One test case a code turn hands over (step Testing). */
export interface AgentCase {
  title: string
  kind: 'auto' | 'manual'
  /** manual: what to have ready first (build, account, data, server state). */
  setup: string
  steps: string
  expect: string
  /** manual: how to confirm beyond the screen (log line, API call, account data). */
  verify: string
  /** manual: what the agent looks for in the app's log — set = the user records the log while testing and the agent reads it before the case can pass. */
  logCheck: string
  /** manual: the agent's own call — the situation can only be made by changing the server's answers through a proxy (a test tool). Absent = not said (older cases). */
  needsProxy?: boolean
  /** Jira keys of other tasks whose code this case needs. */
  needs: string[]
  command: string
  /** auto: what the agent's own run gave. */
  result: 'pass' | 'fail' | null
}

export interface AgentResult {
  /** done = code + tests ready for review; question = needs the user; blocked = cannot go on. */
  status: 'done' | 'question' | 'blocked'
  summary: string
  /** The answer to the feedback just read (analysis parts). */
  reply: string
  /** UI mockup task: the layout options it coded and shot, per screen. */
  mockupOptions: Array<{ screen: string; slug: string; option: string; title: string; states?: Array<{ key: string; title: string }> }>
  /** A change request scanned: what to update, item by item. */
  changeItems: ChangeItemOut[]
  /** A change request scanned: items of other open requests this one now carries (change-overlap.ts). */
  replaces: Replaced[]
  /** Reading of each talk with another team, by thread id. */
  threadNotes: Array<{ thread: string; note: string; agreed: boolean; outcome: string }>
  /** Messages drafted for other teams (web, BE…). */
  drafts: Array<{ to: string; title: string; body: string; thread: string }>
  /** Screens to design / change (analysis, functional description): what the mockups are for. */
  screens: Screen[]
  /** A part-by-part edit: the rewritten parts, by title (the rest of the document stays as it is). */
  parts: Array<{ title: string; markdown: string; removed?: string[] }>
  /** Small changes in parts (old text → new), applied by the app — a long part is not sent back whole for a few sentences. */
  edits: Array<{ part: string; find: string; replace: string }>
  /** Other parts this edit touches (part-by-part feedback): now in conflict, no longer needed, or to update — a warning, not changed. */
  impacts: Array<{ title: string; kind: 'conflict' | 'unneeded' | 'update'; why: string }>
  /** Feedback on one part that is a general rule other places break too: the rule, and those places (not fixed). */
  elsewhere: { rule: string; spots: Array<{ part: string; quote: string }> } | null
  /** A part's fix: the reviewer's points (R…) the text now deals with — the ones asked for and any it settled along the way. */
  settled: string[]
  question: string
  options: string[]
  /** The documents must change after this talk (the user can make it a change request). */
  docChange: string
  /** 'doc' = only to write down (held, one go once the code is done) · 'global' = the direction changes (stop the code) · '' = not said. */
  /** Changes to parts that are the user's own, not asked about: not in the document until the user puts them in. */
  withheld?: { parts: AgentResult['parts']; edits: AgentResult['edits']; /** Each part's hash then: one sent whole goes in only over that text. */ base?: Record<string, string> }
  docScope: 'doc' | 'global' | ''
  /** UI mockup: rules settled that the app's other screens must follow too. */
  sharedRules: string[]
  tests: { command: string; passed: number; failed: number; note: string } | null
  commits: Array<{ message: string; files: string[] }>
  /** Files the agent wants gone (it cannot delete); the app removes them in the worktree. */
  remove: string[]
  selftest: string[]
  /** Code tasks: the test cases of this task (step Testing) — what the agent ran itself, what the user has to check by hand. */
  cases: AgentCase[]
  /** Titles of earlier cases no longer true (the code they check changed / went): dropped from the list. Unnamed earlier cases stay. */
  dropCases: string[]
  /** The description that goes with the manual cases; null = none written. */
  testGuide: TestGuide | null
  /** Asked for a test tool: the scripts it wrote (the app keeps and runs them), and what was wrong with the ones refused. */
  testTools: TestTool[]
  testToolsBad: string[]
  /** Code tasks: what another task (the one it goes with) must change — the user forwards it to that task's agent. */
  requests: Array<{ key: string; text: string }>
  /** TDD turns: what this TDD needs the other repo's TDD to answer or add — the app sends it to that TDD's agent itself. */
  peerAsks: Array<{ repo: string; text: string }>
  /** Investigation only: the report (markdown) and the block to paste into the Jira ticket. */
  report: string
  jira: string
  /** Request only: the reply to the customer / boss, in the language chosen for the request. */
  answerDraft: string
  /** Analysis only: the document, and the tasks it proposes (one repo each, in order). */
  analysis: string
  tasks: Array<{ repo: string; key: string; title: string; note: string }>
  /** Document only: the whole document (markdown) and its page title. */
  doc: string
  docTitle: string
  /** Document only: wireframes the agent drew (SVG), saved under docs/mockups/; design options carry screen + option. */
  mockups: Array<{ name: string; title: string; svg: string; screen: string; option: string }>
  /** Document only: screenshots of existing screens the agent asks the user for. */
  screenshotRequests: Array<{ name: string; screen: string; howToReach: string; why: string }>
  /** PR comments the agent addressed: what to answer in each thread (sent only on the user's click). */
  replies: Array<{ commentId: number; action: ReplyAction; reply: string; pointVi: string; noteVi: string }>
  /** Plan mode: the Jira breakdown — parent tasks and their subtasks. */
  jiraPlan: { epicKey: string; tasks: JiraPlanTask[] } | null
  /** Impact mode: what the new master commits mean for this work. */
  followups: Array<{ repo: string; title: string; note: string; kind: 'task' | 'update' | 'doc' }>
  /** Impact scan: decisions the user settled in the discussion (the app writes them to decisions/). */
  decisions: Array<{ title: string; text: string }>
  /** Lessons mode: what the next reviews of each repo should catch. */
  lessons: Array<{ repo: string; text: string; why: string }>
}

/** Asked of every agent the user talks with: a talk that means the documents must change becomes a change request. */
/** What the agent is asked for, in the sketch and the task schemas. */
export const SHARED_RULES_HINT =
  'Quy ước vừa chốt (người dùng đồng ý / quyết định) mà CÁC MÀN KHÁC của app cũng phải theo — bố cục, cách báo lỗi / trạng thái, thứ tự, chữ, icon, hành vi. Mỗi quy ước một câu, cụ thể. Chỉ quy ước MỚI chưa có trong danh sách quy ước chung đã có; không có thì mảng rỗng.'

/** A turn that only rewrites the test cases (no code change): no self-review after it. */
export const CASES_ONLY_TAG = '[Chỉ viết lại case test]'

/** A turn that only says whether each PR review point is worth fixing: the user decides, nothing is changed. */
export const SUGGEST_ONLY_TAG = '[Chỉ gợi ý, chưa sửa]'

/** How the message with the user's decisions on review points starts. */
export const DECIDED_HEAD = 'Quyết định của người dùng cho các điểm review bạn đã hỏi:'

/** In such a message when every decision is «không sửa»: only the answers for the PR are written. */
export const KEEP_ONLY_MARK = 'Không điểm nào phải sửa code: chỉ soạn câu trả lời, không sửa file, không build / test.'

/** The ask leaves the code as it is: the task goes back to where it stood after, with no self-review. */
export const isNoCodeAsk = (body: string) => body.startsWith(CASES_ONLY_TAG) || body.startsWith(SUGGEST_ONLY_TAG) || (body.startsWith(DECIDED_HEAD) && body.includes(KEEP_ONLY_MARK))

/** How the message asking about ONE case starts — the case finds its own asks (and the agent's answer) by it. */
export const caseAskHead = (title: string) => `${CASES_ONLY_TAG} Case «${title}»`

/** Before the user's own words in an ask to rewrite the whole list. */
export const CASES_NOTE_HEAD = 'Ý của người dùng cho lượt này — áp dụng cho mọi case manual, khác luật bên dưới thì theo ý người dùng:'

/** How an ask to write only the test description starts. */
export const GUIDE_ASK_HEAD = `${CASES_ONLY_TAG} Viết mô tả để test`

/** How an ask to write or fix a test tool starts. */
export const TOOL_ASK_HEAD = `${CASES_ONLY_TAG} Viết tool test`

/** The description in front of the manual cases: the tester learns the sample names and the feature's words here, once. */
export const TEST_GUIDE_RULE = [
  'Mô tả để test (`test_guide`) hiện ngay trên danh sách case manual, cho người CHƯA biết gì về tính năng này. Có case manual thì phải có; đổi case thì cập nhật theo.',
  '- `about`: 2-4 câu ngắn: tính năng làm gì, nằm ở màn nào, lần này kiểm những gì.',
  '- `data`: MỌI tên dữ liệu mẫu dùng trong các case (nhóm, thư mục, tài khoản, file, đơn hàng… tuỳ tính năng), mỗi tên một dòng: `name` đúng từng chữ như trong case; `what` mở đầu bằng NÓ LÀ CÁI GÌ trên app, nói thẳng đó là tên đặt cho thứ gì (vd «Tên một phòng chat nhóm (group chat) bạn tự tạo», «Tên một thư mục chat», «Một tài khoản test khác để gửi tin vào phòng»), rồi mới tới vai trò trong case; `how` các bước tạo trên app (màn nào, bấm gì, mời ai, đặt tên gì) và vì sao cần thứ kèm theo — KHÔNG viết «tạo giống X», «như trên»: mỗi dòng tự đọc là làm được. Trạng thái khác nhau theo từng case thì để ở `setup` của case. Xếp thứ dùng nhiều lên trước.',
  '- `terms`: từ riêng của tính năng hoặc của app mà người mới dễ không hiểu, giải thích bằng lời thường. Không có thì để trống.',
].join('\n')

/** How a manual case is written: short, one action a line with what is seen after it; the tester reads no code or spec. */
export const MANUAL_CASE_RULE = [
  'Case manual viết cho người CHƯA đọc code, spec hay TDD: GỌN, đọc một lượt là hiểu, làm theo từng bước và biết mỗi bước phải thấy gì. Gọn là bỏ chữ thừa, không bỏ thông tin cần để test.',
  '- CHỈ viết case người test làm được và nhìn thấy được trên app (thao tác trên màn hình, kết quả hiện trên màn hình). Điều chỉ kiểm được bằng code, log, database, server hay công cụ dev thì để case auto (unit / integration test) hoặc bỏ — không viết thành case manual.',
  '- KHÔNG viết case bắt người test nhờ BE đổi cài đặt môi trường (vd «Môi trường test đặt thời hạn phiên ngắn»): chỉnh BE ảnh hưởng nhiều bên. Tình huống đó dựng bằng tool test (proxy).',
  '- Tool test CHỈ dành cho case phải đi qua proxy. Tự đánh giá từng case và ghi `needs_proxy`; làm được bằng thao tác trên app hay cài đặt máy thì `false`, không nhắc tới tool. Case `true`: đã có tool hợp thì ghi bật tool ở `setup`, chưa có thì trang tự hiện nút nhờ viết.',
  '- Case manual để tự kiểm (self check) trước khi giao QC, không phải bộ test đầy đủ: GOM các ý cùng màn, cùng dữ liệu chuẩn bị vào một case (mỗi case một luồng, khoảng 4-8 bước), không tách mỗi chi tiết một case. Cả task thường khoảng 10-20 case manual; nhiều hơn thì gom tiếp.',
  '- Một case có nhiều phần rời nhau (A / B, cần chuẩn bị khác nhau) thì tách, mỗi case tự làm được riêng.',
  '- `setup`: chỉ thứ phải có trước khi test, mỗi dòng một thứ: build / môi trường, tài khoản, dữ liệu kèm tên cụ thể (vd thư mục `Thư mục 1` có «Các phòng»). Thao tác quen (tạo thư mục, tắt thông báo) chỉ nêu kết quả cần có; chỉ ghi cách tạo khi khó đoán. Không ghi «như case …».',
  '- `steps`: đánh số «1. …», mỗi bước MỘT dòng, một câu ngắn: bấm / chọn / nhập gì, đúng chữ trên nút trong «». Bước 1 nói vào màn nào. Không giải thích lý do, không ghi kết quả ở đây.',
  '- `expect`: mỗi bước có thứ cần nhìn là một dòng «Bước N: …» (N đúng số ở `steps`; trang ghép dòng này ngay dưới bước đó), một câu ngắn nói thấy gì: chữ nào, dòng nào mờ / ẩn / hiện, số mấy. Bước chỉ để đi tiếp thì không cần dòng. Dễ nhầm thì thêm một dòng cuối «Fail nếu …».',
  '- Vẫn phải cụ thể: không viết «lần lượt thử các cặp…», «chọn vài loại», «lọc đúng», «như mockup», «đúng theo spec». Nhiều tổ hợp thì liệt kê đúng tên, mỗi tổ hợp một bước ngắn; nhiều quá 6 thì chia ra các case.',
  '- Tên dữ liệu mẫu phải đọc là hiểu: nói đúng vai trò, tiếng Việt có dấu, vd `Nhóm 1`, `Nhóm tắt thông báo`, `Nhóm ngoài thư mục`, `Tài khoản thứ hai`. KHÔNG viết tắt, không mã tự đặt (`TA-1`, `TA-Doc`, `NT 4`). Cùng một thứ thì dùng một tên ở mọi case, và có trong `test_guide.data`.',
  '- Không nhắc tên hàm, file, mã US / AC hay thuật ngữ code trong `setup`, `steps`, `expect`.',
].join('\n')

export const DOC_CHANGE_HINT =
  'Chỉ khi trao đổi / việc ở lượt này cho thấy TÀI LIỆU (phân tích, mô tả chức năng, TDD) phải sửa — vd người dùng chốt một cách làm khác tài liệu đang ghi: nêu ngắn tài liệu nào, mục nào (US / AC…), đang ghi gì, phải sửa thành gì. Không thì để trống. Bạn không tự sửa tài liệu; người dùng bấm tạo yêu cầu thay đổi.'

/** Which way a document change found while coding goes (code-stop.ts). */
const DOC_SCOPE_HINT =
  'Bắt buộc khi có doc_change. `doc` = chỉ cần GHI LẠI vào tài liệu: hướng làm giữ nguyên, code vẫn làm tiếp được (chi tiết kỹ thuật, tên hàm, thứ tự xử lý, ca lỗi bổ sung, câu chữ, chỗ tài liệu ghi thiếu / cũ so với điều đã chốt) — app gom lại, sửa tài liệu một lần khi code xong. `global` = ảnh hưởng TOÀN CỤC, phải phân tích lại: đổi hành vi người dùng thấy hoặc quy tắc nghiệp vụ, đổi giao kèo SDK ↔ app ↔ BE, đụng task / repo khác, hoặc hướng trong TDD không làm được — khi đó KHÔNG code phần đó, trả status = question và nêu rõ vì sao phải phân tích lại. Không chắc thì chọn `global`.'

/** A user's answer settled in a read-only turn: the agent has no file tools, the app writes it to decisions/. */
const DECISIONS_PROP = {
  type: 'array',
  description: 'Câu trả lời / quyết định người dùng vừa chốt ở lượt này (mỗi điều một mục) — app ghi thành file trong decisions/ (bạn không có công cụ ghi file). Chỉ ghi điều người dùng nói rõ; không có thì để trống.',
  items: {
    type: 'object',
    properties: { title: { type: 'string', description: 'Ngắn, làm tên file.' }, text: { type: 'string', description: 'Quyết định + lý do + phạm vi (app / tài liệu / code nào).' } },
    required: ['title', 'text'],
  },
}

export const AGENT_SCHEMA = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['done', 'question', 'blocked'], description: 'done = code và test xong, chờ người duyệt · question = cần người trả lời mới làm tiếp · blocked = không làm tiếp được (nói rõ vì sao trong summary).' },
    summary: { type: 'string', description: 'Tiếng Việt, ngắn: đã làm gì ở lượt này, vì sao, còn gì chưa làm.' },
    question: { type: 'string', description: 'Chỉ khi status = question: một câu hỏi rõ ràng, nêu chỗ mâu thuẫn / thiếu.' },
    options: { type: 'array', items: { type: 'string' }, description: 'Chỉ khi status = question: 2-4 phương án trả lời ngắn để người bấm chọn.' },
    tests: {
      type: 'object',
      description: 'Lần chạy test cuối cùng trong lượt này.',
      properties: { command: { type: 'string' }, passed: { type: 'integer' }, failed: { type: 'integer' }, note: { type: 'string', description: 'Test lỗi là test nào, hoặc vì sao không chạy được.' } },
      required: ['command', 'passed', 'failed'],
    },
    commits: {
      type: 'array',
      description: 'Khi status = done: các commit đề xuất cho TOÀN BỘ thay đổi chưa commit trong worktree, mỗi file thuộc đúng một commit.',
      items: {
        type: 'object',
        properties: {
          message: { type: 'string', description: 'Đúng format team: dòng đầu "<type>(<scope>): <mô tả tiếng Anh>" ≤ 72 ký tự, không chấm cuối; scope là module; có mã task thì 1 dòng trống rồi "Ref: <MÃ-TASK>". KHÔNG có Co-Authored-By, Signed-off-by hay nhắc tới AI.' },
          files: { type: 'array', items: { type: 'string' }, description: 'Đường dẫn tương đối từ gốc repo.' },
        },
        required: ['message', 'files'],
      },
    },
    remove: { type: 'array', items: { type: 'string' }, description: 'File cần xoá (đường dẫn tương đối) — bạn không có quyền xoá, app sẽ xoá giúp.' },
    mockup_options: {
      type: 'array',
      description: 'Chỉ task UI mockup: các phương án đã code và chụp ở lượt này — mỗi màn × mỗi phương án một dòng.',
      items: {
        type: 'object',
        properties: {
          screen: { type: 'string', description: 'ĐÚNG tên một màn trong danh sách màn của mô tả chức năng (chép nguyên văn) — kể cả màn vẽ thêm ngoài màn được yêu cầu.' },
          slug: { type: 'string', description: 'Tiền tố tên ảnh của màn: <app>-<tên màn bằng tiếng Anh>, a-z 0-9 - (vd ios-classic-folder-edit).' },
          option: { type: 'string', description: '"A", "B", "C"… ("" khi là bản đã chốt).' },
          title: { type: 'string', description: 'Ý tưởng bố trí / khác biệt chính của phương án, 1 câu.' },
          states: {
            type: 'array',
            description: 'Mỗi ảnh của phương án này một dòng: tên trạng thái người dùng hiểu, để app ghi dưới ảnh.',
            items: {
              type: 'object',
              properties: {
                key: { type: 'string', description: 'Phần sau dấu `_` trong tên file, tiếng Anh (vd `show-more`); "" cho ảnh không có `_`.' },
                title: { type: 'string', description: 'Tên trạng thái tiếng Việt có dấu, ngắn (vd «Hơn 5 phòng — nút Hiển thị thêm»).' },
              },
              required: ['key', 'title'],
            },
          },
        },
        required: ['screen', 'slug', 'option', 'title'],
      },
    },
    replies: {
      type: 'array',
      description: 'Chỉ khi được nhờ xử lý review (comment trên PR / điểm Code review): một mục cho MỖI điểm được nêu.',
      items: {
        type: 'object',
        properties: {
          comment_id: { type: 'integer', description: 'comment_id đúng như trong danh sách (số âm = điểm Code review chưa đăng lên PR).' },
          action: { type: 'string', enum: ['fixed', 'wontfix', 'later', 'question'], description: 'fixed = đã sửa · wontfix = quyết định không sửa (sai / không áp dụng / người dùng chọn giữ nguyên) · later = phải làm nhưng lượt này chưa làm được (chờ task khác, chờ bản phát hành, hoặc là việc người dùng tự làm); đừng dùng wontfix cho trường hợp này · question = chưa sửa, cần người dùng quyết — reply là câu hỏi cho người dùng.' },
          reply: { type: 'string', description: 'Câu trả lời để đăng trong thread đó, hoàn chỉnh, ngắn gọn; ngôn ngữ theo hướng dẫn. Action question: câu hỏi cho người dùng, tiếng Việt.' },
          point_vi: { type: 'string', description: 'Tiếng Việt, 1 câu: comment / điểm review nói gì.' },
          note_vi: { type: 'string', description: 'Tiếng Việt, ngắn: bạn đã làm gì (sửa ở đâu, test nào) hoặc vì sao không sửa — cho người dùng đọc. Action later: còn chờ gì, ai làm, làm việc gì.' },
        },
        required: ['comment_id', 'action', 'reply'],
      },
    },
    selftest: { type: 'array', items: { type: 'string' }, description: 'Để trống — dùng `cases`.' },
    cases: {
      type: 'array',
      description:
        'Khi status = done: các case test của task (bước Testing, chặn PR tới khi pass hết). Danh sách case ĐÃ CÓ được app GIỮ: chỉ liệt kê case MỚI, và case cũ cần sửa (đúng tên cũ = thay case đó). Case cũ không còn đúng thì ghi tên vào `drop_cases`, không lặng lẽ bỏ. `auto` = bạn đã tự chạy được (unit / integration test, lệnh) — ghi `command` và `result`; `manual` = người dùng phải tự làm trên máy / simulator / app, cụ thể theo màn hình. Case cần code của task khác (vd task SDK cần task iOS dùng API mới, task iOS cần task SDK) ghi mã Jira của task đó vào `needs` — chỉ mã có trong danh sách task của việc.\n' + MANUAL_CASE_RULE,
      items: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Một dòng: kiểm tra gì.' },
          kind: { type: 'string', enum: ['auto', 'manual'] },
          setup: { type: 'string', description: 'manual: chuẩn bị trước khi test — build nào (vd SDK local nhúng vào worktree task app), app / môi trường, tài khoản, dữ liệu có sẵn (vd thư mục có cờ nào, tạo bằng cách nào).' },
          steps: { type: 'string', description: 'manual: các bước ĐÁNH SỐ, mỗi dòng một thao tác ngắn trên màn hình (vào màn nào, bấm gì, nhập gì). auto: test nào / lệnh nào.' },
          expect: { type: 'string', description: 'Kết quả mong đợi, cụ thể thấy gì trên màn / dữ liệu ra sao. manual: mỗi dòng «Bước N: …» theo số ở `steps`.' },
          verify: { type: 'string', description: 'manual: cách xác nhận ngoài màn hình nếu cần — dòng log nào (app ghi log theo case), gọi API / xem account data thế nào.' },
          needs_proxy: { type: 'boolean', description: 'manual: bạn tự đánh giá. true = CHỈ dựng được tình huống khi đổi / chặn phản hồi của server qua proxy (vd phiên hết hạn, server trả lỗi). false = làm được bằng thao tác trên app hay cài đặt máy (chế độ máy bay, mạng chậm, tắt app, tài khoản / máy thứ hai).' },
          log_check: { type: 'string', description: 'manual: case chỉ xác nhận chắc được qua log (luồng ngầm, dữ liệu gửi / nhận, sync, không thấy rõ trên màn): ghi dòng / sự kiện log bạn sẽ tìm khi đọc (có sẵn hoặc log DEBUG-TEMP bạn đã gắn). Có thì người test BẮT BUỘC ghi log khi test và gửi bạn đọc trước khi pass. Nhìn màn hình là đủ thì để trống.' },
          needs: { type: 'array', items: { type: 'string' }, description: 'Mã Jira của task khác phải có code mới test được case này.' },
          command: { type: 'string', description: 'auto: lệnh đã chạy.' },
          result: { type: 'string', enum: ['pass', 'fail'], description: 'auto: kết quả lần bạn chạy.' },
        },
        required: ['title', 'kind'],
      },
    },
    drop_cases: {
      type: 'array',
      description: 'Tên (đúng từng chữ) các case đã có mà nay không còn đúng — code nó kiểm đã đổi / bỏ, hoặc đã gom vào case khác. App bỏ chúng khỏi danh sách. Không có thì để trống.',
      items: { type: 'string' },
    },
    test_guide: {
      type: 'object',
      description: 'Task code, khi status = done và có case manual. ' + TEST_GUIDE_RULE,
      properties: {
        about: { type: 'string' },
        data: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, what: { type: 'string' }, how: { type: 'string' } }, required: ['name', 'what'] } },
        terms: { type: 'array', items: { type: 'object', properties: { term: { type: 'string' }, meaning: { type: 'string' } }, required: ['term', 'meaning'] } },
      },
      required: ['about', 'data'],
    },
    test_tools: TEST_TOOLS_SCHEMA,
    requests: {
      type: 'array',
      description: 'Task code có task ĐI CÙNG (repo khác): việc phía task kia phải làm để hai bên khớp (API SDK thiếu / khác, chỗ app gọi phải sửa) — mỗi dòng một yêu cầu cụ thể (file / hàm / kiểu). Người dùng chuyển sang agent của task đó. Không có thì để trống.',
      items: { type: 'object', properties: { key: { type: 'string', description: 'Mã Jira của task nhận.' }, text: { type: 'string' } }, required: ['key', 'text'] },
    },
    doc_change: { type: 'string', description: DOC_CHANGE_HINT },
    doc_change_scope: { type: 'string', enum: ['doc', 'global'], description: DOC_SCOPE_HINT },
    shared_rules: { type: 'array', items: { type: 'string' }, description: 'Chỉ task UI mockup. ' + SHARED_RULES_HINT },
  },
  required: ['status', 'summary'],
  additionalProperties: false,
} as const

/** A resolve task's turn: the code task's answer plus what was decided for each conflicted file (shown per file). */
export const RESOLVE_SCHEMA = {
  ...AGENT_SCHEMA,
  properties: {
    ...AGENT_SCHEMA.properties,
    resolutions: {
      type: 'array',
      description: 'Mỗi file conflict (và file sửa thêm) đã xử lý / còn để ngỏ ở lượt này — một mục mỗi file.',
      items: {
        type: 'object',
        properties: {
          file: { type: 'string', description: 'Đường dẫn trong repo, đúng như git ghi.' },
          state: { type: 'string', enum: ['done', 'open', 'extra'], description: 'done = đã hết conflict · open = cố ý để ngỏ, chờ người quyết · extra = file không conflict, sửa thêm để build được.' },
          conflict: { type: 'string', description: 'Tiếng Việt, 1-2 câu: hai phía đổi gì mà đụng nhau.' },
          decision: { type: 'string', description: 'Tiếng Việt, ngắn: gộp ra sao, giữ gì của mỗi phía, vì sao.' },
          review: { type: 'string', description: 'Chỗ người duyệt nên xem kỹ (bỏ trống nếu không có).' },
        },
        required: ['file', 'state', 'decision'],
        additionalProperties: false,
      },
    },
    impact: {
      type: 'object',
      description: 'Kết luận sau resolve, cho người duyệt: resolve có làm đổi hành vi so với từng phía không.',
      properties: {
        level: { type: 'string', enum: ['none', 'behavior'], description: 'none = chỉ ghép nguyên văn code hai phía, hành vi của mỗi bên giữ như cũ · behavior = phải viết / sửa / bỏ code khiến hành vi khác đi so với một phía.' },
        text: { type: 'string', description: 'Tiếng Việt, ngắn: vì sao kết luận vậy; nếu behavior — đổi ở đâu, hành vi gì, nên test gì.' },
      },
      required: ['level', 'text'],
      additionalProperties: false,
    },
  },
} as const

export function parseAgentResult(raw: unknown): AgentResult | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const status = r.status === 'question' || r.status === 'blocked' ? r.status : r.status === 'done' ? 'done' : null
  if (!status) return null
  // Read back from the database: already parsed (camelCase) — kept as is, fields added since filled with their defaults.
  if (Array.isArray(r.changeItems)) {
    const kept = r as unknown as AgentResult
    return { ...parseAgentResult({ status })!, ...kept, status, replies: (kept.replies ?? []).map((x) => ({ ...x, action: replyAction(x.action, x.noteVi ?? '') })) }
  }
  const strs = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x ?? '').trim()).filter(Boolean) : [])
  const t = r.tests as Record<string, unknown> | undefined
  return {
    status,
    summary: String(r.summary ?? '').trim(),
    reply: String(r.reply ?? '').trim(),
    docChange: String(r.doc_change ?? '').trim(),
    docScope: r.doc_change_scope === 'doc' || r.doc_change_scope === 'global' ? r.doc_change_scope : '',
    sharedRules: strs(r.shared_rules).slice(0, 8),
    threadNotes: Array.isArray(r.thread_notes)
      ? (r.thread_notes as Array<Record<string, unknown>>).map((x) => ({ thread: String(x?.thread ?? '').trim(), note: String(x?.note ?? '').trim(), agreed: x?.agreed === true, outcome: String(x?.outcome ?? '').trim() })).filter((x) => x.thread && x.note)
      : [],
    mockupOptions: Array.isArray(r.mockup_options)
      ? (r.mockup_options as Array<Record<string, unknown>>)
          .map((x) => ({
            screen: String(x?.screen ?? '').trim(),
            slug: slugify(String(x?.slug ?? ''), 60),
            option: String(x?.option ?? '').trim().toUpperCase().slice(0, 2),
            title: String(x?.title ?? '').trim(),
            states: (Array.isArray(x?.states) ? (x.states as Array<Record<string, unknown>>) : []).map((y) => ({ key: String(y?.key ?? '').trim().replace(/^_/, ''), title: String(y?.title ?? '').trim() })).filter((y) => y.title).slice(0, 30),
          }))
          .filter((x) => x.slug)
          .slice(0, 30)
      : [],
    drafts: Array.isArray(r.drafts)
      ? (r.drafts as Array<Record<string, unknown>>).map((x) => ({ to: String(x?.to ?? '').trim(), title: String(x?.title ?? '').trim(), body: String(x?.body ?? '').trim(), thread: String(x?.thread ?? '').trim() })).filter((x) => x.body).slice(0, 10)
      : [],
    changeItems: Array.isArray(r.items)
      ? (r.items as Array<Record<string, unknown>>)
          .map((x) => ({
            kind: (x?.kind === 'update' || x?.kind === 'task' ? x.kind : 'doc') as ChangeItemOut['kind'],
            doc: (x?.doc === 'spec' || x?.doc === 'tdd' ? x.doc : x?.doc === 'analysis' ? 'analysis' : '') as ChangeItemOut['doc'],
            repo: String(x?.repo ?? '').trim(),
            part: String(x?.part ?? '').trim(),
            task: String(x?.task ?? '').trim(),
            title: String(x?.title ?? '').trim(),
            note: String(x?.note ?? '').trim(),
            fromHeld: x?.from_held === true,
          }))
          .filter((x) => x.title || x.note)
          .slice(0, 40)
      : [],
    replaces: Array.isArray(r.replaces)
      ? (r.replaces as Array<Record<string, unknown>>)
          .map((x) => ({ cr: String(x?.cr ?? '').trim(), n: Number(x?.n) || 0, by: String(x?.by ?? '').trim(), why: String(x?.why ?? '').trim() }))
          .filter((x) => x.cr && x.n)
      : [],
    screens: Array.isArray(r.screens)
      ? (r.screens as Array<Record<string, unknown>>)
          .map((x) => ({
            app: String(x?.app ?? '').trim(),
            name: String(x?.name ?? '').trim(),
            change: (x?.change === 'new' ? 'new' : 'modify') as Screen['change'],
            what: String(x?.what ?? '').trim(),
            states: Array.isArray(x?.states) ? (x.states as unknown[]).map((v) => String(v ?? '').trim()).filter(Boolean) : [],
            reach: String(x?.reach ?? '').trim(),
          }))
          .filter((x) => x.name)
          .slice(0, 30)
      : [],
    parts: Array.isArray(r.parts)
      ? (r.parts as Array<Record<string, unknown>>)
          .map((x) => ({
            title: String(x?.title ?? '').trim(),
            markdown: String(x?.markdown ?? '').trim(),
            ...(Array.isArray(x?.removed) && x.removed.length ? { removed: (x.removed as unknown[]).map((h) => String(h).trim()).filter(Boolean) } : {}),
          }))
          .filter((x) => x.title && x.markdown)
      : [],
    edits: Array.isArray(r.edits)
      ? (r.edits as Array<Record<string, unknown>>).map((x) => ({ part: String(x?.part ?? '').trim(), find: String(x?.find ?? ''), replace: String(x?.replace ?? '') })).filter((x) => x.part && x.find.trim())
      : [],
    impacts: Array.isArray(r.impacts)
      ? (r.impacts as Array<Record<string, unknown>>)
          .map((x) => ({ title: String(x?.title ?? '').trim(), kind: (x?.kind === 'unneeded' || x?.kind === 'update' ? x.kind : 'conflict') as 'conflict' | 'unneeded' | 'update', why: String(x?.why ?? '').trim() }))
          .filter((x) => x.title && x.why)
      : [],
    settled: strs(r.settled).map((x) => x.trim().toUpperCase()).filter((x) => /^R\d+$/.test(x)),
    elsewhere: (() => {
      const e = r.elsewhere as Record<string, unknown> | undefined
      const rule = String(e?.rule ?? '').trim()
      if (!rule) return null
      const spots = Array.isArray(e?.spots) ? (e!.spots as Array<Record<string, unknown>>).map((x) => ({ part: String(x?.part ?? '').trim(), quote: String(x?.quote ?? '').trim() })).filter((x) => x.part) : []
      return { rule, spots: spots.slice(0, 20) }
    })(),
    question: String(r.question ?? '').trim(),
    options: strs(r.options).slice(0, 4),
    tests: t && typeof t === 'object' ? { command: String(t.command ?? ''), passed: Number(t.passed) || 0, failed: Number(t.failed) || 0, note: String(t.note ?? '') } : null,
    commits: Array.isArray(r.commits)
      ? (r.commits as Array<Record<string, unknown>>)
          .map((c) => ({ message: String(c?.message ?? '').trim(), files: strs(c?.files) }))
          .filter((c) => c.message && c.files.length)
      : [],
    remove: strs(r.remove),
    selftest: strs(r.selftest).slice(0, 8),
    testGuide: (() => {
      const g = r.test_guide as Record<string, unknown> | undefined
      const rows = (v: unknown) => (Array.isArray(v) ? (v as Array<Record<string, unknown>>) : [])
      const s = (v: unknown) => String(v ?? '').trim()
      const guide = {
        about: s(g?.about),
        data: rows(g?.data).map((x) => ({ name: s(x?.name).replace(/^`+|`+$/g, ''), what: s(x?.what), how: s(x?.how) })).filter((x) => x.name && x.what).slice(0, 100),
        terms: rows(g?.terms).map((x) => ({ term: s(x?.term), meaning: s(x?.meaning) })).filter((x) => x.term && x.meaning).slice(0, 50),
      }
      return guide.about || guide.data.length || guide.terms.length ? guide : null
    })(),
    testTools: parseTestTools(r.test_tools).tools,
    testToolsBad: parseTestTools(r.test_tools).bad,
    peerAsks: Array.isArray(r.peer_asks)
      ? (r.peer_asks as Array<Record<string, unknown>>)
          .map((x) => ({ repo: String(x?.repo ?? '').trim(), text: String(x?.text ?? '').trim() }))
          .filter((x) => x.repo && x.text)
          .slice(0, 5)
      : [],
    requests: Array.isArray(r.requests)
      ? (r.requests as Array<Record<string, unknown>>)
          .map((x) => ({ key: String(x?.key ?? '').trim().toUpperCase(), text: String(x?.text ?? '').trim() }))
          .filter((x) => /^[A-Z][A-Z0-9]+-\d+$/.test(x.key) && x.text)
          .slice(0, 12)
      : [],
    cases: Array.isArray(r.cases)
      ? (r.cases as Array<Record<string, unknown>>)
          .map((c) => ({
            title: String(c?.title ?? '').trim(),
            kind: c?.kind === 'auto' ? ('auto' as const) : ('manual' as const),
            setup: String(c?.setup ?? '').trim(),
            steps: String(c?.steps ?? '').trim(),
            expect: String(c?.expect ?? '').trim(),
            verify: String(c?.verify ?? '').trim(),
            logCheck: String(c?.log_check ?? c?.logCheck ?? '').trim(),
            ...(typeof (c?.needs_proxy ?? c?.needsProxy) === 'boolean' ? { needsProxy: (c?.needs_proxy ?? c?.needsProxy) as boolean } : {}),
            needs: strs(c?.needs).map((k) => k.toUpperCase()).filter((k) => /^[A-Z][A-Z0-9]+-\d+$/.test(k)),
            command: String(c?.command ?? '').trim(),
            result: c?.result === 'pass' ? ('pass' as const) : c?.result === 'fail' ? ('fail' as const) : null,
          }))
          .filter((c) => c.title)
          // A dropped case is never tested and holds nothing: the cap only guards against a runaway answer.
          .slice(0, 200)
      : [],
    dropCases: strs(r.drop_cases),
    report: String(r.report ?? '').trim(),
    jira: String(r.jira ?? '').trim(),
    answerDraft: String(r.answer_draft ?? '').trim(),
    analysis: String(r.analysis ?? '').trim(),
    doc: String(r.doc ?? '').trim(),
    docTitle: String(r.doc_title ?? '').trim(),
    mockups: Array.isArray(r.mockups)
      ? (r.mockups as Array<Record<string, unknown>>)
          .map((m) => ({ name: slugify(String(m?.name ?? ''), 60), title: String(m?.title ?? '').trim(), svg: String(m?.svg ?? '').trim(), screen: String(m?.screen ?? '').trim(), option: String(m?.option ?? '').trim().slice(0, 12) }))
          .filter((m) => m.name && m.svg.startsWith('<svg'))
          .slice(0, 12)
      : [],
    screenshotRequests: Array.isArray(r.screenshot_requests)
      ? (r.screenshot_requests as Array<Record<string, unknown>>)
          .map((x) => ({ name: slugify(String(x?.name ?? ''), 60), screen: String(x?.screen ?? '').trim(), howToReach: String(x?.how_to_reach ?? '').trim(), why: String(x?.why ?? '').trim() }))
          .filter((x) => x.name && x.screen)
          .slice(0, 15)
      : [],
    replies: Array.isArray(r.replies)
      ? (r.replies as Array<Record<string, unknown>>)
          .map((x) => ({
            commentId: Number(x?.comment_id) || 0,
            action: replyAction(x?.action, String(x?.note_vi ?? '')),
            reply: String(x?.reply ?? '').trim(),
            pointVi: String(x?.point_vi ?? '').trim(),
            noteVi: String(x?.note_vi ?? '').trim(),
          }))
          .filter((x) => x.commentId && x.reply)
      : [],
    jiraPlan: Array.isArray(r.jira_tasks)
      ? {
          epicKey: /^[A-Z][A-Z0-9]+-\d+$/.test(String(r.epic_key ?? '').trim().toUpperCase()) ? String(r.epic_key).trim().toUpperCase() : '',
          tasks: (r.jira_tasks as Array<Record<string, unknown>>)
            .map((t) => ({
              title: String(t?.title ?? '').trim(),
              existingKey: /^[A-Z][A-Z0-9]+-\d+$/.test(String(t?.existing_key ?? '').trim().toUpperCase()) ? String(t.existing_key).trim().toUpperCase() : '',
              description: String(t?.description ?? '').trim(),
              dod: String(t?.dod ?? '').trim(),
              subtasks: Array.isArray(t?.subtasks)
                ? (t.subtasks as Array<Record<string, unknown>>)
                    .map((x) => ({
                      title: String(x?.title ?? '').trim(),
                      description: String(x?.description ?? '').trim(),
                      dod: String(x?.dod ?? '').trim(),
                      points: [1, 2, 3].includes(Number(x?.points)) ? Number(x.points) : null,
                      repo: String(x?.repo ?? '').trim(),
                      ref: String(x?.ref ?? '').trim(),
                      key: /^[A-Z][A-Z0-9]+-\d+$/.test(String(x?.key ?? '').trim().toUpperCase()) ? String(x.key).trim().toUpperCase() : '',
                      after: Array.isArray(x?.after) ? (x.after as unknown[]).map((y) => String(y).trim()).filter(Boolean) : [],
                    }))
                    .filter((x) => x.title)
                : [],
            }))
            .filter((t) => t.title || t.existingKey)
            .slice(0, 10),
        }
      : null,
    followups: Array.isArray(r.followups)
      ? (r.followups as Array<Record<string, unknown>>)
          .map((x) => ({ repo: String(x?.repo ?? '').trim(), title: String(x?.title ?? '').trim(), note: String(x?.note ?? '').trim(), kind: (x?.kind === 'update' || x?.kind === 'doc' ? x.kind : 'task') as 'task' | 'update' | 'doc' }))
          .filter((x) => x.title)
          .slice(0, 15)
      : [],
    decisions: Array.isArray(r.decisions)
      ? (r.decisions as Array<Record<string, unknown>>).map((x) => ({ title: String(x?.title ?? '').trim(), text: String(x?.text ?? '').trim() })).filter((x) => x.text).slice(0, 10)
      : [],
    lessons: Array.isArray(r.lessons)
      ? (r.lessons as Array<Record<string, unknown>>).map((x) => ({ repo: String(x?.repo ?? '').trim(), text: String(x?.text ?? '').trim(), why: String(x?.why ?? '').trim() })).filter((x) => x.text).slice(0, 20)
      : [],
    tasks: Array.isArray(r.tasks)
      ? (r.tasks as Array<Record<string, unknown>>)
          .map((t) => ({ repo: String(t?.repo ?? '').trim(), key: String(t?.key ?? '').trim().toUpperCase(), title: String(t?.title ?? '').trim(), note: String(t?.note ?? '').trim() }))
          .filter((t) => t.title)
          .slice(0, 20)
      : [],
  }
}

/* ── self review of a task's uncommitted change ─────────────────────────── */

export type ReviewSeverity = 'blocker' | 'major' | 'minor' | 'nit'
export const REVIEW_SEVERITY_LABEL: Record<ReviewSeverity, string> = { blocker: 'Chặn merge', major: 'Quan trọng', minor: 'Nhỏ', nit: 'Góp ý vặt' }

export interface ReviewFinding {
  severity: ReviewSeverity
  file: string
  line: number
  title: string
  comment: string
  /** A document review: the words of the document the point is about, as they read there (to mark them on it). */
  quote?: string
}

export interface ReviewResult {
  /** ok = nothing that must be fixed; fix = findings the coding agent should address. */
  verdict: 'ok' | 'fix'
  summary: string
  findings: ReviewFinding[]
}

export const REVIEW_SCHEMA = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['ok', 'fix'], description: 'ok = không có gì phải sửa trước khi commit · fix = có điểm blocker / major cần sửa.' },
    summary: { type: 'string', description: 'Tiếng Việt, 1-3 câu: nhận xét chung về thay đổi.' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          severity: { type: 'string', enum: ['blocker', 'major', 'minor', 'nit'] },
          file: { type: 'string', description: 'Đường dẫn tương đối từ gốc repo; trống nếu là nhận xét chung.' },
          line: { type: 'integer', description: 'Dòng trong file hiện tại (sau thay đổi); 0 nếu không gắn dòng.' },
          title: { type: 'string' },
          comment: { type: 'string', description: 'Vấn đề, vì sao, kịch bản lỗi, cách sửa — tiếng Việt, cụ thể.' },
          quote: { type: 'string', description: 'Review TÀI LIỆU: đoạn chép NGUYÊN VĂN từ tài liệu mà điểm này nói tới — một câu / một dòng, không kèm ký hiệu markdown (*, #, -), đủ để tìm đúng một chỗ. App tô đoạn này lên tài liệu. Trống nếu là nhận xét chung hoặc review code.' },
        },
        required: ['severity', 'title', 'comment'],
      },
    },
  },
  required: ['verdict', 'summary', 'findings'],
  additionalProperties: false,
} as const

/**
 * How a document reviewer writes a point's `comment`: the user reads it — and often has to answer it — so the
 * question comes first and short (long comments restating the context and every place touched went unread).
 */
export const DOC_COMMENT_RULE = [
  'Viết `comment` (người dùng đọc và trả lời) đúng dạng, tổng cộng không quá ~50 chữ:',
  '- Dòng 1: câu HỎI — một câu ngắn, kết thúc bằng "?".',
  '- Dòng 2: "Đề xuất: …" một dòng ngắn. Có các hướng thật sự khác nhau thì "Đề xuất: a) … / b) …", mỗi hướng vài chữ, hướng nên chọn đứng trước.',
  '- Dòng 3 (không bắt buộc): "Vì: …" — nhiều nhất một câu ngắn.',
  'Không nhắc lại bối cảnh, không liệt kê mọi chỗ bị ảnh hưởng. `title` ngắn.',
].join('\n')

/** The review schema for a document: its `comment` written for the user (DOC_COMMENT_RULE); code reviews keep REVIEW_SCHEMA. */
export const DOC_REVIEW_SCHEMA = {
  ...REVIEW_SCHEMA,
  properties: {
    ...REVIEW_SCHEMA.properties,
    findings: {
      ...REVIEW_SCHEMA.properties.findings,
      items: {
        ...REVIEW_SCHEMA.properties.findings.items,
        properties: { ...REVIEW_SCHEMA.properties.findings.items.properties, comment: { type: 'string', description: `Tiếng Việt. ${DOC_COMMENT_RULE}` } },
      },
    },
  },
} as const

const SEVS: ReviewSeverity[] = ['blocker', 'major', 'minor', 'nit']

export function parseReviewResult(raw: unknown): ReviewResult | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const findings = Array.isArray(r.findings)
    ? (r.findings as Array<Record<string, unknown>>)
        .map((f) => ({
          severity: (SEVS.includes(f?.severity as ReviewSeverity) ? f.severity : 'minor') as ReviewSeverity,
          file: String(f?.file ?? '').trim(),
          line: Number(f?.line) || 0,
          title: String(f?.title ?? '').trim(),
          comment: String(f?.comment ?? '').trim(),
          ...(typeof f?.quote === 'string' && f.quote.trim() ? { quote: f.quote.trim() } : {}),
        }))
        .filter((f) => f.title)
    : []
  return { verdict: r.verdict === 'fix' ? 'fix' : 'ok', summary: String(r.summary ?? '').trim(), findings }
}

/** What the coding agent must address: blockers and majors (minor / nit are left to the user). */
export const mustFix = (r: ReviewResult) => r.findings.filter((f) => f.severity === 'blocker' || f.severity === 'major')

/** Writing a document (TDD) for one repo: read-only on code; the text comes back here and the app saves it. */
/** A TDD's questions to the TDD of another repo of the same work (SDK ⇄ app): sent there by the app, the answer comes back. */
export const PEER_ASKS = {
  type: 'array',
  description: 'Chỉ TDD. Điều TDD của REPO KHÁC trong việc này phải trả lời / bổ sung / sửa cho hai bên khớp (API, kiểu lỗi, ai xử lý gì, luồng gọi) mà bạn KHÔNG tự tìm được câu trả lời trong TDD + code của repo đó. App tự gửi sang agent của TDD kia và chuyển câu trả lời về — KHÔNG ghi những điều này thành câu hỏi mở trong tài liệu. Không có thì để trống.',
  items: {
    type: 'object',
    properties: {
      repo: { type: 'string', description: 'Tên repo có TDD cần hỏi, đúng như danh sách (vd "SDK Lite").' },
      text: { type: 'string', description: 'Câu hỏi / yêu cầu cụ thể, đủ ngữ cảnh để agent kia trả lời không cần đọc tài liệu của bạn (nêu mục, API, tình huống).' },
    },
    required: ['repo', 'text'],
  },
} as const

export const DOC_SCHEMA = {
  type: 'object',
  properties: {
    decisions: DECISIONS_PROP,
    peer_asks: PEER_ASKS,
    status: { type: 'string', enum: ['done', 'question', 'blocked'], description: 'done = tài liệu viết xong · question = cần người cung cấp / quyết định thêm · blocked = không viết được.' },
    summary: { type: 'string', description: 'Tiếng Việt, 1-3 câu: lượt này viết / sửa gì.' },
    reply: { type: 'string', description: 'Trả lời ngắn (tiếng Việt) cho góp ý theo phần vừa nhận — đã sửa gì, hoặc vì sao giữ nguyên; trống nếu không có.' },
    question: { type: 'string' },
    options: { type: 'array', items: { type: 'string' } },
    doc_title: { type: 'string', description: 'Tiêu đề trang tài liệu, theo cách đặt tên trong mẫu (vd "[iOS Lite] TDD - Chat Folder filters").' },
    doc: { type: 'string', description: 'TOÀN BỘ tài liệu (markdown), đúng cấu trúc mục của mẫu — CHỈ khi viết lần đầu hoặc đổi cấu trúc nhiều phần; lượt sửa vài phần thì để trống và trả các phần đã sửa trong `parts`. Hình minh hoạ chèn bằng ![mô tả](mockups/<tên file>).' },
    parts: {
      type: 'array',
      description: 'Lượt sửa khi tài liệu đã có, phần nào VIẾT LẠI phần lớn: trả TOÀN BỘ nội dung mới của phần đó (giữ nguyên văn các mục con không sửa); app ghép vào tài liệu hiện tại. Sửa vài câu / AC / dòng bảng thì dùng `edits`. Có `doc` thì bỏ qua `parts` và `edits`.',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Tiêu đề phần ĐÚNG như trong tài liệu hiện tại (không kèm dấu #).' },
          markdown: { type: 'string', description: 'Toàn bộ nội dung mới của phần, bắt đầu bằng đúng dòng tiêu đề hiện có.' },
          removed: { type: 'array', items: { type: 'string' }, description: 'Tiêu đề các mục con (###) CỐ Ý bỏ khỏi phần này (vd mục mẫu không có). Mục con thiếu trong `markdown` mà không ghi ở đây thì app coi là gửi thiếu và giữ bản cũ của cả phần.' },
        },
        required: ['title', 'markdown'],
      },
    },
    edits: {
      type: 'array',
      description: 'CÁCH SỬA ƯU TIÊN khi chỉ đổi vài câu / vài AC / vài dòng bảng: mỗi mục thay một đoạn. App tự ghép, phần còn lại giữ nguyên văn. Chỉ dùng `parts` khi viết lại phần lớn một phần.',
      items: {
        type: 'object',
        properties: {
          part: { type: 'string', description: 'Tên phần chứa đoạn này, ĐÚNG như trong tài liệu / danh sách phần.' },
          find: { type: 'string', description: 'Đoạn cần thay, chép NGUYÊN VĂN từ tài liệu hiện tại (kể cả dấu, khoảng trắng, xuống dòng), đủ dài để chỉ khớp MỘT chỗ trong phần. Thêm dòng mới thì chép dòng đứng trước làm `find` và đưa dòng đó + dòng mới vào `replace`.' },
          replace: { type: 'string', description: 'Đoạn mới thay vào. Trống = xoá đoạn.' },
        },
        required: ['part', 'find', 'replace'],
      },
    },
    screens: {
      type: 'array',
      description: 'Các màn hình tính năng này cần THIẾT KẾ MỚI hoặc CHỈNH SỬA (để làm mockup sau khi có tài liệu). Mỗi màn một dòng, theo từng app.',
      items: {
        type: 'object',
        properties: {
          app: { type: 'string', description: 'Tên repo app đúng như danh sách (vd "iOS Lite").' },
          name: { type: 'string', description: 'Tên màn người dùng hiểu (vd "Chỉnh sửa thư mục — mục Loại phòng").' },
          change: { type: 'string', enum: ['new', 'modify'], description: 'new = màn / thành phần mới · modify = màn đang có cần sửa.' },
          what: { type: 'string', description: 'Cần thiết kế / đổi gì trên màn này.' },
          states: { type: 'array', items: { type: 'string' }, description: 'Các trạng thái cần có hình (mặc định, đã chọn, bị chặn, trống…).' },
          reach: { type: 'string', description: 'Màn đang có: các bước vào tới màn trên app (để chụp ảnh hiện tại).' },
        },
        required: ['app', 'name', 'change', 'what'],
      },
    },
    screenshot_requests: {
      type: 'array',
      description: 'Ảnh MÀN HIỆN CÓ của app bạn cần người dùng chụp trước khi đề xuất design / vẽ mockup (chưa có trong docs/mockups/ hay docs/refs/). Có yêu cầu thì status = "question".',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Tên file gợi ý a-z 0-9 -, vd "current-folder-edit" (người dùng lưu thành <name>.png).' },
          screen: { type: 'string', description: 'Màn nào, trạng thái nào (vd "Chỉnh sửa thư mục — đã có 2 phòng ở Bao gồm").' },
          how_to_reach: { type: 'string', description: 'Các bước vào tới màn đó trên app.' },
          why: { type: 'string', description: 'Cần ảnh này để làm gì.' },
        },
        required: ['name', 'screen', 'how_to_reach'],
      },
    },
    mockups: {
      type: 'array',
      description: 'Chỉ khi cần hình minh hoạ mà docs/mockups/ chưa có: wireframe bạn tự vẽ dạng SVG (chỉ hình, chữ, khung — không script, không ảnh ngoài).',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Tên file không dấu, a-z 0-9 -, ví dụ "folder-edit-filter-a" (app thêm .svg).' },
          title: { type: 'string', description: 'Màn / trạng thái minh hoạ.' },
          screen: { type: 'string', description: 'Khi đề xuất nhiều phương án: màn mà các phương án cùng thuộc về (giống hệt nhau giữa các phương án của một màn).' },
          option: { type: 'string', description: 'Khi đề xuất nhiều phương án: "A", "B", "C"… kèm mô tả ngắn khác biệt trong title.' },
          svg: { type: 'string', description: 'Toàn bộ mã SVG, khung 390x844 kiểu iPhone (hoặc kích thước hợp lý).' },
        },
        required: ['name', 'svg'],
      },
    },
  },
  required: ['status', 'summary'],
  additionalProperties: false,
} as const

export interface JiraPlanTask {
  title: string
  /** Hang the subtasks off this existing issue (usually the work's own ticket) instead of a new Task. */
  existingKey: string
  description: string
  dod: string
  subtasks: Array<{ title: string; description: string; dod: string; points: number | null; repo: string; ref: string; after: string[]; /** Already on Jira: this is a new version of that subtask. */ key?: string }>
}

/** The Jira breakdown of a work item, written for the batch screen of Task board (reviewed and created there). */
export const PLAN_SCHEMA = {
  type: 'object',
  properties: {
    decisions: DECISIONS_PROP,
    status: { type: 'string', enum: ['done', 'question', 'blocked'] },
    summary: { type: 'string', description: 'Tiếng Việt, 1-3 câu: chia thế nào, vì sao.' },
    question: { type: 'string' },
    options: { type: 'array', items: { type: 'string' } },
    epic_key: { type: 'string', description: 'Epic của ticket việc này nếu ticket có (vd VT-6000); trống nếu không thấy.' },
    jira_tasks: {
      type: 'array',
      description: 'Task cha, mỗi task có subtask. Ít nhưng đủ: làm với AI nên code nhanh — gộp việc nhỏ, không tách vụn.',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Tiêu đề task cha (bỏ trống khi dùng existing_key).' },
          existing_key: { type: 'string', description: 'Gắn subtask vào issue có sẵn — thường là chính ticket của việc. Trống = tạo Task mới.' },
          description: { type: 'string', description: 'Ngắn gọn, 1-3 gạch đầu dòng.' },
          dod: { type: 'string', description: 'Definition of Done, 1-3 gạch đầu dòng kiểm tra được.' },
          subtasks: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string', description: 'Ngắn, rõ việc gì, người đọc hiểu ngay (không cần prefix — app thêm theo cấu hình).' },
                description: { type: 'string', description: '1-3 gạch đầu dòng, gọn.' },
                dod: { type: 'string', description: '1-3 gạch đầu dòng kiểm tra được.' },
                points: { type: 'integer', description: '1, 2 hoặc 3 theo quy tắc point của team (không quá 3).' },
                repo: { type: 'string', description: 'Repo làm subtask này, đúng tên trong danh sách repo.' },
                ref: { type: 'string', description: 'Mã ngắn của subtask trong bản chia này, duy nhất (vd S1, S2…) — để subtask khác ghi `after`.' },
                key: { type: 'string', description: 'Subtask ĐÃ TẠO trên Jira mà bản này sửa nội dung: ghi mã Jira của nó (vd VT-7448). Trống = subtask mới cần tạo.' },
                after: { type: 'array', items: { type: 'string' }, description: 'Mã `ref` các subtask PHẢI merge xong trước khi subtask này bắt đầu code (cần code / API / gói của chúng), kể cả subtask repo khác (vd app đợi subtask SDK phát hành gói). Chỉ ghi phụ thuộc thật; làm song song được thì để trống.' },
              },
              required: ['title', 'points'],
            },
          },
        },
        required: ['subtasks'],
      },
    },
  },
  required: ['status', 'summary'],
  additionalProperties: false,
} as const

/** Feedback on one part of a document: the rewritten part(s) only, the app splices them in. */
export const SECTION_SCHEMA = {
  type: 'object',
  properties: {
    decisions: DECISIONS_PROP,
    peer_asks: PEER_ASKS,
    status: { type: 'string', enum: ['done', 'question', 'blocked'] },
    summary: { type: 'string', description: 'Một câu: đã sửa phần nào.' },
    reply: { type: 'string', description: 'Trả lời ngắn (tiếng Việt) cho góp ý: đã sửa gì, hoặc vì sao giữ nguyên / trả lời câu hỏi.' },
    question: { type: 'string' },
    parts: {
      type: 'array',
      description: 'Các phần VIẾT LẠI phần lớn — trả toàn bộ phần. Sửa vài câu / AC / dòng bảng thì dùng `edits`, không chép lại cả phần. Trống nếu không cần sửa gì (vd góp ý chỉ là câu hỏi).',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Tên phần ĐÚNG như danh sách phần trong prompt.' },
          markdown: { type: 'string', description: 'Toàn bộ nội dung mới của phần, bắt đầu bằng đúng dòng tiêu đề hiện có của phần (nếu phần có tiêu đề).' },
          removed: { type: 'array', items: { type: 'string' }, description: 'Tiêu đề các mục con (###) CỐ Ý bỏ khỏi phần này (vd mục mẫu không có). Mục con thiếu trong `markdown` mà không ghi ở đây thì app coi là gửi thiếu và giữ bản cũ của cả phần.' },
        },
        required: ['title', 'markdown'],
      },
    },
    edits: {
      type: 'array',
      description: 'CÁCH SỬA ƯU TIÊN khi chỉ đổi vài câu / vài AC / vài dòng bảng: mỗi mục thay một đoạn. App tự ghép, phần còn lại giữ nguyên văn. Chỉ dùng `parts` khi viết lại phần lớn một phần.',
      items: {
        type: 'object',
        properties: {
          part: { type: 'string', description: 'Tên phần chứa đoạn này, ĐÚNG như trong tài liệu / danh sách phần.' },
          find: { type: 'string', description: 'Đoạn cần thay, chép NGUYÊN VĂN từ tài liệu hiện tại (kể cả dấu, khoảng trắng, xuống dòng), đủ dài để chỉ khớp MỘT chỗ trong phần. Thêm dòng mới thì chép dòng đứng trước làm `find` và đưa dòng đó + dòng mới vào `replace`.' },
          replace: { type: 'string', description: 'Đoạn mới thay vào. Trống = xoá đoạn.' },
        },
        required: ['part', 'find', 'replace'],
      },
    },
    impacts: {
      type: 'array',
      description: 'Phần KHÁC (không nằm trong `parts` / `edits`) mà lần sửa này ảnh hưởng tới: giờ mâu thuẫn với nội dung mới, không còn cần nữa (vd phần vừa xoá / đổi khiến nó thừa), hoặc nên cập nhật theo. Chỉ cảnh báo — KHÔNG tự sửa các phần đó. Không có thì mảng rỗng.',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Tên phần ĐÚNG như danh sách phần trong prompt.' },
          kind: { type: 'string', enum: ['conflict', 'unneeded', 'update'], description: 'conflict = giờ mâu thuẫn với phần vừa sửa · unneeded = không còn cần (có thể bỏ) · update = nên cập nhật theo.' },
          why: { type: 'string', description: 'Một câu tiếng Việt: chỗ nào trong phần đó, vì sao.' },
        },
        required: ['title', 'kind', 'why'],
      },
    },
    elsewhere: {
      type: 'object',
      description: 'CHỈ khi góp ý là một quy tắc chung (cách viết / người đọc / cách trình bày / quy tắc nghiệp vụ) mà các chỗ KHÁC trong tài liệu cũng chưa theo. KHÔNG sửa các chỗ đó (người dùng sẽ bấm cho rà cả tài liệu, cả app kia). Góp ý chỉ đúng cho phần này thì bỏ trống.',
      properties: {
        rule: { type: 'string', description: 'Quy tắc rút ra, một câu tổng quát dùng được cho mọi tài liệu cùng loại (vd "Tài liệu viết cho mọi người cùng đọc: không ghi câu dặn riêng QC").' },
        spots: {
          type: 'array',
          description: 'Các chỗ khác trong tài liệu này chưa theo quy tắc.',
          items: { type: 'object', properties: { part: { type: 'string', description: 'Tên phần.' }, quote: { type: 'string', description: 'Trích ngắn đoạn đó (dưới 160 ký tự).' } }, required: ['part', 'quote'] },
        },
      },
      required: ['rule', 'spots'],
    },
    mockups: {
      type: 'array',
      description: 'Hình (SVG) vẽ mới / vẽ lại cho các phần này. Vẽ lại hình đã có: đúng `name` cũ (app ghi đè file, dòng ![…](mockups/<name>.svg) trong tài liệu giữ nguyên). Không đổi hình thì mảng rỗng.',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Tên file không dấu, a-z 0-9 -, không đuôi (app thêm .svg).' },
          title: { type: 'string', description: 'Hình minh hoạ gì.' },
          svg: { type: 'string', description: 'Toàn bộ mã SVG (chỉ hình, chữ, khung — không script, không ảnh ngoài).' },
        },
        required: ['name', 'svg'],
      },
    },
    settled: {
      type: 'array',
      items: { type: 'string' },
      description: 'Mã (R…) các góp ý của reviewer trong mục "Góp ý của reviewer còn mở" mà nội dung SAU lần sửa này đã xử lý xong — điểm được nhờ sửa, và cả điểm KHÔNG được nhờ nhưng lần sửa này giải quyết luôn. Chỉ ghi điểm thật sự đã xong (đọc lại nội dung mới); xong một phần thì không ghi. Không có thì mảng rỗng.',
    },
  },
  required: ['status', 'reply'],
  additionalProperties: false,
} as const

/** A change to the requirement mid-way: what it touches in the documents, tasks and code. Read-only. */
export const CHANGE_SCHEMA = {
  type: 'object',
  properties: {
    decisions: DECISIONS_PROP,
    status: { type: 'string', enum: ['done', 'question', 'blocked'] },
    summary: { type: 'string', description: 'Tiếng Việt, 1-3 câu: thay đổi này ảnh hưởng tới đâu.' },
    reply: { type: 'string', description: 'Khi người dùng nhắn / hỏi thêm: trả lời ngắn (tiếng Việt), nói rõ đã đổi mục nào. Lượt đầu để trống.' },
    question: { type: 'string' },
    options: { type: 'array', items: { type: 'string' } },
    report: { type: 'string', description: 'Báo cáo ảnh hưởng (markdown tiếng Việt): Thay đổi là gì · Tài liệu nào / phần nào phải sửa · Task nào (đang làm / đã xong) phải sửa · Việc mới · Rủi ro, chỗ cần hỏi lại.' },
    thread_notes: {
      type: 'array',
      description: 'Khi được nhờ đọc các cuộc trao đổi với team: nhận xét cho TỪNG cuộc (mã T1, T2…): phản hồi nghĩa là gì, đủ chốt chưa (đủ thì đề xuất câu kết luận), còn rủi ro / mâu thuẫn gì.',
      items: {
        type: 'object',
        properties: {
          thread: { type: 'string' },
          note: { type: 'string' },
          agreed: { type: 'boolean', description: 'true CHỈ khi phản hồi đã trả lời đủ, không mâu thuẫn, không còn gì phải hỏi — cuộc này chốt được ngay.' },
          outcome: { type: 'string', description: 'Khi agreed: câu kết luận đã chốt (1-2 câu, cụ thể: ai làm gì, giá trị / định dạng nào, mốc nào).' },
        },
        required: ['thread', 'note'],
      },
    },
    drafts: {
      type: 'array',
      description: 'Tin nhắn soạn sẵn để người dùng gửi team khác (Web / Desktop / BE / Android / PO / QC) khi cần họ đối ứng, xác nhận hoặc cung cấp thông tin. Chỉ khi người dùng nhờ soạn hoặc thật sự cần.',
      items: {
        type: 'object',
        properties: {
          to: { type: 'string', description: 'Gửi ai: "Web", "Desktop", "BE", "Android", "PO", "QC"…' },
          title: { type: 'string', description: 'Ngắn: nhờ việc gì.' },
          body: { type: 'string', description: 'Nội dung tin nhắn đầy đủ, gửi được ngay (ngôn ngữ theo yêu cầu người dùng; mặc định tiếng Việt), có ví dụ JSON / bước tái hiện nếu cần.' },
          thread: { type: 'string', description: 'Tin tiếp theo trong một cuộc trao đổi đã có: mã của nó (vd "T2"); trống = chủ đề mới.' },
        },
        required: ['to', 'title', 'body'],
      },
    },
    items: {
      type: 'array',
      description: 'Việc cần làm để áp thay đổi, từng mục một.',
      items: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['doc', 'update', 'task'], description: 'doc = sửa một phần tài liệu · update = task đang làm / đã xong phải sửa theo · task = việc mới.' },
          doc: { type: 'string', enum: ['analysis', 'spec', 'tdd', ''], description: 'kind=doc: tài liệu nào.' },
          repo: { type: 'string', description: 'Tên repo / app đúng như danh sách ("" cho bản phân tích).' },
          part: { type: 'string', description: 'kind=doc: tên phần ĐÚNG như danh sách phần trong prompt.' },
          task: { type: 'string', description: 'kind=update: nhánh của task (đúng như danh sách).' },
          title: { type: 'string', description: 'Ngắn: cần làm gì.' },
          note: { type: 'string', description: 'Cụ thể: sửa thế nào, vì sao (đủ để agent của tài liệu / task đó làm luôn).' },
          from_held: { type: 'boolean', description: 'Chỉ với yêu cầu gộp các thay đổi chốt lúc làm mockup / code: true nếu mục này CHỈ ghi vào tài liệu một thay đổi có trong danh sách gộp (agent đã làm theo); false nếu là điều bạn tìm ra thêm ngoài danh sách.' },
        },
        required: ['kind', 'title', 'note'],
      },
    },
    replaces: {
      type: 'array',
      description: 'Chỉ khi prompt có «Các CR khác đang mở»: mục của CR khác mà danh sách này đã gộp, hoặc không còn cần.',
      items: {
        type: 'object',
        properties: {
          cr: { type: 'string', description: 'Mã CR kia, vd "CR-32".' },
          n: { type: 'integer', description: 'Số mục trong CR kia.' },
          by: { type: 'string', description: 'Tiêu đề ĐÚNG của mục trong `items` của bạn đã gộp nó; trống nếu việc đó không còn cần.' },
          why: { type: 'string', description: 'Ngắn: trùng ở đâu, hoặc vì sao không còn cần.' },
        },
        required: ['cr', 'n', 'by', 'why'],
      },
    },
  },
  required: ['status', 'summary'],
  additionalProperties: false,
} as const

/** New master commits against this work: what they touch, what it means, what to do. Read-only. */
export const IMPACT_SCHEMA = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['done', 'question', 'blocked'] },
    summary: { type: 'string', description: 'Tiếng Việt, 1-3 câu: code mới có ảnh hưởng tới việc này không, mức nào.' },
    question: { type: 'string' },
    options: { type: 'array', items: { type: 'string' } },
    report: {
      type: 'string',
      description:
        'Báo cáo (markdown tiếng Việt): Các commit mới (tóm tắt theo nhóm) · Chạm vào vùng việc này đang làm (commit → file / màn / API, ảnh hưởng gì) · Đổi API / model / hành vi cần biết · Chỗ dễ conflict khi sync · Không ảnh hưởng (nói ngắn để người đọc yên tâm).',
    },
    followups: {
      type: 'array',
      description: 'Việc cần xử lý thêm do code mới (trống nếu không có).',
      items: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'Tên repo đúng như danh sách.' },
          title: { type: 'string' },
          note: { type: 'string', description: 'Vì sao, làm gì, commit nào gây ra.' },
          kind: { type: 'string', enum: ['task', 'update', 'doc'], description: 'task = việc mới cần làm · update = task đang làm phải sửa theo · doc = tài liệu (phân tích / mô tả chức năng / TDD) phải cập nhật.' },
        },
        required: ['repo', 'title', 'note', 'kind'],
      },
    },
    decisions: {
      type: 'array',
      description: 'Quyết định người dùng đã chốt trong trao đổi (vd "iOS Lite theo cách đếm unread mới, Classic giữ nguyên") — app ghi vào decisions/ và đưa vào thay đổi yêu cầu khi người dùng bấm áp dụng. Chỉ ghi điều người dùng nói rõ.',
      items: {
        type: 'object',
        properties: { title: { type: 'string', description: 'Ngắn, làm tên file.' }, text: { type: 'string', description: 'Quyết định + lý do + phạm vi (app / tài liệu / code nào).' } },
        required: ['title', 'text'],
      },
    },
  },
  required: ['status', 'summary'],
  additionalProperties: false,
} as const

/** Closing a work item: what its reviews, decisions and journals teach the next reviews. Read-only. */
export const LESSONS_SCHEMA = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['done', 'question', 'blocked'] },
    summary: { type: 'string', description: 'Tiếng Việt, 1-3 câu: việc này đã làm gì, điều đáng nhớ nhất.' },
    question: { type: 'string' },
    options: { type: 'array', items: { type: 'string' } },
    lessons: {
      type: 'array',
      description: 'Bài học tổng quát để các lần review / code sau của repo tự bắt được — không kể lại chuyện của feature này.',
      items: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'Tên repo đúng như danh sách.' },
          text: { type: 'string', description: 'Một câu, dạng quy tắc kiểm tra được ("Khi … thì phải …").' },
          why: { type: 'string', description: 'Lấy từ đâu: finding / comment / bug nào.' },
        },
        required: ['repo', 'text'],
      },
    },
  },
  required: ['status', 'summary'],
  additionalProperties: false,
} as const

/** Requirement analysis: read-only over every repo of the work + references; ends with a document and a task plan. */
export const ANALYZE_SCHEMA = {
  type: 'object',
  properties: {
    decisions: DECISIONS_PROP,
    status: { type: 'string', enum: ['done', 'question', 'blocked'], description: 'done = bản phân tích xong · question = cần người cung cấp thêm trước khi phân tích tiếp · blocked = không làm được.' },
    summary: { type: 'string', description: 'Tiếng Việt, 2-4 câu: yêu cầu là gì, mỗi nền tảng cần làm gì.' },
    question: { type: 'string' },
    options: { type: 'array', items: { type: 'string' } },
    reply: { type: 'string', description: 'Trả lời ngắn (tiếng Việt) cho góp ý vừa nhận — đã sửa gì, hoặc vì sao giữ nguyên; trống nếu không có góp ý.' },
    analysis: {
      type: 'string',
      description:
        'Bản phân tích (markdown tiếng Việt), lưu thành docs/analysis.md: Yêu cầu (tóm tắt + nguồn) · Câu hỏi chưa rõ (CHỈ câu còn phải chốt, mỗi câu: câu hỏi in đậm trước, "Chọn: a) … *(đề xuất)* · b) …", "Ảnh hưởng: …" — ~50 chữ) (cuối mục có `### Đã chốt`: mỗi điều một dòng; chi tiết kỹ thuật để ở mục repo) · Nền tảng khác đã làm thế nào (nếu có tài liệu / code tham khảo) · Từng nền tảng / repo cần làm gì (file, module, API, dữ liệu, UI) · Thứ tự và phụ thuộc (SDK trước, app sau) · Rủi ro (bảng: # | Rủi ro | Mức | Giảm thiểu | Cần chốt — rủi ro cần ai quyết một điều thì cột Cần chốt trỏ "Câu hỏi N" và câu đó phải có trong Câu hỏi chưa rõ) · Các mục TDD cần viết theo mẫu.',
    },
    screens: {
      type: 'array',
      description: 'Các màn hình tính năng này cần THIẾT KẾ MỚI hoặc CHỈNH SỬA (để làm mockup sau khi có tài liệu). Mỗi màn một dòng, theo từng app.',
      items: {
        type: 'object',
        properties: {
          app: { type: 'string', description: 'Tên repo app đúng như danh sách (vd "iOS Lite").' },
          name: { type: 'string', description: 'Tên màn người dùng hiểu (vd "Chỉnh sửa thư mục — mục Loại phòng").' },
          change: { type: 'string', enum: ['new', 'modify'], description: 'new = màn / thành phần mới · modify = màn đang có cần sửa.' },
          what: { type: 'string', description: 'Cần thiết kế / đổi gì trên màn này.' },
          states: { type: 'array', items: { type: 'string' }, description: 'Các trạng thái cần có hình (mặc định, đã chọn, bị chặn, trống…).' },
          reach: { type: 'string', description: 'Màn đang có: các bước vào tới màn trên app (để chụp ảnh hiện tại).' },
        },
        required: ['app', 'name', 'change', 'what'],
      },
    },
    tasks: {
      type: 'array',
      description: 'Đề xuất chia task theo thứ tự làm: mỗi task đúng MỘT repo (task SDK đứng trước task app dùng nó).',
      items: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'Tên repo đúng như trong danh sách repo làm việc.' },
          key: { type: 'string', description: 'Mã Jira của task con nếu đã có; trống nếu chưa.' },
          title: { type: 'string', description: 'Tên task ngắn, tiếng Việt.' },
          note: { type: 'string', description: 'Phạm vi task: làm gì, file / module chính, điều kiện xong.' },
        },
        required: ['repo', 'title', 'note'],
      },
    },
  },
  required: ['status', 'summary'],
  additionalProperties: false,
} as const

/** An investigation turn: read-only, ends with a report instead of commits. */
export const INVESTIGATE_SCHEMA = {
  type: 'object',
  properties: {
    decisions: DECISIONS_PROP,
    status: { type: 'string', enum: ['done', 'question', 'blocked'], description: 'done = báo cáo xong · question = cần người trả lời / cung cấp thêm (log, bước tái hiện) · blocked = không điều tra tiếp được.' },
    summary: { type: 'string', description: 'Tiếng Việt, 1-3 câu: kết luận chính.' },
    question: { type: 'string', description: 'Chỉ khi status = question.' },
    options: { type: 'array', items: { type: 'string' } },
    report: {
      type: 'string',
      description: 'Báo cáo điều tra (markdown tiếng Việt) để lưu vào thư mục dùng chung: Hiện tượng · Cách tái hiện · Nguyên nhân (file:dòng, luồng chạy) · Phạm vi ảnh hưởng · Cách sửa đề xuất (các phương án, rủi ro) · Cách kiểm tra sau khi sửa · Điều chưa chắc.',
    },
    jira: {
      type: 'string',
      description: 'Khung markdown ngắn để người dùng tự copy vào comment ticket Jira: nguyên nhân, phạm vi, hướng sửa, cách kiểm tra — viết cho PO/QC đọc được, không dán code dài.',
    },
  },
  required: ['status', 'summary'],
  additionalProperties: false,
} as const

export const REQUEST_SCHEMA = {
  type: 'object',
  properties: {
    decisions: DECISIONS_PROP,
    status: { type: 'string', enum: ['done', 'question', 'blocked'], description: 'done = đã trả lời được · question = cần người dùng cung cấp thêm trước khi trả lời · blocked = không làm tiếp được.' },
    summary: { type: 'string', description: 'Tiếng Việt, 1-3 câu: trả lời chính / kết luận.' },
    question: { type: 'string', description: 'Chỉ khi status = question.' },
    options: { type: 'array', items: { type: 'string' } },
    reply: { type: 'string', description: 'Khi người dùng nhắn thêm (vd dán phản hồi của khách): trả lời người dùng (tiếng Việt), nói đã đổi gì trong báo cáo / bản phản hồi.' },
    report: {
      type: 'string',
      description: 'Báo cáo cho người dùng (markdown tiếng Việt), viết lại đầy đủ mỗi lượt: Yêu cầu tóm tắt · Trả lời từng câu hỏi (dẫn chứng code file:dòng / tài liệu) · Chỗ chưa rõ cần hỏi lại · Nếu làm: danh sách việc (mỗi việc: làm gì, repo / app nào — Lite, Classic, SDK…, ước lượng ngày công, rủi ro) · Đề xuất: làm luôn / để sau / không cần làm, vì sao.',
    },
    answer_draft: { type: 'string', description: 'Tin phản hồi gửi khách / sếp, viết bằng đúng ngôn ngữ phản hồi ghi trong prompt: trả lời câu hỏi, nêu điều cần họ xác nhận, (nếu làm) phạm vi + ước lượng ngắn gọn. Lịch sự, rõ ràng, không dán code, không nhắc tên file nội bộ.' },
  },
  required: ['status', 'summary', 'report', 'answer_draft'],
  additionalProperties: false,
} as const

/** Text as a file / branch name part: no accents, lower case, a-z 0-9 "-". */
export function slugify(text: string, max = 40): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/, '')
}

/** The folder of a feature inside the shared root: VT-2451-simplify-security-key. */
/** A feature's own branch (kept for callers that only deal with features). */
export const isFeatureBranch = (ref: string) => parentRule('feature').matches(ref)

/** Task states whose branch exists and is not merged into the feature yet. */
export const UNMERGED: TaskState[] = ['running', 'reviewing', 'question', 'ready', 'failed', 'stopped', 'committed', 'pushed', 'pr']

export function featureFolderName(key: string, title: string): string {
  const s = slugify(title, 40)
  return s ? `${key}-${s}` : key
}

/**
 * A task branch by the team's rules (v6): a sub-task with its own key is
 * <team>/task/<KEY>; without one, <team>/task/<PARENT-KEY>_<desc>. The team
 * comes from the base branch (ctalk/feature/… → ctalk).
 */
export function suggestBranch(base: string, key: string, title: string, parentKey = '', prefix = 'ctalk/'): string {
  // ctalk/task/* (the user's rule), or the repo's own prefix when set (iOS Classic: task/…).
  const team = prefix.replace(/\/$/, '')
  const parent = /([A-Z][A-Z0-9]+-\d+)/.exec(base)?.[1] ?? parentKey
  // A task with its own key; the parent's own key (a bug fixed in one task) needs a description to differ.
  const head = team ? `${team}/task/` : 'task/'
  if (key && key !== parent) return `${head}${key}`
  const s = slugify(title, 40)
  return `${head}${parent}${s ? `_${s}` : ''}`
}

/* ── The shared folder: one writer per file ─────────────────────────────── */

/**
 * Files the user may attach to a work (docs/refs/). Text and images the agent reads as they are; office files
 * (Word, Excel, PowerPoint, RTF…) get a text copy beside them (`<file>.txt`) the agent reads instead.
 */
export const REF_TEXT_EXT = ['md', 'txt', 'json', 'csv', 'tsv', 'yaml', 'yml', 'xml', 'html', 'htm', 'log', 'sql', 'plist', 'strings', 'har', 'ini', 'toml', 'diff', 'patch']
export const REF_IMAGE_EXT = ['png', 'jpg', 'jpeg', 'gif', 'webp']
export const REF_OFFICE_EXT = ['docx', 'doc', 'rtf', 'odt', 'xlsx', 'pptx']
export const REF_EXT = ['pdf', ...REF_TEXT_EXT, ...REF_IMAGE_EXT, ...REF_OFFICE_EXT]
export const REF_FILE = new RegExp(`\\.(${REF_EXT.join('|')})$`, 'i')
/** For <input accept>. */
export const REF_ACCEPT = REF_EXT.map((e) => `.${e}`).join(',')
export const REF_FORMATS = 'PDF, Word, Excel, PowerPoint, Markdown / text, JSON, CSV, YAML, XML, HTML, log, ảnh PNG / JPG / GIF / WebP'
/** The text copy made for an office file. */
export const isRefTextCopy = (name: string) => new RegExp(`\\.(${REF_OFFICE_EXT.join('|')})\\.txt$`, 'i').test(name)

export const FOLDER_DIRS = ['docs', 'docs/refs', 'docs/mockups', 'docs/history', 'changes', 'status', 'tasks', 'decisions', 'memory', 'journal', 'handoff', 'investigations', 'requests'] as const

const NAME_RULES: Array<[RegExp, string]> = [
  [/^_feature\.md$/, ''],
  [/^README\.md$/, ''],
  [/^docs\/(spec|tdd|analysis)\.md$/, ''],
  [/^docs\/(tdd|spec)-[a-z0-9-]+\.md$/, ''],
  [new RegExp(`^docs/refs/[^/]+\\.(${REF_EXT.join('|')})$`, 'i'), ''],
  [/^docs\/mockups\/[^/]+\.(png|jpe?g|svg)$/i, ''],
  [/^docs\/review-(spec|tdd)-[a-z0-9-]+-\d{8}\.md$/, ''],
  [/^status\/[a-z0-9-]+\.md$/, ''],
  [/^changes\/CR-\d+-\d{8}-\d{4}-[a-z0-9-]+\.(md|json)$/, ''],
  [/^docs\/history\/[a-z0-9-]+\/\d{8}-\d{4}-[a-z0-9-]+\.md$/, ''],
  [/^tasks\/[A-Z][A-Z0-9]+-\d+\.md$/, ''],
  [/^decisions\/\d{8}-\d{4}-[a-z0-9-]+-[a-z0-9-]+\.md$/, ''],
  [/^memory\/[a-z0-9-]+-[a-z0-9-]+\.md$/, ''],
  [/^journal\/\d{4}-\d{2}-\d{2}-[a-z0-9-]+(-\d+)?\.md$/, ''],
  [/^handoff\/\d{8}-[a-z0-9-]+-to-[a-z0-9-]+\.md$/, ''],
  [/^investigations\/\d{8}-\d{4}-[a-z0-9-]+-[A-Z][A-Z0-9]+-\d+\.md$/, ''],
  [/^requests\/\d{8}-\d{4}-[a-z0-9-]+-[A-Z][A-Z0-9]+-\d+\.md$/, ''],
]

/** Why a file in the shared folder breaks the naming rules; '' when it is fine. */
export function folderIssue(rel: string): string {
  const base = rel.split('/').pop() ?? rel
  if (/ \(\d+\)\.|conflict/i.test(base)) return 'bản trùng do Drive tạo khi 2 người ghi cùng lúc — chọn bản đúng rồi xoá bản kia'
  if (/\.(gdoc|gsheet|gslides)$/i.test(base)) return 'file Google Docs — agent không đọc được, lưu lại dạng .md'
  // Each member's app writes its machine-readable status beside the .md one.
  if (/^status\/[a-z0-9-]+\.json$/.test(rel)) return ''
  if (/^changes\/CR-\d+-\d{8}-\d{4}-[a-z0-9-]+\.json$/.test(rel)) return ''
  if (/^status\/[a-z0-9-]+\.json\.tmp$/.test(rel)) return ''
  if (/^test-tools\/[a-z0-9-]+\/(tool\.(json|py|mjs)|panel\.html)$/.test(rel)) return ''
  if (!/\.md$/i.test(base) && !rel.startsWith('docs/refs/') && !rel.startsWith('docs/mockups/')) return 'không phải file .md'
  if (NAME_RULES.some(([re]) => re.test(rel))) return ''
  return 'sai quy ước đặt tên'
}

export function featureTemplate(input: { key: string; title: string; url: string; repo: string; base: string; owner: string; today: string }): string {
  return `---
owner: ${input.owner}
type: feature
feature: ${input.key}
created: ${input.today}
---

# ${input.key} · ${input.title}

- Jira: ${input.url || input.key}
- Repo: ${input.repo}
- Nhánh gốc của feature: \`${input.base}\`
- Chủ feature: ${input.owner}
- Người giữ đặc tả (docs/spec.md): ${input.owner}
- Người giữ TDD (docs/tdd.md): ${input.owner}

## Mục tiêu

<!-- Feature giải quyết việc gì cho người dùng. -->

## Phạm vi

<!-- Làm gì / KHÔNG làm gì trong feature này. -->

## Member

- ${input.owner}

## Quy ước thư mục này

Mỗi file chỉ một người ghi (owner trong tên file hoặc trong phần đầu file). Không sửa, đổi tên hay xoá file của người khác.

- \`status/<member>.md\` — mỗi người một file: đang làm gì, nhánh nào, bước tiếp theo, đang vướng gì
- \`tasks/<KEY>.md\` — người được giao task ghi
- \`decisions/<YYYYMMDD-HHmm>-<member>-<slug>.md\` — mỗi quyết định một file, không sửa; muốn đổi thì tạo file mới ghi "thay cho …"
- \`memory/<member>-<slug>.md\` — mỗi điều cần nhớ một file
- \`journal/<YYYY-MM-DD>-<member>.md\` — nhật ký phiên; trong ngày có phiên nữa thì thêm -2, -3
- \`handoff/<YYYYMMDD>-<from>-to-<to>.md\` — bàn giao
- \`docs/spec.md\`, \`docs/tdd.md\` — chỉ người giữ ghi; người khác góp ý ở \`docs/review-<spec|tdd>-<member>-<YYYYMMDD>.md\`
`
}

/* ── the guided steps of a work item ────────────────────────────────────── */

export type StepId = 'describe' | 'analyze' | 'investigate' | 'spec' | 'tdd' | 'jira' | 'tasks' | 'testing' | 'env' | 'release' | 'report' | 'answer'

export const STEP_LABEL: Record<StepId, string> = {
  describe: 'Mô tả & tài liệu',
  analyze: 'Phân tích',
  investigate: 'Điều tra',
  spec: 'Mô tả chức năng',
  tdd: 'Tài liệu TDD',
  jira: 'Chia task Jira',
  tasks: 'Task & code',
  testing: 'Testing',
  env: 'Lên môi trường',
  release: 'Release',
  report: 'Báo cáo điều tra',
  answer: 'Trả lời & quyết định',
}

/** Which steps each kind of work goes through, in order. */
export const STEPS_OF: Record<ItemKind, StepId[]> = {
  feature: ['describe', 'analyze', 'spec', 'tdd', 'jira', 'tasks', 'testing', 'env', 'release'],
  bugfix: ['describe', 'investigate', 'tasks', 'testing', 'env', 'release'],
  hotfix: ['describe', 'investigate', 'tasks', 'testing', 'env', 'release'],
  improve: ['describe', 'tasks', 'testing', 'env', 'release'],
  investigate: ['describe', 'report'],
  request: ['describe', 'answer'],
}

/** Steps the user may skip (with a reason) — the soft lock. */
export const SKIPPABLE: StepId[] = ['analyze', 'investigate', 'spec', 'tdd', 'jira', 'env']

/** A request (customer / boss): the reply's language and what was decided about it. */
export interface RequestState {
  lang: 'vi' | 'en'
  /** open: being answered · now: turned into work (to) · later: to do later · closed: only answered, nothing to do. */
  state: 'open' | 'now' | 'later' | 'closed'
  /** state now: the work it became (Jira key) and its id here. */
  to?: string
  toId?: number
  at?: string
}

export const REQUEST_STATE_LABEL: Record<RequestState['state'], string> = { open: 'Đang trả lời', now: 'Đã chuyển thành việc', later: 'Để làm sau', closed: 'Chỉ trả lời, không làm' }

/** Requests are numbered REQ-1, REQ-2…: no Jira ticket behind them. */
export const isRequestKey = (key: string) => /^REQ-\d+$/.test(key)

/** One answer to a teammate's agent question, carried to their machine by this member's status file. */
export interface MateAnswer {
  /** Whose task asked. */
  member: string
  taskId: number
  /** The question it answers (the asking turn's time, epoch s): a newer question is not answered by it. */
  askAt: number
  text: string
  at: string
}

export interface FeatureSteps {
  request?: RequestState
  approvedAnalysis?: { at: string; by: string }
  /** A work brought in half-way (documents written, part of the code done): the analysis checks what is done and what is left. */
  inProgress?: { note: string; at: string }
  /** Per-part reviews of a document ('analysis' …): part id → approved / feedback sent, at which version. */
  sectionReviews?: Record<string, Record<string, import('./sections').SectionReview>>
  /** The Jira breakdown saved as a Task board batch; which repo each row is for. */
  /** waitByItem: subtask item id → the item ids it waits for (merged first), from the agent's breakdown. */
  jiraPlan?: {
    batchId: number
    repoByItem: Record<string, string>
    waitByItem?: Record<string, string[]>
    /** New content the breakdown agent proposed for subtasks already on Jira (after a requirement change), by item id. */
    edits?: Record<string, { title: string; description: string; dod: string; points: number | null; why: string; at: number }>
  }
  skipped?: Partial<Record<StepId, { reason: string; at: string; by: string }>>
  /** Screens the user said need no mockup: app name → screen names (lower case). */
  noMockup?: Record<string, string[]>
  /** Repos the user said need no TDD on this work: repo name → why / when / who. The TDD step does not wait on them. */
  noTdd?: Record<string, { reason: string; at: string; by: string }>
  /** Apps the user said need no functional description on this work: repo name → why / when / who. The description step leaves them out. */
  noSpec?: Record<string, { reason: string; at: string; by: string }>
  /** Subtasks this member picked to do (Jira key → when): teammates see them taken. */
  picks?: Record<string, { at: string }>
  /** The next stage of a teammate's finished work on Jira: their parent task → this member's, their subtask → this member's. */
  nextStage?: { parents: Record<string, string>; subtasks: Record<string, string> }
  /** Answers this member gave to a teammate's agent question (equal rights): their machine runs its agent with it. */
  mateAnswers?: MateAnswer[]
  /** What this member pressed on a teammate's step Testing: their machine carries it out. */
  mateRequests?: import('./mate-testing-model').MateRequest[]
  /** Teammates' requests carried out (or refused) here, by requestKey. */
  mateSeen?: Record<string, { ok: boolean; message: string }>
  /** This member left the work (came to help, done): its handover note. Cleared on «Vào lại». */
  left?: { at: string; note: string }
  /** Teammates' leaving seen here: member → the `left.at` read (their handover banner goes). */
  leftSeen?: Record<string, string>
  /** Breakdown proposals (subtask rewrites) decided on this machine, applied on Jira or dropped: "<item id>@<proposed at>" → what / when / who.
   *  Teammates' apps drop them too; the one holding the breakdown takes the change into its batch. */
  planDone?: Record<string, { apply: boolean; at: string; by: string }>
  /** Steps that were done once: they stay open (warned, not locked) when an earlier step changes or runs again. */
  reached?: StepId[]
  /** Each parent task on its own branch (a batch of unrelated fixes, e.g. one crash per parent task): released one by one. */
  split?: SplitBranches
}

/** One parent task of the work on its own feature / bugfix branch: its subtasks split from it and PR back into it. */
export interface ParentBranch {
  /** The parent task's Jira key. */
  key: string
  title: string
  kind: 'feature' | 'bugfix'
  /** Repo id → the branch in that repo (only the repos this parent touches). Team files carry repo names instead. */
  branches: Record<string, string>
}

export interface SplitBranches {
  parents: ParentBranch[]
  at: string
  by: string
}

/** The work's parent branches, one row per repo and per parent task when split (the repo's own branch otherwise). */
export function workBranches(f: { repos: string; repoId: string; baseRef: string; steps: string }): Array<FeatureRepo & { parent?: ParentBranch }> {
  const repos = featureRepos(f)
  const split = parseSteps(f.steps).split
  if (!split?.parents.length) return repos
  const out: Array<FeatureRepo & { parent?: ParentBranch }> = []
  for (const r of repos) {
    const mine = split.parents.filter((p) => p.branches[r.repoId])
    for (const p of mine) out.push({ ...r, baseRef: p.branches[r.repoId], parent: p })
    // The repo's shared branch stays while tasks still hang off it (cut before the split).
    out.push(r)
  }
  return out
}

/** The parent task whose branch this is, in a split work. */
export function parentOfBranch(split: SplitBranches | undefined, repoId: string, baseRef: string): ParentBranch | undefined {
  return baseRef ? split?.parents.find((p) => p.branches[repoId] === baseRef) : undefined
}

/** A started task moved to another parent branch: the branch its code was cut from ('' = not moved). */
export function taskMoveFrom(basis: string | undefined): string {
  try {
    const v = JSON.parse(basis || '{}') as { moveFrom?: unknown }
    return typeof v.moveFrom === 'string' ? v.moveFrom : ''
  } catch {
    return ''
  }
}

/** Name for a parent task's branch, by the team's rules (the user creates it): ctalk/bugfix/<KEY>, ctalk/feature/<KEY>_<mo-ta>. */
export function parentBranchName(kind: 'feature' | 'bugfix', key: string, title: string, prefix = 'ctalk/'): string {
  return parentRule(kind, prefix).suggest(key, title)
}

export function parseSteps(raw: string): FeatureSteps {
  try {
    const v = JSON.parse(raw)
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as FeatureSteps) : {}
  } catch {
    return {}
  }
}

/** The tasks without the functional descriptions of these repos (apps the user said need none): nothing waits on them. */
export const withoutSpecs = <T extends { mode: string; docKind?: string; repoId: string }>(tasks: T[], off: string[]): T[] =>
  off.length ? tasks.filter((t) => !(t.mode === 'doc' && t.docKind === 'spec' && off.includes(t.repoId))) : tasks

/** Code task states where the agent has finished the code (to test, commit, push, merge). */
const CODED: TaskState[] = ['ready', 'committed', 'pushed', 'pr', 'merged']

/** `approved`: the functional descriptions are approved (self review clean, parts approved) but not all on Confluence yet — the next steps may go on. */
export type StepStatus = 'done' | 'approved' | 'skipped' | 'active' | 'waiting' | 'todo'

/** A step the next ones need no more: done, skipped, or (descriptions) approved. */
export const stepPassed = (s: StepStatus | undefined): boolean => s === 'done' || s === 'skipped' || s === 'approved'

/**
 * Where each step stands, from what the work already has. `waiting` = the
 * user has something to do there (approve, answer, publish). Pure: the page
 * computes it on the server, tests can pin it.
 */
export function stepStatuses(input: {
  kind: ItemKind
  status: string
  refs: number
  steps: FeatureSteps
  repos: string[]
  /** approved: a document whose current text passed self review and part approval (doc stage «publish»). */
  /** mine false: a teammate's task (their status file) — what it waits on is theirs to do, not this user's. */
  tasks: Array<{ mode: TaskMode; state: TaskState; repoId: string; published: boolean; approved?: boolean; docKind?: 'tdd' | 'spec'; uiMockup?: boolean; mine?: boolean }>
  /** Repos that are apps (have a functional description); default: every repo. */
  appRepos?: string[]
  /** Rows of the Jira batch: how many, how many created on Jira. */
  jira?: { total: number; created: number }
  /** Steps whose document changed since it was approved / published: no longer done. */
  stale?: Partial<Record<StepId, unknown>>
  /** Repos (as in `repos`) that need no TDD: the TDD step leaves them out; all of them → the step is skipped. */
  noTdd?: string[]
  /** Apps (as in `appRepos`) that need no functional description: same for the description step. */
  noSpec?: string[]
}): Record<StepId, StepStatus> {
  const out = {} as Record<StepId, StepStatus>
  const skipped = input.steps.skipped ?? {}
  // UI mockup code belongs to the description step, not to "Task & code".
  const code = input.tasks.filter((t) => t.mode === 'code' && !t.uiMockup)
  const busy = (ts: typeof input.tasks) => ts.some((t) => t.state === 'running' || t.state === 'reviewing')
  const waits = (ts: typeof input.tasks) => ts.some((t) => t.mine !== false && (t.state === 'question' || t.state === 'ready' || t.state === 'committed' || t.state === 'pushed'))
  for (const id of STEPS_OF[input.kind]) {
    if (skipped[id]) {
      out[id] = 'skipped'
      continue
    }
    switch (id) {
      case 'describe':
        out[id] = input.refs > 0 ? 'done' : 'waiting'
        break
      case 'analyze': {
        const a = input.tasks.filter((t) => t.mode === 'analyze')
        out[id] = input.steps.approvedAnalysis ? 'done' : busy(a) ? 'active' : a.some((t) => t.state === 'reported' || t.state === 'question') ? 'waiting' : 'todo'
        break
      }
      case 'investigate':
      case 'report': {
        const inv = input.tasks.filter((t) => t.mode === 'investigate')
        out[id] = inv.some((t) => t.state === 'reported') ? 'done' : busy(inv) ? 'active' : inv.some((t) => t.state === 'question') ? 'waiting' : 'todo'
        break
      }
      case 'answer': {
        // Done once decided (do now / later / only answered); an answer alone waits for that decision.
        const inv = input.tasks.filter((t) => t.mode === 'investigate')
        const decided = input.steps.request && input.steps.request.state !== 'open'
        out[id] = decided ? 'done' : busy(inv) ? 'active' : inv.some((t) => t.state === 'reported' || t.state === 'question') ? 'waiting' : 'todo'
        break
      }
      case 'spec': {
        const off = input.noSpec ?? []
        const docs = withoutSpecs(input.tasks, off).filter((t) => t.mode === 'doc' && t.docKind === 'spec')
        const all = input.appRepos ?? input.repos
        const apps = all.filter((r) => !off.includes(r))
        if (all.length > 0 && !apps.length) {
          out[id] = 'skipped'
          break
        }
        const allPublished = apps.length > 0 && apps.every((r) => docs.some((d) => d.repoId === r && d.published))
        const allApproved = apps.length > 0 && apps.every((r) => docs.some((d) => d.repoId === r && (d.published || d.approved)))
        out[id] = allPublished ? 'done' : allApproved && !busy(docs) ? 'approved' : busy(docs) ? 'active' : waits(docs) ? 'waiting' : docs.some((d) => d.state !== 'new') ? 'active' : 'todo'
        break
      }
      case 'tdd': {
        const docs = input.tasks.filter((t) => t.mode === 'doc' && t.docKind !== 'spec')
        const need = input.repos.filter((r) => !(input.noTdd ?? []).includes(r))
        if (input.repos.length > 0 && !need.length) {
          out[id] = 'skipped'
          break
        }
        const allPublished = need.length > 0 && need.every((r) => docs.some((d) => d.repoId === r && d.published))
        out[id] = allPublished ? 'done' : busy(docs) ? 'active' : waits(docs) ? 'waiting' : docs.some((d) => d.state !== 'new') ? 'active' : 'todo'
        break
      }
      case 'jira': {
        const p = input.tasks.filter((t) => t.mode === 'plan')
        const j = input.jira
        out[id] = j && j.total > 0 && j.created >= j.total ? 'done' : busy(p) ? 'active' : j && j.total > 0 ? 'waiting' : p.some((t) => t.state === 'question') ? 'waiting' : 'todo'
        break
      }
      // «Task & code» is the coding (agent done, the code in the worktree); testing, PR and merge are step «Testing».
      case 'tasks':
        out[id] = code.length && code.every((t) => CODED.includes(t.state)) ? 'done' : busy(code) ? 'active' : code.some((t) => t.state === 'question') ? 'waiting' : code.length ? 'active' : 'todo'
        break
      case 'testing':
        out[id] = code.length && code.every((t) => t.state === 'merged') ? 'done' : code.some((t) => CODED.includes(t.state) && t.state !== 'merged') ? 'waiting' : 'todo'
        break
      case 'env':
        out[id] = input.status === 'released' ? 'done' : 'todo'
        break
      case 'release':
        out[id] = input.status === 'released' ? 'done' : 'todo'
        break
    }
    // Done once, changed since (a change request, feedback): to review again — and the steps after it wait.
    if ((out[id] === 'done' || out[id] === 'approved') && input.stale?.[id]) out[id] = 'waiting'
  }
  return out
}

/**
 * The step the work stands at: the first one neither done nor skipped, in
 * order. A later step with something waiting (a mockup to approve) does not
 * jump ahead — only a skip moves past an unfinished step.
 */
export function currentStep(kind: ItemKind, status: Record<StepId, StepStatus>): StepId {
  const order = STEPS_OF[kind]
  return order.find((x) => !stepPassed(status[x])) ?? order[order.length - 1]
}

/**
 * What still blocks a step: the earlier steps neither done nor skipped.
 * `reached`: the statuses before documents changed (stepStatuses without `stale`) — a step done once and
 * changed since (a change request) does not lock the steps after it again: they are warned, not locked.
 */
export function blockersOf(kind: ItemKind, step: StepId, status: Record<StepId, StepStatus>, reached?: Record<StepId, StepStatus>): StepId[] {
  const order = STEPS_OF[kind]
  // Environments and release only need the code: the steps before "tasks" do not hold them back again.
  const need = order.slice(0, order.indexOf(step)).filter((s) => !(step === 'release' && s === 'env'))
  return need.filter((s) => !stepPassed(status[s]) && !stepPassed(reached?.[s]))
}

/**
 * An SVG the agent drew, made safe to store, preview and attach: no scripts,
 * no event handlers, no external references, no foreignObject.
 */
export function cleanSvg(svg: string): string {
  return svg
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*')/gi, '')
    .replace(/\s(xlink:)?href\s*=\s*("(?!#)[^"]*"|'(?!#)[^']*')/gi, '')
    .replace(/url\(\s*['"]?(?!#)[^)]*\)/gi, 'none')
}

/** Images a document embeds from its own folder: ![alt](mockups/x.png) or (refs/…) — relative to docs/. */
export function docImages(md: string): Array<{ alt: string; rel: string }> {
  const out: Array<{ alt: string; rel: string }> = []
  for (const m of md.matchAll(/!\[([^\]]*)\]\(((?:mockups|refs)\/[^)\s]+\.(?:png|jpe?g|svg))\)/gi)) if (!out.some((x) => x.rel === m[2])) out.push({ alt: m[1], rel: m[2] })
  return out
}

/* ── syncing master into the working branches (rules v6 §2) ──────────── */

export interface SyncAdvice {
  /** rebase / merge = do it now; wait = not yet (subtasks still open); none = up to date. */
  action: 'rebase' | 'merge' | 'wait' | 'none'
  text: string
  commands: string
}

/**
 * What the team's rules say to do when master moved on and the work's own
 * branch (feature / bugfix / hotfix parent, or an improve task) lacks it:
 * never merged into ctalk/develop → rebase master; already merged → merge
 * master; a parent with subtasks still open → wait (or merge, with the Tech
 * Lead's OK). Pure, for tests.
 */
export function parentSyncAdvice(input: {
  branch: string
  masterAhead: number
  mergedToIntegration: boolean
  openSubtasks: number
  files?: number
  integration?: string
  /** The branch new code comes from (master by default; develop for iOS Classic). */
  from?: string
  /** rule = §2 (rebase until merged into the integration branch, then merge); rebase / merge = this repo always does that. */
  how?: 'rule' | 'rebase' | 'merge'
}): SyncAdvice {
  const { branch, masterAhead } = input
  const from = input.from || 'master'
  const how = input.how ?? 'rule'
  const integration = input.integration ?? 'ctalk/develop'
  if (masterAhead <= 0) return { action: 'none', text: `Đã có đủ code mới của ${from}.`, commands: '' }
  const n = `${from} có code mới chưa có trong ${branch}${input.files ? ` (${input.files} file khác)` : ` (${masterAhead} commit)`}`
  const merge = (why: string): SyncAdvice => ({
    action: 'merge',
    text: `${n}. ${why} → MERGE ${from} (không rebase).`,
    commands: ['git fetch origin', `git checkout ${branch}`, `git merge origin/${from}`, 'git push'].join('\n'),
  })
  if (how === 'merge') return merge('Repo này quy ước merge')
  if (how === 'rule' && input.mergedToIntegration) return merge(`Nhánh đã từng merge vào ${integration} → theo quy tắc`)
  if (input.openSubtasks > 0) {
    return {
      action: 'wait',
      text: `${n}. Nhánh cha còn ${input.openSubtasks} task con đang làm → CHƯA rebase: đợi merge hết task con vào nhánh cha rồi mới rebase ${from}. Ngoại lệ: task con cần code mới / kéo dài qua nhiều lần release thì nhánh cha được MERGE ${from} khi Tech Lead hoặc Team Lead đồng ý (task con sau đó rebase từ nhánh cha).`,
      commands: ['# Chỉ khi Tech Lead / Team Lead đồng ý:', 'git fetch origin', `git checkout ${branch}`, `git merge origin/${from}`, 'git push'].join('\n'),
    }
  }
  return {
    action: 'rebase',
    text: `${n}. ${how === 'rebase' ? `Repo này quy ước rebase ${from}` : `Nhánh chưa từng merge vào ${integration} → theo quy tắc: REBASE ${from}`}. Chỉ rebase nhánh của mình; dùng --force-with-lease, không dùng --force.`,
    commands: ['git fetch origin', `git checkout ${branch}`, `git rebase origin/${from}`, 'git push --force-with-lease'].join('\n'),
  }
}

/** A subtask behind its parent (the parent synced master and pushed): rebase from the parent. */
export function taskSyncAdvice(input: { branch: string; parent: string; parentAhead: number; parentBehindMaster: number; from?: string }): SyncAdvice {
  if (input.parentAhead <= 0) return { action: 'none', text: 'Đã có đủ code mới của nhánh cha.', commands: '' }
  const note = input.parentBehindMaster > 0 ? ` (nhánh cha cũng đang thiếu ${input.parentBehindMaster} file của ${input.from || 'master'} — nếu nhánh cha sắp sync thì đợi xong rồi rebase một lần)` : ''
  return {
    action: 'rebase',
    text: `Nhánh cha ${input.parent} có ${input.parentAhead} commit mới chưa có trong task${note}. Theo quy tắc: task con REBASE từ nhánh cha, dùng --force-with-lease.`,
    commands: ['git fetch origin', `git checkout ${input.branch}`, `git rebase origin/${input.parent}`, 'git push --force-with-lease'].join('\n'),
  }
}

/**
 * A UI mockup task's name as shown: its app, which round it is for that app (a mockup redone after the
 * description changed is round 2…), and the screens of its brief («[Mockup] Màn: …» lines) — every
 * mockup task is stored as «Code UI mockup», which tells them apart in nothing.
 */
export function mockupTitle(t: { id: number; repoId: string; note: string; uiMockup: boolean }, all: Array<{ id: number; repoId: string; uiMockup: boolean }>, app: string): string {
  const round = all.filter((x) => x.uiMockup && x.repoId === t.repoId && x.id <= t.id).length
  const screens = [...new Set([...t.note.matchAll(/^\[Mockup\] Màn:\s*(.+?)(?:\s+\((?:mới|chỉnh sửa)\))?\s*$/gm)].map((m) => m[1].trim()))]
  return `Mockup UI ${app}${round > 1 ? ` · lần ${round}` : ''} — ${screens.length ? screens.join(' · ') : 'các màn của app'}`
}
