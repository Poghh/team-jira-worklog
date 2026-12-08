import 'server-only'

import { SKETCH_TAG, sketchesOf } from './runner'
import { type TaskView, getTaskRow, listMessages } from './store'

/** What the mockup agent is doing for one screen right now (or waits on the user for). */
export interface MockupActivity {
  state: 'sketching' | 'coding' | 'queued' | 'question' | 'choose-sketch' | 'choose-mockup'
  taskId: number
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
      if (!out[k] && s.thread?.at(-1)?.questions?.length) out[k] = { state: 'question', taskId: t.id }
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
  }
  return out
}
