import { notFound } from 'next/navigation'
import { connection } from 'next/server'

import { codingTick, ensureCodingTicker } from '@/lib/modules/coding/runner'
import { getFeature } from '@/lib/modules/coding/store'
import { ModuleGate } from '@/lib/modules/gate'
import { isModuleEnabled } from '@/lib/modules/state'

import { ChangeDetailScreen } from '../../changes'

/** One change request: what changed, what it touches, its items to apply. */
export default async function ChangePage({ params }: { params: Promise<{ id: string; cr: string }> }) {
  await connection()
  if (!isModuleEnabled('coding')) return <ModuleGate id="coding">{null}</ModuleGate>
  ensureCodingTicker()
  await codingTick()
  const p = await params
  const f = getFeature(Number(p.id))
  if (!f || !/^CR-\d+-[\w-]+$/.test(p.cr)) notFound()
  return (
    <ModuleGate id="coding">
      <ChangeDetailScreen feature={{ id: f.id, jiraKey: f.jiraKey, title: f.title }} base={p.cr} />
    </ModuleGate>
  )
}
