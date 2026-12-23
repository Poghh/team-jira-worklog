/**
 * What is still to do on a task's PR review (prLeft): answered threads and points the agent handled are not
 * counted as new work.
 *
 * Run: npx tsx tests/coding-pr-left.mts
 */
import { type ReplyAction, findingAction, prLeft } from '@/lib/modules/coding/pr-left'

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

eq(prLeft([], [], said({})), { answered: 0, drafted: 0, fresh: 0, freshFindings: 0, handledFindings: 0 }, 'nothing open')
eq(prLeft([th(1), th(2)], [pt(7)], said({})), { answered: 0, drafted: 0, fresh: 2, freshFindings: 1, handledFindings: 0 }, 'nobody handled anything')
eq(prLeft([th(1), th(2)], [], said({ 1: 'fixed' })), { answered: 0, drafted: 1, fresh: 1, freshFindings: 0, handledFindings: 0 }, 'handled, answer not sent yet')
eq(prLeft([th(1, true), th(2, true)], [pt(9)], said({ 1: 'fixed', 2: 'wontfix', [-5]: 'fixed' })), { answered: 2, drafted: 0, fresh: 0, freshFindings: 1, handledFindings: 0 }, 'all answered, a new review round')
eq(prLeft([th(1, true)], [], said({})), { answered: 1, drafted: 0, fresh: 0, freshFindings: 0, handledFindings: 0 }, 'answered by hand, no agent reply')
eq(findingAction(pt(5), said({ [-5]: 'wontfix' })), 'wontfix', 'point known by -id')
eq(findingAction(pt(5, 88), said({ 88: 'fixed' })), 'fixed', 'point posted on GitHub known by its comment')
eq(findingAction(pt(5), said({ 5: 'fixed' })), '', 'a comment id is not a point id')

console.log(bad ? `${bad}/${n} failed` : `coding pr-left: ${n} ok`)
process.exit(bad ? 1 : 0)
