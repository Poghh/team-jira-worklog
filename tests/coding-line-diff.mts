/**
 * What changed in a document part: a paragraph with a few words changed shows
 * once with only those words marked, not struck whole and written again.
 *
 * Run: npx tsx tests/coding-line-diff.mts
 */
import { hunks, lineDiff, segments, wordDiff } from '@/lib/modules/coding/line-diff'

let n = 0
let bad = 0
const eq = (a: unknown, b: unknown, m: string) => {
  n++
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    bad++
    console.log('FAIL', m, '\n  got: ', JSON.stringify(a), '\n  want:', JSON.stringify(b))
  }
}

const before = [
  '### 2.1 Introduction',
  '',
  'Máy giữ quyền truy cập tài khoản cho tới khi người dùng tự đăng xuất.',
  '',
  '**Thuật ngữ dùng trong tài liệu**',
  'Đoạn này giữ nguyên.',
].join('\n')
const after = [
  '### 2.1 Introduction',
  '',
  'Máy giữ được quyền vào tài khoản cho tới khi người dùng tự đăng xuất.',
  '',
  'App cho tối đa hai tài khoản cùng đăng nhập.',
  '**Thuật ngữ** — mỗi khái niệm chỉ có một cách gọi:',
  'Đoạn này giữ nguyên.',
].join('\n')

const rows = lineDiff(before, after)
eq(rows.map((r) => r.k), [' ', ' ', '~', ' ', '-', '+', '+', ' '], 'đoạn sửa vài chữ gộp một dòng; dòng khác hẳn vẫn là bỏ + thêm')
const edited = rows[2]
eq(
  edited.k === '~' ? edited.parts.filter((p) => p.k !== ' ').map((p) => `${p.k}${p.t}`) : null,
  ['+được ', '-truy cập', '+vào'],
  'chỉ đánh dấu chữ đổi',
)
eq(
  edited.k === '~' ? edited.parts.filter((p) => p.k !== '+').map((p) => p.t).join('') : null,
  'Máy giữ quyền truy cập tài khoản cho tới khi người dùng tự đăng xuất.',
  'bỏ phần thêm thì ra đúng dòng cũ',
)
eq(
  edited.k === '~' ? edited.parts.filter((p) => p.k !== '-').map((p) => p.t).join('') : null,
  'Máy giữ được quyền vào tài khoản cho tới khi người dùng tự đăng xuất.',
  'bỏ phần xoá thì ra đúng dòng mới',
)
eq(wordDiff('một hai ba', 'bốn năm sáu'), null, 'khác hẳn: không ghép')
eq(lineDiff('a\nb', 'a\nb').every((r) => r.k === ' '), true, 'không đổi gì')
eq(lineDiff('', 'mới').map((r) => r.k), ['-', '+'], 'dòng rỗng thành có chữ: không ghép')
eq(lineDiff('| A | B |\n| --- | --- |\n| x | cũ |', '| A | B |\n| --- | --- |\n| x | mới |').map((r) => r.k), [' ', ' ', '~'], 'ô bảng đổi: một dòng ~')
// The places a part changed, in order (the runner tells a long part copied whole for a few lines by them).
eq(hunks('## A\nmột\nhai\nba\n\nbốn', '## A\nmột\nHAI\nba\n\nbốn mới\nnăm'), [{ old: ['hai'], now: ['HAI'] }, { old: ['bốn'], now: ['bốn mới', 'năm'] }], 'liệt kê từng chỗ sửa')

// A table whose notes / second header were removed reads as one table (its rows are not cut off from the header).
{
  const before = '| EN | VN |\n|---|---|\n| A | a |\n\nGhi chú giữa hai bảng.\n\n| EN | VN |\n|---|---|\n| B | b |'
  const after = '| EN | VN |\n|---|---|\n| A | a |\n| B | b |'
  const rows = segments(before, after).filter((x) => x.k === 'hunk').map((x) => (x.k === 'hunk' ? x.now : []))
  eq(rows, [['| EN | VN |', '|---|---|', '| A | a |', '| B | b |']], 'bảng giữ liền khi bỏ ghi chú giữa các dòng')
}

console.log(`${n - bad}/${n} ok`)
if (bad) process.exit(1)
