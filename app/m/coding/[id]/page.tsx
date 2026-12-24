import { notFound } from 'next/navigation'
import { connection } from 'next/server'

import { getReviewConfig } from '@/lib/modules/code-review/config'
import { codingTick, ensureCodingTicker, refreshStatus } from '@/lib/modules/coding/runner'
import { featureRepos, featureSources, isItemKind, isLibraryRepo, parseSteps, stepStatuses, withoutSpecs } from '@/lib/modules/coding/model'
import { getBatch } from '@/lib/batch/store'
import { branchPrefixOf, getCodingConfig, isShared, memberSlug } from '@/lib/modules/coding/config'
import { countRefs } from '@/lib/modules/coding/drive'
import { syncMockupPrs, syncTaskPrSoft } from '@/lib/modules/coding/pr'
import { featureCost, getFeature, getTaskRow, listTasks, patchFeature } from '@/lib/modules/coding/store'
import { absorbTeamSplit, localRepoId, mateHolds, readTeam, yieldReclaimed } from '@/lib/modules/coding/team'
import { listChanges } from '@/lib/modules/coding/changes'
import { planCounts, teamPlan, teamTaskViews } from '@/lib/modules/coding/team-model'
import { staleSteps } from '@/lib/modules/coding/stale'
import { refreshDocStage } from '@/lib/modules/coding/doc-stage'
import { scanChain } from '@/lib/modules/coding/chain'
import { mergeNoMockup, mockupGaps } from '@/lib/modules/coding/mockup-gaps'
import { mockupActivity } from '@/lib/modules/coding/mockup-activity'
import { addChain, addGaps, addPlanEdits } from '@/lib/modules/coding/stale-label'
import { absorbTeamPlanDone, openPlanEdits } from '@/lib/modules/coding/plan-rows'
import { ModuleGate } from '@/lib/modules/gate'
import { isModuleEnabled } from '@/lib/modules/state'

import { FeatureView } from './feature'
import type { LeftMate } from './leave'

export default async function FeaturePage({ params }: { params: Promise<{ id: string }> }) {
  await connection()
  if (!isModuleEnabled('coding')) return <ModuleGate id="coding">{null}</ModuleGate>
  ensureCodingTicker()
  await codingTick()
  const f = getFeature(Number((await params).id))
  if (!f) notFound()
  const repo = getReviewConfig().repos.find((r) => r.id === f.repoId)
  // PRs into the feature branch: merged ones unlock the next task branch.
  await Promise.all(listTasks(f.id).filter((t) => t.state === 'pushed' || t.state === 'pr').map((t) => syncTaskPrSoft(t.id)))
  await syncMockupPrs(listTasks(f.id))
  // Documents a teammate may have published (taken over either way): on Confluence when the text is their version.
  await Promise.all(listTasks(f.id).filter((t) => t.mode === 'doc').map((t) => refreshDocStage(t.id).catch(() => null)))
  let tasks = listTasks(f.id)
  const refs = await countRefs(f.folder)
  const kind = isItemKind(f.kind) ? f.kind : 'feature'
  // Teammates' status files: their approvals and skipped steps count here too, their tasks show beside ours.
  const team = await readTeam(f.folder)
  // Tasks taken over here that their owner took back meanwhile: given back by themselves.
  let yielded = false
  for (const t of tasks.filter((x) => x.fromTeam && !x.handedBack)) if (await yieldReclaimed(t.id, team).catch(() => false)) yielded = true
  if (yielded) {
    tasks = listTasks(f.id)
    void refreshStatus(f.id).catch(() => {})
  }
  // Breakdown proposals a teammate decided: taken in here first.
  const splitTaken = absorbTeamSplit(f, team)
  const own = absorbTeamPlanDone(f.id, parseSteps(getFeature(f.id)!.steps), team) || splitTaken ? parseSteps(getFeature(f.id)!.steps) : parseSteps(f.steps)
  const steps = {
    ...own,
    approvedAnalysis: own.approvedAnalysis ?? team.map((t) => t.approvedAnalysis).find(Boolean),
    skipped: Object.assign({}, ...team.map((t) => t.skipped ?? {}), own.skipped ?? {}),
    noMockup: mergeNoMockup([own.noMockup, ...team.map((t) => t.noMockup)]),
    noTdd: Object.assign({}, ...team.map((t) => t.noTdd ?? {}), own.noTdd ?? {}) as NonNullable<typeof own.noTdd>,
    noSpec: Object.assign({}, ...team.map((t) => t.noSpec ?? {}), own.noSpec ?? {}) as NonNullable<typeof own.noSpec>,
  }
  const noSpec = Object.keys(steps.noSpec).map(localRepoId).filter(Boolean)
  // Teammates who left the work since this machine last looked: their handover and what they worked on.
  const me = memberSlug(getCodingConfig().member)
  const leftMates: LeftMate[] = team
    .filter((m) => m.left && own.leftSeen?.[m.member] !== m.left.at)
    .map((m) => ({
      member: m.member,
      at: m.left!.at,
      note: m.left!.note,
      tasks: m.tasks
        // Scans and change requests are app bookkeeping; a task taken from a third member went back to them.
        .filter((t) => t.mode !== 'impact' && t.mode !== 'change' && (!t.fromTeam || t.fromTeam.startsWith(`${me}:`)))
        .map((t) => ({ id: t.id, title: t.title, jiraKey: t.jiraKey, mode: t.mode, state: t.state, branch: t.branch, summary: t.summary, repoId: localRepoId(t.repo), ...(t.fromTeam ? { mine: Number(t.fromTeam.slice(me.length + 1)) } : {}) })),
    }))
  // This machine's tasks a teammate took over (or gave back): shown on their rows.
  const holds = mateHolds(team, tasks.map((t) => ({ id: t.id, basis: getTaskRow(t.id)?.basis })))
  // Teammates' tasks as their files say, taken over or not: their status keeps showing here.
  const teamTasks = teamTaskViews(
    team,
    tasks.filter((t) => !t.handedBack).map((t) => t.fromTeam).filter(Boolean),
  ).map((t) => ({ ...t, repoId: localRepoId(t.repo) }))
  // The Jira batch: how many rows, how many already created.
  const batch = steps.jiraPlan ? getBatch(steps.jiraPlan.batchId) : null
  const rows = (batch?.items ?? []).filter((i) => i.include && !(i.parentId === null && i.existingKey))
  // Documents changed since they were approved / published (a change request applied…): those steps are to review again.
  const stale: Awaited<ReturnType<typeof staleSteps>> = await staleSteps(f, withoutSpecs(tasks, noSpec), Boolean(steps.approvedAnalysis)).catch(() => ({}))
  // What changed up the chain and has not reached the tasks made from it yet (chain.ts): those steps are not current either.
  const chain = await scanChain(f, false).catch(() => [])
  // The ticker may have started a turn while this page was being read: the steps show it at work, not as it stood before.
  tasks = listTasks(f.id)
  // Screens of the descriptions with no mockup yet: the description step is not done until they have one (or need none).
  const gaps = kind === 'feature' || kind === 'improve' ? await mockupGaps(f, withoutSpecs(tasks, noSpec), steps.noMockup).catch(() => []) : []
  addGaps(stale, gaps)
  addChain(stale, chain)
  const planEdits = openPlanEdits(own, team)
  addPlanEdits(stale, planEdits.edits.length, planEdits.from)
  const statusInput = {
    // No breakdown here: a teammate's (their file) counts — the step is the work's, not this machine's.
    jira: batch ? { total: rows.length, created: rows.filter((i) => i.key).length } : (() => { const p = teamPlan(team); return p ? planCounts(p.rows) : undefined })(),
    kind,
    status: f.status,
    refs,
    steps,
    repos: featureRepos(f).map((r) => r.repoId),
    noTdd: Object.keys(steps.noTdd).map(localRepoId).filter(Boolean),
    noSpec,
    appRepos: featureRepos(f).filter((r) => !isLibraryRepo(getReviewConfig().repos.find((x) => x.id === r.repoId)?.name ?? '')).map((r) => r.repoId),
    tasks: [
      ...tasks.map((t) => ({ mode: t.mode, state: t.casesPrev ?? t.state, repoId: t.repoId, published: Boolean(t.publish?.pageId && t.publish.hash), approved: t.docStage === 'publish', docKind: t.docKind, uiMockup: t.uiMockup })),
      ...teamTasks.map((t) => ({ mode: t.mode as (typeof tasks)[number]['mode'], state: t.state as (typeof tasks)[number]['state'], repoId: t.repoId, published: t.published, approved: t.approved, docKind: (t.docKind === 'spec' ? 'spec' : 'tdd') as 'spec' | 'tdd', uiMockup: t.uiMockup , mine: false })),
    ],
  }
  const status = stepStatuses({ ...statusInput, stale })
  // As it stood before documents changed: steps reached once stay open (warned), not locked again.
  const now = stepStatuses(statusInput)
  // Done once stays reached: a task going back to work (a requirement change, a cases rewrite, a review) or a
  // Jira row added does not lock the steps after it again — they only warn.
  const once = new Set(own.reached ?? [])
  const fresh = (Object.keys(now) as Array<keyof typeof now>).filter((s) => now[s] === 'done' && !once.has(s))
  if (fresh.length) patchFeature(f.id, { steps: JSON.stringify({ ...own, reached: [...once, ...fresh] }) })
  const reached = Object.fromEntries((Object.keys(now) as Array<keyof typeof now>).map((s) => [s, once.has(s) || fresh.includes(s) ? 'done' : now[s]])) as typeof now
  return (
    <ModuleGate id="coding">
      <FeatureView
        steps={steps}
        status={status}
        reached={reached}
        feature={{ id: f.id, status: f.status, kind: isItemKind(f.kind) ? f.kind : 'feature', repos: featureRepos(f).map((r) => ({ ...r, name: getReviewConfig().repos.find((x) => x.id === r.repoId)?.name ?? r.repoId, prefix: branchPrefixOf(getCodingConfig(), r.repoId) })), sources: featureSources(f), jiraKey: f.jiraKey, title: f.title, repo: repo?.name ?? f.repoId, repoId: f.repoId, baseRef: f.baseRef, folder: f.folder, shared: isShared(getCodingConfig(), f.folder), canShare: Boolean(getCodingConfig().driveRoot), cost: featureCost(f.id), refs, split: own.split?.parents.length ? own.split : undefined }}
        tasks={tasks.map((t) => (holds[t.id] ? { ...t, mateHold: holds[t.id] } : t)).map((t) => {
          if (t.mode !== 'doc' || !t.fromTeam || t.publish?.pageId || t.docStage !== 'published') return t
          const [by, id] = t.fromTeam.split(':')
          const page = team.find((m) => m.member === by)?.tasks.find((x) => String(x.id) === id)?.publishPage
          return page ? { ...t, mateDoc: { by, ...page } } : t
        })}
        teamTasks={teamTasks}
        leftMates={leftMates}
        stale={stale}
        chain={chain}
        mockupGaps={gaps}
        mockupActivity={mockupActivity(tasks)}
        changesPending={(await listChanges(f.folder)).reduce((n, c) => n + c.items.filter((i) => i.state === 'todo' && !i.waitDocs?.length).length, 0)}
      />
    </ModuleGate>
  )
}
