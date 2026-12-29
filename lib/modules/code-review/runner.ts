import 'server-only'

import { isPaused } from '@/lib/pause'

import { LESSONS_IN_PROMPT, listLessons } from './lessons'

import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'

import { reapChats } from './chat'
import { confluenceHost, pageCommentReplies, fetchPages } from './confluence'
import { parsePageUrl } from './confluence-md'
import { fetchTickets } from './jira'
import { withAccount } from './accounts'
import { checkClaude } from './claude'
import { getRepo, getReviewConfig, isQuotaError, markAccountExhausted, runAccount, resolveAddressee, templatesForDocs } from './config'
import {
  addWorktree,
  commitExists,
  diffRanges,
  diffStat,
  fetchAll,
  fetchFromWork,
  fetchPull,
  gitSays,
  isAncestor,
  mergeBase,
  removeWorktree,
  revParse,
  snippetAt,
  withRepoLock,
} from './git'
import { type RawFinding, buildFreshRows } from './findings'
import { forgeOf } from '../forge'
import { getDiscussion, getPull, listPullComments, viewerLogin } from '../forge/review'
import type { RepoPreset } from './model'
import { childReviews } from './settled'
import { cleanupLinks, linkDirs, prepareLinks } from './links'
import { type DocFile, type FindingStatus, confluencePages, type FindingView, type RoundLink, type TestSuggestion, anchorInDiff, findingChain, ghPrNumber, isCode, isFetched, postedHere, referenceLinks, ticketPlan } from './model'
import { ALLOWED_TOOLS, DISALLOWED_TOOLS, ISOLATION_FLAGS, reviewEnv } from './guard'
import { CODE_SCHEMA, DOC_SCHEMA, type ThreadTalk, codePrompt, docPrompt } from './prompts'
import { type LogLine, bootTime, lastResult, parseLog, pidAlive, readLog, strayLines } from './proc'

export type { LogLine }
import {
  type RoundRow,
  findLinkedItem,
  finishRound,
  getItem,
  getRound,
  hasLiveRound,
  insertFindings,
  lastDoneRound,
  debateMessages,
  listItemFindings,
  openFindings,
  patchItem,
  roundsIn,
  toRound,
  transitionRound,
  updateRound,
} from './store'


/**
 * The review queue.
 *
 * A round is `queued` → `preparing` (fetch, worktree, prompt — in this server)
 * → `running` (a detached `claude -p` under supervise.mjs) → `done` / `failed`
 * / `cancelled` / `lost`. At most `concurrency` rounds are preparing or running
 * at once; the rest wait their turn.
 *
 * Nothing holds the child process. Like sdk-release, state is reconstructed on
 * each tick from the pid, the boot time, a status file and the log — so a dev
 * server restart mid-review loses nothing but the tick that was in flight.
 * Unlike sdk-release there is no one-at-a-time index: parallel is the point.
 */

export const LOG_DIR = path.join(process.cwd(), 'data', 'code-review', 'logs')
const SUPERVISOR = path.join(process.cwd(), 'lib/modules/code-review/supervise.mjs')

/* ── ticking ────────────────────────────────────────────────────────────── */

const g = globalThis as unknown as {
  __crTimer?: ReturnType<typeof setInterval>
  __crTimerOwner?: symbol
  __crTicking?: boolean
  /** Rounds this server process is preparing right now. */
  __crPreparing?: Set<number>
  /** Rounds this server process is storing the result of right now. */
  __crFinalizing?: Set<number>
}
const preparing = (g.__crPreparing ??= new Set())
const finalizing = (g.__crFinalizing ??= new Set())
const OWNER = Symbol('code-review-ticker')

/**
 * Keeps the queue moving while nobody has the page open.
 *
 * Called from the page and every action. A hot reload re-evaluates this file
 * and mints a new `OWNER`, so the interval is swapped for one running the new
 * code instead of the old closure ticking forever.
 */
export function ensureTicker() {
  if (g.__crTimerOwner === OWNER && g.__crTimer) return
  if (g.__crTimer) clearInterval(g.__crTimer)
  g.__crTimerOwner = OWNER
  g.__crTimer = setInterval(() => void tick(), 4000)
  g.__crTimer.unref?.()
}

export async function tick(): Promise<void> {
  if (g.__crTicking) return
  g.__crTicking = true
  try {
    await reap()
    await reapChats()
    startQueued()
  } catch (err) {
    console.error('[code-review] tick', err)
  } finally {
    g.__crTicking = false
  }
}

async function reap() {
  // A round left in `preparing` by a server that has since restarted will
  // never finish preparing — nobody is doing it. Put it back in line.
  // More than one server process can share this database (a dev server and a
  // `next start`, or a script). A round claimed by another process is not
  // this one's to touch — only one that has sat claimed for far too long,
  // which means its process died mid-way.
  const now = Math.floor(Date.now() / 1000)
  for (const r of roundsIn(['preparing'])) {
    if (!preparing.has(r.id) && (r.startedAt ?? 0) < now - 600) transitionRound(r.id, ['preparing'], 'queued')
  }
  for (const r of roundsIn(['finalizing'])) {
    if (!finalizing.has(r.id) && (r.endedAt ?? 0) < now - 180) transitionRound(r.id, ['finalizing'], 'running')
  }

  const running = roundsIn(['running'])
  if (!running.length) return
  const boot = await bootTime()
  for (const r of running) {
    if (boot && r.bootAt && (r.startedAt ?? 0) < boot) {
      await endRound(r, 'lost', 'Máy đã khởi động lại trong lúc review — chạy lại vòng này.')
      continue
    }
    if (pidAlive(r.pid)) continue
    // Claim the right to store the result. Without this, two processes that
    // both notice the same finished run each insert its findings.
    if (!transitionRound(r.id, ['running'], 'finalizing', { endedAt: now })) continue
    finalizing.add(r.id)
    try {
      await finalize(r)
    } finally {
      finalizing.delete(r.id)
    }
  }
}

function startQueued() {
  // Paused (the machine is about to sleep / shut down): queued rounds wait for «Chạy lại».
  if (isPaused()) return
  const { concurrency } = getReviewConfig()
  const busy = roundsIn(['preparing', 'running']).length
  let free = concurrency - busy
  if (free <= 0) return
  for (const r of roundsIn(['queued'])) {
    if (free <= 0) break
    if (!transitionRound(r.id, ['queued'], 'preparing', { startedAt: Math.floor(Date.now() / 1000) })) continue
    free -= 1
    preparing.add(r.id)
    void prepareAndSpawn(r.id).finally(() => preparing.delete(r.id))
  }
}

/* ── starting ───────────────────────────────────────────────────────────── */

async function prepareAndSpawn(roundId: number) {
  const round = getRound(roundId)
  if (!round) return
  const fail = (message: string) => finishRound(roundId, 'failed', { message })

  const claude = await checkClaude()
  if (!claude.ok) return fail(claude.problem)

  const item = getItem(round.itemId)
  if (!item) return fail('Không thấy hồ sơ review.')
  const cfg = getReviewConfig()
  const repo = item.repoId ? getRepo(item.repoId) : undefined
  if (item.repoId && !repo) return fail('Repo của hồ sơ này đã bị xoá khỏi Cấu hình.')
  if (isCode(item.kind) && !repo) return fail('Review code cần một repo.')

  const prev = lastDoneRound(item.id)
  const previous = prev && prev.id !== roundId ? openFindings(prev.id) : []

  let workdir = ''
  let baseSha = ''
  let headSha = ''
  let prompt = ''
  let schema: object = CODE_SCHEMA
  const addDirs: string[] = []
  let links: RoundLink[] = []

  try {
    if (item.kind === 'self') {
      const r = repo!
      // Đọc từ hồ sơ, không phải từ cấu hình hiện tại: một repo khai nhiều
      // clone, và vòng sau phải soi lại đúng cái vòng trước đã soi. Vẫn đối
      // chiếu với cấu hình — một clone đã bị gỡ khỏi Cấu hình thì không còn là
      // chỗ app được phép đọc.
      const work = item.workPath
      if (!work) return fail('Hồ sơ này không ghi clone làm việc nào.')
      if (!r.workPaths.includes(work))
        return fail(`Clone "${work}" không còn trong Cấu hình của repo ${r.name}.`)

      // `headRef` của self review là ref hay sha đã chốt lúc xếp hàng. Chốt ở
      // đó chứ không ở đây: giữa lúc bấm và lúc chạy có hàng đợi, và bạn có thể
      // đã gõ tiếp — review phải soi đúng thứ bạn nhìn thấy lúc bấm.
      const prevHead = prev?.headSha ?? ''
      await withRepoLock(r.localPath, async () => {
        headSha = await fetchFromWork(r.localPath, work, item.headRef, `self-${roundId}-head`)
        /**
         * Mốc "trước" là lần sửa trước, không phải nhánh nền.
         *
         * Vòng 1 so với HEAD lúc bấm — tức đúng phần bạn đang gõ dở. Vòng sau
         * so với ảnh chụp của vòng trước, nên mỗi lượt chỉ soi phần vừa thêm.
         * So với nhánh nền thì một nhánh ba mươi commit nào cũng kéo cả ba
         * mươi commit vào mỗi lượt, và phần bạn vừa sửa chìm trong đó.
         *
         * `item.baseRef` là một sha chốt lúc xếp hàng, không phải tên nhánh:
         * giữa lúc bấm và lúc tới lượt có hàng đợi, và HEAD dưới máy có thể đã
         * đi tiếp. Đường truyền local cho fetch thẳng một sha.
         *
         * Ảnh chụp vòng trước còn tồn tại vì mỗi vòng kéo nó vào một ref riêng
         * `refs/review/self-<vòng>-head`, nên `git gc` không dọn mất. Vẫn hỏi
         * `commitExists`: một clone review bị xoá đi dựng lại thì không còn
         * ref nào, và lúc đó lùi về mốc gốc là đúng hơn là hỏng cả lượt.
         */
        baseSha =
          prevHead && (await commitExists(r.localPath, prevHead))
            ? prevHead
            : await fetchFromWork(r.localPath, work, item.baseRef, `self-${roundId}-base`)
        workdir = await addWorktree(r.localPath, `r${roundId}`, headSha)
      })

      /**
       * PDF giữ nguyên như lúc xếp hàng; trang Confluence đọc **lại bây giờ**.
       *
       * `filter(!isFetched)` bỏ bản đã kéo ở vòng trước đi rồi kéo lại: tài
       * liệu sống, và vòng sau mà vẫn đối chiếu với bản cũ thì nó bắt lỗi
       * đúng những chỗ người viết tài liệu vừa sửa.
       */
      const docs = parseDocs(round.docs).filter((d) => !isFetched(d))
      /**
       * Ticket Jira trước, rồi trang Confluence — giống hệt đường PR.
       *
       * Ticket là cái "làm gì", nên nó đứng đầu danh sách tài liệu. Tên nhánh
       * lấy từ `headBranch` chứ không phải `headRef`: của tự review thì
       * `headRef` là sha ảnh chụp, không có mã ticket nào trong đó.
       */
      const tickets = await fetchTickets(
        item.id,
        ticketPlan(item.jira, { branch: item.headBranch, title: item.title }),
      )
      docs.unshift(...tickets.docs)
      if (item.sources.length) docs.push(...(await fetchPages(item.id, item.sources)))
      updateRound(roundId, { docs: JSON.stringify(docs) })
      const attached = new Set(confluencePages(docs).map((d) => d.source.pageId))
      const host = confluenceHost()
      const context = {
        problems: tickets.problems,
        unreadPages: tickets.pages.filter((u) => !attached.has(parsePageUrl(u, host) ?? '')),
      }
      for (const d of docs) {
        const dir = path.dirname(d.path)
        if (!addDirs.includes(dir)) addDirs.push(dir)
      }
      // Yêu cầu có đổi so với vòng trước không? Bản tài liệu mới đáng soi lại
      // cả những chỗ đã kiểm rồi.
      const docsChanged = round.round > 1 && Boolean(prev) && docSignature(docs) !== docSignature(parseDocs(prev!.docs))

      // Vế kia của một thay đổi hai repo — thường là SDK đang sửa dở dưới máy
      // cùng lúc với app. Không có nó thì Claude chỉ thấy một đầu của chỗ nối
      // và đọc mọi lệch nhau thành lỗi của bên đang soi.
      // Cộng repo đối chiếu khai trong Cấu hình (vd Classic đọc kèm Lite).
      links = await prepareLinks(roundId, [...item.links, ...referenceLinks(repo!, cfg.repos, item.links)])
      updateRound(roundId, { links: JSON.stringify(links) })
      addDirs.push(...linkDirs(links))

      const prevHeadSha = prevHead
      /**
       * Vòng sau soi **đúng phần bạn vừa sửa**, không soi lại từ đầu.
       *
       * Giờ đây `baseSha` đã chính là ảnh chụp vòng trước, nên cờ này chỉ còn
       * để lời nhắc nói đúng tên hai đầu mút cho Claude. Nó vẫn hỏi lại
       * `commitExists` theo đúng điều kiện ở trên, không đoán lại.
       */
      const incremental = Boolean(prevHeadSha) && baseSha === prevHeadSha

      prompt = codePrompt({
        repoName: r.name,
        docs,
        docsChanged,
        context,
        links,
        addressee: null,
        title: item.title,
        prNumber: null,
        author: item.author,
        baseRef: item.baseRef,
        headRef: item.headRef,
        baseSha,
        headSha,
        prBody: '',
        note: item.note,
        round: round.round,
        prevHeadSha,
        incremental,
        selfReview: true,
        previous,
        comments: [],
        // PR đã merge vào nhánh đang sửa (task → feature): review ở đó là dữ kiện.
        childReviews: r.githubRepo ? await childReviews(r.githubRepo, [item.headBranch]).catch(() => []) : [],
        diffStat: await diffStat(r.localPath, baseSha, headSha),
        globalRules: cfg.globalRules,
        repoRules: r.rules,
      })
      schema = CODE_SCHEMA
    } else if (item.kind === 'pr') {
      const r = repo!
      let prBody = ''
      let talk: ThreadTalk | undefined
      let comments: Awaited<ReturnType<typeof listPullComments>> = []
      let viewer = ''
      let resolved: Set<number> | undefined
      if (item.prNumber && forgeOf(r)) {
        const pull = await getPull(r, item.prNumber)
        prBody = pull.body
        // The PR may have been retargeted or renamed since it was queued.
        patchItem(item.id, { title: pull.title, baseRef: pull.baseRef, headRef: pull.headRef, author: pull.author, url: pull.url })
        Object.assign(item, { title: pull.title, baseRef: pull.baseRef, headRef: pull.headRef, author: pull.author })
        comments = await listPullComments(r, item.prNumber)
        viewer = await viewerLogin(r).catch(() => '')
        // Resolved threads: a Copilot comment the author declined and then
        // resolved is a settled call the review must not raise again.
        if (comments.some((c) => c.author === 'Copilot' && c.replyTo === null))
          resolved = await getDiscussion(r, item.prNumber)
            .then((d) => new Set(d.threads.filter((t) => t.isResolved && t.comments[0]).map((t) => t.comments[0]!.id)))
            .catch(() => undefined)
        talk = await threadTalk(r, item.prNumber, previous)
      }
      // Self review: nothing is on GitHub; the conversation is the rebuttals
      // between the Claude fixing the code and the review session.
      if (item.selfReview) talk = debateTalk(item.id, previous)

      await withRepoLock(r.localPath, async () => {
        if (item.prNumber && forgeOf(r)) {
          headSha = await fetchPull(r.localPath, item.prNumber, item.baseRef, item.headRef, forgeOf(r))
        } else {
          await fetchAll(r.localPath)
          headSha = await revParse(r.localPath, `origin/${item.headRef}`).catch(() => {
            throw new Error(`repo ${r.name} không có nhánh "${item.headRef}" trên remote (chọn nhầm repo, hoặc nhánh chưa push / đã xoá)`)
          })
        }
        baseSha = await mergeBase(r.localPath, `origin/${item.baseRef}`, headSha).catch(() => {
          throw new Error(`repo ${r.name} không có nhánh "${item.baseRef}" trên remote, hoặc hai nhánh không chung lịch sử`)
        })
        workdir = await addWorktree(r.localPath, `r${roundId}`, headSha)
      })

      // The other side of a cross-repo change (SDK ↔ iOS), read-only context,
      // plus the repos this one is always checked against. A side with its own
      // round live right now is being reviewed as a pair.
      links = (await prepareLinks(roundId, [...item.links, ...referenceLinks(repo!, cfg.repos, item.links)])).map((l) => {
        const other = findLinkedItem(l)
        return other && hasLiveRound(other.id) ? { ...l, together: true } : l
      })
      updateRound(roundId, { links: JSON.stringify(links) })
      addDirs.push(...linkDirs(links))

      const prevHeadSha = prev?.headSha ?? ''
      const incremental =
        Boolean(prevHeadSha) &&
        (await commitExists(r.localPath, prevHeadSha)) &&
        (await isAncestor(r.localPath, prevHeadSha, headSha))

      // Uploaded PDFs as queued; Jira tickets and Confluence pages fetched
      // now, at their latest version — tickets first, they are the "what".
      const docs = parseDocs(round.docs).filter((d) => !isFetched(d))
      const tickets = await fetchTickets(item.id, ticketPlan(item.jira, { branch: item.headRef, title: item.title, body: prBody }))
      docs.unshift(...tickets.docs)
      if (item.sources.length) docs.push(...(await fetchPages(item.id, item.sources)))
      updateRound(roundId, { docs: JSON.stringify(docs) })
      const attached = new Set(confluencePages(docs).map((d) => d.source.pageId))
      const host = confluenceHost()
      const context = {
        problems: tickets.problems,
        unreadPages: tickets.pages.filter((u) => !attached.has(parsePageUrl(u, host) ?? '')),
      }
      for (const d of docs) {
        const dir = path.dirname(d.path)
        if (!addDirs.includes(dir)) addDirs.push(dir)
      }
      // Same requirements as last round, or have they moved? A new version
      // is worth a second look at what was already checked.
      const docsChanged = round.round > 1 && Boolean(prev) && docSignature(docs) !== docSignature(parseDocs(prev!.docs))

      prompt = codePrompt({
        lang: cfg.commentLang,
        repoName: r.name,
        docs,
        docsChanged,
        context,
        links,
        addressee: resolveAddressee(item),
        talk,
        title: item.title,
        prNumber: item.prNumber,
        movedFrom: item.movedFrom.map((m) => m.prNumber),
        self: item.selfReview,
        author: item.author,
        baseRef: item.baseRef,
        headRef: item.headRef,
        baseSha,
        headSha,
        prBody,
        note: item.note,
        round: round.round,
        prevHeadSha,
        incremental,
        previous,
        comments,
        // What this review posted itself is in the previous-findings list already.
        // PR đã merge vào nhánh của PR này (task → feature): Copilot và người
        // review đã xem từng phần ở đó.
        childReviews: item.prNumber && r.githubRepo ? await childReviews(r.githubRepo, [item.headRef], { exclude: [item.prNumber] }).catch(() => []) : [],
        commentsContext: { viewer, author: item.author, resolved, posted: new Set(listItemFindings(item.id).flatMap((f) => [f.ghUrl, f.followSentUrl]).filter(Boolean)) },
        diffStat: await diffStat(r.localPath, baseSha, headSha),
        globalRules: cfg.globalRules,
        repoRules: r.rules,
        lessons: listLessons(r.id).slice(0, LESSONS_IN_PROMPT).map((l) => l.text),
      })
    } else {
      schema = DOC_SCHEMA
      // Uploaded PDFs as queued; Confluence pages fetched now, at their latest version.
      const docs = parseDocs(round.docs).filter((d) => !d.source)
      if (item.sources.length) {
        docs.push(...(await fetchPages(item.id, item.sources)))
        updateRound(roundId, { docs: JSON.stringify(docs) })
      }
      if (!docs.length) return fail('Vòng này chưa có tài liệu nào.')
      const prevDocs = prev ? parseDocs(prev.docs) : []
      for (const d of [...docs, ...prevDocs]) {
        const dir = path.dirname(d.path)
        if (!addDirs.includes(dir)) addDirs.push(dir)
      }
      // After the documents: with no repo, the first of these is the cwd.
      const templates = templatesForDocs(docs, item.templateId)
      for (const f of templates.flatMap((u) => u.template.files)) {
        const dir = path.dirname(f.path)
        if (!addDirs.includes(dir)) addDirs.push(dir)
      }

      if (repo) {
        await withRepoLock(repo.localPath, async () => {
          // Nhánh chưa push thì `origin/<nhánh>` không tồn tại — chỉ clone làm
          // việc mới có nó. Vẫn đối chiếu với Cấu hình: đường dẫn này tới từ
          // trình duyệt lúc xếp hàng, và một đường dẫn tuỳ ý sẽ biến ô chọn
          // nhánh thành cách đọc bất kỳ repo nào trên máy.
          headSha =
            item.workPath && repo.workPaths.includes(item.workPath)
              ? await fetchFromWork(repo.localPath, item.workPath, item.headRef, `doc-${roundId}-head`)
              : await (async () => {
                  await fetchAll(repo.localPath)
                  return revParse(repo.localPath, `origin/${item.headRef}`)
                })()
          workdir = await addWorktree(repo.localPath, `r${roundId}`, headSha)
        })
        // More repos to check against (SDK + iOS…): read-only worktrees, no diff.
        links = await prepareLinks(roundId, item.links)
        updateRound(roundId, { links: JSON.stringify(links) })
        addDirs.push(...linkDirs(links))
      } else {
        workdir = addDirs[0]
      }

      prompt = docPrompt({
        lang: cfg.commentLang,
        title: item.title,
        repoName: repo?.name ?? '',
        ref: item.headRef,
        headSha,
        links,
        talk: await pageTalk(previous),
        docs,
        prevDocs,
        note: item.note,
        round: round.round,
        previous,
        globalRules: cfg.globalRules,
        repoRules: repo?.rules ?? '',
        addressee: resolveAddressee(item),
        templates,
      })
    }
  } catch (err) {
    if (workdir && repo) await withRepoLock(repo.localPath, () => removeWorktree(repo.localPath, workdir))
    await cleanupLinks(roundId, links)
    return fail(`Chuẩn bị thất bại: ${gitSays(err)}`)
  }

  await fs.mkdir(LOG_DIR, { recursive: true })
  const logPath = path.join(LOG_DIR, `r${roundId}.jsonl`)
  await fs.writeFile(logPath, '')
  await fs.rm(`${logPath}.status`, { force: true })
  // Kept beside the log: when a review reads oddly, the first question is
  // what it was asked.
  await fs.writeFile(path.join(LOG_DIR, `r${roundId}.prompt.md`), prompt)

  const args = [
    '-p',
    prompt,
    '--output-format',
    'stream-json',
    '--verbose',
    '--json-schema',
    JSON.stringify(schema),
    '--allowedTools',
    ALLOWED_TOOLS.join(','),
    '--disallowedTools',
    DISALLOWED_TOOLS.join(','),
    ...ISOLATION_FLAGS,
    ...(cfg.model ? ['--model', cfg.model] : []),
    // Depth of a round: more effort = more files followed and scenarios tried before answering.
    ...(cfg.effort ? ['--effort', cfg.effort] : []),
    ...addDirs.flatMap((d) => ['--add-dir', d]),
  ]

  // Cancelled while we were fetching (or the app paused)? Then do not start anything.
  const paused = isPaused()
  if (getRound(roundId)?.state !== 'preparing' || paused) {
    if (paused) transitionRound(roundId, ['preparing'], 'queued')
    if (repo && workdir !== addDirs[0]) await withRepoLock(repo.localPath, () => removeWorktree(repo.localPath, workdir))
    await cleanupLinks(roundId, links)
    return
  }

  // No token, no SSH agent, git transport off — see guard.ts.
  // …run as the chosen cca account; the round remembers it, since the
  // follow-up chat must resume the session where it was written.
  const account = runAccount()
  const env = withAccount(reviewEnv(process.env), account)

  try {
    const child = spawn(process.execPath, [SUPERVISOR, logPath, `${logPath}.status`, claude.bin, ...args], {
      cwd: workdir,
      detached: true,
      stdio: 'ignore',
      env,
    })
    child.unref()
    const ok = transitionRound(roundId, ['preparing'], 'running', {
      pid: child.pid ?? 0,
      logPath,
      workdir,
      baseSha,
      headSha,
      headRef: headSha ? item.headRef : '',
      prevHeadSha: prev?.headSha ?? '',
      bootAt: await bootTime(),
      claudeAccount: account,
      startedAt: Math.floor(Date.now() / 1000),
    })
    if (!ok && child.pid) {
      try {
        process.kill(-child.pid, 'SIGTERM')
      } catch {}
    }
  } catch (err) {
    fail(`Không khởi động được claude: ${(err as Error).message}`)
  }
}

/**
 * What was said under each previous finding that went to GitHub as an inline
 * comment — read-only, best-effort: without it the follow-up is still written,
 * just without knowing the member's answer.
 */
async function threadTalk(repo: RepoPreset, number: number, previous: FindingView[]): Promise<ThreadTalk | undefined> {
  const posted = previous.filter((f) => f.ghCommentId)
  if (!posted.length) return undefined
  // A review that moved PRs has threads on the old PR too — what the member
  // said there is still the answer to the finding.
  const prs = [...new Set(posted.map((f) => ghPrNumber(f.ghUrl) ?? number))]
  const talk: ThreadTalk = new Map()
  for (const pr of prs) {
    try {
      const d = await getDiscussion(repo, pr)
      for (const f of posted.filter((x) => (ghPrNumber(x.ghUrl) ?? number) === pr)) {
        const thread = d.threads.find((t) => t.comments.some((c) => c.id === f.ghCommentId))
        const after = thread?.comments.filter((c) => c.id !== f.ghCommentId) ?? []
        if (after.length) talk.set(f.id, after.map((c) => ({ author: c.author, body: c.body })))
      }
    } catch {}
  }
  return talk.size ? talk : undefined
}

/** Rebuttals on the previous findings (and their earlier versions), in the shape thread replies take. */
function debateTalk(itemId: number, previous: FindingView[]): ThreadTalk | undefined {
  const all = listItemFindings(itemId)
  const talk: ThreadTalk = new Map()
  for (const f of previous) {
    const turns = debateMessages(findingChain(f, all)).filter((m) => m.body.trim())
    if (turns.length) {
      talk.set(
        f.id,
        turns.map((m) => ({
          author: m.role === 'user' ? 'Claude fix (phía sửa code)' : `Bạn (review)${m.stance ? ` [${m.stance}]` : ''}`,
          body: m.body,
        })),
      )
    }
  }
  return talk.size ? talk : undefined
}

/** Replies under the previous findings already posted on Confluence — best-effort, read-only. */
async function pageTalk(previous: FindingView[]): Promise<ThreadTalk | undefined> {
  const posted = previous.filter((f) => f.ghCommentId && f.commentKind)
  if (!posted.length) return undefined
  const talk: ThreadTalk = new Map()
  for (const f of posted) {
    try {
      const replies = await pageCommentReplies(f.commentKind as 'inline' | 'footer', f.ghCommentId!)
      if (replies.length) talk.set(f.id, replies)
    } catch {}
  }
  return talk
}

/** Suggested tests, kept as text for the reviewer to copy — nothing here is ever executed. */
function cleanTestPlan(plan: Output['test_plan']): TestSuggestion[] {
  return (plan ?? [])
    .filter((t) => t?.command?.trim())
    .slice(0, 8)
    .map((t) => ({
      purpose: String(t.purpose ?? '').trim(),
      command: String(t.command ?? '').trim(),
      expect: String(t.expect ?? '').trim(),
      findings: (t.findings ?? []).map(String).filter(Boolean),
    }))
}

/** One line per document and the version of it a round read — PDFs by file, pages by version, tickets by last update. */
function docSignature(docs: DocFile[]): string {
  return docs
    .map((d) => (d.ticket ? `jira:${d.ticket.key}@${d.ticket.updated}` : d.source ? `page:${d.source.pageId}@${d.source.version}` : `file:${d.path}`))
    .sort()
    .join('\n')
}

function parseDocs(raw: string): DocFile[] {
  try {
    const v = JSON.parse(raw)
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}

/* ── finishing ──────────────────────────────────────────────────────────── */

interface Output {
  verdict?: string
  reviewer_note?: string
  test_plan?: Array<{ purpose?: string; command?: string; expect?: string; findings?: string[] }>
  /** Older rounds / older prompts. */
  summary_comment?: string
  findings?: RawFinding[]
  previous?: Array<{ id?: number; status?: string; note?: string; line?: number; end_line?: number; reply?: string }>
}

async function cleanup(r: RoundRow) {
  const item = getItem(r.itemId)
  const repo = item?.repoId ? getRepo(item.repoId) : undefined
  if (repo && r.workdir) await withRepoLock(repo.localPath, () => removeWorktree(repo.localPath, r.workdir))
  await cleanupLinks(r.id, (getRound(r.id) ? toRound(getRound(r.id)!).links : []))
}

async function endRound(r: RoundRow, state: 'failed' | 'lost' | 'cancelled', message: string) {
  // Out of credit on the chosen account: switch to the default one and run this round again.
  if (state === 'failed' && isQuotaError(message) && markAccountExhausted(r.claudeAccount)) {
    await cleanup(r)
    updateRound(r.id, { state: 'queued', pid: 0, message: `Account "${r.claudeAccount}" hết credit / hạn mức — tự chuyển sang account default và chạy lại.` })
    return
  }
  finishRound(r.id, state, { message })
  await cleanup(r)
}

async function finalize(r: RoundRow) {
  const log = await readLog(r.logPath)
  const result = lastResult(log)
  let status: { exitCode: number | null; error?: string } | null = null
  try {
    status = JSON.parse(await fs.readFile(`${r.logPath}.status`, 'utf8'))
  } catch {}

  if (!result) {
    const why = status?.error
      ? `Không chạy được claude: ${status.error}`
      : status
        ? `claude thoát (mã ${status.exitCode ?? '?'}) mà không trả kết quả. ${strayLines(log)}`
        : 'Tiến trình review không còn chạy và không để lại kết quả — có thể đã bị kill.'
    return endRound(r, status ? 'failed' : 'lost', why.trim())
  }

  const out = result.structured_output as Output | undefined
  if (result.is_error || !out || typeof out !== 'object') {
    const why = result.errors?.join(' ') || result.result || result.subtype || 'không rõ'
    return endRound(r, 'failed', `Claude báo lỗi: ${String(why).slice(0, 600)}`)
  }

  try {
    await storeOutput(r, out)
  } catch (err) {
    return endRound(r, 'failed', `Không lưu được kết quả: ${(err as Error).message}`)
  }

  const verdict = ['approve', 'request_changes', 'comment'].includes(out.verdict ?? '') ? out.verdict! : 'comment'
  finishRound(r.id, 'done', {
    verdict,
    summary: (out.reviewer_note ?? out.summary_comment ?? '').trim(),
    costUsd: result.total_cost_usd ?? 0,
    sessionId: result.session_id ?? '',
    testPlan: JSON.stringify(cleanTestPlan(out.test_plan)),
    message: '',
  })
  await cleanup(r)
}


async function storeOutput(r: RoundRow, out: Output) {
  const item = getItem(r.itemId)
  if (!item) return
  const repo = item.repoId ? getRepo(item.repoId) : undefined

  let ranges: Map<string, Array<[number, number]>> | null = null
  // Câu hỏi ở đây là "có diff không", không phải "có PR không" — self review
  // cũng có base/head, cũng cần khoanh vùng dòng đã đổi.
  if (isCode(item.kind) && repo && r.baseSha && r.headSha) {
    ranges = await diffRanges(repo.localPath, r.baseSha, r.headSha).catch(() => null)
  }

  const docs = parseDocs(r.docs)
  const rows = await buildFreshRows(r, item.kind, repo, out.findings ?? [], ranges, 0, docs)
  // A page that is no longer in this round (deleted, moved out of the tree) cannot take comments.
  const pages = new Set(confluencePages(docs).map((d) => d.source.pageId))
  let position = rows.length

  // Carry every finding the previous round left open into this one, with
  // Claude's verdict on whether it was addressed. The old rows stay as they
  // were — each round is a record of what was true at its sha.
  const prev = lastDoneRound(r.itemId)
  if (prev && prev.id !== r.id) {
    const verdicts = new Map((out.previous ?? []).map((p) => [Number(p.id), p]))
    for (const old of openFindings(prev.id)) {
      const v = verdicts.get(old.id)
      const status: FindingStatus =
        v?.status === 'fixed' || v?.status === 'partial' || v?.status === 'not_fixed' ? v.status : 'not_fixed'
      // Code moves between rounds. Where Claude says where the problem sits
      // now, re-anchor to it so the snippet and the GitHub link show today's
      // code; otherwise keep the old place, which is at least where it was.
      let { line, endLine, snippet, snippetStart, inDiff } = old
      const moved = Number.isInteger(v?.line) && v!.line! > 0 ? v!.line! : null
      if (moved && repo && old.file && r.headSha && status !== 'fixed') {
        line = moved
        endLine = Number.isInteger(v?.end_line) && v!.end_line! >= moved ? v!.end_line! : null
        const snip = await snippetAt(repo.localPath, r.headSha, old.file, line, endLine)
        if (snip.text) ({ text: snippet, start: snippetStart } = snip)
        inDiff = Boolean(anchorInDiff(ranges?.get(old.file), line, endLine))
      }
      rows.push({
        roundId: r.id,
        itemId: r.itemId,
        prevId: old.id,
        file: old.file,
        line,
        endLine,
        location: old.location,
        severity: old.severity,
        category: old.category,
        title: old.title,
        body: old.body,
        snippet,
        snippetStart,
        inDiff,
        origin: 'carried',
        // Still the same conversation on GitHub: keep the link so the thread
        // and the member's replies follow the finding into this round.
        ghCommentId: old.ghCommentId,
        ghUrl: old.ghUrl,
        status,
        followNote: v?.note?.trim() || (v ? '' : 'Claude không đánh giá lại điểm này — tự kiểm tra.'),
        // Only meaningful for a finding already on GitHub: what to say next in its thread.
        // A thread on a PR the review moved off takes no more replies.
        followReply: old.ghUrl && !item.selfReview && postedHere(old, item.prNumber) ? (v?.reply ?? '').trim() : '',
        docRef: pages.has(old.docRef) ? old.docRef : '',
        quote: old.quote,
        commentKind: old.commentKind,
        raisedBy: old.raisedBy ? JSON.stringify(old.raisedBy) : '',
        position: position++,
      })
    }
  }

  insertFindings(rows)
}

/* ── cancelling ─────────────────────────────────────────────────────────── */

/** The app paused: running rounds are stopped and put back in line — they run again from the start on «Chạy lại». */
export async function pauseRounds(): Promise<number> {
  const running = roundsIn(['running'])
  for (const r of running) {
    for (const sig of ['SIGTERM', 'SIGKILL'] as const) {
      try {
        process.kill(-r.pid, sig)
      } catch {}
      if (sig === 'SIGTERM') await new Promise((res) => setTimeout(res, 1500))
      if (!pidAlive(r.pid)) break
    }
    await cleanup(r)
    updateRound(r.id, { state: 'queued', pid: 0, message: 'Tạm dừng (tắt / sleep máy) — chạy lại từ đầu khi bấm «Chạy lại».' })
  }
  return running.length
}

export async function cancelRound(id: number): Promise<{ ok: boolean; message: string }> {
  const r = getRound(id)
  if (!r) return { ok: false, message: 'Không thấy vòng review này.' }
  if (r.state === 'queued' || r.state === 'preparing') {
    // A preparing round notices on its own, right before spawning.
    finishRound(id, 'cancelled', { message: 'Huỷ trước khi chạy.' })
    return { ok: true, message: 'Đã huỷ.' }
  }
  if (r.state !== 'running') return { ok: false, message: 'Vòng này đã kết thúc.' }
  // The supervisor was spawned detached, so its pid is its process group and
  // claude is in it; one signal to the group reaches both.
  for (const sig of ['SIGTERM', 'SIGKILL'] as const) {
    try {
      process.kill(-r.pid, sig)
    } catch {}
    if (sig === 'SIGTERM') await new Promise((res) => setTimeout(res, 1500))
    if (!pidAlive(r.pid)) break
  }
  await endRound(r, 'cancelled', 'Huỷ từ app.')
  return { ok: true, message: 'Đã huỷ.' }
}

/* ── watching ───────────────────────────────────────────────────────────── */

/** The log as a reviewer wants to watch it: what Claude is reading, and why. */
export async function viewLog(id: number, limit = 250): Promise<LogLine[]> {
  const r = getRound(id)
  if (!r?.logPath) return []
  return parseLog(await readLog(r.logPath), r.workdir, limit)
}

export function updateRoundSummary(id: number, summary: string) {
  updateRound(id, { summary })
}
