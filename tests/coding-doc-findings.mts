/**
 * A document's self-review points on the user's own parts: asked of them (`ask`), not fixed by the loop,
 * and not blocking; such a point leaves once it is fixed or dropped.
 *
 * Run: npx tsx tests/coding-doc-findings.mts
 */
import { asReview, foldRound, isBlocking, partOf } from '@/lib/modules/coding/doc-findings'
import type { ReviewResult } from '@/lib/modules/coding/model'

let n = 0
let bad = 0
const eq = (a: unknown, b: unknown, m: string) => {
  n++
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    bad++
    console.log('FAIL', m, '\n  got: ', JSON.stringify(a), '\n  want:', JSON.stringify(b))
  }
}
const res = (...f: Array<[severity: 'blocker' | 'major' | 'minor', file: string]>): ReviewResult => ({
  verdict: f.length ? 'fix' : 'ok',
  summary: '',
  findings: f.map(([severity, file], i) => ({ severity, file, line: 0, title: `t${i}`, comment: '' })),
})

eq([partOf('«Luồng đăng nhập»'), partOf(' Luồng đăng nhập ')], ['Luồng đăng nhập', 'Luồng đăng nhập'], 'tên phần từ `file`')

const r1 = foldRound(null, 1, res(['major', '«Luồng đăng nhập»'], ['major', '«Màn chính»'], ['minor', '«Luồng đăng nhập»']), [], ['Luồng đăng nhập'])
eq(r1.state.items.map((x) => [x.status, x.part]), [['ask', 'Luồng đăng nhập'], ['open', 'Màn chính'], ['minor', 'Luồng đăng nhập']], 'phần của người dùng: điểm phải sửa thành hỏi lại')
eq(r1.added, 1, 'điểm hỏi lại không tính là phải sửa')
eq(r1.state.items.filter(isBlocking).length, 1, 'điểm hỏi lại không chặn')
eq(asReview(r1.state, '').findings.map((f) => f.title), ['R2 · t1', 'R3 · t2'], 'lượt sửa không nhận điểm hỏi lại')

const kept = foldRound(r1.state, 2, res(), [{ id: 'R1', status: 'not_fixed', note: '' }], ['Luồng đăng nhập'])
eq(kept.state.items[0].status, 'ask', 'chưa xử lý: vẫn hỏi lại')
eq(foldRound(r1.state, 2, res(), [{ id: 'R1', status: 'fixed', note: '' }]).state.items[0].status, 'fixed', 'đã sửa thì đóng')
eq(foldRound(r1.state, 2, res(), [{ id: 'R1', status: 'dropped', note: '' }]).state.items[0].status, 'minor', 'rút lại thì thành góp ý nhỏ')
eq(foldRound(null, 1, res(['major', '«Luồng đăng nhập»']), []).state.items[0].status, 'open', 'không có phần của người dùng: như cũ')

console.log(`${n - bad}/${n} ok`)
if (bad) process.exit(1)
