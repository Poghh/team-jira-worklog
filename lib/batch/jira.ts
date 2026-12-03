import 'server-only'

import { getTeamScope, requireProjectKey } from '../settings'
import { type JiraIssue, JiraError, jiraFetch, searchJql } from '../jira/client'
import { type BatchItem, type JiraCheck, similarTitle } from './model'

/**
 * Read-only look at Jira before a batch is created: does each existing key the
 * file names exist (and is it a Task, not a Subtask), and does any row repeat
 * an issue that is already open for the team.
 */
export async function checkBatch(items: BatchItem[]): Promise<JiraCheck> {
  const live = items.filter((i) => i.include && !i.key)
  const keys = [...new Set(live.filter((i) => i.parentId === null && i.existingKey).map((i) => i.existingKey!))]

  const existing: JiraCheck['existing'] = {}
  await Promise.all(
    keys.map(async (key) => {
      try {
        const issue = await jiraFetch<JiraIssue>(`/rest/api/3/issue/${encodeURIComponent(key)}?fields=summary,issuetype`)
        existing[key] = { summary: issue.fields.summary ?? '', subtask: Boolean(issue.fields.issuetype?.subtask) }
      } catch (error) {
        if (error instanceof JiraError && error.status === 404) existing[key] = null
        else throw error
      }
    }),
  )

  const { label } = getTeamScope()
  const open = await searchJql<JiraIssue>(
    `project = "${requireProjectKey()}" AND statusCategory != Done` +
      (label ? ` AND labels = "${label.replace(/"/g, '\\"')}"` : '') +
      ' ORDER BY created DESC',
    ['summary'],
    { limit: 1000 },
  )
  const dups: JiraCheck['dups'] = {}
  for (const i of live) {
    if (i.parentId === null && i.existingKey) continue
    const hits = open.filter((o) => similarTitle(o.fields.summary ?? '', i.title)).slice(0, 3)
    if (hits.length) dups[i.id] = hits.map((o) => ({ key: o.key, summary: o.fields.summary ?? '' }))
  }
  return { dups, existing }
}
