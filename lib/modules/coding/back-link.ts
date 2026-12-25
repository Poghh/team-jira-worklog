import 'server-only'

import { getFeature, getTaskRow, listFeatures, listTasks } from './store'

export interface BackLink {
  href: string
  label: string
}

/**
 * The way back into the Coding module from a page it opened (`?from=`): the task or the work it came from. Without
 * `from` (a link kept from before, a reload), the task whose branch the page is about. Only a path inside the module.
 */
export function codingBack(from: string, branch = ''): BackLink | null {
  const m = /^\/m\/coding\/(t\/)?(\d+)(\?[\w=&-]*)?$/.exec(from)
  if (m) {
    const id = Number(m[2])
    if (!m[1]) {
      const f = getFeature(id)
      return f ? { href: from, label: `Coding: việc ${f.jiraKey || f.title}` } : null
    }
    const t = getTaskRow(id)
    return t ? { href: from, label: `Coding: task ${t.jiraKey || t.title}` } : null
  }
  if (!branch) return null
  for (const f of listFeatures('active')) {
    const t = listTasks(f.id).find((x) => x.mode === 'code' && x.branch === branch)
    if (t) return { href: `/m/coding/t/${t.id}`, label: `Coding: task ${t.jiraKey || t.title}` }
  }
  return null
}
