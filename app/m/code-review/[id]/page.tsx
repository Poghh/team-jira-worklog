import { notFound } from 'next/navigation'
import { connection } from 'next/server'

import { ModuleGate } from '@/lib/modules/gate'
import { checkClaude } from '@/lib/modules/code-review/claude'
import { getRepo, getReviewConfig, getTemplates, resolveAddressee } from '@/lib/modules/code-review/config'
import { type ConfluenceAccess, checkConfluenceAccess } from '@/lib/modules/code-review/confluence'
import type { GithubAccess } from '@/lib/modules/code-review/github'
import { forgeOf } from '@/lib/modules/forge'
import { checkAccess, webRepo } from '@/lib/modules/forge/review'
import { ensureTicker, tick } from '@/lib/modules/code-review/runner'
import { findPrItem, getItem } from '@/lib/modules/code-review/store'
import { isModuleEnabled } from '@/lib/modules/state'

import { ReviewDetail } from './detail'

export default async function ReviewItemPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ tab?: string }>
}) {
  await connection()
  if (!isModuleEnabled('code-review')) return <ModuleGate id="code-review">{null}</ModuleGate>

  const { id } = await params
  const { tab } = await searchParams
  const item = getItem(Number(id))
  if (!item) notFound()

  ensureTicker()
  await tick()

  const repo = item.repoId ? getRepo(item.repoId) : undefined
  // Decides the UI: send / reply / resolve when the token may comment, Copy
  // only when it may not. Cached for ten minutes; "Kiểm tra lại" forces it.
  const access: GithubAccess =
    item.kind === 'pr' && item.prNumber && repo && forgeOf(repo)
      ? await checkAccess(repo, item.prNumber)
      : { read: false, write: false, reason: '' }
  // Same for Confluence pages of a doc review: send buttons only when the account may comment.
  const cfAccess: ConfluenceAccess =
    item.kind === 'doc' && item.sources[0]
      ? await checkConfluenceAccess(item.sources[0].pageId)
      : { read: false, write: false, reason: '' }
  return (
    <ModuleGate id="code-review">
      <ReviewDetail
        item={item}
        repoName={repo?.name ?? ''}
        // GitHub: owner/name; GitLab: the project's web address (links read the same — model.webBase).
        githubRepo={repo ? webRepo(repo) : ''}
        claude={await checkClaude()}
        initialTab={tab === 'discussion' || tab === 'code' || tab === 'commits' ? tab : 'review'}
        access={access}
        cfAccess={cfAccess}
        addressee={resolveAddressee(item)}
        templates={getTemplates()}
        repos={getReviewConfig().repos.map((r) => ({ ...r, web: webRepo(r) }))}
        linkedItems={Object.fromEntries(
          item.links
            .filter((l) => l.prNumber)
            .map((l) => [`${l.repoId}#${l.prNumber}`, findPrItem(l.repoId, l.prNumber!)?.id ?? 0])
            .filter(([, id]) => id),
        )}
      />
    </ModuleGate>
  )
}
