/*
 * What the user answered to the agent's questions on review points, read back from the messages that sent the answers:
 * «A» / «B» alone do not tell a fix from a refusal once the question is gone. Pure.
 */

import { askParts } from './ask-options'
import { DECIDED_HEAD } from './model'
import { keepsCode } from './pr-left'

export interface PastAnswer {
  commentId: number
  /** What the reviewer said, one sentence; '' = not kept. */
  point: string
  /** What the agent asked. */
  question: string
  /** The code changes, stays, or goes the user's own way (their words say which). */
  verdict: 'fix' | 'keep' | 'own'
  /** What was chosen, without the letter. */
  answer: string
}

/** One sending: the answers that went to the agent together. */
export interface AnswerRound {
  id: number
  at: number
  /** The agent has not finished with them yet. */
  pending: boolean
  items: PastAnswer[]
}

const AGENT = 'Làm theo cách bạn đề xuất.'
const SKIP = 'Không sửa điểm này.'
/** «Không sửa» on a Code review point that is not on the PR: closed at once, only the app's own line tells it. */
const CLOSED = /^Bạn chọn không sửa điểm Code review #(\d+)(?: \(([\s\S]*)\))?\. Đã đóng/

export function answersIn(body: string): PastAnswer[] {
  if (!body.startsWith(DECIDED_HEAD)) return []
  return body
    .split(/^(?=- comment_id -?\d+)/m)
    .slice(1)
    .flatMap((part): PastAnswer[] => {
      const m = /^- comment_id (-?\d+)(?: · (.*))?\n([\s\S]*?)\n {2}Người dùng quyết: ([\s\S]*)$/.exec(part)
      if (!m) return []
      const said = m[4]!.split(/\n {2}Người dùng đã trao đổi về điểm này|\n+Làm theo từng quyết định|\n+Trả kèm NGUYÊN VẸN|\n+\[[^\]\n]+\]\s*\n/)[0]!.trim()
      const ask = askParts(m[3]!.replace(/^ {2}(?:Bạn hỏi|Lần trước bạn chưa sửa, trả lời): /, '').replace(/\n {2}/g, '\n'))
      const agent = said.startsWith(AGENT)
      const skip = said.startsWith(SKIP)
      let note = (agent ? said.slice(AGENT.length) : skip ? said.slice(SKIP.length) : said).trim()
      // Sent before the choice was written out: what the agent leaned to.
      if (agent && !note) {
        const o = ask.options.find((x) => x.key === ask.pick)
        if (o) note = `Phương án ${o.key}: ${o.text}`
      }
      const keep = keepsCode({ choice: agent ? 'agent' : skip ? 'skip' : 'other', note })
      const verdict = keep ? 'keep' : agent || /^Phương án [A-H]: Sửa/i.test(note) ? 'fix' : 'own'
      return [{ commentId: Number(m[1]), point: m[2]?.trim() ?? '', question: ask.title, verdict, answer: note.replace(/^Phương án [A-H]: /, '') }]
    })
}

/** Every sending, the latest first. */
export function answerRounds(msgs: Array<{ id: number; role: string; body: string; state: string; createdAt: number }>): AnswerRound[] {
  return msgs
    .flatMap((m): AnswerRound[] => {
      if (m.role === 'app') {
        const c = CLOSED.exec(m.body)
        return c ? [{ id: m.id, at: m.createdAt, pending: false, items: [{ commentId: -Number(c[1]), point: '', question: '', verdict: 'keep', answer: c[2]?.replace(/^Phương án [A-H]: /, '') ?? '' }] }] : []
      }
      const items = m.role === 'user' ? answersIn(m.body) : []
      if (!items.length) return []
      const pending = m.state === 'queued' || (m.state === 'done' && msgs.find((x) => x.role === 'agent' && x.id > m.id)?.state === 'running')
      return [{ id: m.id, at: m.createdAt, pending, items }]
    })
    .sort((a, b) => b.id - a.id)
}

/** «1 sửa · 1 không sửa» */
export function answersCount(items: PastAnswer[]): string {
  const n = (v: PastAnswer['verdict']) => items.filter((x) => x.verdict === v).length
  return [n('fix') && `${n('fix')} sửa`, n('keep') && `${n('keep')} không sửa`, n('own') && `${n('own')} theo ý bạn`].filter(Boolean).join(' · ')
}
