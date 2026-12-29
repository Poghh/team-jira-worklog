'use server'

import { revalidatePath } from 'next/cache'

import { type Updates, forgetReplies, previousUpdates, rememberUpdates } from '@/lib/modules/code-review/updates-cache'

import { type ChatMessage, applyChanges, cancelChat, checkCopilot, listChat, sendChat, sendFixerReply } from '@/lib/modules/code-review/chat'
import { type ClaudeCheck, checkClaude } from '@/lib/modules/code-review/claude'
import type { WorkBranch } from '@/lib/modules/code-review/model'
import { findAccount } from '@/lib/modules/code-review/accounts'
import { deleteLesson, listLessons, saveLesson, updateLesson } from '@/lib/modules/code-review/lessons'
import { getRepo, getReviewConfig, getTemplate, pickDocRepos, rememberPerson, setClaudeAccount, setRepos, setRunnerConfig, setTemplates } from '@/lib/modules/code-review/config'
import {
  changedPaths,
  commitExists,
  countDirty,
  currentBranch,
  diffRanges,
  diffText,
  fetchAll,
  fileAt,
  mergeBase,
  numstat,
  predictConflicts,
  fetchPull,
  gitSays,
  isRepo,
  listRemoteBranches,
  listWorkBranches,
  revParse,
  snapshotUncommitted,
  withRepoLock,
} from '@/lib/modules/code-review/git'
import { type CommitRow, type Discussion, type GithubAccess, GithubError, type PullSummary, type ReviewEvent, compareFiles, listClosedPulls } from '@/lib/modules/code-review/github'
import { forgeOf, noForgeMessage } from '@/lib/modules/forge'
import { reviewUrl } from '@/lib/modules/code-review/model'
import { GitlabError } from '@/lib/modules/forge/gitlab'
import {
  checkAccess,
  compareCommits,
  getDiscussion,
  getPull,
  listOpenPulls,
  listPullCommits,
  postInlineComment,
  postIssueComment,
  repliesSince,
  replyToComment,
  setThreadResolved,
  submitReview,
  viewerLogin,
  webRepo,
} from '@/lib/modules/forge/review'
import {
  type ConfluenceAccess,
  ConfluenceError,
  checkConfluenceAccess,
  postPageComment,
  previewLink,
  replyToPageComment,
  resolveSources,
} from '@/lib/modules/code-review/confluence'
import { type DiffFile, parseDiff } from '@/lib/modules/code-review/diff'
import { type PrLang, writePr } from '@/lib/modules/code-review/pr-writer'
import { type PrPlan, type PrSize, type ResolveAdvice, countsForSize, resolveAdvice, mergedPrNumbers, planPr, prBody, prTitle, sizeOf, subjectText, taskKeys } from '@/lib/modules/code-review/pr-rules'
import { buildFreshRows } from '@/lib/modules/code-review/findings'
import { ForbiddenAction } from '@/lib/modules/code-review/guard'
import { type TicketPreview, previewTickets } from '@/lib/modules/code-review/jira'
import { type ConfluenceRef, type JiraContext, OWN_CATEGORY, SEVERITIES, type Severity, NO_JIRA, parseJiraKeys, confluencePages, type SubpageInfo, type Addressee, type DocFile, type DocTemplate, type FindingStatus, HONORIFICS, isCode, type LocalBranch, type PrLink, addressOf, anchorInDiff, linkLabel, cleanHandle, validHandle, type FindingView, ghPrNumber, postedHere, type ItemSummary, type ItemView, type RepoPreset, type RoundView, where, carryoverMarkdown, trimCarried, gist, detectJiraKeys, isCopilot } from '@/lib/modules/code-review/model'
import { type LogLine, cancelRound, ensureTicker, tick, updateRoundSummary, viewLog } from '@/lib/modules/code-review/runner'
import { settledOf, settledOfBranch } from '@/lib/modules/code-review/settled'
import {
  createItem,
  deleteItem,
  findLinkedItem,
  findPrItem,
  getFinding,
  getItem,
  getRound,
  hasLiveRound,
  insertFindings,
  lastRound,
  listFindings,
  listItems,
  listRounds,
  markSeen,
  moveItemToPr,
  patchFinding,
  patchItem,
  queueRound,
  setItemAddressee,
  setItemLinks,
  setItemJira,
  setItemSources,
  setItemTemplate,
  toRound,
} from '@/lib/modules/code-review/store'
import { validDocs } from '@/lib/modules/code-review/uploads'
import { SETTING_KEYS, getSetting } from '@/lib/settings'
import { isModuleEnabled } from '@/lib/modules/state'

export interface Result {
  ok: boolean
  message: string
}

function enabled() {
  try {
    return isModuleEnabled('code-review')
  } catch {
    return false
  }
}

const OFF: Result = { ok: false, message: 'Module Code review đang tắt.' }

/** Refuses to queue anything the machine cannot run — the module's one engine is the CLI. */
async function ready(): Promise<Result | null> {
  if (!enabled()) return OFF
  const c = await checkClaude()
  return c.ok ? null : { ok: false, message: c.problem }
}

export async function claudeStatusAction(force = false): Promise<ClaudeCheck> {
  return checkClaude(force)
}

/**
 * Which `cca` account new reviews and chats run as. A round already running
 * keeps its account; a round's chat keeps resuming in the account it ran as.
 */
export async function setClaudeAccountAction(name: string): Promise<Result & { claude?: ClaudeCheck }> {
  if (!enabled()) return OFF
  if (!findAccount(name)) return { ok: false, message: `Không thấy tài khoản "${name}" trong cca.` }
  setClaudeAccount(name)
  const claude = await checkClaude(true)
  revalidatePath('/m/code-review')
  return { ok: true, message: claude.ok ? `Review bằng tài khoản ${name}.` : claude.problem, claude }
}

/* ── starting reviews ───────────────────────────────────────────────────── */

export interface PullRow extends PullSummary {
  /** The open item tracking this PR, if any. */
  itemId: number | null
  /** Head sha of the latest round, to tell "has new commits". */
  reviewedSha: string
  live: boolean
}

export async function listPullsAction(
  repoId: string,
  /** `closed`: PR đã đóng / đã merge — chỉ để liên kết làm bối cảnh. */
  state: 'open' | 'closed' = 'open',
): Promise<Result & { pulls: PullRow[] }> {
  if (!enabled()) return { ...OFF, pulls: [] }
  const repo = getRepo(repoId)
  if (!repo) return { ok: false, message: 'Không thấy repo.', pulls: [] }
  if (!forgeOf(repo)) return { ok: false, message: noForgeMessage(repo), pulls: [] }
  try {
    // Closed ones: GitHub only (GitLab lists its open merge requests).
    const pulls = state !== 'closed' ? await listOpenPulls(repo) : forgeOf(repo) === 'github' ? await listClosedPulls(repo.githubRepo) : []
    return {
      ok: true,
      message: '',
      pulls: pulls.map((p) => {
        const item = findPrItem(repoId, p.number)
        const last = item ? lastRound(item.id) : null
        return {
          ...p,
          itemId: item?.id ?? null,
          reviewedSha: last?.headSha ?? '',
          live: item ? hasLiveRound(item.id) : false,
        }
      }),
    }
  } catch (err) {
    return { ok: false, message: (err as Error).message, pulls: [] }
  }
}

export async function queuePullsAction(input: {
  repoId: string
  /** Each PR may carry its own pair (the SDK PR for this iOS PR…), on top of `links`. */
  pulls: Array<Pick<PullSummary, 'number' | 'title' | 'author' | 'headRef' | 'baseRef' | 'url'> & { links?: PrLink[] }>
  note: string
  /** Spec / TDD PDFs to compare the implementation against, applied to every PR picked. */
  docs?: DocFile[]
  /** PRs in other repos to read alongside (SDK ↔ iOS). */
  links?: PrLink[]
  /** Confluence pages to check the implementation against, as pasted. */
  sources?: unknown
  /** Jira tickets the PRs implement. */
  jira?: JiraContext
  /** Also review the linked PRs, now, each with the others as context. */
  together?: boolean
}): Promise<Result> {
  const blocked = await ready()
  if (blocked) return blocked
  const docs = await validDocs(input.docs ?? [])
  if (!docs) return { ok: false, message: 'Tài liệu đính kèm không hợp lệ — tải lên lại.' }
  if (!getRepo(input.repoId)) return { ok: false, message: 'Không thấy repo.' }
  const sources = input.sources ? await resolveSources(input.sources) : []
  if (typeof sources === 'string') return { ok: false, message: sources }
  const jira = cleanJira(input.jira)
  let queued = 0
  let skipped = 0
  const pair = pairTally()
  for (const p of input.pulls) {
    const existing = findPrItem(input.repoId, p.number)
    const itemId =
      existing?.id ??
      createItem({
        kind: 'pr',
        repoId: input.repoId,
        title: p.title,
        prNumber: p.number,
        baseRef: p.baseRef,
        headRef: p.headRef,
        author: p.author,
        url: p.url,
        note: input.note.trim(),
        selfReview: await isMine(getRepo(input.repoId), p.author),
        sources,
        jira,
      })
    if (existing && input.note.trim()) patchItem(itemId, { note: input.note.trim() })
    if (existing && sources.length) setItemSources(itemId, mergeSources(existing.sources, sources))
    if (existing) setItemJira(itemId, { keys: [...new Set([...existing.jira.keys, ...jira.keys])], auto: jira.auto })
    const added = [...(p.links ?? []), ...(input.links ?? [])]
    if (added.length) await setLinksAction(itemId, [...(existing?.links ?? []), ...added])
    if (hasLiveRound(itemId)) skipped++
    else {
      queueRound(itemId, docs.length ? docs : carriedDocs(itemId))
      queued++
    }
    if (input.together) pair.add(await queueLinked(getItem(itemId)!, { docs, sources, jira, note: input.note }))
  }
  ensureTicker()
  void tick()
  revalidatePath('/m/code-review')
  return {
    ok: true,
    message: `Đã xếp hàng ${queued} PR${pair.text()}${skipped ? ` · ${skipped} PR đang review dở nên bỏ qua` : ''}.`,
  }
}

/**
 * Nhánh chọn được của một repo: trên `origin`, và những nhánh **chưa push** ở
 * các clone làm việc.
 *
 * Hai danh sách tách rời chứ không trộn: chúng đọc ra từ hai chỗ khác nhau, và
 * chỗ nào gọi hàm này cũng phải nói rõ nó xử lý được cái nào. Review theo nhánh
 * phân giải bằng `origin/<nhánh>` nên chỉ dùng `branches`; đối chiếu tài liệu
 * thì dùng cả hai, vì nó đọc được từ clone làm việc.
 *
 * Lỗi của một clone không làm hỏng cả danh sách — clone có thể đã bị gỡ khỏi
 * máy mà Cấu hình chưa cập nhật, và lúc ấy mất ô chọn nhánh là mất nhiều hơn.
 */
export async function listBranchesAction(
  repoId: string,
  refresh = false,
): Promise<Result & { branches: string[]; local: LocalBranch[] }> {
  if (!enabled()) return { ...OFF, branches: [], local: [] }
  const repo = getRepo(repoId)
  if (!repo) return { ok: false, message: 'Không thấy repo.', branches: [], local: [] }
  try {
    if (refresh) await withRepoLock(repo.localPath, () => fetchAll(repo.localPath))
    const branches = await listRemoteBranches(repo.localPath)
    const onRemote = new Set(branches)
    const local: LocalBranch[] = []
    const seen = new Set<string>()
    for (const dir of repo.workPaths) {
      const found = await listWorkBranches(dir).catch(() => [])
      for (const b of found) {
        if (b.onRemote || onRemote.has(b.name) || seen.has(b.name)) continue
        seen.add(b.name)
        local.push({ name: b.name, workPath: dir })
      }
    }
    return { ok: true, message: '', branches, local }
  } catch (err) {
    return { ok: false, message: gitSays(err), branches: [], local: [] }
  }
}

/**
 * Both branches must exist on the repo's remote, or the round fails at
 * `git rev-parse` with git's bare "Needed a single revision". The usual cause
 * is the wrong repo picked (the form starts on the first one), so the message
 * names the repo that does have the branch.
 */
async function missingBranches(repoId: string, refs: string[]): Promise<string> {
  const repo = getRepo(repoId)
  if (!repo) return 'Không thấy repo.'
  const have = async (path: string) => new Set(await listRemoteBranches(path).catch(() => [] as string[]))
  try {
    let set = await have(repo.localPath)
    if (refs.some((r) => !set.has(r))) {
      // Pushed a moment ago: fetch once before calling it missing.
      await withRepoLock(repo.localPath, () => fetchAll(repo.localPath))
      set = await have(repo.localPath)
    }
    const gone = refs.filter((r) => !set.has(r))
    if (!gone.length) return ''
    const elsewhere: string[] = []
    for (const other of getReviewConfig().repos) {
      if (other.id === repo.id) continue
      const o = await have(other.localPath)
      if (gone.every((r) => o.has(r))) elsewhere.push(other.name)
    }
    return `Repo ${repo.name} không có nhánh ${gone.map((g) => `"${g}"`).join(', ')} trên remote${
      elsewhere.length ? ` — nhánh này nằm ở repo ${elsewhere.join(' / ')}, chọn lại repo ở đầu form.` : ' — đã push lên chưa?'
    }`
  } catch (err) {
    return gitSays(err)
  }
}

export async function queueBranchesAction(input: {
  repoId: string
  baseRef: string
  headRef: string
  title: string
  note: string
  docs?: DocFile[]
  links?: PrLink[]
  sources?: unknown
  jira?: JiraContext
  /** Also review the linked PRs, now, each with the others as context. */
  together?: boolean
  /** My own branch, reviewed before opening its PR: fix-it notes, nothing to post. */
  selfReview?: boolean
}): Promise<Result & { itemId?: number }> {
  const blocked = await ready()
  if (blocked) return blocked
  const docs = await validDocs(input.docs ?? [])
  if (!docs) return { ok: false, message: 'Tài liệu đính kèm không hợp lệ — tải lên lại.' }
  if (!getRepo(input.repoId)) return { ok: false, message: 'Không thấy repo.' }
  const sources = input.sources ? await resolveSources(input.sources) : []
  if (typeof sources === 'string') return { ok: false, message: sources }
  if (!input.baseRef.trim() || !input.headRef.trim()) return { ok: false, message: 'Chọn nhánh nguồn và nhánh đích.' }
  const missing = await missingBranches(input.repoId, [input.headRef.trim(), input.baseRef.trim()])
  if (missing) return { ok: false, message: missing }
  const itemId = createItem({
    kind: 'pr',
    repoId: input.repoId,
    title: input.title.trim() || `${input.headRef} → ${input.baseRef}`,
    prNumber: null,
    baseRef: input.baseRef.trim(),
    headRef: input.headRef.trim(),
    author: '',
    url: '',
    note: input.note.trim(),
    sources,
    jira: cleanJira(input.jira),
    selfReview: input.selfReview === true,
  })
  if (input.links?.length) await setLinksAction(itemId, input.links)
  queueRound(itemId, docs)
  const pair = pairTally()
  if (input.together) pair.add(await queueLinked(getItem(itemId)!, { docs, sources, jira: cleanJira(input.jira), note: input.note }))
  ensureTicker()
  void tick()
  revalidatePath('/m/code-review')
  return { ok: true, message: `Đã xếp hàng${pair.text()}.`, itemId }
}

/* ── reviewing linked PRs as a pair ────────────────────────────────────── */

interface PairResult {
  queued: number
  busy: number
  failed: string[]
}

function pairTally() {
  const t: PairResult = { queued: 0, busy: 0, failed: [] }
  return {
    add(r: PairResult) {
      t.queued += r.queued
      t.busy += r.busy
      t.failed.push(...r.failed)
    },
    text() {
      const parts = [
        t.queued ? ` + ${t.queued} PR liên kết` : '',
        t.busy ? ` · ${t.busy} PR liên kết đang review dở` : '',
        t.failed.length ? ` · không xếp được: ${t.failed.join('; ')}` : '',
      ]
      return parts.join('')
    },
  }
}

/**
 * Puts every PR `item` is linked to in the queue as well — SDK and iOS
 * reviewed in one go. Each side gets its own round (findings stay anchored to
 * the PR they belong to, so posting works as usual) and reads the others'
 * diff and code. Linked PRs not tracked yet get an item here; every member
 * ends up linked to the whole group. Context given with the click (tickets,
 * pages, PDFs) applies to the new rounds too.
 */
async function queueLinked(
  item: ItemView,
  ctx: { docs: DocFile[]; sources: ConfluenceRef[]; jira: JiraContext; note: string },
): Promise<PairResult> {
  const out: PairResult = { queued: 0, busy: 0, failed: [] }
  const self: PrLink = { repoId: item.repoId, prNumber: item.prNumber, headRef: item.headRef, baseRef: item.baseRef, title: item.title, url: item.url }
  for (const l of item.links) {
    const repo = getRepo(l.repoId)
    if (!repo) {
      out.failed.push(`${l.headRef} — repo không còn trong Cấu hình`)
      continue
    }
    let other = findLinkedItem(l)
    if (!other) {
      let meta = { title: l.title, author: '', url: l.url, headRef: l.headRef, baseRef: l.baseRef }
      if (l.prNumber && forgeOf(repo)) {
        try {
          const p = await getPull(repo, l.prNumber)
          meta = { title: p.title, author: p.author, url: p.url, headRef: p.headRef, baseRef: p.baseRef }
        } catch (err) {
          out.failed.push(`${linkLabel(l, repo.name)} — ${(err as Error).message}`)
          continue
        }
      }
      const id = createItem({
        kind: 'pr',
        repoId: l.repoId,
        prNumber: l.prNumber,
        ...meta,
        title: meta.title || `${meta.headRef} → ${meta.baseRef}`,
        note: ctx.note.trim(),
        sources: ctx.sources,
        jira: ctx.jira,
        selfReview: await isMine(repo, meta.author),
      })
      other = getItem(id)!
    } else {
      if (ctx.sources.length) setItemSources(other.id, mergeSources(other.sources, ctx.sources))
      if (ctx.jira.keys.length) setItemJira(other.id, { keys: [...new Set([...other.jira.keys, ...ctx.jira.keys])], auto: other.jira.auto })
    }
    // The rest of the group, minus itself; links it already had stay.
    const group = [self, ...item.links.filter((x) => x !== l)]
    const merged = cleanLinks([...other.links, ...group], other)
    if (typeof merged !== 'string') setItemLinks(other.id, merged)
    if (hasLiveRound(other.id)) {
      out.busy++
      continue
    }
    queueRound(other.id, ctx.docs.length ? ctx.docs : carriedDocs(other.id))
    out.queued++
  }
  return out
}

/**
 * "Review cả cặp" on an item's page: a new round for it and for every PR it
 * is linked to, all at once.
 */
export async function reviewTogetherAction(itemId: number): Promise<Result> {
  const blocked = await ready()
  if (blocked) return blocked
  const item = getItem(itemId)
  if (!item || item.kind !== 'pr') return { ok: false, message: 'Không thấy hồ sơ PR.' }
  if (!item.links.length) return { ok: false, message: 'PR này chưa liên kết PR nào.' }
  const selfBusy = hasLiveRound(itemId)
  if (!selfBusy) queueRound(itemId, carriedDocs(itemId))
  const pair = pairTally()
  pair.add(await queueLinked(item, { docs: [], sources: [], jira: { ...NO_JIRA, auto: true }, note: '' }))
  ensureTicker()
  void tick()
  revalidatePath('/m/code-review')
  return { ok: true, message: `${selfBusy ? 'PR này đang review dở' : 'Đã xếp hàng PR này'}${pair.text()}.` }
}

/**
 * The member closed the PR under review (conflict, wrong base…) and reopened
 * the work as another PR of the same repo: the review follows the new one.
 * Rounds, findings and the chat stay; the next round reads the new PR and
 * re-checks every open finding against it. Comments already on the old PR
 * keep their link, and can be sent again to the new PR. Nothing is posted.
 */
export async function movePrAction(itemId: number, prNumber: number, review: boolean): Promise<Result> {
  if (!enabled()) return OFF
  const item = getItem(itemId)
  if (!item || item.kind !== 'pr') return { ok: false, message: 'Không thấy hồ sơ PR.' }
  if (!Number.isInteger(prNumber) || prNumber <= 0) return { ok: false, message: 'Số PR không hợp lệ.' }
  if (prNumber === item.prNumber) return { ok: false, message: 'Hồ sơ đang theo đúng PR này rồi.' }
  const repo = getRepo(item.repoId)
  if (!repo || !forgeOf(repo)) return { ok: false, message: noForgeMessage(repo) }
  if (hasLiveRound(itemId)) return { ok: false, message: 'Đang có vòng review chạy — đợi xong hoặc huỷ rồi chuyển.' }
  const taken = findPrItem(item.repoId, prNumber)
  if (taken) return { ok: false, message: `PR #${prNumber} đã có hồ sơ review riêng (mở ở /m/code-review/${taken.id}) — lưu trữ hoặc xoá hồ sơ đó trước rồi chuyển.` }
  if (review) {
    const blocked = await ready()
    if (blocked) return blocked
  }
  let pull: Awaited<ReturnType<typeof getPull>>
  try {
    pull = await getPull(repo, prNumber)
  } catch (err) {
    return failure(err)
  }
  const old = { repoId: item.repoId, prNumber: item.prNumber }
  // A branch review (no PR yet) just gets its PR: nothing to remember as "moved from".
  moveItemToPr(
    itemId,
    item.prNumber ? { prNumber: item.prNumber, url: item.url, at: Math.floor(Date.now() / 1000) } : null,
    { prNumber, title: pull.title, baseRef: pull.baseRef, headRef: pull.headRef, author: pull.author, url: pull.url },
  )
  // A pair stays a pair: the other side's link follows the move.
  let relinked = 0
  for (const other of old.prNumber ? listItems('open') : []) {
    if (!other.links.some((l) => l.repoId === old.repoId && l.prNumber === old.prNumber)) continue
    setItemLinks(
      other.id,
      other.links.map((l) =>
        l.repoId === old.repoId && l.prNumber === old.prNumber
          ? { ...l, prNumber, headRef: pull.headRef, baseRef: pull.baseRef, title: pull.title, url: pull.url }
          : l,
      ),
    )
    relinked++
  }
  if (review) {
    queueRound(itemId, carriedDocs(itemId))
    ensureTicker()
    void tick()
  }
  revalidatePath('/m/code-review')
  revalidatePath(`/m/code-review/${itemId}`)
  return {
    ok: true,
    message: `${old.prNumber ? 'Đã chuyển sang' : 'Đã gắn vào'} PR #${prNumber}${relinked ? ` (cập nhật liên kết ở ${relinked} hồ sơ)` : ''}${review ? ' · đã xếp hàng vòng review mới' : ' — bấm "Review tiếp" khi sẵn sàng'}.`,
  }
}

/**
 * A PR opened by the GitHub account the module reads with — the reviewer's
 * own work. Best-effort: no token, or GitHub down, reads as "not mine".
 */
async function isMine(repo: RepoPreset | undefined, author: string): Promise<boolean> {
  if (!author || !repo || !forgeOf(repo)) return false
  try {
    return (await viewerLogin(repo)).toLowerCase() === author.toLowerCase()
  } catch {
    return false
  }
}

/**
 * "PR của tôi — tự review": findings become fix-it notes for the reviewer,
 * written without addressing anyone, and nothing is offered for posting.
 * Applies from the next round (and to the chat right away).
 */
export async function setSelfReviewAction(itemId: number, on: boolean): Promise<Result> {
  if (!enabled()) return OFF
  const item = getItem(itemId)
  if (!item || item.kind !== 'pr') return { ok: false, message: 'Không thấy hồ sơ PR.' }
  patchItem(itemId, { selfReview: on })
  revalidatePath(`/m/code-review/${itemId}`)
  return {
    ok: true,
    message: on ? 'Đã chuyển sang tự review — vòng sau Claude viết ghi chú để bạn tự sửa, không gửi gì lên PR.' : 'Đã chuyển về review PR của member.',
  }
}

/**
 * Ảnh chụp **toàn bộ thay đổi dưới máy** của một clone, ngay lúc này.
 *
 * Tự review soi code đang có ở local, không soi một commit hay một nhánh: thứ
 * cần biết là "những gì tôi đã đổi so với nhánh nền", mà nó gồm cả commit chưa
 * push lẫn việc chưa commit. Một ảnh chụp gộp cả hai trả lời đúng câu đó.
 *
 * Cây bẩn → `git stash create` dựng một commit lơ lửng trên HEAD, gom cả staged
 * lẫn unstaged. Cây sạch → chính HEAD, vì lúc đó "thay đổi dưới máy" là các
 * commit chưa lên nhánh nền.
 *
 * File chưa từng `git add` không vào được ảnh chụp — `stash create` không có
 * `--include-untracked`. Màn hình phải nói ra, không được im.
 */
async function snapshotLocal(
  dir: string,
): Promise<{ sha: string; base: string; branch: string; label: string; why: string }> {
  const on = await currentBranch(dir).catch(() => '')
  const head = await revParse(dir, 'HEAD').catch(() => '')
  if (!head)
    return { sha: '', base: '', branch: on, label: '', why: 'Không đọc được HEAD của clone làm việc.' }
  const dirty = await countDirty(dir).catch(() => 0)
  if (dirty > 0) {
    const sha = await snapshotUncommitted(dir).catch(() => '')
    // `stash create` dựng commit lơ lửng có cha là HEAD, nên hai đầu mút của
    // lượt soi là HEAD → ảnh chụp: đúng phần đang gõ dở, không gì khác.
    if (sha)
      return { sha, base: head, branch: on, label: `${dirty} file chưa commit${on ? ` trên ${on}` : ''}`, why: '' }
  }
  return { sha: head, base: head, branch: on, label: on || 'HEAD', why: '' }
}

/** Nhánh trong clone làm việc, kèm có việc chưa commit hay không. */
export async function listWorkAction(
  repoId: string,
  /** Clone nào — một repo có thể khai nhiều. Rỗng thì lấy cái đầu. */
  workPath = '',
): Promise<Result & { branches: WorkBranch[]; dirty: number; head: string }> {
  const none = { branches: [] as WorkBranch[], dirty: 0, head: '' }
  if (!enabled()) return { ...OFF, ...none }
  const repo = getRepo(repoId)
  if (!repo) return { ok: false, message: 'Không thấy repo.', ...none }
  // Chỉ nhận đường dẫn repo này đã khai: tham số tới từ trình duyệt, và một
  // đường dẫn tuỳ ý sẽ biến ô chọn clone thành cách đọc bất kỳ repo nào trên máy.
  const dir = workPath && repo.workPaths.includes(workPath) ? workPath : repo.workPaths[0]
  if (!dir)
    return { ok: false, message: 'Repo này chưa khai clone làm việc — vào Cấu hình điền đường dẫn.', ...none }
  try {
    return {
      ok: true,
      message: '',
      branches: await listWorkBranches(dir),
      dirty: await countDirty(dir),
      head: await currentBranch(dir),
    }
  } catch (err) {
    return { ok: false, message: gitSays(err), ...none }
  }
}

/**
 * Chụp lại những link "dưới máy", chốt hai đầu mút cho từng cái.
 *
 * Cùng lý do với ảnh chụp của chính hồ sơ: giữa lúc bấm và lúc tới lượt có
 * hàng đợi. Nếu vế kia chụp lúc chạy thì hai bên lệch nhau về thời gian, mà
 * cả việc link là để đối chiếu hai bên ở **cùng một thời điểm**.
 *
 * Link không phải dưới máy (PR, cặp nhánh) đi qua đây nguyên vẹn —
 * `prepareLinks` tự lấy chúng từ origin lúc chạy.
 */
async function snapshotLinks(links: PrLink[]): Promise<{ links?: PrLink[]; message?: string }> {
  const out: PrLink[] = []
  for (const l of links) {
    if (!l.workPath) {
      out.push(l)
      continue
    }
    const repo = getRepo(l.repoId)
    if (!repo) return { message: 'Một repo liên kết đã bị xoá khỏi Cấu hình.' }
    if (!repo.workPaths.includes(l.workPath))
      return { message: `Clone "${l.workPath}" không còn trong Cấu hình của ${repo.name}.` }
    const snap = await snapshotLocal(l.workPath)
    if (!snap.sha) return { message: `${repo.name}: ${snap.why}` }
    if (snap.sha === snap.base)
      return {
        message: `${repo.name} không có thay đổi nào chưa commit — bỏ liên kết đó ra, hoặc liên kết PR của nó.`,
      }
    out.push({ ...l, headRef: snap.sha, baseRef: snap.base, title: `${repo.name} · ${snap.label}` })
  }
  return { links: out }
}

/**
 * Xếp hàng một lượt tự review.
 *
 * Soi **thay đổi trước → sau**, không so với nhánh nền: vòng 1 là HEAD → phần
 * đang gõ dở, vòng sau là lần sửa trước → lần sửa này. Nhánh nền kéo cả lịch
 * sử nhánh vào mỗi lượt, và phần bạn vừa sửa chìm trong đó.
 *
 * Cả hai đầu mút chốt **ở đây**, không phải lúc chạy: giữa lúc bấm và lúc tới
 * lượt có hàng đợi, và bạn có thể đã gõ tiếp. Review phải soi đúng thứ bạn
 * nhìn thấy lúc bấm, nếu không thì finding trỏ vào những dòng đã đổi.
 *
 * Với việc chưa commit, cái chốt được là một commit lơ lửng do `git stash
 * create` dựng — xem {@link snapshotUncommitted}. Nó không đụng cây làm việc,
 * không đụng stash list, và `git gc` tự dọn.
 */
export async function queueSelfAction(input: {
  repoId: string
  /** Clone làm việc đã chọn. Phải là một trong những cái repo đã khai. */
  workPath: string
  title: string
  note: string
  docs?: DocFile[]
  /** Vế kia của một thay đổi hai repo — xem {@link snapshotLinks}. */
  links?: PrLink[]
  /** Trang Confluence để đối chiếu code với tài liệu. */
  sources?: unknown
  /** Ticket Jira đọc làm yêu cầu — y như review PR. */
  jira?: JiraContext
}): Promise<Result & { itemId?: number }> {
  const blocked = await ready()
  if (blocked) return blocked
  const docs = await validDocs(input.docs ?? [])
  if (!docs) return { ok: false, message: 'Tài liệu đính kèm không hợp lệ — tải lên lại.' }
  const repo = getRepo(input.repoId)
  if (!repo) return { ok: false, message: 'Không thấy repo.' }
  const dir = repo.workPaths.includes(input.workPath) ? input.workPath : repo.workPaths[0]
  if (!dir) return { ok: false, message: 'Repo này chưa khai clone làm việc.' }

  const snap = await snapshotLocal(dir)
  if (!snap.sha) return { ok: false, message: snap.why }
  // Cây sạch thì hai đầu mút trùng nhau và lượt soi rỗng. Nói thẳng ở đây,
  // chứ chạy một lượt rỗng rồi trả về "không thấy gì" thì đọc thành "code
  // sạch" — một câu trả lời sai về đúng thứ người dùng muốn biết.
  if (snap.sha === snap.base)
    return {
      ok: false,
      message:
        'Chưa có thay đổi nào để soi — cây làm việc đang sạch. Sửa code rồi bấm lại, hoặc dùng “Nhánh” nếu muốn soi cả nhánh.',
    }
  const head = snap.sha
  const label = snap.label

  const linked = await snapshotLinks(input.links ?? [])
  if (!linked.links) return { ok: false, message: linked.message! }

  // Chỉ giữ địa chỉ trang, không giữ nội dung: mỗi vòng đọc lại bản mới nhất.
  const sources = input.sources ? await resolveSources(input.sources) : []
  if (typeof sources === 'string') return { ok: false, message: sources }

  const itemId = createItem({
    kind: 'self',
    repoId: input.repoId,
    workPath: dir,
    title: input.title.trim() || label,
    prNumber: null,
    // Một sha, không phải tên nhánh: đây là mốc "trước" đã chốt, và tên nhánh
    // thì lúc chạy có thể đã trỏ chỗ khác.
    baseRef: snap.base,
    // Tên nhánh vẫn phải ghim riêng: `detectJiraKeys` tìm mã ticket ở đó, mà
    // hai trường kia giờ đều là sha.
    headBranch: snap.branch,
    headRef: head,
    author: '',
    url: '',
    note: input.note.trim(),
    links: linked.links,
    sources,
    jira: cleanJira(input.jira),
  })
  queueRound(itemId, docs)
  ensureTicker()
  void tick()
  revalidatePath('/m/code-review')
  return { ok: true, message: 'Đã xếp hàng.', itemId }
}

/**
 * The documents a PR's next round inherits: whatever the last round had./**
 * The documents a PR's next round inherits: whatever the last round had.
 * Attached once, they follow the PR until someone uploads a newer version.
 */
function carriedDocs(itemId: number): DocFile[] {
  const last = lastRound(itemId)
  try {
    return last?.docs ? (JSON.parse(last.docs) as DocFile[]) : []
  } catch {
    return []
  }
}

/** Pasted tickets, as keys Jira could know — anything else in the input is dropped. */
function cleanJira(input: JiraContext | undefined): JiraContext {
  if (!input) return { ...NO_JIRA }
  const keys = parseJiraKeys((Array.isArray(input.keys) ? input.keys : []).map(String).join(' ').toUpperCase()).slice(0, 10)
  return { keys, auto: input.auto !== false }
}

/** Pages already on the item stay; newly pasted ones are added (a page pasted again takes its new choices). */
function mergeSources(old: ConfluenceRef[], added: ConfluenceRef[]): ConfluenceRef[] {
  return [...old.filter((o) => !added.some((a) => a.pageId === o.pageId)), ...added]
}

/**
 * "Review tiếp" / "Chạy lại". A new doc version for a doc item goes through
 * the docs route instead; here the documents are either newly attached (PR)
 * or carried over from the last round.
 */
export async function reReviewAction(itemId: number, note?: string, newDocs?: DocFile[]): Promise<Result> {
  const blocked = await ready()
  if (blocked) return blocked
  const docs = newDocs?.length ? await validDocs(newDocs) : null
  if (newDocs?.length && !docs) return { ok: false, message: 'Tài liệu đính kèm không hợp lệ — tải lên lại.' }
  const item = getItem(itemId)
  if (!item) return { ok: false, message: 'Không thấy hồ sơ.' }
  if (hasLiveRound(itemId)) return { ok: false, message: 'Hồ sơ này đang có vòng review chưa xong.' }
  if (note !== undefined) patchItem(itemId, { note: note.trim() })

  // Tự review: chụp lại **bây giờ**, không dùng lại ảnh của vòng trước.
  //
  // Vòng sau sinh ra để xem bạn đã sửa thế nào, nên nó phải soi trạng thái
  // hiện tại. Dùng lại `headRef` cũ thì hai vòng soi đúng một commit, và câu
  // trả lời cho "đã sửa chưa" luôn là "chưa".
  if (item.kind === 'self') {
    const repo = item.repoId ? getRepo(item.repoId) : undefined
    const dir = repo?.workPaths.includes(item.workPath) ? item.workPath : ''
    if (!dir) return { ok: false, message: 'Clone làm việc của hồ sơ này không còn trong Cấu hình.' }
    const snap = await snapshotLocal(dir)
    if (!snap.sha) return { ok: false, message: snap.why }
    // Cả tên nhánh: giữa hai vòng bạn có thể đã checkout sang nhánh khác, và
    // mã ticket tự nhận phải theo nhánh đang soi chứ không phải nhánh cũ.
    patchItem(itemId, { headRef: snap.sha, headBranch: snap.branch })
    // Vế kia chụp lại cùng lúc, nếu không thì vòng sau đối chiếu code iOS mới
    // với SDK của vòng trước — và chỗ lệch nó báo là chỗ bạn vừa sửa xong.
    if (item.links.some((l) => l.workPath)) {
      const relinked = await snapshotLinks(item.links)
      if (!relinked.links) return { ok: false, message: relinked.message! }
      setItemLinks(itemId, relinked.links)
    }
  }

  queueRound(itemId, docs ?? carriedDocs(itemId))
  ensureTicker()
  void tick()
  revalidatePath('/m/code-review')
  return { ok: true, message: 'Đã xếp hàng vòng mới.' }
}

export async function cancelRoundAction(roundId: number): Promise<Result> {
  if (!enabled()) return OFF
  const res = await cancelRound(roundId)
  void tick()
  return res
}

/* ── reading ────────────────────────────────────────────────────────────── */

export async function dashboardAction(archived = false): Promise<ItemSummary[]> {
  if (!enabled()) return []
  ensureTicker()
  await tick()
  return listItems(archived ? 'archived' : 'open')
}

export type { Updates } from '@/lib/modules/code-review/updates-cache'

/**
 * New commits and new replies on the tracked PRs. Reads only: one call for
 * the open PRs and two for recent comments, per repo.
 */
export async function checkUpdatesAction(): Promise<Updates> {
  const out: Updates = { commits: {}, replies: {} }
  if (!enabled()) return out
  const prev = previousUpdates()
  const items = listItems('open').filter((i) => i.kind === 'pr' && i.prNumber && i.latest)
  const byRepo = new Map<string, typeof items>()
  for (const i of items) byRepo.set(i.repoId, [...(byRepo.get(i.repoId) ?? []), i])
  await Promise.all(
    [...byRepo].map(async ([repoId, list]) => {
      const repo = getRepo(repoId)
      if (!repo || !forgeOf(repo)) return
      const viewer = await viewerLogin(repo).catch(() => '')
      try {
        const pulls = await listOpenPulls(repo)
        for (const i of list) {
          const p = pulls.find((x) => x.number === i.prNumber)
          if (p && i.latest!.headSha && p.headSha !== i.latest!.headSha) out.commits[i.id] = p.headSha
        }
        // Not among the open PRs: maybe merged — then archived by itself (one read per PR, at most every 10 minutes).
        const { archiveIfMerged } = await import('@/lib/modules/code-review/auto-archive')
        for (const i of list.filter((x) => !pulls.some((p) => p.number === x.prNumber)))
          if (await archiveIfMerged(i.id)) (out.archived ??= []).push(i.id)
      } catch {
        // GitHub did not answer this time: keep what the last check knew rather than move rows.
        for (const i of list) if (prev.commits[i.id] && prev.commits[i.id] !== i.latest!.headSha) out.commits[i.id] = prev.commits[i.id]
      }
      if (!viewer) return
      // Never opened → count from the first review; after that, from the last read.
      const since = (i: (typeof list)[number]) => i.seenAt ?? i.latest!.createdAt
      const oldest = Math.min(...list.map(since))
      try {
        const replies = await repliesSince(repo, new Date(oldest * 1000).toISOString(), viewer)
        for (const i of list) {
          const after = new Date(since(i) * 1000).toISOString()
          const n = (replies.get(i.prNumber!) ?? []).filter((at) => at > after).length
          if (n) out.replies[i.id] = n
        }
      } catch {
        for (const i of list) if (prev.replies[i.id]) out.replies[i.id] = prev.replies[i.id]
      }
    }),
  )
  rememberUpdates(out)
  return out
}

/* ── GitHub: posting and discussing ─────────────────────────────────────── */

/** The PR an item is about, or why it cannot talk to GitHub. */
function prContext(itemId: number): { repo: RepoPreset; number: number; item: NonNullable<ReturnType<typeof getItem>> } | string {
  const item = getItem(itemId)
  if (!item) return 'Không thấy hồ sơ.'
  if (item.kind !== 'pr' || !item.prNumber) return 'Hồ sơ này không gắn với một PR / MR.'
  const repo = getRepo(item.repoId)
  if (!repo || !forgeOf(repo)) return noForgeMessage(repo)
  return { repo, number: item.prNumber, item }
}

/**
 * The server-side half of "no permission → Copy only": every write re-checks
 * the token, so a stale page that still shows a send button cannot send.
 */
async function denyWrite(ctx: { repo: RepoPreset; number: number }): Promise<Result | null> {
  const access = await checkAccess(ctx.repo, ctx.number)
  return access.write ? null : { ok: false, message: access.reason }
}

export async function githubAccessAction(itemId: number, force = false): Promise<GithubAccess> {
  if (!enabled()) return { read: false, write: false, reason: 'Module đang tắt.' }
  const ctx = prContext(itemId)
  if (typeof ctx === 'string') return { read: false, write: false, reason: ctx }
  return checkAccess(ctx.repo, ctx.number, force)
}

const failure = (err: unknown): Result => ({
  ok: false,
  message: err instanceof ForbiddenAction || err instanceof GithubError || err instanceof GitlabError || err instanceof ConfluenceError ? err.message : `Lỗi: ${(err as Error).message}`,
})

const locationLine = (f: FindingView) => `**\`${where(f)}\`**`

/**
 * Posts one finding on its own. Inside the diff it becomes an inline comment
 * on its line; outside it, a conversation comment that names the place.
 */
/**
 * Diff hunks of the round's PR, read from the local clone — the ground truth
 * for which lines GitHub will accept a comment on. Best-effort: without them
 * nothing is posted inline.
 */
async function roundRanges(itemId: number, baseSha: string, headSha: string) {
  const item = getItem(itemId)
  const repo = item?.repoId ? getRepo(item.repoId) : undefined
  if (!repo || !baseSha || !headSha) return null
  return diffRanges(repo.localPath, baseSha, headSha).catch(() => null)
}

/** GitHub refusing to place a comment on a line — the case worth retrying as a conversation comment. */
const unplaceable = (err: unknown) =>
  err instanceof GithubError && /could not be resolved|part of the diff|pull_request_review_thread/i.test(err.message)

export async function postFindingAction(findingId: number): Promise<Result & { url?: string }> {
  if (!enabled()) return OFF
  const f = getFinding(findingId)
  if (!f) return { ok: false, message: 'Không thấy finding.' }
  const round = getRound(f.roundId)
  const ctx = round ? prContext(round.itemId) : 'Không thấy vòng review.'
  if (typeof ctx === 'string') return { ok: false, message: ctx }
  // Sent to a PR the review has since moved off: it may go to this one.
  if (postedHere(f, ctx.number)) return { ok: false, message: 'Finding này đã được gửi.' }
  const denied = await denyWrite(ctx)
  if (denied) return denied
  const asConversation = () => postIssueComment(ctx.repo, ctx.number, `${f.file ? `${locationLine(f)}\n\n` : ''}${f.body}`)
  try {
    // Re-anchored on the real diff now, not trusted from when it was stored: a
    // range running past its hunk is trimmed to fit, so GitHub can resolve it.
    const ranges = f.file && f.line ? await roundRanges(round!.itemId, round!.baseSha, round!.headSha) : null
    const anchor = f.file ? anchorInDiff(ranges?.get(f.file), f.line, f.endLine) : null
    if (anchor && round!.headSha) {
      try {
        const posted = await postInlineComment(ctx.repo, ctx.number, round!.headSha, { path: f.file, ...anchor, body: f.body })
        patchFinding(findingId, { ghCommentId: posted.id, ghUrl: posted.url })
        const trimmed = (anchor.startLine ?? anchor.line) !== f.line || anchor.line !== (f.endLine && f.endLine > f.line! ? f.endLine : f.line)
        return {
          ok: true,
          message: trimmed
            ? `Đã gửi lên PR (gắn vào dòng ${anchor.startLine ? `${anchor.startLine}–` : ''}${anchor.line} — phần nằm trong diff).`
            : 'Đã gửi lên PR.',
          url: posted.url,
        }
      } catch (err) {
        if (!unplaceable(err)) throw err
        // e.g. the PR was force-pushed past this round's commit.
        const posted = await asConversation()
        patchFinding(findingId, { ghCommentId: null, ghUrl: posted.url })
        return { ok: true, message: 'GitHub không gắn được vào dòng code — đã gửi thành comment chung (có ghi file:dòng).', url: posted.url }
      }
    }
    const posted = await asConversation()
    patchFinding(findingId, { ghCommentId: null, ghUrl: posted.url })
    return {
      ok: true,
      message: f.file && f.line ? 'Dòng này không nằm trong diff — đã gửi thành comment chung (có ghi file:dòng).' : 'Đã gửi lên PR.',
      url: posted.url,
    }
  } catch (err) {
    return failure(err)
  }
}

/**
 * The whole review in one submission: summary, verdict, and every chosen
 * finding — inline where GitHub allows, listed in the body where it does not.
 */
export async function submitReviewAction(input: {
  roundId: number
  findingIds: number[]
  body: string
  event: ReviewEvent
}): Promise<Result & { url?: string }> {
  if (!enabled()) return OFF
  const round = getRound(input.roundId)
  if (!round || round.state !== 'done') return { ok: false, message: 'Vòng review này chưa xong.' }
  const ctx = prContext(round.itemId)
  if (typeof ctx === 'string') return { ok: false, message: ctx }
  const denied = await denyWrite(ctx)
  if (denied) return denied
  const chosen = listFindings(round.id).filter((f) => input.findingIds.includes(f.id) && !postedHere(f, ctx.number))
  const ranges = await roundRanges(round.itemId, round.baseSha, round.headSha)
  const anchors = new Map(chosen.map((f) => [f.id, f.file ? anchorInDiff(ranges?.get(f.file), f.line, f.endLine) : null]))
  const inline = chosen.filter((f) => anchors.get(f.id))
  const rest = chosen.filter((f) => !inline.includes(f))
  const body = [
    input.body.trim(),
    rest.length
      ? rest.map((f, i) => `${rest.length > 1 ? `${i + 1}. ` : ''}${f.file ? `${locationLine(f)} ` : ''}**${f.title}**\n${f.body.trim().replace(/^/gm, rest.length > 1 ? '   ' : '')}`).join('\n\n')
      : '',
  ]
    .filter(Boolean)
    .join('\n\n---\n\n')
  if (!body && !inline.length) return { ok: false, message: 'Không có gì để gửi.' }
  try {
    const res = await submitReview(ctx.repo, ctx.number, {
      commitId: round.headSha,
      body,
      event: input.event,
      comments: inline.map((f) => ({ path: f.file, ...anchors.get(f.id)!, body: f.body })),
    })
    inline.forEach((f, i) => patchFinding(f.id, { ghCommentId: res.comments[i]?.id || null, ghUrl: res.comments[i]?.url || res.url }))
    for (const f of rest) patchFinding(f.id, { ghUrl: res.url })
    return { ok: true, message: `Đã gửi review: ${inline.length} comment trên dòng code${rest.length ? ` + ${rest.length} điểm trong nội dung` : ''}.`, url: res.url }
  } catch (err) {
    return failure(err)
  }
}

export async function discussionAction(itemId: number): Promise<Result & { discussion?: Discussion }> {
  if (!enabled()) return OFF
  const ctx = prContext(itemId)
  if (typeof ctx === 'string') return { ok: false, message: ctx }
  try {
    const discussion = await getDiscussion(ctx.repo, ctx.number)
    markSeen(itemId)
    forgetReplies(itemId)
    return { ok: true, message: '', discussion }
  } catch (err) {
    return failure(err)
  }
}

export async function replyAction(itemId: number, commentId: number, body: string): Promise<Result> {
  if (!enabled()) return OFF
  if (!body.trim()) return { ok: false, message: 'Nội dung trống.' }
  const ctx = prContext(itemId)
  if (typeof ctx === 'string') return { ok: false, message: ctx }
  const denied = await denyWrite(ctx)
  if (denied) return denied
  try {
    await replyToComment(ctx.repo, ctx.number, commentId, body.trim())
    return { ok: true, message: 'Đã trả lời.' }
  } catch (err) {
    return failure(err)
  }
}

export async function commentAction(itemId: number, body: string): Promise<Result> {
  if (!enabled()) return OFF
  if (!body.trim()) return { ok: false, message: 'Nội dung trống.' }
  const ctx = prContext(itemId)
  if (typeof ctx === 'string') return { ok: false, message: ctx }
  const denied = await denyWrite(ctx)
  if (denied) return denied
  try {
    await postIssueComment(ctx.repo, ctx.number, body.trim())
    return { ok: true, message: 'Đã comment.' }
  } catch (err) {
    return failure(err)
  }
}

export async function resolveThreadAction(itemId: number, threadId: string, resolved: boolean): Promise<Result> {
  if (!enabled()) return OFF
  const ctx = prContext(itemId)
  if (typeof ctx === 'string') return { ok: false, message: ctx }
  const denied = await denyWrite(ctx)
  if (denied) return denied
  try {
    await setThreadResolved(ctx.repo, threadId, resolved)
    return { ok: true, message: resolved ? 'Đã resolve.' : 'Đã mở lại thread.' }
  } catch (err) {
    return failure(err)
  }
}

export interface ItemDetail {
  rounds: RoundView[]
  findings: Record<number, FindingView[]>
  log: LogLine[]
  logRoundId: number | null
}

export async function itemDetailAction(itemId: number, logRoundId?: number): Promise<ItemDetail> {
  if (!enabled()) return { rounds: [], findings: {}, log: [], logRoundId: null }
  ensureTicker()
  await tick()
  const rounds = listRounds(itemId)
  const findings: Record<number, FindingView[]> = {}
  for (const r of rounds) if (r.state === 'done') findings[r.id] = listFindings(r.id)
  const target = logRoundId ?? rounds.at(-1)?.id ?? null
  return { rounds, findings, log: target ? await viewLog(target) : [], logRoundId: target }
}

/* ── editing results ────────────────────────────────────────────────────── */

export async function patchFindingAction(
  id: number,
  patch: { body?: string; status?: FindingStatus },
): Promise<Result> {
  if (!enabled()) return OFF
  patchFinding(id, patch)
  return { ok: true, message: '' }
}

/* ── "Thay đổi code": the round's diff, and comments written on it ─────── */

/** Beyond this the tab shows the first files only — a PR this big is not read line by line. */
const MAX_DIFF = 6 * 1024 * 1024

export interface RoundDiff extends Result {
  files: DiffFile[]
  from: string
  to: string
  truncated: boolean
  /** A later round: files the member changed since the round before (marked in the full view). */
  since: string[]
}

/**
 * The code a round looked at, from the local clone: the whole PR
 * (merge-base…head), or for a later round only what changed since the round
 * before it.
 *
 * `isCode`, không phải `kind === 'pr'`: câu hỏi ở đây là "vòng này có diff để
 * đọc không", và tự review thì có — ảnh chụp lúc bấm so với mốc trước, cả hai
 * đã được kéo về chính `repo.localPath` thành `refs/review/self-<vòng>-…`, nên
 * đoạn dưới không phải đổi một dòng nào. Hỏi sai câu thì tab "Thay đổi code"
 * của tự review mở ra chỉ có một dòng đỏ "Không thấy vòng review".
 */
/** What changed in code between the last reviewed head and the PR's head now. */
export interface CommitDrift {
  /** Round whose head is no longer among the PR's commits. */
  round: number
  from: string
  to: string
  /** Files that differ; empty = same code (history rewritten, nothing new). */
  files: string[]
  /** Why it could not be compared, when it could not. */
  error: string
}

/**
 * The PR's commits as GitHub has them now, for the "Commit" tab — read only.
 * Which round covered which commit is worked out on the page from the rounds'
 * head shas, so commits pushed after the last round stand out.
 *
 * When the last finished round's head is gone from the list (squash /
 * rebase / force-push), the PR head is fetched into the module's own ref and
 * diffed against it locally, to tell "same code, new history" from real
 * changes nobody has reviewed.
 */
export async function commitsAction(itemId: number): Promise<Result & { commits: CommitRow[]; drift: CommitDrift | null }> {
  const none = (message: string) => ({ ok: false, message, commits: [], drift: null })
  if (!enabled()) return none(OFF.message)
  const item = getItem(itemId)
  if (!item || item.kind !== 'pr') return none('Không thấy hồ sơ PR.')
  const repo = getRepo(item.repoId)
  if (!repo || !forgeOf(repo)) return none(noForgeMessage(repo))
  let commits: CommitRow[]
  try {
    commits = item.prNumber
      ? await listPullCommits(repo, item.prNumber)
      : await compareCommits(repo, item.baseRef, item.headRef)
  } catch (err) {
    return none((err as Error).message)
  }

  let drift: CommitDrift | null = null
  const last = listRounds(itemId).filter((r) => r.state === 'done' && r.headSha).at(-1)
  const head = commits.at(-1)?.sha
  if (last && head && !commits.some((c) => c.sha === last.headSha)) {
    drift = { round: last.round, from: last.headSha, to: head, files: [], error: '' }
    try {
      await withRepoLock(repo.localPath, async () => {
        if (item.prNumber) await fetchPull(repo.localPath, item.prNumber, item.baseRef, '', forgeOf(repo))
        else await fetchAll(repo.localPath)
      })
      if (!(await commitExists(repo.localPath, last.headSha))) drift.error = 'Clone không còn commit của vòng trước.'
      else if (!(await commitExists(repo.localPath, head))) drift.error = 'Chưa lấy được head mới của PR về clone.'
      else drift.files = await changedPaths(repo.localPath, last.headSha, head)
    } catch (err) {
      drift.error = gitSays(err)
    }
  }
  return { ok: true, message: '', commits, drift }
}

export async function roundDiffAction(roundId: number, scope: 'all' | 'since'): Promise<RoundDiff> {
  const none = (message: string): RoundDiff => ({ ok: false, message, files: [], from: '', to: '', truncated: false, since: [] })
  if (!enabled()) return none(OFF.message)
  const round = getRound(roundId)
  const item = round ? getItem(round.itemId) : null
  if (!round || !item || !isCode(item.kind)) return none('Không thấy vòng review.')
  const repo = item.repoId ? getRepo(item.repoId) : undefined
  if (!repo) return none('Repo của hồ sơ này đã bị xoá khỏi Cấu hình.')
  const from = scope === 'since' && round.prevHeadSha ? round.prevHeadSha : round.baseSha
  const to = round.headSha
  if (!from || !to) return none('Vòng này chưa có commit để so sánh.')
  try {
    if (!(await commitExists(repo.localPath, from)) || !(await commitExists(repo.localPath, to))) {
      return none('Clone không còn commit của vòng này (PR bị force-push, hoặc clone review đã bị xoá dựng lại) — chạy "Review tiếp" để lấy bản mới.')
    }
    let text = await diffText(repo.localPath, from, to)
    const truncated = text.length > MAX_DIFF
    if (truncated) text = text.slice(0, text.lastIndexOf('\ndiff --git ', MAX_DIFF))
    const since = round.prevHeadSha && (await commitExists(repo.localPath, round.prevHeadSha)) ? await changedPaths(repo.localPath, round.prevHeadSha, to) : []
    return { ok: true, message: '', files: parseDiff(text), from, to, truncated, since }
  } catch (err) {
    return none(`Không đọc được diff: ${gitSays(err)}`)
  }
}

/**
 * The reviewer's own comment on lines of the diff, kept as a finding of the
 * round: it shows with Claude's, can be discussed with Claude, and is posted
 * only by the same explicit "Gửi lên PR" as any other.
 *
 * `isCode` ở đây cũng vậy — câu hỏi là "có diff để neo comment vào không".
 * Việc gửi lên GitHub là câu hỏi khác, và nó đã được hỏi riêng ở
 * {@link postFindingAction} qua {@link prContext}: tự review không có PR nào
 * để gửi, nên nút gửi tự biến mất, còn comment thì vẫn viết và vẫn lưu được.
 */
export async function addOwnFindingAction(input: {
  roundId: number
  file: string
  line: number
  endLine?: number | null
  severity: Severity
  title?: string
  body: string
}): Promise<Result & { id?: number }> {
  if (!enabled()) return OFF
  const round = getRound(input.roundId)
  const item = round ? getItem(round.itemId) : null
  if (!round || !item || !isCode(item.kind)) return { ok: false, message: 'Không thấy vòng review.' }
  if (round.state !== 'done') return { ok: false, message: 'Chỉ thêm comment được vào vòng review đã xong.' }
  const body = input.body.trim()
  if (!body) return { ok: false, message: 'Comment trống.' }
  if (!input.file || !Number.isInteger(input.line) || input.line < 1) return { ok: false, message: 'Chưa chọn dòng code.' }
  const repo = item.repoId ? getRepo(item.repoId) : undefined
  const ranges = repo && round.baseSha && round.headSha ? await diffRanges(repo.localPath, round.baseSha, round.headSha).catch(() => null) : null
  const title = (input.title ?? '').trim() || body.split('\n')[0].replace(/[*_`#>]/g, '').trim().slice(0, 90)
  const rows = await buildFreshRows(
    round,
    'pr',
    repo,
    [
      {
        file: input.file,
        line: input.line,
        end_line: input.endLine && input.endLine > input.line ? input.endLine : undefined,
        severity: SEVERITIES.includes(input.severity) ? input.severity : 'minor',
        category: OWN_CATEGORY,
        title,
        comment: body,
      },
    ],
    ranges,
    20_000 + listFindings(round.id).length,
  )
  insertFindings(rows)
  const mine = listFindings(round.id).filter((f) => f.category === OWN_CATEGORY && f.file === rows[0].file && f.line === rows[0].line)
  return { ok: true, message: 'Đã lưu comment — bấm "Gửi lên PR" trên comment khi muốn đăng.', id: mine.at(-1)?.id }
}

export async function updateSummaryAction(roundId: number, summary: string): Promise<Result> {
  if (!enabled()) return OFF
  if (!getRound(roundId)) return { ok: false, message: 'Không thấy vòng review.' }
  updateRoundSummary(roundId, summary)
  return { ok: true, message: '' }
}

export async function archiveItemAction(itemId: number, archived: boolean): Promise<Result> {
  if (!enabled()) return OFF
  patchItem(itemId, { status: archived ? 'archived' : 'open' })
  revalidatePath('/m/code-review')
  return { ok: true, message: archived ? 'Đã lưu trữ.' : 'Đã mở lại.' }
}

export async function deleteItemAction(itemId: number): Promise<Result> {
  if (!enabled()) return OFF
  if (hasLiveRound(itemId)) return { ok: false, message: 'Huỷ vòng đang chạy trước khi xoá.' }
  deleteItem(itemId)
  revalidatePath('/m/code-review')
  return { ok: true, message: 'Đã xoá.' }
}

/* ── config ─────────────────────────────────────────────────────────────── */

export async function saveReposAction(repos: RepoPreset[]): Promise<Result> {
  if (!enabled()) return OFF
  const clean: RepoPreset[] = []
  for (const r of repos) {
    const name = r.name.trim()
    const localPath = r.localPath.trim().replace(/\/+$/, '')
    if (!name && !localPath) continue
    if (!name) return { ok: false, message: 'Repo nào cũng cần tên.' }
    if (!localPath.startsWith('/')) return { ok: false, message: `${name}: đường dẫn clone phải là đường dẫn tuyệt đối.` }
    if (!(await isRepo(localPath))) return { ok: false, message: `${name}: ${localPath} không phải một git repo.` }
    // Clone làm việc là tuỳ chọn — không khai thì repo này chỉ review PR và
    // nhánh đã push. Khai rồi thì kiểm ngay, vì cái giá của một đường dẫn sai
    // là một lần review chết giữa chừng chứ không phải một dòng đỏ ở đây.
    const workPaths: string[] = []
    for (const raw of r.workPaths) {
      const w = raw.trim().replace(/\/+$/, '')
      if (!w) continue
      if (!w.startsWith('/'))
        return { ok: false, message: `${name}: đường dẫn clone làm việc phải là đường dẫn tuyệt đối — "${w}".` }
      if (!(await isRepo(w))) return { ok: false, message: `${name}: ${w} không phải một git repo.` }
      if (w === localPath)
        return {
          ok: false,
          message: `${name}: clone làm việc phải khác clone review — app dựng worktree trong clone review, và làm thế ngay trong repo bạn đang gõ là chuyện khác hẳn.`,
        }
      if (!workPaths.includes(w)) workPaths.push(w)
    }
    const githubRepo = r.githubRepo
      .trim()
      .replace(/^https?:\/\/github\.com\//, '')
      .replace(/\.git$/, '')
      .replace(/\/+$/, '')
    if (githubRepo && !/^[\w.-]+\/[\w.-]+$/.test(githubRepo))
      return { ok: false, message: `${name}: GitHub repo phải có dạng owner/name.` }
    // Repo đối chiếu: phải là một repo đã lưu khác repo này, có nhánh.
    const refs: RepoPreset['refs'] = []
    for (const ref of r.refs ?? []) {
      const branch = ref.branch.trim()
      if (!ref.repoId && !branch) continue
      if (!ref.repoId || ref.repoId === r.id || !repos.some((x) => x.id === ref.repoId))
        return { ok: false, message: `${name}: chọn repo đối chiếu là một repo khác đã lưu.` }
      if (!branch) return { ok: false, message: `${name}: repo đối chiếu cần tên nhánh, vd ctalk/develop.` }
      if (!refs.some((x) => x.repoId === ref.repoId)) refs.push({ repoId: ref.repoId, branch })
    }
    const gitlabProject = (r.gitlabProject ?? '')
      .trim()
      .replace(/^https?:\/\/[^/]+\//, '')
      .replace(/\.git$/, '')
      .replace(/\/-\/.*$/, '')
      .replace(/\/+$/, '')
    if (gitlabProject && !/^[\w.-]+(\/[\w.-]+)+$/.test(gitlabProject)) return { ok: false, message: `${name}: GitLab project phải có dạng group/name (có thể nhiều cấp group).` }
    if (r.forge === 'gitlab' && !gitlabProject) return { ok: false, message: `${name}: chọn GitLab thì điền GitLab project (group/name).` }
    clean.push({ id: r.id || crypto.randomUUID(), name, localPath, workPaths, githubRepo, ...(r.forge === 'gitlab' ? { forge: 'gitlab' as const } : {}), ...(gitlabProject ? { gitlabProject } : {}), rules: r.rules, refs })
  }
  setRepos(clean)
  revalidatePath('/m/code-review')
  return { ok: true, message: 'Đã lưu repo.' }
}

export async function saveRunnerAction(input: {
  concurrency: number
  claudeBin: string
  model: string
  effort: string
  globalRules: string
  commentLang: string
  copilotLang: string
}): Promise<Result & { claude?: ClaudeCheck }> {
  if (!enabled()) return OFF
  setRunnerConfig(input)
  const claude = await checkClaude(true)
  revalidatePath('/m/code-review')
  return { ok: true, message: 'Đã lưu.', claude }
}

/* ── chat with Claude about a round ─────────────────────────────────────── */

export async function chatAction(roundId: number): Promise<ChatMessage[]> {
  if (!enabled()) return []
  ensureTicker()
  await tick()
  return listChat(roundId)
}

export async function sendChatAction(roundId: number, text: string, findingId = 0): Promise<Result> {
  if (!enabled()) return OFF
  ensureTicker()
  return sendChat(roundId, text, findingId)
}

/** Self review: the markdown the agent fixing the code filled in. */
export async function fixerReplyAction(roundId: number, md: string, only: number[]): Promise<Result> {
  if (!enabled()) return OFF
  ensureTicker()
  return sendFixerReply(roundId, md, only)
}

/** Every proposal still waiting in these turns, applied one by one. */
export async function applyManyAction(messageIds: number[]): Promise<Result> {
  if (!enabled()) return OFF
  let done = 0
  const errors: string[] = []
  for (const id of messageIds) {
    const r = await applyChanges(id)
    if (r.ok) done++
    else errors.push(r.message)
  }
  return { ok: done > 0, message: `Đã áp dụng ${done} đề xuất${errors.length ? ` · ${errors.length} lỗi: ${errors[0]}` : ''}.` }
}

export async function checkCopilotAction(roundId: number): Promise<Result> {
  if (!enabled()) return OFF
  ensureTicker()
  return checkCopilot(roundId)
}

export async function cancelChatAction(messageId: number): Promise<Result> {
  if (!enabled()) return OFF
  await cancelChat(messageId)
  return { ok: true, message: 'Đã huỷ.' }
}

export async function applyChatAction(messageId: number): Promise<Result> {
  if (!enabled()) return OFF
  return applyChanges(messageId)
}

/* ── linked PRs (SDK ↔ iOS) ─────────────────────────────────────────────── */

/** Keeps only well-formed links to configured repos, never the item itself. */
function cleanLinks(links: unknown, self?: { repoId: string; prNumber: number | null; headRef: string }): PrLink[] | string {
  if (!Array.isArray(links)) return 'Liên kết không hợp lệ.'
  const out: PrLink[] = []
  for (const l of links as PrLink[]) {
    const repo = getRepo(String(l?.repoId ?? ''))
    if (!repo) return 'Repo của PR liên kết không có trong Cấu hình.'
    const prNumber = Number.isInteger(l.prNumber) && l.prNumber! > 0 ? l.prNumber : null
    const headRef = String(l.headRef ?? '').trim()
    const baseRef = String(l.baseRef ?? '').trim()
    if (!headRef || !baseRef) return 'PR liên kết cần nhánh nguồn và nhánh đích.'
    if (self && self.repoId === repo.id && (prNumber ? prNumber === self.prNumber : headRef === self.headRef)) continue
    if (out.some((o) => o.repoId === repo.id && (prNumber ? o.prNumber === prNumber : o.headRef === headRef))) continue
    out.push({ repoId: repo.id, prNumber, headRef, baseRef, title: String(l.title ?? '').slice(0, 300), url: String(l.url ?? '') })
  }
  return out.slice(0, 5)
}

/**
 * Sets an item's linked PRs. Where a linked PR is itself tracked here, the
 * link is added on its side too — a pair is a pair from both ends.
 */
export async function setLinksAction(itemId: number, links: PrLink[]): Promise<Result> {
  if (!enabled()) return OFF
  const item = getItem(itemId)
  // `isCode`, không phải `kind === 'pr'`: tự review cũng nối được với vế kia
  // của một thay đổi hai repo. Chỉ hồ sơ tài liệu là không có khái niệm này.
  if (!item || !isCode(item.kind)) return { ok: false, message: 'Chỉ review code mới liên kết được.' }
  const clean = cleanLinks(links, item)
  if (typeof clean === 'string') return { ok: false, message: clean }
  setItemLinks(itemId, clean)

  const selfLink: PrLink = {
    repoId: item.repoId,
    prNumber: item.prNumber,
    headRef: item.headRef,
    baseRef: item.baseRef,
    title: item.title,
    url: item.url,
  }
  let mirrored = 0
  for (const l of clean) {
    const other = l.prNumber ? findPrItem(l.repoId, l.prNumber) : null
    if (!other || other.links.some((x) => x.repoId === item.repoId && x.prNumber === item.prNumber && x.headRef === item.headRef)) continue
    setItemLinks(other.id, [...other.links, selfLink])
    mirrored++
  }
  revalidatePath('/m/code-review')
  return {
    ok: true,
    message: clean.length
      ? `Đã liên kết ${clean.length} PR${mirrored ? ` (và liên kết ngược ở ${mirrored} hồ sơ)` : ''} — áp dụng từ vòng review tiếp theo.`
      : 'Đã bỏ liên kết.',
  }
}

/* ── how comments address the author ───────────────────────────────────── */

/**
 * Sets how this PR's comments speak to its author, and — unless told not to —
 * remembers it for the author's next PRs too.
 */
export async function setAddresseeAction(itemId: number, input: Addressee, remember = true): Promise<Result> {
  if (!enabled()) return OFF
  const item = getItem(itemId)
  if (!item) return { ok: false, message: 'Không thấy hồ sơ.' }
  const handle = cleanHandle(input.handle)
  if (!validHandle(handle)) return { ok: false, message: 'Username GitHub không hợp lệ.' }
  if (!HONORIFICS.includes(input.honorific)) return { ok: false, message: 'Chọn Em / Anh / Chị.' }
  const a: Addressee = { handle, honorific: input.honorific }
  setItemAddressee(itemId, a)
  if (remember && item.author) rememberPerson(item.author, a)
  revalidatePath(`/m/code-review/${itemId}`)
  return { ok: true, message: `Đã lưu — comment sẽ gọi "${addressOf(a)}".` }
}

/* ── document templates ─────────────────────────────────────────────────── */

export async function saveTemplatesAction(list: DocTemplate[]): Promise<Result> {
  if (!enabled()) return OFF
  const clean: DocTemplate[] = []
  for (const t of list) {
    const name = String(t.name ?? '').trim()
    if (!name) {
      if (!t.files?.length && !t.note?.trim()) continue
      return { ok: false, message: 'Mẫu nào cũng cần tên.' }
    }
    const files = await validDocs(t.files ?? [])
    if (!files) return { ok: false, message: `${name}: file mẫu không hợp lệ — tải lên lại.` }
    if (!files.length && !String(t.note ?? '').trim()) return { ok: false, message: `${name}: cần ít nhất một file mẫu hoặc checklist.` }
    clean.push({
      id: t.id || crypto.randomUUID(),
      name,
      note: String(t.note ?? ''),
      files,
      repoIds: (t.repoIds ?? []).filter((id) => getRepo(id)),
    })
  }
  setTemplates(clean)
  revalidatePath('/m/code-review')
  return { ok: true, message: 'Đã lưu mẫu tài liệu.' }
}

export async function setTemplateAction(itemId: number, templateId: string): Promise<Result> {
  if (!enabled()) return OFF
  const item = getItem(itemId)
  if (!item || item.kind !== 'doc') return { ok: false, message: 'Chỉ hồ sơ tài liệu mới gắn mẫu.' }
  if (templateId && !getTemplate(templateId)) return { ok: false, message: 'Không thấy mẫu này.' }
  setItemTemplate(itemId, templateId)
  revalidatePath(`/m/code-review/${itemId}`)
  return { ok: true, message: templateId ? 'Đã gắn mẫu — áp dụng từ vòng review tiếp theo.' : 'Đã bỏ mẫu.' }
}

/**
 * A later round's follow-up on a finding that is already on GitHub. An inline
 * comment gets a reply in its own thread; a conversation comment (no thread to
 * reply in) gets a new comment that quotes and links the original.
 */
export async function followUpAction(findingId: number, body: string): Promise<Result & { url?: string }> {
  if (!enabled()) return OFF
  const text = body.trim()
  if (!text) return { ok: false, message: 'Nội dung trống.' }
  const f = getFinding(findingId)
  if (!f?.ghUrl) return { ok: false, message: 'Finding này chưa từng được gửi lên PR — dùng "Gửi lên PR".' }
  const round = getRound(f.roundId)
  const ctx = round ? prContext(round.itemId) : 'Không thấy vòng review.'
  if (typeof ctx === 'string') return { ok: false, message: ctx }
  if (!postedHere(f, ctx.number)) return { ok: false, message: `Comment này nằm ở PR cũ #${ghPrNumber(f.ghUrl)} — dùng "Gửi lên PR" để gửi lại lên PR #${ctx.number}.` }
  const denied = await denyWrite(ctx)
  if (denied) return denied
  try {
    const posted = f.ghCommentId
      ? await replyToComment(ctx.repo, ctx.number, f.ghCommentId, text)
      : await postIssueComment(ctx.repo, ctx.number, `> **${f.title}** — [comment trước](${f.ghUrl})\n\n${text}`)
    patchFinding(findingId, { followReply: text, followSentUrl: posted.url })
    return { ok: true, message: f.ghCommentId ? 'Đã trả lời trong thread.' : 'Đã comment tiếp (trích comment cũ).', url: posted.url }
  } catch (err) {
    return failure(err)
  }
}

/* ── Confluence (doc reviews) ───────────────────────────────────────────── */

/**
 * Doc findings go back onto the Confluence page they are about — inline on
 * the quoted text where it is still there, as a page comment otherwise. Same
 * rules as GitHub: one explicit click (two, to confirm), the server re-checks
 * the permission, and only the comment endpoints exist (guard.ts). The comment
 * id and link are kept in gh_comment_id / gh_url, with comment_kind set.
 */
export async function confluenceAccessAction(itemId: number, force = false): Promise<ConfluenceAccess> {
  if (!enabled()) return { read: false, write: false, reason: 'Module đang tắt.' }
  const item = getItem(itemId)
  const pageId = item?.sources[0]?.pageId
  if (!item || item.kind !== 'doc' || !pageId) return { read: false, write: false, reason: 'Hồ sơ này không có trang Confluence.' }
  return checkConfluenceAccess(pageId, force)
}

/** The finding, and the Confluence page of its round it may be posted to. */
function pageTarget(findingId: number, pageId?: string) {
  const f = getFinding(findingId)
  if (!f) return 'Không thấy finding.'
  const row = getRound(f.roundId)
  const item = row ? getItem(row.itemId) : null
  if (!row || !item || item.kind !== 'doc') return 'Finding này không thuộc hồ sơ tài liệu.'
  const pages = confluencePages(toRound(row).docs)
  // Only a page this round actually read — never an id from the browser alone.
  const page = pages.find((p) => p.source.pageId === (pageId || f.docRef))
  if (!page) return pages.length ? 'Chọn trang Confluence để gửi comment.' : 'Vòng này không đọc trang Confluence nào.'
  return { f, page }
}

async function postOne(findingId: number, pageId?: string): Promise<Result & { url?: string }> {
  const t = pageTarget(findingId, pageId)
  if (typeof t === 'string') return { ok: false, message: t }
  const { f, page } = t
  if (f.ghUrl) return { ok: false, message: 'Finding này đã được gửi.' }
  const access = await checkConfluenceAccess(page.source.pageId)
  if (!access.write) return { ok: false, message: access.reason }
  try {
    const c = await postPageComment({ pageId: page.source.pageId, pageUrl: page.source.url, body: f.body, quote: f.quote })
    patchFinding(findingId, { ghCommentId: c.id, ghUrl: c.url, commentKind: c.kind, docRef: page.source.pageId })
    return {
      ok: true,
      message: c.anchored ? `Đã comment vào đoạn được chọn trên "${page.name}".` : `Đã gửi thành comment cuối trang "${page.name}"${f.quote ? ' (đoạn trích không còn khớp — có trích kèm)' : ''}.`,
      url: c.url,
    }
  } catch (err) {
    return failure(err)
  }
}

export async function postConfluenceAction(findingId: number, pageId?: string): Promise<Result & { url?: string }> {
  if (!enabled()) return OFF
  return postOne(findingId, pageId)
}

/** The findings the reviewer kept, each as its own comment — one after another, stopping at the first refusal of access. */
export async function postAllConfluenceAction(roundId: number, findingIds: number[]): Promise<Result & { sent: number }> {
  if (!enabled()) return { ...OFF, sent: 0 }
  const round = getRound(roundId)
  if (!round || round.state !== 'done') return { ok: false, message: 'Vòng review này chưa xong.', sent: 0 }
  const mine = new Set(listFindings(roundId).map((f) => f.id))
  let sent = 0
  const problems: string[] = []
  for (const id of findingIds) {
    if (!mine.has(id)) continue
    const r = await postOne(id)
    if (r.ok) sent++
    else {
      problems.push(`#${id}: ${r.message}`)
      if (/quyền|401|403|token/i.test(r.message)) break
    }
  }
  return {
    ok: problems.length === 0,
    sent,
    message: `Đã gửi ${sent} comment lên Confluence.${problems.length ? ` Không gửi được ${problems.length}: ${problems.slice(0, 3).join(' · ')}` : ''}`,
  }
}

/** A reply under a finding already on Confluence, in its thread. */
export async function confluenceReplyAction(findingId: number, body: string): Promise<Result & { url?: string }> {
  if (!enabled()) return OFF
  const text = body.trim()
  if (!text) return { ok: false, message: 'Nội dung trống.' }
  const f = getFinding(findingId)
  if (!f?.ghCommentId || !f.commentKind) return { ok: false, message: 'Finding này chưa được gửi lên Confluence.' }
  const t = pageTarget(findingId, f.docRef)
  const pageId = typeof t === 'string' ? f.docRef : t.page.source.pageId
  const pageUrl = typeof t === 'string' ? f.ghUrl : t.page.source.url
  if (pageId) {
    const access = await checkConfluenceAccess(pageId)
    if (!access.write) return { ok: false, message: access.reason }
  }
  try {
    const c = await replyToPageComment({ kind: f.commentKind, parentId: f.ghCommentId, body: text, pageUrl })
    patchFinding(findingId, { followSentUrl: c.url })
    return { ok: true, message: 'Đã trả lời trong thread trên Confluence.', url: c.url }
  } catch (err) {
    return failure(err)
  }
}

/** A pasted Confluence link: its title and its subpages, so each can get its own role and template. */
export async function confluencePreviewAction(
  url: string,
): Promise<Result & { pageId?: string; title?: string; url?: string; subpages?: SubpageInfo[] }> {
  if (!enabled()) return OFF
  try {
    return { ok: true, message: '', ...(await previewLink(url)) }
  } catch (err) {
    return failure(err)
  }
}

/** The pasted Confluence pages of a review (the documents of a doc review, context for a PR) — used from the next round on. */
export async function setSourcesAction(itemId: number, input: unknown): Promise<Result> {
  if (!enabled()) return OFF
  const item = getItem(itemId)
  if (!item) return { ok: false, message: 'Không thấy hồ sơ.' }
  const sources = await resolveSources(input)
  if (typeof sources === 'string') return { ok: false, message: sources }
  for (const s of sources) if (s.templateId && !getTemplate(s.templateId)) return { ok: false, message: 'Mẫu tài liệu không còn trong Cấu hình.' }
  setItemSources(itemId, sources)
  revalidatePath('/m/code-review')
  return { ok: true, message: sources.length ? `Đã lưu ${sources.length} link Confluence — áp dụng từ vòng tiếp theo.` : 'Đã bỏ hết link Confluence.' }
}

/**
 * The code a doc review is checked against: the first repo is where Claude
 * runs, the others are read beside it (stored as links with no base).
 */
export async function setDocReposAction(
  itemId: number,
  repos: Array<{ repoId: string; ref: string; workPath?: string }>,
): Promise<Result> {
  if (!enabled()) return OFF
  const item = getItem(itemId)
  if (!item || item.kind !== 'doc') return { ok: false, message: 'Không thấy hồ sơ tài liệu.' }
  const picked = pickDocRepos(repos)
  if (typeof picked === 'string') return { ok: false, message: picked }
  patchItem(itemId, {
    repoId: picked[0]?.repoId ?? '',
    headRef: picked[0]?.ref ?? '',
    workPath: picked[0]?.workPath ?? '',
  })
  setItemLinks(
    itemId,
    picked.slice(1).map((p) => ({
      repoId: p.repoId,
      prNumber: null,
      baseRef: '',
      headRef: p.ref,
      title: p.ref,
      url: '',
      ...(p.workPath ? { workPath: p.workPath } : {}),
    })),
  )
  revalidatePath('/m/code-review')
  return { ok: true, message: picked.length ? `Đối chiếu với ${picked.length} repo — áp dụng từ vòng tiếp theo.` : 'Không đối chiếu code nữa.' }
}

/** Pasted ticket keys / links, read now: each one's title and status, and the Confluence pages it links to. */
export async function jiraPreviewAction(keys: string[]): Promise<Result & { tickets: TicketPreview[] }> {
  if (!enabled()) return { ...OFF, tickets: [] }
  try {
    return { ok: true, message: '', tickets: await previewTickets(cleanJira({ keys, auto: false }).keys) }
  } catch (err) {
    return { ...failure(err), tickets: [] }
  }
}

/** The Jira tickets a PR review reads — used from the next round on. */
export async function setJiraAction(itemId: number, input: JiraContext): Promise<Result> {
  if (!enabled()) return OFF
  const item = getItem(itemId)
  if (!item || !isCode(item.kind)) return { ok: false, message: 'Chỉ review code mới đọc ticket.' }
  const jira = cleanJira(input)
  setItemJira(itemId, jira)
  revalidatePath('/m/code-review')
  return {
    ok: true,
    message: `${jira.keys.length ? `Đã lưu ${jira.keys.length} ticket` : 'Không có ticket dán tay'}${jira.auto ? ' · tự nhận ticket theo tên nhánh / tiêu đề' : ''} — áp dụng từ vòng tiếp theo.`,
  }
}

/* ── lessons: misses other reviewers caught, fed to later reviews ──────── */

export interface LessonRow {
  id: number
  repoId: string
  text: string
  sourceUrl: string
  sourceTitle: string
  itemId: number | null
}

export async function listLessonsAction(repoId?: string): Promise<Result & { lessons: LessonRow[] }> {
  if (!enabled()) return { ...OFF, lessons: [] }
  return { ok: true, message: '', lessons: listLessons(repoId) }
}

/** Saving from the same source comment again rewrites that lesson. */
export async function saveLessonAction(input: {
  repoId: string
  text: string
  sourceUrl?: string
  sourceTitle?: string
  itemId?: number | null
}): Promise<Result & { id?: number }> {
  if (!enabled()) return OFF
  if (!getRepo(input.repoId)) return { ok: false, message: 'Không thấy repo.' }
  if (!input.text.trim()) return { ok: false, message: 'Bài học đang trống.' }
  const id = saveLesson(input)
  return { ok: true, message: 'Đã lưu bài học — các lần review sau của repo này sẽ tự kiểm tra kiểu lỗi đó.', id }
}

export async function updateLessonAction(id: number, text: string): Promise<Result> {
  if (!enabled()) return OFF
  if (!text.trim()) return { ok: false, message: 'Bài học đang trống.' }
  updateLesson(id, text)
  return { ok: true, message: 'Đã sửa.' }
}

export async function deleteLessonAction(id: number): Promise<Result> {
  if (!enabled()) return OFF
  deleteLesson(id)
  return { ok: true, message: 'Đã xoá.' }
}

/* ── PR description: points settled on an earlier PR ────────────────────── */

export interface CarryCandidate {
  number: number
  title: string
  baseRef: string
  /** Why it is suggested: shared ticket, same author, moved from. */
  why: string
}

/** Earlier PRs of the same repo this one likely carries forward, best first. */
export async function carryoverCandidatesAction(itemId: number): Promise<CarryCandidate[]> {
  if (!enabled()) return []
  const item = getItem(itemId)
  if (!item || item.kind !== 'pr') return []
  const keys = detectJiraKeys({ branch: item.headRef, title: item.title })
  const all = [...listItems('open'), ...listItems('archived')].filter((i) => i.kind === 'pr' && i.repoId === item.repoId && i.prNumber && i.prNumber !== item.prNumber)
  const scored = all.map((i) => {
    const shared = detectJiraKeys({ branch: i.headRef, title: i.title }).filter((k) => keys.includes(k))
    const why = [shared.length ? `cùng ticket ${shared.join(', ')}` : '', i.author && i.author === item.author ? 'cùng tác giả' : ''].filter(Boolean)
    return { c: { number: i.prNumber!, title: i.title, baseRef: i.baseRef, why: why.join(' · ') }, s: shared.length * 2 + (i.author === item.author ? 1 : 0) }
  })
  const moved = item.movedFrom.map((m) => ({ c: { number: m.prNumber, title: '', baseRef: '', why: 'hồ sơ này chuyển từ PR đó' }, s: 10 }))
  return [...moved, ...scored]
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .filter((x, k, all) => all.findIndex((y) => y.c.number === x.c.number) === k)
    .slice(0, 8)
    .map((x) => x.c)
}

/**
 * Read-only: the earlier PR's answered or resolved review threads, plus the
 * findings dismissed in its review here, as a markdown section to paste into
 * this PR's description. Nothing is written to GitHub.
 */
export async function carryoverAction(itemId: number, prevNumber: number, lang: 'vi' | 'en' = 'vi'): Promise<CarryResult> {
  if (!enabled()) return { ok: false, message: 'Module đang tắt.' }
  const ctx = prContext(itemId)
  if (typeof ctx === 'string') return { ok: false, message: ctx }
  if (prevNumber === ctx.number) return { ok: false, message: 'Chọn PR trước đó, không phải chính PR này.' }
  return buildCarryover(ctx.repo, ctx.item.repoId, prevNumber, ctx.item.baseRef, ctx.item, lang)
}

export type CarryResult = Result & { markdown?: string; count?: number; prevTitle?: string; prevHead?: string }

/**
 * The same, before the new PR exists — Copilot reviews a PR the moment it is
 * opened, so the description has to be there from the start.
 */
export async function carryoverForAction(input: { repoId: string; prevNumber: number; base: string; lang?: 'vi' | 'en' }): Promise<CarryResult> {
  if (!enabled()) return { ok: false, message: 'Module đang tắt.' }
  const repo = getRepo(input.repoId)
  if (!repo || !forgeOf(repo)) return { ok: false, message: noForgeMessage(repo) }
  if (!input.base.trim()) return { ok: false, message: 'Điền nhánh đích (vd develop).' }
  return buildCarryover(repo, repo.id, input.prevNumber, input.base.trim(), null, input.lang)
}

/** Tracked PRs of a repo, newest first — the earlier PR to carry from is usually among them. */
export async function carryoverRepoCandidatesAction(repoId: string): Promise<CarryCandidate[]> {
  if (!enabled()) return []
  return [...listItems('open'), ...listItems('archived')]
    .filter((i) => i.kind === 'pr' && i.repoId === repoId && i.prNumber)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    // A PR can have two items (one archived): list it once.
    .filter((i, k, all) => all.findIndex((x) => x.prNumber === i.prNumber) === k)
    .slice(0, 10)
    .map((i) => ({ number: i.prNumber!, title: i.title, baseRef: i.baseRef, why: '' }))
}

async function buildCarryover(repo: RepoPreset, repoId: string, prevNumber: number, base: string, current: ItemView | null, lang: 'vi' | 'en' = 'vi'): Promise<CarryResult> {
  if (!Number.isInteger(prevNumber) || prevNumber <= 0) return { ok: false, message: 'Số PR không hợp lệ.' }
  if (forgeOf(repo) !== 'github') return { ok: false, message: 'Mang điểm đã chốt từ PR trước: chỉ có với repo GitHub.' }
  try {
    // The review of that PR here: what was weighed and left as it is.
    const prevItem = findPrItem(repoId, prevNumber) ?? (current?.movedFrom.some((m) => m.prNumber === prevNumber) ? current : null)
    const found = await settledOf(repo.githubRepo, prevNumber, prevItem?.id ?? null)
    // Only points in the files this PR changes: Copilot comments on its diff alone.
    const head = current ? (current.kind === 'pr' ? current.headRef : current.headBranch) : ''
    const files = head ? await compareFiles(repo.githubRepo, base, head).catch(() => null) : null
    const prev = trimCarried([found], files)[0]!
    if (!prev.points.length && !prev.dismissed.length) {
      return {
        ok: false,
        message: found.points.length || found.dismissed.length
          ? `PR #${prevNumber} có điểm đã chốt, nhưng không điểm nào nằm trong file mà diff của PR này đổi.`
          : `PR #${prevNumber} không có thread nào đã trả lời / resolve, cũng không có finding bỏ qua.`,
      }
    }
    const markdown = carryoverMarkdown({ base, prs: [prev], lang })
    return { ok: true, message: '', markdown, count: prev.points.length + prev.dismissed.length, prevTitle: prev.title, prevHead: prev.head }
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) }
  }
}

/* ── Settled points of this branch, at a glance ──────────────────────────── */

export interface SettledLine {
  /** Who raised it: Copilot, a reviewer (@login) or this app's review. */
  who: string
  what: string
  /** How it was settled; '' when it was dismissed without a rebuttal. */
  decision: string
  url: string
}

/**
 * What the reviews of this item's branch settled — dismissed findings with
 * their rebuttal, Copilot comments answered and left — in short lines for the
 * reviewer to see, plus the markdown the PR description gets (same as the
 * Git & PR page suggests). `null` when nothing is settled yet.
 */
export async function settledSummaryAction(itemId: number): Promise<{ lines: SettledLine[]; markdown: string } | null> {
  if (!enabled()) return null
  const item = getItem(itemId)
  if (!item || !isCode(item.kind)) return null
  const own = settledOfBranch(item.repoId, [item.kind === 'pr' ? item.headRef : item.headBranch])
  if (!own) return null
  const lines: SettledLine[] = [
    ...own.points.map((p) => ({ who: p.raisedBy, what: gist(p.raised, 120), decision: gist(p.decision, 180), url: p.url })),
    ...own.dismissed.map((d) => ({ who: 'Review', what: d.title, decision: '', url: '' })),
  ]
  return { lines, markdown: carryoverMarkdown({ base: item.baseRef, prs: [own] }) }
}

/* ── PR composer: title, description and checks by the team's PR rules ──── */

export interface ComposedPr {
  title: string
  body: string
  plan: PrPlan
  size: PrSize | null
  keys: string[]
  /** Earlier PRs this one carries (promotions), for "Đã review ở PR trước". */
  carried: number[]
  template: string
  commits: number
  /** Predicted from the local clone; null when it could not be checked. */
  conflicts: { files: string[]; maybe: string[] } | null
  /** What the rules say to do about it, when there is a conflict. */
  resolve: ResolveAdvice | null
}

/**
 * Read-only: the commits of head over base (GitHub), the tickets they name
 * (Jira), the diff size and the repo's PR template (the local clone), turned
 * into the title, description and checks the PR rules ask for. Creates nothing.
 */
export async function composePrAction(input: { repoId: string; head: string; base: string; oldPr?: string; conflictFiles?: string[]; lang?: 'vi' | 'en' }): Promise<Result & { pr?: ComposedPr }> {
  const r = await composePr(input)
  if (!r.pr) return { ok: r.ok, message: r.message }
  const { more: _more, ...pr } = r.pr
  void _more
  return { ok: true, message: '', pr }
}

/** What composing read, kept for Claude to write from. */
interface ComposeMore {
  repoPath: string
  commits: { title: string; body: string }[]
  tickets: { key: string; summary: string; url: string }[]
  files: { path: string; added: number; removed: number }[]
}

async function composePr(input: { repoId: string; head: string; base: string; oldPr?: string; conflictFiles?: string[]; lang?: 'vi' | 'en' }): Promise<Result & { pr?: ComposedPr & { more: ComposeMore } }> {
  if (!enabled()) return { ok: false, message: 'Module đang tắt.' }
  const repo = getRepo(input.repoId)
  if (!repo || !forgeOf(repo)) return { ok: false, message: noForgeMessage(repo) }
  const head = input.head.trim()
  const base = input.base.trim()
  if (!head || !base) return { ok: false, message: 'Điền nhánh nguồn và nhánh đích.' }
  if (head === base) return { ok: false, message: 'Nhánh nguồn và nhánh đích trùng nhau.' }
  const plan = planPr(head, base)
  try {
    const commits = await compareCommits(repo, base, head)
    if (!commits.length) return { ok: false, message: `"${head}" không có commit nào mới so với "${base}".` }
    const titles = commits.map((c) => c.title)
    const own = commits.filter((c) => !/^Merge (pull request|branch|remote-tracking)/.test(c.title))
    const carried = plan.kind === 'env' ? mergedPrNumbers(titles) : []
    // Spec ids look like keys too (US-10, APP-3): keep what Jira knows, or shares a project with what it knows.
    const found = taskKeys(head, ...commits.map((c) => `${c.title}\n${c.body}`)).slice(0, plan.kind === 'env' ? 30 : 8)
    const previews = await previewTickets(found.slice(0, 10))
    const projects = new Set([...taskKeys(head), ...previews.filter((p) => p.ok).map((p) => p.key)].map((k) => k.split('-')[0]))
    const keys = found.filter((k) => previews.find((p) => p.key === k)?.ok || (!previews.some((p) => p.key === k) && projects.has(k.split('-')[0])) || taskKeys(head).includes(k))
    const tickets = keys.map((k) => {
      const p = previews.find((x) => x.key === k)
      return { key: k, summary: p?.summary ?? '', url: p?.url ?? `${getSetting(SETTING_KEYS.jiraBaseUrl)?.replace(/\/+$/, '') ?? ''}/browse/${k}` }
    })
    // Titles of the PRs a promotion carries; best effort, a few at most.
    const carriedRows = await Promise.all(
      carried.slice(0, 15).map(async (n) => {
        try {
          const p = await getPull(repo, n)
          return { number: n, title: p.title, url: p.url }
        } catch {
          return { number: n, title: '', url: reviewUrl(webRepo(repo), n) }
        }
      }),
    )
    // Size and template from the local clone; skipped (not failed) if the branches are not there yet.
    let size: PrSize | null = null
    let template = ''
    let paths: string[] = []
    let files: { path: string; added: number; removed: number }[] = []
    let conflicts: { files: string[]; maybe: string[] } | null = null
    if (repo.localPath && (await isRepo(repo.localPath))) {
      try {
        const stat = await numstat(repo.localPath, `origin/${base}`, `origin/${head}`)
        size = sizeOf(stat)
        files = stat
        conflicts = await predictConflicts(repo.localPath, `origin/${base}`, `origin/${head}`).catch(() => null)
        // The size limits are for work PRs; a promotion carries everyone's merged work.
        if (plan.kind === 'env') size = { ...size, level: 'Không áp dụng', note: 'Giới hạn kích thước chỉ áp cho PR làm việc.' }
        paths = stat.map((f) => f.path)
      } catch {}
      for (const f of ['.github/PULL_REQUEST_TEMPLATE.md', '.github/pull_request_template.md', 'PULL_REQUEST_TEMPLATE.md', 'docs/PULL_REQUEST_TEMPLATE.md']) {
        template = (await fileAt(repo.localPath, `origin/${base}`, f)).trim()
        if (template) break
      }
    }
    const first = tickets.find((t) => t.summary)
    const text =
      plan.kind === 'env'
        ? carriedRows.length === 1 && carriedRows[0].title
          ? carriedRows[0].title.replace(/^(\[[^\]]+\]\s*)+/, '')
          : `Đưa ${keys.length || carriedRows.length || own.length} ${keys.length ? 'task' : carriedRows.length ? 'PR' : 'commit'} lên ${base}`
        : first?.summary || subjectText(own[0]?.title ?? commits[0].title)
    const title = prTitle(plan, text, plan.keyRequired || keys.length ? keys.slice(0, 3) : [])
    const uiTouched = paths.some((p) => /(Screens|Views?|UI)\//.test(p) || /View\.swift$/.test(p))
    const changes = [...new Set(own.map((c) => subjectText(c.title)))].slice(0, 20)
    const body = prBody({ plan, tickets, changes, size, carried: carriedRows, uiTouched, oldPr: input.oldPr?.trim() ?? '', conflictFiles: input.conflictFiles?.slice(0, 50), lang: input.lang })
    if (plan.keyRequired && !keys.length) plan.warnings.push('PR này bắt buộc có mã task trong tiêu đề, nhưng không thấy mã nào trong tên nhánh / commit.')
    const missingRef = plan.kind === 'work' && own.filter((c) => !/\bRef:\s*[A-Z]/.test(c.body)).length
    if (missingRef) plan.warnings.push(`${missingRef} commit thiếu dòng "Ref: <MÃ-TASK>" — bắt buộc với fix bug / improve có mã task.`)
    const longFirst = plan.kind === 'env' ? 0 : own.filter((c) => c.title.length > 72 || /\.$/.test(c.title)).length
    if (longFirst) plan.warnings.push(`${longFirst} commit có dòng đầu dài quá 72 ký tự hoặc có dấu chấm cuối.`)
    const resolve = conflicts?.files.length ? resolveAdvice(head, base, keys) : null
    if (conflicts?.files.length) plan.warnings.unshift(`Có thể conflict với ${base} ở ${conflicts.files.length} file — xem gợi ý nhánh resolve.`)
    const more: ComposeMore = { repoPath: repo.localPath, commits: own.map((c) => ({ title: c.title, body: c.body })), tickets, files }
    return { ok: true, message: '', pr: { title, body, plan, size, keys, carried, template, commits: commits.length, conflicts, resolve, more } }
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) }
  }
}

/**
 * Claude writes the title and description from the branch's commits and diff,
 * on the rules' skeleton. Reads only; the reviewer edits the result and opens
 * the PR on GitHub themselves.
 */
export async function writePrAction(input: { repoId: string; head: string; base: string; oldPr?: string; conflictFiles?: string[]; lang: PrLang }): Promise<Result & { title?: string; body?: string; cost?: number }> {
  if (!enabled()) return { ok: false, message: 'Module đang tắt.' }
  const r = await composePr(input)
  if (!r.pr) return { ok: false, message: r.message }
  const { more, plan } = r.pr
  if (!more.repoPath || !(await isRepo(more.repoPath))) return { ok: false, message: 'Repo chưa có clone local trong Cấu hình — Claude cần diff để viết.' }
  let diff = ''
  try {
    const mb = await mergeBase(more.repoPath, `origin/${input.base}`, `origin/${input.head}`)
    const full = await diffText(more.repoPath, mb, `origin/${input.head}`)
    // Same files the size rule leaves out: lock files, project file, assets, generated code.
    diff = full
      .split(/^(?=diff --git )/m)
      .filter((block) => {
        const m = block.match(/^diff --git a\/(.+?) b\//)
        return !m || countsForSize(m[1])
      })
      .join('')
  } catch (e) {
    return { ok: false, message: `Không đọc được diff (${gitSays(e)}) — bấm git fetch ở form review nhánh rồi thử lại.` }
  }
  const w = await writePr({
    head: input.head.trim(),
    base: input.base.trim(),
    plan,
    draftTitle: r.pr.title,
    skeleton: r.pr.body,
    tickets: more.tickets,
    commits: more.commits,
    files: more.files,
    diff,
    lang: input.lang === 'en' ? 'en' : 'vi',
  })
  if (!w.ok) return { ok: false, message: w.message }
  return { ok: true, message: '', title: w.title, body: w.body, cost: w.cost }
}
