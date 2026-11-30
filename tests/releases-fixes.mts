/**
 * Fix codes, "each code goes public once", and Lite ↔ MatrixRustSDK links.
 *
 * Run: npx tsx tests/releases-fixes.mts
 */
import {
  type TaskLike,
  fixProgress,
  linkedFixes,
  linkedTasks,
  publishCandidates,
  publishedCodes,
  renderWhatToTest,
  republished,
  suggestedFixLinks,
  suggestedLinks,
} from '@/lib/modules/releases/model'

let n = 0
let bad = 0
const eq = (a: unknown, b: unknown, m: string) => {
  n++
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    bad++
    console.log('FAIL', m, '\n  got: ', JSON.stringify(a), '\n  want:', JSON.stringify(b))
  }
}

const ENVS = ['CTalk Dev', 'Integration', 'Staging', 'Released']
const t = (o: Partial<TaskLike> & { id: number }): TaskLike => ({
  taskId: '', description: '', product: 'Lite', team: 'CTalk', environment: 'Staging', buildStatus: 'đã build',
  refId: null, fixes: [], publishedBuild: '', ...o,
})

const tasks: TaskLike[] = [
  // Feature already public; two fixes later — one built, one still in PR, one public.
  t({ id: 1, taskId: 'VT-2511', buildStatus: 'đã public', publishedBuild: 'Lite 2.3.0 (512)',
      fixes: [{ code: 'VT-2601', status: 'đã public', build: 'Lite 2.3.0 (515)' }, { code: 'VT-2633', status: 'đã build' }, { code: 'VT-2640', status: 'đang PR' }] }),
  // Fresh feature, built.
  t({ id: 2, taskId: 'VT-2700', team: 'Hir' }),
  // Below the app's environment — not in a Staging build yet.
  t({ id: 3, taskId: 'VT-2800', environment: 'CTalk Dev' }),
  // Same code on the SDK board, not linked yet; and a linked pair.
  t({ id: 4, taskId: 'vt-2511 ', product: 'MatrixRustSDK', buildStatus: 'đã public' }),
  t({ id: 5, taskId: 'VT-2900', product: 'MatrixRustSDK', buildStatus: 'đã merge' }),
  t({ id: 6, taskId: 'VT-2900', refId: 5 }),
]

const cands = publishCandidates(tasks, 'Lite', 'Staging', ENVS)
eq(cands.map((c) => `${c.code}/${c.kind}`), ['VT-2633/fix', 'VT-2700/feature', 'VT-2900/feature'], 'only built, unpublished codes at Staging+ are offered')
eq(renderWhatToTest(cands), '- CTalk: VT-2633 (fix VT-2511), VT-2900\n- Hir: VT-2700', 'What to Test groups by team, fixes name their feature')
{
  const two = publishCandidates(
    [
      t({ id: 1, taskId: 'VT-2511', buildStatus: 'đã public', fixes: [{ code: 'VT-2633', status: 'đã build' }, { code: 'VT-2640', status: 'đã build' }] }),
      t({ id: 2, taskId: 'VT-2700' }),
      t({ id: 3, taskId: 'VT-2512', buildStatus: 'đã public', fixes: [{ code: 'VT-2650', status: 'đã build' }] }),
    ],
    'Lite',
    'Staging',
    ENVS,
  )
  eq(renderWhatToTest(two), '- CTalk: VT-2633 | VT-2640 (fix VT-2511), VT-2700, VT-2650 (fix VT-2512)', 'fixes of one feature share an entry')
}

const pub = publishedCodes(tasks, 'Lite')
eq([...pub.entries()], [['VT-2511', 'Lite 2.3.0 (512)'], ['VT-2601', 'Lite 2.3.0 (515)']], 'published codes remember their build')
eq(republished('- CTalk: VT-2601, VT-2633', pub), [{ code: 'VT-2601', build: 'Lite 2.3.0 (515)' }], 'warns about a code already public')
eq(republished('- CTalk: VT-26011', pub), [], 'no false match on a longer code')

eq(linkedTasks(tasks[4], tasks).map((x) => x.id), [6], 'link is visible from the referenced side too')
eq(linkedTasks(tasks[5], tasks).map((x) => x.id), [5], 'and from the referencing side')
eq(suggestedLinks(tasks[0], tasks).map((x) => x.id), [4], 'same code in another product is suggested (case/space-insensitive)')
eq(suggestedLinks(tasks[5], tasks).map((x) => x.id), [], 'already-linked pair is not suggested again')
eq(fixProgress(tasks[0].fixes), '1/3 fix đã public', 'fix progress')

{
  // VT-6296 fixed in the SDK card and rebuilt in the Lite card that builds on it.
  const sdk = t({ id: 205, product: 'MatrixRustSDK', fixes: [{ code: 'VT-6296', status: 'đã public' }] })
  const lite = t({ id: 206, product: 'Lite', refId: 205, fixes: [{ code: 'vt-6296 ', status: 'đã merge' }, { code: 'VT-5990', status: 'đã public' }] })
  const other = t({ id: 207, product: 'Lite', fixes: [{ code: 'VT-6296', status: 'đang PR' }] })
  const all = [sdk, lite, other]
  const ids = (xs: Array<{ task: TaskLike; fix: { code: string } }>) => xs.map((x) => `${x.task.id}:${x.fix.code}`)
  eq(ids(suggestedFixLinks(lite, lite.fixes[0], all)), ['205:VT-6296'], 'same fix code on another product is suggested')
  eq(ids(suggestedFixLinks(lite, lite.fixes[1], all)), [], 'no suggestion without a matching code')
  eq(ids(suggestedFixLinks(sdk, sdk.fixes[0], all)), ['206:vt-6296 ', '207:VT-6296'], 'suggested from the SDK side too')
  const linkedLite = { ...lite, fixes: [{ ...lite.fixes[0], ref: { task: 205, code: 'VT-6296' } }, lite.fixes[1]] }
  const all2 = [sdk, linkedLite, other]
  eq(ids(linkedFixes(linkedLite, linkedLite.fixes[0], all2)), ['205:VT-6296'], 'fix link seen from the side holding it')
  eq(ids(linkedFixes(sdk, sdk.fixes[0], all2)), ['206:vt-6296 '], 'and from the referenced side')
  eq(ids(suggestedFixLinks(linkedLite, linkedLite.fixes[0], all2)), [], 'linked pair is not suggested again')
  eq(ids(suggestedFixLinks(sdk, sdk.fixes[0], all2)), ['207:VT-6296'], 'other unlinked cards still suggested')
  eq(ids(linkedFixes(linkedLite, linkedLite.fixes[1], all2)), [], 'link belongs to that fix only')
}

console.log(bad ? `${bad}/${n} failed` : `releases fixes: ${n} ok`)
process.exit(bad ? 1 : 0)
