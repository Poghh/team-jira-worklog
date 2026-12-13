/** A part's thread as the app shows it: what the user and the agent said, in order. */
type Thread = Array<{ role: 'user' | 'agent'; text: string; at?: number; running?: boolean; parts?: string[] }>

/** A message carrying on the talk the user had in a part ("Chung:" not said): about the part, or about its points. */
const CONTINUE = /^\(Nối tiếp trao đổi về /
const CONTINUE_POINTS = /^\(Nối tiếp trao đổi về góp ý (R\d+(?:, R\d+)*)\)/

/** The line a follow-up typed in the task's chat starts with, when it carries on the talk on one part. */
export const continueMark = (ids: string[]) => (ids.length ? `(Nối tiếp trao đổi về góp ý ${ids.join(', ')})` : '(Nối tiếp trao đổi về phần này)')

export const isContinuation = (text: string) => CONTINUE.test(text)

/** A message about the reviewer's points (fix one, fix several, talk about one, carry on that talk): not a new change of the user's own. */
export const isPointAsk = (text: string) => /^(Sửa theo góp ý R\d+ |Sửa theo các góp ý của reviewer:|Về góp ý R\d+ )/.test(text) || CONTINUE_POINTS.test(text)

/** The points a message asks the agent to fix (one, or several at once). */
export function fixIdsOf(text: string): string[] {
  const one = /^Sửa theo góp ý (R\d+) /.exec(text)?.[1]
  if (one) return [one]
  return /^Sửa theo các góp ý của reviewer:/.test(text) ? [...text.matchAll(/^- (R\d+) ·/gm)].map((x) => x[1]!) : []
}

/** The points a message talks about without asking a fix: "Về góp ý R6", or carrying that talk on. */
export function talkIdsOf(text: string): string[] {
  const one = /^Về góp ý (R\d+) /.exec(text)?.[1]
  if (one) return [one]
  return CONTINUE_POINTS.exec(text)?.[1]?.split(', ') ?? []
}

export const pointIdsOf = (text: string) => [...new Set([...fixIdsOf(text), ...talkIdsOf(text)])]

/** What the user said in a message about points, without the app's wording around it. */
function saidIn(text: string, talk: boolean, many: string[]): string {
  if (CONTINUE.test(text)) return text.replace(/^\([^\n]*\)\n?/, '').trim()
  if (talk) return (/\nÝ của tôi: ([\s\S]*?)\n\(Đây là trao đổi/.exec(text)?.[1] ?? '').trim()
  if (/\nTôi đồng ý đề xuất bạn vừa nêu/.test(text)) return 'Sửa theo đề xuất của agent ở trên.'
  return many.length > 1 ? `Nhờ sửa theo góp ý (cùng ${many.join(', ')}).` : 'Nhờ sửa theo góp ý của reviewer.'
}

type PointTalk = { talks: Array<{ who: 'user' | 'agent'; text: string; running?: boolean; fix?: boolean }>; fixed: boolean; fixing: boolean; fixedAt?: number; fixedParts?: string[] }

/**
 * The part's thread split by review point: what was said about R47 (asked to fix — alone or with others —,
 * discussed, or carried on from the chat) and the agent's answers. `fixed` is the old reading of a point's status
 * (before the app recorded it, part-state): a fix asked for it was answered by a turn that rewrote this part.
 */
export function talksByPoint(thread: Thread, title: string): Map<string, PointTalk> {
  const out = new Map<string, PointTalk>()
  const of = (id: string) => out.get(id) ?? (out.set(id, { talks: [], fixed: false, fixing: false }), out.get(id)!)
  let cur: string[] = []
  let asked = false
  for (const m of thread) {
    if (m.role === 'user') {
      const fix = fixIdsOf(m.text)
      cur = fix.length ? fix : talkIdsOf(m.text)
      asked = fix.length > 0
      const text = saidIn(m.text, !asked, fix)
      for (const id of cur) {
        of(id).talks.push({ who: 'user', text, running: m.running })
        // Asked to fix: in progress until the agent's answer to it is in.
        if (asked) of(id).fixing = true
      }
    } else
      for (const id of cur) {
        const it = of(id)
        // `fix`: its answer to a fix asked for (it reports what it changed — nothing left to take up).
        it.talks.push({ who: 'agent', text: m.running ? 'Agent đang trả lời…' : m.text, running: m.running, ...(asked ? { fix: true } : {}) })
        if (!m.running) it.fixing = false
        if (asked && !m.running && m.parts?.includes(title)) {
          it.fixed = true
          it.fixedAt = m.at
          it.fixedParts = m.parts
        }
      }
  }
  return out
}

/**
 * Each part's talk from the task's messages, in order: the user's messages on it (feedback sent on a part — not
 * taken back) and the agent's answers. Feedback sent together is answered by one turn, shown on every part it named.
 */
export function partThreads(rows: Array<{ role: string; state: string; body: string; at: number; parts?: string[] }>, parse: (body: string) => { title: string; text: string } | null): Map<string, Thread> {
  const threads = new Map<string, Thread>()
  let open: Thread[] = []
  for (const m of rows) {
    if (m.role === 'user') {
      if (m.state === 'cancelled') continue
      const p = parse(m.body)
      if (!p) {
        open = []
        continue
      }
      const list = threads.get(p.title) ?? []
      list.push({ role: 'user', text: p.text, at: m.at, running: m.state === 'queued' })
      threads.set(p.title, list)
      if (!open.includes(list)) open.push(list)
    } else if (m.role === 'agent' && open.length) {
      const item = { role: 'agent' as const, text: m.body, at: m.at, running: m.state === 'running', parts: m.parts ?? [] }
      for (const list of open) list.push(item)
      if (m.state !== 'running') open = []
    }
  }
  return threads
}

const line = (who: 'user' | 'agent', text: string) => `- ${who === 'user' ? 'Người dùng' : 'Agent'}: ${text.trim().replace(/\n/g, '\n  ')}`

/**
 * For the agent: everything said before about these points, word for word and in order — what was agreed there is
 * decided, not to be undone (a one-line summary of the user's asks lost the agent's answers, and with them what the
 * user had agreed to).
 */
export function pointTalkText(thread: Thread, title: string, points: Array<{ id: string; title?: string; comment?: string }>): string {
  const talks = talksByPoint(
    thread.filter((x) => !x.running),
    title,
  )
  const blocks = points.flatMap((p) => {
    const t = talks.get(p.id)?.talks ?? []
    if (!t.length) return []
    return [`### ${p.id}${p.title ? ` · ${p.title}` : ''}`, ...(p.comment ? [`Góp ý của reviewer: ${p.comment.trim()}`] : []), ...t.map((x) => line(x.who, x.text)), '']
  })
  if (!blocks.length) return ''
  return ['## Đã trao đổi về các góp ý này — điều đã chốt ở đây PHẢI theo', 'Toàn văn, theo thứ tự. Người dùng đã đồng ý / quyết gì thì làm đúng như vậy — không làm ngược lại, không hỏi lại điều đã chốt.', '', ...blocks].join('\n').trim()
}

/** For the agent: the latest talk on a part, word for word — a follow-up typed in the chat answers it. */
export function partTalkText(thread: Thread, title: string, last = 12): string {
  const done = thread.filter((x) => !x.running).slice(-last)
  if (!done.length) return ''
  return [`## Trao đổi gần đây về phần «${title}» — tin nhắn bây giờ nối tiếp trao đổi này`, 'Toàn văn, theo thứ tự. Điều đã chốt ở đây PHẢI theo — không làm ngược lại.', ...done.map((x) => line(x.role, x.text))].join('\n')
}

/** How the agent deals with the reviewer's points (the turn's asks are about them). */
export const POINT_RULES = [
  '## Khi xử lý góp ý của reviewer',
  '- Sửa theo góp ý: sửa MỌI phần mà góp ý cần đổi để tài liệu khớp — kể cả phần ĐÃ DUYỆT hay phần người dùng tự viết — và nói rõ trong `reply` đã sửa những phần nào.',
  '- Làm đúng điều đã chốt trong trao đổi trước về góp ý đó (mục "Đã trao đổi…" / "Trao đổi gần đây…"): không làm ngược lại, không hỏi lại điều đã chốt.',
  '- Góp ý đưa ra nhiều hướng, trao đổi trước chưa chốt hướng nào, và lời nhờ bây giờ cũng không chọn hướng (vd chỉ "sửa đi", "ok sửa"): KHÔNG sửa gì — `edits`, `parts`, `settled` để trống — mà hỏi lại trong `reply`: liệt kê ngắn từng hướng ("a) … / b) …") để người dùng chọn.',
  '- Chỉ trao đổi về góp ý (chưa nhờ sửa rõ ràng): trả lời trong `reply`, không sửa.',
  '- Không sửa (không đồng ý, sai với quyết định đã chốt / UI thật, cần hỏi lại): nói lý do trong `reply`, không ghi mã đó vào `settled`.',
  '',
  '## Trả lời trao đổi về góp ý',
  '- Trả lời đúng điều người dùng vừa nói. KHÔNG mở đầu bằng "Đồng ý với góp ý" khi họ chưa hỏi bạn có đồng ý không.',
  '- Họ chưa hiểu câu hỏi / góp ý (vd "chưa rõ", "là sao", "không hiểu"): GIẢI THÍCH bằng lời thường, ngắn — chưa đề xuất sửa:',
  '  1. Tình huống cụ thể: ai, đang làm gì, chuyện gì xảy ra (vd "Bạn đang dùng tài khoản B; tài khoản A để ở nền thì bị hệ thống từ chối phiên").',
  '  2. Tài liệu hiện ghi gì cho tình huống đó, và chỗ chưa rõ / mâu thuẫn là gì.',
  '  3. Câu hỏi cần họ trả lời, hỏi lại đơn giản; có nhiều khả năng thì "a) … / b) …", mỗi cái nói người dùng app sẽ thấy gì.',
  '  Tránh mã BR / AC / R… trần trụi: nhắc tới thì kèm nó nói gì. Không thêm đề xuất sửa trừ khi họ hỏi.',
  '- Họ hỏi thông tin / phản đối / bổ sung: trả lời đúng ý đó, ngắn; không kéo sang đề xuất sửa nếu không cần.',
].join('\n')
