import 'server-only'

import { listChanges, saveChange } from './changes'
import { getCodingConfig, memberSlug } from './config'
import { docPartsToApprove } from './stale'
import { getFeature, getTaskRow, listFeatures, listMessages, listTasks } from './store'

/*
 * A change request's items for code tasks wait for the documents: when the same
 * request also rewrites the code task's own description / TDD, the item goes to
 * the code agent only once those documents are approved again — so the agent
 * codes from what the user approved, not from a draft that may still change.
 */

/** A document task still being worked on or not approved as it stands. */
export async function docUnsettled(featureId: number, docTaskId: number): Promise<boolean> {
  const f = getFeature(featureId)
  if (!f) return false
  const busy = listMessages(docTaskId).some((m) => (m.role === 'user' && m.state === 'queued') || ((m.role === 'agent' || m.role === 'review') && m.state === 'running'))
  return busy || (await docPartsToApprove(f, docTaskId)) > 0
}

/** The code task's own documents that this request also changes (its repo's description / TDD). */
export function docsOfTask(featureId: number, codeTaskId: number, items: Array<{ kind: string; doc: string; repo: string; state: string }>, localRepoId: (name: string) => string): number[] {
  const code = getTaskRow(codeTaskId)
  if (!code) return []
  const kinds = new Set(items.filter((i) => i.kind === 'doc' && i.state !== 'skipped' && (i.doc === 'spec' || i.doc === 'tdd') && localRepoId(i.repo) === code.repoId).map((i) => i.doc))
  return listTasks(featureId)
    .filter((t) => t.mode === 'doc' && t.repoId === code.repoId && kinds.has(t.docKind === 'spec' ? 'spec' : 'tdd'))
    .map((t) => t.id)
}

let lastRun = 0

/** Held items whose documents are now approved go to their code task (from the ticker, at most every 30 s). */
export async function releaseHeldItems() {
  if (Date.now() - lastRun < 30_000) return
  lastRun = Date.now()
  const me = memberSlug(getCodingConfig().member)
  const { talkToAgent } = await import('./runner')
  for (const f of listFeatures('active')) {
    const fid = f.id
    if (!f.folder || !listTasks(fid).some((t) => t.mode === 'change')) continue
    for (const cr of await listChanges(f.folder)) {
      if (cr.owner !== me) continue
      const held = cr.items.filter((i) => i.kind === 'update' && i.state === 'todo' && i.waitDocs?.length)
      if (!held.length) continue
      const at = new Date().toISOString()
      let changed = false
      const items = [...cr.items]
      for (const it of held) {
        const settled = await Promise.all(it.waitDocs!.map((d) => docUnsettled(fid, d)))
        if (settled.some(Boolean)) continue
        const t = listTasks(fid).find((x) => x.mode === 'code' && (x.branch === it.task || x.title === it.task))
        if (!t) continue
        // The rest of the chain before the task clean too (other documents, other requests): one turn, not one per document.
        const { upstreamHoldOf } = await import('./chain')
        if ((await upstreamHoldOf(f, t.id).catch(() => [])).length) continue
        // Merged already: not worked on again — the item goes to the step Chia task Jira (a bug ticket or a new task).
        const { mergedTask } = await import('./merged-task')
        if (await mergedTask(t).catch(() => false)) {
          items[items.indexOf(it)] = { ...it, state: 'done', why: `Task ${t.branch} đã merge — để bước Chia task Jira (task bug hoặc chia thêm task)`, at, waitDocs: undefined }
          changed = true
          continue
        }
        const r = await talkToAgent(t.id, `[${cr.id}] ${it.title}\n${it.note}`)
        if (!r.ok) continue
        items[items.indexOf(it)] = { ...it, state: 'done', why: `Đã gửi cho task ${t.branch} (sau khi tài liệu duyệt lại)`, at, waitDocs: undefined }
        changed = true
      }
      if (changed) await saveChange(f.folder, { ...cr, items })
    }
  }
}
