/**
 * Impact warnings on a document's parts, and when an agent's check of a change is dealt with.
 *
 * Run: npx tsx tests/coding-impacts.mts
 */
import { checkSettled, openImpacts } from '@/lib/modules/coding/impacts'
import { impactAsk, sectionMessage } from '@/lib/modules/coding/sections'

let n = 0
let bad = 0
function eq(a: unknown, b: unknown, m: string) {
  n++
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    bad++
    console.log('FAIL', m, '\n  got: ', JSON.stringify(a), '\n  want:', JSON.stringify(b))
  }
}

const user = (id: number, body: string, state = 'done') => ({ id, role: 'user', state, body, result: '', createdAt: id })
const agent = (id: number, out: object, state = 'done') => ({ id, role: 'agent', state, body: '', result: JSON.stringify({ status: 'done', summary: 'x', ...out }), createdAt: id })
const warn = { title: 'B', kind: 'conflict' as const, why: 'B says 30s' }
const ask = sectionMessage('B', impactAsk([{ ...warn, from: [] }]), [])
const opts = { seen: [] as string[], editedDoc: false, allApproved: false }

const check = agent(2, { impacts: [warn] })
const start = [user(1, '[Đầu vào đổi] x'), check]
eq([...openImpacts(start, []).keys()], ['B'], 'a warning stands')
eq(checkSettled(start, check, opts), false, 'its warning is open: waits')
eq(checkSettled(start, check, { ...opts, seen: ['2:B'] }), true, 'the user dismissed it: dealt with')
eq(openImpacts([...start, user(3, ask, 'queued')], []).get('B')?.[0]?.asked, true, 'asked, not answered yet')
eq(checkSettled([...start, user(3, ask, 'queued')], check, opts), false, 'asked but not done: waits')
eq(checkSettled([...start, user(3, ask), agent(4, { edits: [{ part: 'B', find: 'a', replace: 'b' }] })], check, opts), true, 'fixed: dealt with')
eq(checkSettled([...start, user(3, 'một việc khác'), agent(4, {})], check, opts), false, 'another turn leaves the warning')

// No warning to go by: a later ask of the user, answered.
const plain = agent(2, {})
const p = [user(1, '[Đầu vào đổi] x'), plain]
eq(checkSettled(p, plain, opts), false, 'nothing since: stays')
eq(checkSettled([...p, user(3, '[Sửa theo review] R1'), agent(4, {})], plain, opts), false, 'the agent’s own fix loop does not count')
eq(checkSettled([...p, user(3, 'làm theo đề xuất'), agent(4, {}, 'running')], plain, opts), false, 'still at work')
eq(checkSettled([...p, user(3, 'làm theo đề xuất'), agent(4, {})], plain, opts), true, 'answered')
// It edited a document: until every part is approved again.
eq(checkSettled(p, plain, { ...opts, editedDoc: true }), false, 'edited: waits for approval')
eq(checkSettled(p, plain, { ...opts, editedDoc: true, allApproved: true }), true, 'edited and approved')

console.log(bad ? `coding impacts: ${bad}/${n} FAIL` : `coding impacts: ${n} ok`)
if (bad) process.exit(1)
