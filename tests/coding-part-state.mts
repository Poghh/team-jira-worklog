/**
 * Each part's review state (part-state): what it is read against (the base), whether "Góp ý phần này" makes sense
 * again (a change of the user's own), and where each reviewer point stands — written at each event. And the
 * prompts that carry a point's talk to the agent word for word.
 *
 * Run: npx tsx tests/coding-part-state.mts
 */
import { type PartStates, apply, applyTurn, askKind, canApprove, freshBatch, initState, lastAskKind, migrate, needsReview, next, pointStatus, pointsLeft, undoPart } from '@/lib/modules/coding/part-state'
import { POINT_RULES, continueMark, fixIdsOf, isPointAsk, partTalkText, partThreads, pointIdsOf, pointTalkText, talkIdsOf, talksByPoint } from '@/lib/modules/coding/point-talks'
import { notApplied, parseSectionMessage, sectionMessage, withheldNote, withheldParts } from '@/lib/modules/coding/sections'
import { DOC_COMMENT_RULE, DOC_REVIEW_SCHEMA, REVIEW_SCHEMA } from '@/lib/modules/coding/model'
import { type DocFindings, reopenFixed, resolvePoint } from '@/lib/modules/coding/doc-findings'
import { docHash } from '@/lib/modules/coding/doc-storage'
import { hunks, revertHunks } from '@/lib/modules/coding/line-diff'

let n = 0
let bad = 0
const eq = (a: unknown, b: unknown, m: string) => {
  n++
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    bad++
    console.log('FAIL', m, '\n  got: ', JSON.stringify(a), '\n  want:', JSON.stringify(b))
  }
}
/** The part reads differently from its base: what the page shows as changed. */
const diff = (s: PartStates, title: string, body: string) => s[title]!.base.hash !== docHash(body.trim())

const A0 = '## A\nmột\nhai'
const A1 = '## A\nmột\nHAI'
const A2 = '## A\nmột\nHAI\nba'
const B0 = '## B\nbốn'
const B1 = '## B\nbốn năm'
const fix = (id: string) => `Sửa theo góp ý ${id} của reviewer: tiêu đề\nnội dung`
const partOf = (id: string) => ({ R1: 'A', R2: 'A', R3: 'B' })[id]

// ── stage, hand edit, approve ─────────────────────────────────────────
let s: PartStates = { A: initState(A0, 100) }
s = apply(s, 'A', { type: 'handEdit', body: A1, at: 110 })
eq([needsReview(s.A), s.A!.by, diff(s, 'A', A1)], [true, 'hand', true], 'sửa tay: của người dùng, có chỗ đổi, Góp ý hiện lại')
s = apply(s, 'A', { type: 'stage', body: A1, at: 120 })
eq([needsReview(s.A), diff(s, 'A', A1), s.A!.base.why, s.A!.base.at], [false, false, 'stage', 120], 'bấm Góp ý: bản hiện tại thành gốc, hết chỗ đổi, Góp ý ẩn')
s = apply(s, 'A', { type: 'handEdit', body: A2, at: 130 })
eq([needsReview(s.A), diff(s, 'A', A2)], [true, true], 'sửa tay sau khi bấm Góp ý: Góp ý hiện lại')
s = apply(s, 'A', { type: 'handEdit', body: A1, at: 140 })
eq([needsReview(s.A), diff(s, 'A', A1), s.A!.by ?? null], [false, false, null], 'sửa tay về đúng bản gốc: không còn gì đổi')

// ── a turn fixing the reviewer's points ───────────────────────────────
s = { A: initState(A1, 200), B: initState(B0, 200) }
const turn = (asks: Array<{ title?: string; text: string }>, after: Record<string, string>, settled: string[] = [], inherit?: 'request' | 'points' | 'none') =>
  applyTurn(s, { from: 300, at: 310, asks, inherit, before: { A: A1, B: B0 }, after: { A: A1, B: B0, ...after }, settled }, partOf)
let t = turn([{ title: 'A', text: fix('R1') }], { A: A2 })
eq([needsReview(t.A), t.A!.by, diff(t, 'A', A2), t.A!.base.body], [false, 'request', true, A1], 'agent sửa theo góp ý: không phải thay đổi của người dùng, vẫn so với bản gốc')
eq(t.A!.points.R1, { status: 'fixed', at: 310, parts: ['A'] }, 'điểm được nhờ sửa: đã sửa, kèm phần đã đổi và lúc sửa')
t = turn([{ title: 'A', text: fix('R1') }], { A: A2 }, ['R1', 'R3'])
eq([t.A!.points.R1?.status, t.B!.points.R3], ['fixed', { status: 'fixed', at: 310, parts: ['A'] }], 'agent báo settled: điểm của phần khác cũng đã sửa, ghi ở phần của nó')
t = turn([{ title: 'A', text: fix('R1') }], { A: A2 }, ['R2'])
eq([t.A!.points.R1?.status, t.A!.points.R2?.status], ['open', 'fixed'], 'agent báo settled mà không có điểm được nhờ: điểm đó còn mở')
t = turn([{ title: 'A', text: fix('R1') }], {})
eq(t.A!.points.R1?.status, 'open', 'nhờ sửa mà agent không đổi gì, không báo settled: còn mở')
t = turn([{ title: 'A', text: fix('R1') }], {}, ['R1'])
eq(t.A!.points.R1, { status: 'fixed', at: 310, parts: [] }, 'agent không đổi chữ nào mà báo đã xử lý: đã sửa, không có phần nào để xem')
t = turn([{ title: 'A', text: `Về góp ý R1 của reviewer: tiêu đề\nnội dung\nÝ của tôi: sao vậy?\n(Đây là trao đổi về góp ý này: …)` }], { A: A2 })
eq([t.A!.points.R1 ?? null, needsReview(t.A)], [null, false], 'chỉ trao đổi về góp ý: không tự đóng, không phải thay đổi của người dùng')

// Fixed where the point is felt: neither part is the user's own words — the other one shows it changed ("along").
t = turn([{ title: 'A', text: fix('R1') }], { A: A2, B: B1 })
eq([needsReview(t.A), needsReview(t.B), t.B!.along, t.A!.points.R1?.parts], [false, false, ['A'], ['A', 'B']], 'sửa lan sang phần khác: hiện là đã đổi theo A, không bật Góp ý; góp ý trỏ tới cả hai phần')

// ── a new ask of the user's ───────────────────────────────────────────
t = turn([{ title: 'A', text: 'Thêm dòng ba' }], { A: A2 })
eq([needsReview(t.A), t.A!.by], [true, 'request'], 'nhờ agent sửa điều mới: thay đổi của người dùng, Góp ý hiện lại')
t = turn([{ text: 'Đổi tên X thành Y cả tài liệu' }], { A: A2, B: B1 })
eq([needsReview(t.A), needsReview(t.B)], [false, false], 'tin chung (chat): agent đổi theo lời nhờ, không bật Góp ý ở từng phần')

// ── not the user's own: undo notes, the loop, retries ─────────────────
eq([askKind('[Gửi lại chỗ sửa] App chưa…'), askKind('[Gửi lại đủ phần] Bản…'), askKind('[Hoàn tác] Tôi đã…'), askKind('[Sửa theo review] …'), askKind('[Đầu vào đổi] …'), askKind('[Người dùng tự sửa]\n…'), askKind(fix('R1')), askKind('(Nối tiếp trao đổi về góp ý R6)\nsửa đi'), askKind('Thêm dòng')], ['retry', 'retry', 'none', 'none', 'none', 'none', 'points', 'points', 'request'], 'loại lời nhờ')
// The Mockup step puts its pictures in: an app-made change, not one the reviewer looks at again.
eq(askKind('[Mockup chốt] Ảnh UI thật đã chốt (docs/mockups/):\n- Màn «A»: mockups/a.png'), 'none', 'chèn ảnh mockup không cần review lại')
eq(askKind('[Code review — vòng 1] Module Code review đã review trang Confluence của tài liệu này và nêu 5 điểm cần sửa:'), 'none', 'vòng Code review trên Confluence không cần review lại phần')
// "Nhờ AI sửa" on an impact warning: the part follows another — no review again either.
eq(askKind('Phần này cần sửa cho khớp sau khi sửa «Translation»: thiếu tiêu đề hộp thoại\nXem lại và sửa cho khớp (bỏ nếu thật sự không còn cần).'), 'none', 'sửa theo cảnh báo ảnh hưởng không cần review lại')
// A change request applied to a part: changed (by the CR), not the user's own wording to review again.
{
  const st = next(initState('A cũ', 1), { type: 'agentOnRequest', body: 'A mới', at: 2, cr: 'CR-04' })
  eq([st.ownChange, st.cr, needsReview(st)], [false, 'CR-04', false], 'đổi theo CR không cần review lại phần')
  eq(needsReview(next(initState('A cũ', 1), { type: 'agentOnRequest', body: 'A mới', at: 2 })), true, 'yêu cầu của người dùng thì cần review lại')
  // A clean "Review & xác nhận": the part no longer asks for its own review; the diff against the base stays.
  const own = next(initState('A cũ', 1), { type: 'agentOnRequest', body: 'A mới', at: 2 })
  const ok = next(own, { type: 'confirmed', at: 3 })
  eq([needsReview(ok), ok.base.body, ok.by], [false, 'A cũ', 'request'], 'review & xác nhận sạch thì hết cần góp ý phần')
}
// "Góp ý phần này" only after the user's own words in this part's box (or a hand edit) — nothing else turns it on.
{
  const A0 = 'A cũ', A1 = 'A mới', B0 = 'B cũ', B1 = 'B mới'
  const run = (asks: Array<{ title?: string; text: string }>) => applyTurn({ A: initState(A0, 1), B: initState(B0, 1) }, { from: 2, at: 3, asks, before: { A: A0, B: B0 }, after: { A: A1, B: B1 }, settled: [] }, () => undefined)
  const typed = run([{ title: 'A', text: 'Thêm dòng ba' }])
  eq([needsReview(typed.A), needsReview(typed.B)], [true, false], 'gõ trong ô phần A: A cần góp ý; B đổi theo thì không')
  eq([needsReview(run([{ text: 'Đổi chữ banner' }]).A)], [false], 'tin ở chat chung: không bật Góp ý phần này')
  eq([needsReview(run([{ title: 'A', text: '[CR-04] Bỏ BR7' }]).A), needsReview(run([{ title: 'A', text: '[Thẻ lạ] việc của app' }]).A)], [false, false], 'tin có thẻ của app gắn vào phần: không bật')
}
t = turn([{ text: '[Sửa theo review] R1 …' }], { A: A2 })
eq([needsReview(t.A), t.A!.by], [false, 'ai'], 'vòng tự review & sửa: không phải thay đổi của người dùng')
t = turn([{ title: 'A', text: '[Gửi lại chỗ sửa] App chưa áp dụng…' }], { A: A2 }, [], 'points')
eq(needsReview(t.A), false, 'app gửi lại chỗ sửa của lượt sửa góp ý: không phải thay đổi của người dùng')
t = turn([{ title: 'A', text: '[Gửi lại chỗ sửa] App chưa áp dụng…' }], { A: A2 }, [], 'request')
eq(needsReview(t.A), true, 'app gửi lại chỗ sửa của một lời nhờ mới: tiếp lời nhờ đó')
eq([lastAskKind(['Thêm dòng', '[Gửi lại chỗ sửa] …']), lastAskKind([fix('R1')]), lastAskKind([])], ['request', 'points', 'none'], 'lời nhờ thật gần nhất trước một lần gửi lại')
eq(applyTurn({}, { from: 0, at: 1, asks: [{ text: 'Bắt đầu' }], before: {}, after: { A: A0 }, settled: [] }, partOf), {}, 'lần viết đầu: chưa có gì để so')
t = applyTurn({}, { from: 300, at: 310, asks: [{ title: 'A', text: 'Thêm dòng ba' }], before: { A: A1 }, after: { A: A2 }, settled: [] }, partOf)
eq([t.A!.base.body, t.A!.base.at, needsReview(t.A)], [A1, 300, true], 'phần chưa theo dõi: gốc là bản trước lượt đó')

// ── approve waits for every point ─────────────────────────────────────
const items = [
  { id: 'R1', status: 'open' },
  { id: 'R2', status: 'minor' },
]
let a = turn([{ title: 'A', text: fix('R1') }], { A: A2 }).A!
eq([pointsLeft(items, a).map((x) => x.id), canApprove(a, items)], [['R2'], false], 'còn góp ý nhỏ chưa xử lý: chưa duyệt được')
a = next(a, { type: 'resolvePoint', id: 'R2', at: 320 })
eq([canApprove(a, items), pointStatus(items[1]!, a), a.points.R2], [true, 'resolved', { status: 'resolved', at: 320 }], 'đã giải quyết: điểm vẫn còn (đã xong), duyệt được')
a = next(a, { type: 'reopenPoint', id: 'R2', at: 330 })
eq([pointStatus(items[1]!, a), canApprove(a, items)], ['open', false], 'mở lại: về còn mở')
eq(pointStatus({ id: 'R9', status: 'fixed' }, a), 'fixed', 'chưa có ghi nhận của app: theo lời reviewer')
a = next(next(a, { type: 'resolvePoint', id: 'R2', at: 340 }), { type: 'approve', body: A2, at: 350 })
eq([a.base.body, a.base.why, needsReview(a), Object.keys(a.points)], [A2, 'approve', false, ['R1', 'R2']], 'duyệt: bản hiện tại thành gốc, các góp ý giữ lại')

// ── undo back to the base ─────────────────────────────────────────────
t = turn([{ title: 'A', text: fix('R1') }], { A: A2, B: B1 }, ['R1', 'R3'])
const u = undoPart(t, 'B', 400)
eq([needsReview(u.states.B), u.states.A!.points.R1?.status, u.states.B!.points.R3?.status, u.reopened.sort()], [false, 'open', 'open', ['R1', 'R3']], 'hoàn tác: về bản gốc, góp ý đã sửa có đụng phần này mở lại')
const u2 = undoPart(apply(t, 'A', { type: 'stage', body: A2, at: 500 }), 'A', 510)
eq(u2.reopened, [], 'hoàn tác về bản gốc mới hơn lần sửa: lần sửa đó vẫn còn')

// ── the reviewer's word ───────────────────────────────────────────────
let r = next(next(initState(A0, 1), { type: 'reopenPoint', id: 'R1', at: 2 }), { type: 'reviewed', id: 'R1', verdict: 'fixed', at: 3 })
eq(r.points.R1 ?? null, null, 'reviewer chấm đã sửa điểm đang mở: theo lời reviewer')
r = next(t.A!, { type: 'reviewed', id: 'R1', verdict: 'not_fixed', at: 3 })
eq(r.points.R1, { status: 'open', at: 3 }, 'reviewer chấm chưa sửa: mở lại')
r = next(t.A!, { type: 'reviewed', id: 'R1', verdict: 'dropped', at: 3 })
eq(r.points.R1?.status, 'fixed', 'reviewer rút lại điểm agent đã sửa: vẫn là đã sửa')
eq(Object.keys(freshBatch(t).A!.points), [], 'đợt review mới: mã điểm bắt đầu lại, ghi nhận cũ bỏ')

// ── parts tracked for the first time ──────────────────────────────────
const m = migrate(
  [
    { title: 'A', body: A2 },
    { title: 'B', body: B0 },
  ],
  { at: 900, staged: { A: { body: A1, hash: docHash(A1), at: 800 } }, since: () => ({ own: false, by: 'request' }), fixed: { A: { R1: { at: 850, parts: ['A'] } } } },
)
eq([m.A!.base.body, m.A!.base.why, needsReview(m.A), m.A!.by, m.A!.points.R1], [A1, 'stage', false, 'request', { status: 'fixed', at: 850, parts: ['A'] }], 'đã bấm Góp ý trước đây: gốc là bản lúc đó; góp ý đã sửa theo cách đọc cũ được ghi lại')
eq([m.B!.base.body, m.B!.base.why, diff(m, 'B', B0)], [B0, 'init', false], 'phần cũ chưa có trạng thái: gốc là bản hiện tại, chưa có chỗ đổi')
eq(needsReview(migrate([{ title: 'A', body: A2 }], { at: 900, staged: { A: { body: A1, hash: docHash(A1), at: 800 } }, since: () => ({ own: true, by: 'hand' }), fixed: {} }).A), true, 'sửa tay sau khi bấm Góp ý (trước đây): Góp ý hiện lại')

// ── the batch of points (basis.rv) follows ────────────────────────────
const rv: DocFindings = { items: [{ id: 'R1', round: 1, severity: 'major', title: 't', comment: 'c', status: 'fixed', was: 'ask', note: '' }, { id: 'R2', round: 1, severity: 'major', title: 't', comment: 'c', status: 'fixed', note: '' }] }
eq(reopenFixed(rv, ['R1', 'R2']).items.map((x) => x.status), ['ask', 'fixed'], 'hoàn tác lần agent sửa: về trạng thái trước; điểm reviewer xác nhận giữ nguyên')
eq(resolvePoint(rv, 'R2', false)?.items[1]?.status, 'open', 'mở lại điểm đã sửa')

// ── what goes to the agent ────────────────────────────────────────────
const wide = sectionMessage('Functional Requirement', fix('R6'), ['Business Rules'], true)
eq([wide.includes('kể cả phần đã duyệt'), wide.includes('Chỉ sửa phần'), parseSectionMessage(wide)], [true, false, { title: 'Functional Requirement', text: fix('R6') }], 'lời nhờ sửa góp ý: không giới hạn ở một phần, phần đã duyệt cũng được đổi')
eq(parseSectionMessage(sectionMessage('A', 'Thêm dòng', ['B'])), { title: 'A', text: 'Thêm dòng' }, 'lời nhờ thường: vẫn chỉ sửa phần này')
eq([isPointAsk(`${continueMark(['R6'])}\nsửa đi`), talkIdsOf(`${continueMark(['R6', 'R7'])}\nok`), isPointAsk(`${continueMark([])}\nok`)], [true, ['R6', 'R7'], false], 'nối tiếp từ khung chat: về góp ý là lời nhờ về góp ý, về phần thì không')
eq([fixIdsOf('Sửa theo các góp ý của reviewer:\n- R2 · a: b\n- R5 · c: d\n(…)'), pointIdsOf(`Về góp ý R6 của reviewer: x`)], [['R2', 'R5'], ['R6']], 'mã góp ý trong lời nhờ')
eq(notApplied([{ part: 'B', why: 'không thấy nguyên văn đoạn này trong phần' }, { part: 'B', why: 'không thấy nguyên văn đoạn này trong phần' }, { part: 'C', why: 'x' }]), '\n\nChưa áp dụng vào «B»: không thấy nguyên văn đoạn này trong phần.\nChưa áp dụng vào «C»: x.', 'chỗ app không áp dụng: nói rõ dưới câu trả lời')
const typed = sectionMessage('A', `${continueMark([])}\náp dụng cho tất cả các phần`, [], 'chat')
eq([typed.includes('Chỉ sửa phần'), parseSectionMessage(typed)?.text], [false, `${continueMark([])}\náp dụng cho tất cả các phần`], 'nhắn từ khung chat: không bó vào một phần')
eq(withheldParts(`${withheldNote(['A', 'Translation (EN ↔ VN)'])}Đã sửa «X».`), ['A', 'Translation (EN ↔ VN)'], 'phần bị giữ lại: đọc được từ câu trả lời')
eq(withheldParts(`Xong.${notApplied([{ part: 'B', why: 'phần của bạn (bạn tự sửa / nhờ sửa theo ý bạn) mà lượt này không hỏi tới — app giữ' }, { part: 'C', why: 'không thấy phần này' }])}`), ['B'], 'câu trả lời cũ cũng đọc được')
eq(withheldParts('Đã sửa «X».'), [], 'câu trả lời thường: không có gì chờ')
eq(notApplied([]), '', 'áp dụng hết: không ghi gì')

// R6: the user said "bỏ", the agent agreed and listed the changes, then "sửa đi" — the agent must see all of it, word for word.
const rows = [
  { role: 'user', state: 'done', body: sectionMessage('FR', `Về góp ý R6 của reviewer: AC5–AC7\nnội dung\nÝ của tôi: bỏ AC5–AC7\n(Đây là trao đổi về góp ý này: …)`, [], true), at: 1 },
  { role: 'agent', state: 'done', body: 'Đồng ý bỏ AC5–AC7.\nSẽ sửa: FR bỏ AC5–AC7; BR bỏ BR-4.', at: 2, parts: [] },
  { role: 'user', state: 'done', body: sectionMessage('FR', `${continueMark(['R6'])}\nsửa đi`, [], true), at: 3 },
  { role: 'agent', state: 'running', body: '', at: 4 },
]
const threads = partThreads(rows, parseSectionMessage)
const talk = talksByPoint(threads.get('FR') ?? [], 'FR').get('R6')
eq(talk?.talks.map((x) => `${x.who}:${x.text}`), ['user:bỏ AC5–AC7', 'agent:Đồng ý bỏ AC5–AC7.\nSẽ sửa: FR bỏ AC5–AC7; BR bỏ BR-4.', 'user:sửa đi', 'agent:Agent đang trả lời…'], 'trao đổi theo góp ý: cả lời nối tiếp từ khung chat')
const said = pointTalkText(threads.get('FR') ?? [], 'FR', [{ id: 'R6', title: 'AC5–AC7', comment: 'nội dung' }])
eq([said.includes('PHẢI theo'), said.includes('Sẽ sửa: FR bỏ AC5–AC7; BR bỏ BR-4.'), said.includes('- Người dùng: bỏ AC5–AC7'), said.includes('đang trả lời')], [true, true, true, false], 'gửi agent: toàn văn trao đổi trước về góp ý, là điều đã chốt')
const recent = partTalkText(threads.get('FR') ?? [], 'FR')
eq([recent.includes('Đồng ý bỏ AC5–AC7.\n  Sẽ sửa'), recent.includes('sửa đi')], [true, true], 'nối tiếp về một phần: toàn văn trao đổi gần đây của phần đó')
eq(['KHÔNG sửa gì', 'a) … / b) …', 'kể cả phần ĐÃ DUYỆT', 'không làm ngược lại'].map((x) => POINT_RULES.includes(x)), [true, true, true, true], 'quy tắc sửa góp ý: nhiều hướng chưa chốt thì hỏi lại; được sửa phần đã duyệt; theo điều đã chốt')

// The reviewer's comment for the user: question first, short.
eq(['Dòng 1: câu HỎI', 'kết thúc bằng "?"', '"Đề xuất: …"', '"Đề xuất: a) … / b) …"', 'hướng nên chọn đứng trước', '"Vì: …"', '~50 chữ', 'Không nhắc lại bối cảnh'].map((x) => DOC_COMMENT_RULE.includes(x)), [true, true, true, true, true, true, true, true], 'dạng comment của reviewer tài liệu')
eq([DOC_REVIEW_SCHEMA.properties.findings.items.properties.comment.description.includes(DOC_COMMENT_RULE), REVIEW_SCHEMA.properties.findings.items.properties.comment.description], [true, 'Vấn đề, vì sao, kịch bản lỗi, cách sửa — tiếng Việt, cụ thể.'], 'schema review tài liệu theo dạng mới; review code giữ nguyên')

// Undo one place (like git checkout -p): that place back to the base, the others stay; whose change it was stays.
{
  const base = 'a\nb\nc\nd'
  const now = 'a\nB\nc\nD'
  eq(hunks(base, now).length, 2, 'hai chỗ đổi so với base')
  eq(revertHunks(base, now, [0]), 'a\nb\nc\nD', 'hoàn tác chỗ 1, chỗ 2 giữ nguyên')
  eq(revertHunks(base, now, [0, 1]), base, 'hoàn tác mọi chỗ = về base')
  const s0 = next(next(initState(base, 1), { type: 'stage', body: base, at: 1 }), { type: 'agentOnPoints', body: now, ids: ['R1'], parts: ['P'], at: 2 })
  const s1 = next(s0, { type: 'discard', body: 'a\nb\nc\nD', at: 3 })
  eq([s1.base.body, needsReview(s1), s1.points.R1?.status], [base, false, 'fixed'], 'hoàn tác một chỗ của lượt sửa theo góp ý: không bật Góp ý, giữ base và điểm')
  const s2 = next(next(initState(base, 1), { type: 'handEdit', body: now, at: 2 }), { type: 'discard', body: 'a\nb\nc\nD', at: 3 })
  eq(needsReview(s2), true, 'hoàn tác một chỗ trong phần bạn sửa tay: phần còn lại vẫn là thay đổi của bạn')
  eq(needsReview(next(s2, { type: 'discard', body: base, at: 4 })), false, 'hoàn tác hết từng chỗ = về base, hết cờ thay đổi')
}

eq(['## Trả lời trao đổi về góp ý', 'KHÔNG mở đầu bằng "Đồng ý với góp ý"', 'GIẢI THÍCH bằng lời thường', 'Tình huống cụ thể'].map((x) => POINT_RULES.includes(x)), [true, true, true, true], 'chưa hiểu câu hỏi: agent giải thích tình huống, không đề xuất sửa')

console.log(`${n - bad}/${n} ok`)
if (bad) process.exit(1)
