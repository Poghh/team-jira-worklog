import 'server-only'

import { getTemplates } from '../code-review/config'
import { ensureTicker, tick } from '../code-review/runner'
import { createItem, getItem, hasLiveRound, listFindings, listRounds, queueRound } from '../code-review/store'
import { getCodingConfig } from './config'
import { type DocPublish, featureRepos, parsePublish } from './model'
import { getFeature, getTaskRow, insertMessage, patchTask, reviewedDocTasks } from './store'

/**
 * After a document's first publish, its reviews move to the Code review
 * module: a doc item there reads the Confluence page each round (as any doc
 * review does — review and comment only). This side reads each finished
 * round and hands what must be fixed to the document's agent; every new
 * publish queues the next round there.
 */

const MUST: ReadonlyArray<string> = ['blocker', 'major', 'minor']
const OPEN: ReadonlyArray<string> = ['open', 'partial', 'not_fixed']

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

export interface DocReviewState {
  itemId: number
  round: number
  state: string
  /** Findings still to fix in the last finished round. */
  open: number
  minor: number
  clean: boolean
}

export function docReviewState(pub: DocPublish | null): DocReviewState | null {
  const r = pub?.review
  if (!r?.itemId || !getItem(r.itemId)) return null
  const rounds = listRounds(r.itemId)
  const last = rounds[rounds.length - 1]
  const done = [...rounds].reverse().find((x) => x.state === 'done')
  const findings = done ? listFindings(done.id).filter((x) => OPEN.includes(x.status)) : []
  return {
    itemId: r.itemId,
    round: last?.round ?? 0,
    state: last?.state ?? '',
    open: findings.filter((x) => MUST.includes(x.severity)).length,
    minor: findings.filter((x) => !MUST.includes(x.severity)).length,
    clean: Boolean(done && r.cleanRound === done.id),
  }
}

/**
 * Each tick: a finished round not handled yet goes to the document's agent
 * (blocker / major / minor findings still open), or marks the document clean.
 * `start` is the runner's turn starter (passed in: no import cycle).
 */
export async function pollDocReviews(start: (taskId: number, text: string) => Promise<{ ok: boolean; message: string }>) {
  for (const t of reviewedDocTasks()) {
    const pub = parsePublish(t.publish)
    const r = pub?.review
    if (!pub || !r?.itemId) continue
    const rounds = listRounds(r.itemId)
    const done = [...rounds].reverse().find((x) => x.state === 'done')
    if (!done || done.id <= r.handledRound) continue
    const findings = listFindings(done.id).filter((x) => OPEN.includes(x.status))
    const must = findings.filter((x) => MUST.includes(x.severity))
    if (t.state === 'running' || t.state === 'reviewing') continue
    if (!must.length) {
      savePublish(t.id, { ...pub, review: { ...r, handledRound: done.id, cleanRound: done.id } })
      continue
    }
    const list = must.map((x, i) => `${i + 1}. [${x.severity}] ${x.location ? `(${x.location}) ` : ''}${x.title}\n   ${x.body.replace(/\n/g, '\n   ')}${x.quote ? `\n   Đoạn: "${x.quote.slice(0, 200)}"` : ''}`).join('\n')
    const nits = findings.length - must.length
    const res = await start(
      t.id,
      `[Code review — vòng ${done.round}] Module Code review đã review trang Confluence của tài liệu này và nêu ${must.length} điểm cần sửa${nits ? ` (và ${nits} góp ý nhỏ, tuỳ bạn)` : ''}:\n\n${list}\n\nSửa những điểm bạn đồng ý; điểm không đồng ý thì giải thích ngắn trong summary. Trả lại TOÀN BỘ tài liệu đã sửa trong \`doc\`. Đây là sửa theo review, không phải thay đổi yêu cầu — không thêm dòng vào «Lịch sử thay đổi».`,
    )
    if (res.ok) savePublish(t.id, { ...pub, review: { ...r, handledRound: done.id } })
    else if (r.blockedRound !== done.id) {
      // Refused (cost limit…): said once; tried again each tick until it goes through.
      insertMessage({ taskId: t.id, role: 'app', body: `Không tự sửa theo Code review vòng ${done.round} được: ${res.message}`, state: 'done' })
      savePublish(t.id, { ...pub, review: { ...r, blockedRound: done.id } })
    }
  }
}
