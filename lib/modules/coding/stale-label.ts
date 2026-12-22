/*
 * Why a step is flagged, in words that say what to do. A step's flag gathers
 * several kinds of things (documents changed after approval, mockups missing or
 * not inserted, manual edits, a re-publish, tasks following a change); each
 * line of `what` starts with a marker telling which, so the label is specific.
 */

export const MARK = {
  missing: 'Thiếu mockup',
  unplaced: 'Có ảnh chưa chèn',
  act: '[cần bạn xử lý]',
  updating: '[agent đang cập nhật]',
  wait: '[chờ bước khác]',
} as const

/** A merged mockup being drawn again after its description changed (in the chain's `what`). */
export const MOCKUP_AGAIN = 'đang mockup lại'

export interface StaleStep {
  count: number
  what: string[]
  /** The document tasks to open to approve the changed parts. */
  tasks?: number[]
}

/** Screens without a mockup into a step's flag: "missing" and "images not inserted yet" told apart. */
export function addGaps(stale: Partial<Record<string, StaleStep>>, gaps: Array<{ screen: string; app: string; unplaced: string[] }>) {
  if (!gaps.length) return
  const cur = stale.spec ?? { count: 0, what: [] }
  stale.spec = { count: cur.count + gaps.length, what: [...cur.what, ...gaps.map((g) => (g.unplaced.length ? `${MARK.unplaced}: «${g.screen}» (${g.app}) — ${g.unplaced.length} ảnh, chưa chèn vào mô tả chức năng` : `${MARK.missing}: «${g.screen}» (${g.app})`))] }
}

/** Subtasks on Jira the breakdown agent proposes to rewrite, not decided yet: the Jira step waits on the user. */
export function addPlanEdits(stale: Partial<Record<string, StaleStep>>, n: number, from?: string) {
  if (!n) return
  const cur = stale.jira ?? { count: 0, what: [] }
  stale.jira = { count: cur.count + n, what: [...cur.what, `${MARK.act} ${n} subtask có đề xuất sửa — cập nhật lên Jira hoặc bỏ qua${from ? ` (bản chia của ${from})` : ''}`] }
}

/** Tasks following a change up the chain into their steps' flags, with what kind of thing each is. */
export function addChain(stale: Partial<Record<string, StaleStep>>, chain: Array<{ step: string; kind: string; title: string; what: string; scanWait?: unknown }>) {
  for (const c of chain.filter((x) => !x.scanWait && x.kind !== 'checked')) {
    const cur = stale[c.step] ?? { count: 0, what: [] }
    const mark = c.kind === 'act' ? MARK.act : c.kind === 'updating' ? MARK.updating : MARK.wait
    stale[c.step] = { count: cur.count + 1, what: [...cur.what, `${mark} ${c.title}: ${c.what}`] }
  }
}

/** The step's flag in a few words, and whether it waits on the user (loud) or only on the agent / another step. */
export function staleLabel(what: string[]): { label: string; loud: boolean } {
  const n = (f: (w: string) => boolean) => what.filter(f).length
  const missing = n((w) => w.startsWith(MARK.missing))
  const unplaced = n((w) => w.startsWith(MARK.unplaced))
  const act = n((w) => w.startsWith(MARK.act))
  // A merged UI mockup whose description changed after: the user says whether the code tasks cover it.
  const mockupAct = n((w) => w.startsWith(MARK.act) && w.includes('mockup đã merge'))
  const remockDone = n((w) => w.startsWith(MARK.act) && w.includes(MOCKUP_AGAIN))
  const remock = n((w) => w.startsWith(MARK.updating) && w.includes(MOCKUP_AGAIN))
  const updating = n((w) => w.startsWith(MARK.updating)) - remock
  const wait = n((w) => w.startsWith(MARK.wait))
  // «Chờ bước khác» is three things (chain.ts): an agent busy with its turn, earlier steps still moving, or documents
  // not approved yet. Said as what it is — a step waiting on a busy agent is not waiting on any approval.
  const waitBusy = n((w) => w.startsWith(MARK.wait) && w.includes('agent của task đang bận'))
  const waitHold = n((w) => w.startsWith(MARK.wait) && w.includes('đợi các bước trước xong hết'))
  const waitDocs = wait - waitBusy - waitHold
  const manual = n((w) => w.includes('sửa tay chưa nhờ agent check'))
  const republish = n((w) => w.includes('chưa đăng lại Confluence') && !w.includes('phần chưa duyệt lại'))
  const review = what.length - missing - unplaced - act - updating - remock - wait - manual - republish
  // «Mô tả chức năng iOS Lite: 3 phần chưa duyệt lại»: the parts to approve again, summed over the documents.
  const toApprove = what.reduce((s, w) => s + Number(/(\d+) phần chưa duyệt lại/.exec(w)?.[1] ?? 0), 0)
  const parts = [
    act ? (remockDone === act ? 'mockup làm lại xong — chờ bạn chốt' : mockupAct === act ? 'mô tả đổi sau mockup — xem màn nào cần mockup lại' : mockupAct || remockDone ? `cần bạn xử lý (có ${mockupAct + remockDone} mockup)` : 'cần bạn xử lý') : '',
    remock ? 'đang mockup lại theo mô tả mới' : '',
    review ? (toApprove ? `${toApprove} phần đã sửa chờ duyệt lại` : 'cần duyệt lại') : '',
    missing ? `thiếu mockup ${missing} màn` : '',
    unplaced ? `${unplaced} màn có ảnh chưa chèn` : '',
    manual ? 'sửa tay chưa nhờ agent check' : '',
    republish ? 'chưa đăng lại Confluence' : '',
    waitDocs ? 'chờ tài liệu bước trước duyệt lại' : '',
    waitHold ? 'chờ các bước trước cập nhật xong' : '',
    waitBusy ? 'agent đang bận — xong lượt app tự gửi thay đổi' : '',
    updating ? 'agent đang cập nhật' : '',
  ].filter(Boolean)
  return { label: parts.slice(0, 2).join(' · ') || 'cần xem lại', loud: Boolean(act || review || missing || unplaced || manual || republish) }
}
