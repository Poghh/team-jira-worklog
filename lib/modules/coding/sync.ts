import 'server-only'

import fs from 'node:fs/promises'
import path from 'node:path'

import { getCodingConfig, syncOf } from './config'
import { lintCommands } from './lint'
import { hasMarkers } from './conflict-text'
import { getRepo } from '../code-review/config'
import { featureRepos } from './model'
import { componentsRepoIn, pinnedIn, sdkReleaseOf } from './sdk-pin'
import { isRustSdk } from './sdk-local'
import { contains, fetchOrigin, fileAt, changes, continueRebase, merging, rebaseStep, rebasing, skipRebaseStep, startSync, unmergedFiles, worktreeEdits } from './git'
import { buildDirRule, resolveBasisOf } from './resolve'
import { meetingTestsRule } from './resolve-tests'
import { type TaskRow, getFeature, getTaskRow, insertMessage, patchTask } from './store'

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
  /** The SDK version note was put in the chat. */
  sdkWarned?: boolean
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
/**
 * An app repo's parent branch (iOS Lite) synced while the work has an SDK branch: the SDK version the app pins after
 * it. Master pins a release of the SDK's master; the branch pinned a release of the SDK branch. Once both carry the
 * new code, the app takes the SDK branch's newest release that has the SDK's master too — none yet: a new SDK build
 * is needed (the SDK branch synced first, then released), and the sync is not «green» until then.
 */
export async function sdkPinNote(task: TaskRow, s: SyncBasis, editable = true): Promise<{ prompt: string; warn: string }> {
  const none = { prompt: '', warn: '' }
  const f = getFeature(task.featureId)
  const app = getRepo(task.repoId)
  if (!f || !app || s.level !== 'parent' || isRustSdk(app.localPath)) return none
  const sdkRepo = featureRepos(f).map((r) => ({ r, repo: getRepo(r.repoId) })).find((x) => x.repo && isRustSdk(x.repo.localPath))
  if (!sdkRepo?.repo) return none
  const sdk = sdkRepo.repo
  const sdkBranch = sdkRepo.r.baseRef
  const ymlOnto = await fileAt(app.localPath, `refs/remotes/origin/${s.onto}`, 'project.yml')
  const ymlBranch = await fileAt(app.localPath, s.startSha, 'project.yml')
  const pinOnto = pinnedIn(ymlOnto)
  const pinBranch = pinnedIn(ymlBranch)
  if (!pinOnto && !pinBranch) return none
  await fetchOrigin(sdk.localPath).catch(() => {})
  const sdkFrom = syncOf(getCodingConfig(), sdk.id).from
  const sdkSynced = await contains(sdk.localPath, `refs/remotes/origin/${sdkBranch}`, `refs/remotes/origin/${sdkFrom}`)
  const rel = await sdkReleaseOf(sdk.localPath, sdkBranch, componentsRepoIn(ymlBranch) || componentsRepoIn(ymlOnto)).catch(() => null)
  const relFresh = rel ? await contains(sdk.localPath, rel.commitSha, `refs/remotes/origin/${sdkFrom}`) : false
  const relAll = rel ? await contains(sdk.localPath, rel.commitSha, `refs/remotes/origin/${sdkBranch}`).then(async (x) => x && (await contains(sdk.localPath, `refs/remotes/origin/${sdkBranch}`, rel.commitSha))) : false
  const head = [
    `## Phiên bản Rust SDK (${sdk.name}, nhánh \`${sdkBranch}\`)`,
    `- \`${s.onto}\` ghim \`${pinOnto || '?'}\`; nhánh \`${s.target}\` trước khi đồng bộ ghim \`${pinBranch || '?'}\`.`,
    `- Nhánh SDK ${sdkSynced ? `đã có code mới của \`${sdkFrom}\`` : `CHƯA có code mới của \`${sdkFrom}\` (chưa đồng bộ)`}.`,
    rel ? `- Bản phát hành mới nhất của nhánh SDK: \`${rel.version}\` (commit ${rel.commitSha.slice(0, 9)}${relFresh ? `, có code ${sdkFrom} của SDK` : `, CHƯA có code ${sdkFrom} của SDK`}${relAll ? ', đúng bản mới nhất của nhánh' : ', nhánh SDK có commit sau bản này'}).` : '- Nhánh SDK chưa có bản phát hành nào.',
  ]
  // Through without a conflict: an edit now is not in the commits the app pushes — said, not made.
  const frozen = 'Rebase đã xong nên KHÔNG sửa project.yml / Package.resolved lúc này (chỗ sửa sẽ không được push). Đọc project.yml hiện tại, ghi trong `summary` phiên bản đang ghim và phiên bản nên ghim.'
  if (!editable)
    return {
      prompt: [...head, frozen, rel && relFresh ? `Nên ghim: \`${rel.version}\`.` : `Chưa có bản SDK nào có cả code nhánh lẫn code \`${sdkFrom}\` của SDK: cần build SDK bản mới.`].join('\n'),
      warn: rel && relFresh ? `Sau đồng bộ, iOS Lite nên ghim SDK ${rel.version} (ghim ở task code của nhánh).` : `Cần build SDK bản mới cho nhánh ${sdkBranch} rồi ghim vào iOS Lite.`,
    }
  if (rel && relFresh) {
    return {
      prompt: [...head, `Ghim SDK \`${rel.version}\` ở gói Rust SDK trong project.yml (\`exactVersion: ${rel.version}\`, thay cho cả hai phía), rồi chạy \`xcodegen generate\`. Package.resolved: mục của gói SDK lấy theo phía \`${s.onto}\` nếu conflict (Xcode resolve lại theo project.yml khi build). Nói rõ phiên bản đã ghim trong \`summary\`.${relAll ? '' : ' Nhánh SDK còn commit sau bản này: ghi trong `summary` là nên build SDK bản mới.'}`].join('\n'),
      warn: relAll ? '' : `Nhánh SDK ${sdkBranch} có commit sau bản ${rel.version}: nên build SDK bản mới rồi ghim lại.`,
    }
  }
  const why = !sdkSynced ? `nhánh SDK ${sdkBranch} chưa đồng bộ ${sdkFrom}` : rel ? `bản ${rel.version} của nhánh SDK được build trước khi nhánh SDK có code ${sdkFrom}` : 'nhánh SDK chưa có bản phát hành nào'
  return {
    prompt: [...head, `Chưa có bản SDK nào vừa có code của nhánh vừa có code \`${sdkFrom}\` của SDK (${why}). Cần build SDK bản mới; app chưa ghim được. Gói SDK trong project.yml: giữ phiên bản của nhánh (\`${pinBranch || '?'}\`) cho hết conflict, KHÔNG tự đổi sang bản khác. Code của \`${s.onto}\` gọi API mới của SDK thì build có thể lỗi: đó là do thiếu SDK bản mới, ghi rõ trong \`summary\` (không sửa code cho khớp SDK cũ). Câu đầu \`summary\`: «Cần build SDK bản mới cho nhánh ${sdkBranch} rồi ghim lại.»`].join('\n'),
    warn: `Cần build SDK bản mới cho nhánh ${sdkBranch} (${why}), rồi ghim vào iOS Lite. Đồng bộ xong vẫn chưa build chạy được với code mới của ${s.onto} cho tới khi ghim bản đó.`,
  }
}

export async function prepareSync(task: TaskRow, workdir: string, testCmd = ''): Promise<string> {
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
  const sdkNote = await sdkPinNote(task, s, !finished).catch(() => ({ prompt: '', warn: '' }))
  // Said once in the chat, on the first turn: the user sees it before the agent's answer.
  if (sdkNote.warn && !s.sdkWarned) {
    insertMessage({ taskId: task.id, role: 'app', body: `📦 ${sdkNote.warn}`, state: 'done' })
    saveSync(task.id, { sdkWarned: true })
  }

  const lint = lintCommands(task.repoId, workdir)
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
    // A rebase step with commits still to come: those change the code again, and an Xcode / cargo build per step
    // takes long — the build is run once, on the last commit.
    step && step.n < step.total
      ? `5. Kiểm: bước ${step.n}/${step.total} — CHƯA build (còn ${step.total - step.n} commit sau sẽ đổi code tiếp). Đọc lại các file đã gộp cho đúng cú pháp và đủ ý hai phía; build một lần ở bước cuối.${lint.length ? ` Lệnh format / lint của CI (chạy riêng từng lệnh, chỉ trên file conflict): ${lint.map((l) => `\`${l}\``).join(' · ')}.` : ''}`
      : `5. Kiểm: build / compile được thì chạy. ${buildDirRule(workdir)} Lỗi build / lint đã có sẵn ở \`origin/${s.onto}\` (không do nhánh) thì ghi rõ, không sửa.${lint.length ? ` Lệnh format / lint của CI (chạy riêng từng lệnh, chỉ sửa trong file conflict): ${lint.map((l) => `\`${l}\``).join(' · ')}.` : ''} Chỉ báo bị chặn quyền khi đã chạy thử và bị từ chối thật.\n   ${await meetingTestsRule(workdir, s.startSha, `refs/remotes/origin/${s.onto}`, testCmd)}`,
    sdkNote.prompt,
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
