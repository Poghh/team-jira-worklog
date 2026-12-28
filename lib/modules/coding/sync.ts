import 'server-only'

import fs from 'node:fs/promises'
import path from 'node:path'

import { getCodingConfig } from './config'
import { hasMarkers } from './conflict-text'
import { changes, continueRebase, merging, rebaseStep, rebasing, skipRebaseStep, startSync, unmergedFiles, worktreeEdits } from './git'
import { buildDirRule, resolveBasisOf } from './resolve'
import { type TaskRow, getTaskRow, patchTask } from './store'

/**
 * New code brought into a work's branch (rules §2), by the app on the user's click — iOS Lite / Lite SDK: master into
 * the feature parent branch (rebase until it reached ctalk/develop, then merge), then each task in progress rebased
 * from its parent. Done in a detached worktree of its own (a task row of mode `sync`): the app runs the rebase /
 * merge, the agent settles each conflict without any git write, the app carries the rebase on, the user approves the
 * push — `--force-with-lease` on the sha the branch had when it started, after a rebase.
 *
 * The conflicted files of the step in hand live in `basis.resolve` like a resolve task's, so its views and the
 * agent's per-file answer work unchanged; `basis.sync` says what is synced.
 */

export interface SyncBasis {
  target: string
  onto: string
  op: 'rebase' | 'merge'
  level: 'parent' | 'task'
  /** origin's target when the sync was made: where it starts, and the lease of the push. */
  startSha: string
  /** The code task whose branch this is (level task): its worktree goes to origin's copy after the push. */
  codeTaskId?: number
  /** The rebase / merge has been run in the worktree. */
  started?: boolean
  /** Commits of the branch replayed with a conflict, in order (rebase). */
  steps?: SyncStep[]
  /** The user's choice: after each commit in conflict, wait for «Duyệt & chạy tiếp» instead of carrying on. */
  pause?: boolean
  /** Nothing left to settle: the rebase went through / the merge is committed. */
  done?: boolean
  /** The merge commit (op merge), once the user committed it. */
  mergeSha?: string
  /** HEAD pushed to the branch. */
  pushedSha?: string
}

export interface SyncStep {
  n: number
  total: number
  sha: string
  subject: string
  files: string[]
  /** Kept when the step was carried on: what the agent decided per file of it, and its conclusion. */
  decisions?: Record<string, import('./resolve').ResolveDecision>
  impact?: { level: 'none' | 'behavior'; text: string }
  /** Carried on (its files staged, the rebase went past it). */
  passed?: boolean
}

export function syncBasisOf(basis: string | null): SyncBasis | null {
  try {
    const s = (JSON.parse(basis || '{}') as { sync?: SyncBasis }).sync
    return s && typeof s.target === 'string' && typeof s.onto === 'string' ? s : null
  } catch {
    return null
  }
}

function patch(taskId: number, fn: (b: Record<string, unknown>) => Record<string, unknown>) {
  let b: Record<string, unknown> = {}
  try {
    b = JSON.parse(getTaskRow(taskId)?.basis || '{}')
  } catch {}
  patchTask(taskId, { basis: JSON.stringify(fn(b)) })
}

export function saveSync(taskId: number, s: Partial<SyncBasis>) {
  patch(taskId, (b) => ({ ...b, sync: { ...(b.sync as SyncBasis), ...s } }))
}

/** The step in hand's conflicted files, as a resolve task's (its earlier decisions kept). */
function saveStepFiles(taskId: number, onto: string, files: string[]) {
  patch(taskId, (b) => ({ ...b, resolve: { ...(resolveBasisOf(JSON.stringify(b)) ?? {}), env: onto, files } }))
}

const name = (s: SyncBasis) => (s.op === 'rebase' ? `rebase ${s.target} lên origin/${s.onto}` : `merge origin/${s.onto} vào ${s.target}`)

/**
 * Before each agent turn: the rebase / merge run once, then where it stands — the commit in hand and its conflicted
 * files. Returns the agent's prompt.
 */
export async function prepareSync(task: TaskRow, workdir: string): Promise<string> {
  const s = syncBasisOf(task.basis)
  if (!s) throw new Error('Task đồng bộ thiếu thông tin nhánh.')
  const sync = { target: s.target, onto: s.onto }
  if (!s.started) {
    if ((await changes(workdir)).length) throw new Error('Worktree đồng bộ còn thay đổi chưa commit.')
    await startSync(workdir, sync, s.op)
    saveSync(task.id, { started: true })
  }
  let step = s.op === 'rebase' && (await rebasing(workdir)) ? await rebaseStep(workdir) : null
  let files = (await rebasing(workdir)) || (await merging(workdir)) ? await unmergedFiles(workdir) : []
  // A replayed commit with nothing left to apply (the new code has it already): dropped, on to the next one.
  for (let i = 0; i < 50 && s.op === 'rebase' && step && !files.length && !(await worktreeEdits(workdir)).length; i++) {
    await skipRebaseStep(workdir, sync)
    step = (await rebasing(workdir)) ? await rebaseStep(workdir) : null
    files = step ? await unmergedFiles(workdir) : []
  }
  if (step && files.length) {
    const steps = (syncBasisOf(getTaskRow(task.id)?.basis ?? null)?.steps ?? []).filter((x) => x.sha !== step!.sha)
    saveSync(task.id, { steps: [...steps, { ...step, files }] })
  }
  if (files.length) saveStepFiles(task.id, s.onto, files)
  const finished = s.op === 'rebase' ? !(await rebasing(workdir)) : !(await merging(workdir))
  if (finished && s.op === 'rebase') saveSync(task.id, { done: true })

  const lint = (getCodingConfig().repoTests[task.repoId]?.lint ?? '').split('\n').map((x) => x.trim()).filter(Boolean)
  const sides =
    s.op === 'rebase'
      ? `Đang rebase: HEAD (ours, stage 2) = \`origin/${s.onto}\` cộng các commit của nhánh đã áp lại trước đó; phía kia (theirs, stage 3) = commit ${step ? `${step.n}/${step.total} \`${step.sha.slice(0, 10)}\` «${step.subject}»` : ''} của nhánh \`${s.target}\` đang được áp lại lên code mới.`
      : `Đang merge: HEAD (ours) = nhánh \`${s.target}\`; origin/${s.onto} (theirs) = code mới.`
  return [
    `# Đồng bộ ${task.jiraKey} · ${name(s)}`,
    '',
    `Worktree: \`${workdir}\` (detached HEAD — app tự push lên \`${s.target}\` khi người dùng duyệt). App đã chạy ${s.op === 'rebase' ? `\`git rebase origin/${s.onto}\`` : `\`git merge --no-commit --no-ff origin/${s.onto}\``} theo quy tắc §2.`,
    finished
      ? `${s.op === 'rebase' ? 'Rebase đã chạy hết, không còn conflict.' : 'Merge không còn file conflict.'} Việc của bạn: kiểm code của nhánh còn đúng trên code mới — build / compile được, chỗ nhánh gọi code mà ${s.onto} vừa đổi (đổi tên, đổi tham số, xoá) thì sửa và nói rõ.`
      : `${sides}\nFile conflict (${files.length}):\n${files.map((f) => `- \`${f}\``).join('\n')}`,
    '',
    'Việc của bạn:',
    s.op === 'rebase'
      ? `1. Từng file: hiểu commit đang áp lại muốn làm gì (\`git show ${step?.sha.slice(0, 10) ?? '<commit>'}\`) và ${s.onto} đã đổi gì ở đó (\`git log --oneline ${step?.sha.slice(0, 10) ?? '<commit>'}^..origin/${s.onto} -- <file>\`). Kết quả = code mới của ${s.onto} cộng đúng ý của commit này — không kéo trước thay đổi của commit sau, không bỏ thay đổi của ${s.onto}.`
      : `1. Từng file: hiểu hai phía — nhánh ${s.target} (ours) và code mới của ${s.onto} (theirs): \`git log --oneline HEAD...origin/${s.onto} -- <file>\`. Giữ ý của cả hai.`,
    '2. File sinh ra / cấu hình (project.pbxproj, Package.resolved, *.lock, project.yml, file strings): gộp đủ mục của cả hai phía. Repo dùng XcodeGen: sửa project.yml cho hết conflict rồi chạy `xcodegen generate` (không nối lệnh khác) để sinh lại project.pbxproj.',
    '3. Xoá hết dấu `<<<<<<<` `=======` `>>>>>>>`. Chỉ sửa những gì cần để hết conflict và build được; sửa thêm chỗ khác thì nói rõ.',
    `4. Không chạy lệnh git ghi (add, commit, rebase, merge, checkout, restore, reset, stash) — app tự stage${s.op === 'rebase' ? ', chạy `git rebase --continue` (và giao lại bạn nếu commit sau còn conflict)' : ' và tạo merge commit khi người dùng duyệt'}.`,
    `5. Kiểm: build / compile được thì chạy (không cần cả bộ test). ${buildDirRule(workdir)}${lint.length ? ` Lệnh format / lint của CI (chạy riêng từng lệnh, chỉ sửa trong file conflict): ${lint.map((l) => `\`${l}\``).join(' · ')}.` : ''} Chỉ báo bị chặn quyền khi đã chạy thử và bị từ chối thật.`,
    '6. Kết quả theo schema: status `done` khi mọi file của bước này hết conflict; `question` khi không đoán được nên giữ cách nào (nêu 2 phương án). `resolutions`: một mục cho MỖI file conflict (và file sửa thêm, state `extra`) — conflict gì, gộp ra sao, chỗ nên xem kỹ. `impact`: `none` khi chỉ ghép nguyên văn, `behavior` khi đổi hành vi so với một phía (ở đâu, nên test gì). `summary` tiếng Việt, ngắn. `commits`, `cases` để rỗng.',
  ]
    .filter((x) => x !== '')
    .join('\n')
}

/**
 * After an agent turn ended `done`: a rebase carried on — the step's files (and the agent's other edits) staged,
 * `--continue`, empty commits skipped. `again` = stopped at a next conflict (another agent turn); `done` = through.
 */
export async function advanceSync(task: TaskRow): Promise<{ state: 'again' | 'done' | 'open' | 'merge'; message: string }> {
  const s = syncBasisOf(task.basis)
  if (!s || !task.worktree) return { state: 'open', message: '' }
  const dir = task.worktree
  if (s.op === 'merge') return { state: 'merge', message: '' }
  if (!(await rebasing(dir))) {
    saveSync(task.id, { done: true })
    return { state: 'done', message: '' }
  }
  const sync = { target: s.target, onto: s.onto }
  const files = resolveBasisOf(task.basis)?.files ?? []
  const open: string[] = []
  for (const f of files) {
    const text = await fs.readFile(path.join(dir, f), 'utf8').catch(() => null)
    if (text !== null && hasMarkers(text)) open.push(f)
  }
  if (open.length) return { state: 'open', message: `Còn dấu conflict trong: ${open.join(', ')}.` }
  const before = await rebaseStep(dir)
  // What was decided for this commit, kept with it: the next step's turn overwrites the files' decisions.
  const rb = resolveBasisOf(task.basis)
  const steps = (s.steps ?? []).map((x) => (x.sha === before?.sha ? { ...x, passed: true, decisions: Object.fromEntries(x.files.map((f) => [f, rb?.decisions?.[f]]).filter(([, d]) => d)), ...(rb?.impact ? { impact: rb.impact } : {}) } : x))
  saveSync(task.id, { steps })
  const staged = [...new Set([...(await unmergedFiles(dir)), ...(await worktreeEdits(dir))])]
  await continueRebase(dir, sync, staged)
  for (let i = 0; i < 50; i++) {
    if (!(await rebasing(dir))) {
      saveSync(task.id, { done: true })
      return { state: 'done', message: `Rebase xong ${before ? `(${before.total} commit)` : ''}.` }
    }
    const step = await rebaseStep(dir)
    const left = await unmergedFiles(dir)
    if (left.length) return { state: 'again', message: `Rebase dừng ở commit ${step ? `${step.n}/${step.total} «${step.subject}»` : 'kế tiếp'}: ${left.length} file conflict.` }
    // Stopped with nothing conflicting: the commit is empty on the new code (it has that change already) — dropped.
    await skipRebaseStep(dir, sync)
  }
  return { state: 'open', message: 'Rebase không đi tiếp được — xem worktree.' }
}
