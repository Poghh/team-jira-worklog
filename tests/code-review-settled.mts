/**
 * Points settled on earlier PRs, carried into a later PR's description
 * (carryoverMarkdown), and found again in a description by the review prompt
 * (splitSettled).
 *
 * Run: npx tsx tests/code-review-settled.mts
 */
import { type CarryPoint, type CarryPr, SETTLED_HEADING, carryoverMarkdown, splitSettled } from '@/lib/modules/code-review/model'

let n = 0
let bad = 0
const eq = (a: unknown, b: unknown, m: string) => {
  n++
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    bad++
    console.log('FAIL', m, '\n  got: ', JSON.stringify(a), '\n  want:', JSON.stringify(b))
  }
}

const point = (o: Partial<CarryPoint> = {}): CarryPoint => ({
  path: 'src/a.rs',
  line: 12,
  raisedBy: 'Copilot',
  raised: 'Room-list retries cancel the encryption long poll.',
  decidedBy: '@me',
  decision: 'Giống thiết kế sẵn của SyncService.',
  url: 'https://gh/pr/1#c1',
  resolved: true,
  ...o,
})
const pr = (o: Partial<CarryPr> = {}): CarryPr => ({ number: 532, url: 'https://gh/pull/532', base: 'feature', points: [point()], dismissed: [], ...o })

// One earlier PR: no per-PR sub-heading.
{
  const md = carryoverMarkdown({ base: 'ctalk/develop', prs: [pr()] })
  eq(md.split('\n')[0], SETTLED_HEADING, 'starts with the settled heading')
  eq(md.includes('### Từ #532'), false, 'one PR: no sub-heading')
  eq(md.includes('- `src/a.rs:12` — Copilot: Room-list retries cancel the encryption long poll.'), true, 'point line')
  eq(md.includes('→ Đã chốt (@me): Giống thiết kế sẵn của SyncService. ([thread](https://gh/pr/1#c1))'), true, 'decision line')
}

// Several earlier PRs: one sub-heading each; a PR with nothing settled is left out.
{
  const md = carryoverMarkdown({
    base: 'staging',
    prs: [pr(), pr({ number: 537, url: 'https://gh/pull/537', base: 'ctalk/develop', points: [] }), pr({ number: 540, url: 'https://gh/pull/540', base: 'develop', dismissed: [{ where: 'b.rs:3', title: 'Bỏ qua X' }] })],
  })
  eq(md.includes('### Từ #532 (→ `feature`)'), true, 'sub-heading for the first PR')
  eq(md.includes('#537'), false, 'PR with no settled point is left out')
  eq(md.includes('### Từ #540 (→ `develop`)'), true, 'sub-heading for the last PR')
  eq(md.includes('#### Đã cân nhắc và giữ nguyên\n- `b.rs:3` — Bỏ qua X'), true, 'dismissed findings under their PR')
}

// A branch reviewed in this app: no PR number, no thread link; next to an earlier PR.
{
  const own: CarryPr = {
    number: null,
    url: '',
    base: '',
    label: 'review trong tool của nhánh `ctalk/task/VT-1_x`',
    points: [point({ raisedBy: 'Review', raised: 'Giữ khoá qua lời gọi', decidedBy: '', decision: 'Không xảy ra vì …', url: '' })],
    dismissed: [],
  }
  const md = carryoverMarkdown({ base: 'feature', prs: [own] })
  eq(md.includes('trao đổi ở review trong tool của nhánh `ctalk/task/VT-1_x`.'), true, 'branch review named in the intro')
  eq(md.includes('→ Đã chốt: Không xảy ra vì …'), true, 'decision without a decider')
  eq(md.includes('[thread]'), false, 'no thread link without a url')
  const both = carryoverMarkdown({ base: 'feature', prs: [pr(), own] })
  eq(both.includes('### Từ review trong tool của nhánh `ctalk/task/VT-1_x`'), true, 'branch review gets its own sub-heading next to a PR')
}

// The decision keeps its premise: a long reply is not cut at the first 220 characters.
{
  const premise = 'Chỉ khi DB lỗi hai lần liên tiếp trên cùng một room (ghi tin và xoá cache khi chữa) thì tin có thể bị trùng; '
  const decision = premise.repeat(3) + 'không mất tin.'
  const md = carryoverMarkdown({ base: 'x', prs: [pr({ points: [point({ decision })] })] })
  const line = md.split('\n').find((l) => l.includes('→ Đã chốt')) ?? ''
  eq(line.length > 300, true, 'long decision kept well past 220 characters')
}

// A description with the generated section and a hand-written one.
{
  const body = [
    '## Summaries',
    '',
    '- Jira: VT-1',
    '',
    SETTLED_HEADING,
    'Code đã review ở #532.',
    '',
    '### Từ #532',
    '- point',
    '',
    '## Test',
    '- a',
    '',
    '## Đã chốt, không sửa',
    '- giữ nguyên Y',
  ].join('\n')
  const { rest, settled } = splitSettled(body)
  eq(rest, '## Summaries\n\n- Jira: VT-1\n\n## Test\n- a', 'rest keeps the other sections in order')
  eq(settled.includes('### Từ #532\n- point'), true, 'sub-headings stay inside the settled part')
  eq(settled.includes('## Đã chốt, không sửa\n- giữ nguyên Y'), true, 'hand-written "Đã chốt" section is found too')
  eq(settled.includes('## Test'), false, 'a following section ends the settled part')
}

eq(splitSettled('## Summaries\n- a'), { rest: '## Summaries\n- a', settled: '' }, 'no settled section')

console.log(bad ? `${bad}/${n} failed` : `code-review settled: ${n} ok`)
process.exit(bad ? 1 : 0)
