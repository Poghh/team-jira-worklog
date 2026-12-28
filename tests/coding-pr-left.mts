/**
 * What is still to do on a task's PR review (prLeft): answered threads and points the agent handled are not
 * counted as new work.
 *
 * Run: npx tsx tests/coding-pr-left.mts
 */
import { askParts } from '@/lib/modules/coding/ask-options'
import { DECIDED_HEAD, KEEP_ONLY_MARK, SUGGEST_ONLY_TAG, isNoCodeAsk } from '@/lib/modules/coding/model'
import { type ReplyAction, autoTryLeft, findingAction, keepsCode, prLeft, replyAction, threadTurn } from '@/lib/modules/coding/pr-left'

let n = 0
let bad = 0
const eq = (a: unknown, b: unknown, m: string) => {
  n++
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    bad++
    console.log('FAIL', m, '\n  got: ', JSON.stringify(a), '\n  want:', JSON.stringify(b))
  }
}
const said = (o: Record<number, ReplyAction>) => new Map(Object.entries(o).map(([k, v]) => [Number(k), v]))
const th = (commentId: number, answered = false) => ({ commentId, answered })
const pt = (id: number, ghCommentId: number | null = null) => ({ id, ghCommentId })

eq(prLeft([], [], said({})), { answered: 0, drafted: 0, asked: 0, fresh: 0, freshFindings: 0, handledFindings: 0, fixedFindings: 0 }, 'nothing open')
eq(prLeft([th(1), th(2)], [pt(7)], said({})), { answered: 0, drafted: 0, asked: 0, fresh: 2, freshFindings: 1, handledFindings: 0, fixedFindings: 0 }, 'nobody handled anything')
eq(prLeft([th(1), th(2)], [], said({ 1: 'fixed' })), { answered: 0, drafted: 1, asked: 0, fresh: 1, freshFindings: 0, handledFindings: 0, fixedFindings: 0 }, 'handled, answer not sent yet')
eq(prLeft([th(1, true), th(2, true)], [pt(9)], said({ 1: 'fixed', 2: 'wontfix', [-5]: 'fixed' })), { answered: 2, drafted: 0, asked: 0, fresh: 0, freshFindings: 1, handledFindings: 0, fixedFindings: 0 }, 'all answered, a new review round')
eq(prLeft([th(1, true)], [], said({})), { answered: 1, drafted: 0, asked: 0, fresh: 0, freshFindings: 0, handledFindings: 0, fixedFindings: 0 }, 'answered by hand, no agent reply')
eq(prLeft([th(1), th(2), th(3)], [], said({ 1: 'question', 2: 'wontfix' })), { answered: 0, drafted: 1, asked: 1, fresh: 1, freshFindings: 0, handledFindings: 0, fixedFindings: 0 }, 'a suggestion waits for the user, it is not handled')
eq(prLeft([], [pt(1), pt(2), pt(3)], said({ [-1]: 'fixed', [-2]: 'later' })), { answered: 0, drafted: 0, asked: 0, fresh: 0, freshFindings: 1, handledFindings: 2, fixedFindings: 1 }, 'fixed is told from still to be done')
eq(findingAction(pt(5), said({ [-5]: 'wontfix' })), 'wontfix', 'point known by -id')
eq(findingAction(pt(5, 88), said({ 88: 'fixed' })), 'fixed', 'point posted on GitHub known by its comment')
eq(findingAction(pt(5), said({ 5: 'fixed' })), '', 'a comment id is not a point id')

// Who wrote last in a thread decides whether it is answered, or open again.
const c = (id: number, author: string, at: number) => ({ id, author, createdAt: new Date(at * 1000).toISOString() })
const ours = new Set(['me'])
eq(threadTurn([c(1, 'Copilot', 10)], ours, 0), { answered: false, reopened: false, lastId: 1 }, 'a new comment')
eq(threadTurn([c(1, 'Copilot', 10), c(2, 'me', 20)], ours, 15), { answered: true, reopened: false, lastId: 2 }, 'answered')
eq(threadTurn([c(1, 'an', 10), c(2, 'me', 20), c(3, 'an', 30)], ours, 15), { answered: false, reopened: true, lastId: 3 }, 'the reviewer wrote again: open again')
eq(threadTurn([c(1, 'an', 10), c(2, 'me', 20), c(3, 'an', 30)], ours, 40), { answered: false, reopened: false, lastId: 3 }, 'looked at after that: not again')
eq(threadTurn([c(1, 'an', 10), c(2, 'binh', 20)], ours, 0), { answered: false, reopened: false, lastId: 2 }, 'never dealt with: new, not reopened')

// «Not done yet» is not «will not fix», also in results written before the agent could say so.
eq(replyAction('later', ''), 'later', 'said as such')
eq(replyAction('wontfix', 'CHƯA làm, không phải từ chối: chờ PR #620.'), 'later', 'older result')
eq(replyAction('wontfix', 'Không đổi code. CHƯA làm: cần bạn sửa mô tả PR.'), 'later', 'older result, after a sentence')
eq(replyAction('wontfix', 'Không sửa, theo phương án C bạn chọn.'), 'wontfix', 'a real refusal')
eq(replyAction('wontfix', 'Bạn chốt giữ nguyên, chưa làm gì thêm.'), 'wontfix', 'the words alone do not count')

eq(keepsCode({ choice: 'skip', note: '' }), true, 'kept')
eq(keepsCode({ choice: 'agent', note: 'Phương án B: Không sửa: sai' }), true, 'the suggestion was to keep it')
eq(keepsCode({ choice: 'agent', note: 'Phương án A: Sửa: thêm guard' }), false, 'a fix')

// The shape asked of the agent for a review point becomes choices, with the one it suggests.
const ask = askParts('Có thêm kiểm tra nil ở loadToken không?\n\nComment đúng một phần: nil chỉ xảy ra khi keychain bị khoá.\n\nA. Sửa: thêm guard ở TokenStore.swift.\nB. Không sửa: chỗ gọi đã chặn trước đó.\n\nTôi nghiêng về B: không có đường nào tới được.')
eq([ask.title, ask.options.map((o) => o.key), ask.pick], ['Có thêm kiểm tra nil ở loadToken không?', ['A', 'B'], 'B'], 'suggestion read as choices')
const tight = askParts('Có sửa không?\n\nĐúng.\n\nA. Sửa: nhỏ.\nB. Không sửa: hiếm.\nTôi nghiêng về A: vài dòng.')
eq([tight.options[1].text, tight.pick, tight.advice], ['Không sửa: hiếm.', 'A', 'Tôi nghiêng về A: vài dòng.'], 'the leaning right under the last choice stays out of it')

eq(isNoCodeAsk(`${SUGGEST_ONLY_TAG} Comment…`), true, 'suggestions change no code')
eq(isNoCodeAsk(`${DECIDED_HEAD}\n- comment_id 1`), false, 'decisions may change code')
eq(isNoCodeAsk(`${DECIDED_HEAD}\n- comment_id 1\n${KEEP_ONLY_MARK}`), true, 'all kept: no code')

// Handed to the agent by itself a few times at most: a turn that failed is tried again, not for ever.
eq([autoTryLeft([], 7), autoTryLeft([7, 8, 7], 7), autoTryLeft([7, 8, 7, 7], 7), autoTryLeft([7, 7, 7], 8)], [true, true, false, true], 'three tries each')

console.log(bad ? `${bad}/${n} failed` : `coding pr-left: ${n} ok`)
process.exit(bad ? 1 : 0)
