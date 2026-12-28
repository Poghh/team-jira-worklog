import assert from 'node:assert/strict'
import { type MateRequest, forTeam, parseOp, parseRequests, parseTestingFile, requestKey, withRequests } from '../lib/modules/coding/mate-testing-model'
import type { CaseView, TaskTesting } from '../lib/modules/coding/testing'

const c = (id: string, o: Partial<CaseView> = {}) => ({ id, taskId: 38, title: id, kind: 'manual', source: 'agent', setup: 's', steps: '1. x', expect: '1. y', state: 'todo', detail: [], needs: [], result: null, log: { file: '/Users/me/x.log' }, ...o }) as unknown as CaseView
const t = (taskId: number, cases: CaseView[], foreign: CaseView[] = []) => ({ taskId, cases, foreign, keys: ['VT-1'] }) as unknown as TaskTesting

// Everything of the case goes out, the log of this Mac does not.
const out = forTeam([t(38, [c('a:1')], [c('a:9')])])
assert.equal(JSON.stringify(out).includes('/Users/me'), false)
assert.equal(out[0].cases[0].steps, '1. x')

const file = parseTestingFile(JSON.stringify({ version: 1, member: 'wind', updatedAt: '2026-12-28T01:00:00.000Z', tasks: [...forTeam([t(38, [c('a:1'), c('a:2', { state: 'pass' })]), t(31, [], [c('a:1')])]), { taskId: 'x' }], seen: {} }))!
assert.equal(file.tasks.length, 2)
assert.equal(parseTestingFile('{'), null)

const at = '2026-12-28T02:00:00.000Z'
const req = (op: MateRequest['op'], when = at): MateRequest => ({ member: 'wind', taskId: 38, at: when, op })
const fail = req({ kind: 'set', caseId: 'a:1', status: 'fail', note: 'kẹt' })

// A press shows at once, also where the case is listed under another task; until their machine took it.
const v = withRequests(file, 'groot', [fail])
assert.deepEqual([v.tasks[0].cases[0].state, v.tasks[1].foreign[0].state, v.tasks[0].cases[0].result?.by, v.waiting], ['fail', 'fail', 'groot', 1])
const taken = withRequests({ ...file, seen: { [requestKey('groot', fail)]: { ok: false, message: 'mới hơn' } } }, 'groot', [fail])
assert.deepEqual([taken.tasks[0].cases[0].state, taken.waiting, taken.refused], ['todo', 0, ['mới hơn']])
// The last press wins; cleared = to test again; another member's request is not for this list.
assert.equal(withRequests(file, 'groot', [fail, req({ kind: 'set', caseId: 'a:1', status: 'pass', note: '' }, '2026-12-28T02:01:00.000Z')]).tasks[0].cases[0].state, 'pass')
assert.equal(withRequests(file, 'groot', [req({ kind: 'set', caseId: 'a:2', status: null, note: '' })]).tasks[0].cases[1].state, 'todo')
assert.equal(withRequests(file, 'groot', [{ ...fail, member: 'an' }]).waiting, 0)
// A task carried on elsewhere is listed there.
assert.deepEqual(withRequests(file, 'groot', [], new Set([38])).tasks.map((x) => x.taskId), [31])

// Only the known requests get through.
assert.equal(parseOp({ kind: 'set', caseId: 'a:1', status: 'merged' }), null)
assert.equal(parseOp({ kind: 'agent', ask: 'push' }), null)
assert.equal(parseOp({ kind: 'push' }), null)
assert.equal(parseRequests([fail, { ...fail, at: 'x' }, { ...fail, taskId: '38' }, null, { ...fail, op: { kind: 'rm' } }]).length, 1)
console.log('coding-mate-testing ok')
