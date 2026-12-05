import { notFound } from 'next/navigation'
import { connection } from 'next/server'

import { codingTick, ensureCodingTicker } from '@/lib/modules/coding/runner'
import { getFeature } from '@/lib/modules/coding/store'
import { ModuleGate } from '@/lib/modules/gate'
import { isModuleEnabled } from '@/lib/modules/state'

import { ChangesScreen } from '../changes'

/** A work's change requests: every one raised so far, and a new one. */
export default async function ChangesPage({ params }: { params: Promise<{ id: string }> }) {
  await connection()
  if (!isModuleEnabled('coding')) return <ModuleGate id="coding">{null}</ModuleGate>
  ensureCodingTicker()
  await codingTick()
  const f = getFeature(Number((await params).id))
  if (!f) notFound()
  return (
    <ModuleGate id="coding">
      <ChangesScreen feature={{ id: f.id, jiraKey: f.jiraKey, title: f.title }} />
    </ModuleGate>
  )
}
