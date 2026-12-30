import assert from 'node:assert/strict'
import { mockupOnce, remockSettled } from '../lib/modules/coding/mockup-once'

const m = (taskId: number, repoId: string, screens: string[], diff = 'x') => ({ taskId, kind: 'act', mockupChange: { repoId, screens, diff } })
const ids = (x: Array<{ taskId: number; also?: number[] }>) => x.map((y) => [y.taskId, y.also ?? []])

// The same screen from three mockup tasks: once, the longest diff kept, the others settled with it.
assert.deepEqual(ids(mockupOnce([m(13, 'a', ['S'], 'long'), m(28, 'a', ['S']), m(41, 'a', ['S'])])), [[13, [28, 41]]])
// Fewer screens are covered by more; another screen, another app, stay apart.
assert.deepEqual(ids(mockupOnce([m(1, 'a', ['S']), m(2, 'a', ['S', 'T'])])), [[2, [1]]])
assert.deepEqual(ids(mockupOnce([m(1, 'a', ['S']), m(2, 'a', ['T']), m(3, 'b', ['S'])])), [[1, []], [2, []], [3, []]])
// No screen named: only with another of the same kind (its change is not shown by a named one).
assert.deepEqual(ids(mockupOnce([m(1, 'a', []), m(2, 'a', []), m(3, 'a', ['S'])])), [[1, [2]], [3, []]])
// Other items untouched.
assert.deepEqual(ids(mockupOnce([{ taskId: 9, kind: 'act' }, { taskId: 8, kind: 'wait' }])), [[9, []], [8, []]])
// A redo the user settled: until something new is asked of it; the final shots of the chosen option are not new.
const at = new Date(100_000).toISOString()
const say = (role: string, createdAt: number, body = '') => ({ role, createdAt, body })
assert.equal(remockSettled(undefined, []), false)
assert.equal(remockSettled(at, [say('user', 50, 'x'), say('agent', 60)]), true)
assert.equal(remockSettled(at, [say('user', 100, '[Chốt mockup] Màn «S»'), say('agent', 101)]), true)
assert.equal(remockSettled(at, [say('user', 150, '[Đầu vào đổi] x'), say('agent', 151)]), false)
console.log('coding mockup-once: ok')
