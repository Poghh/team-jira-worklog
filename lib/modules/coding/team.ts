import 'server-only'

import fs from 'node:fs/promises'
import path from 'node:path'

import { getReviewConfig } from '../code-review/config'
import { getCodingConfig, memberSlug } from './config'
import { folderExists } from './drive'
import { featureRepos, parseSteps } from './model'
import { planRows } from './plan-rows'
import type { SectionReview } from './sections'
import { getFeature, getTaskRow, listMessages, listTasks } from './store'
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
          approved: t.docStage === 'publish',
          costUsd: t.costUsd,
          updatedAt: t.updatedAt,
          fromTeam: t.fromTeam,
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

/** Teammates' files for this work (not this member's own, unless `all`). */
/** A document taken over from a teammate (fromTeam "member:id"): the version they published, as their status file says. */
export async function mateDoc(folder: string, fromTeam: string): Promise<{ by: string; hash: string; page?: TeamTask['publishPage'] } | undefined> {
  const [by, id] = fromTeam.split(':')
  const x = (await readTeam(folder).catch(() => [])).find((m) => m.member === by)?.tasks.find((t) => String(t.id) === id)
  return x?.publishHash ? { by, hash: x.publishHash, page: x.publishPage } : undefined
}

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


