import 'server-only'

import fs from 'node:fs/promises'
import path from 'node:path'

import { lintCommands } from './lint'
import { meetingTestsRule } from './resolve-tests'
import { parseMergeDiff, resolveCounts } from './combined-diff'
import { hasMarkers, hunksOf, type ConflictHunk } from './conflict-text'
import { beyondMerge, envMerge, changes, contains, currentBranch, mergeConflicts, blobText, mergeEnv, merging, unmergedFiles, worktreeEdits, diffFiles, mergeCommitDiff, mergeBaseText, mergeSidesText, rebasing } from './git'
import { resolveEnvOf } from './guard'
import { type TaskRow, getTaskRow, patchTask } from './store'

/**
 * A work's branch against an environment it is PR'd into (ctalk/develop, develop, staging), rules §5: told before
 * the PR (a merge tried in memory), and settled on a resolve branch `<team>/resolve/<KEY>_<env>` cut from the work's
 * branch — never the environment merged into the work's branch. The app cuts the branch and runs the merge; the
 * agent settles the files; the user approves the merge commit and the push.
 */

export interface ResolveBasis {
  env: string
  /** The files the merge left with conflicts (kept after they are settled, to show what was resolved). */
  files: string[]
  /** What the agent decided per file (its last word on each). */
  decisions?: Record<string, ResolveDecision>
  /** The merge commit, once the user committed it. */
  mergeSha?: string
  /** The agent's conclusion: whether resolving changed how either side behaves. */
  impact?: { level: 'none' | 'behavior'; text: string }
  /** When the branch was deleted (its PR merged): worktree, build and branch gone. */
  dropped?: string
}

export interface ResolveDecision {
  state: 'done' | 'open' | 'extra'
  conflict: string
  decision: string
  review: string
}

export function resolveBasisOf(basis: string | null): ResolveBasis | null {
  try {
    const r = (JSON.parse(basis || '{}') as { resolve?: ResolveBasis }).resolve
    return r && typeof r.env === 'string' && Array.isArray(r.files) ? r : null
  } catch {
    return null
  }
}

/** The agent's per-file answer of a turn, merged over the earlier ones. */
export function saveResolutions(taskId: number, out: { resolutions?: unknown; impact?: unknown } | undefined) {
  const r = resolveBasisOf(getTaskRow(taskId)?.basis ?? null)
  if (!r || !out) return
  const raw = Array.isArray(out.resolutions) ? out.resolutions : []
  const im = out.impact as { level?: unknown; text?: unknown } | undefined
  const impact = im && typeof im.text === 'string' && im.text.trim() ? { level: im.level === 'behavior' ? ('behavior' as const) : ('none' as const), text: im.text.trim() } : r.impact
  const decisions = { ...(r.decisions ?? {}) }
  for (const x of raw as Array<Record<string, unknown>>) {
    const file = typeof x.file === 'string' ? x.file.trim().replace(/^\.\//, '') : ''
    if (!file) continue
    const state = x.state === 'open' || x.state === 'extra' ? x.state : 'done'
    decisions[file] = { state, conflict: String(x.conflict ?? ''), decision: String(x.decision ?? ''), review: String(x.review ?? '') }
  }
  saveBasis(taskId, { ...r, decisions, ...(impact ? { impact } : {}) })
}

/**
 * A turn before per-file answers existed: the summaries' bullet lines that name the file (latest turn first, the
 * first that has any). Only bullets: a paragraph naming several files says nothing of one in particular.
 */
export function decisionFromSummary(summaries: string[], file: string): string {
  const name = file.split('/').pop() ?? file
  for (const summary of summaries) {
    const hits = summary
      .split('\n')
      .filter((l) => /^\s*[-•*]\s/.test(l) && l.includes(name))
      .map((l) => l.replace(/^\s*[-•*]\s*/, '').trim())
    if (hits.length) return hits.join('\n\n')
  }
  return ''
}

/** The merge commit the user approved: its diff is what each file's view shows afterwards. */
export function saveMergeSha(taskId: number, sha: string) {
  const r = resolveBasisOf(getTaskRow(taskId)?.basis ?? null)
  if (r) saveBasis(taskId, { ...r, mergeSha: sha })
}

/** The resolve branch is gone (deleted after its PR merged). */
export function markResolveDropped(taskId: number) {
  const r = resolveBasisOf(getTaskRow(taskId)?.basis ?? null)
  if (r) saveBasis(taskId, { ...r, dropped: new Date().toISOString() })
}

function saveBasis(taskId: number, r: ResolveBasis) {
  const t = getTaskRow(taskId)
  let b: Record<string, unknown> = {}
  try {
    b = JSON.parse(t?.basis || '{}') as Record<string, unknown>
  } catch {}
  patchTask(taskId, { basis: JSON.stringify({ ...b, resolve: r }) })
}

/** What merging `env` into `head` would collide on, per file, the conflicts shown with their markers. */
export async function conflictPreview(repoPath: string, head: string, env: string): Promise<{ files: Array<{ path: string; hunks: ConflictHunk[]; total: number }> } | null> {
  const m = await mergeConflicts(repoPath, `refs/remotes/origin/${env}`, `refs/remotes/origin/${head}`)
  if (!m) return null
  const files: Array<{ path: string; hunks: ConflictHunk[]; total: number }> = []
  for (const f of m.files.slice(0, 30)) {
    const text = await blobText(repoPath, m.tree, f)
    const { hunks, total } = text ? hunksOf(text, { max: 4, maxLines: 30 }) : { hunks: [], total: 0 }
    files.push({ path: f, hunks, total })
  }
  return { files }
}

/**
 * Before the agent's first turn: the environment merged into the resolve branch (once — a merge in progress or
 * already committed is left as it is), its conflicted files noted. Returns the agent's prompt.
 */
export async function prepareResolve(task: TaskRow, workdir: string, base: string, env: string, prefixes: string[], testCmd = ''): Promise<string> {
  if (resolveEnvOf(task.branch, prefixes) !== env) throw new Error(`Nhánh "${task.branch}" không phải nhánh resolve cho ${env}.`)
  if ((await currentBranch(workdir)) !== task.branch) throw new Error(`Worktree không ở nhánh "${task.branch}".`)
  const had = resolveBasisOf(task.basis)
  let files = had?.files ?? []
  let note = ''
  if (await merging(workdir)) {
    if (!had) files = await unmergedFiles(workdir)
  } else if (await contains(workdir, 'HEAD', `refs/remotes/origin/${env}`)) {
    note = `origin/${env} đã được merge vào nhánh này (đã có merge commit) — chỉ kiểm lại và sửa theo yêu cầu.`
  } else {
    if ((await changes(workdir)).length) throw new Error('Worktree còn thay đổi chưa commit — không merge được. Commit hoặc bỏ thay đổi trước.')
    files = await mergeEnv(workdir, task.branch, env, prefixes)
    if (!files.length) note = `Merge origin/${env} không còn conflict nào (môi trường đã đổi từ lúc kiểm) — chỉ cần kiểm build rồi kết thúc.`
  }
  saveBasis(task.id, { ...(had ?? {}), env, files })
  const lint = lintCommands(task.repoId, workdir)
  const testRule = await meetingTestsRule(workdir, `refs/remotes/origin/${base}`, `refs/remotes/origin/${env}`, testCmd)
  return [
    `# Resolve conflict ${task.jiraKey} · ${base} → ${env}`,
    '',
    `Worktree: \`${workdir}\` — nhánh \`${task.branch}\` tách từ \`origin/${base}\` (nhánh của việc). App đã chạy \`git merge --no-commit --no-ff origin/${env}\` (quy tắc: conflict với môi trường thì sửa trên nhánh resolve tách từ nhánh làm việc, không merge môi trường vào nhánh gốc). PR sau đó: \`${task.branch}\` → \`${env}\`.`,
    note,
    files.length ? `File conflict (${files.length}):\n${files.map((f) => `- \`${f}\``).join('\n')}` : '',
    '',
    'Việc của bạn:',
    `1. Từng file: hiểu hai phía — HEAD (ours) = code của việc trên \`${base}\`; origin/${env} (theirs) = môi trường. Xem vì sao mỗi phía đổi: \`git log --oneline HEAD...origin/${env} -- <file>\`, \`git show <commit> -- <file>\`, \`git diff HEAD...origin/${env} -- <file>\`.`,
    '2. Giữ ý của cả hai phía: tính năng của việc còn nguyên, thay đổi của môi trường không mất. Không chọn bừa một phía cho cả file.',
    '3. File sinh ra / cấu hình (project.pbxproj, Package.resolved, *.lock, project.yml, file strings): gộp đủ mục của cả hai phía (không trùng id, không mất file / target / package). Package.resolved và lock: đúng phiên bản mà cấu hình gói sau khi gộp yêu cầu. Repo dùng XcodeGen: sửa project.yml cho hết conflict rồi chạy `xcodegen generate` (không nối lệnh khác bằng && / |) để sinh lại project.pbxproj; Package.resolved: `xcodebuild -resolvePackageDependencies`. Chỉ báo bị chặn quyền khi đã chạy thử và bị từ chối thật.',
    '4. Xoá hết dấu `<<<<<<<` `=======` `>>>>>>>`. Chỉ sửa những gì cần để hết conflict và build được; sửa thêm chỗ khác (vd code của việc gọi API môi trường vừa đổi) thì nói rõ trong summary.',
    '5. Không chạy lệnh git ghi (add, commit, merge, checkout, restore, reset, stash, rebase) — app tự stage và tạo merge commit khi người dùng duyệt.',
    `6. Kiểm: build / compile được thì chạy. ${buildDirRule(workdir)}${lint.length ? ` Lệnh format / lint của CI (chạy riêng từng lệnh, chỉ sửa trong các file conflict): ${lint.map((l) => `\`${l}\``).join(' · ')}.` : ''} \n   ${testRule}\n   \`tests\`: lệnh test đã chạy và số pass / fail; không chạy được thì command rỗng, passed 0, failed 0 và note vì sao.`,
    '7. Kết quả theo schema: status `done` khi mọi file hết conflict; `question` khi hai phía đổi cùng một hành vi theo hai cách và không đoán được nên giữ cách nào (nêu rõ 2 phương án). `resolutions`: một mục cho MỖI file conflict (và mỗi file sửa thêm, state `extra`) — conflict gì, gộp ra sao, chỗ người duyệt nên xem kỹ. `impact`: kết luận cho người duyệt — `none` khi chỉ ghép nguyên văn code hai phía (hành vi mỗi bên như cũ), `behavior` khi phải viết / sửa / bỏ code làm hành vi khác đi so với một phía (đổi ở đâu, hành vi gì, nên test gì). `summary` tiếng Việt, ngắn: tổng thể và điều còn chờ. `commits`, `cases` để rỗng.',
  ]
    .filter((x) => x !== '')
    .join('\n')
}

/** Where an Xcode build of this worktree goes: the folder Dung lượng knows and cleans with the worktree. */
export function buildDirRule(workdir: string): string {
  const dir = path.join(path.dirname(workdir), `.derived-${path.basename(workdir)}`)
  return `Build Xcode: luôn \`-derivedDataPath '${dir}'\` — không tự đặt thư mục build khác (app không biết để dọn). Chạy build ở foreground (Bash timeout tới 600000 ms), KHÔNG chạy nền rồi \`sleep\` chờ.`
}

export interface ResolveFile {
  path: string
  /** Still conflicting: markers in the file. */
  open: boolean
  /** Gone from the worktree (one side deleted it). */
  gone: boolean
}

/** Where a resolve task's merge stands in its worktree. */
export async function resolveState(t: TaskRow): Promise<{ merging: boolean; merged: boolean; files: ResolveFile[]; extra: string[]; fix: string[] }> {
  const r = resolveBasisOf(t.basis)
  const dir = t.worktree
  // A sync task's rebase stopped at a conflict reads like a merge in progress (unmerged index, stages 1–3).
  const inMerge = (await merging(dir)) || (await rebasing(dir))
  const merged = !inMerge && r ? Boolean(await contains(dir, 'HEAD', `refs/remotes/origin/${r.env}`)) : false
  const files: ResolveFile[] = []
  for (const f of r?.files ?? []) {
    const text = await fs.readFile(path.join(dir, f), 'utf8').catch(() => null)
    files.push({ path: f, open: text !== null && hasMarkers(text), gone: text === null })
  }
  // Other files the agent changed on top of the merge (not staged by it).
  const conflicted = new Set(r?.files ?? [])
  const extra = inMerge ? (await worktreeEdits(dir)).filter((f) => !conflicted.has(f)) : []
  // The merge is committed and something was fixed after it (a test, what CI found): its own commit.
  const fix = merged ? await worktreeEdits(dir) : []
  return { merging: inMerge, merged, files, extra, fix }
}

/** A file changed for the environment, outside the conflicts: a test, the app's logic, or a config / generated file. */
export interface AdaptFile {
  path: string
  kind: 'test' | 'logic' | 'config'
  added: number
  removed: number
  diff: string
  cut: boolean
}

export function adaptKind(file: string): AdaptFile['kind'] {
  if (/(^|\/)(tests?|[^/]*Tests|__tests__)\/|(^|\/)tests?\.rs$|(_test|_tests|Tests?|\.test|\.spec)\.[a-z]+$/.test(file)) return 'test'
  return /\.(pbxproj|resolved|lock|toml|ya?ml|json|plist|xcconfig|entitlements|strings|stringsdict|xcstrings|md)$/.test(file) ? 'config' : 'logic'
}

const ADAPT_SHOWN = 60_000

export async function resolveAdapts(t: TaskRow): Promise<AdaptFile[]> {
  const r = resolveBasisOf(t.basis)
  const m = r ? await envMerge(t.worktree, r.env) : null
  if (!r || !m?.ours || !m.theirs) return []
  const rank = { logic: 0, test: 1, config: 2 }
  return (await beyondMerge(t.worktree, m.ours, m.theirs, r.files))
    .map(({ path: p, diff }) => {
      const lines = diff.slice(diff.search(/^@@/m)).split('\n')
      const n = (c: string) => lines.filter((l) => l.startsWith(c)).length
      return { path: p, kind: adaptKind(p), added: n('+'), removed: n('-'), diff: diff.slice(0, ADAPT_SHOWN), cut: diff.length > ADAPT_SHOWN }
    })
    .sort((a, b) => rank[a.kind] - rank[b.kind] || a.path.localeCompare(b.path))
}

/** The merge commit as it is on the branch now (it may have been amended since the app made it). */
export async function mergeShaOf(t: TaskRow): Promise<string | undefined> {
  const r = resolveBasisOf(t.basis)
  if (!r || t.mode !== 'resolve') return r?.mergeSha
  return (await envMerge(t.worktree, r.env).catch(() => null))?.sha || r.mergeSha
}

export interface ImpactFile {
  path: string
  /** Not a conflicted file: changed beside the merge (to build). */
  extra: boolean
  work: number
  env: number
  /** Lines written while resolving (in neither side). */
  written: number
  /** Lines of a side left out of the result. */
  dropped: number
  /** Lines only moved (same text, another place). */
  moved: number
  /** Lines of the common base one side changed / removed, the result following that change. */
  followed: number
}

/**
 * What resolving did to each settled file, from its diff: lines kept word for word from either side, written new,
 * dropped. A file of only kept lines merged both sides as they were; written / dropped lines (and files changed
 * beside the merge) are where behaviour may differ from a side.
 */
export async function resolveImpact(t: TaskRow, settled: string[], extra: string[], inMerge: boolean): Promise<ImpactFile[]> {
  const sha = inMerge ? undefined : await mergeShaOf(t)
  const out: ImpactFile[] = []
  for (const [list, isExtra] of [[settled, false], [extra, true]] as const)
    for (const f of list) {
      const text = inMerge ? await diffFiles(t.worktree, [f]) : sha ? await mergeCommitDiff(t.worktree, sha, f) : ''
      // A file changed beside the merge: its diff is against the merged index, nothing of a base to follow.
      const base = isExtra ? '' : await mergeBaseText(t.worktree, f, sha)
      const sides = isExtra ? '' : await mergeSidesText(t.worktree, f, sha)
      out.push({ path: f, extra: isExtra, ...resolveCounts(parseMergeDiff(text), base, sides) })
    }
  return out
}
