/**
 * The document changes an agent suggested that still wait for the user (openDocAsks).
 *
 * Run: npx tsx tests/coding-doc-asks.mts
 */
import { DOC_SKIPPED, openDocAsks } from '@/lib/modules/coding/doc-asks'

let n = 0
let bad = 0
const eq = (a: unknown, b: unknown, m: string) => {
  n++
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    bad++
    console.log('FAIL', m, '\n  got: ', JSON.stringify(a), '\n  want:', JSON.stringify(b))
  }
}
const turn = (id: number, docChange: string, role = 'agent', state = 'done') => ({ id, role, state, createdAt: id * 10, result: { docChange } })
const ids = (...a: Parameters<typeof openDocAsks>) => openDocAsks(...a).map((x) => x.id)
const cr = { id: 'CR-01', base: 'CR-01-x' }

eq(openDocAsks([], {}), [], 'no turns')
eq(openDocAsks([turn(1, ' TDD §6 ')], {}), [{ id: 1, at: 10, text: 'TDD §6' }], 'one waiting')
eq(ids([turn(3, 'c'), turn(1, 'a'), turn(2, '')], {}), [1, 3], 'oldest first, empty ones left out')
eq(ids([turn(1, 'a'), turn(2, 'b'), turn(3, 'c'), turn(4, 'd')], { 'msg:1': cr, 'msg:2': { id: 'HELD', base: 'H1' }, 'msg:3': { id: DOC_SKIPPED, base: '' } }), [4], 'sent, held and skipped are settled')
eq(ids([turn(1, 'a'), turn(2, 'a'), turn(3, 'a')], {}), [3], 'said again: once, the newest')
eq(ids([turn(1, 'a'), turn(2, 'a')], { 'msg:2': cr }), [], 'the older copy does not come back')
eq(ids([turn(1, 'a', 'user'), turn(2, 'b', 'agent', 'running'), turn(3, 'c', 'review')], {}), [], 'only finished agent turns')
eq(ids([{ id: 1, role: 'agent', state: 'done', createdAt: 1, result: null }], {}), [], 'a turn without a result')

console.log(bad ? `${bad}/${n} failed` : `coding doc-asks: ${n} ok`)
process.exit(bad ? 1 : 0)
