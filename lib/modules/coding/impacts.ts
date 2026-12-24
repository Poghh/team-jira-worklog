/**
 * The impact warnings a document's turns leave on its parts, and whether an agent's check of a change ("Agent đã đối
 * chiếu…" on the work page) still waits for the user. Pure: works on the task's messages.
 */
import { parseAgentResult } from './model'
import { askKind } from './part-state'
import { impactAsked, parseSectionMessage } from './sections'

/** Head of the note the app writes when the user puts a part back to an earlier version. */
export const UNDO_TAG = '[Hoàn tác]'

export interface Impact {
  /** `<message id>:<part title>` */
  key: string
  /** The parts whose edit raised it (none: the turn changed no part). */
  from: string[]
  kind: 'conflict' | 'unneeded' | 'update'
  why: string
  at: number
  /** The agent was already asked to fix it (queued or at work, from any screen) — not to be sent again. */
  asked?: boolean
}

type Msg = { id: number; role: string; state: string; body: string; result?: string | null; createdAt: number }

const resultOf = (m: Msg) => {
  try {
    return parseAgentResult(JSON.parse(m.result || 'null'))
  } catch {
    return null
  }
}

/** Open warnings per part title: gone once the part changes again, a turn asked about them ends, or they are `seen`. */
export function openImpacts(msgs: Msg[], seen: string[]): Map<string, Impact[]> {
  const impacts = new Map<string, Impact[]>()
  // What the user asked of each part since the last agent turn (the turn that answers them).
  let asks = new Map<string, string[]>()
  // …and those no turn has finished yet (queued, or the turn at work now): cleared only by a turn that ended.
  let open = new Map<string, string[]>()
  for (const m of msgs) {
    const sec = m.role === 'user' ? parseSectionMessage(m.body) : null
    if (sec) asks.set(sec.title, [...(asks.get(sec.title) ?? []), sec.text])
    if (sec) open.set(sec.title, [...(open.get(sec.title) ?? []), sec.text])
    if (m.role === 'agent' && m.state !== 'running') open = new Map()
    // The user put the part back: what warned about it no longer reads on the text.
    if (sec && m.state === 'done' && sec.text.startsWith(UNDO_TAG)) {
      impacts.delete(sec.title)
      continue
    }
    if (m.role !== 'agent') continue
    const answered = asks
    asks = new Map()
    if (m.state !== 'done' || !m.result) continue
    const out = resultOf(m)
    const titles = [...(out?.parts ?? []).map((x) => x.title), ...(out?.edits ?? []).map((x) => x.part)]
    // A part asked about its warnings is answered by this turn even when the agent kept it as is (and said why in its
    // reply): the warnings asked about are dealt with, else they stay and get sent again and again.
    const kept = [...answered].filter(([t, said]) => !titles.includes(t) && said.length && said.every(impactAsked)).map(([t]) => t)
    for (const t of [...titles, ...kept]) {
      // Asked to fix some warnings: those are done, the others still stand — any other change reads anew.
      const said = answered.get(t) ?? []
      const left = said.length && said.every(impactAsked) ? (impacts.get(t) ?? []).filter((y) => !said.some((a) => a.includes(y.why))) : []
      if (left.length) impacts.set(t, left)
      else impacts.delete(t)
    }
    for (const x of out?.impacts ?? []) {
      if (titles.includes(x.title)) continue
      const list = (impacts.get(x.title) ?? []).filter((y) => y.why !== x.why)
      list.push({ key: `${m.id}:${x.title}`, from: [...new Set(titles)], kind: x.kind, why: x.why, at: m.createdAt })
      impacts.set(x.title, list)
    }
  }
  const gone = new Set(seen)
  const out = new Map<string, Impact[]>()
  for (const [title, list] of impacts) {
    // Asks no agent turn has answered yet (queued or running): the warnings they name are on their way.
    const pending = (open.get(title) ?? []).filter(impactAsked)
    const warn = list.filter((x) => !gone.has(x.key)).map((x) => (pending.some((t) => t.includes(x.why)) ? { ...x, asked: true } : x))
    if (warn.length) out.set(title, warn)
  }
  return out
}

/**
 * Whether what the agent said when it checked a change (`reply`) is dealt with, so its line leaves the work page
 * without a click on «Đã xem»: the warnings it raised are all fixed or dismissed and, when it edited a document, every
 * part is approved. With no warning to go by: the agent answered a later ask of the user on this task (its own
 * review-and-fix turns do not count — the user has not looked yet).
 */
export function checkSettled(msgs: Msg[], reply: Msg, o: { seen: string[]; editedDoc: boolean; allApproved: boolean }): boolean {
  if ([...openImpacts(msgs, o.seen).values()].flat().some((x) => x.key.startsWith(`${reply.id}:`))) return false
  if (o.editedDoc) return o.allApproved
  if (resultOf(reply)?.impacts.length) return true
  const after = msgs.filter((m) => m.id > reply.id)
  const ask = after.findIndex((m) => m.role === 'user' && m.state === 'done' && Boolean(m.body.trim()) && ['request', 'points'].includes(askKind(parseSectionMessage(m.body)?.text ?? m.body)))
  return ask >= 0 && after.slice(ask + 1).some((m) => m.role === 'agent' && m.state === 'done')
}
