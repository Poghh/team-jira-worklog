import 'server-only'

import { syncTaskPr } from './pr'
import type { TaskView } from './store'

/**
 * A code task whose branch is merged into its parent already (squash or not): the state the app keeps, else its PR read
 * through the cached forge client (a squash merge leaves no commit of the branch in the parent for git to find).
 * Such a task is not worked on again — later changes go to the step Chia task Jira.
 */
export async function mergedTask(t: TaskView): Promise<boolean> {
  if (t.mode !== 'code' || t.uiMockup || !t.branch) return false
  if (t.state === 'merged') return true
  return Boolean((await syncTaskPr(t.id).catch(() => ({ pr: null }))).pr?.merged)
}
