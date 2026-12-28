import 'server-only'

import { execFile, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { folderExists } from './drive'
import { accountsIn } from './log-excerpt'
import { SUPERVISE, bootTime, pidAlive, stripAnsi } from './sdk-local'
import { getFeature, listTasks } from './store'
import { PANEL_FILE, SCRIPT_FILE, type TestTool, fillNames, hideTokens, namesIn, parseTestTool, toolCommand } from './test-tool-model'
import { panelMessage } from './tool-panel'

/*
 * The test tools of a work: `test-tools/<slug>/` in its shared folder (tool.json + the script), so teammates have them
 * too. What this machine did with them (read and accepted, values typed, the run) stays in data/coding-test-tools.
 * A script runs only after the user accepted that exact text here: a new version, from the agent or a teammate, asks again.
 */

const run = promisify(execFile)
const LOCAL = path.join(process.cwd(), 'data', 'coding-test-tools')
const PATHS = ['/opt/homebrew/bin', '/usr/local/bin', path.dirname(process.execPath), '/usr/bin', '/bin', '/usr/sbin', '/sbin']
export const DEFAULT_PORT = 8899
/** Makes mitmdump write its log line by line. */
const LINES = path.join(process.cwd(), 'lib', 'modules', 'coding', 'mitm-lines.py')
/** Joins the script to its control panel. */
const CONTROL = path.join(process.cwd(), 'lib', 'modules', 'coding', 'tool-control.py')

interface Local {
  /** Hash of the version the user read and accepted. */
  accepted?: string
  values?: Record<string, string>
  port?: number
  lan?: boolean
  /** `title`: the case it was turned on for ('' = values typed by hand). */
  run?: { pid: number; startedAt: number; hash: string; title?: string }
}

export interface TestToolView extends TestTool {
  hash: string
  accepted: boolean
  values: Record<string, string>
  port: number
  lan: boolean
  state: 'off' | 'running' | 'failed'
  /** Running, but the script was changed after it was turned on. */
  outdated: boolean
  startedAt: number
  /** The case it is on for. */
  onFor: string
  log: string
  /** The program it needs is not on this machine: how to get it. */
  missing: string
  /** This Mac's address on the network, for a real device. */
  lanIp: string
}

const rootOf = (featureId: number) => {
  const folder = getFeature(featureId)?.folder
  return folder ? path.join(folder, 'test-tools') : ''
}
const localBase = (featureId: number, slug: string) => path.join(LOCAL, `${featureId}-${slug}`)
const controlFile = (featureId: number, slug: string) => `${localBase(featureId, slug)}.control.jsonl`
const stateFile = (featureId: number, slug: string) => `${localBase(featureId, slug)}.state.json`
const readLocal = async (featureId: number, slug: string): Promise<Local> =>
  JSON.parse(await fs.readFile(`${localBase(featureId, slug)}.json`, 'utf8').catch(() => '{}')) as Local
async function writeLocal(featureId: number, slug: string, v: Local) {
  await fs.mkdir(LOCAL, { recursive: true })
  await fs.writeFile(`${localBase(featureId, slug)}.json`, JSON.stringify(v))
}
const hashOf = (t: TestTool) => createHash('sha256').update(JSON.stringify([t.runner, t.hosts, t.options.map((o) => o.key), t.script, ...(t.panel ? [t.panel] : [])])).digest('hex').slice(0, 16)

/** The real accounts behind the names the cases use («Tài khoản thứ nhất»…): typed once per work, kept on this machine. */
const namesFile = (featureId: number) => path.join(LOCAL, `${featureId}.accounts.json`)
export const toolNames = async (featureId: number): Promise<Record<string, string>> => JSON.parse(await fs.readFile(namesFile(featureId), 'utf8').catch(() => '{}')) as Record<string, string>

/** The version read and accepted, and where the tests run: kept as soon as said. */
export async function setToolPrefs(featureId: number, slug: string, p: { accepted?: string; lan?: boolean; port?: number }): Promise<{ ok: boolean; message: string }> {
  const t = await readTool(featureId, slug)
  if (!t) return { ok: false, message: 'Không đọc được tool, tải lại trang.' }
  if (p.accepted && p.accepted !== hashOf(t)) return { ok: false, message: 'Script vừa đổi: tải lại trang và đọc bản mới.' }
  if (p.port !== undefined && !(p.port >= 1024 && p.port <= 65535)) return { ok: false, message: 'Cổng phải từ 1024 tới 65535.' }
  await writeLocal(featureId, slug, { ...(await readLocal(featureId, slug)), ...p })
  return { ok: true, message: '' }
}

/** Turns the tool on with a case's own values; `names`: the accounts it waits for. On for another case: turned over. */
export async function startToolForCase(featureId: number, slug: string, hash: string, title: string, names: Record<string, string>): Promise<{ ok: boolean; message: string }> {
  const t = await readTool(featureId, slug)
  const c = t?.cases.find((x) => x.title === title)
  // A case written after the tool: with a panel it needs no values of its own.
  if (!t || (!c && !t.panel)) return { ok: false, message: 'Tool không có giá trị cho case này, tải lại trang.' }
  const l = await readLocal(featureId, slug)
  if (l.accepted !== hash) return { ok: false, message: 'Đọc và duyệt script ở khung «Tool test» trước.' }
  // With a panel it starts with nothing changed: the tester picks the account and the situation there.
  const need = t.panel || !c ? [] : namesIn(c.values)
  const given = Object.fromEntries(need.map((n) => [n, String(names[n] ?? '').trim().slice(0, 200)]))
  const empty = need.find((n) => !given[n])
  if (empty) return { ok: false, message: `Điền tên của «${empty}» trước.` }
  if (need.length) {
    await fs.mkdir(LOCAL, { recursive: true })
    await fs.writeFile(namesFile(featureId), JSON.stringify({ ...(await toolNames(featureId)), ...given }))
  }
  if (l.run) {
    const off = await stopTestTool(featureId, slug)
    if (!off.ok) return off
    await new Promise((r) => setTimeout(r, 1000))
  }
  const values = Object.fromEntries(t.options.map((o) => [o.key, t.panel || !c ? o.value : fillNames(c.values[o.key] ?? o.value, given)]))
  return startTestTool(featureId, slug, hash, { values, port: l.port ?? DEFAULT_PORT, lan: l.lan ?? false }, title)
}

const seenIn = new Map<string, string[]>()
/** Accounts on the test device, from the newest logs recorded for this work's cases: offered instead of typed. */
export async function seenAccounts(featureId: number): Promise<string[]> {
  const files: Array<{ file: string; at: number }> = []
  for (const t of listTasks(featureId)) {
    const dir = path.join(process.cwd(), 'data', 'coding-test-logs', String(t.id))
    for (const n of await fs.readdir(dir).catch(() => [] as string[])) if (n.endsWith('.log')) files.push({ file: path.join(dir, n), at: Number(/-(\d+)\.log$/.exec(n)?.[1] ?? 0) })
  }
  const out = new Set<string>()
  for (const { file } of files.sort((a, b) => b.at - a.at).slice(0, 3)) {
    // A finished log does not change; one being written has its own name until then.
    const key = `${file}:${(await fs.stat(file).catch(() => null))?.size ?? 0}`
    if (!seenIn.has(key)) seenIn.set(key, accountsIn(await fs.readFile(file, 'utf8').catch(() => '')))
    for (const a of seenIn.get(key)!) out.add(a)
  }
  return [...out]
}

/** No panel is an answer; a shared folder that fails to read is not. */
const ifMissing = (err: NodeJS.ErrnoException) => {
  if (err.code === 'ENOENT') return ''
  throw err
}

async function readTool(featureId: number, slug: string): Promise<TestTool | null> {
  const root = rootOf(featureId)
  if (!root || !/^[a-z0-9][a-z0-9-]{1,40}$/.test(slug)) return null
  try {
    const meta = JSON.parse(await fs.readFile(path.join(root, slug, 'tool.json'), 'utf8')) as Record<string, unknown>
    const file = SCRIPT_FILE[meta.runner as TestTool['runner']]
    const t = file ? parseTestTool({ ...meta, slug, script: await fs.readFile(path.join(root, slug, file), 'utf8'), panel: await fs.readFile(path.join(root, slug, PANEL_FILE), 'utf8').catch(ifMissing) }) : null
    return t && typeof t !== 'string' ? t : null
  } catch {
    return null
  }
}

/** The script does not even parse: said before the user tries it. Nothing of it is run. */
async function syntaxError(t: TestTool, file: string): Promise<string> {
  const check: [string, string[]] = t.runner === 'node' ? [process.execPath, ['--check', file]] : ['/usr/bin/python3', ['-I', '-c', 'import ast,sys; ast.parse(open(sys.argv[1], encoding="utf-8").read())', file]]
  return run(check[0], check[1], { timeout: 15_000 }).then(
    () => '',
    (err: { stderr?: string; message?: string }) => (err.stderr || err.message || 'lỗi cú pháp').trim().split('\n').slice(-3).join(' ').slice(0, 300),
  )
}

/** Keeps what the agent wrote; gives back what is wrong, a line each. */
export async function saveTestTools(featureId: number, tools: TestTool[]): Promise<string[]> {
  const folder = getFeature(featureId)?.folder ?? ''
  if (!tools.length) return []
  if (!folder || !(await folderExists(folder))) return ['không mở được thư mục chung của việc, tool chưa lưu']
  const bad: string[] = []
  for (const t of tools) {
    const dir = path.join(rootOf(featureId), t.slug)
    const { script, panel, ...meta } = t
    await fs.mkdir(dir, { recursive: true })
    const file = path.join(dir, SCRIPT_FILE[t.runner])
    await fs.writeFile(file, script)
    // Left out = unchanged: a fix to the script alone keeps the panel.
    if (panel) await fs.writeFile(path.join(dir, PANEL_FILE), panel)
    await fs.writeFile(path.join(dir, 'tool.json'), JSON.stringify(meta, null, 2))
    const err = await syntaxError(t, file)
    if (err) bad.push(`«${t.title}» lỗi cú pháp: ${err}`)
  }
  return bad
}

async function which(bin: string): Promise<boolean> {
  for (const d of PATHS) if (await fs.access(path.join(d, bin)).then(() => true, () => false)) return true
  return false
}

function lanIp(): string {
  const all = Object.entries(os.networkInterfaces()).filter(([n]) => /^en\d/.test(n)).flatMap(([, v]) => v ?? [])
  return all.find((x) => x.family === 'IPv4' && !x.internal)?.address ?? ''
}

export async function listTestTools(featureId: number): Promise<TestToolView[]> {
  const root = rootOf(featureId)
  const names = root ? (await fs.readdir(root, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory()).map((d) => d.name).sort() : []
  const boot = names.length ? await bootTime() : 0
  const out: TestToolView[] = []
  for (const slug of names) {
    const t = await readTool(featureId, slug)
    if (!t) continue
    const l = await readLocal(featureId, slug)
    const base = localBase(featureId, slug)
    const hash = hashOf(t)
    const ended = l.run ? await fs.readFile(`${base}.log.status`, 'utf8').then((x) => JSON.parse(x) as { exitCode: number | null; error?: string }).catch(() => null) : null
    const on = !!l.run && !ended && l.run.startedAt > boot && pidAlive(l.run.pid)
    const text = l.run ? await fs.readFile(`${base}.log`, 'utf8').catch(() => '') : ''
    const { bin } = toolCommand(t, '', 0, false)
    out.push({
      ...t,
      hash,
      accepted: l.accepted === hash,
      values: Object.fromEntries(t.options.map((o) => [o.key, l.values?.[o.key] ?? o.value])),
      port: l.port ?? DEFAULT_PORT,
      lan: l.lan ?? false,
      state: on ? 'running' : l.run ? 'failed' : 'off',
      outdated: on && l.run!.hash !== hash,
      startedAt: l.run?.startedAt ?? 0,
      onFor: l.run?.title ?? '',
      // mitmproxy tells every connection: only what the script says is of use.
      log: hideTokens(stripAnsi(text)).split('\n').filter((x) => !/\] (client|server) (dis)?connect\b/.test(x)).slice(-60).join('\n').trim() || (ended?.error ?? ''),
      missing: (await which(bin)) ? '' : bin === 'mitmdump' ? 'brew install mitmproxy' : `cài ${bin}`,
      lanIp: lanIp(),
    })
  }
  return out
}

/** Turns a tool on. `hash`: the version the user has on screen and accepts. */
export async function startTestTool(featureId: number, slug: string, hash: string, input: { values: Record<string, string>; port: number; lan: boolean }, title = ''): Promise<{ ok: boolean; message: string }> {
  const t = await readTool(featureId, slug)
  if (!t) return { ok: false, message: 'Không đọc được tool, tải lại trang.' }
  if (hashOf(t) !== hash) return { ok: false, message: 'Script vừa đổi: tải lại trang và đọc bản mới trước khi bật.' }
  if ((await readLocal(featureId, slug)).accepted !== hash) return { ok: false, message: 'Đọc và duyệt script ở khung «Tool test» trước.' }
  const port = Math.floor(Number(input.port))
  if (!(port >= 1024 && port <= 65535)) return { ok: false, message: 'Cổng phải từ 1024 tới 65535.' }
  const values = Object.fromEntries(t.options.map((o) => [o.key, String(input.values[o.key] ?? '').trim().slice(0, 500)]))
  const empty = t.options.find((o) => o.required && !values[o.key])
  if (empty) return { ok: false, message: `Điền «${empty.label}» trước.` }
  const all = await listTestTools(featureId)
  const busy = all.find((x) => x.state === 'running' && (x.slug === slug || (x.runner === 'mitmproxy' && t.runner === 'mitmproxy' && x.port === port)))
  if (busy) return { ok: false, message: busy.slug === slug ? 'Tool đang bật rồi.' : `«${busy.title}» đang dùng cổng ${port}: tắt nó trước.` }
  const mine = all.find((x) => x.slug === slug)
  if (mine?.missing) return { ok: false, message: `Máy chưa có chương trình để chạy: ${mine.missing}` }
  const base = localBase(featureId, slug)
  await fs.mkdir(LOCAL, { recursive: true })
  // The accepted text itself is what runs: the shared file can change under it.
  const file = `${base}-${SCRIPT_FILE[t.runner]}`
  await fs.writeFile(file, t.script)
  await fs.rm(`${base}.log.status`, { force: true })
  await fs.writeFile(`${base}.log`, '')
  // Presses meant for an earlier run are not replayed.
  await fs.writeFile(controlFile(featureId, slug), '')
  await fs.rm(stateFile(featureId, slug), { force: true })
  const c = toolCommand(t, file, port, input.lan)
  if (t.runner === 'mitmproxy') c.args.unshift('-s', LINES, '-s', CONTROL)
  const child = spawn(process.execPath, [SUPERVISE, `${base}.log`, `${base}.log.status`, c.bin, ...c.args], {
    cwd: os.tmpdir(),
    detached: true,
    stdio: 'ignore',
    // Not the app's own environment: it holds the user's tokens.
    env: { PATH: PATHS.join(':'), HOME: os.homedir(), LANG: 'en_US.UTF-8', PYTHONUNBUFFERED: '1', NODE_ENV: 'production', ...Object.fromEntries(Object.entries(values).map(([k, v]) => [`TOOL_${k}`, v])), TOOL_PORT: String(port), TOOL_CONTROL: controlFile(featureId, slug), TOOL_STATE: stateFile(featureId, slug) },
  })
  child.unref()
  // Values typed by hand are offered again; a case's own are not mixed into them.
  const typed = title ? (await readLocal(featureId, slug)).values : values
  await writeLocal(featureId, slug, { accepted: hash, values: typed, port, lan: input.lan, run: { pid: child.pid ?? 0, startedAt: Math.floor(Date.now() / 1000), hash, title } })
  // A port in use or a broken script ends it at once: said now.
  await new Promise((r) => setTimeout(r, 2000))
  const now = (await listTestTools(featureId)).find((x) => x.slug === slug)
  return now?.state === 'running' ? { ok: true, message: '' } : { ok: false, message: 'Tool vừa bật đã dừng, xem log bên dưới.' }
}

export async function stopTestTool(featureId: number, slug: string): Promise<{ ok: boolean; message: string }> {
  const t = (await listTestTools(featureId)).find((x) => x.slug === slug)
  const l = await readLocal(featureId, slug)
  // Only a process seen running as this tool: an old pid may be another program's by now.
  if (t?.state === 'running' && l.run) {
    try {
      process.kill(-l.run.pid, 'SIGTERM')
    } catch {
      return { ok: false, message: 'Không tắt được tool, thử lại.' }
    }
  }
  await writeLocal(featureId, slug, { ...l, run: undefined })
  return { ok: true, message: '' }
}

interface PanelState {
  state: unknown
  /** Commands the script took, by id: '' = done, else what went wrong. */
  done: Record<string, string>
}

async function readPanel(featureId: number, slug: string): Promise<PanelState | null> {
  try {
    const hide = (k: string, v: unknown) => (typeof v !== 'string' ? v : /token|password|secret/i.test(k) ? '***' : hideTokens(v))
    return JSON.parse(await fs.readFile(stateFile(featureId, slug), 'utf8'), hide) as PanelState
  } catch {
    return null
  }
}

/** What the panel shows now, and with `send` a press first. Local files only: it is read every few seconds while the panel is open. */
export async function toolPanel(featureId: number, slug: string, send?: { name: string; data: unknown }): Promise<{ ok: boolean; message: string; state?: unknown }> {
  if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(slug)) return { ok: false, message: 'Không thấy tool.' }
  const l = await readLocal(featureId, slug)
  const ended = await fs.access(`${localBase(featureId, slug)}.log.status`).then(() => true, () => false)
  if (!l.run || ended || !pidAlive(l.run.pid)) return { ok: false, message: 'Tool đã tắt.' }
  if (!send) return { ok: true, message: '', state: (await readPanel(featureId, slug))?.state }
  const m = panelMessage({ tool: 'send', ...send })
  if (m?.tool !== 'send') return { ok: false, message: 'Bảng điều khiển gửi lệnh không hợp lệ.' }
  const id = randomUUID()
  await fs.appendFile(controlFile(featureId, slug), `${JSON.stringify({ id, name: m.name, data: m.data })}\n`)
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 150))
    const now = await readPanel(featureId, slug)
    if (now && id in now.done) return { ok: !now.done[id], message: now.done[id], state: now.state }
  }
  return { ok: false, message: 'Tool chưa nhận lệnh, thử bấm lại.' }
}

/** mitmproxy's own certificate (made at its first run) into the simulators that are on. */
export async function trustOnSimulator(): Promise<{ ok: boolean; message: string }> {
  const pem = path.join(os.homedir(), '.mitmproxy', 'mitmproxy-ca-cert.pem')
  if (!(await fs.access(pem).then(() => true, () => false))) return { ok: false, message: 'Chưa có chứng chỉ: bật tool một lần để mitmproxy tạo.' }
  return run('xcrun', ['simctl', 'keychain', 'booted', 'add-root-cert', pem], { timeout: 30_000 }).then(
    () => ({ ok: true, message: 'Đã cài chứng chỉ vào simulator đang mở. Tắt hẳn app rồi mở lại.' }),
    (err: { stderr?: string }) => ({ ok: false, message: `Không cài được: ${(err.stderr || 'chưa mở simulator nào').trim().slice(0, 200)}` }),
  )
}
