/**
 * Where a finding may sit on a GitHub diff (anchorInDiff).
 *
 * Run: npx tsx tests/code-review-anchor.mts
 *
 * GitHub refuses ("could not be resolved") a comment whose lines are not all
 * inside one hunk — the bug a finding at 121–135 hit against a 120–133 hunk.
 */
import { anchorInDiff, findingChain, ghPrNumber, copilotCommentId, isCopilot, isStance, latestCopilotVerdicts, parseCopilotVerdicts, plainBotBody, postedHere } from '@/lib/modules/code-review/model'

let n = 0
let bad = 0
const eq = (a: unknown, b: unknown, m: string) => {
  n++
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    bad++
    console.log('FAIL', m, '\n  got: ', JSON.stringify(a), '\n  want:', JSON.stringify(b))
  }
}
const H: Array<[number, number]> = [[120, 133], [308, 318], [352, 374]]

eq(anchorInDiff(H, 121, 135), { line: 133, startLine: 121 }, 'range past the hunk end is trimmed (the reported bug)')
eq(anchorInDiff(H, 125, 130), { line: 130, startLine: 125 }, 'range inside a hunk is kept')
eq(anchorInDiff(H, 125, null), { line: 125 }, 'single line inside')
eq(anchorInDiff(H, 115, 122), { line: 122, startLine: 120 }, 'range starting before the hunk is trimmed at the start')
eq(anchorInDiff(H, 200, 210), null, 'nothing in the diff → not inline')
eq(anchorInDiff(H, 130, 310), { line: 133, startLine: 130 }, 'range across two hunks keeps the larger overlap')
eq(anchorInDiff(H, 133, 133), { line: 133 }, 'last line of a hunk')
eq(anchorInDiff([], 125, 130), null, 'no hunks for the file')
eq(anchorInDiff(H, null, null), null, 'no line (loose comment)')

// A review moved from PR #1925 to #1931: comments on #1925 are not "sent" here.
const U = 'https://github.com/o/r/pull/1925#discussion_r42'
eq(ghPrNumber(U), 1925, 'PR number from a comment link')
eq(ghPrNumber('https://x.atlassian.net/wiki/pages/1'), null, 'not a PR link')
eq(postedHere({ ghUrl: U }, 1925), true, 'posted on the PR it follows')
eq(postedHere({ ghUrl: U }, 1931), false, 'posted on a PR the review moved off')
eq(postedHere({ ghUrl: '' }, 1931), false, 'not posted')
eq(postedHere({ ghUrl: 'https://x.atlassian.net/wiki/pages/1' }, null), true, 'Confluence comment counts as posted')

// A finding carried across rounds: its rebuttal thread is read from every version.
{
  const all = [{ id: 10, prevId: null }, { id: 20, prevId: 10 }, { id: 30, prevId: 20 }, { id: 31, prevId: null }]
  eq(findingChain({ id: 30, prevId: 20 }, all), [30, 20, 10], 'chain walks back through earlier rounds')
  eq(findingChain({ id: 31, prevId: null }, all), [31], 'a fresh finding is its own chain')
  eq(findingChain({ id: 5, prevId: 5 }, [{ id: 5, prevId: 5 }]), [5], 'a self-loop does not hang')
  eq([isStance('hold'), isStance('nope'), isStance('')], [true, false, false], 'stance values')
}

// Copilot's review on the PR: its names, and its HTML summary read as text.
{
  eq(
    ['copilot-pull-request-reviewer', 'copilot-pull-request-reviewer[bot]', 'Copilot', 'github-actions', 'copilot-fan'].map(isCopilot),
    [true, true, true, false, false],
    'Copilot logins',
  )
  const html =
    '<!-- ccr-overview-v2 -->\n\n### 🟡 Changes recommended\n\n<details open>\n<summary><strong>1 open issue</strong></summary>\n\n- <picture><source srcset="a.svg"><img src="a.png" alt="Medium severity" width="62"></picture> [Dark flash](https://x/1) · New\n</details>'
  eq(plainBotBody(html), '### 🟡 Changes recommended\n\n1 open issue\n\n- [Medium severity] [Dark flash](https://x/1) · New', 'summary HTML → text, severity kept')
}

eq(
  parseCopilotVerdicts([
    { comment_id: 7, verdict: 'fix', reason: ' r ', reply: 'x' },
    { comment_id: 0, verdict: 'fix', reason: '' },
    { comment_id: 8, verdict: 'maybe', reason: '' },
  ]),
  [{ commentId: 7, verdict: 'fix', reason: 'r', reply: 'x' }],
  'Copilot verdicts: bad ids and verdicts dropped',
)
eq(parseCopilotVerdicts('not json'), [], 'Copilot verdicts: broken JSON')

eq([copilotCommentId('https://github.com/o/r/pull/2056#discussion_r4752188866'), copilotCommentId('https://github.com/o/r/pull/1#issuecomment-5')], [4752188866, 0], 'Copilot comment id from link')
{
  const v = (verdict: 'fix' | 'wrong', reply: string) => ({ commentId: 1, verdict, reason: '', reply })
  const m = latestCopilotVerdicts([
    { state: 'done', copilot: [v('fix', 'a')] },
    { state: 'done', copilot: [v('wrong', 'b')] },
    { state: 'failed', copilot: [v('fix', 'c')] },
  ])
  eq(m.get(1)?.reply, 'b', 'latest finished verdict wins')
}

console.log(bad ? `${bad}/${n} failed` : `code-review anchor: ${n} ok`)
process.exit(bad ? 1 : 0)
