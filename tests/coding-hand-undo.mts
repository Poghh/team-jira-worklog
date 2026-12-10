/**
 * Hand edits undone place by place: the places of a part's change listed in
 * order, each put back alone, and a changed table drawn as one place.
 *
 * Run: npx tsx tests/coding-hand-undo.mts
 */
import { hunks, revertHunk, revertHunks, segments } from '@/lib/modules/coding/line-diff'

let n = 0
let bad = 0
const eq = (a: unknown, b: unknown, m: string) => {
  n++
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    bad++
    console.log('FAIL', m, '\n  got: ', JSON.stringify(a), '\n  want:', JSON.stringify(b))
  }
}

// Undo one hand edit inside a part: the places are listed in order, each put back alone.
const hBefore = '## A\nmột\nhai\nba\n\nbốn'
const hAfter = '## A\nmột\nHAI\nba\n\nbốn mới\nnăm'
eq(hunks(hBefore, hAfter), [{ old: ['hai'], now: ['HAI'] }, { old: ['bốn'], now: ['bốn mới', 'năm'] }], 'liệt kê từng chỗ sửa')
eq(revertHunk(hBefore, hAfter, 0), '## A\nmột\nhai\nba\n\nbốn mới\nnăm', 'hoàn tác chỗ 1, giữ chỗ 2')
eq(revertHunk(hBefore, hAfter, 1), '## A\nmột\nHAI\nba\n\nbốn', 'hoàn tác chỗ 2, giữ chỗ 1')
eq(revertHunk(hBefore, revertHunk(hBefore, hAfter, 1), 0), hBefore, 'hoàn tác lần lượt về đúng bản gốc')
eq(revertHunks(hBefore, hAfter, [0, 1]), hBefore, 'hoàn tác nhiều chỗ một lần')
const tBefore = 'Mở đầu\n| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\nCuối'
const tAfter = 'Mở đầu mới\n| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 5 |\nCuối'
eq(segments(tBefore, tAfter).map((s) => (s.k === 'same' ? 'same' : `hunk${s.ids.join(',')}:${s.now.length}`)), ['hunk0:1', 'hunk1:4', 'same'], 'bảng có dòng đổi: cả bảng là một chỗ')

console.log(`${n - bad}/${n} ok`)
if (bad) process.exit(1)

