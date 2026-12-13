import 'server-only'

import { pullsForHead } from '../code-review/github'
import { splitCommittable } from './commit-rules'
import { changes, refExists, unpushed } from './git'
import { UNMERGED } from './model'
import { taskScope } from './scope'
import { getFeature, getTaskRow, listTasks, patchTask } from './store'

/**
 * Where a task's PR into its feature branch stands, read from GitHub (GET
 * only). The user's rule: each chunk of work goes through a PR into
 * ctalk/feature/*, reviewed and merged, before the next task branch is cut.
 */
export interface TaskPr {
  number: number
  url: string
  title: string
  state: 'open' | 'closed'
  merged: boolean
}

export async function syncTaskPr(taskId: number): Promise<{ pr: TaskPr | null; error: string }> {
  const t = getTaskRow(taskId)
  const f = t ? getFeature(t.featureId) : undefined
  const scope = t && f ? taskScope(t, f) : undefined
  const repo = scope?.repo
  if (!t || !f || !scope || !repo?.githubRepo) return { pr: null, error: 'Repo chưa có GitHub repo trong Cấu hình Code review.' }
  try {
    const prs = await pullsForHead(repo.githubRepo, t.branch, scope.target)
    const pr = prs.find((p) => p.merged) ?? prs.find((p) => p.state === 'open') ?? prs[0] ?? null
    if (pr?.merged && t.state !== 'merged') patchTask(t.id, { state: 'merged' })
    else if (pr?.state === 'open' && t.state === 'pushed') patchTask(t.id, { state: 'pr' })
    return { pr, error: '' }
  } catch (err) {
    return { pr: null, error: (err as Error).message }
  }
}

/** The other tasks of the feature whose branch was cut and is not merged yet — each one blocks cutting a new branch. */
export async function unmergedTasks(featureId: number, exceptTaskId: number): Promise<Array<{ id: number; jiraKey: string; title: string; label: string }>> {
  const out: Array<{ id: number; jiraKey: string; title: string; label: string }> = []
  // Only work that stacks on a parent branch waits on the previous task; improve tasks split from master independently.
  const kind = getFeature(featureId)?.kind
  if (kind === 'improve' || kind === 'investigate') return out
  for (const t of listTasks(featureId)) {
    // A UI-mockup task is not part of the merge order: it neither waits nor blocks.
    if (t.id === exceptTaskId || t.mode !== 'code' || t.uiMockup) continue
    const cut = UNMERGED.includes(t.state) || (t.state === 'new' && t.worktree)
    if (!cut) continue
    if (t.state === 'pushed' || t.state === 'pr' || t.state === 'committed') {
      const { pr } = await syncTaskPr(t.id)
      if (pr?.merged) continue
      out.push({ id: t.id, jiraKey: t.jiraKey, title: t.title, label: pr?.state === 'open' ? `PR #${pr.number} chưa merge` : t.state === 'committed' ? 'chưa push, chưa có PR' : 'chưa có PR' })
    } else out.push({ id: t.id, jiraKey: t.jiraKey, title: t.title, label: 'đang làm, chưa PR' })
  }
  return out
}

const mockupSyncedAt = new Map<number, number>()

/**
 * UI-mockup tasks: the user may open and merge their PR from any state (the
 * app never commits a mockup on its own, so it can sit at "ready" with only
 * tests left). Their PR is read too, at most once a minute each, so a merged
 * one is marked done instead of waiting on the user forever.
 */
export async function syncMockupPrs(tasks: Array<{ id: number; uiMockup?: boolean; branch: string; baseRef: string; worktree: string; state: string }>): Promise<void> {
  const now = Date.now()
  const due = tasks.filter((t) => t.uiMockup && t.branch && !['merged', 'new', 'running', 'reviewing'].includes(t.state) && now - (mockupSyncedAt.get(t.id) ?? 0) > 60_000)
  for (const t of due) mockupSyncedAt.set(t.id, now)
  await Promise.all(due.map(async (t) => {
    if (t.state === 'ready') await settleMockup(t).catch(() => {})
    await syncTaskPr(t.id).catch(() => null)
  }))
}

/**
 * A mockup turn that left nothing to commit (only its snapshot tests / images,
 * which never go in) on a branch already pushed: there is no commit to approve,
 * so the task stands where its branch does — pushed (then PR / merged).
 */
async function settleMockup(t: { id: number; branch: string; baseRef: string; worktree: string }) {
  if (!t.worktree || !(await refExists(t.worktree, `refs/remotes/origin/${t.branch}`))) return
  const { keep } = splitCommittable(await changes(t.worktree), true)
  if (keep.length || (await unpushed(t.worktree, t.branch, t.baseRef)).length) return
  patchTask(t.id, { state: 'pushed' })
}
