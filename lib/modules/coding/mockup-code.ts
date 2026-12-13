import 'server-only'

import { getRepo } from '../code-review/config'
import { isMockupArtifact, isTestFile } from './commit-rules'
import { changes, commitsToPick } from './git'
import { type TaskView, getTaskRow, listTasks } from './store'

/** What a code task took from the UI-mockup branch ("Lấy code mockup"): kept in its basis. */
export interface MockupPicked {
  /** The mockup branch's last commit taken. */
  head: string
  shas: string[]
  at: number
}

export interface MockupCode {
  mockupTaskId: number
  mockupTitle: string
  branch: string
  /** Mockup commits not in the task branch yet (none = all taken), oldest first. */
  commits: Array<{ sha: string; subject: string }>
  /** Files changed in the mockup worktree and not committed: they cannot be taken yet. */
  uncommitted: number
  picked?: MockupPicked
}

export function pickedOf(basis: string): MockupPicked | undefined {
  try {
    return (JSON.parse(basis || '{}') as { mockupPicked?: MockupPicked }).mockupPicked
  } catch {
    return undefined
  }
}

/**
 * The UI-mockup code a code task can reuse: the commits on its app's mockup
 * task branch not yet in the task's branch (or, before the branch is made, in
 * the work's branch). Null when there is no mockup code for this app.
 */
export async function mockupCodeFor(t: TaskView): Promise<MockupCode | null> {
  if (t.mode !== 'code' || t.uiMockup || t.state === 'merged') return null
  const repo = getRepo(t.repoId)
  const mock = listTasks(t.featureId).find((x) => x.uiMockup && x.repoId === t.repoId && x.branch)
  // Merged into the feature branch (often squashed into one commit): task branches cut from it have the UI, nothing to take.
  if (!repo?.localPath || !mock || mock.state === 'merged') return null
  const ours = t.worktree && t.branch ? t.branch : `origin/${t.baseRef}`
  const commits = await commitsToPick(repo.localPath, ours, mock.branch)
  if (commits === null) return null
  const uncommitted = mock.worktree ? (await changes(mock.worktree).catch(() => [])).filter((c) => !isMockupArtifact(c.path) && !isTestFile(c.path)).length : 0
  if (!commits.length && !uncommitted && !pickedOf(getTaskRow(t.id)?.basis ?? '')) return null
  return { mockupTaskId: mock.id, mockupTitle: mock.title, branch: mock.branch, commits, uncommitted, picked: pickedOf(getTaskRow(t.id)?.basis ?? '') }
}

/** For the agent of a code task: UI already coded and approved in the mockup, so it is not written again. */
export async function mockupNote(t: TaskView): Promise<string> {
  const m = await mockupCodeFor(t).catch(() => null)
  if (!m) return ''
  if (m.picked && !m.commits.length) return `## Code UI mockup\nNhánh này đã có code UI mockup đã chốt (lấy từ ${m.branch}). Dùng lại UI đó, KHÔNG code lại; việc của bạn là nối dữ liệu / logic thật.`
  if (!m.commits.length) return ''
  return [
    '## Code UI mockup chưa lấy về',
    `Nhánh mockup ${m.branch} có ${m.commits.length} commit UI đã chốt chưa có trong nhánh này:`,
    ...m.commits.slice(-10).map((c) => `- ${c.sha.slice(0, 8)} ${c.subject}`),
    'Người dùng lấy về bằng nút «Lấy code mockup» trên trang task. Task này cần UI đó mà chưa có thì ĐỪNG tự code lại: trả `status: "question"` nhờ người dùng bấm lấy code mockup trước.',
  ].join('\n')
}
