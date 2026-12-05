import { connection } from 'next/server'

import { checkClaude } from '@/lib/modules/code-review/claude'
import { getReviewConfig, getTemplates } from '@/lib/modules/code-review/config'
import { getCodingConfig } from '@/lib/modules/coding/config'
import { isItemKind } from '@/lib/modules/coding/model'
import { codingTick, ensureCodingTicker } from '@/lib/modules/coding/runner'
import { featureCost, listFeatures, listTasksOf } from '@/lib/modules/coding/store'
import { ModuleGate } from '@/lib/modules/gate'
import { isModuleEnabled } from '@/lib/modules/state'

import { CodingHome } from './home'

export default async function CodingPage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  await connection()
  if (!isModuleEnabled('coding')) return <ModuleGate id="coding">{null}</ModuleGate>
  ensureCodingTicker()
  await codingTick()

  const features = listFeatures('all')
  const tasks = listTasksOf(features.map((f) => f.id))
  const repos = getReviewConfig().repos.map((r) => ({ id: r.id, name: r.name }))

  return (
    <ModuleGate id="coding">
      <CodingHome
        claude={await checkClaude()}
        config={getCodingConfig()}
        repos={repos}
        templates={getTemplates().map((t) => ({ id: t.id, name: t.name }))}
        features={features.map((f) => ({
          id: f.id,
          kind: isItemKind(f.kind) ? f.kind : 'feature',
          status: f.status,
          jiraKey: f.jiraKey,
          title: f.title,
          repo: repos.find((r) => r.id === f.repoId)?.name ?? f.repoId,
          baseRef: f.baseRef,
          updatedAt: f.updatedAt,
          cost: featureCost(f.id),
        }))}
        tasks={tasks}
        view={(await searchParams).view ?? ''}
      />
    </ModuleGate>
  )
}
