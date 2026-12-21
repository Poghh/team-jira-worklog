import 'server-only'

import { getRepo } from '../code-review/config'
import { changedFiles, mergeBase, refExists, blobOf, commitsToPick } from './git'
import { pickedOf } from './mockup-code'
import { type TaskView, getTaskRow, listTasks } from './store'

/**
 * Where the open branches of a work would collide when merged into the work's
 * branch: two task branches of one repo changing the same files (a UI mockup
 * against a code task, two code tasks), or a task branch against what the
 * work's branch got since it was cut. Reads only (no merge is tried): a file
 * both sides changed to the same content merges cleanly; changed differently,
 * it is a conflict to settle. Each case comes with what to do.
 */

export interface ConflictSide {
  id: number
  label: string
  uiMockup: boolean
  state: string
  branch: string
}

export interface BranchConflict {
  key: string
  /** conflict: merging both / onto the base collides. pick: a UI mockup (never merged) the code task has not taken in yet — not a conflict. */
  kind: 'conflict' | 'pick'
  repo: string
  a: ConflictSide
  /** null: against the work's branch (`base`) as it is now. */
  b: ConflictSide | null
  base: string
  /** Changed on both sides, differently: to settle when the second one merges. */
  files: string[]
  /** Changed on both sides to the same content: merges cleanly. */
  same: string[]
  /** Mockup against code: the mockup's commits the code branch does not have (0 = it has them all). */
  mockupLeft?: number
  /** What to do, in a few lines (Vietnamese, for the user). */
  advice: string[]
  /** Whose agent to ask (the side that has to change). */
  askTaskId: number | null
}

const labelOf = (t: TaskView, app: string) => (t.uiMockup ? `Mockup UI ${app}` : `${t.keys[0] || t.jiraKey}`)

export async function featureConflicts(featureId: number): Promise<{ conflicts: BranchConflict[]; checked: number }> {
  const tasks = listTasks(featureId).filter((t) => t.mode === 'code' && t.branch && t.state !== 'merged' && t.state !== 'stopped')
  const out: BranchConflict[] = []
  let checked = 0
  const byRepo = new Map<string, TaskView[]>()
  for (const t of tasks) byRepo.set(t.repoId, [...(byRepo.get(t.repoId) ?? []), t])
  for (const [repoId, list] of byRepo) {
    const repo = getRepo(repoId)
    if (!repo?.localPath) continue
    const dir = repo.localPath
    // The branch as it is here: the local one (the worktree commits to it), else what was pushed.
    const refOf = async (t: TaskView) => ((await refExists(dir, `refs/heads/${t.branch}`)) ? t.branch : (await refExists(dir, `refs/remotes/origin/${t.branch}`)) ? `origin/${t.branch}` : '')
    const sides: Array<{ t: TaskView; ref: string; base: string; files: Set<string> }> = []
    for (const t of list) {
      const ref = await refOf(t)
      const base = `origin/${t.baseRef}`
      if (!ref || !(await refExists(dir, base))) continue
      const mb = await mergeBase(dir, ref, base)
      if (!mb) continue
      sides.push({ t, ref, base, files: new Set(await changedFiles(dir, mb, ref).catch(() => [] as string[])) })
    }
    const side = (t: TaskView): ConflictSide => ({ id: t.id, label: labelOf(t, repo.name), uiMockup: t.uiMockup, state: t.state, branch: t.branch })
    // Each branch against what its base got since it was cut (a mockup never merges: nothing to collide with).
    for (const s of sides.filter((x) => !x.t.uiMockup)) {
      checked++
      const mb = await mergeBase(dir, s.ref, s.base)
      if (!mb) continue
      const moved = new Set(await changedFiles(dir, mb, s.base).catch(() => [] as string[]))
      const both = [...s.files].filter((f) => moved.has(f))
      if (!both.length) continue
      const { diff, same } = await split(dir, s.ref, s.base, both)
      if (!diff.length) continue
      out.push({
        kind: 'conflict',
        key: `${s.t.id}-base`,
        repo: repo.name,
        a: side(s.t),
        b: null,
        base: s.t.baseRef,
        files: diff,
        same,
        advice: [
          `${s.t.baseRef} đã có thay đổi (task khác đã merge / sync master) đụng cùng file với nhánh ${s.t.branch}.`,
          `Trước khi PR / merge: cập nhật nhánh task theo ${s.t.baseRef} (rebase hoặc merge ${s.t.baseRef} vào) và xử lý conflict ở các file dưới — nhờ agent của task làm, bạn duyệt trước khi push.`,
        ],
        askTaskId: s.t.id,
      })
    }
    // Each pair of branches of this repo.
    for (let i = 0; i < sides.length; i++)
      for (let j = i + 1; j < sides.length; j++) {
        const [x, y] = [sides[i], sides[j]]
        if (x.base !== y.base) continue
        checked++
        const mock = x.t.uiMockup ? x : y.t.uiMockup ? y : null
        const codeSide = mock === x ? y : x
        if (mock && codeSide.t.uiMockup) continue
        const both = [...x.files].filter((f) => y.files.has(f))
        const { diff, same } = await split(dir, x.ref, y.ref, both)
        if (mock) {
          // A mockup is never merged: the code task takes its UI by cherry-pick («Lấy code mockup»). Only what is left to take.
          const taken = pickedOf(getTaskRow(codeSide.t.id)?.basis ?? '')?.shas ?? []
          const left = ((await commitsToPick(dir, codeSide.ref, mock.ref).catch(() => null)) ?? []).filter((c) => !taken.includes(c.sha)).length
          if (!left) continue
          const code = labelOf(codeSide.t, repo.name)
          out.push({
            kind: 'pick',
            key: `${mock.t.id}-${codeSide.t.id}`,
            repo: repo.name,
            a: side(mock.t),
            b: side(codeSide.t),
            base: x.t.baseRef,
            files: diff,
            same,
            mockupLeft: left,
            advice: [
              `${code} chưa có ${left} commit UI của mockup${diff.length ? `; ${diff.length} file hai bên sửa khác nhau — lấy vào sẽ phải gộp` : ''}.`,
              `Task code cần UI này → bấm «Lấy code mockup» trên ${code} (cherry-pick; xung đột thì agent gộp tay, giữ logic thật). Task code đã tự làm UI đó rồi → không cần lấy. Mockup không merge vào nhánh feature.`,
            ],
            askTaskId: codeSide.t.id,
          })
        } else if (diff.length) {
          // Two code tasks: the one the other waits for (or the older) goes first; the second settles the conflict.
          const first = y.t.waitFor.some((k) => x.t.keys.includes(k)) ? x : x.t.waitFor.some((k) => y.t.keys.includes(k)) ? y : x.t.id < y.t.id ? x : y
          const second = first === x ? y : x
          out.push({
            kind: 'conflict',
            key: `${x.t.id}-${y.t.id}`,
            repo: repo.name,
            a: side(first.t),
            b: side(second.t),
            base: x.t.baseRef,
            files: diff,
            same,
            advice: [
              `${labelOf(first.t, repo.name)} và ${labelOf(second.t, repo.name)} cùng sửa ${diff.length} file theo hai cách khác nhau.`,
              `Nên: merge ${labelOf(first.t, repo.name)} trước${second.t.waitFor.length ? ' (task kia đang đợi nó)' : ''}; xong thì ${labelOf(second.t, repo.name)} cập nhật theo ${x.t.baseRef} và xử lý conflict ở các file dưới — nhờ agent của ${labelOf(second.t, repo.name)}, bạn duyệt trước khi push.`,
            ],
            askTaskId: second.t.id,
          })
        }
      }
  }
  return { conflicts: out, checked }
}

/** Files changed on both sides: to the same content (clean) or not (a conflict to settle). */
async function split(dir: string, a: string, b: string, files: string[]): Promise<{ diff: string[]; same: string[] }> {
  const diff: string[] = []
  const same: string[] = []
  for (const f of files) ((await blobOf(dir, a, f)) === (await blobOf(dir, b, f)) ? same : diff).push(f)
  return { diff, same }
}

/** The message to a task's agent about one conflict: look, propose, settle only what the user approves. */
export function conflictBrief(c: BranchConflict): string {
  if (c.kind === 'pick')
    return [
      `[Code mockup] Nhánh mockup ${c.a.branch} có ${c.mockupLeft ?? 0} commit UI đã chốt mà nhánh này chưa có (mockup không merge vào ${c.base}; task code lấy bằng cherry-pick).`,
      c.files.length ? `File hai bên sửa khác nhau: ${c.files.join(', ')}.` : '',
      'Việc của bạn: so code UI của nhánh này với mockup (git log / git diff nhánh mockup), nói rõ task này còn thiếu phần UI nào của mockup hay đã tự làm đủ (khác chỗ nào, vì sao). Chưa lấy / sửa gì — người dùng quyết có bấm «Lấy code mockup» không.',
    ]
      .filter(Boolean)
      .join('\n')
  const other = c.b && c.askTaskId === c.b.id ? c.a : c.b
  return [
    `[Kiểm tra conflict] Nhánh của task này sẽ conflict khi merge vào ${c.base}${other ? ` cùng với ${other.label} (nhánh ${other.branch})` : ` (nhánh ${c.base} đã đổi sau khi tách)`}.`,
    `File hai bên sửa khác nhau: ${c.files.join(', ')}.`,
    ...c.advice.map((x) => `- ${x}`),
    'Việc của bạn: so từng file (git diff giữa hai nhánh), nói rõ mỗi file bên nào nên giữ / gộp thế nào và vì sao, rồi đề xuất cách xử lý cho cả việc (thứ tự merge, rebase / lấy code, có cần dừng task nào). Chưa rebase / merge / push khi người dùng chưa duyệt; được sửa code trong worktree nếu cần gộp tay, commit để người dùng duyệt.',
  ].join('\n')
}
