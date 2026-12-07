import 'server-only'

import { getBatch } from '@/lib/batch/store'

import { getReviewConfig } from '../code-review/config'
import { countRefs } from './drive'
import { type ItemKind, STEPS_OF, type StepId, type StepStatus, featureRepos, isItemKind, isLibraryRepo, parseSteps, stepStatuses } from './model'
import type { TaskView } from './store'
import { readTeam } from './team'
import { openTeamTasks } from './team-model'
import { staleSteps } from './stale'
import { scanChain } from './chain'
import { mergeNoMockup, mockupGaps } from './mockup-gaps'

type FeatureRow = Parameters<typeof featureRepos>[0] & { id: number; kind: string; status: string; steps: string; folder: string }

/**
 * Where a work item stands in its steps — the same reading as its own page:
 * this machine's tasks plus teammates' (their status files), approvals and
 * skips from everyone, the Jira batch.
 */
export async function featureProgress(f: FeatureRow, tasks: TaskView[]): Promise<{ status: Record<StepId, StepStatus>; current: StepId; index: number; total: number; teamTasks: number; reReview: boolean; scanWait: boolean; mockupGaps: number }> {
  const kind: ItemKind = isItemKind(f.kind) ? f.kind : 'feature'
  const own = parseSteps(f.steps)
  const team = await readTeam(f.folder).catch(() => [])
  const steps = {
    ...own,
    approvedAnalysis: own.approvedAnalysis ?? team.map((t) => t.approvedAnalysis).find(Boolean),
    skipped: Object.assign({}, ...team.map((t) => t.skipped ?? {}), own.skipped ?? {}),
    noMockup: mergeNoMockup([own.noMockup, ...team.map((t) => t.noMockup)]),
  }
  const repos = getReviewConfig().repos
  const localRepoId = (name: string) => repos.find((r) => r.name.toLowerCase() === name.toLowerCase())?.id ?? ''
  const theirs = openTeamTasks(team, tasks.map((t) => t.fromTeam).filter(Boolean)).map((t) => ({ ...t, repoId: localRepoId(t.repo) }))
  const batch = steps.jiraPlan ? getBatch(steps.jiraPlan.batchId) : null
  const rows = (batch?.items ?? []).filter((i) => i.include && !(i.parentId === null && i.existingKey))
  const stale: Awaited<ReturnType<typeof staleSteps>> = await staleSteps(f as never, tasks, Boolean(steps.approvedAnalysis)).catch(() => ({}))
  const gaps = kind === 'feature' || kind === 'improve' ? await mockupGaps(f as never, tasks, steps.noMockup).catch(() => []) : []
  if (gaps.length) stale.spec = { count: gaps.length, what: gaps.map((g) => `Thiếu mockup: «${g.screen}» (${g.app})`) }
  const chain = await scanChain(f as never, false).catch(() => [])
  const scanWait = chain.some((c) => c.scanWait)
  for (const c of chain.filter((x) => !x.scanWait && x.kind !== 'checked')) {
    const cur = stale[c.step] ?? { count: 0, what: [] }
    stale[c.step] = { count: cur.count + 1, what: [...cur.what, `${c.title}: ${c.what}`] }
  }
  const status = stepStatuses({
    stale,
    jira: batch ? { total: rows.length, created: rows.filter((i) => i.key).length } : undefined,
    kind,
    status: f.status,
    refs: await countRefs(f.folder),
    steps,
    repos: featureRepos(f).map((r) => r.repoId),
    appRepos: featureRepos(f).filter((r) => !isLibraryRepo(repos.find((x) => x.id === r.repoId)?.name ?? '')).map((r) => r.repoId),
    tasks: [
      ...tasks.map((t) => ({ mode: t.mode, state: t.state, repoId: t.repoId, published: Boolean(t.publish?.pageId && t.publish.hash), docKind: t.docKind })),
      ...theirs.map((t) => ({ mode: t.mode as TaskView['mode'], state: t.state as TaskView['state'], repoId: t.repoId, published: t.published, docKind: (t.docKind === 'spec' ? 'spec' : 'tdd') as 'spec' | 'tdd' })),
    ],
  })
  const order = STEPS_OF[kind]
  // The step that needs the user first, else the first not finished — as the work's page opens on.
  const current = order.find((x) => status[x] === 'waiting') ?? order.find((x) => status[x] !== 'done' && status[x] !== 'skipped') ?? order[order.length - 1]
  return { status, current, index: order.indexOf(current) + 1, total: order.length, teamTasks: theirs.length, reReview: Boolean((stale as Partial<Record<StepId, unknown>>)[current]) && !(current === 'spec' && gaps.length === stale.spec?.count), scanWait, mockupGaps: gaps.length }
}
