import assert from 'node:assert/strict'
import { dedupeTarget, mayReplace, othersBlock, overlapOf, replaceItems } from '../lib/modules/coding/change-overlap'
import type { ChangeItem, ChangeRequest } from '../lib/modules/coding/changes'

const it = (n: number, part: string, o: Partial<ChangeItem> = {}): ChangeItem => ({ kind: 'doc', doc: 'spec', repo: 'App', part, task: '', title: `T${n}`, note: `note ${n}`, fromHeld: false, n, state: 'todo', why: '', at: '', ...o })
const cr = (id: string, items: ChangeItem[], o: Partial<ChangeRequest> = {}): ChangeRequest => ({ id, base: id, owner: 'a', created: '', title: id, text: '', taskId: 1, status: 'ready', summary: '', report: '', items, ...o })

const old = cr('CR-1', [it(1, 'Rules'), it(2, 'Other'), it(3, 'Rules', { state: 'done' }), it(4, 'Rules', { waitDocs: [9] })])
const now = cr('CR-2', [it(1, 'rules', { title: 'Merged' })])
const all = [now, old]

// Same part of the same document, both ways; another part / document / app does not count; compared once = quiet.
assert.deepEqual([overlapOf(all, now), overlapOf(all, old)], [['CR-1'], ['CR-2']])
assert.deepEqual(overlapOf([now, cr('CR-3', [it(1, 'Rules', { doc: 'tdd' }), it(2, 'Rules', { repo: 'SDK' })])], now), [])
assert.deepEqual(overlapOf([cr('CR-2', now.items, { checkedWith: ['CR-1'] }), old], old), [])
assert.deepEqual(overlapOf([now, cr('CR-1', old.items, { status: 'scanning' })], now), [])

// The one sharing the most places compares, not simply the newest.
const wide = [cr('CR-9', [it(1, 'Test')], { created: '3' }), cr('CR-8', [it(1, 'A'), it(2, 'B'), it(3, 'Test')], { created: '2' }), cr('CR-7', [it(1, 'A'), it(2, 'B')], { created: '1' })]
assert.equal(dedupeTarget(wide, 'a')?.id, 'CR-8')
assert.equal(dedupeTarget(wide, 'b'), undefined)

// The prompt lists only what still waits.
const text = othersBlock(all, now)
assert.ok(text.includes('mục 1 ·') && text.includes('mục 2 ·') && !text.includes('mục 3 ·') && !text.includes('mục 4 ·'))
assert.equal(othersBlock([now], now), '')

// Taken over: ticked off with where it went. Applied / unknown items, and one with no item to carry it, stay.
const [c] = replaceItems(all, now, [{ cr: 'CR-1', n: 1, by: 'merged', why: 'same' }, { cr: 'CR-1', n: 2, by: 'not there', why: 'x' }, { cr: 'CR-1', n: 3, by: 'Merged', why: 'x' }, { cr: 'CR-1', n: 4, by: 'Merged', why: 'x' }], 'now')
assert.deepEqual(c.items.map((i) => [i.state, i.mergedInto ?? '']), [['skipped', 'CR-2'], ['todo', ''], ['done', ''], ['todo', '']])
assert.equal(replaceItems(all, now, [{ cr: 'CR-1', n: 2, by: '', why: 'có sẵn' }], 'now')[0].items[1].state, 'skipped')
assert.deepEqual(replaceItems(all, now, [{ cr: 'CR-1', n: 2, by: '', why: '' }], 'now'), [])

// Another member's, one still talked over with a team, one holding the code: read only.
for (const o of [{ owner: 'b' }, { threads: [{ id: 'T1', to: 'BE', topic: '', status: 'sent' as const, outcome: '', messages: [] }] }, { stopsCode: { at: '', by: 'a' } }]) {
  const x = cr('CR-1', old.items, o)
  assert.equal(mayReplace(now, x), false)
  assert.ok(othersBlock([now, x], now).includes('— chỉ đọc'))
  assert.deepEqual(replaceItems([now, x], now, [{ cr: 'CR-1', n: 1, by: 'Merged', why: 'x' }], 'now'), [])
}
console.log('coding change-overlap: ok')
