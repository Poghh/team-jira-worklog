import 'server-only'

import type { RepoPreset } from '../code-review/model'

/**
 * Where a repo's pull / merge requests live — GitHub or GitLab, per repo (Code review → Cấu hình → Repo). The Coding
 * module asks here instead of calling GitHub directly, so a repo moved to GitLab (or back) is one setting.
 */

export type Forge = 'github' | 'gitlab'

export interface ReviewRef {
  number: number
  url: string
  title: string
  state: 'open' | 'closed'
  merged: boolean
  mergedAt: string | null
  draft: boolean
  author: string
}

type Repo = Pick<RepoPreset, 'githubRepo' | 'forge' | 'gitlabProject'>

/** The repo's forge, or null when it names none (branches only, no PR / MR reads). */
export function forgeOf(repo: Repo | undefined | null): Forge | null {
  if (!repo) return null
  if (repo.forge === 'gitlab') return repo.gitlabProject ? 'gitlab' : null
  return repo.githubRepo ? 'github' : null
}

/** What its requests are called: PR on GitHub, MR on GitLab. */
export const reviewWord = (repo: Repo | undefined | null) => (forgeOf(repo) === 'gitlab' ? 'MR' : 'PR')
export const forgeName = (repo: Repo | undefined | null) => (forgeOf(repo) === 'gitlab' ? 'GitLab' : 'GitHub')

/** Why a repo cannot be read for PRs / MRs, in the user's words. */
export const noForgeMessage = (repo: Repo | undefined | null) =>
  repo?.forge === 'gitlab' ? 'Repo chưa điền GitLab project (group/name) trong Cấu hình Code review.' : 'Repo chưa có GitHub repo trong Cấu hình Code review.'

/** PRs / MRs from `head` into `base`, any state (cached reads on both forges). */
export async function reviewsForHead(repo: Repo, head: string, base: string): Promise<ReviewRef[]> {
  const f = forgeOf(repo)
  if (f === 'gitlab') return (await import('./gitlab')).mergeRequestsFor(repo.gitlabProject!, head, base)
  if (f === 'github') return (await import('../code-review/github')).pullsForHead(repo.githubRepo, head, base)
  return []
}

/** The forge's page to open a new PR / MR from `head` into `base` ('' without a forge). */
export async function newReviewUrl(repo: Repo, head: string, base: string): Promise<string> {
  const f = forgeOf(repo)
  if (f === 'gitlab') return (await import('./gitlab')).newMergeRequestUrl(repo.gitlabProject!, head, base)
  if (f === 'github') return `https://github.com/${repo.githubRepo}/compare/${base}...${head}?expand=1`
  return ''
}
