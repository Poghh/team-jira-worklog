/**
 * Reviewing a long document part by part: split at ##, repos split at ###,
 * stable ids, approval kept while the text is the same.
 *
 * Run: npx tsx tests/coding-sections.mts
 */
import { mergeReviews, openTeamTasks, parseTeamFile } from '@/lib/modules/coding/team-model'
import { applyEdits, impactAsk, impactAsked, parseSectionMessage, replaceParts, sectionMessage, sectionState, splitSections } from '@/lib/modules/coding/sections'

let n = 0
let bad = 0
function eq(a: unknown, b: unknown, m: string) {
  n++
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    bad++
    console.log('FAIL', m, '\n  got: ', JSON.stringify(a), '\n  want:', JSON.stringify(b))
  }
}

const md = `---
owner: a
---
# VT-1 · Bản phân tích

> Người viết: a

## 1. Yêu cầu

Nội dung yêu cầu.

\`\`\`
## không phải tiêu đề
\`\`\`

## 2. Câu hỏi chưa rõ

| # | Câu hỏi |
|---|---|
| Q1 | ? |

## 4. Từng repo cần làm gì

### 4.1 Lite SDK (\`ruma\`)

SDK làm A.

### 4.2 iOS Lite

App làm B.

## 5. Rủi ro

### Rủi ro 1

Không tách theo ### vì không phải mục repo.
`
const parts = splitSections(md)
eq(parts.map((p) => p.id), ['mo-dau', 'yeu-cau', 'cau-hoi-chua-ro', 'tung-repo-can-lam-gi/lite-sdk-ruma', 'tung-repo-can-lam-gi/ios-lite', 'rui-ro'], 'ids')
eq(parts[3].title, 'Từng repo cần làm gì › Lite SDK (ruma)', 'repo sub title')
eq(parts[1].body.includes('## không phải tiêu đề'), true, 'heading inside code fence stays in the part')
eq(parts[5].body.includes('### Rủi ro 1'), true, 'non-repo part keeps its ###')
eq(parts[0].body.startsWith('# VT-1'), true, 'front matter dropped, intro kept')

// Same text → same hash → approval holds; a rewrite of another part does not touch it.
const again = splitSections(md.replace('App làm B.', 'App làm B và C.'))
eq(again[3].hash === parts[3].hash, true, 'untouched part keeps its hash')
eq(again[4].hash === parts[4].hash, false, 'edited part gets a new hash')
const ok = { hash: parts[4].hash, state: 'ok' as const, at: '', by: '' }
eq(sectionState(parts[4], ok), 'ok', 'approved')
eq(sectionState(again[4], ok), 'changed', 'changed after approval')
eq(sectionState(again[4], { ...ok, state: 'fix' }), 'todo', 'rewritten after feedback → to read again')
eq(sectionState(parts[4], undefined), 'todo', 'never reviewed')

// Rewriting one part leaves every other part byte for byte (approvals hold).
const r1 = replaceParts(md, [{ title: 'Từng repo cần làm gì › iOS Lite', markdown: '### 4.2 iOS Lite\n\nApp làm B và C.' }])
eq(r1.missed, [], 'part placed')
const after = splitSections(r1.text)
eq(after.map((p) => p.id), parts.map((p) => p.id), 'same parts after replace')
eq(after.filter((p, i) => p.hash !== parts[i].hash).map((p) => p.id), ['tung-repo-can-lam-gi/ios-lite'], 'only the rewritten part changed')
eq(after[4].body, '### 4.2 iOS Lite\n\nApp làm B và C.', 'new body')
eq(replaceParts(md, [{ title: 'Không có', markdown: 'x' }]).missed, ['Không có'], 'unknown title reported')
eq(splitSections(replaceParts(md, [{ title: 'Yêu cầu', markdown: '## 1. Yêu cầu\n\nMới.' }]).text)[1].body, '## 1. Yêu cầu\n\nMới.', 'h2 part replaced')

// Duplicate headings get distinct ids.
eq(splitSections('## A\n\nx\n\n## A\n\ny').map((p) => p.id), ['a', 'a-2'], 'duplicate ids')

// Feedback messages round-trip.
const m = sectionMessage('Rủi ro', 'Thêm rủi ro BE chưa deploy', ['Yêu cầu'])
eq(parseSectionMessage(m), { title: 'Rủi ro', text: 'Thêm rủi ro BE chưa deploy' }, 'message round trip')
eq(parseSectionMessage('hỏi chung'), null, 'plain message')

// Team status files: merging reviews (latest wins), teammates' tasks not taken over.
const rv = (state: 'ok' | 'fix', at: string, by: string) => ({ hash: 'h', state, at, by })
eq(mergeReviews({ a: rv('ok', '2026-01-01', 'me') }, { a: rv('fix', '2026-01-02', 'an') }).a.by, 'an', 'latest review wins')
eq(mergeReviews({ a: rv('ok', '2026-01-03', 'me') }, { a: rv('fix', '2026-01-02', 'an') }, undefined).a.state, 'ok', 'older one loses')
const tf = parseTeamFile(JSON.stringify({ member: 'an', repos: [{ name: 'iOS Lite', baseRef: 'b' }], tasks: [{ id: 1, fromTeam: '' }, { id: 2, fromTeam: 'binh:7' }] }))!
const tf2 = parseTeamFile(JSON.stringify({ member: 'binh', tasks: [{ id: 7, fromTeam: '' }, { id: 8, fromTeam: '' }] }))!
eq(openTeamTasks([tf, tf2], ['an:1']).map((t) => `${t.member}:${t.id}`), ['an:2', 'binh:8'], 'taken over here / by someone else are hidden')
eq(parseTeamFile('{bad'), null, 'broken file ignored')
eq(parseTeamFile(JSON.stringify({ tasks: [] })), null, 'file without member ignored')

// An edit whose `find` is misquoted by a word (agent wrote ", app" where the text says "và app"): made on the one
// passage it clearly meant, changing only what differs between find and replace.
{
  const block = (when: string, end: string) => `- When ${when}\n- Then app hiện hộp thoại "Phiên đã bị thu hồi. Ứng dụng sẽ quay về màn đăng nhập." chỉ có một nút **OK**\n- And bấm **OK** thì tài khoản bị xoá khỏi máy cùng dữ liệu của nó${end}`
  const doc = ['## Functional Requirement', '', '**AC9**', '', block('người dùng mở app', ' và app về màn đăng nhập'), '', '**AC10**', '', block('người dùng quay lại app từ nền', ' và app về màn đăng nhập'), ''].join('\n')
  const find = block('người dùng quay lại app từ nền', ', app về màn đăng nhập')
  const r = applyEdits(doc, [{ part: 'Functional Requirement', find, replace: `${find} mới` }])
  eq(r.failed.length, 0, 'chép sai một chữ: vẫn áp dụng')
  eq(r.text.includes(block('người dùng quay lại app từ nền', ' và app về màn đăng nhập mới')), true, 'chỉ thêm " mới", giữ "và" của tài liệu')
  eq((r.text.match(/màn đăng nhập mới/g) ?? []).length, 1, 'khối AC9 giống gần hết không bị đụng')
  // Sent again after it went in: not twice.
  const again = applyEdits(r.text, [{ part: 'Functional Requirement', find, replace: `${find} mới` }])
  eq([again.failed.length, (again.text.match(/màn đăng nhập mới/g) ?? []).length], [1, 1], 'gửi lại chỗ đã sửa: không thêm lần nữa')
  // Two blocks alike as much: a guess — left to the agent.
  const twin = ['## Functional Requirement', '', block('người dùng mở app', ' và app về màn đăng nhập'), '', block('người dùng mở app', ' và app về màn đăng nhập'), ''].join('\n')
  const t = applyEdits(twin, [{ part: 'Functional Requirement', find: block('người dùng mở app', ', app về màn đăng nhập'), replace: 'x' }])
  eq([t.failed.length, t.applied.length], [1, 0], 'hai khối giống nhau: không đoán')
}

// «Cập nhật đồng bộ»: the ask is recognised, quotes each warning, and its note lets the turn change every part.
const w1 = { kind: 'conflict' as const, from: ['2. Luồng'], why: 'timeout 30s ≠ 60s' }
const w2 = { kind: 'unneeded' as const, from: [], why: 'mục này đã bỏ' }
for (const [name, items] of [['one', [w1]], ['no source', [w2]], ['many', [w1, w2]]] as const) {
  const ask = impactAsk([...items])
  eq(impactAsked(ask), true, `sync ask recognised: ${name}`)
  eq(items.every((x) => ask.includes(x.why)), true, `sync ask quotes the warnings: ${name}`)
  eq(ask.includes('«»'), false, `sync ask names no empty part: ${name}`)
  const msg = sectionMessage('3. API', ask, [])
  eq(msg.includes('Chỉ sửa phần'), false, `sync note does not hold the agent to one part: ${name}`)
  eq(parseSectionMessage(msg), { title: '3. API', text: ask }, `sync note stripped: ${name}`)
}
eq(impactAsked('Phần này cần sửa cho khớp sau khi sửa «»: x'), true, 'older ask with an empty source still recognised')
eq(impactAsked('Phần này cần sửa lại câu chữ'), false, 'the user’s own words are not a sync ask')

console.log(bad ? `coding sections: ${bad}/${n} FAIL` : `coding sections: ${n} ok`)
if (bad) process.exit(1)
