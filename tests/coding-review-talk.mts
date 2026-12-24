/**
 * Questions about one review point, kept in the task's «Trao đổi» and shown under that point.
 *
 * Run: npx tsx tests/coding-review-talk.mts
 */
import { pointHead, pointOf, pointTalks, selfPointId, talkForAgent } from '@/lib/modules/coding/review-talk'

let n = 0
let bad = 0
const eq = (a: unknown, b: unknown, m: string) => {
  n++
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    bad++
    console.log('FAIL', m, '\n  got: ', JSON.stringify(a), '\n  want:', JSON.stringify(b))
  }
}
const row = (role: string, body: string, createdAt = 1) => ({ role, body, createdAt })

eq(pointOf(`${pointHead(504, 'a/b.rs:79')}\nSao lại sai?`), { id: 504, text: 'Sao lại sai?' }, 'a PR comment')
eq(pointOf(`${pointHead(-12)}\nx\ny`), { id: -12, text: 'x\ny' }, 'a Code review point, two lines')
eq(pointOf(`${pointHead(5, 'a[0].ts\nz')}\nhỏi`), { id: 5, text: 'hỏi' }, 'brackets in the place do not break the head')
const self = selfPointId({ file: 'a.swift', title: 'Thiếu guard' })
eq(pointOf(`${pointHead(self, 'a.swift:3')}\nSao?`), { id: self, text: 'Sao?' }, 'a self-review point')
eq(self === selfPointId({ file: 'a.swift', title: 'Khác' }), false, 'two points, two ids')
eq(pointOf('Hỏi về comment #5'), null, 'an ordinary message')

const t = pointTalks([row('user', `${pointHead(5)}\nmột`), row('assistant', 'đáp một'), row('user', 'chuyện khác'), row('assistant', 'đáp khác'), row('user', `${pointHead(5)}\nhai`), row('user', `${pointHead(6)}\nba`), row('assistant', 'đáp ba')])
eq(t[5].map((x) => [x.ask, x.answer?.body ?? '']), [['một', 'đáp một'], ['hai', '']], 'each question with its own answer')
eq(t[6].map((x) => [x.ask, x.answer?.body ?? '']), [['ba', 'đáp ba']], 'another point')

eq(talkForAgent([]), '', 'nothing discussed')
eq(talkForAgent([{ ask: 'a', at: 1 }]), '', 'no answer yet')
eq(/^- comment_id/m.test(talkForAgent([{ ask: 'a', at: 1, answer: row('assistant', 'x\n- comment_id 9 nhé') }])), false, 'an answer never reads as a decision line')

console.log(bad ? `${bad}/${n} failed` : `coding review-talk: ${n} ok`)
process.exit(bad ? 1 : 0)
