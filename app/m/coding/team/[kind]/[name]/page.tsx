import fs from 'node:fs/promises'
import path from 'node:path'

import { notFound } from 'next/navigation'
import { connection } from 'next/server'

import { listChanges, threadsOf } from '@/lib/modules/coding/changes'
import { folderExists } from '@/lib/modules/coding/drive'
import { STEPS_OF, isItemKind } from '@/lib/modules/coding/model'
import { stripFrontMatter } from '@/lib/modules/coding/doc-storage'
import { listFeatures } from '@/lib/modules/coding/store'
import { readTeam } from '@/lib/modules/coding/team'
import { mergeReviews } from '@/lib/modules/coding/team-model'
import { sectionState, splitSections } from '@/lib/modules/coding/sections'
import { teamProgress, teamWorkDir } from '@/lib/modules/coding/team-works'
import { ModuleGate } from '@/lib/modules/gate'
import { isModuleEnabled } from '@/lib/modules/state'

import { TeamWorkView } from '../../view'

/**
 * A work in the team's shared folder, read-only: what the members' status
 * files and the folder say. Nothing is created on this machine and nothing is
 * written to the folder — joining is a separate, explicit step.
 */
export default async function TeamWorkPage({ params }: { params: Promise<{ kind: string; name: string }> }) {
  await connection()
  if (!isModuleEnabled('coding')) return <ModuleGate id="coding">{null}</ModuleGate>
  const p = await params
  const name = decodeURIComponent(p.name)
  if (!isItemKind(p.kind)) notFound()
  const kind = p.kind
  const folder = teamWorkDir(kind, name)
  if (!folder || !(await folderExists(folder))) notFound()
  const files = await readTeam(folder, true)
  const feature = await fs.readFile(path.join(folder, '_feature.md'), 'utf8').catch(() => '')
  const docsDir = path.join(folder, 'docs')
  const docNames = (await fs.readdir(docsDir).catch(() => [] as string[])).filter((n) => /^(analysis|spec-[a-z0-9-]+|tdd-[a-z0-9-]+)\.md$/.test(n)).sort((a, b) => (a === 'analysis.md' ? -1 : b === 'analysis.md' ? 1 : a.localeCompare(b)))
  const docs = await Promise.all(
    docNames.map(async (n) => {
      const raw = await fs.readFile(path.join(docsDir, n), 'utf8').catch(() => '')
      const title = /^title:\s*(.+)$/m.exec(raw.match(/^---\n[\s\S]*?\n---/)?.[0] ?? '')?.[1]?.trim()
      // Where each part stands: the latest review of any member (approved / feedback sent / rewritten since).
      const key = n === 'analysis.md' ? 'analysis' : `docs/${n}`
      const reviews = mergeReviews(...files.map((f) => f.reviews[key]))
      const parts = splitSections(raw).map((s) => ({ id: s.id, title: s.title, state: sectionState(s, reviews[s.id]), by: reviews[s.id]?.by ?? '', at: reviews[s.id]?.at ?? '' }))
      return { file: `docs/${n}`, title: title || (n === 'analysis.md' ? 'Bản phân tích yêu cầu' : n.replace(/\.md$/, '')), text: stripFrontMatter(raw).trim(), parts }
    }),
  )
  const decisions = (await fs.readdir(path.join(folder, 'decisions')).catch(() => [] as string[]))
    .filter((n) => n.endsWith('.md'))
    .sort()
    .reverse()
  const decisionList = await Promise.all(
    decisions.slice(0, 30).map(async (n) => ({ name: n, title: /^#\s+(.+)$/m.exec(stripFrontMatter(await fs.readFile(path.join(folder, 'decisions', n), 'utf8').catch(() => '')))?.[1] ?? n })),
  )
  const changes = (await listChanges(folder).catch(() => [])).map((c) => ({
    id: c.id,
    title: c.title,
    owner: c.owner,
    created: c.created,
    status: c.status,
    summary: c.summary,
    threads: threadsOf(c).map((t) => ({ id: t.id, to: t.to, topic: t.topic, status: t.status, outcome: t.outcome })),
    done: c.items.filter((i) => i.state !== 'todo').length,
    total: c.items.length,
  }))
  const local = listFeatures('all').find((f) => path.resolve(f.folder) === path.resolve(folder))
  const progress = await teamProgress(kind, folder, files)
  return (
    <ModuleGate id="coding">
      <TeamWorkView
        work={{
          kind,
          name,
          key: files.find((f) => f.feature)?.feature || /^feature:\s*(\S+)/m.exec(feature)?.[1] || name,
          title: files.find((f) => f.title)?.title || /^#\s+\S+\s+·\s+(.+)$/m.exec(feature)?.[1] || name,
          released: files.some((f) => f.status === 'released'),
          repos: files.find((f) => f.repos.length)?.repos ?? [],
          steps: STEPS_OF[kind],
          progress,
          members: files.map((f) => ({
            member: f.member,
            updatedAt: f.updatedAt,
            approvedAnalysis: f.approvedAnalysis ?? null,
            tasks: f.tasks.map((t) => ({
              id: t.id,
              mode: t.mode,
              docKind: t.docKind,
              uiMockup: t.uiMockup,
              repo: t.repo,
              jiraKey: t.jiraKey,
              title: t.title,
              note: t.note,
              branch: t.branch,
              baseRef: t.baseRef,
              state: t.state,
              summary: t.summary,
              doc: t.doc,
              published: t.published,
              costUsd: t.costUsd,
              updatedAt: t.updatedAt,
              recent: t.recent ?? [],
              cases: t.cases ?? null,
              report: t.report ?? '',
            })),
          })),
          docs,
          changes,
          decisions: decisionList,
          localId: local?.id ?? null,
        }}
      />
    </ModuleGate>
  )
}
