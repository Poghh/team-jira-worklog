import 'server-only'

import fs from 'node:fs/promises'
import path from 'node:path'

import { getReviewConfig } from '../code-review/config'
import { getCodingConfig, memberSlug } from './config'
import { folderExists } from './drive'
import { type SplitBranches, featureRepos, parseSteps } from './model'
import { planRows } from './plan-rows'
import type { SectionReview } from './sections'
import { type MateHold, getFeature, getTaskRow, insertMessage, listMessages, listTasks, patchFeature, patchTask } from './store'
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
    noSpec: steps.noSpec,
    ...(planRows(steps) ? { jiraPlan: { rows: planRows(steps)!.rows, edits: planRows(steps)!.edits } } : {}),
    ...(steps.picks ? { picks: steps.picks } : {}),
    ...(steps.mateAnswers?.length ? { mateAnswers: steps.mateAnswers } : {}),
    ...(steps.mateRequests?.length ? { mateRequests: steps.mateRequests } : {}),
    ...(steps.left ? { left: steps.left } : {}),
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
          approved: t.docStage === 'publish',
          costUsd: t.costUsd,
          updatedAt: t.updatedAt,
          fromTeam: t.fromTeam,
          ...(t.handedBack ? { handedBack: t.handedBack.at } : {}),
          ...(t.reclaimedAt ? { reclaimedAt: t.reclaimedAt } : {}),
          ...(t.fromTeam ? { takenAt: takenAtOf(t.id) } : {}),
          ...(t.state === 'question' && t.result?.question ? { ask: { text: t.result.question, options: t.result.options ?? [], at: askAtOf(t.id) } } : {}),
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
  // A temp name per write: two writes at once (several refreshes) each rename their own file, never the other's.
  const tmp = `${file}.${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`
  await fs.writeFile(tmp, JSON.stringify(body, null, 2))
  await fs.rename(tmp, file).catch(async (err) => {
    await fs.rm(tmp, { force: true }).catch(() => {})
    throw err
  })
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
 * The agent here finished a turn on this task after `at`. Only where the work is the shared document itself: that
 * turn read the teammate's text, so there is nothing left to take over. Code still has to be pulled from their push.
 */
function workedSince(taskId: number, at: string): boolean {
  if (getTaskRow(taskId)?.mode === 'code') return false
  const since = Date.parse(at) / 1000
  return listMessages(taskId).some((m) => m.role === 'agent' && m.state === 'done' && m.createdAt > since)
}

/**
 * This machine's tasks a teammate took over, as their copy stands (their status file), by task id. A copy still
 * theirs wins over one given back; `resumed`: this machine already carried on from that give-back (by the button, or by working on).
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
      const reclaimed = Date.parse(/"reclaimedAt":"([^"]*)"/.exec(mine.basis ?? '')?.[1] ?? '') || 0
      // Taken back here without waiting for them: settled, unless they worked on it again since (their app not
      // stopping it yet).
      const resumed = x.handedBack ? seen === x.handedBack || workedSince(id, x.handedBack) : reclaimed > 0 && x.updatedAt * 1000 <= reclaimed + 60_000
      out[id] = { member: m.member, state: x.state, summary: x.summary, updatedAt: x.updatedAt, handedBack: x.handedBack ?? '', resumed }
    }
  return out
}

/**
 * The owner took a task back while this machine carried it on (their status file says when): this copy is given
 * back by itself — the agent here stops, no click needed on this side. True when it just happened.
 */
export async function yieldReclaimed(taskId: number, team?: TeamFile[]): Promise<boolean> {
  const t = getTaskRow(taskId)
  if (!t?.fromTeam || /"handedBack":\{/.test(t.basis ?? '')) return false
  const f = getFeature(t.featureId)
  if (!f) return false
  const [owner, id] = t.fromTeam.split(':')
  const files = team ?? (await readTeam(f.folder).catch(() => []))
  const at = files.find((m) => m.member === owner)?.tasks.find((x) => String(x.id) === id)?.reclaimedAt
  if (!at) return false
  let basis: Record<string, unknown> = {}
  try {
    basis = JSON.parse(t.basis || '{}')
  } catch {}
  // Taken (or taken again) here after their reclaim: this machine's turn now.
  const since = Math.max(t.createdAt * 1000, Date.parse(String(basis.retakenAt ?? '')) || 0)
  if (!(Date.parse(at) > since)) return false
  patchTask(t.id, { basis: JSON.stringify({ src: {}, ...basis, handedBack: { to: owner, at } }) })
  insertMessage({ taskId: t.id, role: 'app', body: `${owner} đã nhận lại task này về máy họ — agent ở máy này dừng. Cần làm tiếp thì bấm «Nhận lại» (báo ${owner} trước).`, state: 'done' })
  return true
}

/** The turn that asked the task's open question (epoch s): an answer names it, so a newer question is not answered by an old one. */
export function askAtOf(taskId: number): number {
  return listMessages(taskId).findLast((m) => m.role === 'agent' && m.state === 'done')?.createdAt ?? 0
}

/** When this machine took a teammate's task (or took it back again after giving it back). */
function takenAtOf(taskId: number): string {
  const r = getTaskRow(taskId)
  const again = Date.parse(/"retakenAt":"([^"]*)"/.exec(r?.basis ?? '')?.[1] ?? '') || 0
  return new Date(Math.max((r?.createdAt ?? 0) * 1000, again)).toISOString()
}

/**
 * This machine's own task, taken over by a teammate after this machine last took it back: theirs now — the agent
 * here does not run until «Nhận về làm tiếp». The teammate's name, '' when not so.
 */
export async function heldByMate(taskId: number): Promise<string> {
  const t = getTaskRow(taskId)
  if (!t || t.fromTeam) return ''
  const f = getFeature(t.featureId)
  if (!f) return ''
  const me = memberSlug(getCodingConfig().member)
  const back = Date.parse(/"reclaimedAt":"([^"]*)"/.exec(t.basis ?? '')?.[1] ?? '') || 0
  for (const m of await readTeam(f.folder).catch(() => []))
    for (const x of m.tasks) if (x.fromTeam === `${me}:${t.id}` && !x.handedBack && x.takenAt && Date.parse(x.takenAt) > back) return m.member
  return ''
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

/** Apps of a work that need no functional description, by repo id: said here or by a teammate. */
export async function noSpecRepos(f: { steps: string; folder: string }): Promise<string[]> {
  const team = await readTeam(f.folder).catch(() => [])
  const names = new Set([...team.map((t) => t.noSpec), parseSteps(f.steps).noSpec].flatMap((x) => Object.keys(x ?? {})))
  return [...names].map(localRepoId).filter(Boolean)
}
