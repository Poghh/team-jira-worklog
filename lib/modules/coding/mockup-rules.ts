import 'server-only'

import { getTaskRow, patchTask } from './store'

/*
 * Rules settled while mocking up one screen that hold for the app's other
 * screens too ("loại phòng luôn nằm trên phòng", "lỗi lưu báo bằng alert, không
 * toast"). Kept on the app's UI-mockup task (basis.mockupRules), given to every
 * later sketch / mockup turn, and flagged on the screens settled before the
 * rule came (basis.rulesReview: slug → rule ids) for the user to have checked.
 */

export { SHARED_RULES_HINT } from './model'

export interface MockupRule {
  id: string
  rule: string
  /** The screen it was settled on. */
  from: string
  at: string
}

interface RulesBasis {
  mockupRules?: MockupRule[]
  rulesReview?: Record<string, string[]>
}

function basisOf(taskId: number): Record<string, unknown> & RulesBasis {
  try {
    return JSON.parse(getTaskRow(taskId)?.basis || '{}')
  } catch {
    return {}
  }
}

export function rulesOf(basis: string): { rules: MockupRule[]; review: Record<string, string[]> } {
  try {
    const b = JSON.parse(basis || '{}') as RulesBasis
    return { rules: b.mockupRules ?? [], review: b.rulesReview ?? {} }
  } catch {
    return { rules: [], review: {} }
  }
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim()

/**
 * New rules from a turn on screen `fromSlug`: kept (repeats dropped), and every
 * other screen already settled (`settled` slugs) flagged to be checked against them.
 */
export function addMockupRules(taskId: number, from: string, fromSlug: string, rules: unknown, settled: string[]): MockupRule[] {
  const list = (Array.isArray(rules) ? rules : [])
    .map((x) => String(x ?? '').trim())
    .filter(Boolean)
    .slice(0, 8)
  if (!list.length) return []
  const b = basisOf(taskId)
  const have = b.mockupRules ?? []
  const now = new Date().toISOString()
  const added = list.filter((r) => !have.some((h) => norm(h.rule) === norm(r))).map((rule, i) => ({ id: `${Date.now().toString(36)}${i}`, rule, from, at: now }))
  if (!added.length) return []
  const review = { ...(b.rulesReview ?? {}) }
  for (const s of settled) if (s && s !== fromSlug) review[s] = [...new Set([...(review[s] ?? []), ...added.map((a) => a.id)])]
  patchTask(taskId, { basis: JSON.stringify({ src: {}, ...b, mockupRules: [...have, ...added], rulesReview: review }) })
  return added
}

/** A rule dropped by the user (wrong / no longer holds): out of the list and of every flag. */
export function dropMockupRule(taskId: number, id: string) {
  const b = basisOf(taskId)
  const review = Object.fromEntries(
    Object.entries(b.rulesReview ?? {})
      .map(([k, v]) => [k, v.filter((x) => x !== id)] as const)
      .filter(([, v]) => v.length),
  )
  patchTask(taskId, { basis: JSON.stringify({ src: {}, ...b, mockupRules: (b.mockupRules ?? []).filter((r) => r.id !== id), rulesReview: review }) })
}

/** A screen's flag cleared (checked, or the user says it is fine). */
export function clearRulesReview(taskId: number, slug: string) {
  const b = basisOf(taskId)
  const review = { ...(b.rulesReview ?? {}) }
  delete review[slug]
  patchTask(taskId, { basis: JSON.stringify({ src: {}, ...b, rulesReview: review }) })
}

/** The prompt block: the app's shared rules (and, apart, the other app's). */
export function rulesBlock(own: MockupRule[], peer: Array<{ app: string; rules: MockupRule[] }> = []): string {
  const p = peer.filter((x) => x.rules.length)
  if (!own.length && !p.length) return ''
  return [
    '',
    '## Quy ước chung của mockup đã chốt',
    own.length ? 'Của app này — mọi màn phải theo (trái quy ước thì hỏi lại trong `questions`, không tự làm khác):' : '',
    ...own.map((r) => `- ${r.rule} _(chốt ở màn «${r.from}»)_`),
    ...p.flatMap((x) => [`Của ${x.app} (logic / luồng giữ giống; giao diện theo app này):`, ...x.rules.map((r) => `- ${r.rule} _(màn «${r.from}»)_`)]),
  ]
    .filter(Boolean)
    .join('\n')
}
