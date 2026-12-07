/**
 * Comments others left on a PR, as the review prompt shows them, and the
 * "already raised by" mark a finding can carry.
 *
 * Run: npx tsx --conditions=react-server tests/code-review-comments.mts
 */
import type { PullComment } from '@/lib/modules/code-review/github'
import { type ChildPr, childThreadState, cleanRaisedBy, copilotReplyStance, isWorkBranch } from '@/lib/modules/code-review/model'
import { childReviewsBlock, commentsBlock, copilotThreadStates } from '@/lib/modules/code-review/prompts'

let n = 0
let bad = 0
const ok = (cond: boolean, m: string) => {
  n++
  if (!cond) {
    bad++
    console.log('FAIL', m)
  }
}

const R = 'acme/app'
const url = (id: number) => `https://github.com/${R}/pull/7#discussion_r${id}`
const c = (o: Partial<PullComment> & { id: number }): PullComment => ({
  author: 'lan', body: 'x', path: '', line: null, createdAt: `2026-11-0${o.id}`, url: url(o.id), kind: 'inline', replyTo: null, ...o,
})

const list = [
  c({ id: 1, body: 'Force unwrap ở đây sẽ crash khi token nil', path: 'A.swift', line: 10 }),
  c({ id: 2, author: 'tuan', body: 'Đúng, sẽ sửa', replyTo: 1 }),
  c({ id: 3, author: 'me', body: 'comment app đã gửi' }),
  c({ id: 4, author: 'hung', kind: 'review', state: 'CHANGES_REQUESTED', body: 'Thiếu test cho case logout' }),
]
const out = commentsBlock(list, { viewer: 'ME', posted: new Set([url(3)]) })
ok(out.includes('Force unwrap') && out.includes(url(1)), 'inline comment shown with its link')
ok(/Force unwrap[^\n]*\n\s+↳ tuan: Đúng, sẽ sửa/.test(out), 'reply sits under its thread')
ok(!out.includes('comment app đã gửi'), 'what this review posted is left out')
ok(out.includes('review tổng (request changes)') && out.includes('Thiếu test'), 'review summary shown with its state')
ok(out.includes('raised_by'), 'tells Claude how to mark a repeat')
ok(commentsBlock([], { viewer: '', posted: new Set() }) === '', 'nothing said, no block')
ok(commentsBlock([c({ id: 5, author: 'Me' })], { viewer: 'me', posted: new Set() }).includes('(chính người review)'), "reviewer's own manual comment is labelled")

// Copilot threads the author answered, and how Copilot took the answer.
const cp = [
  c({ id: 11, author: 'Copilot', body: 'Thiếu check null cho response', path: 'B.swift', line: 4 }),
  c({ id: 12, author: 'tuan', body: '@copilot API luôn trả về, không cần check', replyTo: 11 }),
  c({ id: 13, author: 'Copilot', body: 'Understood, that makes sense.', replyTo: 11 }),
  c({ id: 21, author: 'Copilot', body: 'Nên tách hàm', path: 'C.swift', line: 9 }),
  c({ id: 22, author: 'tuan', body: 'Giữ nguyên, tách ở PR sau', replyTo: 21 }),
  c({ id: 31, author: 'Copilot', body: 'Tên biến khó hiểu', path: 'D.swift', line: 2 }),
  c({ id: 32, author: 'tuan', body: 'không đổi', replyTo: 31 }),
  c({ id: 41, author: 'Copilot', body: 'Chưa ai trả lời', path: 'E.swift', line: 1 }),
  c({ id: 51, author: 'Copilot', body: 'Bot trả lời bot', path: 'F.swift', line: 1 }),
  c({ id: 52, author: 'ci[bot]', body: 'auto', replyTo: 51 }),
  c({ id: 53, author: 'Copilot', body: 'ok', replyTo: 51 }),
  c({ id: 61, author: 'Copilot', body: 'Race khi cancel task', path: 'G.swift', line: 7 }),
  c({ id: 62, author: 'tuan', body: '@copilot chỉ gọi trên main actor nên không race', replyTo: 61 }),
  c({ id: 63, author: 'Copilot', body: 'That makes sense, but the callback path may still need a closer look.', replyTo: 61 }),
  c({ id: 71, author: 'Copilot', body: 'Thiếu log', path: 'H.swift', line: 3 }),
  c({ id: 72, author: 'tuan', body: 'không cần', replyTo: 71 }),
  c({ id: 73, author: 'Copilot', body: 'Noted.', replyTo: 71 }),
]
const st = copilotThreadStates(cp, { resolved: new Set([21, 41]) })
ok(st.get(11) === 'settled', 'author declined, Copilot agreed → settled')
ok(st.get(21) === 'settled', 'author declined, thread resolved → settled')
ok(!st.has(31), 'author replied, Copilot silent, not resolved → ordinary comment')
ok(!st.has(41), 'resolved without any reply from a person → ordinary comment')
ok(!st.has(51), 'only bots in the thread → ordinary comment')
ok(st.get(61) === 'doubt', '"makes sense, but … closer look" → doubt, not settled')
ok(st.get(71) === 'answered', 'Copilot reply that reads neither way → left to the review')
ok(copilotReplyStance('This needs a closer look.') === 'doubt', 'closer look → doubt')
ok(copilotReplyStance('Got it, thanks for the clarification.') === 'accept', 'clear yes → accept')
const cpOut = commentsBlock(cp, { viewer: '', posted: new Set(), author: 'Tuan', resolved: new Set([21]) })
ok(cpOut.includes('[ĐÃ CHỐT · Copilot đồng ý]') && cpOut.includes('[ĐÃ CHỐT · thread đã resolve]'), 'settled threads are marked')
ok(/Race khi cancel task/.test(cpOut) && cpOut.includes('[CẦN XEM KỸ · Copilot chưa yên tâm]'), 'closer-look thread is marked')
ok(cpOut.includes('CÙNG LOẠI'), 'rule against raising the same kind of issue elsewhere')
ok(cpOut.includes('tài liệu FR') && cpOut.includes('reviewer_note'), 'closer-look rule asks to dig with FR / ticket and report in reviewer_note')
ok(cpOut.includes('tuan (tác giả PR)'), "PR author's replies are labelled")
ok(!out.includes('ĐÃ CHỐT'), 'no settled rule when no Copilot thread is settled')

// Threads of the PRs merged into the branch under review (task → feature).
const gc = (author: string, body: string, bot = false) => ({ author, body, bot })
const A = { resolved: false, prAuthor: 'tuan' }
ok(childThreadState([gc('Copilot', 'x'), gc('tuan', 'Không đáng thêm lock, cửa sổ rất hẹp')], A) === 'settled', 'author rebutted → settled')
ok(childThreadState([gc('Copilot', 'x'), gc('tuan', 'Đã sửa ở a1b2c3d')], A) === 'fixed', 'author fixed → fixed')
ok(childThreadState([gc('Copilot', 'x')], { ...A, resolved: true }) === 'fixed', 'resolved without a word → fixed')
ok(childThreadState([gc('Copilot', 'x')], A) === 'open', 'nobody answered → open')
ok(childThreadState([gc('Copilot', 'x'), gc('tuan', 'không cần'), gc('Copilot', 'This still needs a closer look.')], A) === 'doubt', 'Copilot still unsure → doubt')
ok(childThreadState([gc('Copilot', 'x'), gc('tuan', 'không cần'), gc('Copilot', 'Noted.')], A) === 'answered', 'Copilot unclear → answered')
ok(childThreadState([gc('lan', 'x'), gc('tuan', 'Giữ nguyên vì API luôn trả về'), gc('lan', 'ok')], A) === 'settled', "reviewer's ok after the author's call → settled")
ok(isWorkBranch('ctalk/feature/VT-1_x') && isWorkBranch('ctalk/task/VT-2') && !isWorkBranch('ctalk/develop') && !isWorkBranch('develop'), 'work branches only')

const kids: ChildPr[] = [
  {
    number: 2065, url: 'https://github.com/acme/app/pull/2065', title: 'VT-4551 copilot review', head: 'ctalk/task/VT-4551-copilot_review', base: 'ctalk/feature/VT-4551_sig',
    threads: [
      { path: 'A.swift', line: 79, raisedBy: 'Copilot', raised: 'Lock không bao lượt đọc', replies: [{ author: 'tuan', body: 'Không đáng tuần tự hoá' }], state: 'settled', url: url(901) },
      { path: 'B.swift', line: 5, raisedBy: 'Copilot', raised: 'Race khi pause', replies: [], state: 'doubt', url: url(902) },
      { path: 'C.swift', line: 9, raisedBy: 'Copilot', raised: 'Thiếu guard', replies: [{ author: 'tuan', body: 'Đã sửa' }], state: 'fixed', url: url(903) },
    ],
  },
  { number: 2070, url: 'https://github.com/acme/app/pull/2070', title: 'empty', head: 'ctalk/task/x', base: 'ctalk/feature/VT-4551_sig', threads: [] },
]
const kb = childReviewsBlock(kids)
ok(kb.includes('#2065') && !kb.includes('#2070'), 'child PR with threads listed, empty one left out')
ok(kb.indexOf('[CẦN XEM KỸ]') < kb.indexOf('[ĐÃ CHỐT] A.swift'), 'doubts come first')
ok(kb.includes('[ĐÃ SỬA] C.swift') && kb.includes('còn giữ bản sửa'), 'fixed threads are checked to survive')
ok(childReviewsBlock([]) === '', 'no child PR, no block')

ok(cleanRaisedBy({ author: '@lan', url: url(1), note: 'trùng' }, R)?.author === 'lan', 'raised_by kept, @ dropped')
ok(cleanRaisedBy({ author: 'lan', url: 'https://evil.example/x' }, R) === null, 'link off this repo is dropped')
ok(cleanRaisedBy({ author: '', url: url(1) }, R) === null, 'no author, no mark')
ok(cleanRaisedBy('nonsense', R) === null, 'garbage is dropped')

console.log(bad ? `${bad}/${n} failed` : `code-review comments: ${n} ok`)
process.exit(bad ? 1 : 0)
