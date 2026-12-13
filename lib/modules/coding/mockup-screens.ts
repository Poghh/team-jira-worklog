import 'server-only'

import { getTaskRow, listTasks, patchTask } from './store'

/*
 * A mockup turn may draw more screens than the one asked, under names of its
 * own ("Hộp thoại thư mục" for "Màn Chat / Cài đặt — hộp thoại khi lưu thư mục").
 * Each image prefix (slug) is tied to a screen of the app's functional
 * description: by name when it clearly is one, else by the user's pick — kept in
 * the mockup task's basis.screenMap and written into its result, so every page
 * that looks a screen's images up by name finds them.
 */

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

/** The spec screen a name the agent wrote clearly is: the same, or one starts with the other (a name cut short). One match only. */
export function matchScreen(name: string, screens: string[]): string | undefined {
  const n = norm(name)
  if (!n) return undefined
  const same = screens.filter((s) => norm(s) === n)
  if (same.length === 1) return same[0]
  const pre = screens.filter((s) => {
    const x = norm(s)
    return x.startsWith(n) || n.startsWith(x)
  })
  return pre.length === 1 ? pre[0] : undefined
}

function mapOf(basis: string): Record<string, string> {
  try {
    return (JSON.parse(basis || '{}') as { screenMap?: Record<string, string> }).screenMap ?? {}
  } catch {
    return {}
  }
}

function specScreens(featureId: number, repoId: string): string[] {
  const tasks = listTasks(featureId)
  const spec = tasks.find((t) => t.mode === 'doc' && t.docKind === 'spec' && t.repoId === repoId)
  // An empty list in the description reads from the analysis (as the work page lists them).
  const fromSpec = spec?.result?.screens ?? []
  return (fromSpec.length ? fromSpec : tasks.find((t) => t.mode === 'analyze')?.result?.screens ?? []).map((s) => s.name)
}

/**
 * The mockup task's result with each option's screen set to its spec screen
 * (map first, then a clear name match, remembered). Returns what is still not
 * tied to any screen.
 */
export function alignMockupScreens(taskId: number): Array<{ slug: string; screen: string; title: string }> {
  const row = getTaskRow(taskId)
  if (!row?.uiMockup) return []
  let result: { mockupOptions?: Array<Record<string, unknown>> } & Record<string, unknown>
  try {
    result = JSON.parse(row.result || '{}')
  } catch {
    return []
  }
  const opts = Array.isArray(result.mockupOptions) ? result.mockupOptions : []
  if (!opts.length) return []
  const screens = specScreens(row.featureId, row.repoId)
  const map = mapOf(row.basis)
  let changed = false
  let mapped = false
  for (const o of opts) {
    const slug = String(o.slug ?? '')
    const name = String(o.screen ?? '')
    const to = (map[slug] && screens.includes(map[slug]) ? map[slug] : undefined) ?? matchScreen(name, screens)
    if (!to) continue
    if (map[slug] !== to) {
      map[slug] = to
      mapped = true
    }
    if (name !== to) {
      if (!o.agentScreen) o.agentScreen = name
      o.screen = to
      changed = true
    }
  }
  if (changed || mapped) {
    let basis: Record<string, unknown> = {}
    try {
      basis = JSON.parse(getTaskRow(taskId)?.basis || '{}')
    } catch {}
    patchTask(taskId, { ...(changed ? { result: JSON.stringify(result) } : {}), ...(mapped ? { basis: JSON.stringify({ src: {}, ...basis, screenMap: map }) } : {}) })
  }
  const loose = new Map<string, { slug: string; screen: string; title: string }>()
  for (const o of opts) {
    const slug = String(o.slug ?? '')
    if (!screens.includes(String(o.screen ?? '')) && slug && !loose.has(slug)) loose.set(slug, { slug, screen: String(o.screen ?? ''), title: String(o.title ?? '') })
  }
  return [...loose.values()]
}

/** The user says images `slug` are of `screen` (a screen of the app's functional description). */
export function tieMockupScreen(taskId: number, slug: string, screen: string): boolean {
  const row = getTaskRow(taskId)
  if (!row?.uiMockup || !specScreens(row.featureId, row.repoId).includes(screen)) return false
  let basis: Record<string, unknown> = {}
  try {
    basis = JSON.parse(row.basis || '{}')
  } catch {}
  patchTask(taskId, { basis: JSON.stringify({ src: {}, ...basis, screenMap: { ...mapOf(row.basis), [slug]: screen } }) })
  alignMockupScreens(taskId)
  return true
}

/**
 * Every image prefix of a mockup task with its screen: the options of its last
 * turn, and every slug ever tied to a screen (a later turn on another screen
 * replaces the result, not what was settled before).
 */
export function mockupSlugs(taskId: number): Array<{ screen: string; slug: string }> {
  const row = getTaskRow(taskId)
  if (!row) return []
  let opts: Array<{ screen: string; slug: string }> = []
  try {
    const r = JSON.parse(row.result || '{}') as { mockupOptions?: Array<{ screen: string; slug: string }> }
    opts = (r.mockupOptions ?? []).map((o) => ({ screen: o.screen, slug: o.slug }))
  } catch {}
  const mapped = Object.entries(mapOf(row.basis)).map(([slug, screen]) => ({ screen, slug }))
  return [...opts, ...mapped.filter((m) => !opts.some((o) => o.slug === m.slug))]
}
