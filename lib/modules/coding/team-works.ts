import 'server-only'

import fs from 'node:fs/promises'
import path from 'node:path'

import { listChanges, threadsOf } from './changes'
import { getCodingConfig } from './config'
import { countRefs, folderExists } from './drive'
import { type ItemKind, KIND_DIR, STEPS_OF, type StepId, type StepStatus, currentStep, isLibraryRepo, stepStatuses } from './model'
import { listFeatures } from './store'
import { readTeam } from './team'
import { type TeamFile, planCounts, teamPlan } from './team-model'

/**
 * Every work in the team's shared folder, read from the members' status files
 * — joined here or not — for "Của team": who is on it, which step it is at,
 * code merged, change requests in the air. Released works are left out. Reads
 * only.
 */

export interface TeamWork {
  kind: ItemKind
  /** Folder name under its kind's directory (the work's id in the shared folder). */
  name: string
  key: string
  title: string
  /** `left`: when that member left the work (it is no longer theirs to carry). */
  members: Array<{ member: string; updatedAt: string; tasks: number; left?: string }>
  repos: Array<{ name: string; scope?: string }>
  progress: { current: StepId; index: number; total: number; state: StepStatus; steps?: Partial<Record<StepId, StepStatus>> } | null
  code: { merged: number; total: number }
  /** Change requests not settled (scanning, talks open, items not applied). */
  changes: number
  updatedAt: string
  /** This machine has joined it: its local id. */
  localId: number | null
  /** This machine joined it, then left it. */
  localLeft: boolean
}

const KINDS = Object.keys(KIND_DIR) as ItemKind[]

export function teamWorkDir(kind: ItemKind, name: string): string | null {
  const root = getCodingConfig().driveRoot
  if (!root || !KINDS.includes(kind) || !name || name.includes('/') || name.startsWith('.')) return null
  return path.join(root, KIND_DIR[kind], name)
}

/** The step a work is at, from what the members' files say (no local data needed). */
export async function teamProgress(kind: ItemKind, folder: string, files: TeamFile[]): Promise<TeamWork['progress']> {
  if (!files.length) return null
  const repoNames = files.find((f) => f.repos.length)?.repos ?? []
  const tasks = files.flatMap((f) => f.tasks)
  const status = stepStatuses({
    kind,
    status: 'active',
    refs: await countRefs(folder),
    steps: {
      approvedAnalysis: files.map((f) => f.approvedAnalysis).find(Boolean),
      skipped: Object.assign({}, ...files.map((f) => f.skipped ?? {})),
    },
    repos: repoNames.map((r) => r.name),
    noTdd: Object.keys(Object.assign({}, ...files.map((f) => f.noTdd ?? {}))),
    noSpec: Object.keys(Object.assign({}, ...files.map((f) => f.noSpec ?? {}))),
    jira: (() => { const p = teamPlan(files); return p ? planCounts(p.rows) : undefined })(),
    appRepos: repoNames.filter((r) => !isLibraryRepo(r.name)).map((r) => r.name),
    // Repos by name here: every file names them the same.
    tasks: tasks.map((t) => ({
      mode: t.mode as never,
      state: t.state as never,
      repoId: t.repo,
      published: t.published,
      approved: t.approved,
      docKind: (t.docKind === 'spec' ? 'spec' : 'tdd') as 'spec' | 'tdd',
      uiMockup: t.uiMockup,
    })),
  })
  const order = STEPS_OF[kind]
  const current = currentStep(kind, status)
  return { current, index: order.indexOf(current) + 1, total: order.length, state: status[current], steps: status }
}

export async function listTeamWorks(): Promise<TeamWork[]> {
  const root = getCodingConfig().driveRoot
  if (!root || !(await folderExists(root))) return []
  const local = listFeatures('all')
  const out: TeamWork[] = []
  for (const kind of KINDS) {
    const dir = path.join(root, KIND_DIR[kind])
    for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue
      const folder = path.join(dir, e.name)
      const files = await readTeam(folder, true)
      const mine = local.find((f) => path.resolve(f.folder) === path.resolve(folder))
      // Released anywhere (a member's file or this machine) = done: out of the list.
      if (files.some((f) => f.status === 'released') || mine?.status === 'released') continue
      const feature = await fs.readFile(path.join(folder, '_feature.md'), 'utf8').catch(() => '')
      const key = files.find((f) => f.feature)?.feature || /^feature:\s*(\S+)/m.exec(feature)?.[1] || /^([A-Z][A-Z0-9]+-\d+)/.exec(e.name)?.[1] || e.name
      const title = files.find((f) => f.title)?.title || /^#\s+\S+\s+·\s+(.+)$/m.exec(feature)?.[1] || e.name
      const code = files.flatMap((f) => f.tasks.filter((t) => t.mode === 'code' && !t.uiMockup))
      const changes = (await listChanges(folder).catch(() => [])).filter(
        (c) => c.status === 'scanning' || threadsOf(c).some((t) => t.status !== 'agreed') || c.items.some((i) => i.state === 'todo'),
      ).length
      const st = await fs.stat(folder).catch(() => null)
      out.push({
        kind,
        name: e.name,
        key,
        title,
        members: files.map((f) => ({ member: f.member, updatedAt: f.updatedAt, tasks: f.tasks.length, left: f.left?.at })),
        repos: (files.find((f) => f.repos.length)?.repos ?? []).map((r) => ({ name: r.name, scope: r.scope })),
        progress: await teamProgress(kind, folder, files),
        code: { merged: code.filter((t) => t.state === 'merged').length, total: code.length },
        changes,
        updatedAt: files.map((f) => f.updatedAt).sort().pop() || (st ? new Date(st.mtimeMs).toISOString() : ''),
        localId: mine?.id ?? null,
        localLeft: mine?.status === 'archived',
      })
    }
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

