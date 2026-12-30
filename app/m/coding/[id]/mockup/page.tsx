import fs from 'node:fs/promises'
import path from 'node:path'
import { notFound } from 'next/navigation'
import { connection } from 'next/server'

import { getRepo } from '@/lib/modules/code-review/config'
import { mergeNoMockup, mockupGaps } from '@/lib/modules/coding/mockup-gaps'
import { mockupActivity } from '@/lib/modules/coding/mockup-activity'
import { parseSteps, withoutSpecs } from '@/lib/modules/coding/model'
import { ensureCodingTicker, peerSketches, sketchSlug, sketchesOf } from '@/lib/modules/coding/runner'
import { getFeature, getTaskRow, listMessages, listTasks, toTask } from '@/lib/modules/coding/store'
import { noSpecRepos, readTeam } from '@/lib/modules/coding/team'
import { ModuleGate } from '@/lib/modules/gate'
import { isModuleEnabled } from '@/lib/modules/state'

import { MockupScreen } from './mockup'

/** One screen to mock up: what it is, what exists already, the user's note and images for the agent. */
export default async function MockupPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ repo?: string; screen?: string; why?: string }> }) {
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
  // An empty list in the description (not written yet, or none found) reads from the analysis — as the work page lists them.
  const fromSpec = spec?.result?.screens ?? []
  const screen = (fromSpec.length ? fromSpec : tasks.find((t) => t.mode === 'analyze')?.result?.screens ?? []).find((s) => low(s.name) === low(name))
  if (!screen || !app) notFound()
  const own = parseSteps(f.steps)
  const team = await readTeam(f.folder).catch(() => [])
  const noMockup = mergeNoMockup([own.noMockup, ...team.map((t) => t.noMockup)])
  const gapOf = (await mockupGaps(f, withoutSpecs(tasks, await noSpecRepos(f)), noMockup).catch(() => [])).find((g) => g.repoId === repoId && low(g.screen) === low(name))
  const gap = Boolean(gapOf)
  // The functional description's agent asked to put this screen's images in: running / waiting its turn.
  const specTask = tasks.find((t) => t.mode === 'doc' && t.docKind === 'spec' && t.repoId === repoId)
  const placing = (() => {
    if (!specTask || !gapOf?.unplaced.length) return null
    const msgs = listMessages(specTask.id)
    const ask = [...msgs].reverse().find((m) => m.role === 'user' && m.body.startsWith('[Mockup chốt]') && m.body.includes(`«${gapOf.screen}»`))
    if (!ask) return null
    const after = msgs.filter((m) => m.id > ask.id && m.role === 'agent')
    const state = ask.state === 'queued' ? 'queued' : after.some((m) => m.state === 'running') ? 'running' : after.some((m) => m.state === 'done') ? 'done' : after.length ? 'failed' : 'running'
    return { taskId: specTask.id, state } as const
  })()
  const skipped = (noMockup[app] ?? []).includes(low(name))
  // This screen's images: the chosen ones and the layouts proposed (by its slug in the mockup task).
  const mockTask = tasks.find((t) => t.uiMockup && t.repoId === repoId && t.state !== 'merged')
  // Screens the agent drew under names of its own: tied when clearly the same, else offered here to the user.
  const { alignMockupScreens } = await import('@/lib/modules/coding/mockup-screens')
  const mockTasks = tasks.filter((t) => t.uiMockup && t.repoId === repoId)
  const loose = mockTasks.flatMap((t) => alignMockupScreens(t.id).map((l) => ({ ...l, taskId: t.id })))
  const fresh = mockTasks.map((t) => toTask(getTaskRow(t.id)!))
  const { mockupSlugs } = await import('@/lib/modules/coding/mockup-screens')
  const slug = mockTasks.flatMap((t) => mockupSlugs(t.id)).find((o) => low(o.screen) === low(name))?.slug
  const allFiles = await fs.readdir(path.join(f.folder, 'docs', 'mockups')).catch(() => [] as string[])
  const looseShown = slug ? [] : loose.map((l) => ({ ...l, image: allFiles.filter((n) => n.startsWith(`${l.slug}`) && /\.(png|jpe?g)$/i.test(n)).sort()[0] ?? '' }))
  const files = slug ? (await fs.readdir(path.join(f.folder, 'docs', 'mockups')).catch(() => [] as string[])).filter((n) => n.startsWith(`${slug}.`) || n.startsWith(`${slug}_`) || n.startsWith(`${slug}--`)).sort() : []
  // The layout sketch of this screen (before any code), and whether one is being drawn now.
  const sketchOf = mockTask ? listMessages(mockTask.id).some((m) => m.role === 'user' && m.state === 'queued' && m.body.includes(`slug=${sketchSlug(app, screen.name)} `)) : false
  const sketch = mockTask ? sketchesOf(getTaskRow(mockTask.id)?.basis ?? '')[sketchSlug(app, screen.name)] ?? null : null
  // Being drawn / waiting in line (read from the task's messages — the turn's log may not be set up yet).
  const act = mockupActivity(tasks)[`${repoId}:${low(screen.name)}`]
  const sketching: false | 'running' | 'queued' = act?.state === 'sketching' ? 'running' : act?.state === 'queued' && sketchOf ? 'queued' : false
  // The other app's chosen sketches: kept in direction here (same name first).
  const peers = peerSketches(f.id, repoId)
    .map((p) => ({ app: p.app, repoId: p.repoId, screen: p.screen, option: p.option.option, title: p.option.title, file: p.option.file, frames: p.frames.length, same: low(p.screen) === low(screen.name) }))
    .sort((x, y) => Number(y.same) - Number(x.same))
  // The mockup agent ended its turn asking the user something about this screen.
  const mt = mockTask ? toTask(getTaskRow(mockTask.id)!) : null
  // Sketch questions left behind once the screen went on to be coded: no longer asked for.
  const lastAt = sketch?.thread?.at(-1)?.at
  const coded = Boolean(mockTask && lastAt && listMessages(mockTask.id).some((m) => m.role === 'user' && m.body.startsWith(`[Mockup] Màn: ${screen.name}`) && m.createdAt * 1000 > Date.parse(lastAt)))
  // Sent to be coded after the sketch's last change (chosen / states / answer): nothing left to do on the sketch.
  const codedSince = Boolean(mockTask && sketch?.at && listMessages(mockTask.id).some((m) => m.role === 'user' && m.body.startsWith(`[Mockup] Màn: ${screen.name}`) && m.createdAt * 1000 > Date.parse(sketch.at)))
  // The screen's images are shots of the coded mockup: the sketch changed after they were taken → they are behind it
  // until the mockup is coded again (nothing redraws them on its own).
  const { fileVersions } = await import('@/lib/modules/coding/file-versions')
  const versions = await fileVersions(path.join(f.folder, 'docs', 'mockups'), files)
  const shotsAt = Math.max(0, ...Object.values(versions))
  const imagesBehind = files.length && sketch?.at && Date.parse(sketch.at) > shotsAt ? sketch.at : ''
  const codeAsk = mt && mt.state === 'question' && (act?.state === 'question' || act?.state === 'choose-mockup') ? { taskId: mt.id, question: mt.result?.question ?? '', options: mt.result?.options ?? [], summary: mt.result?.summary ?? '' } : null
  // Rules shared by the app's screens, and the ones settled after this screen was.
  const { rulesOf } = await import('@/lib/modules/coding/mockup-rules')
  const rr = mockTask ? rulesOf(getTaskRow(mockTask.id)?.basis ?? '') : { rules: [], review: {} as Record<string, string[]> }
  const mySlugs = [sketchSlug(app, screen.name), ...(slug ? [slug] : [])]
  const flagged = [...new Set(mySlugs.flatMap((s) => rr.review[s] ?? []))]
  const rules = { taskId: mockTask?.id ?? 0, all: rr.rules, pending: rr.rules.filter((r) => flagged.includes(r.id)), slugs: mySlugs }
  // The description changed after this app's mockup was merged, in a part naming this screen: what changed, and what to do.
  const { scanChain } = await import('@/lib/modules/coding/chain')
  const item = (await scanChain(f, false).catch(() => [])).find((c) => c.kind === 'act' && c.mockupChange?.repoId === repoId && c.mockupChange.screens.some((s) => low(s) === low(screen.name)))
  const mc = item?.mockupChange
  const descChange = mc
    ? { taskId: item.taskId, diff: mc.byScreen[mc.screens.find((s) => low(s) === low(screen.name))!] || mc.diff, sections: mc.sections, screens: mc.screens, coder: mc.coder }
    : null
  // The agent's check of that change (it decides whether the mockup needs redoing), and its verdict on this screen.
  const check = item?.check ? { taskId: item.taskId, state: item.check.state, error: item.check.error } : null
  const { mockupChecksOf } = await import('@/lib/modules/coding/mockup-check')
  const lastCheck = mockupChecksOf(f.id, repoId)
    .map((c) => ({ c, v: c.screens.find((s) => low(s.screen) === low(screen.name)) }))
    .find((x) => x.v)
  const verdict = lastCheck?.v && !lastCheck.c.seen ? { taskId: lastCheck.c.taskId, verdict: lastCheck.v.verdict, why: lastCheck.v.why, changes: lastCheck.v.changes, at: lastCheck.c.at, acted: lastCheck.c.acted } : null
  return (
    <ModuleGate id="coding">
      <MockupScreen
        check={check}
        verdict={verdict}
        changed={q.why === 'changed' || Boolean(descChange)}
        descChange={descChange}
        redo={act && (act.state === 'review' || act.state === 'not-started') ? { taskId: act.taskId, state: act.state } : null}
        feature={{ id: f.id, jiraKey: f.jiraKey, title: f.title }}
        app={{ repoId, name: app }}
        screen={screen}
        status={skipped ? 'skipped' : gapOf?.unplaced.length ? 'unplaced' : gap ? 'missing' : 'done'}
        unplaced={gapOf?.unplaced ?? []}
        placing={placing}
        codedSince={codedSince}
        imagesBehind={imagesBehind}
        versions={versions}
        images={files}
        task={mockTask ? { id: mockTask.id, title: mockTask.title, state: mockTask.state, docCrs: mockTask.docCrs } : null}
        slug={sketchSlug(app, screen.name)}
        sketch={sketch}
        sketching={sketching}
        peers={peers}
        loose={looseShown}
        rules={rules}
        codeAsk={codeAsk}
        sketchAskDone={coded}
        shotOpts={fresh.flatMap((t) => t.result?.mockupOptions ?? []).filter((o) => o.slug === slug)}
      />
    </ModuleGate>
  )
}
