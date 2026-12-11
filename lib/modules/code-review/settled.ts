import 'server-only'

import { getDiscussion, getPull, listAllPulls, listMergedInto, type PullSummary } from './github'
import { type CarryPoint, type CarryPr, type ChildPr, childThreadState, copilotReplyStance, isWorkBranch, isCopilot, isFixReply, latestCopilotVerdicts, parseCopilotVerdicts, where } from './model'
import { debateMessages, lastRound, listFindings, listItems, listMessages, listRounds } from './store'

/**
 * What was settled on an earlier PR: every review thread that ended — the
 * author pushed back and kept the code, or it was fixed (`fixed`), or it was
 * resolved with no word — plus, when this app reviewed that PR, the findings
 * dismissed there. Threads still open are left out. Read-only; nothing is
 * written to GitHub.
 *
 * `reviewItemId` is the review of that PR in this app, if any.
 */
export async function settledOf(repo: string, number: number, reviewItemId: number | null = null): Promise<CarryPr> {
  const [pull, d] = await Promise.all([getPull(repo, number), getDiscussion(repo, number)])
  const points: CarryPoint[] = []
  for (const t of d.threads) {
    const first = t.comments[0]
    if (!first) continue
    const replies = t.comments.slice(1).filter((c) => !c.bot && !isCopilot(c.author))
    // The PR author's word is the call; a reviewer's "ok" after it is not.
    const own = replies.filter((c) => c.author.toLowerCase() === pull.author.toLowerCase())
    const last = own.at(-1) ?? replies.at(-1)
    const base = {
      path: t.path,
      line: t.line,
      raisedBy: isCopilot(first.author) ? 'Copilot' : `@${first.author}`,
      raised: first.body,
      url: first.url,
      resolved: t.isResolved,
    }
    if (!last) {
      // Resolved with no word: fixed when the code under it changed since
      // (outdated), kept as is otherwise. Open with no word: nothing decided.
      if (t.isResolved) points.push({ ...base, decidedBy: '', decision: '', fixed: t.isOutdated })
      continue
    }
    if (isFixReply(last.body)) {
      points.push({ ...base, decidedBy: `@${last.author}`, decision: last.body, fixed: true })
      continue
    }
    // Copilot answered the author back and is still not convinced ("needs a
    // closer look"), and nobody resolved it: an open question, not a call.
    if (!t.isResolved && isCopilot(first.author)) {
      const answer = t.comments.slice(t.comments.indexOf(last) + 1).filter((c) => isCopilot(c.author)).at(-1)
      if (answer && copilotReplyStance(answer.body) !== 'accept') continue
    }
    points.push({ ...base, decidedBy: `@${last.author}`, decision: last.body })
  }
  const dismissed = reviewItemId ? standingDismissed(reviewItemId).map(({ f }) => ({ where: where(f), title: f.title })) : []
  return { number, url: pull.url, base: pull.baseRef, title: pull.title, head: pull.headRef, points, dismissed }
}

/**
 * Findings of a review still dismissed, from every round — not just the last: a point dismissed in round 1
 * and not raised again stays settled. A point a later round carried on (`prevId`) counts as that later round
 * has it (reopened / fixed there → not settled). Newest first; `chain` is the point's ids across rounds (its
 * rebuttal may be in an earlier round's thread).
 */
/** Category of a finding about the seam with a paired repo (prompts.ts). */
const CROSS_REPO = 'Lệch với PR liên quan'

function standingDismissed(itemId: number): Array<{ f: ReturnType<typeof listFindings>[number]; chain: number[] }> {
  const all = listRounds(itemId)
    .reverse()
    .flatMap((r) => listFindings(r.id))
  const byId = new Map(all.map((f) => [f.id, f]))
  const carried = new Set(all.map((f) => f.prevId).filter((x): x is number => x != null))
  return all
    // A loose comment about the paired repo's code (cross-repo mismatch, no file here) belongs to that repo's PR, not this one.
    .filter((f) => f.status === 'dismissed' && !carried.has(f.id) && !(f.category === CROSS_REPO && !f.file))
    .map((f) => {
      const chain = [f.id]
      for (let p = f.prevId; p != null && byId.has(p) && !chain.includes(p); p = byId.get(p)!.prevId) chain.push(p)
      return { f, chain }
    })
}

/**
 * Earlier PRs of the same work, whose discussion a new PR carries forward: the
 * same head branch (a bugfix PR'd into `ctalk/develop`, then into `develop`),
 * or a head naming one of the same tickets (`ctalk/task/VT-1_x` → feature,
 * then `ctalk/resolve/VT-1_…` → `ctalk/develop`). A PR closed without merging
 * stays in: a resolve branch replaces exactly such a PR, and the threads
 * answered there are the ones to carry. `also`: other heads of the same work (every resolve branch cut from the
 * feature, whatever environment it went to — the feature going there). Oldest first, at most `limit`.
 */
export async function earlierPulls(
  repo: string,
  o: { heads: string[]; keys: string[]; exclude: number[]; limit?: number; also?: (head: string) => boolean },
): Promise<PullSummary[]> {
  const heads = o.heads.filter(Boolean)
  const keys = o.keys.filter(Boolean)
  return (await listAllPulls(repo))
    .filter((p) => !o.exclude.includes(p.number))
    .filter((p) => heads.includes(p.headRef) || keys.some((k) => p.headRef.includes(k)) || Boolean(o.also?.(p.headRef)))
    .sort((a, b) => a.number - b.number)
    .slice(-(o.limit ?? 4))
}

/**
 * What this app's reviews of a branch settled, for the description of the PR
 * that branch opens (or already has): findings dismissed — with the rebuttal
 * that got them dismissed — and Copilot comments triaged as "reply and move
 * on", with the reason. Reviews of the branch are its PR reviews (head = the
 * branch) and its self reviews (run while the branch was checked out). Dismissed
 * points from every round still standing; the same point from several reviews is kept once.
 */
export function settledOfBranch(repoId: string, branches: string[]): CarryPr | null {
  const names = branches.filter(Boolean)
  if (!repoId || !names.length) return null
  const items = [...listItems('open'), ...listItems('archived')].filter(
    (i) => i.repoId === repoId && (i.kind === 'pr' ? names.includes(i.headRef) : i.kind === 'self' && names.includes(i.headBranch)),
  )
  const points: CarryPoint[] = []
  const dismissed: CarryPr['dismissed'] = []
  const seen = new Set<string>()
  const once = (key: string) => {
    const k = key.trim().toLowerCase()
    if (!k || seen.has(k)) return false
    seen.add(k)
    return true
  }
  for (const item of items) {
    const round = lastRound(item.id)
    if (!round) continue
    // Dismissed in any round and not raised again since (not only the last round's).
    for (const { f, chain } of standingDismissed(item.id)) {
      if (!once(f.title)) continue
      // The rebuttal that got it dismissed: the last thing the author said in its thread (in any round).
      const reason = debateMessages(chain).filter((m) => m.role === 'user' && m.body.trim()).at(-1)?.body ?? ''
      if (!reason) {
        dismissed.push({ where: where(f), title: f.title })
        continue
      }
      points.push({
        path: f.file,
        line: f.line,
        raisedBy: 'Review',
        raised: f.title,
        decidedBy: '',
        decision: reason,
        url: f.ghUrl,
        resolved: true,
      })
    }
    const turns = listMessages(round.id)
      .filter((m) => !m.findingId)
      .map((m) => ({ state: m.state, copilot: parseCopilotVerdicts(m.copilot) }))
    for (const v of latestCopilotVerdicts(turns).values()) {
      if (v.action !== 'reply' || !once(`copilot ${v.commentId || v.title}`)) continue
      points.push({
        path: '',
        line: null,
        raisedBy: 'Copilot',
        // A thread's verdict has no title of its own; Claude's assessment says what it was about.
        raised: v.title || v.reason,
        decidedBy: '',
        decision: v.reply.trim() || v.reason,
        url: v.commentId && item.kind === 'pr' && item.url ? `${item.url}#discussion_r${v.commentId}` : '',
        resolved: true,
      })
    }
  }
  if (!points.length && !dismissed.length) return null
  return { number: null, url: '', base: '', label: `review nhánh \`${names[0]}\``, points, dismissed }
}

/**
 * PRs merged into these branches, and into the work branches they came from:
 * `task → feature`, then `subtask → task`. Breadth first, at most `limit`.
 * Only work branches are followed — `ctalk/develop` takes every PR there is.
 */
export async function mergedChildren(
  repo: string,
  branches: string[],
  o: { depth?: number; limit?: number; exclude?: number[] } = {},
): Promise<PullSummary[]> {
  const limit = o.limit ?? 20
  const seen = new Set<number>(o.exclude ?? [])
  const out: PullSummary[] = []
  let level = [...new Set(branches.filter((b) => b && isWorkBranch(b)))]
  for (let d = 0; d < (o.depth ?? 2) && level.length && out.length < limit; d++) {
    const next: string[] = []
    for (const base of level) {
      const pulls = await listMergedInto(repo, base).catch(() => [])
      for (const p of pulls) {
        if (seen.has(p.number) || out.length >= limit) continue
        seen.add(p.number)
        out.push(p)
        if (isWorkBranch(p.headRef) && !level.includes(p.headRef)) next.push(p.headRef)
      }
    }
    level = [...new Set(next)]
  }
  return out.sort((a, b) => a.number - b.number)
}

// A merged PR's threads hardly change: read each once in a while, not every round.
const CHILD_TTL = 10 * 60_000
const childCache = new Map<string, { at: number; pr: ChildPr }>()

/**
 * Review threads of the PRs merged into the branch under review — what
 * Copilot and people said on each piece before it was gathered here. Read-only.
 */
export async function childReviews(repo: string, branches: string[], o: { exclude?: number[]; limit?: number } = {}): Promise<ChildPr[]> {
  const pulls = await mergedChildren(repo, branches, { exclude: o.exclude, limit: o.limit })
  const out: ChildPr[] = []
  for (const p of pulls) {
    const key = `${repo}#${p.number}`
    const hit = childCache.get(key)
    if (hit && Date.now() - hit.at < CHILD_TTL) {
      if (hit.pr.threads.length) out.push(hit.pr)
      continue
    }
    try {
      const d = await getDiscussion(repo, p.number)
      const threads = d.threads
        .filter((t) => t.comments[0])
        .map((t) => {
          const [first, ...rest] = t.comments
          return {
            path: t.path,
            line: t.line,
            raisedBy: isCopilot(first!.author) ? 'Copilot' : `@${first!.author}`,
            raised: first!.body,
            replies: rest.filter((c) => c.body.trim()).map((c) => ({ author: isCopilot(c.author) ? 'Copilot' : c.author, body: c.body })),
            state: childThreadState(t.comments, { resolved: t.isResolved, prAuthor: p.author }),
            url: first!.url,
          }
        })
      const pr: ChildPr = { number: p.number, url: p.url, title: p.title, head: p.headRef, base: p.baseRef, threads }
      childCache.set(key, { at: Date.now(), pr })
      if (threads.length) out.push(pr)
    } catch {}
  }
  return out
}
