import { connection } from 'next/server'

import { ModuleGate } from '@/lib/modules/gate'
import { checkClaude } from '@/lib/modules/code-review/claude'
import { getReviewConfig, getTemplates } from '@/lib/modules/code-review/config'
import { ensureTicker, tick } from '@/lib/modules/code-review/runner'
import { listItems } from '@/lib/modules/code-review/store'
import { lastUpdates } from '@/lib/modules/code-review/updates-cache'
import { webRepo } from '@/lib/modules/forge/review'
import { isModuleEnabled } from '@/lib/modules/state'

import { CodeReview } from './review'

export default async function CodeReviewPage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  await connection()
  if (!isModuleEnabled('code-review')) return <ModuleGate id="code-review">{null}</ModuleGate>

  // Bring every round up to date before drawing it: a review may have
  // finished while nobody had this page open.
  ensureTicker()
  await tick()

  const cfg = getReviewConfig()
  const items = listItems('open')
  const claude = await checkClaude()

  return (
    <ModuleGate id="code-review">
      <CodeReview
        claude={claude}
        repos={cfg.repos.map((r) => ({ ...r, web: webRepo(r) }))}
        runner={{ concurrency: cfg.concurrency, claudeBin: cfg.claudeBin, model: cfg.model, effort: cfg.effort, globalRules: cfg.globalRules, commentLang: cfg.commentLang, copilotLang: cfg.copilotLang }}
        items={items}
        templates={getTemplates()}
        updates={lastUpdates(items)}
        view={(await searchParams).view ?? ''}
      />
    </ModuleGate>
  )
}
