/**
 * Copilot's newest review read from its overview: a round without a new comment is still seen.
 *
 * Run: npx tsx tests/coding-copilot-review.mts
 */
import { latestCopilotRound } from '@/lib/modules/coding/copilot-review'

let n = 0
let bad = 0
const eq = (a: unknown, b: unknown, m: string) => {
  n++
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    bad++
    console.log('FAIL', m, '\n  got: ', JSON.stringify(a), '\n  want:', JSON.stringify(b))
  }
}
const pic = '<picture><source srcset="x.svg"><img src="x.png" alt="High severity"></picture>'
const link = (id: number, title: string) => `- ${pic} [${title}](https://github.com/o/r/pull/1#discussion_r${id})`
const body = (open: string[], resolved: string[]) =>
  `<!-- ccr-overview-v2 -->\n\n### 🔵 Needs a closer look\n\nText.\n\n<details open>\n<summary><strong>${open.length} open issues</strong></summary>\n\n${open.join('\n')}\n</details>\n\n<details>\n<summary><strong>${resolved.length} resolved since last review</strong></summary>\n\n${resolved.join('\n')}\n</details>`
const rv = (submittedAt: string, b: string, o: { author?: string; state?: string } = {}) => ({ author: 'copilot-pull-request-reviewer', state: 'COMMENTED', url: 'u', commit: 'c', ...o, submittedAt, body: b })

eq(latestCopilotRound([]), null, 'no review')
eq(latestCopilotRound([rv('2026-12-24T07:00:00Z', 'x', { author: 'groot' })]), null, 'a person is not Copilot')
const r = latestCopilotRound([
  rv('2026-12-24T07:52:41Z', body([link(11, 'Avoid [x] retry'), `${link(12, 'Keep errors')} · New`], [link(13, 'Done one')])),
  rv('2026-12-24T07:32:36Z', body([link(13, 'Done one')], [])),
])
eq(r?.at, '2026-12-24T07:52:41Z', 'the newest, whatever the order')
eq(r?.open, [{ commentId: 11, title: 'Avoid [x] retry', isNew: false }, { commentId: 12, title: 'Keep errors', isNew: true }], 'open points only, not the resolved')
eq(latestCopilotRound([rv('2026-12-24T07:00:00Z', body([], [link(13, 'Done')]).replace(/<details open>[\s\S]*?<\/details>/, ''))])?.open, [], 'only resolved points: none open')
eq(latestCopilotRound([rv('2026-12-24T07:00:00Z', 'Plain old overview')])?.open, [], 'an overview of another shape')
eq(latestCopilotRound([rv('2026-12-24T07:00:00Z', '', { state: 'APPROVED' })])?.approved, true, 'an approval')

console.log(bad ? `${bad}/${n} failed` : `copilot-review: ${n} ok`)
process.exit(bad ? 1 : 0)
