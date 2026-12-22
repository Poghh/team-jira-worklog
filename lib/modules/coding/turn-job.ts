/*
 * What the agent's running turn is about, in a few words, read from the messages it answers — «đang làm» alone reads as
 * the task being back at its first step, when it is only answering review comments.
 */

interface Turn {
  id: number
  role: string
  body: string
  state: string
}

/** One message as a job: «15 comment PR», «3 câu bạn đã trả lời ở Review PR»… */
export function jobOf(body: string): string {
  const b = body.trim()
  // Lines of the list only (an answer quotes the earlier replies after it, as JSON).
  const n = (b.match(/^- comment_id /gm) ?? []).length
  const some = (what: string) => (n ? `${n} ${what}` : what)
  if (b.startsWith('Quyết định của người dùng cho các điểm review')) return some('câu bạn đã trả lời ở Review PR')
  if (b.startsWith('Comment trên PR')) return some('comment trên PR')
  if (b.startsWith('Review của PR')) return some('điểm review PR')
  if (b.startsWith('[Đầu vào đổi]')) return 'thay đổi trong tài liệu'
  if (b.startsWith('[Nhánh có code mới]')) return 'code mới vào nhánh'
  if (b.startsWith('Nhánh có commit làm ngoài module')) return 'commit làm ngoài app'
  if (/^\[Tự review/.test(b)) return 'góp ý tự review'
  if (b.startsWith('[Phác thảo]')) return 'phác thảo màn hình'
  if (/^\[(Mockup|Chốt mockup)\]/.test(b)) return 'mockup'
  const cr = /^\[(CR-\d+)\]/.exec(b)
  if (cr) return `thay đổi yêu cầu ${cr[1]}`
  const line = b.split('\n')[0]!
  return `tin nhắn «${line.length > 60 ? `${line.slice(0, 60).trimEnd()}…` : line}»`
}

/** The running turn's job and what waits in line after it. */
export function currentJob(turns: Turn[]): { now: string; next: string[] } {
  const at = turns.findIndex((x) => (x.role === 'agent' || x.role === 'review') && x.state === 'running')
  const next = turns.filter((x) => x.role === 'user' && x.state === 'queued').map((x) => jobOf(x.body))
  if (at < 0) return { now: 'đang chuẩn bị chạy', next }
  if (turns[at]!.role === 'review') return { now: 'đang tự review code vừa sửa', next }
  const before = turns.slice(0, at)
  const prev = before.findLastIndex((x) => x.role === 'agent' || x.role === 'review')
  const asked = before.slice(prev + 1).filter((x) => x.role === 'user' && x.state === 'done')
  if (asked.length) return { now: `đang xử lý ${asked.map((x) => jobOf(x.body)).join(' + ')}`, next }
  return { now: prev < 0 ? 'đang viết code lần đầu' : before[prev]!.role === 'review' ? 'đang sửa theo kết quả tự review' : 'đang làm tiếp', next }
}
