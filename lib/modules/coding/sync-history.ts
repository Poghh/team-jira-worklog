import 'server-only'

import { getRepo } from '../code-review/config'
import { commitsIn } from './git'
import { featureRepos } from './model'
import { impactRanges } from './runner'
import { type getFeature, getTaskRow, listMessages, listTasks } from './store'

type FeatureRow = NonNullable<ReturnType<typeof getFeature>>

export interface SyncEntry {
  taskId: number
  at: number
  /** after: new code synced into the work's branch · before: master read before syncing ("Quét ảnh hưởng của code mới") */
  when: 'after' | 'before'
  state: string
  repos: Array<{ name: string; branch: string; source: string; from: string; to: string; count: number; subjects: string[] }>
  summary: string
  report: string
  followups: Array<{ repo: string; title: string; note: string; kind: string }>
  decisions: Array<{ title: string; text: string }>
  /** Turned into a change request ("Áp dụng vào việc"). */
  cr?: { id: string; base: string }
  /** The work's code tasks checked against that new code once rebased. */
  checks: Array<{ taskId: number; title: string; at: number; verdict: 'clean' | 'changed' | 'unknown' | 'running'; summary: string }>
}

const verdictOf = (said: string, commits: number): 'clean' | 'changed' | 'unknown' => (/\[Không ảnh hưởng\]/i.test(said) && !commits ? 'clean' : /\[Đã cập nhật\]/i.test(said) || commits ? 'changed' : 'unknown')

/** Every sync of a work with master (develop for iOS Classic): what came in, what it touched, what the tasks said. Newest first. */
export async function syncHistory(f: FeatureRow): Promise<SyncEntry[]> {
  const tasks = listTasks(f.id)
  const out: SyncEntry[] = []
  for (const t of tasks.filter((x) => x.mode === 'impact')) {
    const row = getTaskRow(t.id)
    if (!row) continue
    const ranges = impactRanges(row.basis)
    const repos: SyncEntry['repos'] = []
    if (ranges)
      for (const fr of featureRepos(f)) {
        const rg = ranges[fr.repoId]
        if (!rg) continue
        const repo = getRepo(fr.repoId)
        const c = repo?.localPath ? await commitsIn(repo.localPath, rg.from, rg.to) : null
        repos.push({ name: repo?.name ?? fr.repoId, branch: fr.baseRef, source: rg.source, from: rg.from, to: rg.to, count: c?.count ?? 0, subjects: c?.subjects ?? [] })
      }
    else repos.push({ name: getRepo(t.repoId)?.name ?? t.repoId, branch: t.baseRef, source: '', from: '', to: '', count: 0, subjects: [] })
    out.push({ taskId: t.id, at: row.createdAt, when: ranges ? 'after' : 'before', state: t.state, repos, summary: t.result?.summary ?? '', report: t.result?.report ?? '', followups: t.result?.followups ?? [], decisions: t.result?.decisions ?? [], cr: t.impactCr, checks: [] })
  }
  out.sort((a, b) => b.at - a.at)
  // Code tasks asked to check new code in their branch: under the sync before it.
  const after = out.filter((e) => e.when === 'after')
  for (const t of tasks.filter((x) => x.mode === 'code' && !x.uiMockup)) {
    const msgs = listMessages(t.id)
    msgs.forEach((m, i) => {
      if (m.role !== 'user' || !m.body.includes('[Nhánh có code mới]')) return
      const sync = after.find((e) => e.at <= m.createdAt)
      if (!sync) return
      const reply = msgs.slice(i + 1).find((x) => x.role === 'agent')
      let r: { summary?: string; reply?: string; commits?: unknown[] } = {}
      try {
        r = JSON.parse(reply?.result || '{}')
      } catch {}
      const said = `${r.reply || r.summary || ''}`.trim()
      sync.checks.push({
        taskId: t.id,
        title: t.title,
        at: m.createdAt,
        verdict: !reply || reply.state !== 'done' ? 'running' : verdictOf(said, Array.isArray(r.commits) ? r.commits.length : 0),
        summary: said.replace(/\[(Không ảnh hưởng|Đã cập nhật)\]\s*/gi, '').slice(0, 400),
      })
    })
  }
  return out
}
