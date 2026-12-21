import { notFound } from 'next/navigation'
import { connection } from 'next/server'

import { getReviewConfig } from '@/lib/modules/code-review/config'
import { featureRepos, isItemKind, mockupTitle } from '@/lib/modules/coding/model'
import { codingTick, ensureCodingTicker, listTurns } from '@/lib/modules/coding/runner'
import { getFeature, getTaskRow, listTasks, toTask } from '@/lib/modules/coding/store'
import { patchBasis } from '@/lib/modules/coding/runner'
import { ModuleGate } from '@/lib/modules/gate'
import { isModuleEnabled } from '@/lib/modules/state'

import { TaskScreen } from './task'
import { isRustSdk } from '@/lib/modules/coding/sdk-local'

export default async function TaskPage({ params, searchParams }: { params: Promise<{ taskId: string }>; searchParams: Promise<{ start?: string; from?: string; tab?: string }> }) {
  await connection()
  if (!isModuleEnabled('coding')) return <ModuleGate id="coding">{null}</ModuleGate>
  ensureCodingTicker()
  await codingTick()
  const id = Number((await params).taskId)
  // Nothing left to commit after the last turn: show where the branch stands, not «Chờ duyệt commit».
  const before = getTaskRow(id)
  if (before?.state === 'ready' && before.mode === 'code') await (await import('@/lib/modules/coding/pr')).settleReady(before).catch(() => {})
  const row = getTaskRow(id)
  if (!row) notFound()
  // An impact scan's result opened: read — it leaves the work page's banner.
  if (row.mode === 'impact' && row.state === 'reported' && !/"seen":true/.test(row.basis)) patchBasis(row.id, { seen: true })
  const f = getFeature(row.featureId)
  if (!f) notFound()
  return (
    <ModuleGate id="coding">
      <TaskScreen sdkRepo={!!row.worktree && row.mode === 'code' && !row.uiMockup && isRustSdk(row.worktree)} remock={row.uiMockup ? (await import('@/lib/modules/coding/chain').then((m) => m.scanChain(f, false)).catch(() => [])).some((c) => c.taskId === row.id && c.what.includes('đang mockup lại')) : false} feature={{ id: f.id, jiraKey: f.jiraKey, title: f.title, kind: isItemKind(f.kind) ? f.kind : 'feature', repos: featureRepos(f).map((r) => ({ repoId: r.repoId, name: getReviewConfig().repos.find((x) => x.id === r.repoId)?.name ?? r.repoId })) }} initial={{ task: toTask(row), turns: await listTurns(row.id) }} shownTitle={row.uiMockup ? mockupTitle(toTask(row), listTasks(f.id), getReviewConfig().repos.find((x) => x.id === row.repoId)?.name ?? '') : ''} autoStart={(await searchParams).start === '1'} openTab={(await searchParams).tab} back={backOf((await searchParams).from)} />
    </ModuleGate>
  )
}

/**
 * Where the back button goes when the task was opened from another page of the app (`?from=`): a screen's mockup
 * page comes back to that screen. Only a path inside the coding module is taken.
 */
function backOf(from?: string): { href: string; label: string } | undefined {
  if (!from || !from.startsWith('/m/coding/') || from.startsWith('//')) return undefined
  const screen = new URLSearchParams(from.split('?')[1] ?? '').get('screen')
  return { href: from, label: screen ? `Màn «${screen}»` : 'Trang trước' }
}
