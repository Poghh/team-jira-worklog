import fs from 'node:fs/promises'
import path from 'node:path'
import { notFound } from 'next/navigation'
import { connection } from 'next/server'

import { getRepo } from '@/lib/modules/code-review/config'
import { mergeNoMockup, mockupGaps } from '@/lib/modules/coding/mockup-gaps'
import { mockupActivity } from '@/lib/modules/coding/mockup-activity'
import { parseSteps } from '@/lib/modules/coding/model'
import { ensureCodingTicker, sketchSlug, sketchesOf } from '@/lib/modules/coding/runner'
import { getFeature, getTaskRow, listMessages, listTasks } from '@/lib/modules/coding/store'
import { readTeam } from '@/lib/modules/coding/team'
import { ModuleGate } from '@/lib/modules/gate'
import { isModuleEnabled } from '@/lib/modules/state'

import { MockupScreen } from './mockup'

/** One screen to mock up: what it is, what exists already, the user's note and images for the agent. */
export default async function MockupPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ repo?: string; screen?: string }> }) {
  await connection()
  if (!isModuleEnabled('coding')) return <ModuleGate id="coding">{null}</ModuleGate>
  ensureCodingTicker()
  const f = getFeature(Number((await params).id))
  if (!f) notFound()
  const q = await searchParams
  const repoId = q.repo ?? ''
  const name = q.screen ?? ''
  const app = getRepo(repoId)?.name ?? ''
  const tasks = listTasks(f.id)
  const spec = tasks.find((t) => t.mode === 'doc' && t.docKind === 'spec' && t.repoId === repoId)
  const low = (s: string) => s.trim().toLowerCase()
  const screen = (spec?.result?.screens ?? tasks.find((t) => t.mode === 'analyze')?.result?.screens ?? []).find((s) => low(s.name) === low(name))
  if (!screen || !app) notFound()
  const own = parseSteps(f.steps)
  const team = await readTeam(f.folder).catch(() => [])
  const noMockup = mergeNoMockup([own.noMockup, ...team.map((t) => t.noMockup)])
  const gap = (await mockupGaps(f, tasks, noMockup).catch(() => [])).some((g) => g.repoId === repoId && low(g.screen) === low(name))
  const skipped = (noMockup[app] ?? []).includes(low(name))
  // This screen's images: the chosen ones and the layouts proposed (by its slug in the mockup task).
  const mockTask = tasks.find((t) => t.uiMockup && t.repoId === repoId && t.state !== 'merged')
  const slug = tasks.filter((t) => t.uiMockup && t.repoId === repoId).flatMap((t) => t.result?.mockupOptions ?? []).find((o) => low(o.screen) === low(name))?.slug
  const files = slug ? (await fs.readdir(path.join(f.folder, 'docs', 'mockups')).catch(() => [] as string[])).filter((n) => n.startsWith(`${slug}.`) || n.startsWith(`${slug}_`) || n.startsWith(`${slug}--`)).sort() : []
  // The layout sketch of this screen (before any code), and whether one is being drawn now.
  const sketchOf = mockTask ? listMessages(mockTask.id).some((m) => m.role === 'user' && m.state === 'queued' && m.body.includes(`slug=${sketchSlug(app, screen.name)} `)) : false
  const sketch = mockTask ? sketchesOf(getTaskRow(mockTask.id)?.basis ?? '')[sketchSlug(app, screen.name)] ?? null : null
  // Being drawn / waiting in line (read from the task's messages — the turn's log may not be set up yet).
  const act = mockupActivity(tasks)[`${repoId}:${low(screen.name)}`]
  const sketching: false | 'running' | 'queued' = act?.state === 'sketching' ? 'running' : act?.state === 'queued' && sketchOf ? 'queued' : false
  return (
    <ModuleGate id="coding">
      <MockupScreen
        feature={{ id: f.id, jiraKey: f.jiraKey, title: f.title }}
        app={{ repoId, name: app }}
        screen={screen}
        status={skipped ? 'skipped' : gap ? 'missing' : 'done'}
        images={files}
        task={mockTask ? { id: mockTask.id, title: mockTask.title, state: mockTask.state, docCrs: mockTask.docCrs } : null}
        slug={sketchSlug(app, screen.name)}
        sketch={sketch}
        sketching={sketching}
      />
    </ModuleGate>
  )
}
