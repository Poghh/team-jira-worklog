/**
 * Reviewing a long document part by part: split at ##, repos split at ###,
 * stable ids, approval kept while the text is the same.
 *
 * Run: npx tsx tests/coding-sections.mts
 */
import { mergeReviews, openTeamTasks, parseTeamFile } from '@/lib/modules/coding/team-model'
import { parseSectionMessage, partNamed, replaceParts, sectionMessage, sectionState, splitSections, withheldNote, withheldParts } from '@/lib/modules/coding/sections'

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
eq(parseTeamFile(JSON.stringify({ member: 'an', left: { at: 'x', note: 'n' }, mateAnswers: [{ member: 'binh', taskId: 1, text: 'ok' }, { member: 'binh' }] }))?.mateAnswers?.length, 1, 'answers for a teammate and who left are read back')

// Changes to the user's own parts held back: which parts, read off the answer.
eq(withheldParts(`${withheldNote(['A', 'B (x ↔ y)'])}Đã sửa «C».`), ['A', 'B (x ↔ y)'], 'held back parts')
eq(withheldParts('Xong.\n\nGiữ nguyên phần của bạn: «A», «B» — agent đề xuất đổi, xem lại nếu cần.'), ['A', 'B'], 'an older answer')
eq(withheldParts('Đã sửa «A».'), [], 'nothing held back')

// A part named in a talk: by its title, by a heading inside it, or not at all.
const spec = splitSections('# FRD\n\n## 2. Requirement Specification\n\n### 2.1 Introduction\n\na\n\n### 2.4 Feature Scope\n\nb\n\n## 3. Functional Requirement\n\n### 3.1 Notes\n\nc\n\n## 4. Rules\n\n### 4.1 Notes\n\nd\n')
const named = (s: string) => { const h = partNamed(spec, s); return h && [h.part.title, h.sub] }
eq(named('2.4 Feature Scope'), ['Requirement Specification', '2.4 Feature Scope'], 'a sub-heading finds the part around it')
eq(named('Feature scope'), ['Requirement Specification', '2.4 Feature Scope'], 'a sub-heading without its number')
eq(named('## 3. Functional Requirement'), ['Functional Requirement', ''], 'a numbered part title')
eq(named('4.1 Notes'), ['Rules', '4.1 Notes'], 'the number tells two same names apart')
eq(named('Notes'), null, 'two same names, no number: not guessed')
eq(named(''), null, 'no name')

console.log(bad ? `coding sections: ${bad}/${n} FAIL` : `coding sections: ${n} ok`)
if (bad) process.exit(1)
