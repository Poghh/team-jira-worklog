import 'server-only'

import { getReviewConfig } from '../code-review/config'
import { forgeOf } from '../forge'
import { folderExists } from './drive'
import { changes, fetchOrigin, lsRemoteHeads, originUrl, refExists, setOriginUrl, shaOf, unpushed, unpushedBranches } from './git'
import { isRemoteUrl } from './guard'
import { featureRepos } from './model'
import { taskScope } from './scope'
import { getFeature, getTaskRow, listFeatures, listTasks } from './store'

/**
 * Moving the repos to another server (GitHub → GitLab, and back if need be). Before: what this machine still holds
 * that origin does not (branches with commits not pushed, task worktrees with changes) — the admin moves only what
 * is pushed. After: every branch the works here need, checked on the new URL against the old origin's sha, then
 * origin re-pointed on the user's click (the worktrees share the clone's config, so they follow).
 */

/** The branches everyone builds on, checked when they exist. */
const SHARED = ['master', 'main', 'develop', 'ctalk/develop', 'staging']

/** A URL as shown: no user name in it. */
export const shownUrl = (u: string) => u.replace(/^(https?:\/\/)[^@/]+@/, '$1')

export interface MoveWorktree {
  taskId: number
  title: string
  branch: string
  dirty: number
  unpushed: number
}

export interface MoveRepo {
  id: string
  name: string
  localPath: string
  origin: string
  forge: 'github' | 'gitlab' | ''
  unpushed: Array<{ branch: string; ahead: number; noRemote: boolean }>
  worktrees: MoveWorktree[]
  error: string
}

/** The works not released yet: their task branches and parent branches are what must be on the new server. */
function liveTasks() {
  return listFeatures('active').flatMap((f) => listTasks(f.id).filter((t) => (t.mode === 'code' || t.mode === 'resolve') && t.branch && t.state !== 'merged'))
}

export async function moveState(): Promise<MoveRepo[]> {
  const out: MoveRepo[] = []
  const tasks = liveTasks()
  for (const r of getReviewConfig().repos) {
    const row: MoveRepo = { id: r.id, name: r.name, localPath: r.localPath, origin: '', forge: forgeOf(r) ?? '', unpushed: [], worktrees: [], error: '' }
    try {
      row.origin = shownUrl(await originUrl(r.localPath))
      row.unpushed = await unpushedBranches(r.localPath)
      for (const t of tasks.filter((x) => x.repoId === r.id && x.worktree)) {
        if (!(await folderExists(t.worktree))) continue
        const f = getFeature(t.featureId)
        const row0 = getTaskRow(t.id)
        const base = f && row0 ? taskScope(row0, f).base : ''
        const dirty = (await changes(t.worktree).catch(() => [])).length
        const ahead = base ? (await unpushed(t.worktree, t.branch, base).catch(() => [])).length : 0
        if (dirty || ahead) row.worktrees.push({ taskId: t.id, title: t.title, branch: t.branch, dirty, unpushed: ahead })
      }
    } catch (err) {
      row.error = err instanceof Error ? err.message.split('\n')[0] : String(err)
    }
    out.push(row)
  }
  return out
}

export interface RemoteCheck {
  branch: string
  /** origin's sha now (the old server, as last fetched). */
  old: string
  /** The new URL's sha ('' = not there). */
  now: string
  state: 'same' | 'missing' | 'differs'
}

/** The branches a repo's works need, on the new URL against the old origin. */
export async function checkRemote(repoId: string, url: string): Promise<{ ok: boolean; message: string; rows: RemoteCheck[] }> {
  const repo = getReviewConfig().repos.find((r) => r.id === repoId)
  if (!repo) return { ok: false, message: 'Không thấy repo.', rows: [] }
  const u = url.trim()
  if (!isRemoteUrl(u)) return { ok: false, message: 'URL phải dạng https://máy-chủ/group/repo.git hoặc git@máy-chủ:group/repo.git (không kèm mật khẩu).', rows: [] }
  // The old server's latest, when it still answers; else what this clone fetched last.
  await fetchOrigin(repo.localPath).catch(() => {})
  let heads: Map<string, string>
  try {
    heads = await lsRemoteHeads(repo.localPath, u)
  } catch (err) {
    const why = err instanceof Error ? err.message.split('\n').filter(Boolean).pop() ?? '' : String(err)
    return { ok: false, message: `Không đọc được ${shownUrl(u)} — kiểm tra URL và quyền truy cập (git credential / SSH key của máy). ${why}`, rows: [] }
  }
  const want = new Set<string>()
  for (const b of SHARED) if (await refExists(repo.localPath, `refs/remotes/origin/${b}`)) want.add(b)
  for (const f of listFeatures('active')) for (const fr of featureRepos(f)) if (fr.repoId === repoId && fr.baseRef) want.add(fr.baseRef)
  for (const t of liveTasks()) if (t.repoId === repoId) want.add(t.branch)
  const rows: RemoteCheck[] = []
  for (const b of [...want].sort()) {
    const old = await shaOf(repo.localPath, `refs/remotes/origin/${b}`)
    // A task branch never pushed is not the admin's to move: the list before the move says so.
    if (!old) continue
    const now = heads.get(b) ?? ''
    rows.push({ branch: b, old, now, state: !now ? 'missing' : now === old ? 'same' : 'differs' })
  }
  return { ok: true, message: '', rows }
}

/** origin re-pointed at the new URL, then fetched from there. Refused while a branch the works need is missing. */
export async function switchRemote(repoId: string, url: string): Promise<{ ok: boolean; message: string }> {
  const repo = getReviewConfig().repos.find((r) => r.id === repoId)
  if (!repo) return { ok: false, message: 'Không thấy repo.' }
  const u = url.trim()
  const check = await checkRemote(repoId, u)
  if (!check.ok) return check
  const missing = check.rows.filter((r) => r.state === 'missing')
  if (missing.length) return { ok: false, message: `Máy chủ mới chưa có ${missing.length} nhánh: ${missing.map((m) => m.branch).join(', ')} — nhờ admin chuyển nốt rồi kiểm lại.` }
  const before = await originUrl(repo.localPath)
  await setOriginUrl(repo.localPath, u)
  try {
    await fetchOrigin(repo.localPath)
  } catch (err) {
    return { ok: true, message: `Đã đổi origin sang ${shownUrl(u)} (trước: ${shownUrl(before)}), nhưng fetch lỗi: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}` }
  }
  return { ok: true, message: `Đã đổi origin sang ${shownUrl(u)} (trước: ${shownUrl(before)}) và fetch xong.` }
}
