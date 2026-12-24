/**
 * The code phase and the documents: when the held batch may go, which code tasks followed it, what a stop waits for.
 *
 * Run: npx tsx tests/coding-code-phase.mts
 */
import { codeLeftOf, followedAll, stopKeys } from '@/lib/modules/coding/code-phase'
import { openDocAsks } from '@/lib/modules/coding/doc-asks'

let n = 0
let bad = 0
const eq = (a: unknown, b: unknown, m: string) => {
  n++
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    bad++
    console.log('FAIL', m, '\n  got: ', JSON.stringify(a), '\n  want:', JSON.stringify(b))
  }
}
const t = (state: string, jiraKey = '', o: { mode?: string; uiMockup?: boolean; repoId?: string } = {}) => ({ mode: 'code', uiMockup: false, repoId: 'ios', title: `task ${state}`, ...o, state, jiraKey })

eq(codeLeftOf([]), { started: false, left: [] }, 'no tasks')
eq(codeLeftOf([t('new', 'A-1')]), { started: false, left: ['A-1'] }, 'coding not begun')
eq(codeLeftOf([t('pr', 'A-1'), t('running', 'A-2'), t('ready')]), { started: true, left: ['A-2', 'task ready'] }, 'some not done')
eq(codeLeftOf([t('pr', 'A-1'), t('merged', 'A-2')]), { started: true, left: [] }, 'all done')
eq(codeLeftOf([t('running', 'M-1', { uiMockup: true }), t('running', 'D-1', { mode: 'doc' })]), { started: false, left: [] }, 'mockups and documents do not count')

const at = '2026-12-24T10:00:00.000Z'
const s = Date.parse(at) / 1000
eq(followedAll([{ member: 'wind', taskId: 1, at }], 'wind', 1, 0), true, 'raised by its own agent')
eq(followedAll([{ member: 'groot', taskId: 1, at }], 'wind', 1, s - 60), false, "a teammate's task of the same number is not it")
eq(followedAll([{ member: 'wind', taskId: 2, at }], 'wind', 1, s + 60), true, 'ran after it was held')
eq(followedAll([{ member: 'wind', taskId: 1, at }, { member: 'wind', taskId: 2, at }], 'wind', 1, s - 60), false, 'one not seen')
eq(followedAll([], 'wind', 1, s), false, 'an empty batch says nothing')

eq(stopKeys([t('running', '', { repoId: 'sdk' }), t('new', '', { repoId: 'ios' }), t('merged', '', { repoId: 'classic' }), t('running', '', { repoId: 'classic', uiMockup: true })]), ['analysis', 'spec:sdk', 'tdd:sdk', 'spec:ios', 'tdd:ios'], 'only repos with code to do')

const turn = (docScope: string) => [{ id: 1, role: 'agent', state: 'done', createdAt: 1, result: { docChange: 'x', docScope } }]
eq(openDocAsks(turn('global'), {}), [{ id: 1, at: 1, text: 'x', global: true }], 'a change of direction is marked')
eq(openDocAsks(turn('doc'), {}), [{ id: 1, at: 1, text: 'x' }], 'one to write down is not')

console.log(bad ? `${bad}/${n} failed` : `coding code-phase: ${n} ok`)
process.exit(bad ? 1 : 0)
