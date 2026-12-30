import 'server-only'

import { getRepo } from '../code-review/config'
import { forgeOf, noForgeMessage, reviewsForHead } from '../forge'
import { checkRuns } from '../code-review/github'
import { ticketParents } from '../code-review/jira'
import { type CiState, ciStateOf } from './ci-log'
import { splitCommittable } from './commit-rules'
import { changes, contains, refExists, shaOf, unpushed } from './git'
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
  if (!t || !f || !scope || !repo) return { pr: null, error: 'Không thấy task.' }
  // No forge set (GitHub / GitLab): what git alone can tell — a pushed branch already inside its parent is merged.
  if (!forgeOf(repo)) {
    if (t.state === 'pushed' && repo.localPath && t.branch && (await inParent(repo.localPath, t.branch, scope.target))) patchTask(t.id, { state: 'merged' })
    return { pr: null, error: noForgeMessage(repo) }
  }
  try {
    const prs = await reviewsForHead(repo, t.branch, scope.target)
    const pr = prs.find((p) => p.merged) ?? prs.find((p) => p.state === 'open') ?? prs[0] ?? null
    if (pr?.merged && t.state !== 'merged') {
      patchTask(t.id, { state: 'merged' })
      // Its review in Code review is done too: archived there by itself.
      const { archiveMergedTask } = await import('../code-review/auto-archive')
      await archiveMergedTask(repo.id, pr.number, pr.mergedAt ?? new Date().toISOString(), t.branch).catch(() => {})
    }
    else if (pr?.state === 'open' && t.state === 'pushed') patchTask(t.id, { state: 'pr' })
    // Pushed without a PR (a UI mockup), its commits then put into the parent branch by hand (merged, or folded into a
    // commit there): the branch as on origin is inside the parent's — merged. Local refs only, no fetch, no API call.
    else if (!pr && t.state === 'pushed' && repo.localPath && t.branch && (await inParent(repo.localPath, t.branch, scope.target))) patchTask(t.id, { state: 'merged' })
    return { pr, error: '' }
  } catch (err) {
    return { pr: null, error: (err as Error).message }
  }
}

async function inParent(repoPath: string, branch: string, target: string): Promise<boolean> {
  const b = `refs/remotes/origin/${branch}`
  const p = `refs/remotes/origin/${target}`
  if (!(await refExists(repoPath, b)) || !(await refExists(repoPath, p))) return false
  return (await contains(repoPath, p, b)) === true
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

const ciSeen = ((globalThis as { __ciSeen?: Map<string, { at: number; r: Promise<CiState | null> }> }).__ciSeen ??= new Map())

/**
 * CI of what a branch has on origin (as this clone last saw it), read at most once a minute per commit; a finished
 * green run is not read again for ten. Null: no CI, not on GitHub, or GitHub did not answer.
 */
export async function branchCi(repoId: string, branch: string): Promise<CiState | null> {
  const repo = getRepo(repoId)
  if (!repo?.localPath || !branch || forgeOf(repo) !== 'github') return null
  const sha = await shaOf(repo.localPath, `refs/remotes/origin/${branch}`)
  if (!sha) return null
  const hit = ciSeen.get(sha)
  if (hit) {
    const age = Date.now() - hit.at
    if (age < 60_000 || (age < 600_000 && (await hit.r)?.state === 'ok')) return hit.r
  }
  const r = checkRuns(repo.githubRepo, sha).then((x) => ciStateOf(sha, x)).catch(() => null)
  ciSeen.set(sha, { at: Date.now(), r })
  return r
}

/**
 * Two tasks of one repo that do not touch each other's chunk. By the Jira breakdown (this machine's or a
 * teammate's): their subtasks hang off different parent tasks and neither waits for the other. Keys the breakdown
 * does not have (a work brought in half-way, tasks made from existing tickets): their parents read from Jira — a
 * task's group is each key's parent, or the key itself when it is a top task (no parent, or the work's own ticket).
 * Unknown → not independent: the one-chunk-at-a-time rule holds.
 */
async function independence(featureId: number, keys: string[]): Promise<(a: string[], b: string[]) => boolean> {
  const f = getFeature(featureId)
  if (!f) return () => false
  const steps = parseSteps(f.steps)
  const rows = planRows(steps)?.rows ?? teamPlan(await readTeam(f.folder).catch(() => []))?.rows ?? []
  const g = planGraph(rows)
  const missing = keys.filter((k) => !g.has(k))
  const jira = missing.length ? await ticketParents(missing).catch(() => new Map<string, string>()) : new Map<string, string>()
  const top = new Set([f.jiraKey, ...f.jiraKey.split(/[,\s]+/)].filter(Boolean))
  const group = (k: string): string | null => {
    const p = g.get(k)
    if (p) return `plan:${p.parent}`
    if (!jira.has(k)) return null
    const parent = jira.get(k)!
    return `jira:${!parent || top.has(parent) ? k : parent}`
  }
  const after = (k: string) => g.get(k)?.after ?? []
  return (a, b) => {
    const ga = a.map(group)
    const gb = b.map(group)
    if (!a.length || !b.length || ga.some((x) => !x) || gb.some((x) => !x)) return false
    // A task's own top ticket is its group too: VT-1 (task cha) with its subtasks VT-11, VT-12 is one group.
    const own = (ks: string[], gs: (string | null)[]) => new Set([...gs, ...ks.map((k) => `jira:${k}`)])
    const sa = own(a, ga)
    if (gb.some((x) => sa.has(x!)) || b.some((k) => sa.has(`jira:${k}`))) return false
    const sb = own(b, gb)
    if (ga.some((x) => sb.has(x!))) return false
    return !a.some((k) => after(k).some((x) => b.includes(x))) && !b.some((k) => after(k).some((x) => a.includes(x)))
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
export async function unmergedTasks(featureId: number, exceptTaskId: number): Promise<Array<{ id: number; jiraKey: string; title: string; label: string; otherRepo?: boolean; sameRepo?: boolean }>> {
  const out: Array<{ id: number; jiraKey: string; title: string; label: string; otherRepo?: boolean; sameRepo?: boolean }> = []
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
    const parallel = parallelOf(self.basis)
    // Split per parent task: only tasks on the same parent branch stack on each other.
    const f = getFeature(featureId)
    const sameBase = (x: (typeof tasks)[number]) => !f || taskScope(x, f).base === taskScope(self, f).base
    const held = code.filter((x) => x.repoId === self.repoId && sameBase(x) && (UNMERGED.includes(x.state) || (x.state === 'new' && x.worktree)))
    const apart = held.length ? await independence(featureId, [...mine, ...held.flatMap((x) => x.keys)]) : () => false
    for (const t of held) {
      if (t.keys.some((k) => declared.includes(k))) {
        /* declared: waits */
      } else if (t.keys.some((k) => parallel.includes(k)) || apart(mine, t.keys)) continue
      const label = await open(t)
      if (label) out.push({ id: t.id, jiraKey: t.jiraKey, title: t.title, label, sameRepo: true })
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

/** Same-repo tasks the user said are not tied to this one (`basis.parallel`, Jira keys): coded side by side. */
export function parallelOf(basis: string | null | undefined): string[] {
  try {
    const b = JSON.parse(basis || '{}') as { parallel?: unknown }
    return Array.isArray(b.parallel) ? b.parallel.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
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
  const { besidesEmbed } = await import('./sdk-embed')
  if ((await besidesEmbed(t.worktree, splitCommittable(await changes(t.worktree), false).keep)).length) return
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
