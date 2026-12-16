import { connection } from 'next/server'

import { checkClaude } from '@/lib/modules/code-review/claude'
import { getReviewConfig, getTemplates } from '@/lib/modules/code-review/config'
import { getCodingConfig, isShared } from '@/lib/modules/coding/config'
import { featureRepos, isItemKind, parseSteps } from '@/lib/modules/coding/model'
import { syncMockupPrs } from '@/lib/modules/coding/pr'
import { codingTick, ensureCodingTicker } from '@/lib/modules/coding/runner'
import { featureProgress } from '@/lib/modules/coding/progress'
import { listChanges, threadsOf } from '@/lib/modules/coding/changes'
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
  // A UI-mockup PR merged on GitHub: the task is done, not waiting on the user.
  await syncMockupPrs(listTasksOf(features.filter((f) => f.status !== 'released').map((f) => f.id)))
  const tasks = listTasksOf(features.map((f) => f.id))
  const repos = getReviewConfig().repos.map((r) => ({ id: r.id, name: r.name }))

  return (
    <ModuleGate id="coding">
      <CodingHome
        claude={await checkClaude()}
        config={getCodingConfig()}
        repos={repos}
        templates={getTemplates().map((t) => ({ id: t.id, name: t.name }))}
        features={await Promise.all(features.map(async (f) => ({
          id: f.id,
          kind: isItemKind(f.kind) ? f.kind : 'feature',
          status: f.status,
          jiraKey: f.jiraKey,
          title: f.title,
          repo: repos.find((r) => r.id === f.repoId)?.name ?? f.repoId,
          // Every repo the work touches (iOS Lite, Lite SDK, iOS Classic…), by name.
          repos: featureRepos(f).map((r) => repos.find((x) => x.id === r.repoId)?.name ?? r.repoId),
          baseRef: f.baseRef,
          updatedAt: f.updatedAt,
          cost: featureCost(f.id),
          request: f.kind === 'request' ? parseSteps(f.steps).request : undefined,
          shared: isShared(getCodingConfig(), f.folder),
          // Where it stands in its steps (released / archived ones need no reading of the shared folder).
          // Change requests still in the air: the work is back on them, whatever step it was at.
          changes: f.status === 'released'
            ? []
            : (await listChanges(f.folder).catch(() => []))
                .map((c) => {
                  const open = threadsOf(c).filter((t) => t.status !== 'agreed').length
                  const todo = c.items.filter((i) => i.state === 'todo' && i.kind === 'doc').length
                  const what = c.status === 'scanning' ? 'đang phân tích ảnh hưởng' : open ? `${open} trao đổi với team chưa chốt` : todo ? `${todo} mục tài liệu chưa áp dụng` : ''
                  return { id: c.id, base: c.base, title: c.title, what }
                })
                .filter((c) => c.what),
          progress: f.status === 'released' ? null : await featureProgress(f, tasks.filter((t) => t.featureId === f.id)).then((p) => ({ current: p.current, index: p.index, total: p.total, state: p.status[p.current], flag: p.flag, mockupMissing: p.mockupMissing, mockupUnplaced: p.mockupUnplaced, scan: p.scanWait ? 'wait' as const : tasks.some((t) => t.featureId === f.id && t.mode === 'impact' && t.state === 'running') ? 'running' as const : tasks.some((t) => t.featureId === f.id && t.mode === 'impact' && !t.seen && !t.impactCr && t.state === 'reported' && (t.result?.followups.length ?? 0) > 0) ? 'done' as const : tasks.some((t) => t.featureId === f.id && t.mode === 'impact' && !t.seen && !t.impactCr && t.state === 'reported') ? 'clean' as const : undefined })).catch(() => null),
        })))}
        tasks={tasks}
        view={(await searchParams).view ?? ''}
      />
    </ModuleGate>
  )
}
