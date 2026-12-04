import 'server-only'

import { getDiscussion, getPull, listClosedPulls, listOpenPulls, type PullSummary } from './github'
import { type CarryPoint, type CarryPr, isCopilot, latestCopilotVerdicts, parseCopilotVerdicts, where } from './model'
import { debateMessages, lastRound, listFindings, listItems, listMessages } from './store'

/**
 * What was settled on an earlier PR: its review threads that someone answered
 * or resolved, plus — when this app reviewed that PR — the findings dismissed
 * there. Read-only; nothing is written to GitHub.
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
    if (!replies.length && !t.isResolved) continue
    const last = replies.at(-1)
    points.push({
      path: t.path,
      line: t.line,
      raisedBy: isCopilot(first.author) ? 'Copilot' : `@${first.author}`,
      raised: first.body,
      decidedBy: last ? `@${last.author}` : '',
      decision: last?.body ?? '',
      url: first.url,
      resolved: t.isResolved,
    })
  }
  const round = reviewItemId ? lastRound(reviewItemId) : null
  const dismissed = round ? listFindings(round.id).filter((f) => f.status === 'dismissed').map((f) => ({ where: where(f), title: f.title })) : []
  return { number, url: pull.url, base: pull.baseRef, title: pull.title, head: pull.headRef, points, dismissed }
}

/**
 * Earlier PRs of the same work, whose discussion a new PR carries forward: the
 * same head branch (a bugfix PR'd into `ctalk/develop`, then into `develop`),
 * or a head naming one of the same tickets (`ctalk/task/VT-1_x` → feature,
 * then `ctalk/resolve/VT-1_…` → `ctalk/develop`). A PR closed without merging
 * stays in: a resolve branch replaces exactly such a PR, and the threads
 * answered there are the ones to carry. Oldest first, at most `limit`.
 */
export async function earlierPulls(
  repo: string,
  o: { heads: string[]; keys: string[]; exclude: number[]; limit?: number },
): Promise<PullSummary[]> {
  const [open, closed] = await Promise.all([listOpenPulls(repo), listClosedPulls(repo)])
  const heads = o.heads.filter(Boolean)
  const keys = o.keys.filter(Boolean)
  return [...open, ...closed]
    .filter((p) => !o.exclude.includes(p.number))
    .filter((p) => heads.includes(p.headRef) || keys.some((k) => p.headRef.includes(k)))
    .sort((a, b) => a.number - b.number)
    .slice(-(o.limit ?? 4))
}

/**
 * What this app's reviews of a branch settled, for the description of the PR
 * that branch opens (or already has): findings dismissed — with the rebuttal
 * that got them dismissed — and Copilot comments triaged as "reply and move
 * on", with the reason. Reviews of the branch are its PR reviews (head = the
 * branch) and its self reviews (run while the branch was checked out). Latest
 * round of each review; the same point from several reviews is kept once.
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
    for (const f of listFindings(round.id)) {
      if (f.status !== 'dismissed' || !once(f.title)) continue
      // The rebuttal that got it dismissed: the last thing the author said in its thread.
      const reason = debateMessages([f.id]).filter((m) => m.role === 'user' && m.body.trim()).at(-1)?.body ?? ''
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
  return { number: null, url: '', base: '', label: `review trong tool của nhánh \`${names[0]}\``, points, dismissed }
}
