/**
 * Points settled on earlier PRs, carried into a later PR's description
 * (carryoverMarkdown), and found again in a description by the review prompt
 * (splitSettled).
 *
 * Run: npx tsx tests/code-review-settled.mts
 */
import { type CarryPoint, type CarryPr, SETTLED_HEADING, carryoverMarkdown, defuseMentions, isFixReply, splitSettled, trimCarried } from '@/lib/modules/code-review/model'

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
  eq(md.includes('→ Đã chốt (`@me`): Giống thiết kế sẵn của SyncService. ([thread](https://gh/pr/1#c1))'), true, 'decision line, decider not mentioned')
}

// The opening sentence is the call; words further down describe it.
for (const [body, fixed] of [
  ['Đã sửa. Hash giữ nguyên khi ghi lỗi, không đổi hành vi khác.', true],
  ['Đúng, đã sửa. `a.b` không cần gọi lại.', true],
  ['Đúng, đã tái hiện bằng test và sửa. Phần còn lại giữ nguyên.', true],
  ['Không sửa, đã thêm comment.', false],
  ['Đã bổ sung comment, code giữ nguyên.', false],
  ['Nhận xét đúng về code. Team quyết định giữ nguyên.', false],
] as const) eq(isFixReply(body), fixed, `opening: ${body}`)

// Too long: said shorter, no point dropped.
{
  const many = pr({ points: Array.from({ length: 40 }, (_, i) => point({ line: i, decision: `Lý do ${i} ${'dài '.repeat(120)}`, url: `u${i}` })) })
  const full = carryoverMarkdown({ base: 'x', prs: [many] })
  const short = carryoverMarkdown({ base: 'x', prs: [many], max: 12_000 })
  eq([short.length < full.length, short.split('→ Đã chốt').length - 1], [true, 40], 'over the limit: every point kept, shorter')
}

// Several earlier PRs: one sub-heading each; a PR with nothing settled is left out.
{
  const md = carryoverMarkdown({
    base: 'staging',
    // Each PR its own point: the same decision on two PRs is kept once (tested below).
    prs: [
      pr(),
      pr({ number: 537, url: 'https://gh/pull/537', base: 'ctalk/develop', points: [] }),
      pr({ number: 540, url: 'https://gh/pull/540', base: 'develop', points: [point({ decision: 'Chỉ có ở #540.' })], dismissed: [{ where: 'b.rs:3', title: 'Bỏ qua X' }] }),
    ],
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
    label: 'review nhánh `ctalk/task/VT-1_x`',
    points: [point({ raisedBy: 'Review', raised: 'Giữ khoá qua lời gọi', decidedBy: '', decision: 'Không xảy ra vì …', url: '' })],
    dismissed: [],
  }
  const md = carryoverMarkdown({ base: 'feature', prs: [own] })
  eq(md.includes('trao đổi ở review nhánh `ctalk/task/VT-1_x`.'), true, 'branch review named in the intro')
  eq(md.includes('→ Đã chốt: Không xảy ra vì …'), true, 'decision without a decider')
  eq(md.includes('[thread]'), false, 'no thread link without a url')
  const both = carryoverMarkdown({ base: 'feature', prs: [pr(), own] })
  eq(both.includes('### Từ review nhánh `ctalk/task/VT-1_x`'), true, 'branch review gets its own sub-heading next to a PR')
}

// The decision keeps its premise: a long reply is not cut at the first 220 characters.
{
  const premise = 'Chỉ khi DB lỗi hai lần liên tiếp trên cùng một room (ghi tin và xoá cache khi chữa) thì tin có thể bị trùng; '
  const decision = premise.repeat(3) + 'không mất tin.'
  const md = carryoverMarkdown({ base: 'x', prs: [pr({ points: [point({ decision })] })] })
  const line = md.split('\n').find((l) => l.includes('→ Đã chốt')) ?? ''
  eq(line.length > 300, true, 'long decision kept well past 220 characters')
}

// Fixed points and points resolved with no word are carried too, fixed ones in their own group.
{
  const md = carryoverMarkdown({
    base: 'develop',
    prs: [
      pr({
        points: [
          point(),
          point({ path: 'project.yml', line: 76, raised: 'SDK pin does not match the target format.', decidedBy: '', decision: '' }),
          point({ path: 'src/b.swift', line: null, raised: 'Server notices can be DMs too.', decidedBy: '', decision: '', fixed: true }),
          point({ path: 'src/c.swift', raised: 'Restore the indentation.', decision: 'Đã sửa ở 5b5fd9c45', fixed: true }),
        ],
      }),
    ],
  })
  const lines = md.split('\n')
  const group = lines.indexOf('### Đã sửa ở PR trước')
  eq(group > 0, true, 'fixed points get their own group')
  eq(lines.findIndex((l) => l.includes('Room-list retries')) < group, true, 'kept point before the fixed group')
  eq(md.includes('→ Đã chốt: giữ nguyên (đã resolve, không đổi code)'), true, 'resolved with no word, code unchanged: kept as is')
  eq(lines.findIndex((l) => l.includes('Server notices can be DMs')) > group, true, 'fixed point in the fixed group')
  eq(md.includes('→ Đã sửa ở PR đó; code ở đây đã gồm bản sửa'), true, 'fixed with no word')
  eq(md.includes('→ Đã sửa (`@me`): Đã sửa ở 5b5fd9c45'), true, 'fixed with a reply keeps the reply')
  eq(md.includes('`src/b.swift` —'), true, 'outdated thread without a line keeps its file')
}

// The same raised point, fixed on one PR and argued on another, is kept on both.
{
  const a = pr({ number: 1, points: [point({ decision: '', fixed: true })] })
  const b = pr({ number: 2, points: [point({ decision: '' })] })
  const kept = trimCarried([a, b])
  eq(kept.map((p) => p.points.length), [1, 1], 'fixed and kept are not the same point')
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

// Only rebuttals are carried: a reply saying it was fixed is left out.
for (const [body, want] of [
  ['Đã sửa ở commit a1b2c3d', true],
  ['Fixed, thanks', true],
  ['Good catch, updated.', true],
  ['đã thêm check null', true],
  ['Keychain chỉ đổi khi app đăng ký key mới. Không đáng thêm cơ chế tuần tự hoá.', false],
  ['Race giữa hai await trên MainActor, cửa sổ rất hẹp. Không tuần tự hoá toàn bộ để tránh phình code.', false],
  ['Không sửa, đã thêm comment giải thích', false],
  ["Won't fix — by design", false],
  // A note that the point went into the description's settled section is not a fix.
  ['Cần chuyển account đúng lúc lượt gia hạn đang chạy; lần dọn pusher kế tiếp gỡ lại. (Đã thêm vào mục "Đã chốt".)', false],
  ['Hệ quả chỉ là một mục keychain thừa. Đã sửa điểm 7 trong mục "Đã chốt" cho đúng (sweep không chạy khi không còn token).', false],
  ['Giữ cấu trúc hiện tại. (Xem mục "Đã chốt" trong mô tả PR.)', false],
  // A hash counts as a fix only where a fix is pointed at.
  ['Đã sửa ở 08714e67c: guard nhận key mới.', true],
  ['Fixed in 2847b51ca', true],
  // `\b` doesn't see Vietnamese letters: "ở <hash>" must still read as a fix.
  ['Đã có ở 19eb42b4a và 0ba4dee63: `cancelledCallerStillInstallsTheRegisteredKey`.', true],
  ['Lỗi này có từ 19c5d8afe, ngoài scope của PR.', false],
] as const) eq(isFixReply(body), want, `isFixReply: ${body}`)

// Only points in the files the PR's diff has; a point without a file stays.
{
  const prs = [
    pr({
      points: [point(), point({ path: 'src/other.rs', decision: 'Ngoài diff.' }), point({ path: '', line: null, decision: 'Comment chung.' })],
      dismissed: [{ where: 'src/a.rs:3-5', title: 'Giữ X' }, { where: 'src/other.rs:9', title: 'Giữ Y' }],
    }),
  ]
  const [kept] = trimCarried(prs, ['src/a.rs'])
  eq(kept!.points.map((p) => p.decision), ['Giống thiết kế sẵn của SyncService.', 'Comment chung.'], 'points outside the diff dropped, file-less kept')
  eq(kept!.dismissed.map((d) => d.title), ['Giữ X'], 'dismissed findings outside the diff dropped')
  eq(trimCarried(prs, null)[0]!.points.length, 3, 'no file list keeps every point')
}

// The same decision carried by several PRs is kept once, on the latest PR.
{
  const same = 'Lượt mới chỉ bắt đầu sau khi check qua. (Xem mục "Đã chốt" trong mô tả PR.)'
  const older = pr({ number: 2074, points: [point({ decision: 'Lượt mới chỉ bắt đầu sau khi check qua.' }), point({ decision: 'Chỉ có ở PR cũ.' })] })
  const newer = pr({ number: 2087, points: [point({ decision: same })] })
  const kept = trimCarried([older, newer])
  eq(kept[0]!.points.map((p) => p.decision), ['Chỉ có ở PR cũ.'], 'duplicate dropped from the older PR')
  eq(kept[1]!.points.length, 1, 'kept on the newer PR')
  const md = carryoverMarkdown({ base: 'x', prs: [older, newer] })
  eq(md.split('Lượt mới chỉ bắt đầu').length - 1, 1, 'markdown shows it once')
  eq(trimCarried([older, newer, { ...newer, number: null, label: 'review nhánh `x`' }])[1]!.points.length, 0, 'a branch review counts as the latest')
}

// Mentions in a published description are defused, code spans and emails left alone.
for (const [text, want] of [
  ['@callmechick: removeOrphanedSessionKeys chạy', '`@callmechick`: removeOrphanedSessionKeys chạy'],
  ['Ba thay đổi @MainActor không liên quan', 'Ba thay đổi `@MainActor` không liên quan'],
  ['đã có `@MainActor` sẵn', 'đã có `@MainActor` sẵn'],
  ['mail a@b.com', 'mail a@b.com'],
] as const) eq(defuseMentions(text), want, `defuseMentions: ${text}`)

console.log(bad ? `${bad}/${n} failed` : `code-review settled: ${n} ok`)
process.exit(bad ? 1 : 0)
