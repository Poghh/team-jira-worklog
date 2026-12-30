import { connection } from 'next/server'

import { ModuleGate } from '@/lib/modules/gate'
import { isModuleEnabled } from '@/lib/modules/state'

import { MoveView } from './view'

/** Moving the repos to another git server (GitHub → GitLab, or back): before and after the admin moves the branches. */
export default async function MovePage() {
  await connection()
  if (!isModuleEnabled('coding')) return <ModuleGate id="coding">{null}</ModuleGate>
  return <MoveView />
}
