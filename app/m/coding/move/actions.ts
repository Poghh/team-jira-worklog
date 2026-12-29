'use server'

import { type MoveRepo, type RemoteCheck, checkRemote, moveState, switchRemote } from '@/lib/modules/coding/move'
import { isModuleEnabled } from '@/lib/modules/state'

const OFF = { ok: false, message: 'Module Coding đang tắt.' }

/** What this machine holds that origin does not, per repo (git only, no API). */
export async function moveStateAction(): Promise<{ ok: boolean; message: string; repos?: MoveRepo[] }> {
  if (!isModuleEnabled('coding')) return OFF
  return { ok: true, message: '', repos: await moveState() }
}

/** The branches the works need, on the new URL (git ls-remote — reads only). */
export async function checkRemoteAction(repoId: string, url: string): Promise<{ ok: boolean; message: string; rows?: RemoteCheck[] }> {
  if (!isModuleEnabled('coding')) return OFF
  return checkRemote(repoId, url)
}

/** The user's confirmed click: origin of the clone pointed at the new URL. */
export async function switchRemoteAction(repoId: string, url: string): Promise<{ ok: boolean; message: string }> {
  if (!isModuleEnabled('coding')) return OFF
  return switchRemote(repoId, url)
}
