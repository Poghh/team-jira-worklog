import 'server-only'

import fs from 'node:fs/promises'
import path from 'node:path'

import { getReviewConfig } from '../code-review/config'
import { getCodingConfig, memberSlug } from './config'
import { folderExists } from './drive'
import { type SplitBranches, featureRepos, parseSteps } from './model'
import { planRows } from './plan-rows'
import type { SectionReview } from './sections'
import { type MateHold, getFeature, getTaskRow, listMessages, listTasks, patchFeature } from './store'
import { TEAM_VERSION, type TeamFile, type TeamTask, mergeReviews, parseTeamFile } from './team-model'

type FeatureRow = NonNullable<ReturnType<typeof getFeature>>

const repoName = (id: string) => getReviewConfig().repos.find((r) => r.id === id)?.name ?? id
export const localRepoId = (name: string) => getReviewConfig().repos.find((r) => r.name.toLowerCase() === name.toLowerCase())?.id ?? ''

/** A doc task's document as the team names it: its path in the shared folder. */
export function sharedDocKey(feature: { folder: string }, file: string): string {
  return path.relative(feature.folder, file).split(path.sep).join('/')
}

/**
 * This member's picture of the work → status/<member>.json, beside the
 * human-readable status/<member>.md. Only this machine writes it.
 */
export async function writeTeamFile(featureId: number, docPathOf: (f: FeatureRow, t: ReturnType<typeof listTasks>[number]) => string) {
  const f = getFeature(featureId)
  const cfg = getCodingConfig()
  if (!f?.folder || !cfg.member || !(await folderExists(f.folder))) return
  const me = memberSlug(cfg.member)
  const steps = parseSteps(f.steps)
  const tasks = listTasks(f.id)
  // Local doc reviews are keyed by task id; the team keys them by the document's path.
  const reviews: TeamFile['reviews'] = {}
  for (const [key, set] of Object.entries(steps.sectionReviews ?? {})) {
    if (key === 'analysis') reviews.analysis = set
    const m = /^doc:(\d+)$/.exec(key)
    const t = m ? tasks.find((x) => x.id === Number(m[1])) : undefined
    if (t) reviews[sharedDocKey(f, docPathOf(f, t))] = set
  }
  // testing.ts reads git and the runner: loaded here only, not at module load.
  const { sharedCases } = await import('./testing')
  const body: TeamFile = {
    version: TEAM_VERSION,
    member: me,
    feature: f.jiraKey,
    kind: f.kind,
    title: f.title,
    status: f.status,
    updatedAt: new Date().toISOString(),
    repos: featureRepos(f).map((r) => ({ name: repoName(r.repoId), baseRef: r.baseRef, ...(r.scope ? { scope: r.scope } : {}) })),
    approvedAnalysis: steps.approvedAnalysis,
    skipped: steps.skipped as TeamFile['skipped'],
    noMockup: steps.noMockup,
    noTdd: steps.noTdd,
    ...(planRows(steps) ? { jiraPlan: { rows: planRows(steps)!.rows, edits: planRows(steps)!.edits } } : {}),
    ...(steps.picks ? { picks: steps.picks } : {}),
    ...(steps.planDone ? { planDone: steps.planDone } : {}),
    reviews,
    ...(steps.split ? { split: { at: steps.split.at, by: steps.split.by, parents: steps.split.parents.map((p) => ({ ...p, branches: Object.fromEntries(Object.entries(p.branches).map(([id, b]) => [repoName(id), b])) })) } } : {}),
    tasks: tasks
      .filter((t) => t.mode !== 'impact')
      .map(
        (t): TeamTask => ({
          id: t.id,
          mode: t.mode,
          docKind: t.docKind,
          uiMockup: t.uiMockup,
          bug: t.bug,
          repo: repoName(t.repoId),
          jiraKey: t.jiraKey,
          title: t.title,
          note: t.note,
          branch: t.branch,
          baseRef: t.baseRef,
          state: t.casesPrev ?? t.state,
          summary: t.result?.summary ?? '',
          doc: t.mode === 'doc' ? sharedDocKey(f, docPathOf(f, t)) : '',
          published: Boolean(t.publish?.pageId && t.publish.hash),
          ...(t.publish?.pageId && t.publish.hash ? { publishHash: t.publish.hash, publishPage: { url: t.publish.url, title: t.publish.title, version: t.publish.version } } : {}),
          costUsd: t.costUsd,
          updatedAt: t.updatedAt,
          fromTeam: t.fromTeam,
          ...(t.handedBack ? { handedBack: t.handedBack.at } : {}),
          ...(t.mode === 'code' && t.keys.length ? { keys: t.keys } : {}),
          recent: listMessages(t.id)
            .filter((m) => (m.role === 'user' || m.role === 'agent') && m.state !== 'running' && (m.body || m.message))
            .slice(-6)
            .map((m) => ({ role: m.role, text: (m.body || m.message).replace(/\s+/g, ' ').slice(0, 600), at: m.createdAt })),
          ...(t.mode === 'code' && !t.uiMockup ? { cases: sharedCases(t, getTaskRow(t.id)?.basis) } : {}),
          ...(t.mode === 'investigate' && t.result?.report ? { report: t.result.report.slice(0, 20_000) } : {}),
        }),
      ),
  }
  await fs.mkdir(path.join(f.folder, 'status'), { recursive: true })
  const file = path.join(f.folder, 'status', `${me}.json`)
  // Write then rename: Drive never syncs a half-written file.
  await fs.writeFile(`${file}.tmp`, JSON.stringify(body, null, 2))
  await fs.rename(`${file}.tmp`, file)
}

/**
 * Versions of a document teammates published (their status files): its owner's when this machine took it over, and
 * theirs when a teammate took over this machine's — the same text as one of them is on Confluence, at that page version.
 */
export async function teamPublishes(folder: string, t: { id: number; fromTeam: string }): Promise<Array<{ by: string; hash: string; page?: { url: string; version: number } }>> {
  const me = memberSlug(getCodingConfig().member)
  const [owner, id] = t.fromTeam ? t.fromTeam.split(':') : ['', '']
  return (await readTeam(folder).catch(() => [])).flatMap((m) =>
    m.tasks.filter((x) => x.publishHash && ((m.member === owner && String(x.id) === id) || x.fromTeam === `${me}:${t.id}`)).map((x) => ({ by: m.member, hash: x.publishHash!, page: x.publishPage })),
  )
}

/**
 * This machine's tasks a teammate took over, as their copy stands (their status file), by task id. A copy still
 * theirs wins over one given back; `resumed`: this machine already carried on from that give-back.
 */
export function mateHolds(team: TeamFile[], tasks: Array<{ id: number; basis?: string }>): Record<number, MateHold> {
  const me = memberSlug(getCodingConfig().member)
  const out: Record<number, MateHold> = {}
  for (const m of team)
    for (const x of m.tasks) {
      const id = x.fromTeam.startsWith(`${me}:`) ? Number(x.fromTeam.slice(me.length + 1)) : 0
      const mine = id ? tasks.find((t) => t.id === id) : undefined
      if (!mine) continue
      const prev = out[id]
      if (prev && !prev.handedBack) continue
      const seen = /"handBackSeen":"([^"]*)"/.exec(mine.basis ?? '')?.[1] ?? ''
      out[id] = { member: m.member, state: x.state, summary: x.summary, updatedAt: x.updatedAt, handedBack: x.handedBack ?? '', resumed: Boolean(x.handedBack && seen === x.handedBack) }
    }
  return out
}

/** Teammates' files for this work (not this member's own, unless `all`). */
export async function readTeam(folder: string, all = false): Promise<TeamFile[]> {
  if (!folder) return []
  const me = all ? '\u0000' : memberSlug(getCodingConfig().member)
  let names: string[] = []
  try {
    names = (await fs.readdir(path.join(folder, 'status'))).filter((n) => n.endsWith('.json'))
  } catch {
    return []
  }
  const out: TeamFile[] = []
  for (const n of names) {
    const t = parseTeamFile(await fs.readFile(path.join(folder, 'status', n), 'utf8').catch(() => ''))
    if (t && t.member !== me && `${t.member}.json` === n) out.push(t)
  }
  return out
}

/** A document's part reviews: this machine's and every teammate's, the latest per part. */
export async function reviewsFor(f: FeatureRow, localKey: string, sharedKey: string): Promise<Record<string, SectionReview>> {
  const mine = parseSteps(f.steps).sectionReviews?.[localKey]
  const team = await readTeam(f.folder)
  return mergeReviews(mine, ...team.map((t) => t.reviews[sharedKey]))
}

/**
 * "One branch per parent task" set (or turned off) by a teammate later than here: taken in, repo names mapped to
 * this machine's repos (a repo this machine lacks is left out). Tasks here keep their parent branch; the user moves
 * them in the box. True when the local copy changed.
 */
export function absorbTeamSplit(f: FeatureRow, team: TeamFile[]): boolean {
  const steps = parseSteps(f.steps)
  const newest = team.map((m) => m.split).filter((x): x is NonNullable<TeamFile['split']> => Boolean(x)).sort((a, b) => b.at.localeCompare(a.at))[0]
  if (!newest || (steps.split && steps.split.at >= newest.at)) return false
  const split: SplitBranches = {
    at: newest.at,
    by: newest.by,
    parents: newest.parents
      .map((p) => ({ ...p, branches: Object.fromEntries(Object.entries(p.branches).flatMap(([name, b]) => (localRepoId(name) ? [[localRepoId(name), b]] : []))) }))
      .filter((p) => Object.keys(p.branches).length),
  }
  patchFeature(f.id, { steps: JSON.stringify({ ...steps, split }) })
  return true
}
