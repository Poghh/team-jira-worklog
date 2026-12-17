import 'server-only'

import { rulesOf } from './mockup-rules'
import { mockupSlugs } from './mockup-screens'
import { SKETCH_TAG, sketchesOf } from './runner'
import { type TaskView, getTaskRow, listMessages } from './store'

/** What the mockup agent is doing for one screen right now (or waits on the user for). */
export interface MockupActivity {
  state: 'sketching' | 'coding' | 'queued' | 'question' | 'choose-sketch' | 'choose-mockup' | 'recheck' | 'review' | 'not-started'
  taskId: number
  /** recheck: the shared rules settled after this screen was, not checked against it yet. */
  rules?: string[]
}

const low = (s: string) => s.trim().toLowerCase()

/**
 * Per screen ("<repoId>:<screen name lower case>"): the agent drawing its
 * sketch or coding its mockup, a turn waiting in line, or options waiting for
 * the user to choose — read from the mockup tasks' messages.
 */
export function mockupActivity(tasks: TaskView[]): Record<string, MockupActivity> {
  const out: Record<string, MockupActivity> = {}
  for (const t of tasks.filter((x) => x.uiMockup && x.state !== 'merged')) {
    const msgs = listMessages(t.id)
    const running = msgs.find((m) => m.role === 'agent' && m.state === 'running')
    const screenOf = (body: string): string => {
      const sk = /^\[Phác thảo\] slug=\S+ \| (.+)$/m.exec(body)
      if (sk) return sk[1]
      const mk = /^\[Mockup\] Màn: (.+?)(?: \((?:mới|chỉnh sửa)\))?$/m.exec(body)
      return mk?.[1] ?? ''
    }
    // The ask a running turn works on: the last user message before it.
    if (running) {
      const ask = [...msgs].reverse().find((m) => m.role === 'user' && m.createdAt <= running.createdAt + 5 && screenOf(m.body))
      if (ask) out[`${t.repoId}:${low(screenOf(ask.body))}`] = { state: ask.body.startsWith(SKETCH_TAG) ? 'sketching' : 'coding', taskId: t.id }
      // The first turn reads the screen from the task's note (made by "Làm mockup").
      else if (screenOf(t.note)) out[`${t.repoId}:${low(screenOf(t.note))}`] = { state: 'coding', taskId: t.id }
    }
    for (const q of msgs.filter((m) => m.role === 'user' && m.state === 'queued')) {
      const k = `${t.repoId}:${low(screenOf(q.body))}`
      if (screenOf(q.body) && !out[k]) out[k] = { state: 'queued', taskId: t.id }
    }
    // The agent asks the user something: in the sketch talk (its last answer has questions), or at the end of a mockup turn.
    for (const s of Object.values(sketchesOf(getTaskRow(t.id)?.basis ?? ''))) {
      const k = `${t.repoId}:${low(s.screen)}`
      const last = s.thread?.at(-1)
      // Coded since the question was asked: the mockup went on without it — no longer waiting on the user.
      const codedSince = last ? msgs.some((m) => m.role === 'user' && screenOf(m.body) && !m.body.startsWith(SKETCH_TAG) && low(screenOf(m.body)) === low(s.screen) && m.createdAt * 1000 > Date.parse(last.at)) : false
      if (!out[k] && last?.questions?.length && !codedSince) out[k] = { state: 'question', taskId: t.id }
    }
    if (t.state === 'question' && (t.result?.question || t.result?.summary)) {
      const last = [...msgs].reverse().find((m) => m.role === 'user' && /^\[Mockup\]/m.test(m.body))
      for (const name of [...(t.result?.mockupOptions ?? []).map((o) => o.screen), last ? screenOf(last.body) : '']) {
        const k = `${t.repoId}:${low(name)}`
        if (name && !out[k]) out[k] = { state: 'question', taskId: t.id }
      }
    }
    // Waiting on the user: sketches with none chosen; coded options not chosen (the agent asked).
    for (const s of Object.values(sketchesOf(getTaskRow(t.id)?.basis ?? ''))) {
      const k = `${t.repoId}:${low(s.screen)}`
      if (!out[k] && !s.chosen && s.options.length) out[k] = { state: 'choose-sketch', taskId: t.id }
    }
    if (t.state === 'question')
      for (const o of t.result?.mockupOptions ?? []) {
        const k = `${t.repoId}:${low(o.screen)}`
        if (!out[k] && o.option) out[k] = { state: 'choose-mockup', taskId: t.id }
      }
    // The task's turn is over and its mockup waits on the user (review the shots, commit / merge to settle it),
    // or it was made and never started: every screen of its brief, unless something above says more.
    // A redo settled by the user («Chốt mockup làm lại» / an option chosen) waits on nothing — commit / merge is apart.
    const settled = /"remockSettled"\s*:/.test(getTaskRow(t.id)?.basis ?? '')
    const waiting = settled ? null : ['ready', 'committed', 'pushed', 'pr'].includes(t.state) ? 'review' : t.state === 'new' && !running ? 'not-started' : null
    if (waiting)
      for (const m of t.note.matchAll(/^\[Mockup\] Màn:\s*(.+?)(?:\s+\((?:mới|chỉnh sửa)\))?\s*$/gm)) {
        const k = `${t.repoId}:${low(m[1])}`
        if (!out[k]) out[k] = { state: waiting, taskId: t.id }
      }
    // Settled before a shared rule came from another screen: to be checked again (the screen's page asks the agent).
    const basis = getTaskRow(t.id)?.basis ?? ''
    const { rules, review } = rulesOf(basis)
    const sketches = sketchesOf(basis)
    const slugs = mockupSlugs(t.id)
    for (const [slug, ids] of Object.entries(review)) {
      const pending = rules.filter((r) => ids.includes(r.id)).map((r) => r.rule)
      const screen = sketches[slug]?.screen ?? slugs.find((x) => x.slug === slug)?.screen ?? ''
      const k = `${t.repoId}:${low(screen)}`
      // A screen can be flagged under its sketch slug and its mockup slug: the rules of both.
      if (screen && pending.length && (!out[k] || out[k].state === 'recheck')) out[k] = { state: 'recheck', taskId: t.id, rules: [...new Set([...(out[k]?.rules ?? []), ...pending])] }
    }
  }
  return out
}
