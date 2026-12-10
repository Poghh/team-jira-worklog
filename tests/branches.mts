/**
 * Rules of the branches board that can be checked without a network.
 *
 * Run: npx tsx tests/branches.mts
 *
 * Kept in the repo rather than a scratch directory because every one of these
 * pins a decision that was got wrong at least once — which column an open pull
 * request belongs to, whether a build number is UTC, what happens to a card
 * whose key its branch does not name. Losing them means re-learning by hand.
 */
import { logDatePastDue, statusRank, statusTone } from '@/lib/jira/types'
import {
  branchName,
  branchSlug,
  branchSuggestions,
  guessTeam,
  kindOfType,
  resolveBranchName,
  syncAdvice,
  type SyncInput,
} from '@/lib/modules/branches/git-rules'
import {
  type ChecklistContext,
  type PrFacts,
  branchNameOk,
  branchNameProblem,
  buildChecklist,
  commitProblem,
  defaultBase,
  envHead,
  expectedLabel,
  labelAdvice,
  resolvePlan,
  originOfResolve,
  isUncountedFile,
  routeOf,
  sdkVersionFromProjectYml,
  sdkVersionMatches,
  titlePattern,
  usesSquash,
} from '@/lib/modules/pr/checklist'
import { changesFromCommits, cleanSummary, commitHeadline, suggestPrBody, suggestPrTitle, suggestSquashMessage } from '@/lib/modules/pr/suggest'
import {
  nextEnvToRequest,
  DEFAULT_STAGES,
  envSteps,
  hostOf,
  jiraLinkFor,
  jiraLookups,
  jiraRefFromUrl,
  noteProgress,
  baseFreshness,
  branchesToDelete,
  cardLadder,
  cleanupStep,
  type StageConfig,
  type StagePair,
  cleanStages,
  parseStages,
  branchSegments,
  envBranchNames,
  inboundPrs,
  ownersByBranch,
  kindMatches,
  stageRule,
  orderSides,
  parseIssueKeys,
  parseJiraUrls,
  parseNotes,
  serializeJiraUrls,
  serializeNotes,
  builtButNotTested,
  sortByStatus,
  stageDrift,
  withLocalState,
  mergedChildren,
  parseChildBuilds,
  parseMergedChildren,
  serializeChildBuilds,
  serializeMergedChildren,
} from '@/lib/modules/branches/model'
import {
  toGroups,
  fromGroups,
  groupName,
  groupExpects,
  renameGroup,
  setGroupBranch,
  setGroupExpects,
  newGroup,
  groupProblem,
  retagGroup,
} from '@/lib/modules/branches/stage-groups'
import {
  buildCarries,
  cardsInBuild,
  frTokens,
  workName,
  joinBuilds,
  newBuilds,
  parseBuildNumber,
  parseSeenBuilds,
  mergeCardBuild,
  newestCardBuild,
  parseCardBuilds,
  serializeCardBuilds,
  resolveStamp,
  serializeSeenBuilds,
} from '@/lib/modules/branches/build-model'
import {
  prBaseBranches,
  cardSide,
  extractIssueKey,
  extractIssueKeys,
  isRevertBranch,
  mineBy,
  parseEnvState,
  parseGitHubLink,
  asPullRequest,
  cardStage,
  reachedTrunk,
  settleSides,
  cardIsEmpty,
  dropCards,
  isRenamedCard,
  keysAfterRename,
  pushHeadsToCheck,
  pushedBranches,
  mergeCardPrs,
  parseCardSides,
  primarySide,
  serializeCardSides,
  parsePrRef,
  parseCardPrs,
  pickPr,
  prsForCard,
  serializeCardPrs,
  prStateTag,
  shortRepo,
  advanceStage,
  stageFor,
  envLadder,
  envFurthest,
  dedupePlanRows,
} from '@/lib/modules/branches/github-model'

let n = 0
let bad = 0
const eq = (a: unknown, b: unknown, m: string) => {
  n++
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    bad++
    console.log('FAIL', m, '\n  got:', JSON.stringify(a), '\n  want:', JSON.stringify(b))
  }
}
const ts = (s: string) => Math.floor(new Date(s).getTime() / 1000)

/* ── pipeline shape ─────────────────────────────────────────────────────── */
const S = DEFAULT_STAGES
eq(S.length, 16, 'cột resolve, năm cột đầu (có hotfix), chín cột môi trường, và cột cuối')
eq(S[S.length - 1].name, 'done', 'the terminal column is last')
eq(cleanupStep(S)?.name, 'done', 'the terminal column is found by reach, not by name')
eq(cleanupStep(S.slice(0, -1)), null, 'a pipeline without one has no terminal column')
eq(envSteps(S).map((s) => s.branch), ['ctalk/develop', 'develop', 'staging'], 'three environments')
eq(envSteps(S).map((s) => s.name), ['develop', 'integration', 'staging'],
   'ladder uses the environment name, not the "đã merge" column name')
eq(S.find((s) => s.name === 'đã merge develop')?.expects, 'prog',
   'merging into the team env does not demand a test status')
eq(S.filter((s) => s.reach === 'built').map((s) => s.branch),
   ['ctalk/develop', 'develop', 'staging'], 'one build column per environment')
eq(S.filter((s) => s.reach === 'built').every((s) => s.expects !== 'prog'), true,
   'a build column expects a testable status — that is what the column is for')

/** Khai cặp cho cột "PR đang mở" — mặc định nó chưa nhận cặp nào. */
const pairsOn = (list: StageConfig[], pairs: StagePair[]) =>
  list.map((x) => (x.phase === 'open' ? { ...x, pairs } : x))

/* ── mỗi cột tự nói ra luật của nó ──────────────────────────────────────── */
const ruleOf = (n: string) => stageRule(S.find((s) => s.name === n)!)
eq(ruleOf('task'), 'nhánh task chưa mở PR — hoặc PR còn draft, hoặc đã đóng', 'cột không nhánh, chưa có PR')
eq(ruleOf('review'), 'PR đang mở', 'cột không nhánh, PR đang mở')
eq(ruleOf('develop'), 'có PR đang mở nhắm vào ctalk/develop', 'chờ merge = PR mở nhắm đúng nhánh này')
eq(ruleOf('đã merge develop'), 'code đã nằm trong ctalk/develop', 'đã merge hỏi repo, không hỏi PR')
eq(ruleOf('đã build develop'), 'đã có bản build của ctalk/develop mang code này', 'đã build hỏi bản build')
eq(ruleOf('done'), 'code của mọi nhánh đã có trong master', 'cột cuối')
// Điều kiện PR chồng thêm thì câu phải nói ra cả hai vế.
eq(stageRule({ name: 'x', expects: '', branch: 'staging', phase: 'open', reach: 'merged', kind: '', pairs: [] }),
   'code đã nằm trong staging, và PR đang mở', 'hai điều kiện thì nói cả hai')

/* ── cột điểm bắt đầu, tách theo loại nhánh ─────────────────────────────── */
/* Ô loại nhánh nhận danh sách: một cột `review` phục vụ nhiều cặp cùng đích —
   `task → feature` và `bugfix → feature` là cùng một bước việc, nên chúng phải
   là MỘT cột chứ không phải hai cột trùng tên. */
eq(kindMatches('ctalk/task/VT-1', 'task, bugfix'), true, 'danh sách: khớp phần tử đầu')
eq(kindMatches('ctalk/bugfix/VT-2', 'task, bugfix'), true, 'danh sách: khớp phần tử sau')
eq(kindMatches('ctalk/feature/VT-3', 'task, bugfix'), false, 'danh sách: không khớp thì vẫn không khớp')
eq(kindMatches('ctalk/task/VT-1', 'task'), true, 'một loại vẫn viết như cũ')
eq(kindMatches('ctalk/task/VT-1', ' , , '), true, 'danh sách rỗng = không kén')

//
// Đếm trên 220 nhánh thật của hai repo: 123 `feature`, 44 `bugfix`, 31 `task`,
// rồi `release`/`hotfix`/`chore` và 6 nhánh không có `/` nào.
eq(ruleOf('feature'), 'nhánh feature chưa mở PR — hoặc PR còn draft, hoặc đã đóng',
   'cột kén loại nói ra loại nó kén')
// Thứ tự cột là thứ tự **tiến triển**, nên nó là một khẳng định chứ không phải
// trang trí — và `review` phải đứng sau cả bốn cột theo loại nhánh.
//
// Bản cũ xếp `… bugfix, review, feature`, và hậu quả đo được: một nhánh
// feature mở PR tính ra đích `review` mà `advanceStage` coi là lùi nên chặn
// lại — card đứng yên ở `feature` mãi mãi. `bugfix` và `task` thì vào được,
// nên lỗi chỉ rơi vào một loại nhánh và không ai thấy.
eq(S.slice(0, 6).map((x) => x.name), ['resolve', 'task', 'bugfix', 'hotfix', 'feature', 'review'],
   'resolve đứng đầu, các cột theo loại nhánh, rồi review sau cùng')
{
  const names = S.map((x) => x.name)
  const openPr = { number: 1, url: '', state: 'OPEN', isDraft: false, baseRefName: 'ctalk/feature/khác' }

  /* Cột "PR đang mở" là một **cặp**. Chưa khai vế đích thì nó im — không vơ
     hết như bản cũ, vốn chỉ hỏi "có PR đang mở" và chạy đúng do may. */
  eq(S.find((x) => x.phase === 'open')?.pairs.map((p) => `${p.from}>${p.into}`),
     ['task>feature', 'task>bugfix', 'task>hotfix', 'task>task', 'bugfix>feature'],
     'mặc định: mọi PR task con → nhánh cha (mục 1), cộng bugfix → feature')
  eq(stageFor({}, openPr, pairsOn(S, []), [openPr], [], 'ctalk/bugfix/VT-1') === 'review', false,
     'cột review chưa khai đích thì không nhận nhánh nào')

  /* Khai cặp rồi thì nhận, và cả ba loại nhánh đều đi tới được — `review` phải
     đứng sau các cột theo loại, nếu không luật chỉ-tiến chặn nhánh feature. */
  const P = pairsOn(S, [{ from: '', into: 'feature' }])
  for (const [branch, from] of [
    ['ctalk/bugfix/VT-1', 'bugfix'],
    ['ctalk/feature/VT-2', 'feature'],
    ['ctalk/task/VT-3', 'task'],
  ] as const) {
    eq(stageFor({}, openPr, P, [openPr], [], branch), 'review',
       `${branch} mở PR vào nhánh feature thì đích là review`)
    eq(advanceStage(from, 'review', names, P), 'review',
       `và card ở "${from}" đi tới được — không bị luật chỉ-tiến chặn`)
  }

  /* Vế nguồn khai thì siết thêm: chỉ nhánh đúng loại ấy mới vào. */
  const Q = pairsOn(S, [{ from: 'bugfix', into: 'feature' }])
  eq(stageFor({}, openPr, Q, [openPr], [], 'ctalk/bugfix/VT-1'), 'review',
     'khai cả hai vế thì nhánh bugfix vào feature vẫn đúng cặp')
  eq(stageFor({}, openPr, Q, [openPr], [], 'ctalk/task/VT-3') === 'review', false,
     'nhưng nhánh task thì không, vì cặp đã khai nguồn là bugfix')

  /* PR nhắm vào môi trường không phải chuyện của cột này — vòng môi trường
     ở trên đã giành trước. */
  const toEnv = { ...openPr, baseRefName: 'ctalk/develop' }
  eq(stageFor({}, toEnv, P, [toEnv], [], 'ctalk/bugfix/VT-1'), 'develop',
     'PR nhắm thẳng vào môi trường thuộc về cột môi trường, không phải review')

  /* Nhiều cặp là MỘT cột, không phải nhiều cột trùng tên: `task → feature` và
     `bugfix → feature` cùng là một bước việc, user chỉ thấy một cột review. */
  const R = pairsOn(S, [
    { from: 'task', into: 'feature' },
    { from: 'bugfix', into: 'feature' },
  ])
  eq(stageFor({}, openPr, R, [openPr], [], 'ctalk/task/VT-3'), 'review', 'cặp thứ nhất khớp')
  eq(stageFor({}, openPr, R, [openPr], [], 'ctalk/bugfix/VT-1'), 'review', 'cặp thứ hai cũng khớp')
  eq(stageFor({}, openPr, R, [openPr], [], 'ctalk/hotfix/VT-9') === 'review', false,
     'loại không nằm trong cặp nào thì cột im, dù PR vẫn đang mở vào feature')

  /* Cặp kén cả hai vế thắng cặp chỉ kén đích, dù khai sau. */
  const T = S.map((x) =>
    x.name === 'review'
      ? { ...x, pairs: [{ from: '', into: 'feature' }] }
      : x.phase === 'open'
        ? x
        : x,
  ).concat([{ ...S.find((x) => x.name === 'review')!, name: 'review gấp',
              pairs: [{ from: 'hotfix', into: 'feature' }] }])
  eq(stageFor({}, openPr, T, [openPr], [], 'ctalk/hotfix/VT-9'), 'review gấp',
     'khai càng cụ thể càng ưu tiên, kể cả khi cột chung đứng trước')
  eq(stageFor({}, openPr, T, [openPr], [], 'ctalk/task/VT-3'), 'review',
     'loại không ai kén riêng thì về cột chung')
}

/* ── môi trường xa nhất, cho dãy rút gọn trên task board ────────────────── */
{
  /* Truyền cả danh sách cột: `envLadder` tự gọi `envSteps`, và chính nó lấy
     tên môi trường từ cột "chờ PR" — lọc sẵn thì mất tên, ra "đã merge X". */
  const at = (o: Record<string, unknown>) => envFurthest(envLadder(o as never, DEFAULT_STAGES))

  eq(at({})?.env.name, undefined, 'chưa đo gì thì không có môi trường nào')
  eq(at({ 'ctalk/develop': { ahead: 3 }, develop: { ahead: 9 }, staging: { ahead: 9 } })?.env.name,
     undefined, 'còn behind cả ba thì chưa lên môi trường nào — dãy phải im')
  eq(at({ 'ctalk/develop': { ahead: 0 }, develop: { ahead: 4 }, staging: { ahead: 4 } })?.env.name,
     'develop', 'mới tới bậc đầu')
  eq(at({ 'ctalk/develop': { ahead: 0 }, develop: { ahead: 0 }, staging: { ahead: 7 } })?.env.name,
     'integration', 'lấy bậc CAO nhất đã tới, không phải bậc đầu')
  eq(at({ 'ctalk/develop': { ahead: 0 }, develop: { ahead: 0 }, staging: { ahead: 0 } })?.env.name,
     'staging', 'tới hết thì là bậc cuối')

  /* Vào bằng đường khác vẫn là đã tới — nội dung nằm ở đó rồi. */
  eq(at({ 'ctalk/develop': { ahead: 0 }, develop: { ahead: 5, landed: true }, staging: { ahead: 5 } })
       ?.env.name, 'integration', 'landed cũng tính là đã tới')
  eq(at({ 'ctalk/develop': { ahead: 0 }, develop: { ahead: 5, landed: true }, staging: { ahead: 5 } })
       ?.kind, 'landed', 'và giữ nguyên kiểu để vẽ đúng dấu ✓~')

  /* Repo không có nhánh môi trường ấy thì là chưa đo, không phải đã tới. */
  eq(at({ 'ctalk/develop': { ahead: null }, develop: { ahead: null }, staging: { ahead: null } })?.env.name,
     undefined, 'absent không phải là đã tới')
}

/* ── cột gom thành nhóm người dùng thật sự khai ─────────────────────────── */
/* Engine đọc cột phẳng; người dùng nghĩ "ba môi trường, bốn loại nhánh, một
   bước review". Dịch sai chiều nào cũng là mất cấu hình, nên kiểm cả hai. */
{
  const G = toGroups(DEFAULT_STAGES)
  eq(G.map((g) => g.tag), ['kind', 'kind', 'kind', 'kind', 'kind', 'review', 'env', 'env', 'env', 'end'],
     'mặc định 16 cột gom thành 10 nhóm')
  eq(G.map((g) => g.cols.length), [1, 1, 1, 1, 1, 1, 3, 3, 3, 1], 'môi trường là ba cột, còn lại một')
  eq(G.map(groupName), ['resolve', 'task', 'bugfix', 'hotfix', 'feature', 'review', 'develop', 'integration', 'staging', 'done'],
     'tên nhóm môi trường là tên cột "chờ PR", không phải "đã merge X"')
  eq(fromGroups(G), DEFAULT_STAGES, 'gom rồi trải lại ra đúng danh sách cũ')

  /* Ngưỡng của môi trường là ngưỡng cột "đã build" — hai cột trước hỏi ngưỡng
     test thì mọi card đều lệch, và `migrate` vốn đã sửa ngược lại kiểu ấy. */
  const dev = G[6]
  eq(groupExpects(dev), 'test', 'ngưỡng môi trường đọc từ cột "đã build"')
  eq(setGroupExpects(dev, 'done').cols.map((s) => s.expects), ['prog', 'prog', 'done'],
     'đặt ngưỡng chỉ chạm cột cuối')

  /* Đổi tên môi trường phải kéo cả ba cột về đúng khuôn, nếu không
     `addBuildColumns` mọc thêm một cột build nữa bên cạnh. */
  eq(renameGroup(dev, 'dev2').cols.map((s) => s.name), ['dev2', 'đã merge dev2', 'đã build dev2'],
     'đổi tên môi trường đặt lại cả ba cột đúng khuôn')
  eq(renameGroup(G[0], 'xyz').cols.map((s) => s.name), ['xyz'], 'nhóm một cột thì chỉ đổi cột ấy')
  eq(envSteps(fromGroups([...G.slice(0, 5), renameGroup(dev, 'dev2'), ...G.slice(6)])).map((e) => e.name),
     ['dev2', 'integration', 'staging'], 'và đường ống vẫn nhận ra nó là một môi trường')

  eq(setGroupBranch(dev, 'x').cols.map((s) => s.branch), ['x', 'x', 'x'],
     'đổi nhánh thì cả ba cột cùng trỏ một chỗ — lệch một cột là tan nhóm')

  /* Cột lệch khuôn không bị nuốt: nó thành nhóm `raw` một cột, vẫn hiện ra. */
  const odd = toGroups([
    { name: 'lẻ', expects: '', branch: 'staging', phase: '', reach: 'built', kind: '', pairs: [] },
  ])
  eq(odd.map((g) => g.tag), ['raw'], 'cột gắn nhánh mà không đủ bộ ba thì là cột lẻ')
  eq(toGroups([]).length, 0, 'danh sách rỗng gom ra rỗng')

  /* Nhóm mới không được đoán tên: tên cột là thứ card bám vào. */
  eq(newGroup('env').cols.map((s) => s.reach), ['queued', 'merged', 'built'], 'môi trường mới đủ ba bước')
  eq(newGroup('review').cols[0].pairs, [], 'cột review mới chưa nhận nhánh nào')
  eq(groupName(newGroup('kind')), '', 'nhóm mới để trống tên')

  /* Môi trường thiếu nhánh là cái bẫy: `cleanStages` ép cột không nhánh về
     `queued`, nên ba cột mất hai bước merge/build và lần mở sau hiện ra thành
     ba dòng rác. Phải chặn lúc lưu, không sửa giùm. */
  eq(groupProblem(newGroup('env')), 'chưa đặt tên', 'nhóm mới chưa đặt tên thì chưa lưu được')
  eq(groupProblem(renameGroup(newGroup('env'), 'qa')), 'chưa chọn nhánh', 'môi trường phải có nhánh')
  eq(groupProblem(setGroupBranch(renameGroup(newGroup('env'), 'qa'), 'qa')), '', 'khai đủ thì lưu được')
  eq(groupProblem(renameGroup(newGroup('review'), 'review')), '',
     'cột review chưa có rule KHÔNG phải lỗi — đó là trạng thái chưa khai có chủ ý')
  eq(G.map(groupProblem).filter(Boolean), [], 'cấu hình mặc định không vướng gì')

  /* Và nếu lỡ lưu được thật thì đúng là hỏng như trên — nên mới phải chặn. */
  eq(toGroups(cleanStages(fromGroups([renameGroup(newGroup('env'), 'qa')]))).map((x) => x.tag),
     ['kind', 'kind', 'kind'], 'môi trường thiếu nhánh mà lưu thì vỡ thành ba dòng rác')

  /* Đổi loại ngay trong dòng: giữ tên, giữ nhánh khi còn nghĩa, dựng lại
     phần còn lại — sót một trường cũ là dòng thành cột lẻ ở lần mở sau. */
  eq(retagGroup(dev, 'end').cols.map((s) => [s.name, s.branch, s.reach]),
     [['develop', 'ctalk/develop', 'gone']], 'môi trường → kết thúc: giữ tên và nhánh, còn một cột')
  eq(retagGroup(dev, 'review').cols.map((s) => [s.name, s.branch, s.phase, s.reach]),
     [['develop', '', 'open', 'queued']], 'môi trường → review: bỏ nhánh, không sót reach cũ')
  eq(retagGroup(G[1], 'env').cols.map((s) => s.name), ['task', 'đã merge task', 'đã build task'],
     'loại nhánh → môi trường: nở ra ba cột đúng khuôn')
  eq(retagGroup(G[1], 'kind'), G[1], 'đổi về chính loại đang có thì không đụng gì')
  /* Đổi loại rồi lưu rồi đọc lại phải ra đúng loại ấy — với hai loại cần
     nhánh thì chỉ đúng khi đã chọn nhánh, mà `groupProblem` vốn đã chặn lưu
     khi chưa chọn. */
  for (const tag of ['kind', 'review', 'env', 'end'] as const) {
    let g = retagGroup(G[1], tag)
    if (tag === 'env' || tag === 'end') g = setGroupBranch(g, 'qa')
    eq(groupProblem(g), '', `đổi sang ${tag} rồi khai đủ thì lưu được`)
    eq(toGroups(cleanStages(fromGroups([g])))[0].tag, tag,
       `đổi sang ${tag}, lưu rồi đọc lại vẫn đúng loại ấy`)
  }
}

/* ── đọc/ghi ô JSON của bảng cột ────────────────────────────────────────── */
/* Hình dạng cũ chỉ khai được MỘT cặp, viết thành hai trường `kind`+`intoKind`.
   Bảng của người đã khai cặp ấy phải chạy y nguyên sau khi đổi sang danh sách. */
{
  const legacy = parseStages(JSON.stringify([
    { name: 'review', expects: '', branch: '', phase: 'open', reach: 'queued',
      kind: 'bugfix', intoKind: 'feature' },
  ]))
  eq(legacy[0]?.pairs, [{ from: 'bugfix', into: 'feature' }], 'một cặp cũ đọc lên thành danh sách một phần tử')

  eq(parseStages(JSON.stringify([
    { name: 'review', phase: 'open', reach: 'queued', kind: 'bugfix' },
  ]))[0]?.pairs, [], 'cũ mà chưa khai đích thì vẫn là chưa khai cặp nào')

  const both = parseStages(JSON.stringify([
    { name: 'review', phase: 'open', reach: 'queued', kind: 'bugfix', intoKind: 'feature',
      pairs: [{ from: 'task', into: 'feature' }] },
  ]))
  eq(both[0]?.pairs, [{ from: 'task', into: 'feature' }], 'có danh sách rồi thì hai trường cũ hết quyền')

  eq(parseStages(JSON.stringify([
    { name: 'review', phase: 'open', reach: 'queued',
      pairs: [{ from: ' task ', into: ' feature ' }, { from: 'x', into: '  ' }, 'rác'] },
  ]))[0]?.pairs, [{ from: 'task', into: 'feature' }],
     'cắt khoảng trắng, bỏ cặp thiếu đích và phần tử không phải object')
}

/* Ghi lại thì mỗi trường phải được gọi tên, nếu không nó mất lúc lưu. */
{
  const review: StageConfig = { name: 'review', expects: '', branch: '', phase: 'open',
    reach: 'queued', kind: '', pairs: [{ from: ' task ', into: 'feature' }, { from: 'x', into: '' }] }
  eq(cleanStages([review])[0]?.pairs, [{ from: 'task', into: 'feature' }],
     'lưu cột review thì giữ cặp, cắt khoảng trắng, bỏ cặp thiếu đích')
  eq(cleanStages([review])[0]?.name, 'review', 'và cột vẫn còn đó')

  eq(cleanStages([{ ...review, branch: 'staging', phase: '' }])[0]?.pairs, [],
     'cột môi trường thì cặp là cấu hình chết, xoá thẳng')
  eq(cleanStages([{ ...review, phase: 'nopr' }])[0]?.pairs, [],
     'cột "chưa mở PR" cũng vậy — nó kén bằng loại nhánh, không bằng cặp')

  /* Cột `resolve` mặc định là `phase: ""` mà vẫn kén loại nhánh. Bản cũ chỉ
     giữ `kind` khi `phase === "nopr"`, nên bấm Lưu một lần là mọi nhánh
     resolve nhảy sang cột task. */
  eq(cleanStages(DEFAULT_STAGES).filter((x) => x.kind).map((x) => x.kind),
     ['resolve', 'task', 'bugfix', 'hotfix', 'feature'], 'lưu rồi vẫn còn đủ năm cột kén loại')
  eq(stageFor({}, null, cleanStages(DEFAULT_STAGES), [], [], 'ctalk/resolve/VT-1'), 'resolve',
     'và nhánh resolve vẫn về đúng cột resolve sau khi lưu')

  /* Lưu rồi đọc lại phải ra đúng cái đã lưu, nếu không mỗi lần mở settings là
     một lần bào mòn cấu hình. */
  eq(parseStages(JSON.stringify(cleanStages(DEFAULT_STAGES))), cleanStages(DEFAULT_STAGES),
     'mặc định đi qua lưu-rồi-đọc không đổi')
}
eq(S.filter((x) => x.kind).map((x) => x.kind), ['resolve', 'task', 'bugfix', 'hotfix', 'feature'],
   'năm cột kén loại, resolve trước')
// Cột resolve không kén PR — nhánh ở lại đó suốt đời.
eq(S.find((x) => x.kind === 'resolve')?.phase, '', 'cột resolve không đặt điều kiện PR')
eq(stageRule(S.find((x) => x.kind === 'resolve')!), 'nhánh resolve — ở lại đây bất kể PR tới đâu',
   'và nói ra điều đó')
{
  /* Cấu hình lưu bằng form có thể mang `phase: "nopr"` cho cột resolve — thế
     thì nhánh resolve rời cột ngay khi mở PR. Đọc lên là ép về "dính". */
  const saved = S.map((x) => (x.kind === 'resolve' ? { ...x, phase: 'nopr' as const } : x))
  const read = parseStages(JSON.stringify(saved))
  eq(read.find((x) => x.kind === 'resolve')?.phase, '', 'cột resolve đọc lên luôn "dính"')
  const pr = { number: 1962, url: '', state: 'OPEN', isDraft: false, baseRefName: 'ctalk/develop' }
  eq(stageFor({}, pr, read, [pr], [], 'ctalk/resolve/VT-4551_ctalk-develop'), 'resolve',
     'nhánh resolve có PR vào ctalk/develop vẫn ở cột resolve')
  eq(advanceStage('develop', 'resolve', read.map((x) => x.name), read), 'resolve',
     'card resolve đã lỡ nằm ở develop được kéo về cột resolve — cột dính không phải bậc tiến')
  eq(advanceStage('đã merge develop', 'task', read.map((x) => x.name), read), '',
     'luật chỉ-tiến vẫn giữ với cột thường')
}

eq(kindMatches('ctalk/feature/VT-2583_FR-4', 'feature'), true, 'đoạn giữa khớp')
eq(kindMatches('feature/VT-1', 'feature'), true, 'không có tiền tố team vẫn khớp')
eq(kindMatches('ctalk/FEATURE/VT-1', 'feature'), true, 'không phân biệt hoa thường')
// Khớp theo **từ**, không phải chuỗi con.
eq(kindMatches('ctalk/task/features_list', 'feature'), false,
   '`features` không phải `feature` — vẫn là từ, không phải chuỗi con')
eq(kindMatches('ctalk/task/resolve_conflict', 'resolve'), true, 'resolve ở đầu đoạn cuối')
eq(kindMatches('hir/feature/vtl-686-ctalk-develop-resolve', 'resolve'), true, 'resolve ở cuối')
eq(kindMatches('hir/feature/vtl-538-media-management-resolve-conflict', 'resolve'), true, 'resolve ở giữa')
// Một nhánh khớp nhiều cột là chuyện có thật; thứ tự cột phân xử, cột trước thắng.
eq(kindMatches('ctalk/bugfix/resolve_feature_flag', 'feature'), true, 'khớp cả feature…')
eq(kindMatches('ctalk/bugfix/resolve_feature_flag', 'resolve'), true, '…lẫn resolve')
eq(kindMatches('ctalk/bugfix/VT-451', 'feature'), false, 'bugfix không phải feature')
eq(kindMatches('ctalk/task/abc', ''), true, 'cột không kén nhận tất cả')
eq(branchSegments('ctalk/feature/VT-1'), ['ctalk', 'feature', 'vt-1'], 'tách đúng các đoạn')

/* ── which column a branch belongs in ───────────────────────────────────── */
const open = (base: string, num = 1) => ({ number: num, url: '', state: 'OPEN', isDraft: false, baseRefName: base })
const merged = { number: 2, url: '', state: 'MERGED', isDraft: false, baseRefName: 'ctalk/develop' }
const none = {} as Record<string, { ahead: number | null; landed?: boolean }>

eq(stageFor(none, null, S, []), 'task', 'no PR -> cột đầu')

// Chưa mở PR là lúc duy nhất cái tên quyết định chỗ đứng.
eq(stageFor(none, null, S, [], [], 'ctalk/feature/VT-2583'), 'feature', 'nhánh feature -> cột feature')
eq(stageFor(none, null, S, [], [], 'ctalk/bugfix/VT-451'), 'bugfix', 'nhánh bugfix -> cột bugfix')
eq(stageFor(none, null, S, [], [], 'ctalk/task/abc'), 'task', 'nhánh task -> cột task')
eq(stageFor(none, null, S, [], [], 'ctalk/hotfix/VT-301'), 'hotfix', 'nhánh hotfix -> cột hotfix (mục 1)')
// Không còn cột không kén nào: `release`, `chore` và nhánh không có `/` rơi
// về cột đầu tiên — `task`. 17/220 nhánh thật rơi vào diện này.
eq(stageFor(none, null, S, [], [], 'ctalk/release/2026.09'), 'task',
   'loại không có cột riêng rơi về cột đầu')
eq(stageFor(none, null, S, [], [], 'linh-tinh'), 'task', 'nhánh không theo quy ước cũng vậy')
eq(stageFor(none, null, S, []), 'task', 'không biết tên nhánh thì về cột đầu')
// Mở PR rồi thì PR quyết định, không phải cái tên — nếu không thì nhánh feature
// sẽ kẹt ở cột feature suốt đời. Cần một cấu hình **đã khai cặp**: cột "PR
// đang mở" chưa khai đích thì im, theo luật cặp.
const SP = pairsOn(S, [{ from: '', into: 'feature' }])
eq(stageFor(none, open('ctalk/feature/x'), SP, [open('ctalk/feature/x')], [], 'ctalk/feature/VT-2583'),
   'review', 'mở PR rồi thì cái tên hết quyền')
eq(stageFor(none, open('ctalk/develop'), S, [open('ctalk/develop')], [], 'ctalk/feature/VT-1'), 'develop',
   'PR nhắm môi trường thì vào môi trường')
// Bảng chưa khai loại nào phải chạy y như trước.
{
  const plain = S.map((x) => ({ ...x, kind: '' }))
  eq(stageFor(none, null, plain, [], [], 'ctalk/feature/VT-1'), 'task',
     'bỏ hết cột kén thì mọi nhánh về cột đầu, đúng hành vi cũ')
}

// Đã merge mà chưa thấy ở môi trường nào -> cột PR đang mở, không phải cột
// pre cuối cùng. Với thứ tự này cột pre cuối là `feature`, và một PR đã merge
// rơi vào cột của nhánh chưa mở PR thì đọc không ra gì.
eq(stageFor(none, merged, S, [merged]), 'đã merge develop',
   'merged vào môi trường thì vào môi trường')
{
  const nowhere = { number: 9, url: '', state: 'MERGED', isDraft: false, baseRefName: 'ctalk/feature/x' }
  eq(stageFor(none, nowhere, SP, [nowhere]), 'review',
     'merged vào một nhánh không phải môi trường -> review, không phải feature')
}

// Không có base thì không biết nhắm vào loại nào, nên cặp không khớp — cột im.
eq(stageFor(none, open(''), SP, [open('')]) === 'review', false,
   'PR không có base thì không khớp cặp nào')
// A bugfix is reviewed and merged straight into ctalk/develop, so a request
// aimed at an environment belongs to that environment, reviewed or not.
eq(stageFor(none, open('ctalk/develop'), S, [open('ctalk/develop')]), 'develop',
   'PR mở thẳng vào ctalk/develop -> develop')
// A task branch goes into a feature branch first; that is what review is for.
eq(stageFor(none, open('ctalk/feature/big'), SP, [open('ctalk/feature/big')]), 'review',
   'PR mở vào nhánh feature -> review')
eq(stageFor({ 'ctalk/develop': { ahead: 0 } }, merged, S, [merged]), 'đã merge develop', 'contained -> đã merge develop')
eq(stageFor({ 'ctalk/develop': { ahead: 3, landed: true } }, merged, S, [merged]), 'đã merge develop',
   'landed by patch, not by SHA -> still đã merge develop')
eq(stageFor({ 'ctalk/develop': { ahead: 0 } }, open('develop'), S, [open('develop')]), 'integration',
   'queued for a later environment beats being merged into an earlier one')
eq(stageFor({ 'ctalk/develop': { ahead: 0 }, develop: { ahead: 0 }, staging: { ahead: 0 } }, merged, S, [merged]),
   'đã merge staging', 'in every environment -> the last one')
const draft = { number: 3, url: '', state: 'OPEN', isDraft: true, baseRefName: 'ctalk/develop' }
eq(stageFor(none, draft, S, [draft]), 'task', 'a draft is not queued')
const closed = { number: 4, url: '', state: 'CLOSED', isDraft: false, baseRefName: 'develop' }
eq(stageFor(none, closed, S, [closed]), 'task', 'a closed PR is not queued')
// A request merged into an environment is evidence the work is there, even
// when containment says otherwise — the branch grew two more commits after the
// merge, or the work went in through a resolve branch with rewritten SHAs.
const mergedInt = { number: 1470, url: '', state: 'MERGED', isDraft: false, baseRefName: 'develop' }
eq(stageFor({ develop: { ahead: 2 } }, mergedInt, S, [merged, mergedInt]), 'đã merge integration',
   'a merged request into develop reaches integration, ahead-count notwithstanding')
eq(stageFor(none, merged, S, [merged]), 'đã merge develop',
   'and into ctalk/develop reaches develop with nothing measured at all')
// An abandoned branch is zero commits ahead of everything for ever. That is
// not the work arriving — it is there being no work.
const inAll = { 'ctalk/develop': { ahead: 0 }, develop: { ahead: 0 }, staging: { ahead: 0 } }
eq(stageFor(inAll, closed, S, [closed]), 'task',
   'a closed request contained everywhere is an empty branch, not a shipped one')
eq(stageFor(inAll, merged, S, [merged]), 'đã merge staging',
   'the same containment does count once something of the branch merged')
eq(stageFor(inAll, open('ctalk/develop'), S, [open('ctalk/develop')]), 'develop',
   'a fresh branch with nothing merged yet is queued, not already in staging')

/* ── the build columns ──────────────────────────────────────────────────── */
const inDev = { 'ctalk/develop': { ahead: 0 } }
const inInt = { 'ctalk/develop': { ahead: 0 }, develop: { ahead: 0 } }
eq(stageFor(inDev, merged, S, [merged], ['ctalk/develop']), 'đã build develop',
   'a build naming this ticket moves it past the merge')
eq(stageFor(inDev, merged, S, [merged], []), 'đã merge develop',
   'no build -> the card stops at the merge, it is not pushed forward on a guess')
// The board only trusts a build for the exact branch it names. The code really
// is in both environments here, but only ctalk/develop has shipped a build.
eq(stageFor(inInt, merged, S, [merged], ['ctalk/develop']), 'đã merge integration',
   'a build of the team env says nothing about integration')
eq(stageFor(inInt, merged, S, [merged], ['develop']), 'đã build integration',
   'a build of integration puts it in integration\'s build column')

/* ── mỗi ô đã điền là một điều kiện ─────────────────────────────────────── */
// Ô "điều kiện PR" từng bị khoá trên mọi cột có nhánh, nên engine chưa bao giờ
// đọc tới. Mở ô thì nó phải có tác dụng thật, không phải ô câm.
const withPhase = (name: string, phase: '' | 'nopr' | 'open') =>
  S.map((s) => (s.name === name ? { ...s, phase } : s))

// `đã merge develop` cộng thêm điều kiện "PR đang mở" -> PR đã merge không khớp
// nên cột không nhận, và card rơi về đường PR như mọi card merged mà chưa thấy ở
// đâu: cột pre cuối cùng.
eq(stageFor({ 'ctalk/develop': { ahead: 0 } }, merged, withPhase('đã merge develop', 'open'), [merged]),
   'review', 'điều kiện PR không đạt thì cột có nhánh cũng không nhận')
// Cùng dữ liệu, điều kiện để trống -> vẫn như cũ.
eq(stageFor({ 'ctalk/develop': { ahead: 0 } }, merged, withPhase('đã merge develop', ''), [merged]),
   'đã merge develop', 'để trống thì không xét, giữ nguyên hành vi cũ')
// Và điều kiện khớp thì vào bình thường.
eq(stageFor({ 'ctalk/develop': { ahead: 0 } }, open('ctalk/develop'), withPhase('develop', 'open'), [open('ctalk/develop')]),
   'develop', 'điều kiện PR khớp thì cột có nhánh vẫn nhận')

// `đã xoá nhánh` trên cột có nhánh: trước đây rơi xuống nhánh else và hành xử
// như "chờ merge". Giờ nó là cột cuối, và không còn nhận card qua containment.
const goneOnEnv = S.map((s) => (s.name === 'staging' ? { ...s, reach: 'gone' as const } : s))
eq(cleanupStep(goneOnEnv)?.name, 'staging', '`gone` là cột cuối dù cột có điền nhánh')
eq(stageFor({ staging: { ahead: 0 } }, open('staging'), goneOnEnv, [open('staging')]) === 'staging', false,
   '`gone` không còn âm thầm hành xử như "chờ merge"')

/* ── picking which pull request to show ─────────────────────────────────── */
const prs = [
  { number: 341, url: '', state: 'CLOSED', isDraft: false },
  { number: 348, url: '', state: 'MERGED', isDraft: false },
  { number: 353, url: '', state: 'OPEN', isDraft: false },
]
eq(pickPr(prs)?.number, 353, 'open outranks merged and closed')
eq(pickPr(prs, 348)?.number, 348, 'a pinned number wins outright')
eq(pickPr([])?.number, undefined, 'no requests -> none')

/* ── một PR cho mỗi nhánh đích ──────────────────────────────────────────── */
const many = [
  { number: 340, url: 'u340', state: 'CLOSED', isDraft: false, baseRefName: 'ctalk/develop' },
  { number: 353, url: 'u353', state: 'MERGED', isDraft: false, baseRefName: 'ctalk/develop' },
  { number: 1400, url: 'u1400', state: 'MERGED', isDraft: false, baseRefName: 'develop' },
  { number: 1500, url: 'u1500', state: 'OPEN', isDraft: false, baseRefName: 'staging' },
  { number: 300, url: 'u300', state: 'MERGED', isDraft: false, baseRefName: 'ctalk/feature/big' },
]
eq(prsForCard(many).map((p) => [p.number, p.base]),
   [[300, 'ctalk/feature/big'], [353, 'ctalk/develop'], [1400, 'develop'], [1500, 'staging']],
   'one per base, best of each — #340 loses to #353 on the same branch')
eq(prsForCard(many).map((p) => p.state), ['MERGED', 'MERGED', 'MERGED', 'OPEN'], 'state travels with it')
// Stable output: the scan compares this against what the card stores, so the
// same set arriving in another order must serialize identically.
eq(serializeCardPrs(prsForCard([...many].reverse())), serializeCardPrs(prsForCard(many)),
   'the order GitHub replies in does not change what is stored')
eq(prsForCard([]), [], 'no requests -> nothing to show')

/* ── ghim pull request theo từng môi trường ─────────────────────────────── */
eq(parsePrRef('1322'), 1322, 'bare number')
eq(parsePrRef('#1322'), 1322, 'with a hash')
eq(parsePrRef('https://github.com/atthetalk/viptalk-ios-x/pull/1322'), 1322, 'a pasted URL')
eq(parsePrRef('  https://github.com/o/r/pull/7/files  '), 7, 'a URL deeper than the PR page')
eq(parsePrRef(''), 0, 'empty -> no pin')
eq(parsePrRef('không phải số'), 0, 'nonsense -> no pin, not NaN')
eq(parsePrRef('0'), 0, 'zero is not a pull request')

const scanned = prsForCard(many)
const pin = { number: 1322, url: '', state: 'MERGED', base: 'ctalk/develop', pinned: true as const }
eq(mergeCardPrs(scanned, []), scanned, 'nothing pinned -> the scan stands untouched')
eq(mergeCardPrs(scanned, [pin]).map((p) => [p.base, p.number]),
   [['ctalk/feature/big', 300], ['ctalk/develop', 1322], ['develop', 1400], ['staging', 1500]],
   'the pin replaces the scan at its own environment and nowhere else')
// The whole reason pins exist: the request that carried the work belongs to a
// resolve branch, so GitHub never lists it among this branch's requests.
eq(mergeCardPrs(scanned, [pin]).find((p) => p.base === 'ctalk/develop')?.pinned, true,
   'and stays pinned, so the next scan keeps it too')
eq(mergeCardPrs(scanned, [pin], new Map()).find((p) => p.base === 'ctalk/develop')?.state, 'MERGED',
   'GitHub saying nothing about the number leaves the stored state alone')
// Only the number is the user's; the state is still GitHub's to say.
const live = new Map([[1322, { number: 1322, url: 'u1322', state: 'OPEN', isDraft: false, baseRefName: 'x' }]])
eq(mergeCardPrs(scanned, [pin], live).find((p) => p.base === 'ctalk/develop'),
   { number: 1322, url: 'u1322', state: 'OPEN', base: 'ctalk/develop', pinned: true },
   'a fresh answer updates the state and url, never the number or the environment')

// A card written before the column existed still shows its one request.
eq(parseCardPrs('', { prNumber: 353, prUrl: 'u', prState: 'MERGED', prBase: 'ctalk/develop' }),
   [{ number: 353, url: 'u', state: 'MERGED', base: 'ctalk/develop' }],
   'no stored list -> fall back to the card\'s single PR')
eq(parseCardPrs('', { prNumber: null, prUrl: '', prState: '', prBase: '' }), [], 'no PR at all -> empty')
eq(parseCardPrs('rác', { prNumber: 353, prUrl: 'u', prState: 'MERGED', prBase: 'x' }).length, 1,
   'unreadable JSON falls back rather than throwing')
eq(asPullRequest({ number: 9, url: 'u', state: 'DRAFT', base: 'develop' }),
   { number: 9, url: 'u', state: 'OPEN', isDraft: true, baseRefName: 'develop' },
   'DRAFT unfolds back into GitHub\'s two fields')
eq(prStateTag(null), '', 'no PR -> no tag')

/* ── reading Jira keys out of a branch name ─────────────────────────────── */
const P = ['VT', 'VTL']
eq(extractIssueKey('ctalk/bugfix/VTL-560-pin', P), 'VTL-560', 'key from a branch name')
eq(extractIssueKeys('ctalk/bugfix/VTL-286_VTL-610', P), ['VTL-286', 'VTL-610'], 'two keys, in the order written')
eq(extractIssueKeys('resolve_VTL-286_VTL-286_develop', P), ['VTL-286'], 'a repeated key means it once')
eq(extractIssueKey('feature/release-2026-08-31', P), '', 'a date is not a key')
eq(isRevertBranch('revert-1234-fix'), true, 'revert branch')
eq(isRevertBranch('unreverted'), false, 'revert inside a word is not a revert')

/* ── build numbers, which are not always UTC ────────────────────────────── */
eq(parseBuildNumber('20260903100223'), ts('2026-09-03T10:02:23Z'), 'read as a naive wall clock')
eq(parseBuildNumber('1.0.2'), 0, 'a marketing version is not a stamp')
eq(resolveStamp('20260903100223', ts('2026-09-03T10:21:02Z')), ts('2026-09-03T10:02:23Z'), 'CI runner stamps UTC')
eq(resolveStamp('20260904113038', ts('2026-09-04T04:55:22Z')), ts('2026-09-04T04:30:38Z'), 'a local machine stamps +07')
eq(resolveStamp('20260904113038', ts('2026-09-06T00:00:00Z')), 0, 'no offset fits -> unresolved')

const runs = [
  { sha: 'f2606553', startedAt: ts('2026-09-03T10:01:02Z') },
  { sha: 'de4099b9', startedAt: ts('2026-09-03T07:49:32Z') },
]
const builds = [
  { version: '20260904113038', uploadedAt: ts('2026-09-04T04:55:22Z') }, // archived locally
  { version: '20260903100223', uploadedAt: ts('2026-09-03T10:21:02Z') },
  { version: '20260903075111', uploadedAt: ts('2026-09-03T08:06:14Z') },
]
const j = joinBuilds('ctalk/develop', runs, builds)
eq(j.length, 3, 'nothing is dropped — a build with no run is still installable')
eq([j[0].build, j[0].sha, j[0].at], ['20260904113038', '', ts('2026-09-04T04:30:38Z')],
   'the local build has no commit but a resolved time')
eq([j[1].sha, j[1].at], ['f2606553', ts('2026-09-03T10:01:02Z')], 'a CI build takes its run')
eq(joinBuilds('x', [], [{ version: '1.0.2', uploadedAt: ts('2026-09-04T04:55:22Z') }])[0].at,
   ts('2026-09-04T03:55:22Z'), 'unreadable stamp falls back an hour before upload')

/* ── which build carries which card ─────────────────────────────────────── */
const B = (notes: string, build = '20260904113038', at = 1) =>
  ({ branch: 'ctalk/develop', build, sha: '', at, notes, externalState: '' })
eq(buildCarries(B('- CTalk: VT-17252, VT-523, VT-525'), P),
   ['VT-17252', 'VT-523', 'VT-525'], 'one line, several keys')
eq(buildCarries(B('- Hir: VT-122\n- CTalk: VT-501, VT-504'), P),
   ['VT-122', 'VT-501', 'VT-504'], 'several lines, several teams')
eq(buildCarries(B('- Sync code master (hotfix)'), P), [], 'prose with no keys')
eq(buildCarries(B(''), P), [], 'no note at all')
eq(buildCarries(B('- CXP: CXPT-316'), P), [], 'a project key nobody configured is not invented')

/* ── tên FR, khi ghi chú không có mã task ───────────────────────────────── */
//
// Dòng "What to Test" dựng từ `taskId || description` của bảng release, nên một
// việc chưa có ticket Jira vào được ghi chú bằng chính tên FR của nó. FR là thứ
// cả hai bên đều viết ra: ghi chú viết `FR5`, nhánh viết
// `ctalk/feature/VT-2583_FR5_delete_system_notice`.
eq(frTokens('- CTalk: VT-2583, FR5 Xoá thông báo hệ thống'), ['FR5'],
   'tên FR đứng cạnh mã task')
eq(frTokens('FR-4 / fr_4 / FR 4 / FR.4'), ['FR4'], 'mọi cách đánh vần về một dạng, và chỉ một lần')
// Thật: tag SDK `2026.09.30-ctalkvt2583FR5.1`, `…FR5.2`, `…FR5.3` — ba lần
// phát hành của cùng FR5, nên phần sau dấu chấm không phải một FR khác.
eq(frTokens('2026.09.30-ctalkvt2583FR5.2'), ['FR5'],
   'số trước FR không sao, và .2 là lần phát hành chứ không phải FR khác')
eq(frTokens('xfr4 refactor'), [], 'chữ cái ngay trước thì không phải FR')
eq(frTokens('FR cho Mobile Lite'), [], 'FR không số thì không nối được về nhánh nào')
eq(frTokens(''), [], 'không có gì thì không có FR nào')

{
  const card = (id: number, issueKeys: string[], branch: string, title = '') => ({
    id, issueKeys, title, sides: [{ branch }],
  })
  const fr5 = card(1, ['VT-2583'], 'ctalk/feature/VT-2583_FR5_delete_system_notice')
  const fr4 = card(2, ['VT-2583'], 'ctalk/feature/VT-2583_FR-4_change_password')
  const plain = card(3, ['VT-523'], 'ctalk/bugfix/VT-523')
  const cards = [fr5, fr4, plain]

  eq(cardsInBuild(cards, B('- CTalk: VT-523'), P).map((c) => c.id), [3],
     'mã task vẫn đi đường cũ')
  eq(cardsInBuild(cards, B('- CTalk: FR5'), P).map((c) => c.id), [1],
     'ghi chú chỉ có tên FR: card của FR đó được gắn bản build')
  eq(cardsInBuild(cards, B('- CTalk: FR5, VT-523'), P).map((c) => c.id), [1, 3],
     'hai đường cùng chạy trong một ghi chú')
  // Mã Epic thì cả hai FR của nó đều nhận — chuyện cũ, và không đổi.
  eq(cardsInBuild(cards, B('- CTalk: VT-2583'), P).map((c) => c.id), [1, 2],
     'mã Epic chở mọi FR của Epic')
  eq(cardsInBuild([fr5, card(4, [], 'hir/feature/VT-9000_FR5_other_thing')], B('- CTalk: FR5'), P)
       .map((c) => c.id), [],
     'số FR đếm trong phạm vi Epic: hai card cùng nhận FR5 thì không ai được nhận')
  eq(cardsInBuild(cards, B('- CTalk: FR9'), P).map((c) => c.id), [],
     'FR không card nào nhận')
  eq(cardsInBuild(cards, B('- Sync code master (hotfix)'), P).map((c) => c.id), [],
     'ghi chú không mã không FR')
  eq(cardsInBuild(cards, B(''), P).map((c) => c.id), [], 'chưa có ghi chú thì chưa biết gì')
  // Tiêu đề cũng là chỗ FR được viết ra: card lấy tên từ Jira, không từ nhánh.
  eq(cardsInBuild([card(5, ['VT-77'], 'ctalk/feature/VT-77', 'FR12 Mời theo link')],
                  B('- CTalk: FR-12'), P).map((c) => c.id), [5],
     'FR nằm ở tiêu đề card cũng khớp')
}


/* ── một bản build cho mỗi môi trường ───────────────────────────────────── */
const dev = (n: string, at: number) => ({ branch: 'ctalk/develop', build: n, at })
const int = (n: string, at: number) => ({ branch: 'develop', build: n, at })

eq(mergeCardBuild([], dev('20260904113038', 500)),
   [{ branch: 'ctalk/develop', build: '20260904113038', at: 500 }], 'an empty card takes it')
eq(mergeCardBuild([dev('20260904113038', 500)], dev('20260904113038', 500)), null, 'same build -> no write')
eq(mergeCardBuild([dev('20260907030007', 900)], dev('20260904113038', 500)), null,
   'an older build never overwrites a newer one of the same environment')
eq(mergeCardBuild([dev('20260904113038', 500)], dev('20260907030007', 900)),
   [{ branch: 'ctalk/develop', build: '20260907030007', at: 900 }], 'a newer build replaces it')
// The whole point of the list: shipping to integration must not erase the
// develop build the work also went out in.
eq(mergeCardBuild([dev('20260904113038', 500)], int('20260903100223', 400))?.map((b) => b.branch),
   ['ctalk/develop', 'develop'], 'another environment is added, not swapped in')
eq(mergeCardBuild([dev('20260904113038', 500)], int('20260903100223', 400))?.map((b) => b.build),
   ['20260904113038', '20260903100223'], 'an older integration build still lands — different environment')
// A hand-typed entry has no measured date; anything the scan finds supersedes it.
eq(mergeCardBuild([{ branch: 'ctalk/develop', build: '20260901080729', at: 0 }], dev('20260904113038', 500))
     ?.map((b) => b.build), ['20260904113038'], 'a measured build supersedes a hand-typed one')

eq(serializeCardBuilds([int('b', 2), dev('a', 1)]), serializeCardBuilds([dev('a', 1), int('b', 2)]),
   'the order builds are found in does not change what is stored')
/* ── thang môi trường trên card ─────────────────────────────────────────── */
const L = cardLadder(prsForCard(many), [int('b', 2), dev('a', 1)], S)
eq(L.map((r) => r.name), ['ctalk/feature/big', 'develop', 'integration', 'staging'],
   'every environment, in pipeline order, the feature branch first')
eq(L.map((r) => r.pr?.number ?? 0), [300, 353, 1400, 1500], 'each row carries its own request')
eq(L.map((r) => r.build?.build ?? ''), ['', 'a', 'b', ''], 'and its own build, blank where there is none')
// A feature branch never gets a build, so its row must not be shown missing one.
eq(L.map((r) => r.isEnv), [false, true, true, true], 'the feature branch row is not an environment')
eq(cardLadder([], [], S).map((r) => [r.name, r.pr, r.build]),
   [['develop', null, null], ['integration', null, null], ['staging', null, null]],
   'an empty card still shows the whole ladder')
/* ── card nhiều repo ────────────────────────────────────────────────────── */
const flat = { prNumber: 353, prUrl: 'u', prState: 'MERGED', prBase: 'ctalk/develop',
  prs: '', envState: '{"ctalk/develop":{"ahead":0}}', landedVia: '', branchGone: false,
  localAhead: 0, localOnly: false, localPath: '', branchUpdatedAt: 7 }
// Every card written before this column existed has to keep working, unscanned.
eq(parseCardSides('', { ...flat, repo: 'o/ios', branch: 'b' }).map((x: { repo: string; branch: string; prs: unknown[] }) => [x.repo, x.branch, x.prs.length]),
   [['o/ios', 'b', 1]], 'no stored sides -> the flat columns are one side')
eq(parseCardSides('', { ...flat, repo: '', branch: '' }), [], 'a card with no branch has no sides')
eq(parseCardSides('rác', { ...flat, repo: 'o/ios', branch: 'b' }).length, 1,
   'unreadable JSON falls back rather than throwing')

/* Ghim nhánh: ghi xuống rồi phải đọc lại được.
   Bản cũ dựng lại side bằng cách liệt kê tay từng trường và **quên `pinned`**,
   nên cờ ghim mất im lặng — quét sau trỏ lại nhánh người dùng vừa sửa. */
eq(parseCardSides(JSON.stringify([{ repo: 'o/ios', branch: 'b', pinned: true }]), { ...flat, repo: '', branch: '' })[0]!.pinned,
   true, 'a pinned branch survives the round trip')
eq(parseCardSides(JSON.stringify([{ repo: 'o/ios', branch: 'b' }]), { ...flat, repo: '', branch: '' })[0]!.pinned,
   undefined, 'an unpinned branch carries no flag at all')

/* ── luật sở hữu thứ tư: nhánh đích của PR trên nhánh của mình ───────────── */
const ENV = new Set(['ctalk/develop', 'develop', 'staging', 'master'])
const pr = (base: string) => ({ number: 1, url: '', state: 'OPEN', isDraft: false, baseRefName: base })

/* Ca thật: VT-2323 trượt cả ba luật kia — tác giả tip là đồng nghiệp, feed sự
   kiện không với tới, và nhánh +0 commit so với master. Thứ duy nhất còn đúng
   là có một PR của mình nhắm vào nó. */
eq(prBaseBranches([{ repo: 'o/ios', name: 'ctalk/bugfix/x', prs: [pr('ctalk/feature/VT-2323_a')] }], ENV),
   ['o/ios#ctalk/feature/VT-2323_a'], 'nhánh đích của PR trên nhánh của mình là của mình')

/* Nhánh môi trường thì không: thiếu cổng này, mọi PR nhắm vào develop sẽ đẻ ra
   một card cho chính nhánh môi trường ấy. */
eq(prBaseBranches([{ repo: 'o/ios', name: 'ctalk/bugfix/x', prs: [pr('ctalk/develop')] }], ENV),
   [], 'PR nhắm vào nhánh môi trường không sinh card cho môi trường')

/* Nhánh đã được một luật khác nhận rồi thì không nhận lại. */
eq(prBaseBranches([
     { repo: 'o/ios', name: 'ctalk/feature/f', prs: [] },
     { repo: 'o/ios', name: 'ctalk/bugfix/x', prs: [pr('ctalk/feature/f')] },
   ], ENV), [], 'nhánh đã là của mình rồi thì không đếm hai lần')

/* Cùng repo: `baseRefName` là tên nhánh trong chính repo chứa PR. */
eq(prBaseBranches([
     { repo: 'o/ios', name: 'a', prs: [pr('ctalk/feature/f')] },
     { repo: 'o/sdk', name: 'b', prs: [pr('ctalk/feature/f')] },
   ], ENV).sort(), ['o/ios#ctalk/feature/f', 'o/sdk#ctalk/feature/f'],
   'mỗi repo một nhánh đích riêng, dù trùng tên')

/* Hai PR cùng nhắm một nhánh thì nhánh ấy chỉ kể một lần. */
eq(prBaseBranches([{ repo: 'o/ios', name: 'a', prs: [pr('ctalk/feature/f'), pr('ctalk/feature/f')] }], ENV),
   ['o/ios#ctalk/feature/f'], 'không trùng lặp')
eq(prBaseBranches([{ repo: 'o/ios', name: 'a', prs: [pr('  ')] }], ENV), [], 'base rỗng thì bỏ qua')

/* Phép so "card này có gì đổi không" là so chuỗi `JSON.stringify`, mà nó giữ
   thứ tự chèn. Vòng quét và bộ đọc từng xếp `baseAt, baseBranch, behind` và
   `baseAt, behind, baseBranch` ⇒ hai chuỗi không bao giờ bằng nhau ⇒ không
   card nào từng được coi là không đổi, mỗi lần quét ghi lại cả bảng. */
{
  const fromScan = cardSide({ repo: 'o/ios', branch: 'b', baseAt: 5, baseBranch: 'master', behind: 3 })
  const roundTrip = parseCardSides(serializeCardSides([fromScan]), { ...flat, repo: '', branch: '' })
  eq(serializeCardSides(roundTrip), serializeCardSides([fromScan]),
     'a side serialises identically after a round trip')
  eq(Object.keys(fromScan), Object.keys(roundTrip[0]!),
     'both paths build the side with the same keys in the same order')
}
const two = [
  { repo: 'o/ios', branch: 'b', prs: [{ number: 1, url: '', state: 'MERGED', base: 'ctalk/develop' }],
    envState: '', landedVia: '', branchGone: false, localAhead: 0, localOnly: false, localPath: '', branchUpdatedAt: null },
  { repo: 'o/sdk', branch: 'b', prs: [{ number: 2, url: '', state: 'MERGED', base: 'develop' }],
    envState: '', landedVia: '', branchGone: false, localAhead: 0, localOnly: false, localPath: '', branchUpdatedAt: null },
]
eq(parseCardSides(serializeCardSides(two), { ...flat, repo: 'o/ios', branch: 'b' }).map((x: { repo: string }) => x.repo),
   ['o/ios', 'o/sdk'], 'both sides survive a round trip, in order')
eq(primarySide(two)?.repo, 'o/ios', 'the first side is the one the flat columns describe')
eq(primarySide([]), null, 'no sides -> no primary')
// Stored order is slowest-first and flips card to card; read order must not.
const cfgRepos = ['o/ios', 'o/sdk']
eq(orderSides(two, cfgRepos).map((x) => x.repo), ['o/ios', 'o/sdk'], 'read in the configured order')
eq(orderSides([two[1], two[0]], cfgRepos).map((x) => x.repo), ['o/ios', 'o/sdk'],
   'and the same order whichever half is further along')
eq(orderSides([{ repo: 'o/gone' }, { repo: 'o/sdk' }], cfgRepos).map((x) => x.repo),
   ['o/sdk', 'o/gone'], 'a repository no longer configured sorts last, never vanishes')
eq(orderSides([], cfgRepos), [], 'no sides -> nothing to order')
// Each side draws its own ladder; builds belong to the card, not to a side.
eq(cardLadder(two[0].prs, [], S).map((r) => r.pr?.number ?? 0), [1, 0, 0],
   "a side's ladder shows only that side's requests")
eq(cardLadder(two[1].prs, [], S).map((r) => r.pr?.number ?? 0), [0, 2, 0],
   'and the other side its own')

// PR đóng không merge vào nhánh không phải môi trường: không thành hàng treo.
eq(cardLadder([{ number: 2065, url: 'u', state: 'CLOSED', base: 'ctalk/task/VT-4551-copilot_review' }], [], S).some((r) => r.pr?.number === 2065), false,
  'PR đóng không merge vào nhánh task không thành hàng')
eq(cardLadder([{ number: 2065, url: 'u', state: 'CLOSED', base: 'ctalk/task/x', pinned: true }], [], S).some((r) => r.pr?.number === 2065), true,
  'PR đóng nhưng ghim tay vẫn hiện')
eq(cardLadder([{ number: 7, url: 'u', state: 'MERGED', base: 'ctalk/feature/VT-1_x' }], [], S).some((r) => r.pr?.number === 7), true,
  'PR task con đã merge vào nhánh cha vẫn hiện')
eq(cardLadder([], [{ branch: 'nhánh-cũ', build: 'z', at: 1 }], S).map((r) => r.name),
   ['develop', 'integration', 'staging', 'nhánh-cũ'],
   'a build against a branch the pipeline dropped is appended, never vanishes')

eq(newestCardBuild([dev('20260904113038', 500), int('20260903100223', 400)]),
   { build: '20260904113038', buildBranch: 'ctalk/develop', buildAt: 500 },
   'the flat fields hold the newest of the list')
eq(newestCardBuild([]), { build: '', buildBranch: '', buildAt: 0 }, 'no builds -> flat fields empty')

eq(parseCardBuilds('', { build: '20260904113038', buildBranch: 'ctalk/develop', buildAt: 500 }),
   [{ branch: 'ctalk/develop', build: '20260904113038', at: 500 }],
   'no stored list -> fall back to the card\'s single build')
eq(parseCardBuilds('', { build: '', buildBranch: '', buildAt: 0 }), [], 'no build at all -> empty')
eq(parseCardBuilds('rác', { build: 'x', buildBranch: 'y', buildAt: 1 }).length, 1,
   'unreadable JSON falls back rather than throwing')

/* ── build news, per environment ────────────────────────────────────────── */
const cur = new Map([['ctalk/develop', j[0]], ['develop', j[1]]])
eq(newBuilds(cur, {}).map((b) => b.build), ['20260904113038', '20260903100223'], 'nothing seen -> all news, newest first')
eq(newBuilds(cur, { 'ctalk/develop': '20260904113038' }).map((b) => b.build), ['20260903100223'], 'one seen')
eq(newBuilds(cur, { 'ctalk/develop': '20260904113038', develop: '20260903100223' }), [], 'all seen -> quiet')
eq(parseSeenBuilds(serializeSeenBuilds({ a: '1', b: '2' })), { a: '1', b: '2' }, 'seen-builds round trip')
eq(parseSeenBuilds('rubbish'), {}, 'a bad blob means nothing seen')

/* ── drift: which ticket is behind, and is it named ─────────────────────── */
eq(statusTone('READY TO TEST ON DEVELOP'), 'test', 'READY *TO* TEST, not just READY FOR TEST')
eq(statusTone('COMMITED CODE FEATURE BRANCH'), 'prog', 'committed to a feature branch is still in progress')
eq(statusTone('VERIFIED ON DEVELOP'), 'ver', 'verified')
eq(statusTone('READY FOR RELEASE'), 'prog', 'READY without TEST is not a test state')
eq(stageDrift('đã merge develop', 'COMMITED CODE FEATURE BRANCH', 'prog', S, 'VT-365'), null,
   'đã merge develop expects only đang làm')
// Merging is not shipping in *any* environment, so no merge column warns —
// only the build columns, which is where testing actually becomes possible.
eq(stageDrift('đã merge integration', 'COMMITED CODE FEATURE BRANCH', 'prog', S, 'VT-467'), null,
   'merging into integration does not demand a test status either')
eq(stageDrift('đã build integration', 'COMMITED CODE FEATURE BRANCH', 'prog', S, 'VT-467')?.label,
   'VT-467 vẫn: COMMITED CODE FEATURE BRANCH', 'the warning names the ticket that is behind')
eq(stageDrift('đã build integration', 'X', 'prog', S)?.label, 'ticket vẫn: X', 'generic when no key is given')
eq(S.filter((s) => s.expects === 'test').map((s) => s.name),
   ['đã build develop', 'đã build integration', 'đã build staging'],
   'only build columns ask for a test status')
// The environment, not just the colour. A ticket verified on develop is past
// testing *there* and nowhere else — its card has since reached the
// integration build, which is a different thing to be tested on.
eq(stageDrift('đã build integration', 'VERIFIED ON DEVELOP', 'ver', S, 'VT-848')?.label,
   'VT-848 vẫn: VERIFIED ON DEVELOP', 'verified on develop is behind an integration build')
eq(stageDrift('đã build develop', 'VERIFIED ON DEVELOP', 'ver', S, 'VT-848'), null,
   'and is exactly right for the develop build')
eq(stageDrift('đã build integration', 'READY TO TEST ON INTEGRATION', 'test', S), null,
   'ready to test on the right environment clears it')
eq(stageDrift('đã build integration', 'VERIFIED ON INTEGRATION', 'ver', S), null,
   'so does verified on it')
eq(stageDrift('đã build integration', 'DONE', 'done', S), null, 'Done is past everything')
eq(stageDrift('đã build integration', 'VERIFIED ON DEVELOP', 'ver', S)?.detail.includes('chờ test trên integration'),
   true, 'the warning names the environment the ticket has to move to')

/* Cột khai `expects: "done"` không đòi đúng chữ "Done".
   Luật cũ đặt ngưỡng 99, mà `statusRank` chỉ trả 99 cho đúng chuỗi "DONE" —
   nên `đã build staging` kêu cả ticket đang VERIFIED ON STAGING, tức kêu trên
   mọi task đã ship. Hai bảng `TONE_RANK`/`EXPECT_RANK` viết thẳng ý định
   ngược lại nhưng không ai gọi chúng. */
eq(S.filter((s) => s.expects === 'done').map((s) => s.name),
   ['done'], 'chỉ cột cuối đòi "xong" — ba cột build đều chỉ đòi "chờ test"')
eq(S.filter((s) => s.expects === 'test').map((s) => s.name),
   ['đã build develop', 'đã build integration', 'đã build staging'],
   'ba cột build cùng khuôn, kể cả staging')
eq(stageDrift('đã build staging', 'READY TO TEST ON STAGING', 'test', S, 'VT-900'), null,
   'có bản build staging thì chờ test trên staging là đúng, không phải lệch')
eq(stageDrift('đã build staging', 'VERIFIED ON STAGING', 'ver', S, 'VT-900'), null,
   'verified thì càng không lệch')
eq(stageDrift('đã build staging', 'DONE', 'done', S, 'VT-900'), null, 'Done thì khỏi bàn')
/* Nhưng Verified ở môi trường *trước đó* thì vẫn là tụt lại thật. */
eq(stageDrift('đã build staging', 'VERIFIED ON DEVELOP', 'ver', S, 'VT-901')?.label,
   'VT-901 vẫn: VERIFIED ON DEVELOP', 'verified ở môi trường sớm hơn vẫn bị kêu')
/* Cột cuối không gắn môi trường nào, nên nó vẫn đòi đúng "Done" — đó là chỗ
   duy nhất "xong" còn nghĩa đen. */
eq(stageDrift('done', 'VERIFIED ON STAGING', 'ver', S, 'VT-902')?.label,
   'VT-902 vẫn: VERIFIED ON STAGING', 'cột cuối vẫn đòi Done')
eq(stageDrift('done', 'DONE', 'done', S, 'VT-902'), null, 'và Done thoả nó')

/* ── gợi ý mở PR lên môi trường kế tiếp ─────────────────────────────────── */
const E = envSteps(S)
eq(E.map((e) => e.name), ['develop', 'integration', 'staging'], 'ba bậc môi trường')

/* Ca thật trên card VT-3724: verified ở integration, mời lên staging. */
eq(nextEnvToRequest(['VERIFIED ON INTEGRATION'], E)?.name, 'staging',
   'verified ở integration thì mời lên staging')
eq(nextEnvToRequest(['VERIFIED ON DEVELOP'], E)?.name, 'integration',
   'và verified ở develop thì mời lên integration')

/* Chỉ một bậc, không nhảy cóc — bậc cuối thì hết đường. */
eq(nextEnvToRequest(['VERIFIED ON STAGING'], E), null, 'verified ở bậc cuối thì không còn gì để mời')
eq(nextEnvToRequest(['DONE'], E), null, 'Done là hết đường')

/* Chưa verified thì chưa mời. */
eq(nextEnvToRequest(['READY TO TEST ON INTEGRATION'], E), null, 'mới chờ test thì chưa mời')
eq(nextEnvToRequest(['IN PROGRESS'], E), null, 'đang làm thì chưa mời')
eq(nextEnvToRequest(['TO DO'], E), null, 'chưa làm thì chưa mời')

/* Card nhiều ticket: lấy cái kém tiến nhất, không lấy cái đại diện. */
eq(nextEnvToRequest(['VERIFIED ON INTEGRATION', 'IN PROGRESS'], E), null,
   'một ticket còn đang làm thì cả card chưa có gì để đẩy lên')
eq(nextEnvToRequest(['VERIFIED ON STAGING', 'VERIFIED ON DEVELOP'], E)?.name, 'integration',
   'ticket kém tiến nhất quyết định bậc kế tiếp')

/* Không có trạng thái nào đọc được thì im. */
eq(nextEnvToRequest([null, '', undefined], E), null, 'không biết trạng thái thì không đoán')
eq(nextEnvToRequest(['VERIFIED ON DEVELOP'], []), null, 'không cấu hình môi trường thì không mời')

/* ── cột tính từ chính card, không cần mạng ─────────────────────────────── */
const sideAt = (repo: string, prs: Array<{number:number;url:string;state:string;base:string}>, env = '') => ({
  repo, branch: 'b', prs, envState: env, landedVia: '', branchGone: false,
  localAhead: 0, localOnly: false, localPath: '', branchUpdatedAt: null,
})
const prAt = (n: number, state: string, base: string) => ({ number: n, url: '', state, base })
// The furthest half decides — the abandoned one must not hold the card back.
eq(cardStage([sideAt('o/ios', [prAt(1, 'CLOSED', 'ctalk/develop')]),
              sideAt('o/sdk', [prAt(2, 'MERGED', 'develop')])], [], S),
   'đã merge integration', 'the furthest side decides, not the abandoned one')
// A build typed in by hand moves the card with no scan and no network.
eq(cardStage([sideAt('o/ios', [prAt(1, 'MERGED', 'ctalk/develop')])],
             [{ branch: 'develop', build: '20260909042020', at: 1 }], S),
   'đã build integration', 'a hand-entered build moves the card on its own')
eq(cardStage([], [], S), '', 'a card with no sides has no column to compute')

/* ── cột cuối: code đã có trong trunk chưa ──────────────────────────────── */
//
// Đổi luật: không đọc trạng thái Jira nữa, cũng không nhận "nhánh đã bị xoá"
// làm bằng chứng. Chỉ một câu hỏi, đo trên đồ thị git — code của mọi nhánh đã
// nằm trong trunk chưa. Trên repo thật, `master` chính là trunk phát hành:
// tip của nó là `Merge pull request … from atthetalk/staging`, và
// `master...staging` trả về `status=behind` — staging nằm trọn trong master.
eq(cleanupStep(S)?.branch, 'master', 'cột cuối khai trunk của nó')
eq(stageRule(cleanupStep(S)!), 'code của mọi nhánh đã có trong master',
   'và nói ra luật của mình bằng chính ô đó')
eq(stageRule({ ...cleanupStep(S)!, branch: '' }),
   'chưa khai nhánh — cột này sẽ không nhận card nào',
   'ô trống thì nói thẳng là sẽ không nhận card')

const inTrunk = '{"ctalk/develop":{"ahead":0},"master":{"ahead":0}}'
const notTrunk = '{"ctalk/develop":{"ahead":0},"master":{"ahead":3}}'
const shipped = (repo: string, env: string) =>
  sideAt(repo, [prAt(1, "MERGED", "staging")], env)

eq(cardStage([shipped("o/ios", inTrunk)], [], S), 'done',
   'đã merge được gì đó + code nằm trong master -> done')
eq(cardStage([shipped("o/ios", notTrunk)], [], S), 'đã merge staging',
   'còn 3 commit master chưa có thì chưa xong')

// Cái bẫy, đo được trên bảng thật: `master...ctalk/feature/VT-2583_FR-4…` trả
// về `identical`. Nhánh vừa cắt ra, chưa có commit nào của chính nó, nên nó
// "không thêm gì master chưa có" — y hệt một nhánh đã phát hành. Thứ phân biệt
// hai cái là nhánh đó đã từng merge được gì chưa.
eq(cardStage([sideAt('o/ios', [], inTrunk)], [], S), 'task',
   'nhánh chưa có commit nào giống hệt master -> KHÔNG phải done')
eq(cardStage([sideAt('o/ios', [prAt(1, 'OPEN', 'ctalk/develop')], inTrunk)], [], S), 'develop',
   'PR còn mở cũng vậy — chưa merge thì chưa đóng góp gì')

// PR merge thẳng vào trunk được tính riêng: nhánh vẫn mọc tiếp sau khi PR của
// nó merge, nên tip của nó ahead trunk vĩnh viễn dù việc đã nằm trong đó.
eq(cardStage([sideAt('o/ios', [prAt(1, 'MERGED', 'master')], notTrunk)], [], S), 'done',
   'PR merge thẳng vào master -> done dù containment nói chưa')

// Cả hai nửa, ANDed — một fix hai repo chưa xong khi mới phát hành một nửa.
eq(cardStage([shipped("o/ios", inTrunk), shipped("o/sdk", notTrunk)], [], S), 'đã merge staging',
   'một repo vào master, repo kia chưa -> chưa xong')
eq(cardStage([shipped("o/ios", inTrunk), shipped("o/sdk", inTrunk)], [], S), 'done',
   'cả hai vào master thì xong')

// Nhánh bị xoá không còn là bằng chứng — hệ quả đã biết và đã chọn.
eq(cardStage([{ ...shipped("o/ios", notTrunk), branchGone: true }], [], S), 'đã merge staging',
   'nhánh đã xoá mà code chưa vào master -> KHÔNG tự về done nữa')
eq(cardStage([{ ...shipped("o/ios", inTrunk), branchGone: true }], [], S), 'done',
   'nhánh đã xoá nhưng lần đo cuối nói code đã vào master -> vẫn done')

eq(reachedTrunk([], 'master'), false, 'card chưa có nửa nào thì chưa phát hành')
eq(reachedTrunk([shipped("o/ios", inTrunk)], ''), false,
   'không khai trunk thì không kết luận gì')

// A squash merge lands on the last pre-merge step, which must not be the
// terminal one just because that also has no branch.
eq(stageFor(none, merged, S, [merged]), 'đã merge develop',
   'a merge the repo cannot confirm still stops short of the terminal column')

// The other half of the rule: dragged in by hand, the card asks for the branch.
const stillUp = sideAt('o/ios', [prAt(1, 'MERGED', 'staging')])
eq(branchesToDelete('done', [stillUp], S).map((x) => x.repo), ['o/ios'],
   'a card in the last column names every branch still up')
eq(branchesToDelete('done', [{ ...stillUp, branchGone: true }], S), [],
   'and asks for nothing once they are gone')
eq(branchesToDelete('đã build staging', [stillUp], S), [],
   'the demand belongs to the last column alone')
eq(branchesToDelete('done', [{ ...stillUp, branch: '' }], S), [],
   'a card with no branch has nothing to delete')
eq(branchesToDelete('done', [stillUp], S.slice(0, -1)), [],
   'a pipeline with no terminal column never asks')
// The point of the build column: a build exists, so there is something to
// test, so a ticket still reading as in-progress is the thing to fix.
eq(stageDrift('đã build develop', 'COMMITED CODE FEATURE BRANCH', 'prog', S, 'VT-466')?.label,
   'VT-466 vẫn: COMMITED CODE FEATURE BRANCH', 'a build shipped it but the ticket is still in progress')
eq(stageDrift('đã build develop', 'READY TO TEST ON DEVELOP', 'test', S, 'VT-466'), null,
   'ready to test in the build column is exactly right')


/* ── ordering by the real workflow, not the five colour buckets ─────────── */
// The environments the pipeline is configured with; the status names carry the
// same words, which is what makes the order derivable rather than hard-coded.
const ENVS = ['develop', 'integration', 'staging']
const ranked = [
  'To Do',
  'BLOCKED',
  'In Progress',
  'COMMITED CODE FEATURE BRANCH',
  'READY TO TEST ON DEVELOP',
  'VERIFIED ON DEVELOP',
  'READY TO TEST ON INTEGRATION',
  'VERIFIED ON INTEGRATION',
  'READY TO TEST ON STAGING',
  'VERIFIED ON STAGING',
  'Done',
].map((n) => [n, statusRank(n, ENVS)] as const)
/* ── Jira không gọi được, khác với Jira không có ticket ─────────────────── */
// `statusRank` is what the drift warning compares, so an unknown status must
// land in the in-progress band rather than at either extreme — a board that
// could not reach Jira must not read as "everything is To Do" or "all Done".
eq(statusRank('', ENVS), 1, 'no status at all is in-progress, not To Do')
eq(statusRank('BLOCKED', ENVS), 1, 'a status the rule cannot place lands in the same band')

/* ── log sau due date của task đã Done ──────────────────────────────────── */
eq(logDatePastDue('2026-09-10', '2026-09-11', 'Done'), true,
   'Done với due 10/09 mà log ngày 11/09 -> cảnh báo')
eq(logDatePastDue('2026-09-10', '2026-09-10', 'Done'), false,
   'log đúng ngày due thì không sao')
eq(logDatePastDue('2026-09-10', '2026-09-09', 'Done'), false,
   'log trước due thì càng không sao')
// Vượt due khi còn đang làm là chuyện thường ở đây; cảnh báo sẽ chôn mất ca
// thật sự mâu thuẫn.
eq(logDatePastDue('2026-09-10', '2026-09-11', 'In Progress'), false,
   'task chưa xong thì log trễ chỉ là trễ, không phải mâu thuẫn')
eq(logDatePastDue('2026-09-10', '2026-09-11', 'VERIFIED ON DEVELOP'), false,
   'verified on develop là giữa quy trình, chưa phải xong')
eq(logDatePastDue(null, '2026-09-11', 'Done'), false, 'không có due date thì không có gì để so')
eq(logDatePastDue('2026-09-10', '', 'Done'), false, 'không có ngày log thì không so được')
// So chuỗi YYYY-MM-DD chính là so ngày — kiểm qua mốc sang năm.
eq(logDatePastDue('2026-12-31', '2027-01-01', 'Done'), true, 'qua năm vẫn so đúng')

eq(ranked.map(([, r]) => r), [0, 1, 1, 1, 2, 3, 4, 5, 6, 7, 99],
   'toàn bộ workflow thật xếp đúng thứ tự')
// The point of the whole function: these four are one bucket to `statusTone`.
eq(new Set([
  statusTone('READY TO TEST ON DEVELOP'),
  statusTone('READY TO TEST ON INTEGRATION'),
  statusTone('READY TO TEST ON STAGING'),
]).size, 1, 'statusTone gộp cả ba READY TO TEST làm một')
eq([statusRank('READY TO TEST ON DEVELOP', ENVS),
    statusRank('READY TO TEST ON INTEGRATION', ENVS),
    statusRank('READY TO TEST ON STAGING', ENVS)], [2, 4, 6],
   'statusRank tách chúng theo môi trường')
eq(statusRank('READY TO TEST ON DEVELOP', ENVS) < statusRank('VERIFIED ON DEVELOP', ENVS), true,
   'chờ test đứng trước đã verify, cùng một môi trường')
eq(statusRank('VERIFIED ON DEVELOP', ENVS) < statusRank('READY TO TEST ON INTEGRATION', ENVS), true,
   'xong develop rồi mới tới integration')
// Renaming an environment must not break the order.
// Same status, two different pipelines: the rank follows the pipeline's own
// environment order, which is the whole point of not hard-coding names.
eq(statusRank('VERIFIED ON UAT', ['uat', 'develop']), 3, 'UAT là môi trường đầu -> xếp sớm')
eq(statusRank('VERIFIED ON UAT', ['develop', 'uat']), 5, 'cùng trạng thái, UAT là môi trường sau -> xếp muộn')
// Unknown statuses go in the middle, not at either end.
eq(statusRank('Chờ ai đó duyệt', ENVS), 1, 'trạng thái lạ nằm ở giữa')
eq(statusRank('VERIFIED ON SOMETHING-ELSE', ENVS), 2 + ENVS.length * 2 + 1,
   'môi trường không có trong pipeline vẫn xếp sau các môi trường đã biết')

/* ── board order: pinned status first, then the workflow ────────────────── */
const rank = (s: string | null) => (s ? statusRank(s, ENVS) : -1)
/** `statusName` is the card's laggard; `statuses` is every ticket it carries. */
const card = (key: string, ...names: string[]) => ({
  key,
  statusName: [...names].sort((a, b) => rank(a) - rank(b))[0] ?? null,
  statuses: names.map((n) => ({ name: n })),
})
const keys = (list: Array<{ key: string }>) => list.map((c) => c.key).join(' ')

const board = [
  card('A', 'VERIFIED ON DEVELOP'),
  card('B', 'COMMITED CODE FEATURE BRANCH'),
  card('C', 'READY TO TEST ON STAGING'),
  card('D', 'To Do'),
]
eq(keys(sortByStatus(board, '', rank)), 'D B A C', 'không ưu tiên: xếp theo thứ tự workflow')
eq(keys(sortByStatus(board, 'READY TO TEST ON STAGING', rank)), 'C D B A', 'trạng thái được chọn lên đầu')
eq(keys(sortByStatus(board, 'VERIFIED ON DEVELOP', rank)), 'A D B C', 'chọn cái khác thì cái đó lên đầu')
eq(sortByStatus(board, 'READY TO TEST ON STAGING', rank).length, board.length, 'không ẩn card nào')

// X carries a VERIFIED ticket but its laggard is COMMITED, so the board shows
// it as COMMITED. Both simpler rules were wrong on it, in opposite directions;
// it belongs between the cards that are verified and the ones that are not.
const mixed = [
  card('X', 'COMMITED CODE FEATURE BRANCH', 'VERIFIED ON DEVELOP'),
  card('Y', 'VERIFIED ON DEVELOP'),
  card('W', 'COMMITED CODE FEATURE BRANCH'),
  card('Z', 'To Do'),
]
eq(keys(sortByStatus(mixed, 'VERIFIED ON DEVELOP', rank)), 'Y X Z W',
   'Y thật sự verified lên đầu · X có một ticket verified nên đứng giữa · Z W không có gì verified')
eq(keys(sortByStatus(mixed, 'COMMITED CODE FEATURE BRANCH', rank)), 'X W Z Y',
   'chọn COMMITED thì hai card đang ở COMMITED lên đầu')
eq(keys(sortByStatus(mixed, 'To Do', rank)), 'Z X W Y', 'chọn To Do thì chỉ Z được nâng')
eq(keys(sortByStatus(mixed, 'READY TO TEST ON STAGING', rank)), 'Z X W Y',
   'chọn trạng thái không card nào có -> trở về thứ tự workflow')
eq(keys(sortByStatus(mixed, '', rank)), 'Z X W Y', 'không ưu tiên -> thuần thứ tự workflow')

// Ties keep the order they arrived in, so recency survives underneath.
const tied = [card('P', 'VERIFIED ON DEVELOP'), card('Q', 'VERIFIED ON DEVELOP')]
eq(keys(sortByStatus(tied, '', rank)), 'P Q', 'cùng trạng thái thì giữ nguyên thứ tự đến trước')

/* ── build đã ra mà ticket còn ở trạng thái đang làm ─────────────────────── */
eq(builtButNotTested('20260908090132', statusTone('COMMITED CODE FEATURE BRANCH')), true,
   'có build mà ticket còn COMMITED -> cảnh báo')
eq(builtButNotTested('20260908090132', statusTone('To Do')), true, 'To Do cũng cảnh báo')
eq(builtButNotTested('20260908090132', statusTone('READY TO TEST ON DEVELOP')), false,
   'đã chờ test rồi thì thôi')
eq(builtButNotTested('20260908090132', statusTone('VERIFIED ON DEVELOP')), false, 'đã verify thì thôi')
eq(builtButNotTested('20260908090132', statusTone('Done')), false, 'đã xong thì thôi')
eq(builtButNotTested('', statusTone('COMMITED CODE FEATURE BRANCH')), false,
   'chưa có build thì không cảnh báo — đây là điểm khác với cột "đã build" cũ')
eq(builtButNotTested('20260908090132', null), false, 'Jira không tra được thì im, không đoán')

/* ── Jira links, which may point at another site ────────────────────────── */
const BASE = 'https://ossworks.atlassian.net'
eq(jiraRefFromUrl('https://theboys2024.atlassian.net/browse/VTL-286'),
   { host: 'theboys2024.atlassian.net', key: 'VTL-286' }, 'a link to another site')
eq(jiraRefFromUrl('https://x.atlassian.net/jira/software/c/projects/VT/boards/1?selectedIssue=VT-9'),
   { host: 'x.atlassian.net', key: 'VT-9' }, 'a board link carrying the issue')
eq(jiraRefFromUrl('https://x.atlassian.net/secure/Dashboard.jspa'), null, 'a page naming no issue')
eq(hostOf(BASE), 'ossworks.atlassian.net', 'host of the base')
eq(jiraLookups(['VT-365'], { 'VT-365': 'https://ossworks.atlassian.net/browse/VT-17252' }, BASE),
   { 'VT-365': { host: 'ossworks.atlassian.net', key: 'VT-17252' } }, 'a pin renames the key asked for')
eq(jiraLookups(['VTL-286'], { 'VTL-286': 'https://theboys2024.atlassian.net/browse/VTL-286' }, BASE)['VTL-286'].host,
   'theboys2024.atlassian.net', 'a pin moves the lookup off site')
eq(jiraLinkFor('VT-2', { 'VT-1': 'https://a/1' }, BASE), BASE + '/browse/VT-2', 'other keys stay derived')
eq(parseJiraUrls('{"VT-1":""}', 'https://old/1', 'VT-1'), {}, 'an emptied entry clears the legacy value')
eq(serializeJiraUrls({ 'vt-1': ' https://a/1 ', 'VT-2': '  ' }), '{"VT-1":"https://a/1"}',
   'trims, uppercases, drops blanks')

/* ── notes, keys, misc ──────────────────────────────────────────────────── */
eq(parseNotes('- [x] a\n- b\nc'), [{ done: true, text: 'a' }, { done: false, text: 'b' }, { done: false, text: 'c' }],
   'tolerant on input')
eq(serializeNotes([{ done: false, text: ' keep ' }, { done: false, text: '' }]), '- [ ] keep',
   'blank rows are dropped on the way out')
eq(noteProgress(parseNotes('- [x] a\n- [ ] b')), { done: 1, total: 2 }, 'progress')
eq(parseIssueKeys('["VT-2"]', 'VT-1'), ['VT-1', 'VT-2'], 'the primary key comes first')
eq(shortRepo('atthetalk/viptalk-ios-x', ['atthetalk/viptalk-ios-x', 'atthetalk/viptalk-matrix-rust-sdk-ruma']),
   'ios-x', 'the common prefix is dropped')
eq(parseGitHubLink('https://github.com/o/r/pull/12'), { repo: 'o/r', prNumber: 12 }, 'a pull request URL')
eq(parseGitHubLink('o/r'), { repo: 'o/r' }, 'bare owner/name')
eq(parseEnvState('rubbish'), {}, 'a bad env blob is empty, not a crash')
eq(mineBy({ repo: 'o/r', name: 'x', committedAt: 0, login: 'me', email: '', prs: [], pr: null },
          { logins: ['ME'] }), 'login', 'identity by login, case-insensitive')
// Tên nhánh không còn là bằng chứng sở hữu: một tiền tố như `hir/` là thói quen
// đặt tên, và luật cũ nhận vơ mọi nhánh dưới tiền tố đó kể cả của người khác.
eq(mineBy({ repo: 'o/r', name: 'hir/task/x', committedAt: 0, login: 'ai-do', email: '', prs: [], pr: null },
          { logins: ['ME'] }), null, 'tiền tố nhánh không còn nhận vơ nhánh của người khác')

/* ── local state, which is about this machine and nothing else ──────────── */

{
  const side = (over: Record<string, unknown> = {}) => ({
    repo: 'atthetalk/viptalk-ios-x',
    branch: 'ctalk/bugfix/VT-526',
    localAhead: 0,
    localOnly: false,
    localPath: '',
    ...over,
  })
  const here = new Map([
    ['atthetalk/viptalk-ios-x#ctalk/bugfix/VT-526',
     { ahead: 0, onlyLocal: false, path: '/Repo/viptalk-ios-x' }],
  ])

  // The bug this exists for: a branch marked "chưa push" before it was pushed
  // kept the mark for ever, on a card that was showing its merged PR.
  eq(withLocalState([side({ localOnly: true })], here)[0].localOnly, false,
     'a pushed branch stops being reported as unpushed')
  eq(withLocalState([side({ localAhead: 7 })], here)[0].localAhead, 0,
     'and its ahead count comes back down')
  // Absent from every clone is "nothing to say", not "whatever it last was".
  eq(withLocalState([side({ localOnly: true, localPath: '/x' })], new Map())[0], side(),
     'a branch no clone has any more is reset, not left alone')
  eq(withLocalState([side({ localOnly: true })],
       new Map([['atthetalk/viptalk-ios-x#ctalk/bugfix/VT-526',
                 { ahead: 3, onlyLocal: true, path: '/Repo/viptalk-ios-x' }]]))[0].localAhead,
     3, 'a branch that really is unpushed keeps saying so')
  eq(withLocalState([side({ branch: '  ctalk/bugfix/VT-526  ', localOnly: true })], here)[0].localOnly,
     false, 'the branch name is trimmed before lookup')
  // Identity, so a caller can skip a pointless write.
  const settled = [side({ localPath: '/Repo/viptalk-ios-x' })]
  eq(withLocalState(settled, here) === settled, true, 'nothing changed, same array back')
  eq(withLocalState([side()], here) === undefined, false, 'a change gives a new array')
}

/* ── nhánh đã lấy bản mới của môi trường về chưa ────────────────────────── */
const NOW = ts('2026-09-23T08:00:00Z')
const fresh = (baseAt: number | null, behind: number | null, baseBranch = 'master') =>
  baseFreshness({ baseAt, behind, baseBranch }, NOW)

// Câu hỏi là nhị phân, và `behind === 0` trả lời nó mà không cần ngưỡng nào.
eq(fresh(ts('2026-09-23T07:00:00Z'), 0).upToDate, true, 'behind 0 -> đã up to date')
eq(fresh(ts('2026-09-23T07:00:00Z'), 0).text, 'đã có bản mới nhất của master',
   'và nói đúng tên nhánh gốc đã so')

// So với `master` thì số commit mới đọc được — đo thật: 0, 11, 62, 174. Cùng
// những nhánh ấy so với môi trường `ctalk/develop` ra 127, 137, 301, 501, và
// còn nói ngược: nhánh tách 1 ngày tụt 127, nhánh ngâm 145 ngày chỉ tụt 301.
eq(fresh(ts('2026-09-22T06:00:00Z'), 11).text, 'dựng trên master của hôm qua · tụt 11 commit',
   'tuổi đứng trước, số commit theo sau')
eq(fresh(ts('2026-05-01T12:00:00Z'), 174).days, 144, 'nhánh cổ thì tuổi nói ngay')
eq(fresh(ts('2026-09-23T01:00:00Z'), 5).text, 'dựng trên master của hôm nay · tụt 5 commit', 'cùng ngày')
eq(fresh(ts('2026-09-13T09:00:00Z'), 62).text, 'dựng trên master của 9 ngày trước · tụt 62 commit',
   'nhiều ngày thì đếm ngày')

// Repo không có `master` thì so với nhánh mặc định, và câu chữ phải nói đúng
// cái đã so chứ không mặc định ghi "master".
eq(fresh(ts('2026-09-22T06:00:00Z'), 3, 'main').text, 'dựng trên main của hôm qua · tụt 3 commit',
   'nói đúng nhánh gốc thật sự dùng')

// Chưa đo được khác hẳn với "đã up to date" — không được trả về true.
eq(fresh(null, null).upToDate, null, 'chưa đo -> null, không phải true')
eq(fresh(ts('2026-09-20T00:00:00Z'), null).text, '', 'thiếu behind thì không nói gì')
eq(fresh(null, 3).upToDate, null, 'thiếu baseAt cũng vậy')
eq(fresh(ts('2026-09-20T00:00:00Z'), 3, '').upToDate, null, 'không biết đã so với gì thì im')

// Ba trường này phải sống sót qua một vòng lưu–đọc. Bỏ sót `baseBranch` ở
// `parseCardSides` là đúng lỗi đã gặp: quét ghi đủ, DB có đủ, mà card im lặng.
const roundTrip = parseCardSides(
  serializeCardSides([{ ...sideAt('o/sdk', []), baseAt: 1790057579, behind: 0, baseBranch: 'master' }]),
  { repo: '', branch: '', prs: '', prNumber: null, prUrl: '', prState: '', prBase: '', envState: '', landedVia: '', branchGone: false, localAhead: 0, localOnly: false, localPath: '', branchUpdatedAt: null },
)[0]
eq([roundTrip.baseAt, roundTrip.behind, roundTrip.baseBranch], [1790057579, 0, 'master'],
   'baseAt/behind/baseBranch sống sót qua lưu–đọc')
eq(baseFreshness(roundTrip, NOW).upToDate, true, 'và đọc ra đúng kết luận')

// ── Nhánh môi trường không bao giờ là card ─────────────────────────────────
//
// Đúng cấu hình cột thật đang dùng: ba môi trường, mỗi cái ba cột. `ctalk/develop`
// từng lên board thành một card `no-ticket` vì feed sự kiện nhận nó là của người
// dùng — họ merge một PR vào nó qua giao diện GitHub, và GitHub ghi cú dời đầu
// nhánh thành PushEvent mang tên họ, dù commit đầu nhánh là của người khác.
{
  const st = (name: string, branch: string, reach: string) =>
    ({ name, branch, reach, expects: 'prog', phase: '' }) as unknown as StageConfig
  const stages: StageConfig[] = [
    st('đang code', '', 'queued'),
    st('review', '', 'queued'),
    st('develop', 'ctalk/develop', 'queued'),
    st('đã merge develop', 'ctalk/develop', 'merged'),
    st('đã build develop', 'ctalk/develop', 'built'),
    st('integration', 'develop', 'queued'),
    st('đã merge integration', 'develop', 'merged'),
    st('đã build integration', 'develop', 'built'),
    st('staging', 'staging', 'queued'),
    st('đã merge staging', 'staging', 'merged'),
    st('đã build staging', 'staging', 'built'),
    st('done', '', 'gone'),
  ]
  const envs = envBranchNames(stages)
  eq([...envs].sort(), ['ctalk/develop', 'develop', 'staging'], 'ba môi trường, mỗi cái một lần')
  eq(envs.has('ctalk/develop'), true, 'chính nhánh đã lọt lên board')
  // Cột `queued` và `built` cũng phải tính — `envSteps` chỉ lấy `merged`, mà
  // lọc theo mỗi `merged` thì vẫn đúng ở đây nhưng sai ngay khi ai đó bỏ cột
  // "đã merge" của một môi trường.
  eq(envBranchNames([st('develop', 'ctalk/develop', 'queued')]).has('ctalk/develop'), true,
     'một cột queued đơn độc vẫn khai được môi trường')
  // Nhánh việc thật thì không được đụng tới, kể cả khi tên chứa tên môi trường.
  for (const b of ['ctalk/bugfix/VT-451', 'ctalk/develop-fix', 'feature/develop'])
    eq(envs.has(b), false, `${b} vẫn là nhánh việc`)
  // Cột không khai nhánh (đang code / review / done) không được biến '' thành môi trường.
  eq(envs.has(''), false, 'cột không có nhánh không tạo ra môi trường rỗng')
}

/* ── task nhắm vào nhánh feature: liên kết hai chiều ────────────────────── */
//
// Có thật trên bảng: card task `implement_set_password_with_sso_account` mở PR
// #1635 nhắm vào `ctalk/feature/VT-2583_FR-4_…`, tức nhánh của card VT-2583.
// Quan hệ này đã nằm sẵn trong dữ liệu card, không phải hỏi GitHub thêm.
{
  const c = (id: number, key: string, repo: string, branch: string,
             prs: Array<{ base: string; state: string }> = []) =>
    ({ id, issueKey: key, title: `card ${id}`, sides: [{ repo, branch, prs }] })

  const feat = c(44, 'VT-2583', 'o/sdk', 'ctalk/feature/VT-2583_FR-4')
  const task = c(45, '', 'o/sdk', 'ctalk/task/impl',
                 [{ base: 'ctalk/feature/VT-2583_FR-4', state: 'OPEN' }])
  const all = [feat, task]

  const owners = ownersByBranch(all)
  eq(owners.get('o/sdk#ctalk/feature/VT-2583_FR-4')?.id, 44, 'nhánh feature trỏ về card giữ nó')
  eq(owners.get('o/sdk#ctalk/task/impl')?.id, 45, 'và nhánh task cũng vậy')
  // Khoá kèm repo: cùng tên nhánh ở hai repo là hai nhánh khác nhau.
  eq(owners.get('o/ios#ctalk/feature/VT-2583_FR-4'), undefined, 'không lẫn giữa hai repo')

  eq(inboundPrs(all, 'o/sdk', 'ctalk/feature/VT-2583_FR-4').map((x) => x.id), [45],
     'card feature thấy task đang nhắm vào mình')
  eq(inboundPrs(all, 'o/sdk', 'ctalk/task/impl').map((x) => x.id), [],
     'card task không có ai nhắm vào')
  eq(inboundPrs(all, 'o/ios', 'ctalk/feature/VT-2583_FR-4').map((x) => x.id), [],
     'khác repo thì không tính')

  // PR đã đóng hoặc đã merge không còn là việc đang chờ.
  for (const state of ['CLOSED', 'MERGED']) {
    const done = c(46, '', 'o/sdk', 'ctalk/task/x',
                   [{ base: 'ctalk/feature/VT-2583_FR-4', state }])
    eq(inboundPrs([feat, done], 'o/sdk', 'ctalk/feature/VT-2583_FR-4').map((x) => x.id), [],
       `PR ${state} không còn là "chờ vào"`)
  }
  // Card tự nhắm vào chính nhánh mình thì không tính là liên kết.
  const selfie = c(47, '', 'o/sdk', 'b', [{ base: 'b', state: 'OPEN' }])
  eq(inboundPrs([selfie], 'o/sdk', 'b').map((x) => x.id), [], 'không tự trỏ vào mình')
}

/* ── một Epic nhiều FR: mỗi nhánh một card ──────────────────────────────── */
//
// Có thật trên bảng: VT-2583 là một task cha 13 issue con, và các nhánh của nó
// đều mang mã **Epic** — `VT-2583_FR-4_change_password…` và
// `VT-2583_FR5_delete_system_notice`. Gom theo mã thì hai FR tranh nhau một
// chỗ, "tip mới nhất thắng", và FR thua biến mất khỏi bảng không một dòng nào.
{
  const of = (name: string) => extractIssueKeys(name, ['VT'])
  const FR4 = 'ctalk/feature/VT-2583_FR-4_change_password_sso_account'
  const FR5 = 'ctalk/feature/VT-2583_FR5_delete_system_notice'

  // Cả hai đánh vần ra cùng một mã — đây là gốc của chuyện.
  eq(of(FR4), ['VT-2583'], 'nhánh FR-4 đánh vần ra mã Epic')
  eq(of(FR5), ['VT-2583'], 'nhánh FR5 cũng vậy')

  // Đếm tên nhánh theo mã — luật quyết định có tách hay không.
  const namesPerKey = (names: string[]) => {
    const m = new Map<string, Set<string>>()
    for (const n of names)
      for (const k of of(n)) m.set(k, (m.get(k) ?? new Set<string>()).add(n))
    return m
  }
  const contested = (names: string[], k: string) => (namesPerKey(names).get(k)?.size ?? 0) > 1

  eq(contested([FR4, FR5], 'VT-2583'), true, 'hai tên nhánh cùng mã -> bị tranh, phải tách')
  eq(contested([FR4], 'VT-2583'), false, 'một nhánh một mã -> giữ nguyên, card mang mã')
  // Cùng một tên ở hai repo không phải "tranh": đó là hai nửa của một card.
  eq(contested([FR4, FR4], 'VT-2583'), false, 'cùng tên ở hai repo -> vẫn một card hai nửa')
}

/* ── nửa card chết trong một card nửa sống ─────────────────────────────── */
//
// Có thật: card VT-3136 có nửa iOS chạy tới staging, còn nửa SDK trỏ vào
// `ctalk/feature/VT-3011` — nhánh GitHub trả 404 — mà vẫn vẽ ba dòng "chưa tạo
// PR". Đọc ra là "việc chưa bắt đầu", trong khi sự thật là không còn nhánh nào.
{
  const side = (repo: string, branch: string, prs: typeof merged[] = []) => ({
    ...sideAt(repo, prs.map((p) => ({ number: p.number, url: '', state: p.state, base: p.baseRefName }))),
    repo,
    branch,
  })
  const gone = (names: string[]) => (s: { branch: string }) => names.includes(s.branch)

  // Nửa mất nhánh mà chưa từng có PR: gỡ hẳn, card trả về một nửa.
  const half = settleSides([side('o/ios', 'a', [merged]), side('o/sdk', 'b')], gone(['b']))
  eq(half.map((x) => x.repo), ['o/ios'], 'nửa mất nhánh và rỗng thì bị gỡ')

  // Nửa mất nhánh nhưng có PR: giữ, vì đó là hồ sơ việc đã xong.
  const kept = settleSides([side('o/ios', 'a'), side('o/sdk', 'b', [merged])], gone(['b']))
  eq(kept.map((x) => x.repo), ['o/ios', 'o/sdk'], 'nửa mất nhánh mà có PR thì giữ lại hồ sơ')
  eq(kept.find((x) => x.repo === 'o/sdk')?.branchGone, true, 'và vẫn được đóng dấu đã mất')

  // Mọi nửa đều mất và đều rỗng: không gỡ nửa cuối, để đường "dọn card" lo.
  const all = settleSides([side('o/ios', 'a'), side('o/sdk', 'b')], gone(['a', 'b']))
  eq(all.length, 2, 'mất sạch thì không gỡ — card trống rỗng còn tệ hơn')
  eq(all.every((x) => x.branchGone), true, 'nhưng cả hai đều mang dấu đã mất')

  // Nhánh còn sống thì không ai bị đụng tới.
  const none = settleSides([side('o/ios', 'a'), side('o/sdk', 'b')], () => false)
  eq(none.map((x) => x.branchGone), [false, false], 'nhánh còn sống thì giữ nguyên')
}


/* ── card nào được phép tự gỡ khỏi bảng ────────────────────────────────── */
//
// Gỡ card là thao tác duy nhất ở đây phá huỷ được thứ không dựng lại được từ
// git: ghi chú người dùng tự gõ, bản build đã đối chiếu với App Store Connect,
// PR đã ghim. Nên luật "nhánh không còn ở đâu thì gỡ card" phải dừng lại trước
// mọi card còn mang một trong số đó.
{
  const base = { body: '', builds: [] as unknown[], githubPinned: false, sides: [{ prs: [] as unknown[] }] }

  eq(cardIsEmpty(base), true, 'card trắng: gỡ được')
  eq(cardIsEmpty({ ...base, body: 'nhớ hỏi QC' }), false, 'có ghi chú thì không gỡ')
  // Khoảng trắng không phải ghi chú — nếu tính là có thì luật không bao giờ chạy.
  eq(cardIsEmpty({ ...base, body: '   \n  ' }), true, 'toàn khoảng trắng vẫn là trắng')
  eq(cardIsEmpty({ ...base, builds: [{}] }), false, 'có bản build thì không gỡ')
  eq(cardIsEmpty({ ...base, githubPinned: true }), false, 'card đã ghim thì không gỡ')
  eq(cardIsEmpty({ ...base, sides: [{ prs: [{}] }] }), false, 'có PR thì không gỡ')
  // Một nửa trắng không cứu được nửa kia: card là một đơn vị.
  eq(cardIsEmpty({ ...base, sides: [{ prs: [] }, { prs: [{}] }] }), false,
     'chỉ cần một nửa còn PR là cả card phải giữ')
  eq(cardIsEmpty({ ...base, sides: [{ prs: [], pinned: true }] }), false,
     'nửa đã ghim thì không gỡ')
  eq(cardIsEmpty({ ...base, sides: [] }), true, 'không nửa nào thì không có gì để mất')
}


/* ── card nào bị phép quét gỡ hẳn ──────────────────────────────────────── */
//
// Thật: card 55 trỏ vào `ctalk/bugfix/VT-3825_VT-3762`, người dùng đổi tên
// nhánh thành `ctalk/bugfix/VT-3825`. Nhánh cũ biến mất ở cả GitHub lẫn clone —
// đúng diện "gỡ" — nhưng cùng lần quét đó lại tìm ra nhánh mới cho chính card
// ấy. Gỡ nó đi là xoá đúng cái card vừa được chữa.
{
  const card = (id: number, branches: string[], extra: Record<string, unknown> = {}) => ({
    id,
    body: '',
    builds: [] as unknown[],
    githubPinned: false,
    sides: branches.map((b) => ({
      repo: 'o/ios', branch: b, prs: [] as unknown[], localOnly: false, localPath: '',
    })),
    ...extra,
  })
  const vanished = (names: string[]) => (s: { branch: string }) => names.includes(s.branch)
  const none = new Set<number>()

  eq(dropCards([card(1, ['a'])], vanished(['a']), none).map((c) => c.id), [1],
     'nhánh biến mất ở cả hai nơi, card trắng: gỡ')
  eq(dropCards([card(1, ['a'])], vanished([]), none).map((c) => c.id), [],
     'nhánh còn thì không gỡ')
  // Điều kiện hay bị bỏ quên nhất, và là chính ca đổi tên nhánh.
  eq(dropCards([card(1, ['a'])], vanished(['a']), new Set([1])).map((c) => c.id), [],
     'card đang được trỏ sang nhánh mới thì không gỡ, dù nhánh cũ đã biến mất')
  eq(dropCards([card(1, ['a'], { body: 'ghi chú' })], vanished(['a']), none).length, 0,
     'card có ghi chú thì không gỡ — để đường dọn tay lo')
  // Một nửa còn sống là cả card còn sống: nửa kia có thể là việc đã release.
  eq(dropCards([card(1, ['a', 'b'])], vanished(['a']), none).length, 0,
     'chỉ một nửa biến mất thì chưa gỡ')
  eq(dropCards([card(1, ['a', 'b'])], vanished(['a', 'b']), none).map((c) => c.id), [1],
     'cả hai nửa biến mất thì gỡ')
  eq(dropCards([card(1, [])], vanished(['a']), none).length, 0,
     'card không trỏ vào nhánh nào thì không ai kết luận được gì về nó')
}


/* ── bấm merge PR không phải là push ───────────────────────────────────── */
//
// Thật: `pinkc0cb` tạo `feature/release-2026-11-08`; người dùng merge PR #1885
// từ nhánh resolve của họ vào đó. Feed ghi một PushEvent lên nhánh ấy với
// `head` = merge commit của #1885, và luật push nhận nhánh của người khác.
{
  const R = 'atthetalk/viptalk-ios-x'
  const ev = (type: string, branch: string, extra: Record<string, string> = {}) => ({
    type, repo: R, branch, ...extra,
  })
  const feed = [
    ev('CreateEvent', 'ctalk/task/release-2026-11-08', { refType: 'branch' }),
    ev('PushEvent', 'ctalk/task/release-2026-11-08', { head: 'aaa' }),
    ev('PushEvent', 'feature/release-2026-11-08', { head: 'cb6afdf6' }),
    ev('PushEvent', 'ctalk/feature/VT-1', { head: 'bbb' }),
  ]

  eq(pushHeadsToCheck(feed), [
    { repo: R, oid: 'cb6afdf6' },
    { repo: R, oid: 'bbb' },
  ], 'chỉ hỏi push lên nhánh mình không tạo — nhánh tự tạo thì push gì cũng vẫn là của mình')

  eq([...pushedBranches(feed, new Set(['cb6afdf6']))].sort(), [
    `${R}#ctalk/feature/VT-1`,
    `${R}#ctalk/task/release-2026-11-08`,
  ], 'push là merge commit của PR thì không nhận nhánh đích')

  eq([...pushedBranches(feed, new Set())].length, 3,
     'hỏi GitHub không được thì mọi push vẫn tính như trước')

  eq([...pushedBranches([
    ev('PushEvent', 'feature/x', { head: 'merge1' }),
    ev('PushEvent', 'feature/x', { head: 'real2' }),
  ], new Set(['merge1']))], [`${R}#feature/x`],
     'còn một lần push thật thì vẫn là nhánh mình đụng tay vào')

  eq(pushHeadsToCheck([ev('PushEvent', 'a', { head: 'x' }), ev('PushEvent', 'b', { head: 'x' })]).length, 1,
     'một commit chỉ hỏi một lần')
}


/* ── đổi tên nhánh, hay card đã chết ───────────────────────────────────── */
//
// Thật: card 69 sinh ra từ `ctalk/task/resolve_VT-4279_ctalk-develop` — nhánh
// resolve, không có mã riêng nên card khoá theo nhánh và `issueKey` rỗng. Nhánh
// merge xong bị xoá trên remote, và luật "nhánh biến mất ⇒ đổi tên" trỏ card
// sang `ctalk/feature/VT-4279`: nhánh của card VT-4350, đang sống, chưa bao giờ
// là của nó. Nhánh resolve chết thì card resolve phải vỡ theo.
{
  const card = (extra: Record<string, unknown> = {}) => ({
    issueKey: 'VT-1',
    githubPinned: false,
    sides: [{ repo: 'o/ios', branch: 'a' }],
    ...extra,
  })
  const vanished = (names: string[]) => (s: { branch: string }) => names.includes(s.branch)

  eq(isRenamedCard(card(), vanished(['a'])), true,
     'card có mã, nhánh biến mất ở cả hai nơi: đúng ca đổi tên')
  eq(isRenamedCard(card(), vanished([])), false, 'nhánh còn thì không có gì đổi tên')
  eq(isRenamedCard(card({ githubPinned: true }), vanished(['a'])), false,
     'ghim là quyết định tay, phép quét không trỏ lại')
  // Chính ca card 69.
  eq(isRenamedCard(card({ issueKey: '' }), vanished(['a'])), false,
     'card khoá theo nhánh: nhánh mất là card xong, không đi chiếm nhánh khác')
  eq(isRenamedCard(card({ issueKey: '   ' }), vanished(['a'])), false,
     'mã toàn khoảng trắng cũng là không có mã')
  eq(isRenamedCard(card({ sides: [] }), vanished(['a'])), false,
     'card không trỏ vào nhánh nào thì không kết luận được gì')
  eq(isRenamedCard(card({ sides: [{ repo: 'o/ios', branch: 'a' }, { repo: 'o/sdk', branch: 'b' }] }),
                   vanished(['a'])), false,
     'một nửa còn sống thì chưa phải đổi tên')
}


/* ── đổi tên nhánh thì danh sách ticket theo nhánh mới ─────────────────── */
//
// Thật: nhánh `ctalk/bugfix/VT-3825_VT-3762` đổi thành `ctalk/bugfix/VT-3825`.
// Card học cả hai mã từ chính tên nhánh cũ, nên giữ `VT-3762` là giữ một thứ
// không còn ai nói ra nữa.
{
  eq(keysAfterRename(['VT-3825', 'VT-3762'], ['VT-3825', 'VT-3762'], ['VT-3825']), ['VT-3825'],
     'mã chỉ có ở tên nhánh cũ thì bỏ')
  // Luật gốc vẫn phải đúng: phép quét không được xoá mã người dùng tự gõ.
  eq(keysAfterRename(['VT-3825', 'VT-9'], ['VT-3825'], ['VT-3825']), ['VT-3825', 'VT-9'],
     'mã không đến từ tên nhánh thì giữ, dù nhánh mới không nhắc tới')
  eq(keysAfterRename(['VT-1'], ['VT-1'], ['VT-2']), ['VT-2'],
     'đổi hẳn sang ticket khác: mã cũ đi, mã mới vào')
  eq(keysAfterRename(['VT-1', 'VT-2'], ['VT-1', 'VT-2'], ['VT-2', 'VT-1']), ['VT-1', 'VT-2'],
     'chỉ đổi thứ tự trong tên nhánh thì không đổi gì')
  // Nửa kia của card vẫn đánh vần mã đó thì mã đó còn sống.
  eq(keysAfterRename(['VT-1', 'VT-2'], ['VT-1', 'VT-2'], ['VT-1', 'VT-2']), ['VT-1', 'VT-2'],
     'nhánh mới vẫn nhắc cả hai thì giữ cả hai')
  eq(keysAfterRename([], [], ['VT-7']), ['VT-7'], 'card chưa có mã nào thì nhận mã của nhánh mới')
}

/* ── quy tắc Git của team: tên nhánh (mục 1, 5) ──────────────────────── */
//
// Nguồn: Confluence "Git & Task Management Rules". Mỗi dòng ở đây là một dòng
// trong bảng của tài liệu.
{
  eq(branchSlug('[CTALK][spt 69] Sửa Video Call đang đổ chuông'), 'sua-video-call-dang',
     'mô tả: không dấu, viết thường, bỏ tag ngoặc vuông, tối đa 4 từ')
  eq(branchSlug('CLONE - [CTALK] Per-request Signature For Trusted Device'), 'per-request-signature-trusted-device',
     'mô tả: bỏ CLONE -, bỏ từ đệm (for), từ có gạch nối tính là một')
  eq(kindOfType('Story'), 'feature', 'Story là feature')
  eq(kindOfType('Bug'), 'bugfix', 'Bug là bugfix')
  eq(kindOfType('Improve'), 'task', 'Improve đi nhánh task/')
  eq(branchName('ctalk', 'feature', 'vt-100', 'Video call'), 'ctalk/feature/VT-100_video-call',
     'feature mang mô tả, nối bằng _, mã viết hoa')
  eq(branchName('ctalk', 'bugfix', 'VT-245', 'Fix avatar'), 'ctalk/bugfix/VT-245', 'bugfix chỉ có mã')
  eq(branchName('hir', 'hotfix', 'VT-301'), 'hir/hotfix/VT-301', 'hotfix chỉ có mã')
  eq(resolveBranchName('ctalk', 'VT-245', 'ctalk/develop'), 'ctalk/resolve/VT-245_ctalk-develop',
     'resolve: / trong nhánh đích thành -')

  const envs = { integration: 'ctalk/develop', hotfix: 'staging', trunk: 'master' }
  const bug = branchSuggestions('ctalk', { key: 'VT-245', summary: 'Fix avatar', type: 'Bug', subtask: false, parent: null }, envs)
  eq(bug.map((s) => [s.name, s.from, s.into]),
     [['ctalk/bugfix/VT-245', 'master', 'ctalk/develop'], ['ctalk/hotfix/VT-245', 'master', 'staging']],
     'bug: bugfix vào ctalk/develop, hotfix vào staging là lựa chọn thứ hai')
  eq(bug[0]!.command, 'git fetch origin\ngit checkout -b ctalk/bugfix/VT-245 origin/master',
     'lệnh tạo nhánh tách từ origin/master mới nhất')

  const sub = branchSuggestions('ctalk', {
    key: 'VT-101', summary: 'Call UI', type: 'Sub-task', subtask: true,
    parent: { key: 'VT-100', summary: 'Video call', type: 'Story' },
  }, envs)
  eq([sub[0]!.name, sub[0]!.from, sub[0]!.into],
     ['ctalk/task/VT-101', 'ctalk/feature/VT-100_video-call', 'ctalk/feature/VT-100_video-call'],
     'task con của feature: tách từ nhánh cha, PR vào nhánh cha, đứng đầu')
  eq(sub[1]!.name, 'ctalk/feature/VT-100_video-call', 'làm thẳng trên nhánh cha là lựa chọn thứ hai')

  const subOfBug = branchSuggestions('ctalk', {
    key: 'VT-246', summary: 'iOS', type: 'Sub-task', subtask: true,
    parent: { key: 'VT-245', summary: 'Fix avatar', type: 'Bug' },
  }, envs)
  eq(subOfBug.map((s) => s.name), ['ctalk/bugfix/VT-245', 'ctalk/hotfix/VT-245', 'ctalk/task/VT-246'],
     'task con của bug: nhánh bugfix của cha đứng đầu')

  const fr = { key: 'VT-4551', summary: '[CTALK] Per-request Signature For Trusted Device' }
  const taskInFr = branchSuggestions('ctalk', { key: 'VT-4739', summary: 'x', type: 'Task', subtask: false, parent: null, epic: fr }, envs)
  eq(taskInFr.map((s) => [s.name, s.from, s.into]),
     [['ctalk/task/VT-4739', 'ctalk/feature/VT-4551_per-request-signature-trusted-device', 'ctalk/feature/VT-4551_per-request-signature-trusted-device'],
      ['ctalk/task/VT-4739', 'master', 'ctalk/develop']],
     'task trong FR: task con của nhánh feature FR đứng đầu, nhánh riêng từ master thứ hai')
  const bugInFr = branchSuggestions('ctalk', { key: 'VT-9', summary: 'x', type: 'Bug', subtask: false, parent: null, epic: fr }, envs)
  eq(bugInFr.map((s) => s.label), ['Bugfix', 'Hotfix (lỗi production)', 'Task con của FR VT-4551'], 'bug trong FR: bugfix riêng đứng đầu')
  const epicItself = branchSuggestions('ctalk', { key: 'VT-4551', summary: fr.summary, type: 'Epic', subtask: false, parent: null, epic: null }, envs)
  eq(epicItself[0]!.name, 'ctalk/feature/VT-4551_per-request-signature-trusted-device', 'FR (Epic) chính nó: nhánh feature có mô tả')
  const fb = 'ctalk/feature/VT-4551_per-request-signature-trusted-device'
  eq(epicItself.map((s) => [s.name, s.from, s.into]),
     [[fb, 'master', 'ctalk/develop'], ['ctalk/task/VT-4551_mo-ta-ngan', fb, fb]],
     'FR: nhánh feature và đúng một nhánh task trên nó — không mỗi ticket con một nhánh')

  eq(guessTeam(['hir/feature/VT-1', 'hir/task/VT-2', 'ctalk/task/VT-3', 'feature/x']), 'hir', 'team: đa số thắng')
  eq(guessTeam([]), 'ctalk', 'team mặc định ctalk')
}

/* ── quy tắc Git của team: rebase hay merge master (mục 2) ───────────── */
{
  const ENVS = ['ctalk/develop', 'develop', 'staging']
  const base = (o: Partial<SyncInput>): SyncInput => ({
    branch: 'ctalk/bugfix/VT-245', behind: 12, base: 'master', prs: [],
    envBranches: ENVS, arrivedEnvs: [], openChildPrs: 0, ...o,
  })
  eq(syncAdvice(base({ behind: 0 })), null, 'đã có bản mới nhất thì không có gì phải làm')
  eq(syncAdvice(base({ behind: null })), null, 'chưa đo được thì im')
  eq(syncAdvice(base({}))?.action, 'rebase', 'chưa từng merge vào ctalk/develop: rebase')
  eq(syncAdvice(base({}))?.commands, 'git fetch origin\ngit rebase origin/master\ngit push --force-with-lease',
     'rebase đẩy bằng --force-with-lease, không --force')
  eq(syncAdvice(base({ prs: [{ base: 'ctalk/develop', state: 'OPEN' }] }))?.action, 'rebase',
     'PR vào ctalk/develop còn mở chưa phải là đã merge')
  eq(syncAdvice(base({ prs: [{ base: 'ctalk/develop', state: 'MERGED' }] }))?.action, 'merge',
     'đã merge vào ctalk/develop: merge master')
  eq(syncAdvice(base({ arrivedEnvs: ['ctalk/develop'] }))?.action, 'merge',
     'nội dung đã tới ctalk/develop qua đường khác (resolve) cũng tính là đã merge')
  eq(syncAdvice(base({ branch: 'ctalk/feature/VT-100_x', openChildPrs: 2 }))?.action, 'wait-children',
     'nhánh cha còn task con đang mở PR: chưa rebase')
  eq(syncAdvice(base({ branch: 'ctalk/feature/VT-100_x', openChildPrs: 2, prs: [{ base: 'ctalk/develop', state: 'MERGED' }] }))?.action,
     'wait-children', 'nhánh cha đã vào ctalk/develop mà còn task con mở: vẫn đợi merge hết rồi mới merge master')

  const child = base({ branch: 'ctalk/task/VT-101', prs: [{ base: 'ctalk/feature/VT-100_x', state: 'OPEN' }] })
  eq(syncAdvice(child)?.action, 'into-parent', 'task con: không sync master, merge vào nhánh cha trước')
  eq(syncAdvice(child)?.commands, '', 'task con: không có lệnh rebase nào')
  eq(syncAdvice(base({ branch: 'ctalk/task/VT-101', prs: [{ base: 'ctalk/feature/VT-100_x', state: 'MERGED' }] }))?.action,
     'rebase', 'task con đã merge vào cha thì không còn chờ cha')
  eq(syncAdvice(base({ branch: 'ctalk/resolve/VT-245_ctalk-develop' })), null, 'nhánh resolve không sync')
}

/* ── checklist PR theo môi trường ────────────────────────────────────── */
//
// Kiểm theo đúng chữ của tài liệu bản 6, không theo thói quen hiện tại trên
// GitHub (quyết định của người dùng). Số approve không kiểm.
{
  const ENVS = ['ctalk/develop', 'develop', 'staging']
  eq(routeOf('ctalk/bugfix/VT-1', 'ctalk/develop', ENVS), 'integration', 'nhánh làm việc vào ctalk/develop')
  eq(routeOf('ctalk/hotfix/VT-1', 'staging', ENVS), 'hotfix', 'hotfix đi thẳng staging')
  eq(routeOf('ctalk/feature/VT-1_x', 'develop', ENVS), 'env', 'nhánh làm việc vào develop vẫn là PR môi trường (luật upstream)')
  eq(routeOf('ctalk/feature/VT-2323_x', 'staging', ENVS), 'env', 'nhánh làm việc thẳng vào staging (#2037) là PR môi trường')
  eq(routeOf('ctalk/develop', 'develop', ENVS), 'env', 'môi trường → môi trường là PR của Tech Lead')
  eq(routeOf('ctalk/task/VT-2', 'ctalk/feature/VT-1_x', ENVS), 'parent', 'task con vào nhánh cha')
  eq(envHead('develop', ENVS), 'ctalk/develop', 'PR môi trường vào develop đi từ ctalk/develop')
  eq(envHead('staging', ENVS), 'develop', 'PR môi trường vào staging đi từ develop')

  // Đúng dạng project.yml thật của repo iOS (đọc ngày 14/11).
  const yml = 'packages:\n  # Element/Matrix dependencies\n  MatrixRustSDK:\n    url: https://github.com/atthetalk/viptalk-matrix-rust-components-swift\n    exactVersion: 2026.11.13-ctalkdev.1\n    # path: ../x\n  Compound:\n    path: compound-ios\n'
  eq(sdkVersionFromProjectYml(yml), '2026.11.13-ctalkdev.1', 'đọc exactVersion của MatrixRustSDK')
  eq(sdkVersionMatches('2026.11.13-ctalkdev.1', 'ctalk/develop'), true, 'ctalk/develop cần -ctalkdev.N')
  eq(sdkVersionMatches('2026.11.13-dev.1', 'ctalk/develop'), false, '-dev không phải -ctalkdev')
  eq(sdkVersionMatches('2026.11.13-stag.2', 'staging'), true, 'staging cần -stag.N')
  eq(sdkVersionMatches('2026.11.08', 'master'), true, 'master không hậu tố')
  eq(sdkVersionMatches('2026.11.08-dev.1', 'master'), false, 'master có hậu tố là sai')
  eq(sdkVersionMatches('2026.11.08', 'ctalk/feature/x'), null, 'nhánh thường: không có luật phiên bản')

  eq(titlePattern({ route: 'integration', base: 'ctalk/develop' }).re.test('[CTalk] Fix avatar not updating (VT-245)'), true, 'tiêu đề ctalk/develop đúng tài liệu')
  eq(titlePattern({ route: 'integration', base: 'ctalk/develop' }).re.test('[CTalk] fix: VT-5503 | User avatar'), false, 'kiểu cũ trên GitHub bị đánh trượt')
  eq(titlePattern({ route: 'integration', base: 'ctalk/develop' }).re.test('[CTalk] Video call UI (VT-101, VT-102)'), true, 'nhiều mã task')
  eq(titlePattern({ route: 'hotfix', base: 'staging' }).re.test('[Staging][Hotfix] Fix payment timeout (VT-301)'), true, 'tiêu đề hotfix')
  eq(titlePattern({ route: 'parent', base: 'ctalk/feature/VT-100_video-call' }).re.test('[Feature] Add video call UI'), true, 'task con: mã không bắt buộc')
  eq(titlePattern({ route: 'parent', base: 'ctalk/bugfix/VT-245' }).sample.startsWith('[Bugfix]'), true, 'prefix theo loại nhánh cha')
  eq(titlePattern({ route: 'env', base: 'staging' }).re.test('[Staging] Release 14/11'), true, 'PR môi trường staging')

  eq(expectedLabel('integration', 'ctalk/task/VT-311'), 'type:improve', 'task/* mang label type:improve')
  eq(expectedLabel('parent', 'ctalk/task/VT-311'), null, 'task con → nhánh cha không gắn label')
  eq(expectedLabel('env', 'develop'), null, 'PR môi trường không gắn label')
  eq(labelAdvice('integration', 'ctalk/bugfix/VT-1').label, 'type:bugfix', 'gợi ý label theo nhánh bugfix')
  eq(labelAdvice('parent', 'ctalk/task/VT-2').label, null, 'task con → nhánh cha: gợi ý không gắn label')
  eq(labelAdvice('integration', 'ctalk/task/resolve_VT-1_ctalk_develop').label, null, 'resolve: giữ label nhánh gốc, không đoán')

  eq(branchNameOk('ctalk/feature/VT-100_video-call'), true, 'feature có mô tả')
  eq(branchNameOk('ctalk/feature/VT-4279'), true, 'mô tả là tùy: feature không mô tả vẫn đúng')
  eq(branchNameOk('ctalk/bugfix/VT-245'), true, 'bugfix chỉ có mã')
  eq(branchNameOk('ctalk/bugfix/VT-245_fix-avatar'), true, 'mô tả là tùy: bugfix có mô tả vẫn đúng')
  eq(branchNameOk('ctalk/task/VT-100_call-ui'), true, 'task con không có mã mượn mã cha + mô tả')
  eq(branchNameOk('hir/bugfix/vt-4643-notification'), false, 'mã task phải viết hoa, nối bằng _')
  eq(branchNameProblem('ctalk/feature/VT-4551'), '', 'feature không mô tả: không lỗi')
  eq(branchNameProblem('ctalk/feature/VT-1_Video Call').startsWith('mô tả (tùy)'), true, 'mô tả sai dạng: nói đúng lỗi')
  eq(branchNameProblem('hir/bugfix/vt-4643').startsWith('sau hir/bugfix/ phải là mã task'), true, 'mã viết thường')
  eq(branchNameProblem('feature/VT-1').startsWith('phải bắt đầu bằng ctalk/'), true, 'thiếu team')
  eq(branchNameProblem('ctalk/feature/VT-1_video-call'), '', 'đúng thì không có lỗi')

  // PR #1929: task con mở PR vào nhánh feature, bậc ctalk/develop trống.
  const sub = [{ branch: 'ctalk/feature/VT-2323_x', state: 'OPEN' }, { branch: 'ctalk/develop', state: '' }, { branch: 'develop', state: '' }]
  eq(defaultBase(sub), 'ctalk/feature/VT-2323_x', 'mở thẳng PR đang mở, không mở bậc trống')
  eq(defaultBase([{ branch: 'ctalk/develop', state: 'MERGED' }, { branch: 'develop', state: '' }]), 'develop', 'không có PR mở: bậc đầu chưa có PR')
  eq(defaultBase([]), '', 'không có bậc nào')

  eq(commitProblem('fix(chat): fix avatar not updating\n\nRef: VT-245'), '', 'commit đúng format')
  eq(commitProblem('feat: VT-4279 | scope media'), '', 'type không scope vẫn đúng')
  eq(commitProblem('Update file'), 'dòng đầu không theo `type(scope): mô tả`', 'thiếu type')
  eq(commitProblem('fix: done.'), 'dòng đầu kết thúc bằng dấu chấm', 'chấm cuối câu')
  eq(commitProblem('fix: x\nRef: VT-1'), 'thiếu dòng trống trước `Ref:`', 'Ref cần dòng trống phía trước')
  eq(commitProblem("Merge branch 'master' into x"), '', 'commit merge không bị soi format')

  eq(isUncountedFile('ElementX.xcodeproj/project.pbxproj'), true, 'pbxproj không tính')
  eq(isUncountedFile('ElementX/Resources/Assets.xcassets/a.imageset/a.png'), true, 'asset không tính')
  eq(isUncountedFile('ElementX/Sources/Generated/Strings.swift'), true, 'code generate không tính')
  eq(isUncountedFile('ElementX/Sources/App.swift'), false, 'code thường có tính')

  const ctx = (o: Partial<ChecklistContext>): ChecklistContext => ({
    repo: 'o/ios', head: 'ctalk/bugfix/VT-245', base: 'ctalk/develop', route: 'integration',
    behind: 0, sdkVersion: '2026.11.13-ctalkdev.1', issueKeys: ['VT-245'], ...o,
  })
  const pr = (o: Partial<PrFacts>): PrFacts => ({
    number: 1, url: 'u', state: 'OPEN', title: '[CTalk] Fix avatar not updating (VT-245)',
    body: 'https://x.atlassian.net/browse/VT-245', labels: ['type:bugfix'], mergeable: 'MERGEABLE', ci: 'SUCCESS',
    additions: 10, deletions: 0, changedFiles: 1, files: [{ path: 'a.swift', additions: 10, deletions: 0 }], commits: ['fix: x'], ...o,
  })
  const st = (items: ReturnType<typeof buildChecklist>, id: string) => items.find((i) => i.id === id)?.state
  const ids = (items: ReturnType<typeof buildChecklist>) => items.map((i) => i.id)

  const good = buildChecklist(ctx({}), pr({}))
  eq(good.filter((i) => i.kind === 'auto' && i.state !== 'ok').map((i) => i.id), [], 'PR đúng mọi luật: mọi mục tự kiểm đều đạt')
  eq(ids(good).some((i) => i.startsWith('ios-')), false, 'không lặp checklist của PR template iOS')
  eq(ids(good).some((i) => /approv/.test(i)), false, 'không có mục approve')

  const none = buildChecklist(ctx({}), null)
  eq(st(none, 'title'), 'wait', 'chưa có PR: tiêu đề đợi')
  eq(st(none, 'sync-master'), 'ok', 'chưa có PR vẫn kiểm được sync master')
  eq(st(none, 'sdk-version'), 'ok', 'chưa có PR vẫn kiểm được phiên bản SDK')

  eq(st(buildChecklist(ctx({ behind: 12 }), null), 'sync-master'), 'fail', 'tụt master là chưa đạt')
  eq(st(buildChecklist(ctx({ sdkVersion: '2026.11.13-dev.1' }), null), 'sdk-version'), 'fail', 'SDK sai môi trường')
  eq(st(buildChecklist(ctx({}), pr({ labels: ['pr-bugfix'] })), 'label'), 'fail', 'label pr-bugfix không phải type:bugfix')
  eq(st(buildChecklist(ctx({}), pr({ labels: ['type:bugfix', 'type:feature'] })), 'label'), 'fail', 'hai label type là sai')
  eq(st(buildChecklist(ctx({}), pr({ mergeable: 'CONFLICTING' })), 'conflict'), 'fail', 'conflict')
  eq(buildChecklist(ctx({}), pr({ mergeable: 'CONFLICTING' })).find((i) => i.id === 'conflict')?.detail?.includes('ctalk/resolve/VT-245_ctalk-develop'), true,
     'conflict chỉ đúng tên nhánh resolve')
  eq(st(buildChecklist(ctx({}), pr({ ci: 'FAILURE' })), 'ci'), 'fail', 'CI đỏ')
  eq(st(buildChecklist(ctx({}), pr({ body: '' })), 'body-jira'), 'fail', 'mô tả thiếu link Jira')

  const feature = ctx({ head: 'ctalk/feature/VT-100_video-call', issueKeys: ['VT-100'] })
  const fpr = pr({ title: '[CTalk] Video call (VT-100)', labels: ['type:feature'], commits: ['feat(call): add ui', 'WIP'] })
  eq(st(buildChecklist(feature, fpr), 'commits'), 'fail', 'feature merge commit: soi từng commit')
  eq(buildChecklist(feature, fpr).find((i) => i.id === 'merge-method')?.text, 'Bấm Merge commit (không squash)', 'feature dùng Merge commit')
  eq(ids(good).includes('commits'), false, 'bugfix squash: không soi từng commit')

  const child = buildChecklist(ctx({ head: 'ctalk/task/VT-101', base: 'ctalk/feature/VT-100_video-call', route: 'parent',
    parentBranch: 'ctalk/feature/VT-100_video-call', sdkVersion: '2026.11.13-ctalkdev.1' }), pr({ state: 'MERGED', labels: [] }))
  eq(ids(child).includes('sdk-version'), false, 'PR vào nhánh cha: không kiểm phiên bản SDK')
  eq(ids(child).includes('label'), false, 'PR vào nhánh cha: không gắn label')
  eq(st(child, 'delete-branch'), 'fail', 'task con merge rồi mà nhánh còn: phải xoá')

  const envPr = buildChecklist(ctx({ head: 'ctalk/develop', base: 'develop', route: 'env', behind: null, sdkVersion: '2026.11.13-ctalkdev.1' }),
    pr({ title: '[Develop] Sync CTalk sprint 45', labels: [] }))
  eq(st(envPr, 'sdk-version'), 'fail', 'PR môi trường vào develop mà SDK còn -ctalkdev')
  eq(st(envPr, 'title'), 'ok', 'tiêu đề [Develop]')
  eq(ids(envPr).includes('branch-name'), false, 'PR môi trường: không soi tên nhánh')

  const hot = buildChecklist(ctx({ head: 'ctalk/hotfix/VT-301', base: 'staging', route: 'hotfix', sdkVersion: '2026.11.13-stag.1', issueKeys: ['VT-301'] }), null)
  eq(['hotfix-staging-clean', 'hotfix-scope', 'body-hotfix'].every((i) => ids(hot).includes(i)), true, 'hotfix có đủ mục riêng')
}

/* ── Gợi ý tiêu đề PR ─────────────────────────────────────────── */
{
  eq(cleanSummary('[CTALK][iOS] Sửa crash khi vào room.'), 'Sửa crash khi vào room', 'bỏ thẻ Jira đầu và dấu chấm cuối')
  eq(cleanSummary('  Gọi   video  '), 'Gọi video', 'gom khoảng trắng')

  const iss = (key: string, summary = '') => ({ key, summary, url: `https://j/browse/${key}` })
  const fr = { key: 'VT-4551', summary: '[CTALK] Per-request Signature For Trusted Device' }
  eq(suggestPrTitle({ route: 'integration', head: 'ctalk/task/VT-4739', base: 'ctalk/develop', issues: [iss('VT-4739', 'CLONE - [CTALK] Task con')], feature: fr }),
    '[CTalk] Per-request Signature For Trusted Device (VT-4739)', 'thân tiêu đề lấy từ FR, mã vẫn là của task')
  eq(suggestPrTitle({ route: 'integration', head: 'ctalk/task/implement_dpop', base: 'ctalk/develop', issues: [], feature: fr }),
    '[CTalk] Per-request Signature For Trusted Device (VT-4551)', 'task không mã thì dùng mã FR')
  eq(suggestPrBody({ route: 'integration', head: 'ctalk/task/VT-4739', issues: [iss('VT-4739'), iss('VT-5225')], feature: iss('VT-4551', '[CTALK] Per-request Signature'), sdkPrs: ['o/sdk#496'], sdkVersion: '2026.11.15-ctalktask.1' }),
    '## Summaries\n\n- Jira: [VT-4739](https://j/browse/VT-4739), [VT-5225](https://j/browse/VT-5225)\n- FR: [VT-4551](https://j/browse/VT-4551) — Per-request Signature\n- <thay đổi chính, mỗi dòng một ý>\n\n## SDK Reference\n\n- o/sdk#496\n- MatrixRustSDK `2026.11.15-ctalktask.1`',
    'mô tả: Summaries có Jira + FR, SDK Reference có PR SDK + phiên bản')
  eq(suggestPrBody({ route: 'integration', head: 'ctalk/task/resolve_VT-1_ctalk-develop', issues: [iss('VT-1')] }),
    '## Summaries\n\n- Jira: [VT-1](https://j/browse/VT-1)\n- Replaces #… (review threads answered there)\n- <thay đổi chính, mỗi dòng một ý>',
    'nhánh resolve có dòng Replaces, repo không SDK thì không có SDK Reference')
  eq(suggestPrBody({ route: 'env', head: 'ctalk/develop', issues: [iss('VT-1')] }), '', 'PR môi trường không gợi ý mô tả')
  eq(suggestPrBody({ route: 'integration', head: 'ctalk/resolve/VT-1_ctalk-develop', issues: [iss('VT-1')], changes: ['Show A'], replaces: [530, 532], settled: '## Đã review ở PR trước\n- point' }),
    '## Summaries\n\n- Jira: [VT-1](https://j/browse/VT-1)\n- Replaces #530, #532 (review threads answered there)\n- Show A\n\n## Đã review ở PR trước\n- point',
    'nhánh resolve: Replaces điền số PR thật, mục đã chốt ở cuối')
  eq(suggestPrBody({ route: 'integration', head: 'ctalk/resolve/VT-1_develop', issues: [iss('VT-1')], changes: ['Show A'], replaces: [] }),
    '## Summaries\n\n- Jira: [VT-1](https://j/browse/VT-1)\n- Show A',
    'nhánh resolve không thay PR nào: không có dòng Replaces')
  eq(changesFromCommits([
    'feat(task): VT-5225 | VT-5660 | Send tasks through the send queue\n\nRef: VT-5225',
    "Merge branch 'master' into ctalk/feature/VT-1",
    'fix(ui): show read-only fields undimmed.\n\n- Keep Task Details open after an update\n- Ref: VT-1',
    'fix(ui): Show read-only fields undimmed',
  ]).join(' / '),
    'Send tasks through the send queue / Show read-only fields undimmed / Keep Task Details open after an update',
    'thay đổi từ commit: bỏ type, mã task, merge, Ref, trùng; lấy gạch đầu dòng ở thân')
  eq(suggestPrBody({ route: 'integration', head: 'ctalk/task/VT-1', issues: [iss('VT-1')], changes: ['Show A', 'Hide B'] }),
    '## Summaries\n\n- Jira: [VT-1](https://j/browse/VT-1)\n- Show A\n- Hide B', 'có thay đổi thì thay dòng chờ điền')
  eq(suggestSquashMessage({ route: 'parent', head: 'ctalk/task/implement_dpop', parentBranch: 'ctalk/feature/VT-4551', issues: [], feature: { key: 'VT-4551', summary: '[CTALK] Per-request Signature For Trusted Device' } }),
    'feat: Per-request Signature For Trusted Device\n\nRef: VT-4551', 'squash: task con vào nhánh feature → feat, Ref mã FR')
  eq(suggestSquashMessage({ route: 'integration', head: 'ctalk/bugfix/VT-245', issues: [iss('VT-245', '[CTALK] Fix avatar not updating')] }),
    'fix: Fix avatar not updating\n\nRef: VT-245', 'squash: bugfix → fix')
  eq(suggestSquashMessage({ route: 'integration', head: 'ctalk/task/VT-9', issues: [iss('VT-9', 'A '.repeat(60))] }).split('\n')[0].length <= 72, true, 'squash: dòng đầu ≤ 72 ký tự')
  const t1 = suggestPrTitle({ route: 'integration', head: 'ctalk/bugfix/VT-1', base: 'ctalk/develop', issues: [iss('VT-1', '[CTALK] Sửa avatar')] })
  eq(t1, '[CTalk] Sửa avatar (VT-1)', 'tiêu đề PR làm việc')
  eq(titlePattern({ route: 'integration', base: 'ctalk/develop' }).re.test(t1), true, 'tiêu đề gợi ý qua được kiểm tra format')

  const t2 = suggestPrTitle({ route: 'integration', head: 'x', base: 'ctalk/develop', issues: [iss('VT-1', 'Sửa A'), iss('VT-2')] })
  eq(t2, '[CTalk] Sửa A (VT-1, VT-2)', 'nhiều mã task')
  eq(titlePattern({ route: 'integration', base: 'ctalk/develop' }).re.test(t2), true, 'nhiều mã vẫn đúng format')

  eq(suggestPrTitle({ route: 'integration', head: 'x', base: 'ctalk/develop', issues: [], fallback: 'Tiêu đề card' }),
    '[CTalk] Tiêu đề card (VT-…)', 'thiếu mã thì để VT-… lộ ra')
  eq(suggestPrTitle({ route: 'integration', head: 'x', base: 'ctalk/develop', issues: [iss('VT-9')], fallback: 'Card' }),
    '[CTalk] Card (VT-9)', 'Jira không có summary thì dùng tiêu đề card')

  const hot = suggestPrTitle({ route: 'hotfix', head: 'ctalk/hotfix/VT-301', base: 'staging', issues: [iss('VT-301', 'Crash login')] })
  eq(hot, '[Staging][Hotfix] Crash login (VT-301)', 'tiêu đề hotfix')
  eq(titlePattern({ route: 'hotfix', base: 'staging' }).re.test(hot), true, 'tiêu đề hotfix đúng format')

  const sub = suggestPrTitle({ route: 'parent', head: 'ctalk/task/VT-101', base: 'ctalk/feature/VT-100_call', parentBranch: 'ctalk/feature/VT-100_call', issues: [iss('VT-101', 'Màn hình gọi')] })
  eq(sub, '[Feature] Màn hình gọi (VT-101)', 'task con vào nhánh feature')
  eq(titlePattern({ route: 'parent', base: 'ctalk/feature/VT-100_call', parentBranch: 'ctalk/feature/VT-100_call' }).re.test(sub), true, 'task con đúng format')

  const env = suggestPrTitle({ route: 'env', head: 'ctalk/develop', base: 'develop', issues: [], date: new Date(2026, 10, 15) })
  eq(env, '[Develop] ctalk/develop → develop 15/11/2026', 'tiêu đề PR môi trường')
  eq(titlePattern({ route: 'env', base: 'develop' }).re.test(env), true, 'PR môi trường đúng format')

  // Nhánh làm việc PR thẳng vào môi trường: gợi ý theo việc, không theo nhánh.
  const direct = suggestPrTitle({ route: 'env', direct: true, head: 'ctalk/feature/VT-4551_sig', base: 'develop', issues: [iss('VT-4551', 'Per-request Signature For Trusted Device')] })
  eq(direct, '[Develop] Per-request Signature For Trusted Device (VT-4551)', 'nhánh làm việc vào develop: tiêu đề theo task')
  eq(titlePattern({ route: 'env', base: 'develop' }).re.test(direct), true, 'nhánh làm việc vào develop đúng format')
  eq(suggestPrBody({ route: 'env', direct: true, head: 'ctalk/feature/VT-4551_sig', issues: [iss('VT-4551')], changes: ['Sign each request'] }).includes('- Jira: [VT-4551]'), true, 'nhánh làm việc vào môi trường có mô tả')


}

/* ── conflict: nhánh resolve theo mục 5 ─────────────────────────────── */
{
  const p = resolvePlan({ route: 'integration', head: 'ctalk/bugfix/VT-245', base: 'ctalk/develop', issueKeys: [] })
  eq(p?.branch, 'ctalk/resolve/VT-245_ctalk-develop', 'resolve: mã task từ tên nhánh, đích làm phẳng')
  eq(p?.commands.split('\n')[1], 'git checkout -b ctalk/resolve/VT-245_ctalk-develop origin/ctalk/bugfix/VT-245', 'resolve: tách từ nhánh gốc')
  eq(resolvePlan({ route: 'integration', head: 'hir/feature/VT-400_profile', base: 'ctalk/develop', issueKeys: ['VT-400'] })?.branch,
     'hir/resolve/VT-400_ctalk-develop', 'resolve: giữ team của nhánh gốc, bỏ mô tả')
  eq(resolvePlan({ route: 'hotfix', head: 'ctalk/hotfix/VT-301', base: 'staging', issueKeys: [] })?.branch, 'ctalk/resolve/VT-301_staging', 'resolve hotfix vào staging')
  eq(resolvePlan({ route: 'parent', head: 'ctalk/task/VT-2', base: 'ctalk/feature/VT-1', issueKeys: [] }), null, 'task con conflict nhánh cha: không cần resolve')
}

/* ── nhánh resolve giữ label của nhánh gốc ──────────────────────────── */
{
  const all = ['ctalk/feature/VT-4551_per-request-signature', 'ctalk/task/VT-4551_x', 'hir/feature/VT-4551', 'ctalk/resolve/VT-4551_ctalk-develop']
  eq(originOfResolve('ctalk/resolve/VT-4551_ctalk-develop', all), 'ctalk/feature/VT-4551_per-request-signature', 'resolve: nhánh gốc cùng team, cùng mã')
  eq(originOfResolve('ctalk/feature/VT-4551', all), '', 'không phải resolve thì không có nhánh gốc')
  eq(labelAdvice('integration', 'ctalk/resolve/VT-4551_ctalk-develop', 'ctalk/feature/VT-4551_per-request-signature').label, 'type:feature',
     'resolve của feature giữ type:feature')
  eq(labelAdvice('integration', 'ctalk/resolve/VT-9_ctalk-develop').label, null, 'không tìm ra nhánh gốc thì không đoán label')
}

/* ── phiên bản SDK chỉ kiểm khi PR đổi project.yml ──────────────────── */
{
  // Thật: PR #1976 từ nhánh feature tách master (`2026.11.15`) vào ctalk/develop,
  // không đổi project.yml — develop giữ `…-ctalkdev.1`, không có gì sai.
  const base = { repo: 'o/ios', head: 'ctalk/feature/VT-2323_x', base: 'ctalk/develop', route: 'integration' as const,
    behind: 0, sdkVersion: '2026.11.15', issueKeys: ['VT-2323'] }
  const st = (sdkChanged?: boolean) => buildChecklist({ ...base, sdkChanged }, null).find((i) => i.id === 'sdk-version')?.state
  eq(st(false), 'ok', 'PR không đổi project.yml thì không bắt lỗi phiên bản nguồn')
  eq(st(true), 'fail', 'PR đổi project.yml thì phiên bản phải đúng môi trường đích')
  eq(st(undefined), 'fail', 'không biết PR có đổi không thì kiểm như cũ')
}

/* ── nhánh làm việc gõ tay vào môi trường bị báo sai đích ──────────── */
{
  const ctx = (head: string) => ({ repo: 'o/ios', head, base: 'develop', route: 'env' as const,
    behind: null, sdkVersion: null, issueKeys: [], envFrom: 'ctalk/develop' })
  const item = (head: string) => buildChecklist(ctx(head), null).find((i) => i.id === 'env-source')
  eq(item('cxp/bugfix/fix-unitest')?.state, 'warn', 'nhánh làm việc PR vào develop: cảnh báo, không chặn (luật upstream)')
  eq(item('ctalk/develop'), undefined, 'ctalk/develop → develop là PR môi trường đúng')
}

/* ── bản build chỉ ghi tên FR, không mã, không số ───────────────────── */
{
  // Thật, 25/11: build develop 20261125095920 ghi "CTalk: FR Defect Detection
  // & Fixing - iPhone Duo / iOS 27"; card VT-2323 mang summary Jira.
  const card = (id: number, title: string) => ({ id, issueKeys: ['VT-' + id], title, sides: [{ branch: 'x' }] })
  const duo = card(2323, '[CTALK][iOS Lite] Defect Detection & Fixing – iPhone Duo / iOS 27')
  const other = card(4553, 'VT 4553 refresh token')
  const note = '- CTalk: FR Defect Detection & Fixing - iPhone Duo / iOS 27'
  eq(workName(duo.title), workName('FR Defect Detection & Fixing - iPhone Duo / iOS 27'), 'nhãn, chữ FR, kiểu gạch nối không tính')
  eq(cardsInBuild([duo, other], B(note), P).map((c) => c.id), [2323], 'ghi chú chỉ có tên FR khớp đúng card')
  eq(cardsInBuild([duo, card(9, duo.title)], B(note), P).map((c) => c.id), [], 'hai card trùng tên thì không gắn')
  eq(cardsInBuild([card(1, 'Fix bug')], B('- CTalk: Fix bug'), P).map((c) => c.id), [], 'tên quá ngắn không khớp')
}

/* ── task bug vào nhánh feature: tên task, commit fix ─────────────── */
{
  const fr = { key: 'VT-4551', summary: '[CTALK] Per-request Signature For Trusted Device' }
  const bug = { key: 'VT-6469', summary: '[iOS] Face ID prompts twice on unlock', url: 'u', type: 'Bug' }
  const task = { ...bug, type: 'Task' }
  const p = { route: 'parent' as const, head: 'ctalk/task/VT-6469_face-id-prompts', base: 'ctalk/feature/VT-4551_x',
    parentBranch: 'ctalk/feature/VT-4551_x', feature: fr }
  eq(suggestPrTitle({ ...p, issues: [bug] }), '[Feature] Face ID prompts twice on unlock (VT-6469)', 'task bug: tiêu đề lấy tên task')
  eq(suggestPrTitle({ ...p, issues: [task] }), '[Feature] Per-request Signature For Trusted Device (VT-6469)', 'task thường: vẫn lấy FR')
  eq(suggestSquashMessage({ ...p, issues: [bug] }).split('\n')[0], 'fix: Face ID prompts twice on unlock', 'task bug: commit fix')
  eq(suggestSquashMessage({ ...p, issues: [task] }).split('\n')[0].startsWith('feat:'), true, 'task thường vào feature: feat')
}

/* ── tiêu đề theo commit ──────────────────────────────────────────── */
{
  // Thật, 26/11: VT-6469 (Bug) "Verify FaceID 3 lần mới vào được Homechat…",
  // nhánh có đúng một commit.
  const h = commitHeadline(['fix: skip auth-protected items when listing keychain keys'])
  eq(h, { text: 'Skip auth-protected items when listing keychain keys', type: 'fix' }, 'bỏ type, viết hoa đầu, giữ loại')
  eq(commitHeadline(["Merge branch 'x'", 'chore: tidy', 'feat(auth): add biometric gate\n\nRef: VT-1'])?.text, 'Add biometric gate',
     'bỏ merge, ưu tiên commit fix/feat')
  eq(commitHeadline(['update things'])?.type, '', 'commit không theo mục 3 thì không có loại')
  eq(commitHeadline([]), null, 'không có commit')
  const p = { route: 'parent' as const, head: 'ctalk/task/VT-6469_face-id-prompts', base: 'ctalk/feature/VT-4551_x',
    parentBranch: 'ctalk/feature/VT-4551_x', issues: [{ key: 'VT-6469', summary: 'Verify FaceID 3 lần', url: 'u', type: 'Bug' }] }
  eq(suggestPrTitle({ ...p, text: h!.text }), '[Feature] Skip auth-protected items when listing keychain keys (VT-6469)', 'tiêu đề theo commit')
  eq(suggestSquashMessage({ ...p, text: h!.text, type: h!.type }),
     'fix: Skip auth-protected items when listing keychain keys\n\nRef: VT-6469', 'squash theo commit')
}

/* ── task con đã gộp vào nhánh cha ──────────────────────────────────── */
{
  // Thật, 26/11: VT-6469 (Bug QC) sửa trên ctalk/task/VT-6469_face-id-prompts
  // rồi PR vào nhánh feature của VT-4551 — card VT-4551 không hề biết.
  const card = { issueKeys: ['VT-4551'], sides: [{ repo: 'o/ios', branch: 'ctalk/feature/VT-4551_per-request-signature' }] }
  const into = new Map([['o/ios#ctalk/feature/VT-4551_per-request-signature', [
    { number: 2010, head: 'ctalk/task/VT-6469_face-id-prompts', title: '[Feature] Skip auth-protected items (VT-6469)' },
    { number: 2001, head: 'ctalk/develop', title: 'Sync develop' },
    { number: 1990, head: 'ctalk/task/VT-4551_x', title: '[Feature] Per-request signature (VT-4551)' },
    { number: 1985, head: 'ctalk/task/implement_dpop_sign', title: 'implement dpop sign' },
  ]]])
  const keysOf = (t: string) => [...t.matchAll(/VT-\d+/g)].map((m) => m[0])
  const got = mergedChildren(card, into, ['ctalk/develop', 'develop', 'staging'], keysOf)
  eq(got.map((c) => [c.number, c.keys]), [[2010, ['VT-6469']]],
     'chỉ giữ PR mang mã khác mã card; bỏ PR từ môi trường, PR không mã')
  eq(parseMergedChildren(serializeMergedChildren(got)), got, 'lưu rồi đọc lại y nguyên')
  eq(parseMergedChildren(''), [], 'cột trống là danh sách rỗng')
  const cb = { 'VT-6469': [{ branch: 'ctalk/develop', build: '20261126101010', at: 1 }], 'VT-1': [] }
  eq(parseChildBuilds(serializeChildBuilds(cb)), { 'VT-6469': cb['VT-6469'] }, 'bản build task con: lưu rồi đọc lại, bỏ mã rỗng')
  eq(parseChildBuilds('hỏng'), {}, 'cột hỏng thì rỗng')
}

/* ── PR vào môi trường theo luật upstream (pr-rules.ts), chốt 05/12 ───── */
{
  // Thật, 28/11: PR #2037 ctalk/feature/VT-2323_defect-fixing-ios27-bug → staging.
  const head = 'ctalk/feature/VT-2323_defect-fixing-ios27-bug'
  const ctx = { repo: 'o/ios', head, base: 'staging', route: 'env' as const, behind: 0, sdkVersion: null, issueKeys: ['VT-2323'], envFrom: 'develop' }
  const items = buildChecklist(ctx, null)
  eq(items.find((i) => i.id === 'env-source')?.state, 'warn', 'nhánh làm việc vào staging: cảnh báo "thường đi từ develop"')
  eq(expectedLabel('env', head), null, 'PR môi trường không gắn label')
  eq(items.some((i) => i.id === 'label'), false, 'PR lên staging: không có mục label')
  eq(expectedLabel('hotfix', 'ctalk/hotfix/VT-1'), 'type:hotfix', 'hotfix vào staging gắn type:hotfix')
  eq(expectedLabel('integration', head), 'type:feature', 'vào ctalk/develop vẫn type:feature')
  eq(usesSquash('env', head), false, 'PR môi trường dùng Merge commit')
  eq(resolvePlan(ctx)?.branch, 'ctalk/resolve/VT-2323_staging', 'nhánh làm việc PR thẳng vào staging: gợi ý nhánh resolve')
  eq(resolvePlan({ ...ctx, head: 'ctalk/feature/VT-4551_per-request-signature', base: 'develop', issueKeys: [] })?.branch, 'ctalk/resolve/VT-4551_develop', 'feature PR thẳng vào develop: gợi ý nhánh resolve')
  eq(resolvePlan({ ...ctx, head: 'ctalk/develop', base: 'develop' }), null, 'PR giữa hai môi trường không gợi ý nhánh resolve')
  eq(resolvePlan({ ...ctx, head: 'ctalk/resolve/VT-2323_staging' }), null, 'chính nó là nhánh resolve: không gợi ý thêm')
  eq(buildChecklist({ ...ctx, localConflicts: ['project.yml'] }, null).find((i) => i.id === 'conflict')?.detail?.includes('ctalk/resolve/VT-2323_staging'), true, 'mục conflict trỏ tới nhánh resolve')
}

/* ── một nhánh, một hàng quét (VT-6444 ra hai card, 03/12) ──────────── */
{
  const NAME = 'ctalk/feature/VT-6444_missing-messages'
  const IOS = 'atthetalk/viptalk-ios-x'
  const SDK = 'atthetalk/viptalk-matrix-rust-sdk-ruma'
  const side = (repo: string) => ({ repo, branch: NAME, prs: [], envState: '', landedVia: '', branchGone: false, localAhead: 0, localOnly: false, localPath: '' })
  const row = (o: { first: string; key: string; noteId: number | null; action: 'create' | 'fill' | 'match'; sides: string[] }) =>
    ({
      branch: { repo: o.first, name: NAME, committedAt: 0, login: '', email: '', prs: [], pr: null },
      issueKey: o.key,
      action: o.action,
      noteId: o.noteId,
      currentBranch: '',
      currentStage: '',
      stage: '',
      issueKeys: ['VT-6444'],
      title: 'VT 6444 missing messages',
      envState: {},
      landedVia: '',
      sides: o.sides.map(side),
    }) as unknown as Parameters<typeof dedupePlanRows>[0][number]

  // Lúc chưa có card: một hàng theo mã (iOS đầu), một hàng theo nhánh (SDK đầu).
  const fresh = dedupePlanRows([
    row({ first: SDK, key: '', noteId: null, action: 'create', sides: [SDK] }),
    row({ first: IOS, key: 'VT-6444', noteId: null, action: 'create', sides: [IOS, SDK] }),
  ])
  eq(fresh.length, 1, 'hai hàng cùng nhánh → một hàng, một card')
  eq(fresh[0].sides.map((x) => x.repo), [IOS, SDK], 'giữ hàng đủ hai nửa')
  eq(fresh[0].issueKey, 'VT-6444', 'giữ mã chính')

  // Đã có card: cả hai hàng cùng trỏ card 125.
  const known = dedupePlanRows([
    row({ first: SDK, key: '', noteId: 125, action: 'fill', sides: [IOS, SDK] }),
    row({ first: IOS, key: 'VT-6444', noteId: 125, action: 'fill', sides: [IOS, SDK] }),
  ])
  eq(known.length, 1, 'cùng card → một hàng')

  // Hàng "tạo mới" trùng nhánh với hàng đã có card → ghi vào card đó.
  const merged = dedupePlanRows([
    row({ first: SDK, key: '', noteId: 127, action: 'fill', sides: [SDK] }),
    row({ first: IOS, key: 'VT-6444', noteId: null, action: 'create', sides: [IOS, SDK] }),
  ])
  eq([merged.length, merged[0].noteId, merged[0].action], [1, 127, 'fill'], 'không tạo card thứ hai khi đã có card trên nhánh')

  // Nhánh khác tên thì không đụng nhau.
  const other = row({ first: IOS, key: 'VT-4551', noteId: null, action: 'create', sides: [IOS] })
  other.branch = { ...other.branch, name: 'ctalk/task/VT-4551_x' }
  other.sides = [{ ...other.sides[0], branch: 'ctalk/task/VT-4551_x' }]
  eq(dedupePlanRows([fresh[0], other]).length, 2, 'nhánh khác giữ hàng riêng')
}

console.log(bad ? `\n${bad}/${n} FAILED` : `\nall ${n} ok`)
process.exit(bad ? 1 : 0)
