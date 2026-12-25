/*
 * Copilot's newest review of a PR, read from its overview. A round that found nothing new writes no comment: only this
 * overview, listing again the older points it still counts as open. Without it the app looks as if no review came.
 * Pure.
 */
import { isCopilot } from '@/lib/modules/code-review/model'

export interface CopilotRound {
  /** ISO time it was submitted. */
  at: string
  url: string
  commit: string
  /** An approval on GitHub; Copilot normally only comments. */
  approved: boolean
  /** Points it still lists as open: its thread's first comment (0 = no thread) and whether it is new this round. */
  open: Array<{ commentId: number; title: string; isNew: boolean }>
}

/** The points under «N open issues»; those under «resolved since last review» are not in it. */
function openIssues(body: string): CopilotRound['open'] {
  const block = /<summary>(?:(?!<\/summary>)[\s\S])*?\bopen issues?\b[\s\S]*?<\/summary>([\s\S]*?)<\/details>/i.exec(body)?.[1] ?? ''
  return block
    .split('\n')
    .filter((l) => /^\s*-\s/.test(l))
    .map((l) => {
      const line = l.replace(/<picture>[\s\S]*?<\/picture>/gi, '').replace(/^\s*-\s*/, '').trim()
      const link = /^\[(.+)\]\((\S+?)\)/.exec(line)
      return {
        commentId: Number(/#discussion_r(\d+)/.exec(link?.[2] ?? '')?.[1] ?? 0),
        title: link?.[1] ?? line.replace(/\s*·\s*New\s*$/i, ''),
        isNew: /·\s*New\s*$/i.test(line),
      }
    })
}

export function latestCopilotRound(reviews: Array<{ author: string; submittedAt: string; url: string; commit: string; state: string; body: string }>): CopilotRound | null {
  const last = reviews.filter((r) => isCopilot(r.author) && r.submittedAt).sort((a, b) => Date.parse(a.submittedAt) - Date.parse(b.submittedAt)).at(-1)
  if (!last) return null
  return { at: last.submittedAt, url: last.url, commit: last.commit, approved: last.state === 'APPROVED', open: openIssues(last.body) }
}
