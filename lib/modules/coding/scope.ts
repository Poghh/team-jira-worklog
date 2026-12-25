import 'server-only'

import { getRepo } from '../code-review/config'
import type { RepoPreset } from '../code-review/model'
import { type FeatureRepo, type ItemKind, featureRepos, isItemKind, parentOfBranch, parseSteps, prTarget } from './model'
import { getCodingConfig, taskPrefixesOf } from './config'
import { resolveEnvOf } from './guard'
import type { FeatureRow, TaskRow } from './store'

/**
 * The repo a task works in and its parent branch there; improve PRs go to ctalk/develop. A work split per parent
 * task: the task's own parent branch (its parent task's), when it is one of them.
 */
export function taskScope(task: Pick<TaskRow, 'repoId' | 'baseRef'> & { mode?: string; branch?: string }, feature: FeatureRow): { repo: RepoPreset | undefined; base: string; target: string; kind: ItemKind } {
  const repos = featureRepos(feature)
  const fr: FeatureRepo | undefined = repos.find((r) => r.repoId === task.repoId) ?? repos[0]
  const kind: ItemKind = isItemKind(feature.kind) ? feature.kind : 'feature'
  const own = fr && parentOfBranch(parseSteps(feature.steps).split, fr.repoId, task.baseRef) ? task.baseRef : ''
  const base = own || fr?.baseRef || task.baseRef || feature.baseRef
  // A resolve branch is PR'd into the environment it settles, not where the work's branch goes.
  const env = task.mode === 'resolve' && task.branch ? resolveEnvOf(task.branch, taskPrefixesOf(getCodingConfig(), task.repoId)) : ''
  return { repo: fr ? getRepo(fr.repoId) : undefined, base, target: env || prTarget(kind, base), kind }
}
