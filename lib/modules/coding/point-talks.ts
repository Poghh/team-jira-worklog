/** A part's thread as the app shows it: what the user and the agent said, in order. */
type Thread = Array<{ role: 'user' | 'agent'; text: string; running?: boolean; parts?: string[] }>

/** A message about the reviewer's points (fix one, fix several, talk about one): not a new change of the user's own. */
export const isPointAsk = (text: string) => /^(Sửa theo góp ý R\d+ |Sửa theo các góp ý của reviewer:|Về góp ý R\d+ )/.test(text)

/**
 * The part's thread split by review point: what was said about R47 (asked to fix — alone or with others —
 * or discussed) and the agent's answers. `fixed`: a fix asked for it was answered by a turn that rewrote this part.
 */
export function talksByPoint(thread: Thread, title: string): Map<string, { talks: Array<{ who: 'user' | 'agent'; text: string; running?: boolean }>; fixed: boolean; fixing: boolean }> {
  const out = new Map<string, { talks: Array<{ who: 'user' | 'agent'; text: string; running?: boolean }>; fixed: boolean; fixing: boolean }>()
  const of = (id: string) => out.get(id) ?? (out.set(id, { talks: [], fixed: false, fixing: false }), out.get(id)!)
  let cur: string[] = []
  let asked = false
  for (const m of thread) {
    if (m.role === 'user') {
      const talk = /^Về góp ý (R\d+) /.exec(m.text)?.[1]
      const one = /^Sửa theo góp ý (R\d+) /.exec(m.text)?.[1]
      const many = /^Sửa theo các góp ý của reviewer:/.test(m.text) ? [...m.text.matchAll(/^- (R\d+) ·/gm)].map((x) => x[1]!) : []
      cur = talk ? [talk] : one ? [one] : many
      asked = !talk && cur.length > 0
      const said = talk ? (/\nÝ của tôi: ([\s\S]*?)\n\(Đây là trao đổi/.exec(m.text)?.[1] ?? '').trim() : many.length ? `Nhờ sửa theo đề xuất (cùng ${many.join(', ')}).` : 'Nhờ sửa theo đề xuất.'
      for (const id of cur) {
        of(id).talks.push({ who: 'user', text: said, running: m.running })
        // Asked to fix: in progress until the agent's answer to it is in.
        if (asked) of(id).fixing = true
      }
    } else
      for (const id of cur) {
        const it = of(id)
        it.talks.push({ who: 'agent', text: m.running ? 'Agent đang trả lời…' : m.text, running: m.running })
        if (!m.running) it.fixing = false
        if (asked && !m.running && m.parts?.includes(title)) it.fixed = true
      }
  }
  return out
}

/**
 * The reviewer's points on a part not dealt with yet: neither fixed (by the reviewer's word, the agent's `settled`, or
 * a fix asked for it that changed the part) nor resolved by the user. Approving the part waits for none to be left.
 */
export function pointsLeft<P extends { id: string; status: string }>(items: P[], thread: Thread, title: string): P[] {
  const talks = talksByPoint(thread, title)
  return items.filter((x) => x.status !== 'fixed' && x.status !== 'resolved' && !talks.get(x.id)?.fixed)
}
