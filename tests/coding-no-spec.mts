/**
 * An app that needs no functional description («Không cần mô tả»): the description step waits on the other apps only.
 *
 * Run: npx tsx tests/coding-no-spec.mts
 */
import { stepStatuses, withoutSpecs } from '@/lib/modules/coding/model'
import { parseTeamFile } from '@/lib/modules/coding/team-model'

let n = 0
let bad = 0
const eq = (a: unknown, b: unknown, m: string) => {
  n++
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    bad++
    console.log('FAIL', m, '\n  got: ', JSON.stringify(a), '\n  want:', JSON.stringify(b))
  }
}

type Input = Parameters<typeof stepStatuses>[0]
const doc = (repoId: string, state: string, published: boolean, docKind: 'spec' | 'tdd' = 'spec') => ({ mode: 'doc', state, repoId, published, docKind }) as Input['tasks'][number]
const spec = (tasks: Input['tasks'], noSpec: string[] = []) => stepStatuses({ kind: 'feature', status: 'active', refs: 1, steps: {}, repos: ['lite', 'classic', 'sdk'], appRepos: ['lite', 'classic'], tasks, noSpec }).spec

eq(spec([doc('lite', 'ready', true), doc('classic', 'stopped', false)]) === 'done', false, 'both needed: the unwritten one holds the step')
eq(spec([doc('lite', 'ready', true), doc('classic', 'stopped', false)], ['classic']), 'done', 'left out: the step is done')
eq(spec([doc('lite', 'ready', true), doc('classic', 'question', false)], ['classic']), 'done', 'its open question holds nothing')
eq(spec([doc('lite', 'question', false)], ['classic']), 'waiting', 'the other app still has to be done')
eq(spec([], ['lite', 'classic']), 'skipped', 'no app needs one: the step is skipped')

const tasks = [doc('classic', 'ready', false), doc('classic', 'ready', false, 'tdd'), doc('lite', 'ready', false)]
eq(withoutSpecs(tasks, ['classic']), [tasks[1], tasks[2]], 'only that app\'s description is left out, its TDD stays')
eq(withoutSpecs(tasks, []), tasks, 'nothing left out')

const mark = { 'iOS Classic': { reason: '', at: '2026-12-23T00:00:00Z', by: 'wind' } }
const file = { version: 1, member: 'wind', feature: 'VT-1', kind: 'feature', title: 't', updatedAt: '2026-12-23T00:00:00Z', repos: [], tasks: [], noSpec: mark }
eq(parseTeamFile(JSON.stringify(file))?.noSpec, mark, 'shared through the team file')

console.log(bad ? `${bad}/${n} failed` : `coding no-spec: ${n} ok`)
process.exit(bad ? 1 : 0)
