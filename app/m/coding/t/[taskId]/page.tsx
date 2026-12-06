import { notFound } from 'next/navigation'
import { connection } from 'next/server'

import { getReviewConfig } from '@/lib/modules/code-review/config'
import { featureRepos, isItemKind } from '@/lib/modules/coding/model'
import { codingTick, ensureCodingTicker, listTurns } from '@/lib/modules/coding/runner'
import { getFeature, getTaskRow, toTask } from '@/lib/modules/coding/store'
import { patchBasis } from '@/lib/modules/coding/runner'
import { ModuleGate } from '@/lib/modules/gate'
import { isModuleEnabled } from '@/lib/modules/state'

import { TaskScreen } from './task'

export default async function TaskPage({ params, searchParams }: { params: Promise<{ taskId: string }>; searchParams: Promise<{ start?: string }> }) {
  await connection()
  if (!isModuleEnabled('coding')) return <ModuleGate id="coding">{null}</ModuleGate>
  ensureCodingTicker()
  await codingTick()
  const row = getTaskRow(Number((await params).taskId))
  if (!row) notFound()
  // An impact scan's result opened: read — it leaves the work page's banner.
  if (row.mode === 'impact' && row.state === 'reported' && !/"seen":true/.test(row.basis)) patchBasis(row.id, { seen: true })
  const f = getFeature(row.featureId)
  if (!f) notFound()
  return (
    <ModuleGate id="coding">
      <TaskScreen feature={{ id: f.id, jiraKey: f.jiraKey, title: f.title, kind: isItemKind(f.kind) ? f.kind : 'feature', repos: featureRepos(f).map((r) => ({ repoId: r.repoId, name: getReviewConfig().repos.find((x) => x.id === r.repoId)?.name ?? r.repoId })) }} initial={{ task: toTask(row), turns: await listTurns(row.id) }} autoStart={(await searchParams).start === '1'} />
    </ModuleGate>
  )
}
