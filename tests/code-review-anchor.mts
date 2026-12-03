/**
 * Where a finding may sit on a GitHub diff (anchorInDiff).
 *
 * Run: npx tsx tests/code-review-anchor.mts
 *
 * GitHub refuses ("could not be resolved") a comment whose lines are not all
 * inside one hunk — the bug a finding at 121–135 hit against a 120–133 hunk.
 */
import { anchorInDiff, findingChain, ghPrNumber, copilotCommentId, copilotSync, isCopilot, parseCopilotOverview, isStance, latestCopilotVerdicts, parseCopilotVerdicts, plainBotBody, postedHere } from '@/lib/modules/code-review/model'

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
  [{ commentId: 7, title: '', verdict: 'fix', action: 'fix', tooStrict: false, reason: 'r', reply: 'x', lesson: '' }],
  'Copilot verdicts: bad ids and verdicts dropped; old turns get an action',
)
eq(parseCopilotVerdicts('not json'), [], 'Copilot verdicts: broken JSON')

eq([copilotCommentId('https://github.com/o/r/pull/2056#discussion_r4752188866'), copilotCommentId('https://github.com/o/r/pull/1#issuecomment-5')], [4752188866, 0], 'Copilot comment id from link')
{
  const v = (verdict: 'fix' | 'wrong', reply: string) => ({ commentId: 1, title: '', verdict, action: 'fix' as const, tooStrict: false, reason: '', reply, lesson: '' })
  const m = latestCopilotVerdicts([
    { state: 'done', copilot: [v('fix', 'a')] },
    { state: 'done', copilot: [v('wrong', 'b')] },
    { state: 'failed', copilot: [v('fix', 'c')] },
  ])
  eq(m.get('c1')?.reply, 'b', 'latest finished verdict wins')
}

// Copilot's overview after a second review, against the findings.
{
  const link = (id: number) => `https://github.com/o/r/pull/1#discussion_r${id}`
  const pic = (sev: string) => `<picture><source srcset="x.svg"><img src="x.png" alt="${sev} severity"></picture>`
  const body = [
    '<!-- ccr-overview-v2 -->',
    '',
    '### 🟡 Changes recommended',
    '',
    'Races cause flashes.',
    '',
    '<details open>',
    '<summary><strong>2 open issues</strong></summary>',
    '',
    `- ${pic('Medium')} [Preserve the highlight](${link(5)}) · New`,
    `- ${pic('Low')} [Add regression tests](${link(4)})`,
    '</details>',
    '',
    '<details>',
    '<summary><strong>1 previously missed issue</strong></summary>',
    '',
    "In code that hasn't changed since last review",
    '',
    '<details>',
    `<summary>${pic('Medium')} Repeat measurements</summary>`,
    '',
    '`App/Timeline.swift:2060`',
    '',
    'All runs were charging.',
    '</details>',
    '</details>',
    '',
    '<details>',
    '<summary><strong>2 resolved since last review</strong></summary>',
    '',
    `- ${pic('Medium')} [Row&#39;s elevation](${link(2)})`,
    `- ${pic('Medium')} [Dark flash](${link(1)})`,
    '</details>',
  ].join('\n')
  const ov = parseCopilotOverview(body)!
  eq([ov.verdict, ov.summary], ['Changes recommended', 'Races cause flashes.'], 'overview verdict + summary')
  eq(ov.open.map((i) => [i.commentId, i.isNew, i.severity]), [[5, true, 'Medium severity'], [4, false, 'Low severity']], 'open issues, new marked')
  eq(ov.missed.map((i) => [i.title, i.where, i.body]), [['Repeat measurements', 'App/Timeline.swift:2060', 'All runs were charging.']], 'missed issue')
  eq(ov.resolved.map((i) => [i.commentId, i.title]), [[2, "Row's elevation"], [1, 'Dark flash']], 'resolved issues')
  eq(parseCopilotOverview('Copilot was unable to review this pull request because of quota.')?.failed.length! > 0, true, 'could not review')
  eq(parseCopilotOverview('LGTM'), null, 'not an overview')

  const f = (id: number, status: string, c: number) =>
    ({ id, status, raisedBy: { author: 'Copilot', url: link(c), note: '' } }) as unknown as Parameters<typeof copilotSync>[1][number]
  const rows = copilotSync(ov, [f(10, 'open', 1), f(11, 'fixed', 2), f(12, 'fixed', 4)])
  eq(
    rows.map((r) => [r.section, r.kind, r.finding?.id ?? 0]),
    [
      ['open', 'untracked', 0],
      ['open', 'open-but-fixed', 12],
      ['missed', 'untracked', 0],
      ['resolved', 'resolved-ok', 11],
      ['resolved', 'resolved-open', 10],
    ],
    'sync rows',
  )
  // Answered threads are settled; triaged points without a finding say so; a missed issue matches its finding by title.
  const verdict = { commentId: 5, title: '', verdict: 'fix' as const, action: 'reply' as const, tooStrict: true, reason: '', reply: '', lesson: '' }
  const missedF = { id: 13, status: 'open', raisedBy: { author: 'Copilot', url: 'https://github.com/o/r/pull/1#pullrequestreview-9', note: 'Repeat measurements' } } as unknown as Parameters<typeof copilotSync>[1][number]
  const rows2 = copilotSync(ov, [f(12, 'dismissed', 4), missedF], { replied: new Set([4]), verdicts: new Map([['c5', verdict]]) })
  eq(
    rows2.filter((r) => r.section !== 'resolved').map((r) => [r.kind, r.finding?.id ?? 0, r.verdict?.action ?? '']),
    [
      ['triaged', 0, 'reply'],
      ['replied', 12, ''],
      ['open-tracked', 13, ''],
    ],
    'sync: triaged, replied, missed matched by title',
  )
}

console.log(bad ? `${bad}/${n} failed` : `code-review anchor: ${n} ok`)
process.exit(bad ? 1 : 0)
