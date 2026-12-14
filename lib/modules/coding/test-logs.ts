import 'server-only'

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { getRepo } from '@/lib/modules/code-review/config'

import { featureRepos } from './model'
import { getFeature, getTaskRow, patchTask } from './store'

/*
 * Logs of a hand test (step Testing): the user starts recording on a case,
 * tests on the simulator or the iPhone, stops — the app copies the app's own
 * log files (Rust tracing: SDK + MXLog lines, one ISO time per line) for that
 * time window. The agent reads an excerpt on request to trace a failure.
 * Nothing is installed on the device and nothing is sent anywhere.
 */

const run = promisify(execFile)
const LOG_DIR = path.join(process.cwd(), 'data', 'coding-test-logs')

export interface LogApp {
  bundleId: string
  name: string
}
export interface LogTarget {
  kind: 'sim' | 'device'
  id: string
  name: string
  apps: LogApp[]
}
export interface CaseLog {
  target: { kind: 'sim' | 'device'; id: string; name: string; bundleId: string }
  start: number
  /** null while recording. */
  end: number | null
  file: string
  lines: number
  errors: number
  warnings: number
  /** Lines marked DEBUG-TEMP (logs the agent added for this test). */
  marked: number
  error?: string
}

/** Executable names of the apps of a work (APP_NAME in project.yml), read from origin without a checkout. */
async function appNames(featureId: number): Promise<string[]> {
  const f = getFeature(featureId)
  const names = new Set<string>()
  for (const r of f ? featureRepos(f) : []) {
    const repo = getRepo(r.repoId)
    if (!repo?.localPath) continue
    const yml = await run('git', ['-C', repo.localPath, 'show', `origin/${r.baseRef}:project.yml`], { maxBuffer: 4 << 20 })
      .then((x) => x.stdout)
      .catch(() => '')
    const m = /^\s*APP_NAME:\s*["']?([\w .-]+?)["']?\s*$/m.exec(yml)
    if (m) names.add(m[1])
  }
  if (!names.size) names.add('ElementX')
  return [...names]
}

/** Booted simulators and connected iPhones, with the work's apps installed on each. */
export async function logTargets(featureId: number): Promise<LogTarget[]> {
  const procs = await appNames(featureId)
  const isOurs = (exe: string) => procs.some((p) => exe === p || exe.endsWith(`/${p}.app`) || exe.endsWith(`/${p}.app/`))
  const out: LogTarget[] = []
  // Simulators.
  const sims = await run('xcrun', ['simctl', 'list', 'devices', 'booted', '-j'], { maxBuffer: 8 << 20 })
    .then((x) => JSON.parse(x.stdout) as { devices: Record<string, Array<{ udid: string; name: string; state: string }>> })
    .catch(() => ({ devices: {} }))
  for (const d of Object.values(sims.devices).flat().filter((x) => x.state === 'Booted')) {
    const apps = await simApps(d.udid)
    out.push({ kind: 'sim', id: d.udid, name: `Simulator · ${d.name}`, apps: apps.filter((a) => isOurs(a.exe)).map(({ bundleId, name }) => ({ bundleId, name })) })
  }
  // iPhones connected (cable or network) and paired.
  const tmp = path.join(os.tmpdir(), `devicectl-${process.pid}-${Date.now()}.json`)
  const devs = await run('xcrun', ['devicectl', 'list', 'devices', '--json-output', tmp], { timeout: 30_000 })
    .then(() => fs.readFile(tmp, 'utf8'))
    .then((x) => (JSON.parse(x) as { result?: { devices?: Array<{ identifier: string; deviceProperties?: { name?: string }; hardwareProperties?: { udid?: string; reality?: string; marketingName?: string }; connectionProperties?: { tunnelState?: string; pairingState?: string } }> } }).result?.devices ?? [])
    .catch(() => [])
    .finally(() => fs.rm(tmp, { force: true }))
  for (const d of devs) {
    if (d.hardwareProperties?.reality !== 'physical' || d.connectionProperties?.tunnelState === 'unavailable') continue
    const udid = d.hardwareProperties?.udid ?? d.identifier
    const apps = await deviceApps(udid)
    if (apps === null) continue
    out.push({ kind: 'device', id: udid, name: `${d.deviceProperties?.name ?? 'iPhone'} (${d.hardwareProperties?.marketingName ?? 'thiết bị'})`, apps: apps.filter((a) => isOurs(a.exe)).map(({ bundleId, name }) => ({ bundleId, name })) })
  }
  return out
}

async function simApps(udid: string): Promise<Array<LogApp & { exe: string }>> {
  const plist = await run('xcrun', ['simctl', 'listapps', udid], { maxBuffer: 32 << 20 })
    .then((x) => x.stdout)
    .catch(() => '')
  if (!plist) return []
  const json = await new Promise<string>((resolve) => {
    const p = execFile('plutil', ['-convert', 'json', '-o', '-', '-'], { maxBuffer: 32 << 20 }, (err, stdout) => resolve(err ? '{}' : stdout))
    p.stdin?.end(plist)
  })
  try {
    const apps = JSON.parse(json) as Record<string, { CFBundleExecutable?: string; CFBundleDisplayName?: string; CFBundleName?: string; ApplicationType?: string }>
    return Object.entries(apps)
      .filter(([, a]) => a.ApplicationType === 'User')
      .map(([bundleId, a]) => ({ bundleId, name: a.CFBundleDisplayName || a.CFBundleName || bundleId, exe: a.CFBundleExecutable ?? '' }))
  } catch {
    return []
  }
}

async function deviceApps(udid: string): Promise<Array<LogApp & { exe: string }> | null> {
  const tmp = path.join(os.tmpdir(), `devicectl-apps-${process.pid}-${Date.now()}.json`)
  try {
    await run('xcrun', ['devicectl', 'device', 'info', 'apps', '--device', udid, '--json-output', tmp], { timeout: 45_000 })
    const d = JSON.parse(await fs.readFile(tmp, 'utf8')) as { result?: { apps?: Array<{ bundleIdentifier: string; name?: string; url?: string }> } }
    return (d.result?.apps ?? []).map((a) => ({ bundleId: a.bundleIdentifier, name: a.name || a.bundleIdentifier, exe: (a.url ?? '').replace(/\/$/, '') }))
  } catch {
    return null
  } finally {
    await fs.rm(tmp, { force: true })
  }
}

function logsOf(basis: string | null | undefined): Record<string, CaseLog> {
  try {
    const t = (JSON.parse(basis || '{}') as { testLogs?: Record<string, CaseLog> }).testLogs
    return t && typeof t === 'object' ? t : {}
  } catch {
    return {}
  }
}

export function caseLogs(basis: string | null | undefined): Record<string, CaseLog> {
  return logsOf(basis)
}

function saveLog(taskId: number, caseId: string, log: CaseLog | null) {
  let basis: Record<string, unknown> = {}
  try {
    basis = JSON.parse(getTaskRow(taskId)?.basis || '{}')
  } catch {}
  const testLogs = { ...((basis.testLogs as Record<string, CaseLog>) ?? {}) }
  if (log) testLogs[caseId] = log
  else delete testLogs[caseId]
  patchTask(taskId, { basis: JSON.stringify({ src: {}, ...basis, testLogs }) })
}

export function startCaseLog(taskId: number, caseId: string, target: CaseLog['target']): { ok: boolean; message: string } {
  if (!getTaskRow(taskId)) return { ok: false, message: 'Không thấy task.' }
  if (!target.id || !target.bundleId) return { ok: false, message: 'Chọn máy và app trước.' }
  saveLog(taskId, caseId, { target, start: Math.floor(Date.now() / 1000), end: null, file: '', lines: 0, errors: 0, warnings: 0, marked: 0 })
  return { ok: true, message: 'Đang ghi — test trên máy rồi bấm «Xong, lấy log».' }
}

export function dropCaseLog(taskId: number, caseId: string) {
  const log = logsOf(getTaskRow(taskId)?.basis)[caseId]
  if (log?.file) void fs.rm(log.file, { force: true })
  saveLog(taskId, caseId, null)
}

/** The hourly log files (UTC) the window touches: console.YYYY-MM-DD-HH.log, nse.… */
function hourFiles(start: number, end: number): string[] {
  const out: string[] = []
  for (let h = Math.floor(start / 3600) * 3600; h <= end; h += 3600) {
    const d = new Date(h * 1000).toISOString()
    const stamp = `${d.slice(0, 10)}-${d.slice(11, 13)}`
    out.push(`console.${stamp}.log`, `nse.${stamp}.log`)
  }
  return out
}

/** Copies the app's log files for the window, keeps the lines inside it. */
export async function finishCaseLog(taskId: number, caseId: string): Promise<{ ok: boolean; message: string; log?: CaseLog }> {
  const log = logsOf(getTaskRow(taskId)?.basis)[caseId]
  if (!log) return { ok: false, message: 'Case này chưa bắt đầu ghi log.' }
  const end = Math.floor(Date.now() / 1000)
  const { target } = log
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'case-log-'))
  try {
    const names = hourFiles(log.start - 60, end)
    const sub = `Library/Logs/${target.bundleId}`
    if (target.kind === 'sim') {
      const groups = await run('xcrun', ['simctl', 'get_app_container', target.id, target.bundleId, 'groups'])
        .then((x) => x.stdout)
        .catch(() => '')
      const dir = groups
        .split('\n')
        .map((l) => l.split('\t')[1]?.trim())
        .filter(Boolean)
        .map((g) => path.join(g!, sub))
        .find((d) => existsSync(d))
      if (!dir) throw new Error(`Không thấy thư mục log của ${target.bundleId} trên simulator — app đã chạy ít nhất một lần chưa?`)
      for (const n of names) if (existsSync(path.join(dir, n))) await fs.copyFile(path.join(dir, n), path.join(work, n))
    } else {
      // The app group of these apps is group.<bundle id> (BASE_APP_GROUP_IDENTIFIER = BASE_BUNDLE_IDENTIFIER).
      for (const n of names) {
        await run('xcrun', ['devicectl', 'device', 'copy', 'from', '--device', target.id, '--domain-type', 'appGroupDataContainer', '--domain-identifier', `group.${target.bundleId}`, '--source', `${sub}/${n}`, '--destination', path.join(work, n)], { timeout: 60_000 }).catch(() => null)
      }
    }
    const from = new Date((log.start - 5) * 1000).toISOString()
    const to = new Date((end + 5) * 1000).toISOString()
    const kept: string[] = []
    for (const n of (await fs.readdir(work)).sort()) {
      let keep = false
      for (const line of (await fs.readFile(path.join(work, n), 'utf8')).split('\n')) {
        const ts = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)/.exec(line)?.[1]
        if (ts) keep = ts >= from && ts <= to
        if (keep && line) kept.push(n.startsWith('nse.') ? `[nse] ${line}` : line)
      }
    }
    if (!kept.length) throw new Error('Không có dòng log nào trong khoảng thời gian test — app có chạy trên máy đã chọn không? (iPhone: app phải là bản dev cài từ Xcode.)')
    await fs.mkdir(path.join(LOG_DIR, String(taskId)), { recursive: true })
    const file = path.join(LOG_DIR, String(taskId), `${caseId.replace(/[^\w.-]/g, '_')}-${log.start}.log`)
    if (log.file && log.file !== file) await fs.rm(log.file, { force: true })
    await fs.writeFile(file, kept.join('\n') + '\n')
    const done: CaseLog = {
      ...log,
      end,
      file,
      lines: kept.length,
      errors: kept.filter((l) => /\bERROR\b|panicked/.test(l)).length,
      warnings: kept.filter((l) => /\bWARN\b/.test(l)).length,
      marked: kept.filter((l) => l.includes('DEBUG-TEMP')).length,
    }
    delete done.error
    saveLog(taskId, caseId, done)
    return { ok: true, message: `Đã lấy ${kept.length} dòng log.`, log: done }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    saveLog(taskId, caseId, { ...log, end, error: message })
    return { ok: false, message }
  } finally {
    await fs.rm(work, { recursive: true, force: true })
  }
}

/**
 * What the agent gets to read: every ERROR / WARN / panic line and the
 * DEBUG-TEMP lines (with a little context), then the last lines — capped.
 */
export async function logExcerpt(file: string, cap = 48_000): Promise<string> {
  const lines = (await fs.readFile(file, 'utf8').catch(() => '')).split('\n').filter(Boolean)
  const pick = new Set<number>()
  lines.forEach((l, i) => {
    if (/\bERROR\b|\bWARN\b|panicked|DEBUG-TEMP/.test(l)) for (let k = Math.max(0, i - 2); k <= Math.min(lines.length - 1, i + 2); k++) pick.add(k)
  })
  for (let k = Math.max(0, lines.length - 120); k < lines.length; k++) pick.add(k)
  const out: string[] = []
  let last = -1
  let size = 0
  for (const i of [...pick].sort((a, b) => a - b)) {
    const l = (i !== last + 1 && last >= 0 ? '…\n' : '') + (lines[i].length > 600 ? lines[i].slice(0, 600) + '…' : lines[i])
    size += l.length + 1
    if (size > cap) {
      out.push('… (cắt bớt)')
      break
    }
    out.push(l)
    last = i
  }
  return out.join('\n')
}
