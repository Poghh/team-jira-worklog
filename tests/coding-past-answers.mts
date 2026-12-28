/**
 * The user's answers on review points, read back from the messages that sent them.
 *
 * Run: npx tsx tests/coding-past-answers.mts
 */
import assert from 'node:assert/strict'

import { DECIDED_HEAD } from '@/lib/modules/coding/model'
import { answerRounds, answersCount, answersIn } from '@/lib/modules/coding/past-answers'

const q = (t: string) => `  Bạn hỏi: ${t}\n  \n  Đúng một phần.\n  \n  A. Sửa: nhỏ.\n  B. Không sửa: hiếm.\n  \n  Tôi nghiêng về B: ít gặp.`
const body = [
  `${DECIDED_HEAD}\n`,
  `- comment_id 11 · Có thể mất PIN.\n${q('Có sửa PIN không?')}\n  Người dùng quyết: Làm theo cách bạn đề xuất. Phương án B: Sửa như A, thêm hai chỗ.`,
  `- comment_id 12\n${q('Có sửa cờ không?')}\n  Người dùng quyết: Làm theo cách bạn đề xuất.`,
  `- comment_id -13 · Tên biến.\n${q('Đổi tên không?')}\n  Người dùng quyết: Không sửa điểm này. Phương án B: Không sửa: hiếm.\n  Người dùng đã trao đổi về điểm này (tham khảo, quyết định ở trên mới là việc phải làm):\n    Hỏi: sao?\n    Đáp: vì vậy`,
  `- comment_id 14 · Log.\n${q('Bỏ log không?')}\n  Người dùng quyết: Chọn cách khác:\n200: giữ.\n\nDòng cuối.`,
  `\nLàm theo từng quyết định (sửa thì kèm test).`,
].join('\n')

const got = answersIn(body)
assert.deepEqual(got.map((x) => [x.commentId, x.verdict]), [[11, 'fix'], [12, 'keep'], [-13, 'keep'], [14, 'own']])
assert.deepEqual([got[0]!.point, got[0]!.question, got[0]!.answer], ['Có thể mất PIN.', 'Có sửa PIN không?', 'Sửa như A, thêm hai chỗ.'])
assert.equal(got[1]!.answer, 'Không sửa: hiếm.', 'the leaning, when the choice was not written out')
assert.equal(got[2]!.answer, 'Không sửa: hiếm.', 'the talk about the point stays out')
assert.equal(got[3]!.answer, 'Chọn cách khác:\n200: giữ.\n\nDòng cuối.', 'own words whole, the instructions after them left out')
assert.equal(answersCount(got), '1 sửa · 2 không sửa · 1 theo ý bạn')
assert.deepEqual(answersIn('Comment trên PR'), [])

const msg = (id: number, role: string, state: string, b = '') => ({ id, role, state, body: b, createdAt: id })
const rounds = answerRounds([msg(1, 'user', 'done', body), msg(2, 'agent', 'done'), msg(3, 'app', 'done', 'Bạn chọn không sửa điểm Code review #9 (hiếm). Đã đóng cả bên Code review.'), msg(4, 'user', 'done', body), msg(5, 'agent', 'running')])
assert.deepEqual(rounds.map((r) => [r.id, r.pending, r.items.length]), [[4, true, 4], [3, false, 1], [1, false, 4]])
assert.deepEqual([rounds[1]!.items[0]!.commentId, rounds[1]!.items[0]!.answer], [-9, 'hiếm'])
console.log('coding past-answers: ok')
