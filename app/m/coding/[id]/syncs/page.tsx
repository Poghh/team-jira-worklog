import { notFound } from 'next/navigation'
import { connection } from 'next/server'

import { ensureCodingTicker } from '@/lib/modules/coding/runner'
import { getFeature } from '@/lib/modules/coding/store'
import { syncHistory } from '@/lib/modules/coding/sync-history'
import { ModuleGate } from '@/lib/modules/gate'
import { isModuleEnabled } from '@/lib/modules/state'

import { SyncsScreen } from './syncs'

/** A work's syncs with master: each one, what came in, and whether it touched the work. */
export default async function SyncsPage({ params }: { params: Promise<{ id: string }> }) {
  await connection()
  if (!isModuleEnabled('coding')) return <ModuleGate id="coding">{null}</ModuleGate>
  ensureCodingTicker()
  const f = getFeature(Number((await params).id))
  if (!f) notFound()
  return (
    <ModuleGate id="coding">
      <SyncsScreen feature={{ id: f.id, jiraKey: f.jiraKey, title: f.title }} entries={await syncHistory(f)} />
    </ModuleGate>
  )
}
