import 'server-only'

import { getRepo } from '../code-review/config'
import type { RepoPreset } from '../code-review/model'
import { type FeatureRepo, type ItemKind, featureRepos, isItemKind, prTarget } from './model'
import type { FeatureRow, TaskRow } from './store'

/** The repo a task works in and its parent branch there; improve PRs go to ctalk/develop. */
export function taskScope(task: Pick<TaskRow, 'repoId' | 'baseRef'>, feature: FeatureRow): { repo: RepoPreset | undefined; base: string; target: string; kind: ItemKind } {
  const repos = featureRepos(feature)
  const fr: FeatureRepo | undefined = repos.find((r) => r.repoId === task.repoId) ?? repos[0]
  const kind: ItemKind = isItemKind(feature.kind) ? feature.kind : 'feature'
  const base = fr?.baseRef || task.baseRef || feature.baseRef
  return { repo: fr ? getRepo(fr.repoId) : undefined, base, target: prTarget(kind, base), kind }
}
