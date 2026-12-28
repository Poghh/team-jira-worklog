import 'server-only'

import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import { getCodingConfig, isShared, memberSlug } from './config'
import { folderExists } from './drive'
import { type MateRequest, type MateTesting, type MateTestingFile, forTeam, parseTestingFile, requestKey, withRequests } from './mate-testing-model'
import { parseSteps } from './model'
import { getFeature, getTaskRow, insertMessage, listFeatures, listTasks, patchFeature, toTask } from './store'
import { readTeam } from './team'
import type { TaskTesting } from './testing'

const DAY = 86_400_000
const g = globalThis as unknown as { __testingShare?: Map<number, { timer?: NodeJS.Timeout; hash: string }>; __mateRequestsAt?: number }

const fileOf = (folder: string, member: string) => path.join(folder, 'testing', `${member}.json`)

/** This machine's step Testing → testing/<member>.json, written only when it changed. No GitHub call. */
async function shareTesting(featureId: number, data?: TaskTesting[]) {
  const f = getFeature(featureId)
  const cfg = getCodingConfig()
  if (!f?.folder || !cfg.member || !isShared(cfg, f.folder) || !(await folderExists(f.folder))) return
  const all = data ?? (await (await import('./testing')).featureTesting(featureId, false))
  // Given back to its owner: the list is theirs again.
  const back = new Set(listTasks(featureId).filter((t) => t.handedBack).map((t) => t.id))
  const me = memberSlug(cfg.member)
  const body: Omit<MateTestingFile, 'updatedAt'> = { version: 1, member: me, tasks: forTeam(all.filter((t) => !back.has(t.taskId))), seen: parseSteps(getFeature(featureId)!.steps).mateSeen ?? {} }
  const hash = createHash('sha1').update(JSON.stringify(body)).digest('hex')
  const shares = (g.__testingShare ??= new Map())
  if (shares.get(featureId)?.hash === hash) return
  const file = fileOf(f.folder, me)
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`
  try {
    await fs.writeFile(tmp, JSON.stringify({ ...body, updatedAt: new Date().toISOString() }))
    await fs.rename(tmp, file)
  } finally {
    await fs.rm(tmp, { force: true })
  }
  shares.set(featureId, { ...shares.get(featureId), hash })
}

/** Shares step Testing shortly: many changes at once (a turn ending) make one write. */
export function shareTestingSoon(featureId: number, wait = 10_000) {
  const shares = (g.__testingShare ??= new Map())
  const s = shares.get(featureId) ?? { hash: '' }
  if (s.timer) return
  s.timer = setTimeout(() => {
    shares.get(featureId)!.timer = undefined
    void shareTesting(featureId).catch((err) => console.error('[coding] share testing', err))
  }, wait)
  s.timer.unref()
  shares.set(featureId, s)
}

/** Teammates' step Testing for this work. Reads the shared folder only. */
export async function mateTesting(featureId: number): Promise<MateTesting[]> {
  const f = getFeature(featureId)
  if (!f?.folder) return []
  const me = memberSlug(getCodingConfig().member)
  const names = (await fs.readdir(path.join(f.folder, 'testing')).catch(() => [] as string[])).filter((n) => n.endsWith('.json') && n !== `${me}.json`).sort()
  if (!names.length) return []
  const team = await readTeam(f.folder)
  // Carried on by this machine or by someone else: listed where the work goes on.
  const taken = new Set([
    ...listTasks(f.id).filter((t) => t.fromTeam && !t.handedBack).map((t) => t.fromTeam),
    ...team.flatMap((m) => m.tasks.filter((t) => t.fromTeam && !t.handedBack).map((t) => t.fromTeam)),
  ])
  const sent = parseSteps(f.steps).mateRequests ?? []
  const out: MateTesting[] = []
  for (const n of names) {
    const file = parseTestingFile(await fs.readFile(path.join(f.folder, 'testing', n), 'utf8').catch(() => ''))
    if (!file || `${file.member}.json` !== n || team.find((m) => m.member === file.member)?.left) continue
    const skip = new Set(file.tasks.map((t) => t.taskId).filter((id) => taken.has(`${file.member}:${id}`)))
    const m = withRequests(file, me, sent, skip)
    if (m.tasks.length) out.push(m)
  }
  return out
}

/** Keeps a request for a teammate's machine: it goes out with this member's status file. */
export function addMateRequest(featureId: number, member: string, taskId: number, op: MateRequest['op']): void {
  const steps = parseSteps(getFeature(featureId)!.steps)
  const prev = (steps.mateRequests ?? []).filter((r) => Date.now() - Date.parse(r.at) < 30 * DAY)
  // Two presses in the same millisecond stay two requests.
  const at = new Date(Math.max(Date.now(), ...prev.map((r) => Date.parse(r.at) + 1))).toISOString()
  patchFeature(featureId, { steps: JSON.stringify({ ...steps, mateRequests: [...prev, { member, taskId, at, op }].slice(-300) }) })
}

/**
 * Teammates' presses on this machine's step Testing (their status files), each carried out once. Reads local files
 * only; at most every 30 s.
 */
export async function takeMateRequests(): Promise<void> {
  const now = Date.now()
  if (now - (g.__mateRequestsAt ?? 0) < 30_000) return
  g.__mateRequestsAt = now
  const me = memberSlug(getCodingConfig().member)
  if (!me) return
  for (const f of listFeatures('active')) {
    if (!f.folder) continue
    const todo = (await readTeam(f.folder).catch(() => []))
      .flatMap((m) => (m.mateRequests ?? []).filter((r) => r.member === me && now - Date.parse(r.at) < 30 * DAY).map((r) => ({ from: m.member, r })))
      .sort((a, b) => a.r.at.localeCompare(b.r.at))
    let did = false
    for (const { from, r } of todo) {
      const key = requestKey(from, r)
      if (parseSteps(getFeature(f.id)!.steps).mateSeen?.[key]) continue
      // Marked before it runs: a crash half-way does not run a paid turn twice.
      markSeen(f.id, key, { ok: true, message: '' })
      did = true
      const t = getTaskRow(r.taskId)
      const got = !t || t.featureId !== f.id ? { ok: false, message: 'Task không còn trên máy này.' } : await carryOut(from, r).catch((err: unknown) => ({ ok: false, message: err instanceof Error ? err.message : String(err) }))
      markSeen(f.id, key, { ok: got.ok, message: got.message.slice(0, 300) })
      if (t && !got.ok) insertMessage({ taskId: t.id, role: 'app', body: `${from} gửi yêu cầu ở bước Testing nhưng không làm được: ${got.message}`, state: 'done' })
    }
    if (did) await (await import('./runner')).refreshStatus(f.id)
  }
}

function markSeen(featureId: number, key: string, v: { ok: boolean; message: string }) {
  const steps = parseSteps(getFeature(featureId)!.steps)
  // Kept longer than a request lives, so none runs again.
  const kept = Object.fromEntries(Object.entries(steps.mateSeen ?? {}).filter(([k]) => Date.now() - Date.parse(k.slice(k.indexOf('@') + 1)) < 60 * DAY))
  patchFeature(featureId, { steps: JSON.stringify({ ...steps, mateSeen: { ...kept, [key]: v } }) })
}

async function carryOut(from: string, { taskId, at, op }: MateRequest): Promise<{ ok: boolean; message: string }> {
  if (toTask(getTaskRow(taskId)!).handedBack) return { ok: false, message: 'Task đã trả lại cho người làm chính.' }
  const a = await import('@/app/m/coding/actions')
  switch (op.kind) {
    case 'set': {
      const { setCaseResult } = await import('./testing')
      const r = await setCaseResult(taskId, op.caseId, op.status, op.note, false, { by: from, at: Math.floor(Date.parse(at) / 1000) })
      // Same as a fail recorded here: the agent looks for the cause from what the tester saw.
      if (r.ok && op.status === 'fail') {
        const asked = await a.caseAgentAction(taskId, op.caseId, 'log')
        if (!asked.ok) return { ok: false, message: `Đã ghi fail, chưa gửi được cho agent: ${asked.message}` }
      }
      return r
    }
    case 'agent':
      return a.caseAgentAction(taskId, op.caseId, op.ask, op.to, op.note)
    case 'tool':
      return a.askToolAction(taskId, op.caseIds, op.note, op.slug)
    case 'retest':
      return a.retestCasesAction(taskId)
    case 'sdkTest':
      return a.sdkJobAction(taskId, 'testAll')
    case 'debugOff':
      return a.removeDebugAction(taskId)
  }
}
