/*
 * Questions the user asks about ONE review point (a PR comment, a Code review point, a self-review point) in the task's «Trao đổi»:
 * the message says which point it is about in its first line, so the talk shows under that point too. Pure.
 */

/** A PR comment's id, -findingId of the Code review module, or a self-review point ({@link selfPointId}). */
export type PointId = number | `s${string}`

/** A self-review point has no id of its own: known by where it is and what it says. */
export function selfPointId(f: { file: string; title: string }): `s${string}` {
  let h = 5381
  for (const c of `${f.file}\n${f.title}`) h = ((h * 33) ^ c.codePointAt(0)!) >>> 0
  return `s${h.toString(36)}`
}

/** First line of a message about a point. */
export const pointHead = (id: PointId, where = '') => `[Về ${typeof id === 'string' ? `điểm tự review #${id}` : `${id < 0 ? 'điểm Code review' : 'comment'} #${Math.abs(id)}`}${where ? ` · ${where.replace(/[[\]\n]/g, ' ')}` : ''}]`

const HEAD = /^\[Về (điểm Code review|comment|điểm tự review) #(s[a-z0-9]+|\d+)[^\]\n]*\]\n?/

export function pointOf(body: string): { id: PointId; text: string } | null {
  const m = HEAD.exec(body)
  return m ? { id: m[1] === 'điểm tự review' ? (m[2] as PointId) : m[1] === 'comment' ? Number(m[2]) : -Number(m[2]), text: body.slice(m[0].length).trim() } : null
}

export interface PointAsk<T> {
  ask: string
  at: number
  /** The answer's turn (running, done, failed), when there is one. */
  answer?: T
}

/** The talk's messages (oldest first) by the point they are about: each question with the answer that follows it. */
export function pointTalks<T extends { role: string; body: string; createdAt: number }>(rows: T[]): Record<PointId, Array<PointAsk<T>>> {
  const out: Record<PointId, Array<PointAsk<T>>> = {}
  let open: PointAsk<T> | null = null
  for (const m of rows) {
    if (m.role === 'user') {
      const p = pointOf(m.body)
      open = p ? { ask: p.text, at: m.createdAt } : null
      if (p && open) (out[p.id] ??= []).push(open)
    } else if (open) {
      open.answer = m
      open = null
    }
  }
  return out
}

/** The last exchanges about a point, for the task's agent (it does not read the talk): indented under the decision. */
export function talkForAgent(asks: Array<PointAsk<{ role: string; body: string; createdAt: number; state?: string }>>, max = 1200): string {
  const said = asks.filter((a) => a.answer?.body && (a.answer.state ?? 'done') === 'done').slice(-3)
  if (!said.length) return ''
  const cut = (s: string) => (s.length > max ? `${s.slice(0, max)}…` : s).replace(/\n+/g, '\n    ')
  return ['  Người dùng đã trao đổi về điểm này (tham khảo, quyết định ở trên mới là việc phải làm):', ...said.flatMap((a) => [`    Hỏi: ${cut(a.ask)}`, `    Đáp: ${cut(a.answer!.body)}`])].join('\n')
}
