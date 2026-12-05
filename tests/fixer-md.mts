/**
 * Self-review round trip in markdown: the file for the agent fixing the code,
 * and its filled-in frames read back.
 *
 * Run: npx tsx tests/fixer-md.mts
 */
import { checkFixerEntry, fixerMarkdown, fixerStatus, parseFixerMd } from '@/lib/modules/code-review/fixer-md'
import type { FindingView } from '@/lib/modules/code-review/model'

let n = 0
let bad = 0
function eq(a: unknown, b: unknown, m: string) {
  n++
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    bad++
    console.log('FAIL', m, '\n  got: ', JSON.stringify(a), '\n  want:', JSON.stringify(b))
  }
}

const f = (id: number, extra: Partial<FindingView> = {}) =>
  ({ id, severity: 'major', file: 'Sources/A.swift', line: 42, endLine: 0, location: '', title: `Tiêu đề ${id}`, body: 'Nội dung\n> trích dẫn trong body\n## heading trong body', status: 'open', ...extra }) as unknown as FindingView

eq(fixerStatus('Đã sửa'), 'fixed', 'vi fixed')
eq(fixerStatus("won't fix"), 'wontfix', 'en wontfix')
eq(fixerStatus('**sửa một phần**'), 'partly', 'bold partly')
eq(fixerStatus('Question'), 'question', 'en question')
eq(fixerStatus('ok'), null, 'unknown')

const md = fixerMarkdown({
  roundId: 77,
  round: 2,
  title: 'PR',
  head: 'a',
  base: 'b',
  findings: [f(1), f(2), f(3), f(4, { status: 'dismissed' })],
  threads: new Map([[2, [{ role: 'assistant', body: 'Giữ ý vì\nA.swift:10', stance: 'hold' }]]]),
})
eq(md.includes('### F-4'), false, 'closed finding left out')
eq(parseFixerMd(md), { round: 77, general: '', entries: [], duplicates: [] }, 'empty file → nothing')

const filled = md
  .replace('## Ghi chú chung\n\n> ', '## Ghi chú chung\n\n> Đã rebase lên develop.')
  .replace(/(### F-1[\s\S]*?)> Trạng thái: \n> Commit: \n> Giải thích: /, '$1> Trạng thái: đã sửa\n> Commit: 3f2a91c, `abcdef1`\n> Giải thích: ')
  .replace(/(### F-2[\s\S]*?)> Trạng thái: \n> Commit: \n> Giải thích: /, '$1> Trạng thái: không sửa\n> Commit:\n> Giải thích: Không đúng vì\n> guard ở B.swift:12\nquên dấu >')
  .replace(/(### F-3[\s\S]*?)> Trạng thái: /, '$1> Trạng thái: xong rồi')
const r = parseFixerMd(filled)
eq(r.round, 77, 'round marker')
eq(r.general, 'Đã rebase lên develop.', 'general note')
eq(
  r.entries.map((e) => [e.id, e.status, e.commits, e.note]),
  [
    [1, 'fixed', ['3f2a91c', 'abcdef1'], ''],
    [2, 'wontfix', [], 'Không đúng vì\nguard ở B.swift:12\nquên dấu >'],
    [3, null, [], ''],
  ],
  'entries',
)
eq(checkFixerEntry(r.entries[0], f(1)).errors, [], 'fixed ok')
eq(checkFixerEntry(r.entries[1], f(2)), { errors: [], warnings: [] }, 'wontfix with file:line ok')
eq(checkFixerEntry(r.entries[2], f(3)).errors, ['trạng thái "xong rồi" không hợp lệ'], 'bad status')
eq(checkFixerEntry({ id: 9, status: 'fixed', rawStatus: 'đã sửa', commits: [], note: '' }, undefined).errors, ['F-9 không có trong vòng review này', '"đã sửa" cần mã commit'], 'unknown id + missing commit')
eq(checkFixerEntry({ id: 1, status: 'wontfix', rawStatus: 'x', commits: [], note: 'vì thích' }, f(1)).warnings, ['chưa có dẫn chứng file:dòng'], 'no evidence warning')
eq(parseFixerMd('### F-5\n> Status: question\n> Note: why?\n### F-5\n> Status: fixed\n> Commit: 1234567').duplicates, [5], 'duplicates')

console.log(bad ? `${bad}/${n} FAILED` : `fixer-md: ${n} ok`)
if (bad) process.exit(1)
