import 'server-only'

import { getBatch } from '@/lib/batch/store'

import { getReviewConfig } from '../code-review/config'
import { countRefs } from './drive'
import { type ItemKind, STEPS_OF, type StepId, type StepStatus, currentStep, featureRepos, isItemKind, isLibraryRepo, parseSteps, stepStatuses, withoutSpecs } from './model'
import type { TaskView } from './store'
import { readTeam } from './team'
import { openTeamTasks, planCounts, teamPlan } from './team-model'
import { staleSteps } from './stale'
import { scanChain } from './chain'
import { mergeNoMockup, mockupGaps } from './mockup-gaps'
import { addChain, addGaps, staleLabel } from './stale-label'

type FeatureRow = Parameters<typeof featureRepos>[0] & { id: number; kind: string; status: string; steps: string; folder: string }

/**
 * Where a work item stands in its steps — the same reading as its own page:
 * this machine's tasks plus teammates' (their status files), approvals and
 * skips from everyone, the Jira batch.
 */
export async function featureProgress(f: FeatureRow, tasks: TaskView[]): Promise<{ status: Record<StepId, StepStatus>; current: StepId; index: number; total: number; teamTasks: number; flag: { label: string; loud: boolean; tip: string } | null; scanWait: boolean; mockupMissing: number; mockupUnplaced: number }> {
  const kind: ItemKind = isItemKind(f.kind) ? f.kind : 'feature'
  const own = parseSteps(f.steps)
  const team = await readTeam(f.folder).catch(() => [])
  const steps = {
    ...own,
    approvedAnalysis: own.approvedAnalysis ?? team.map((t) => t.approvedAnalysis).find(Boolean),
    skipped: Object.assign({}, ...team.map((t) => t.skipped ?? {}), own.skipped ?? {}),
    noMockup: mergeNoMockup([own.noMockup, ...team.map((t) => t.noMockup)]),
    noTdd: Object.assign({}, ...team.map((t) => t.noTdd ?? {}), own.noTdd ?? {}) as NonNullable<typeof own.noTdd>,
    noSpec: Object.assign({}, ...team.map((t) => t.noSpec ?? {}), own.noSpec ?? {}) as NonNullable<typeof own.noSpec>,
  }
  const repos = getReviewConfig().repos
  const localRepoId = (name: string) => repos.find((r) => r.name.toLowerCase() === name.toLowerCase())?.id ?? ''
  const theirs = openTeamTasks(team, tasks.filter((t) => !t.handedBack).map((t) => t.fromTeam).filter(Boolean)).map((t) => ({ ...t, repoId: localRepoId(t.repo) }))
  const batch = steps.jiraPlan ? getBatch(steps.jiraPlan.batchId) : null
  const noSpec = Object.keys(steps.noSpec).map(localRepoId).filter(Boolean)
  const docTasks = withoutSpecs(tasks, noSpec)
  // A subtask whose parent task is left out cannot be made (no parent on Jira): not counted as waiting either.
  const off = new Set((batch?.items ?? []).filter((i) => !i.include).map((i) => i.id))
  const rows = (batch?.items ?? []).filter((i) => i.include && !(i.parentId === null && i.existingKey) && !(i.parentId && off.has(i.parentId)))
  const stale: Awaited<ReturnType<typeof staleSteps>> = await staleSteps(f as never, docTasks, Boolean(steps.approvedAnalysis)).catch(() => ({}))
  const gaps = kind === 'feature' || kind === 'improve' ? await mockupGaps(f as never, docTasks, steps.noMockup).catch(() => []) : []
  addGaps(stale, gaps)
  const chain = await scanChain(f as never, false).catch(() => [])
  const scanWait = chain.some((c) => c.scanWait)
  addChain(stale, chain)
  const status = stepStatuses({
    stale,
    // No breakdown here: a teammate's (their file) counts — the step is the work's, not this machine's.
    jira: batch ? { total: rows.length, created: rows.filter((i) => i.key).length } : (() => { const p = teamPlan(team); return p ? planCounts(p.rows) : undefined })(),
    kind,
    status: f.status,
    refs: await countRefs(f.folder),
    steps,
    repos: featureRepos(f).map((r) => r.repoId),
    noTdd: Object.keys(steps.noTdd).map(localRepoId).filter(Boolean),
    noSpec,
    appRepos: featureRepos(f).filter((r) => !isLibraryRepo(repos.find((x) => x.id === r.repoId)?.name ?? '')).map((r) => r.repoId),
    tasks: [
      ...tasks.map((t) => ({ mode: t.mode, state: t.casesPrev ?? t.state, repoId: t.repoId, published: Boolean(t.publish?.pageId && t.publish.hash), approved: t.docStage === 'publish', docKind: t.docKind, uiMockup: t.uiMockup })),
      ...theirs.map((t) => ({ mode: t.mode as TaskView['mode'], state: t.state as TaskView['state'], repoId: t.repoId, published: t.published, approved: t.approved, docKind: (t.docKind === 'spec' ? 'spec' : 'tdd') as 'spec' | 'tdd', uiMockup: t.uiMockup })),
    ],
  })
  const order = STEPS_OF[kind]
  // The first step not finished, in order — as the work's page opens on.
  const current = currentStep(kind, status)
  const here = (stale as Partial<Record<StepId, { count: number; what: string[] }>>)[current]
  const flag = here?.what.length ? { ...staleLabel(here.what), tip: here.what.join('\n') } : null
  const unplaced = gaps.filter((g) => g.unplaced.length).length
  return { status, current, index: order.indexOf(current) + 1, total: order.length, teamTasks: theirs.length, flag, scanWait, mockupMissing: gaps.length - unplaced, mockupUnplaced: unplaced }
}
