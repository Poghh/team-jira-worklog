import 'server-only'

import fs from 'node:fs/promises'
import path from 'node:path'

import { getRepo } from '../code-review/config'
import { stripFrontMatter } from './doc-storage'
import { featureRepos, isLibraryRepo } from './model'
import { mockupSlugs } from './mockup-screens'
import { docPath } from './runner'
import type { TaskView, getFeature } from './store'

type FeatureRow = NonNullable<ReturnType<typeof getFeature>>

export interface MockupGap {
  repoId: string
  app: string
  screen: string
  /** Final images of the screen that exist but the description does not show yet ('' = none made). */
  unplaced: string[]
}

const low = (s: string) => s.trim().toLowerCase()

/** "Không cần mockup" from this machine and teammates', together. */
export function mergeNoMockup(list: Array<Record<string, string[]> | undefined>): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const m of list) for (const [app, names] of Object.entries(m ?? {})) out[app] = [...new Set([...(out[app] ?? []), ...names.map(low)])]
  return out
}

/**
 * Screens of a work's functional descriptions that still have no mockup: per
 * app, each screen the description lists, unless the user said it needs none.
 * A screen has one when its final image (chosen design, no "--option") is in
 * docs/mockups/ and the description shows it — or the description already
 * carries an image named after the screen (brought in by hand).
 */
export async function mockupGaps(f: FeatureRow, tasks: TaskView[], noMockup: Record<string, string[]> = {}): Promise<MockupGap[]> {
  if (!f.folder) return []
  const files = (await fs.readdir(path.join(f.folder, 'docs', 'mockups')).catch(() => [] as string[])).filter((n) => /\.(png|jpe?g)$/i.test(n) && !n.includes('--'))
  const out: MockupGap[] = []
  for (const fr of featureRepos(f)) {
    const app = getRepo(fr.repoId)?.name ?? ''
    if (!app || isLibraryRepo(app)) continue
    const spec = tasks.find((t) => t.mode === 'doc' && t.docKind === 'spec' && t.repoId === fr.repoId)
    // An empty list in the description reads from the analysis, this app's screens only (as the mockup page lists them).
    const fromSpec = spec?.result?.screens ?? []
    const screens = fromSpec.length ? fromSpec : (tasks.find((t) => t.mode === 'analyze')?.result?.screens ?? []).filter((x) => !x.app || low(x.app) === low(app))
    if (!spec || !screens.length) continue
    const text = stripFrontMatter(await fs.readFile(docPath(f, spec as never), 'utf8').catch(() => ''))
    const images = [...text.matchAll(/!\[([^\]]*)\]\((mockups\/[^)]+)\)/g)].map((m) => ({ alt: low(m[1]), file: m[2].slice('mockups/'.length) }))
    // Screen → image name prefix, from the mockup tasks of this app.
    const slugs = tasks.filter((t) => t.uiMockup && t.repoId === fr.repoId).flatMap((t) => mockupSlugs(t.id))
    const skip = (noMockup[app] ?? []).map(low)
    for (const sc of screens) {
      if (skip.includes(low(sc.name))) continue
      const mine = slugs.filter((o) => low(o.screen) === low(sc.name)).map((o) => o.slug)
      const finals = files.filter((n) => mine.some((slug) => n.startsWith(`${slug}.`) || n.startsWith(`${slug}_`)))
      const shown = finals.some((n) => images.some((i) => i.file === n)) || images.some((i) => i.alt.includes(low(sc.name)))
      if (!shown) out.push({ repoId: fr.repoId, app, screen: sc.name, unplaced: finals })
    }
  }
  return out
}
