import 'server-only'

import { getBatch } from '@/lib/batch/store'
import { getRepo } from '@/lib/modules/code-review/config'

import { type TaskState, parseSteps } from './model'
import { type TaskView, getFeature, listMessages, listTasks } from './store'

/*
 * How the code tasks of a work hang together:
 * - «đi cùng» (pair): code in two repos built and tested together before
 *   either merges — the SDK change and the app code using it. Declared on
 *   either task, or read from the cases (a case that needs the other task).
 *   It does not hold the branch cut; the agents read each other's worktree.
 * - «đợi» (wait): merged before this branch is cut.
 */

export interface DepNode {
  key: string
  taskId: number | null
  title: string
  repoName: string
  state: TaskState | null
  /** The agent is only rewriting its test cases. */
  cases?: boolean
  branch: string
  worktree: string
  /** No task yet: the form to make it, prefilled. */
  createHref: string
}

export interface DepEdge {
  /** pair: undirected (a ⇄ b); wait: a waits for b. */
  kind: 'pair' | 'wait'
  a: string
  b: string
  /** Where it comes from: declared on a task, or read from a test case. */
  why: string
}

export interface FeatureDeps {
  nodes: DepNode[]
  edges: DepEdge[]
}

const keyRe = /\b[A-Z][A-Z0-9]+-\d+\b/g

/** Keys of other tasks a code task's cases name (needs, or mentioned in an older self-test line). */
function caseKeys(t: TaskView): string[] {
  const own = new Set(t.keys)
  const fromCases = (t.result?.cases ?? []).flatMap((c) => [...c.needs, ...(`${c.title} ${c.steps} ${c.setup}`.toUpperCase().match(keyRe) ?? [])])
  const fromSelf = (t.result?.selftest ?? []).flatMap((s) => s.toUpperCase().match(keyRe) ?? [])
  return [...new Set([...fromCases, ...fromSelf])].filter((k) => !own.has(k))
}

export function featureDeps(featureId: number): FeatureDeps {
  const f = getFeature(featureId)
  if (!f) return { nodes: [], edges: [] }
  const tasks = listTasks(featureId).filter((t) => t.mode === 'code' && !t.uiMockup)
  const repoName = (id: string) => getRepo(id)?.name ?? id
  const plan = parseSteps(f.steps).jiraPlan
  const items = (plan ? (getBatch(plan.batchId)?.items ?? []) : []).filter((i) => i.parentId !== null && i.key)
  const known = new Set([...tasks.flatMap((t) => t.keys), ...items.map((i) => i.key!)])
  const head = (t: TaskView) => t.keys[0] || `#${t.id}`
  const taskOf = (key: string) => tasks.find((t) => t.keys.includes(key) || head(t) === key)
  const nodes = new Map<string, DepNode>()
  // A turn running on a task that waits for commit (a question, a fix, a test run): the task is busy, not waiting.
  const live = (t: TaskView): TaskState => {
    const run = listMessages(t.id).find((m) => (m.role === 'agent' || m.role === 'review') && m.state === 'running')
    return run ? (run.role === 'review' ? 'reviewing' : 'running') : t.state
  }
  for (const t of tasks) nodes.set(head(t), { key: head(t), taskId: t.id, title: t.title, repoName: repoName(t.repoId), state: live(t), cases: !!t.casesPrev, branch: t.branch, worktree: t.worktree, createHref: '' })
  const node = (key: string, pairWith?: string): string => {
    const t = taskOf(key)
    if (t) return head(t)
    if (!nodes.has(key)) {
      const i = items.find((x) => x.key === key)
      const q = new URLSearchParams({ step: 'tasks', add: '1', key, title: i?.title ?? '', note: i?.description ?? '' })
      if (pairWith) q.set('pair', pairWith)
      nodes.set(key, { key, taskId: null, title: i?.title ?? '', repoName: i && plan ? (plan.repoByItem[i.id] ?? '') : '', state: null, branch: '', worktree: '', createHref: `/m/coding/${f.id}?${q}` })
    }
    return key
  }
  const edges: DepEdge[] = []
  const pairSeen = new Set<string>()
  const addPair = (a: string, b: string, why: string) => {
    if (a === b) return
    const id = [a, b].sort().join('|')
    if (pairSeen.has(id)) return
    pairSeen.add(id)
    edges.push({ kind: 'pair', a, b, why })
  }
  for (const t of tasks) {
    for (const k of t.pairWith) addPair(head(t), node(k, head(t)), `khai ở task ${head(t)}`)
    for (const k of caseKeys(t).filter((k) => known.has(k))) {
      const other = taskOf(k)
      // Same repo: one stacks on the other (merge order), not built together across repos.
      if (other && other.repoId === t.repoId) continue
      addPair(head(t), node(k, head(t)), `case test của ${head(t)} cần ${k}`)
    }
    for (const k of t.waitFor) edges.push({ kind: 'wait', a: head(t), b: node(k), why: `khai ở task ${head(t)}` })
  }
  return { nodes: [...nodes.values()], edges }
}

/** The code tasks a task goes with (pairs, both directions) that exist as tasks. */
export function pairedTasks(featureId: number, taskId: number): TaskView[] {
  const { nodes, edges } = featureDeps(featureId)
  const me = nodes.find((n) => n.taskId === taskId)?.key
  if (!me) return []
  const keys = edges.filter((e) => e.kind === 'pair' && (e.a === me || e.b === me)).map((e) => (e.a === me ? e.b : e.a))
  const ids = new Set(nodes.filter((n) => keys.includes(n.key) && n.taskId !== null).map((n) => n.taskId!))
  return listTasks(featureId).filter((t) => ids.has(t.id))
}
