import 'server-only'

import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import { promisify } from 'node:util'

import { getRepo } from '../code-review/config'
import { listFeatures, listMessages, listTasks, getTaskRow, patchTask } from './store'

const sh = promisify(execFile)
const git = (dir: string, args: string[]) => sh('git', ['-C', dir, ...args], { timeout: 20_000, maxBuffer: 16 << 20 }).then((r) => r.stdout)

/**
 * Commits on a task branch made outside this module: by hand in the worktree (Terminal, Xcode, VS Code), or pushed
 * to origin from another machine / GitHub. The module only moves HEAD itself on an approved commit / cherry-pick
 * (the agent never commits): `basis.appHead` is HEAD as the module left it. Commits after it — and commits on
 * origin the worktree does not have — are someone else's, and the steps after them (self-review, tests, the SDK
 * build, the agent's picture of the code) may be out of date.
 */

interface Basis {
  appHead?: string
  /** Uncommitted files as the module last left them (path → blob hash, 'gone' when deleted): edits after are outside. */
  tree?: Record<string, string>
  /** Outside commits seen before an app commit landed on top of them: still to acknowledge. */
  outside?: string[]
  /** Acknowledged outside commits not yet told to the agent: in its next prompt. */
  outsideAgent?: OutsideCommit[]
}

/** Head of the note left in the task's thread when the user acknowledged outside commits, one «- <sha> …» line each. */
export const ACK_HEAD = 'Ghi nhận thay đổi làm ngoài module:'

/** Commits acknowledged before (short shas): taken note of while only on origin, they are no news once pulled here. */
function acknowledged(taskId: number): Set<string> {
  const notes = listMessages(taskId).filter((m) => m.role === 'app' && m.body.startsWith(ACK_HEAD))
  return new Set(notes.flatMap((m) => [...m.body.matchAll(/^- ([0-9a-f]{9}) /gm)].map((x) => x[1])))
}

export interface OutsideCommit {
  sha: string
  subject: string
  author: string
  at: number
  files: string[]
}

/** Uncommitted files of a worktree (changed vs HEAD, untracked not ignored) and their content hash. */
async function snapTree(dir: string): Promise<Record<string, string>> {
  const changed = (await git(dir, ['diff', 'HEAD', '--name-only', '-z']).catch(() => '')).split('\0').filter(Boolean)
  const added = (await git(dir, ['ls-files', '-o', '--exclude-standard', '-z']).catch(() => '')).split('\0').filter(Boolean)
  const files = [...new Set([...changed, ...added])].slice(0, 2000)
  const out: Record<string, string> = {}
  const there: string[] = []
  for (const f of files) ((await fs.stat(`${dir}/${f}`).catch(() => null)) ? there.push(f) : (out[f] = 'gone'))
  if (there.length) {
    const hashes = await new Promise<string>((resolve) => {
      const p = execFile('git', ['-C', dir, 'hash-object', '--stdin-paths'], { timeout: 20_000, maxBuffer: 8 << 20 }, (_e, stdout) => resolve(stdout ?? ''))
      p.stdin?.end(there.join('\n') + '\n')
    })
    hashes.split('\n').forEach((h, i) => there[i] && (out[there[i]] = h.trim()))
  }
  return out
}

/**
 * The module (an agent turn, its own edits: blank-line indents, debug lines, local SDK embed / pin, a commit) left the
 * worktree like this: uncommitted edits after it are someone's in Xcode / VS Code / an editor's own AI.
 */
export async function noteTree(dir: string): Promise<void> {
  const t = await taskOfDir(dir)
  if (t) patchBasis(t.id, { tree: await snapTree(dir) })
}

export interface OutsideView {
  /** By hand in the worktree, after the module's last commit. */
  local: OutsideCommit[]
  /** On origin/<branch>, not in the worktree yet (pushed from elsewhere). */
  remote: OutsideCommit[]
  /** HEAD no longer contains the module's last commit: rebase / reset / amend outside. */
  rewritten: boolean
  /** Files those commits change (both kinds). */
  files: string[]
  /** Steps done on the code before these commits: to redo. */
  outdated: string[]
  /** Worktree has files not committed (a pull would need a clean tree). */
  dirty: boolean
  /** Files edited (not committed) since the module last left the worktree, while its agent was not running. */
  edited: string[]
}

const read = (basis: string | null | undefined): Basis => {
  try {
    return JSON.parse(basis || '{}') as Basis
  } catch {
    return {}
  }
}
const patchBasis = (taskId: number, patch: Partial<Basis>) => {
  const t = getTaskRow(taskId)
  if (!t) return
  let b: Record<string, unknown> = {}
  try {
    b = JSON.parse(t.basis || '{}')
  } catch {}
  patchTask(taskId, { basis: JSON.stringify({ src: {}, ...b, ...patch }) })
}

async function taskOfDir(dir: string): Promise<{ id: number; basis: string | null } | null> {
  const real = await fs.realpath(dir).catch(() => dir)
  for (const f of listFeatures('active'))
    for (const t of listTasks(f.id)) {
      if (!t.worktree) continue
      if (t.worktree === dir || t.worktree === real) return { id: t.id, basis: getTaskRow(t.id)?.basis ?? null }
    }
  return null
}

const revs = async (dir: string, range: string) =>
  (await git(dir, ['rev-list', '--reverse', range]).catch(() => ''))
    .split('\n')
    .filter(Boolean)
    .slice(-50)

async function describe(dir: string, shas: string[]): Promise<OutsideCommit[]> {
  const out: OutsideCommit[] = []
  for (const sha of shas) {
    const raw = await git(dir, ['show', '--no-color', '--name-only', '--format=%H%x1f%s%x1f%an%x1f%ct', sha]).catch(() => '')
    const [head, ...rest] = raw.split('\n')
    const [h, subject, author, at] = head.split('\x1f')
    if (!h) continue
    out.push({ sha: h, subject: subject ?? '', author: author ?? '', at: Number(at) || 0, files: rest.map((x) => x.trim()).filter(Boolean) })
  }
  return out
}

/** Before the module commits / cherry-picks in a worktree: outside commits under it are kept, not hidden by the new HEAD. */
export async function beforeAppWrite(dir: string): Promise<void> {
  const t = await taskOfDir(dir)
  if (!t) return
  const b = read(t.basis)
  if (!b.appHead) return
  const extra = await revs(dir, `${b.appHead}..HEAD`)
  if (extra.length) patchBasis(t.id, { outside: [...new Set([...(b.outside ?? []), ...extra])] })
}

/** After the module moved HEAD (approved commit / cherry-pick, a new worktree): HEAD as the module knows it. */
export async function noteAppHead(dir: string): Promise<void> {
  const t = await taskOfDir(dir)
  if (!t) return
  const head = (await git(dir, ['rev-parse', 'HEAD']).catch(() => '')).trim()
  if (head) patchBasis(t.id, { appHead: head, tree: await snapTree(dir) })
}

const fetchedAt = ((globalThis as { __outsideFetched?: Map<string, number> }).__outsideFetched ??= new Map())

/**
 * Outside commits of a task. `fetch`: read origin's branch first (git, not an API; at most once in 5 minutes per
 * worktree unless forced). A task seen the first time takes its HEAD as the module's: nothing flagged backwards.
 */
export async function outsideView(taskId: number, fetch: 'auto' | 'force' | 'no' = 'auto'): Promise<OutsideView | null> {
  const t = getTaskRow(taskId)
  if (!t?.worktree || !t.branch || t.mode !== 'code' || t.state === 'merged') return null
  if (!(await fs.stat(t.worktree).catch(() => null))) return null
  const dir = t.worktree
  const b = read(t.basis)
  const head = (await git(dir, ['rev-parse', 'HEAD']).catch(() => '')).trim()
  if (!head) return null
  const agentOn = t.state === 'running' || t.state === 'reviewing' || listMessages(t.id).some((m) => (m.role === 'agent' || m.role === 'review') && m.state === 'running')
  const tree = await snapTree(dir)
  if (!b.appHead || !b.tree) {
    patchBasis(t.id, { appHead: b.appHead ?? head, tree: b.tree ?? tree })
    b.appHead ??= head
    b.tree ??= tree
  }
  // While the module's agent works, edits are its own: compared once it stops. A file counts only when written after
  // the agent's last turn ended (a turn that failed half-way left its edits without a new baseline).
  const turnEnd = Math.max(0, ...listMessages(t.id).filter((m) => m.role === 'agent' || m.role === 'review').map((m) => m.endedAt ?? 0))
  const differs = agentOn ? [] : [...new Set([...Object.keys(tree), ...Object.keys(b.tree)])].filter((f) => tree[f] !== b.tree![f])
  const edited: string[] = []
  for (const f of differs) {
    const st = await fs.stat(`${dir}/${f}`).catch(() => null)
    if (!st || st.mtimeMs / 1000 > turnEnd + 2) edited.push(f)
  }
  if (fetch !== 'no' && (fetch === 'force' || Date.now() - (fetchedAt.get(dir) ?? 0) > 5 * 60_000)) {
    fetchedAt.set(dir, Date.now())
    await git(dir, ['fetch', '--quiet', 'origin', `+refs/heads/${t.branch}:refs/remotes/origin/${t.branch}`]).catch(() => '')
  }
  const rewritten = !(await git(dir, ['merge-base', '--is-ancestor', b.appHead, 'HEAD']).then(
    () => true,
    () => false,
  ))
  // Rewritten to exactly what origin has (the branch rebased on another machine, then the worktree brought to it):
  // nothing of anyone's here to review — taken note of at once, and the agent told the history changed.
  if (rewritten && !edited.length) {
    const origin = (await git(dir, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${t.branch}`]).catch(() => '')).trim()
    if (origin === head) {
      const note: OutsideCommit = { sha: head.slice(0, 9), subject: 'nhánh đã rebase ở nơi khác — worktree đưa về đúng bản trên origin (lịch sử mới)', author: 'ngoài module', at: Math.floor(Date.now() / 1000), files: [] }
      patchBasis(t.id, { appHead: head, outside: [], tree, outsideAgent: [...(b.outsideAgent ?? []), note] })
      return { local: [], remote: [], rewritten: false, files: [], outdated: [], dirty: Object.keys(tree).length > 0, edited: [] }
    }
  }
  const seen = acknowledged(t.id)
  const news = (s: string) => !seen.has(s.slice(0, 9))
  const localShas = rewritten ? [] : (await revs(dir, `${b.appHead}..HEAD`)).filter(news)
  const kept = (b.outside ?? []).filter((s) => news(s) && !localShas.includes(s))
  const local = await describe(dir, [...kept, ...localShas])
  const onOrigin = await git(dir, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${t.branch}`]).then(
    () => true,
    () => false,
  )
  const remote = onOrigin ? await describe(dir, await revs(dir, `HEAD..origin/${t.branch}`)) : []
  const dirty = (await git(dir, ['status', '--porcelain']).catch(() => '')).trim().length > 0
  const all = [...local, ...remote]
  const files = [...new Set([...all.flatMap((c) => c.files), ...edited])]
  const newest = Math.max(0, ...all.map((c) => c.at))
  const outdated: string[] = []
  if (all.length || rewritten || edited.length) {
    const reviews = listMessages(t.id).filter((m) => m.role === 'review' && m.state === 'done')
    const lastReview = reviews[reviews.length - 1]
    if (lastReview && lastReview.createdAt < newest) outdated.push('Tự review (chạy trước các commit này)')
    outdated.push('«Agent tự test» / «Chạy lại test» đã chạy (case auto chuyển «cần chạy lại»)')
    if (/sdk/i.test(getRepo(t.repoId)?.name ?? '')) outdated.push('Bản build SDK local / bản phát hành SDK')
    if (remote.length) outdated.push('Worktree trên máy này: thiếu code mới trên origin — agent, test, build đang chạy trên code cũ; push sẽ bị từ chối')
    outdated.push('Agent chưa biết các thay đổi này (lượt sau đọc lại nếu bạn ghi nhận)')
  }
  return { local, remote, rewritten, files, outdated, dirty, edited }
}

/**
 * The user took note: HEAD becomes the module's, the commits go into the agent's next prompt (no agent run here).
 */
export async function acknowledgeOutside(taskId: number): Promise<{ ok: boolean; message: string; commits: OutsideCommit[] }> {
  const v = await outsideView(taskId, 'no')
  const t = getTaskRow(taskId)
  if (!v || !t) return { ok: false, message: 'Task chưa có worktree.', commits: [] }
  const head = (await git(t.worktree, ['rev-parse', 'HEAD']).catch(() => '')).trim()
  const b = read(t.basis)
  const commits = [...v.local, ...v.remote, ...(v.edited.length ? [{ sha: 'chưa commit', subject: 'sửa tay, chưa commit', author: 'ngoài module', at: 0, files: v.edited }] : [])]
  // Uncommitted edits made outside: told to the agent as one entry (they are not a commit).
  const edits: OutsideCommit[] = v.edited.length ? [{ sha: 'chưa commit', subject: 'sửa tay, chưa commit', author: 'ngoài module', at: Math.floor(Date.now() / 1000), files: v.edited }] : []
  patchBasis(taskId, { appHead: head, outside: [], tree: await snapTree(t.worktree), outsideAgent: [...(b.outsideAgent ?? []), ...v.local, ...edits] })
  return { ok: true, message: v.local.length || v.edited.length ? `Đã ghi nhận ${[v.local.length ? `${v.local.length} commit` : '', v.edited.length ? `${v.edited.length} file sửa tay` : ''].filter(Boolean).join(' và ')} ngoài module.` : v.rewritten ? 'Đã ghi nhận lịch sử nhánh mới.' : 'Không có gì trong worktree để ghi nhận.', commits }
}

/** For the agent's prompt: outside commits acknowledged since its last turn; cleared once handed over. */
export function outsideForAgent(taskId: number): string {
  const b = read(getTaskRow(taskId)?.basis)
  const list = b.outsideAgent ?? []
  if (!list.length) return ''
  patchBasis(taskId, { outsideAgent: [] })
  return [
    `- Kể từ lượt trước có thay đổi làm ngoài module (người dùng / member sửa trong Xcode, VS Code hay AI của editor; commit tay hoặc chưa commit) — code bạn nhớ có thể đã cũ. Đọc lại trước khi sửa (commit: \`git show <sha>\`; chưa commit: \`git diff\` file đó), giữ thay đổi của họ, đừng ghi đè:`,
    ...list.map((c) => `  - \`${c.sha.slice(0, 9)}\` ${c.subject} (${c.author}) — ${c.files.slice(0, 12).join(', ')}${c.files.length > 12 ? '…' : ''}`),
  ].join('\n')
}
