/**
 * Reviewing a long document part by part: split at ##, repos split at ###,
 * stable ids, approval kept while the text is the same.
 *
 * Run: npx tsx tests/coding-sections.mts
 */
import { parseSectionMessage, sectionMessage, sectionState, splitSections } from '@/lib/modules/coding/sections'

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

// Duplicate headings get distinct ids.
eq(splitSections('## A\n\nx\n\n## A\n\ny').map((p) => p.id), ['a', 'a-2'], 'duplicate ids')

// Feedback messages round-trip.
const m = sectionMessage('Rủi ro', 'Thêm rủi ro BE chưa deploy', ['Yêu cầu'])
eq(parseSectionMessage(m), { title: 'Rủi ro', text: 'Thêm rủi ro BE chưa deploy' }, 'message round trip')
eq(parseSectionMessage('hỏi chung'), null, 'plain message')

console.log(bad ? `coding sections: ${bad}/${n} FAIL` : `coding sections: ${n} ok`)
if (bad) process.exit(1)
