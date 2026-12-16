import 'server-only'

import { createHash } from 'node:crypto'

import { getTemplates } from '../code-review/config'
import { ensureTicker, tick } from '../code-review/runner'
import { createItem, getItem, hasLiveRound, listFindings, listRounds, patchFinding, queueRound } from '../code-review/store'
import { getCodingConfig } from './config'
import { type DocPublish, featureRepos, parsePublish } from './model'
import { getFeature, getTaskRow, insertMessage, listMessages, patchTask, reviewedDocTasks } from './store'

/**
 * After a document's first publish, its reviews move to the Code review
 * module: a doc item there reads the Confluence page each round (as any doc
 * review does — review and comment only). This side reads each finished
 * round and hands what must be fixed to the document's agent; every new
 * publish queues the next round there.
 */

/** Must be fixed (or answered) before the page counts as clean; minor points are the agent's call. */
const MUST: ReadonlyArray<string> = ['blocker', 'major']
const OPEN: ReadonlyArray<string> = ['open', 'partial', 'not_fixed']
/**
 * What still goes to the agent: new points, and points it only partly fixed.
 * `not_fixed` is a point from an earlier round the agent left as it was — it
 * already gave its reason, so sending it again each round only loops; it is
 * left to the user instead.
 */
const TODO: ReadonlyArray<string> = ['open', 'partial']

const norm = (s: string) =>
  s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/[`*_>|\\#]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()

/**
 * The passage of the document a finding is about: the smallest heading block
 * holding its quote (else the block whose heading its location names), as a
 * hash — '' when it cannot be placed.
 */
export function passageHash(md: string, quote: string, location: string): string {
  const blocks: Array<{ head: string; text: string }> = []
  for (const line of md.split('\n')) {
    const h = /^#{1,6}\s+(.*)$/.exec(line)
    if (h || !blocks.length) blocks.push({ head: h ? norm(h[1]) : '', text: '' })
    blocks[blocks.length - 1].text += line + '\n'
  }
  const q = norm(quote).slice(0, 160)
  let hit = q.length >= 12 ? blocks.find((b) => norm(b.text).includes(q)) : undefined
  if (!hit) {
    // The quote may be from an older wording: place it by the story / item codes its location names (US-02, US-02.9…), most specific first.
    const codes = [...new Set((location.match(/\b[A-Z]{1,5}-\d+(?:\.\d+)*/gi) ?? []).flatMap((c) => c.toLowerCase().split('.').map((_, i, xs) => xs.slice(0, i + 1).join('.'))))].sort((a, b) => b.length - a.length)
    for (const c of codes) {
      const re = new RegExp(`(^|[^\\w.-])${c.replace(/[.]/g, '\\.')}(?![\\w.]?\\d)`)
      hit = blocks.find((b) => re.test(b.head))
      if (hit) break
    }
  }
  if (!hit) {
    const loc = norm(location)
    hit = blocks.filter((b) => b.head.length >= 4 && loc.includes(b.head)).sort((a, b) => b.head.length - a.head.length)[0]
  }
  return hit ? createHash('sha1').update(norm(hit.text)).digest('hex').slice(0, 16) : ''
}

function savePublish(taskId: number, pub: DocPublish) {
  patchTask(taskId, { publish: JSON.stringify(pub) })
}

/** Queue a review round of the published page: a new doc item the first time, the next round after that. */
export function queueDocReview(taskId: number): { ok: boolean; message: string; itemId?: number } {
  const t = getTaskRow(taskId)
  const f = t ? getFeature(t.featureId) : undefined
  const pub = t ? parsePublish(t.publish) : null
  if (!t || !f || !pub?.pageId || !pub.url) return { ok: false, message: 'Tài liệu chưa đăng lên Confluence.' }
  let itemId = pub.review?.itemId ?? 0
  if (itemId && !getItem(itemId)) itemId = 0
  if (itemId) {
    if (hasLiveRound(itemId)) return { ok: true, message: 'Code review đang có vòng review chạy dở.', itemId }
  } else {
    const spec = t.docKind === 'spec'
    const templateId = spec ? getCodingConfig().specTemplateId : (getTemplates().find((x) => x.repoIds.includes(t.repoId))?.id ?? '')
    const base = featureRepos(f).find((r) => r.repoId === t.repoId)?.baseRef ?? t.baseRef
    itemId = createItem({
      kind: 'doc',
      repoId: t.repoId,
      title: `${f.jiraKey} · ${pub.title || t.title}`,
      prNumber: null,
      baseRef: '',
      headRef: base,
      author: '',
      url: pub.url,
      note: `Tài liệu ${spec ? 'mô tả chức năng (User Story – Acceptance Criteria, khách hàng và QC đọc)' : 'TDD'} của ${f.jiraKey}, viết và đăng từ module Coding. Các vòng sau đọc lại trang ở bản mới nhất.`,
      templateId,
      sources: [{ url: pub.url, pageId: pub.pageId, title: pub.title, children: false, role: spec ? 'spec' : 'tdd', templateId }],
    })
  }
  queueRound(itemId, [])
  savePublish(t.id, { ...pub, review: { itemId, handledRound: pub.review?.handledRound ?? 0, cleanRound: pub.review?.cleanRound ?? 0 } })
  ensureTicker()
  void tick()
  return { ok: true, message: 'Đã xếp hàng review tài liệu bên Code review.', itemId }
}

/** The Code review side in a word, for the status pill of a published document: running | clean | open:N | ''. */
export function reviewLabel(pub: DocPublish | null): string {
  const s = docReviewState(pub)
  if (!s) return ''
  if (['queued', 'preparing', 'running', 'finalizing'].includes(s.state)) return 'running'
  if (s.clean) return 'clean'
  return s.open ? `open:${s.open}` : s.declined ? `kept:${s.declined}` : ''
}

/** Kept in the task's basis (as docStage is), written only when it changed. */
function syncReviewLabel(t: ReturnType<typeof reviewedDocTasks>[number]) {
  const want = reviewLabel(parsePublish(t.publish))
  let b: Record<string, unknown> = {}
  try {
    b = JSON.parse(t.basis || '{}')
  } catch {}
  if ((b.docReview ?? '') !== want) patchTask(t.id, { basis: JSON.stringify({ src: {}, ...b, docReview: want }) })
}

export interface DocReviewState {
  itemId: number
  round: number
  state: string
  /** Findings still to fix in the last finished round. */
  open: number
  /** Points the agent kept as they were, with its reason: the user decides. */
  declined: number
  minor: number
  clean: boolean
  /** A finished round not handed to the agent yet (the next coding tick does): the page keeps following. */
  pending: boolean
  /** The points kept as they are (agent declined), for the user to settle here; with the agent's answer. */
  points?: Array<{ id: number; severity: string; title: string; body: string; location: string; quote: string }>
  reason?: string
}

/** The last finished round's points the agent kept, and what it said about them. */
export function keptPoints(taskId: number, pub: DocPublish | null): Pick<DocReviewState, 'points' | 'reason'> {
  const r = pub?.review
  if (!r?.itemId || !getItem(r.itemId)) return {}
  const done = [...listRounds(r.itemId)].reverse().find((x) => x.state === 'done')
  if (!done || done.id > r.handledRound) return {}
  const kept = r.kept === done.id
  const sent = r.sentBack ?? []
  const points = listFindings(done.id)
    .filter((x) => OPEN.includes(x.status) && MUST.includes(x.severity) && !sent.includes(x.id) && (kept || !TODO.includes(x.status)))
    .map((x) => ({ id: x.id, severity: x.severity, title: x.title, body: x.body, location: x.location, quote: x.quote }))
  if (!points.length) return {}
  const msgs = listMessages(taskId)
  const i = msgs.findLastIndex((m) => m.role === 'user' && m.body.startsWith(`[Code review — vòng ${done.round}]`))
  const reply = i >= 0 ? msgs.slice(i + 1).find((m) => m.role === 'agent' && m.state === 'done') : undefined
  return { points, reason: reply?.body ?? '' }
}

/**
 * The user settles a point the agent kept: agreed (the point is dropped on the Code review side; with none
 * left the round counts clean) — or not: only this point leaves the list (the others stay to settle), the caller
 * sends it back.
 */
export function settleKeptPoint(taskId: number, findingId: number, agree: boolean): { ok: boolean; message: string; left: number } {
  const t = getTaskRow(taskId)
  const pub = t ? parsePublish(t.publish) : null
  const r = pub?.review
  if (!t || !pub || !r?.itemId) return { ok: false, message: 'Tài liệu này chưa review bên Code review.', left: 0 }
  const done = [...listRounds(r.itemId)].reverse().find((x) => x.state === 'done')
  const f = done ? listFindings(done.id).find((x) => x.id === findingId) : undefined
  if (!done || !f) return { ok: false, message: 'Không thấy điểm review này ở vòng mới nhất.', left: 0 }
  if (agree) patchFinding(f.id, { status: 'dismissed' })
  const left = listFindings(done.id).filter((x) => OPEN.includes(x.status) && MUST.includes(x.severity)).length
  const review = { ...r, sentBack: agree ? r.sentBack : [...(r.sentBack ?? []), f.id], cleanRound: agree && !left ? done.id : r.cleanRound }
  patchTask(t.id, { publish: JSON.stringify({ ...pub, review }) })
  syncReviewLabel(getTaskRow(t.id)!)
  return { ok: true, message: agree ? (left ? `Đã bỏ qua điểm này bên Code review — còn ${left} điểm.` : 'Đã bỏ qua điểm này bên Code review — vòng này tính là sạch.') : '', left }
}

/**
 * The user closes the last finished round (the agent dealt with it, nothing left to do here): its blocker /
 * major points still open are dropped on the Code review side and the round counts clean, so later publishes
 * do not queue a round by themselves («Review lại trang» still does).
 */
export function closeDocRound(taskId: number): { ok: boolean; message: string } {
  const t = getTaskRow(taskId)
  const pub = t ? parsePublish(t.publish) : null
  const r = pub?.review
  if (!t || !pub || !r?.itemId || !getItem(r.itemId)) return { ok: false, message: 'Tài liệu này chưa review bên Code review.' }
  if (hasLiveRound(r.itemId)) return { ok: false, message: 'Code review đang có vòng review chạy dở.' }
  const done = [...listRounds(r.itemId)].reverse().find((x) => x.state === 'done')
  if (!done) return { ok: false, message: 'Chưa có vòng review nào xong.' }
  if (done.id > r.handledRound) return { ok: false, message: 'Vòng này chưa giao cho agent — đợi một chút.' }
  if (r.cleanRound === done.id) return { ok: true, message: 'Vòng này đã sạch.' }
  for (const f of listFindings(done.id)) if (OPEN.includes(f.status) && MUST.includes(f.severity)) patchFinding(f.id, { status: 'dismissed' })
  patchTask(t.id, { publish: JSON.stringify({ ...pub, review: { ...r, cleanRound: done.id } }) })
  syncReviewLabel(getTaskRow(t.id)!)
  return { ok: true, message: `Đã đóng vòng ${done.round} — tính là sạch.` }
}

export function docReviewState(pub: DocPublish | null): DocReviewState | null {
  const r = pub?.review
  if (!r?.itemId || !getItem(r.itemId)) return null
  const rounds = listRounds(r.itemId)
  const last = rounds[rounds.length - 1]
  const done = [...rounds].reverse().find((x) => x.state === 'done')
  const findings = done ? listFindings(done.id).filter((x) => OPEN.includes(x.status)) : []
  const kept = Boolean(done && r.kept === done.id)
  const sent = r.sentBack ?? []
  // A kept point the user sent back is the agent's to fix again: open, no longer waiting on the user.
  const waiting = (x: { id: number; status: string }) => !sent.includes(x.id) && (kept || !TODO.includes(x.status))
  return {
    itemId: r.itemId,
    round: last?.round ?? 0,
    state: last?.state ?? '',
    // The agent answered this round's points and changed nothing: kept as they are, for the user to decide.
    open: findings.filter((x) => MUST.includes(x.severity) && TODO.includes(x.status) && !waiting(x)).length,
    declined: findings.filter((x) => MUST.includes(x.severity) && waiting(x)).length,
    minor: findings.filter((x) => !MUST.includes(x.severity) && TODO.includes(x.status)).length,
    clean: Boolean(done && r.cleanRound === done.id),
    pending: Boolean(done && done.id > r.handledRound),
  }
}

/** The agent's answer to round N's points changed nothing in the document (no doc / parts / edits): it keeps them. */
function keptByAgent(taskId: number, round: number): boolean {
  const msgs = listMessages(taskId)
  const i = msgs.findLastIndex((m) => m.role === 'user' && m.body.startsWith(`[Code review — vòng ${round}]`))
  if (i < 0) return false
  const reply = msgs.slice(i + 1).find((m) => m.role === 'agent')
  if (!reply || reply.state !== 'done') return false
  try {
    const out = JSON.parse(reply.result || '{}') as { doc?: string; parts?: unknown[]; edits?: unknown[] }
    return !out.doc && !out.parts?.length && !out.edits?.length
  } catch {
    return false
  }
}

/**
 * Each tick: a finished round not handled yet goes to the document's agent
 * (blocker / major still open; minor ones listed for the agent to weigh), or
 * marks the document clean. A round with only minor points is clean: they go
 * to the agent once, to fix only what it finds worth it.
 * `start` is the runner's turn starter (passed in: no import cycle).
 */
export async function pollDocReviews(start: (taskId: number, text: string) => Promise<{ ok: boolean; message: string }>, readDoc: (taskId: number) => Promise<string>) {
  for (const t of reviewedDocTasks()) {
    const pub = parsePublish(t.publish)
    const r = pub?.review
    if (!pub || !r?.itemId) continue
    const rounds = listRounds(r.itemId)
    const done = [...rounds].reverse().find((x) => x.state === 'done')
    if (done && done.id <= r.handledRound) {
      // -id: the user sent the kept points back to the agent — not marked kept again from the same answer.
      if (r.kept !== done.id && r.kept !== -done.id && keptByAgent(t.id, done.round)) patchTask(t.id, { publish: JSON.stringify({ ...pub, review: { ...r, kept: done.id } }) })
      continue
    }
    if (!done) continue
    if (t.state === 'running' || t.state === 'reviewing') continue
    // A point carried from an earlier round goes back to the agent only when the passage it is about changed
    // since it was last sent: the same passage judged again gets the same answer — that only loops.
    const md = await readDoc(t.id).catch(() => '')
    const byId = new Map(rounds.filter((x) => x.id <= done.id).flatMap((x) => listFindings(x.id)).map((x) => [x.id, x] as const))
    type F = NonNullable<ReturnType<typeof byId.get>>
    const rootOf = (x: F) => {
      let cur = x
      for (let i = 0; cur.prevId && byId.has(cur.prevId) && i < 50; i++) cur = byId.get(cur.prevId)!
      return String(cur.id)
    }
    const sent = { ...(r.sent ?? {}) }
    const stale = (x: F) => {
      if (!x.prevId) return false
      const was = sent[rootOf(x)]
      return Boolean(was && was === passageHash(md, x.quote, x.location))
    }
    const all = listFindings(done.id).filter((x) => OPEN.includes(x.status))
    const findings = all.filter((x) => !(TODO.includes(x.status) && stale(x)))
    const must = findings.filter((x) => MUST.includes(x.severity) && TODO.includes(x.status))
    const declined = all.filter((x) => MUST.includes(x.severity) && !must.includes(x))
    const minor = findings.filter((x) => x.severity === 'minor' && TODO.includes(x.status))
    for (const x of [...must, ...minor]) {
      const h = passageHash(md, x.quote, x.location)
      if (h) sent[rootOf(x)] = h
    }
    const fmt = (x: (typeof findings)[number], i: number) => `${i + 1}. [${x.severity}] ${x.location ? `(${x.location}) ` : ''}${x.title}\n   ${x.body.replace(/\n/g, '\n   ')}${x.quote ? `\n   Đoạn: "${x.quote.slice(0, 200)}"` : ''}`
    const minorText = minor.length ? `\n\nGóp ý nhỏ (minor) — tuỳ bạn cân nhắc: chỉ sửa điểm thật sự làm tài liệu rõ hoặc đúng hơn, còn lại bỏ qua, không cần giải thích dài:\n\n${minor.map(fmt).join('\n')}` : ''
    if (!must.length) {
      savePublish(t.id, { ...pub, review: { ...r, handledRound: done.id, cleanRound: done.id, sent } })
      if (minor.length) {
        // Clean already; the agent weighs the minor points once (refused → the user can pass them on).
        const res = await start(
          t.id,
          `[Code review — vòng ${done.round}] Module Code review không còn điểm phải sửa trên trang Confluence của tài liệu này.${minorText}\n\nNếu sửa thì chỉ trả chỗ sửa trong \`edits\`; không sửa gì thì nói ngắn trong summary.`,
        )
        if (!res.ok) insertMessage({ taskId: t.id, role: 'app', body: `Không gửi được ${minor.length} góp ý nhỏ của Code review vòng ${done.round} cho agent: ${res.message}`, state: 'done' })
      }
      if (declined.length)
        insertMessage({
          taskId: t.id,
          role: 'app',
          body: `Code review vòng ${done.round}: không còn điểm mới phải sửa. Còn ${declined.length} điểm agent đã giải thích giữ nguyên ở các vòng trước (đoạn đó chưa đổi) — bạn quyết định (muốn sửa thì nhắn agent):\n${declined.map((x) => `- [${x.severity}] ${x.title}`).join('\n')}`,
          state: 'done',
        })
      continue
    }
    const list = must.map(fmt).join('\n')
    const res = await start(
      t.id,
      `[Code review — vòng ${done.round}] Module Code review đã review trang Confluence của tài liệu này và nêu ${must.length} điểm cần sửa:\n\n${list}${minorText}\n\nSửa những điểm cần sửa mà bạn đồng ý; điểm không đồng ý thì giải thích ngắn trong summary (điểm đã giải thích sẽ không bị gửi lại). Chỉ trả chỗ sửa trong \`edits\` (hoặc \`parts\` nếu viết lại lớn cả phần) — không chép lại cả tài liệu trong \`doc\`.${declined.length ? `\n\n(Ngoài ra còn ${declined.length} điểm bạn đã giải thích giữ nguyên ở vòng trước — không cần trả lời lại.)` : ''}`,
    )
    if (res.ok) savePublish(t.id, { ...pub, review: { ...r, handledRound: done.id, sent } })
    else if (r.blockedRound !== done.id) {
      // Refused (cost limit…): said once; tried again each tick until it goes through.
      insertMessage({ taskId: t.id, role: 'app', body: `Không tự sửa theo Code review vòng ${done.round} được: ${res.message}`, state: 'done' })
      savePublish(t.id, { ...pub, review: { ...r, blockedRound: done.id } })
    }
  }
  // The status pill follows the Code review side (a round started, ended clean, left points).
  for (const t of reviewedDocTasks()) syncReviewLabel(t)
}
