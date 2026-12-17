import 'server-only'

import { getRepo } from '../code-review/config'
import { pullsForHead } from '../code-review/github'
import { splitCommittable } from './commit-rules'
import { changes, refExists, unpushed } from './git'
import { UNMERGED, parseSteps } from './model'
import { planRows } from './plan-rows'
import { taskScope } from './scope'
import { getFeature, getTaskRow, listTasks, patchTask, taskLinks } from './store'
import { readTeam } from './team'
import { planGraph, teamPlan } from './team-model'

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
  /** A draft PR: opened for code review (Copilot…) before the hand tests. */
  draft: boolean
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

const prSeen = ((globalThis as { __prSeen?: Map<number, { at: number; r: Promise<{ pr: TaskPr | null; error: string }> }> }).__prSeen ??= new Map())

/**
 * `syncTaskPr` at most once a minute per task: for page renders, polls and per-task loops (they would spend the
 * user's GitHub quota). Actions the user clicks call `syncTaskPr` itself.
 */
export function syncTaskPrSoft(taskId: number): Promise<{ pr: TaskPr | null; error: string }> {
  const hit = prSeen.get(taskId)
  if (hit && Date.now() - hit.at < 60_000) return hit.r
  const r = syncTaskPr(taskId)
  prSeen.set(taskId, { at: Date.now(), r })
  return r
}

/**
 * Two tasks of one repo that do not touch each other's chunk: by the Jira breakdown (this machine's or a
 * teammate's), their subtasks hang off different parent tasks and neither waits for the other. Unknown (a key
 * not in the breakdown, no breakdown) → not independent: the one-chunk-at-a-time rule holds.
 */
async function independence(featureId: number): Promise<(a: string[], b: string[]) => boolean> {
  const f = getFeature(featureId)
  if (!f) return () => false
  const steps = parseSteps(f.steps)
  const rows = planRows(steps)?.rows ?? teamPlan(await readTeam(f.folder).catch(() => []))?.rows ?? []
  const g = planGraph(rows)
  return (a, b) => {
    const pa = a.map((k) => g.get(k))
    const pb = b.map((k) => g.get(k))
    if (!a.length || !b.length || pa.some((x) => !x) || pb.some((x) => !x)) return false
    const parents = new Set(pa.map((x) => x!.parent))
    if (pb.some((x) => parents.has(x!.parent))) return false
    return !pa.some((x) => x!.after.some((k) => b.includes(k))) && !pb.some((x) => x!.after.some((k) => a.includes(k)))
  }
}

/**
 * What a task waits on before its branch is cut: the tasks of the SAME repo
 * whose branch was cut and is not merged (one chunk at a time into the
 * feature branch — other repos go on in parallel), and the tasks it was told
 * to wait for (any repo: iOS Lite after the SDK task), until merged. A task of
 * the same repo under another parent task, with no wait between the two in the
 * breakdown, is independent: coded in parallel, not waited for.
 */
export async function unmergedTasks(featureId: number, exceptTaskId: number): Promise<Array<{ id: number; jiraKey: string; title: string; label: string; otherRepo?: boolean }>> {
  const out: Array<{ id: number; jiraKey: string; title: string; label: string; otherRepo?: boolean }> = []
  const self = getTaskRow(exceptTaskId)
  const tasks = listTasks(featureId)
  const code = tasks.filter((t) => t.mode === 'code' && !t.uiMockup && t.id !== exceptTaskId)
  // Merged by now? A PR'd task is read from GitHub first.
  const open = async (t: (typeof tasks)[number]): Promise<string> => {
    if (t.state === 'merged') return ''
    if (t.state === 'pushed' || t.state === 'pr' || t.state === 'committed') {
      const { pr } = await syncTaskPr(t.id)
      if (pr?.merged) return ''
      return pr?.state === 'open' ? `PR #${pr.number} chưa merge` : t.state === 'committed' ? 'chưa push, chưa có PR' : 'chưa có PR'
    }
    return t.state === 'new' && !t.worktree ? 'chưa làm' : 'đang làm, chưa PR'
  }
  const seen = new Set<number>()
  // Only work that stacks on a parent branch waits on the previous task; improve tasks split from master independently.
  const kind = getFeature(featureId)?.kind
  if (self && kind !== 'improve' && kind !== 'investigate') {
    const mine = [self.jiraKey, ...taskLinks(self.basis).extraKeys].filter(Boolean)
    const declared = taskLinks(self.basis).waitFor
    const apart = await independence(featureId)
    for (const t of code.filter((x) => x.repoId === self.repoId)) {
      const cut = UNMERGED.includes(t.state) || (t.state === 'new' && t.worktree)
      if (!cut) continue
      if (!t.keys.some((k) => declared.includes(k)) && apart(mine, t.keys)) continue
      const label = await open(t)
      if (label) out.push({ id: t.id, jiraKey: t.jiraKey, title: t.title, label })
      seen.add(t.id)
    }
  }
  for (const key of self ? taskLinks(self.basis).waitFor : []) {
    const t = code.find((x) => x.keys.includes(key))
    if (!t) {
      out.push({ id: 0, jiraKey: key, title: '', label: 'được đợi nhưng chưa có task code — tạo task đó, hoặc bỏ khỏi «Đợi task» nếu đã xong ngoài module' })
      continue
    }
    if (seen.has(t.id)) continue
    const label = await open(t)
    // Declared wait on another repo's task (often the SDK before the app): can become «đi cùng» from the dialog.
    if (label) out.push({ id: t.id, jiraKey: key, title: t.title, label: `${getRepo(t.repoId)?.name ?? ''} — ${label}`, otherRepo: t.repoId !== self?.repoId })
  }
  return out
}

const mockupSyncedAt = ((globalThis as { __mockupSyncedAt?: Map<number, number> }).__mockupSyncedAt ??= new Map())

/**
 * UI-mockup tasks: the user may open and merge their PR from any state (the
 * app never commits a mockup on its own, so it can sit at "ready" with only
 * tests left). Their PR is read too, at most once a minute each, so a merged
 * one is marked done instead of waiting on the user forever.
 */
export async function syncMockupPrs(tasks: Array<{ id: number; uiMockup?: boolean; branch: string; baseRef: string; worktree: string; state: string }>): Promise<void> {
  const now = Date.now()
  // Code tasks too, while at «ready»: a turn that changed nothing (review points all declined…) leaves no commit to approve.
  const due = tasks.filter((t) => t.branch && (t.uiMockup ? !['merged', 'new', 'running', 'reviewing'].includes(t.state) : t.state === 'ready') && now - (mockupSyncedAt.get(t.id) ?? 0) > 60_000)
  for (const t of due) mockupSyncedAt.set(t.id, now)
  await Promise.all(due.map(async (t) => {
    if (t.state === 'ready') await (t.uiMockup ? settleMockup(t) : settleReady(t)).catch(() => {})
    await syncTaskPr(t.id).catch(() => null)
  }))
}

/**
 * A mockup turn that left nothing to commit (only its snapshot tests / images,
 * which never go in) on a branch already pushed: there is no commit to approve,
 * so the task stands where its branch does — pushed (then PR / merged).
 */
/**
 * A code task at «ready» with nothing to commit: there is no commit to approve, so it stands where its branch does —
 * commits not pushed yet → «committed»; all on origin → «pushed» (then its open PR makes it «pr»).
 */
export async function settleReady(t: { id: number; branch: string; baseRef: string; worktree: string; state: string; uiMockup?: boolean }): Promise<void> {
  if (t.uiMockup || t.state !== 'ready' || !t.worktree || !t.branch) return
  const { keep } = splitCommittable(await changes(t.worktree), false)
  if (keep.length) return
  const onOrigin = await refExists(t.worktree, `refs/remotes/origin/${t.branch}`)
  const ahead = onOrigin ? await unpushed(t.worktree, t.branch, t.baseRef) : []
  if (onOrigin && !ahead.length) {
    patchTask(t.id, { state: 'pushed' })
    await syncTaskPr(t.id).catch(() => null)
  } else if (onOrigin) patchTask(t.id, { state: 'committed' })
}

async function settleMockup(t: { id: number; branch: string; baseRef: string; worktree: string }) {
  if (!t.worktree || !(await refExists(t.worktree, `refs/remotes/origin/${t.branch}`))) return
  const { keep } = splitCommittable(await changes(t.worktree), true)
  if (keep.length || (await unpushed(t.worktree, t.branch, t.baseRef)).length) return
  patchTask(t.id, { state: 'pushed' })
}
