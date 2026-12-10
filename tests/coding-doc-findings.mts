/**
 * A document's self-review points across rounds: the batch keeps its round
 * count (also for rounds that raise nothing), a new major counts as a
 * suggestion only from the loop's round 3 — not the batch's.
 *
 * Run: npx tsx tests/coding-doc-findings.mts
 */
import { foldRound, roundsOf } from '@/lib/modules/coding/doc-findings'
import type { ReviewResult } from '@/lib/modules/coding/model'
import { applyEdits, replaceParts } from '@/lib/modules/coding/sections'

let n = 0
let bad = 0
const eq = (a: unknown, b: unknown, m: string) => {
  n++
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    bad++
    console.log('FAIL', m, '\n  got: ', JSON.stringify(a), '\n  want:', JSON.stringify(b))
  }
}
const res = (...sev: Array<'blocker' | 'major' | 'minor'>): ReviewResult => ({ verdict: sev.length ? 'fix' : 'ok', summary: '', findings: sev.map((s, i) => ({ severity: s, file: '', line: 0, title: `t${i}`, comment: '' })) })

const r1 = foldRound(null, 1, res('major'), [])
eq([r1.state.round, r1.state.items.map((x) => x.status)], [1, ['open']], 'vòng 1')
const r2 = foldRound(r1.state, 2, res(), [{ id: 'R1', status: 'fixed', note: 'ok' }])
eq([r2.state.round, r2.fixed, r2.state.items.length], [2, 1, 1], 'vòng không thêm điểm vẫn được đếm')
eq(roundsOf(r2.state), 2, 'roundsOf đọc số vòng đã lưu')
eq(roundsOf({ items: r1.state.items }), 1, 'đợt lưu trước đây: vòng lớn nhất của các điểm')
eq(roundsOf(null), 0, 'chưa có đợt nào')

// Batch round 4 after the user's feedback on a part: the loop is at its round 1, a new major still counts.
const r4 = foldRound({ ...r2.state, round: 3 }, 4, res('major'), [], 1)
eq([r4.state.round, r4.state.items.map((x) => `${x.id}:${x.round}:${x.status}`)], [4, ['R1:1:fixed', 'R2:4:open']], 'góp ý theo phần không làm mất điểm cũ')
const late = foldRound(r4.state, 5, res('major', 'blocker'), [], 3)
eq(late.state.items.slice(2).map((x) => `${x.severity}:${x.status}`), ['minor:minor', 'blocker:open'], 'vòng 3 của vòng lặp: major mới chỉ là đề xuất')
eq(foldRound(late.state, 1, res(), []).state.items.length, 0, 'vòng 1: đợt mới')

// A point on a part the user wrote by hand: theirs to decide, not for the loop to fix.
const onPart = (file: string): ReviewResult => ({ verdict: 'fix', summary: '', findings: [{ severity: 'blocker', file, line: 0, title: 'x', comment: '' }] })
const mine = foldRound(null, 1, onPart('«Luồng đăng nhập»'), [], 1, ['Luồng đăng nhập'])
eq([mine.added, mine.state.items[0].status, mine.state.items[0].part], [0, 'ask', 'Luồng đăng nhập'], 'phần sửa tay: góp ý cho người dùng')
eq(foldRound(null, 1, onPart('Phần khác'), [], 1, ['Luồng đăng nhập']).state.items[0].status, 'open', 'phần khác vẫn phải sửa')
const again = foldRound(mine.state, 2, res(), [{ id: 'R1', status: 'not_fixed', note: '' }], 2, ['Luồng đăng nhập'])
eq(again.state.items[0].status, 'ask', 'góp ý không bị đổi thành còn mở')
// A point left to the user goes away once a later review finds it fixed (or drops it after their answer).
eq(foldRound(mine.state, 2, res(), [{ id: 'R1', status: 'fixed', note: '' }], 2, ['Luồng đăng nhập']).state.items[0].status, 'fixed', 'góp ý cho người dùng: đã sửa thì đóng')
eq(foldRound(mine.state, 2, res(), [{ id: 'R1', status: 'dropped', note: '' }], 2, ['Luồng đăng nhập']).state.items[0].status, 'minor', 'góp ý cho người dùng: rút lại thì thành góp ý nhỏ')

// The batch's round limit: its last normal round leaves points open → one settling round; nothing is left half done.
let st = foldRound(null, 1, res('major'), [], 1, [], 5).state
for (let r = 2; r <= 4; r++) st = foldRound(st, r, res(), [{ id: 'R1', status: 'not_fixed', note: '' }], r, [], 5).state
eq([st.closed ?? false, st.settle ?? false, st.items[0].status], [false, false, 'open'], 'chưa tới vòng 5: vẫn phải sửa')
const fifth = foldRound(st, 5, res('blocker'), [{ id: 'R1', status: 'partial', note: 'thiếu AC' }], 2, [], 5)
eq([fifth.state.closed ?? false, fifth.state.settle, fifth.added, fifth.state.items.map((x) => x.status)], [false, true, 1, ['partial', 'open']], 'vòng 5 còn điểm: chưa đưa người dùng, bật vòng chốt')
const sixth = foldRound(fifth.state, 6, res('blocker'), [{ id: 'R1', status: 'fixed', note: '' }, { id: 'R2', status: 'dropped', note: 'đưa thành câu hỏi' }], 3, [], 5)
eq([sixth.state.closed, sixth.state.settle ?? false, sixth.added, sixth.state.items.map((x) => x.status)], [true, false, 0, ['fixed', 'minor', 'minor']], 'vòng chốt: xử lý xong hết, điểm mới chỉ là góp ý nhỏ')
const stuck = foldRound(fifth.state, 6, res(), [{ id: 'R1', status: 'not_fixed', note: 'vẫn sai' }, { id: 'R2', status: 'fixed', note: '' }], 3, [], 5)
eq(stuck.state.items.map((x) => x.status), ['ask', 'fixed'], 'vòng chốt vẫn không xong (hiếm): mới đưa người dùng')
eq(stuck.state.items[0].note, 'vẫn sai Vòng chốt (sau 5 vòng) vẫn chưa xử lý được — bạn quyết.', 'ghi chú vì sao đưa người dùng')
eq(foldRound(st, 5, res(), [{ id: 'R1', status: 'fixed', note: '' }], 2, [], 5).state.settle ?? false, false, 'vòng 5 sạch: không cần vòng chốt')
// A batch stored before the limit (no start): it counts from its next round.
const old = foldRound({ items: [], round: 13 }, 14, res('major'), [], 1, [], 5)
eq([old.state.start, old.state.closed ?? false, old.state.items[0].status], [14, false, 'open'], 'đợt cũ: đếm lại từ vòng kế tiếp')
eq([foldRound({ ...old.state }, 18, res(), [], 1, [], 5).state.settle, foldRound({ ...old.state }, 19, res(), [], 1, [], 5).state.closed], [true, true], 'đợt cũ: vòng chốt tính từ đó')

// The user's final review (askAll): nothing is fixed by itself — every point still to fix waits for the user to confirm.
const before = foldRound(null, 1, res('major'), [], 1)
const fin = foldRound(before.state, 2, res('blocker'), [{ id: 'R1', status: 'not_fixed', note: '' }], 1, [], 5, true)
eq([fin.added, fin.state.closed ?? false, fin.state.items.map((x) => x.status)], [0, false, ['ask', 'ask']], 'review cuối: mọi điểm cần sửa chờ xác nhận, không mở lượt sửa')
eq(fin.state.items[0].note, 'Review cuối — bạn xác nhận.', 'ghi chú vì sao chờ xác nhận')

// A fix of a few sentences sent as old → new: applied to its part, the rest of the part kept.
const docMd = '## 1. Thông tin\nA dòng một.\n\n## 2. Yêu cầu\nUS 1: nút Đăng xuất.\nUS 2: nút Huỷ.\n'
const ed = applyEdits(docMd, [], [
  { title: '2. Yêu cầu', old: 'nút Đăng xuất', new: 'nút Xoá dữ liệu' },
  { title: '2. Yêu cầu', old: 'nút', new: 'x' },
  { title: 'Không có', old: 'a', new: 'b' },
])
eq(ed.parts, [{ title: '2. Yêu cầu', markdown: '## 2. Yêu cầu\nUS 1: nút Xoá dữ liệu.\nUS 2: nút Huỷ.', exact: true }], 'áp đúng chỗ, giữ phần còn lại')
eq(ed.missed.map((e) => e.old), ['nút', 'a'], 'đoạn cũ khớp nhiều chỗ / phần không có: không áp')
eq(applyEdits(docMd, [{ title: '1. Thông tin', markdown: '## 1. Thông tin\nB.' }], [{ title: '1. Thông tin', old: 'B.', new: 'C.' }]).parts[0].markdown, '## 1. Thông tin\nC.', 'áp lên bản đã viết lại trong parts')

// A sub-section dropped on purpose (named in `removed`, or by edits on the current text) is merged; one just left out is not.
const subMd = '## 3. FR\n### Thuật ngữ\nA\n### 3.1 US\nB'
eq(replaceParts(subMd, [{ title: '3. FR', markdown: '## 3. FR\n### 3.1 US\nB' }]).cut.map((c) => c.lost), [['thuật ngữ']], 'thiếu mục con mà không nói: giữ bản cũ')
eq(replaceParts(subMd, [{ title: '3. FR', markdown: '## 3. FR\n### 3.1 US\nB', removed: ['Thuật ngữ'] }]).text, '## 3. FR\n### 3.1 US\nB', 'mục con ghi trong removed: bỏ')
eq(replaceParts(subMd, applyEdits(subMd, [], [{ title: '3. FR', old: '### Thuật ngữ\nA\n', new: '' }]).parts).text, '## 3. FR\n### 3.1 US\nB', 'xoá mục con bằng edits: bỏ')

console.log(`${n - bad}/${n} ok`)
if (bad) process.exit(1)

