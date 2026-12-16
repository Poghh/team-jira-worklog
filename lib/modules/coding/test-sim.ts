import 'server-only'

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { getCodingConfig } from './config'
import { getTaskRow, runningAgents } from './store'

const run = promisify(execFile)

/*
 * Agents run unit tests on a simulator of their own (Settings → Coding, destination per repo),
 * never on the one the user works with. When an agent's turn ends, that simulator is shut
 * down — unless another agent of the same repo is still running on it. Only simulators named
 * «Agent …» are ever shut down, so a destination pointing at the user's own device is left alone.
 */

/** The simulator name in an xcodebuild -destination, when it is one kept for agents. */
export function agentSimName(destination: string): string {
  const name = /name=([^,]+)/.exec(destination)?.[1]?.trim() ?? ''
  return /^agent\b/i.test(name) ? name : ''
}

/** Shut down the agents' test simulator of this task's repo, if booted and no other agent of the repo still runs. */
export async function releaseTestSim(taskId: number) {
  const task = getTaskRow(taskId)
  if (!task || task.mode !== 'code' || !task.repoId) return
  const cfg = getCodingConfig()
  const name = agentSimName(cfg.repoTests[task.repoId]?.destination || cfg.destination)
  if (!name) return
  if (runningAgents().some((m) => m.taskId !== taskId && getTaskRow(m.taskId)?.repoId === task.repoId)) return
  try {
    const { stdout } = await run('xcrun', ['simctl', 'list', 'devices', 'booted', '-j'], { timeout: 20_000 })
    const devices = Object.values((JSON.parse(stdout) as { devices: Record<string, Array<{ name: string; udid: string }>> }).devices).flat()
    for (const d of devices.filter((x) => x.name === name)) await run('xcrun', ['simctl', 'shutdown', d.udid], { timeout: 60_000 })
  } catch {}
}
