import 'server-only'

import fs from 'node:fs/promises'
import path from 'node:path'

import { stripFrontMatter } from './doc-storage'
import { docFingerprint } from './drive'
import type { StepId } from './model'
import { docPath } from './runner'
import { sectionState, splitSections } from './sections'
import { type TaskView, type getFeature, getTaskRow } from './store'
import { readTeam, reviewsFor, sharedDocKey, teamPublishes } from './team'

type FeatureRow = NonNullable<ReturnType<typeof getFeature>>

export interface StaleStep {
  /** How many parts / documents need reading again. */
  count: number
  /** Said to the user: what changed since it was approved / published. */
  what: string[]
  /** The document tasks to open to approve the changed parts. */
  tasks?: number[]
}

/** A document task's parts not approved as they stand now (0: all approved, or no text yet). */
export async function docPartsToApprove(f: FeatureRow, taskId: number): Promise<number> {
  const t = getTaskRow(taskId)
  if (!t || !f.folder) return 0
  const file = docPath(f, t as never)
  const text = stripFrontMatter(await fs.readFile(file, 'utf8').catch(() => '')).trim()
  if (!text) return 0
  const reviews = await reviewsFor(f, `doc:${t.id}`, sharedDocKey(f, file))
  return splitSections(text).filter((p) => sectionState(p, reviews[p.id]) !== 'ok').length
}

/**
 * Steps that were done but whose document changed since (a change request
 * applied, feedback, a teammate's edit): the analysis with parts no longer as
 * approved; a functional description / TDD whose text is not what was
 * published. Such a step is to be reviewed again before the next ones go on.
 */
export async function staleSteps(f: FeatureRow, tasks: TaskView[], approvedAnalysis: boolean): Promise<Partial<Record<StepId, StaleStep>>> {
  const out: Partial<Record<StepId, StaleStep>> = {}
  if (!f.folder) return out
  if (approvedAnalysis) {
    const raw = await fs.readFile(path.join(f.folder, 'docs', 'analysis.md'), 'utf8').catch(() => '')
    if (raw) {
      const reviews = await reviewsFor(f, 'analysis', 'analysis')
      const parts = splitSections(raw).filter((p) => sectionState(p, reviews[p.id]) !== 'ok')
      if (parts.length) out.analyze = { count: parts.length, what: parts.map((p) => p.title) }
    }
  }
  // A document taken over from a teammate was published by them: its version on Confluence is theirs (team file).
  const takenOver = tasks.filter((x) => x.mode === 'doc' && x.fromTeam && !(x.publish?.pageId && x.publish.hash))
  const team = takenOver.length ? await readTeam(f.folder).catch(() => []) : []
  const published = [
    ...tasks.filter((x) => x.mode === 'doc' && x.publish?.pageId && x.publish.hash).map((t) => ({ t, hash: t.publish!.hash, by: '' })),
    ...takenOver.flatMap((t) => {
      const [who, id] = t.fromTeam.split(':')
      const hash = team.find((m) => m.member === who)?.tasks.find((x) => String(x.id) === id)?.publishHash
      return hash ? [{ t, hash, by: who }] : []
    }),
  ]
  for (const { t, hash, by } of published) {
    const file = docPath(f, t as never)
    const text = stripFrontMatter(await fs.readFile(file, 'utf8').catch(() => '')).trim()
    if (!text) continue
    const now = await docFingerprint(f.folder, text)
    // A teammate who took the document over (or its owner) published this very text since.
    if (now === hash || (await teamPublishes(f.folder, t)).some((x) => x.hash === now)) continue
    const reviews = await reviewsFor(f, `doc:${t.id}`, sharedDocKey(f, file))
    const parts = splitSections(text).filter((p) => sectionState(p, reviews[p.id]) !== 'ok')
    const step: StepId = t.docKind === 'spec' ? 'spec' : 'tdd'
    const cur = out[step] ?? { count: 0, what: [] }
    out[step] = { count: cur.count + Math.max(1, parts.length), what: [...cur.what, `${t.title}: ${parts.length ? `${parts.length} phần chưa duyệt lại` : 'đã đổi'} — chưa đăng lại Confluence${by ? ` (bản đang trên Confluence do ${by} đăng)` : ''}`], tasks: [...(cur.tasks ?? []), t.id] }
  }
  // Parts the user edited by hand and has not had the agent check yet.
  for (const t of tasks.filter((x) => x.mode === 'doc' || x.mode === 'analyze')) {
    let edits: Array<{ title: string }> = []
    try {
      edits = (JSON.parse(getTaskRow(t.id)?.basis || '{}') as { manualEdits?: Array<{ title: string }> }).manualEdits ?? []
    } catch {}
    if (!edits.length) continue
    const step: StepId = t.mode === 'analyze' ? 'analyze' : t.docKind === 'spec' ? 'spec' : 'tdd'
    const cur = out[step] ?? { count: 0, what: [] }
    out[step] = { count: cur.count + edits.length, what: [...cur.what, `${t.mode === 'analyze' ? 'Bản phân tích' : t.title}: ${edits.length} phần sửa tay chưa nhờ agent check`], tasks: [...new Set([...(cur.tasks ?? []), t.id])] }
  }
  return out
}
