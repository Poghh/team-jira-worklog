import Link from 'next/link'
import { connection } from 'next/server'

import { getBatch, listBatches } from '@/lib/batch/store'
import { listEpics } from '@/lib/jira/create'
import { jiraBlockedBy } from '@/lib/jira/client'
import { getProjectMeta } from '@/lib/jira/meta'
import { getSprints, sprintPrefix } from '@/lib/jira/sprints'
import { SETTING_KEYS, getSetting, getTeamScope } from '@/lib/settings'
import { listPrefixes } from '@/lib/drafts'

import { JiraDown } from '../../jira-down'
import { BatchComposer } from './batch'

export default async function BatchPage(props: PageProps<'/new/batch'>) {
  try {
    return await batchPage(props)
  } catch (error) {
    if (!jiraBlockedBy(error)) throw error
    return <JiraDown error={error} retryHref="/new/batch" />
  }
}

async function batchPage(props: PageProps<'/new/batch'>) {
  await connection()

  if (!getSetting(SETTING_KEYS.jiraApiToken)) {
    return (
      <div className="rounded-[9px] border border-line bg-surface p-[17px] text-[13px]">
        Chưa cấu hình Jira —{' '}
        <Link href="/settings" className="text-accent-ink underline underline-offset-2">
          mở Settings
        </Link>
      </div>
    )
  }

  const sp = await props.searchParams
  const idParam = Array.isArray(sp.id) ? sp.id[0] : sp.id
  const batch = idParam ? getBatch(Number(idParam)) : null

  const [meta, { sprints, current }, epics] = await Promise.all([getProjectMeta(), getSprints(), listEpics()])
  const pattern = getSetting(SETTING_KEYS.sprintPrefixPattern) ?? '[spt {n}]'

  return (
    <>
      <header className="mb-4">
        <div className="font-mono text-[10.5px] uppercase tracking-[0.09em] text-ink-3">
          <Link href="/new" className="hover:text-ink">
            Task mới
          </Link>{' '}
          / Tạo hàng loạt
        </div>
        <h1 className="text-xl font-semibold tracking-tight">Tạo task từ file markdown</h1>
        <p className="mt-1 text-[12.5px] text-ink-3">
          Dán hoặc thả file md, xem lại cây Task → Subtask, sửa xong mới tạo. Chưa bấm xác nhận thì Jira chưa có gì.
        </p>
      </header>

      <BatchComposer
        key={batch?.id ?? 'new'}
        batch={batch}
        epics={epics}
        sprints={sprints.map((s) => ({ id: s.id, name: s.name, current: Boolean(s.current) }))}
        currentSprintId={current?.id ?? null}
        sprintPrefix={current ? sprintPrefix(current.name, pattern) : null}
        team={getTeamScope()}
        prefixLibrary={listPrefixes()}
        hasSubtaskType={meta.issueTypes.some((t) => t.subtask)}
        saved={listBatches()}
      />
    </>
  )
}
