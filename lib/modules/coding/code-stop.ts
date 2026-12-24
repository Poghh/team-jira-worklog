import 'server-only'

import { type ChangeRequest, listChanges, saveChange } from './changes'
import { codeLeftOf, isCoding } from './code-phase'
import { getFeature, insertMessage, listMessages, listTasks } from './store'
import { readTeam } from './team'

/*
 * Two ways a document change found while coding goes (the user's rule):
 *  - it only has to be written down → held (held-changes.ts), all of them written in one go once the code is done;
 *  - it changes the direction (needs analysing again) → its change request stops the code tasks (`stopsCode`) until
 *    the documents it touches are settled, then they carry on from the new documents.
 * The mark is on the change request in the shared folder, so every member's machine stops.
 */

type Feature = NonNullable<ReturnType<typeof getFeature>>

/** The change requests that hold the code back now. */
export async function codeStops(folder: string): Promise<ChangeRequest[]> {
  return (await listChanges(folder).catch(() => [] as ChangeRequest[])).filter((c) => c.stopsCode)
}

/** Why no code agent may run on this work now ('' = it may). */
export async function codeStopped(folder: string): Promise<string> {
  const ids = (await codeStops(folder)).map((c) => c.id)
  return ids.length ? `Code đang dừng để sửa tài liệu theo ${ids.join(', ')} — tài liệu chốt xong app tự cho chạy tiếp (hoặc bấm «Cho code chạy tiếp» trên trang việc).` : ''
}

/** Code agents at work here while the code is stopped: stopped now, their work put back in line for after. */
export async function pauseStoppedCode(f: Feature): Promise<number> {
  const running = listTasks(f.id).filter((t) => isCoding(t) && listMessages(t.id).some((m) => (m.role === 'agent' || m.role === 'review') && m.state === 'running'))
  if (!running.length) return 0
  const ids = (await codeStops(f.folder)).map((c) => c.id).join(', ')
  if (!ids) return 0
  const { pauseTask } = await import('./runner')
  for (const t of running)
    await pauseTask(t.id, `Dừng code để sửa tài liệu theo ${ids} — tự chạy tiếp khi tài liệu chốt.`, `Lượt trước dừng giữa chừng để sửa tài liệu theo ${ids}; tài liệu đã chốt lại. ĐỌC LẠI phân tích, mô tả chức năng và TDD trong thư mục chung trước, rồi làm tiếp việc đang dở theo bản mới (chỗ đã code khác bản mới thì sửa theo) — không làm lại phần vẫn đúng.`)
  return running.length
}

/** The code may go on: the mark comes off, and each code task's thread says so. */
export async function resumeCode(f: Feature, cr: ChangeRequest, why: string): Promise<void> {
  await saveChange(f.folder, { ...cr, stopsCode: undefined })
  for (const t of listTasks(f.id).filter((x) => isCoding(x) && x.state !== 'merged' && x.state !== 'new')) insertMessage({ taskId: t.id, role: 'app', body: `${cr.id}: ${why} — code được chạy tiếp.`, state: 'done' })
}

/** Code not done yet over the whole work: this machine's tasks and those teammates still in the work carry on. */
export async function codeLeft(f: Feature): Promise<{ started: boolean; left: string[] }> {
  const here = listTasks(f.id)
  const taken = new Set(here.map((t) => t.fromTeam).filter(Boolean))
  const mates = (await readTeam(f.folder).catch(() => [])).filter((m) => !m.left).flatMap((m) => m.tasks.filter((t) => !t.handedBack && !t.fromTeam && !taken.has(`${m.member}:${t.id}`)).map((t) => ({ ...t, title: `${t.title} (${m.member})`, jiraKey: t.jiraKey ? `${t.jiraKey} (${m.member})` : '' })))
  return codeLeftOf([...here, ...mates] as Parameters<typeof codeLeftOf>[0])
}
