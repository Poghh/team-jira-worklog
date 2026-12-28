import 'server-only'

import { execFile, spawn } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { getCodingConfig, xcodeEnv } from './config'
import { type IosTarget, JOB_DIR, SUPERVISE, bootTime, isRustSdk, pidAlive, sdkLocalView, stripAnsi, tail } from './sdk-local'
import { getTaskRow, toTask } from './store'

/*
 * Build the iOS app of a task's worktree and run it on a simulator (any the
 * user created: iPhone, iPad, other iOS) or a connected iPhone / iPad, for the
 * hand tests of step Testing. A detached job like the SDK test / build jobs:
 * xcodebuild → install → launch, its log kept in data/coding-jobs.
 */

const run = promisify(execFile)

export interface RunDest {
  kind: 'sim' | 'device'
  id: string
  name: string
  os: string
  family: 'iPhone' | 'iPad' | 'other'
  /** Simulator booted / device connected now. */
  on: boolean
  usable: boolean
  /** Why not usable, or a caveat. */
  note: string
  /** xcodebuild -destination for it. */
  destination: string
}

const ver = (s: string) => s.split('.').map((x) => Number(x) || 0)
const newer = (a: string, b: string) => {
  const [x, y] = [ver(a), ver(b)]
  for (let i = 0; i < 2; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0)
  return false
}

/** The iOS SDK version of the repo's Xcode ('' = unknown). */
async function sdkVersion(env: Record<string, string>, sdk: 'iphonesimulator' | 'iphoneos'): Promise<string> {
  return run('xcrun', ['--sdk', sdk, '--show-sdk-version'], { env: { ...process.env, ...env }, timeout: 20_000 })
    .then((r) => r.stdout.trim())
    .catch(() => '')
}

/** Every simulator on this Mac (iOS) and every paired iPhone / iPad, marked usable with the repo's Xcode or not. */
export async function runDestinations(repoId: string): Promise<{ dests: RunDest[]; xcode: string; sdk: string }> {
  const cfg = getCodingConfig()
  const env = xcodeEnv(cfg, repoId)
  const [simSdk, devSdk] = await Promise.all([sdkVersion(env, 'iphonesimulator'), sdkVersion(env, 'iphoneos')])
  const xcode = cfg.repoTests[repoId]?.xcode ? path.basename(cfg.repoTests[repoId]!.xcode!, '.app') : 'Xcode mặc định'
  const out: RunDest[] = []
  type Sim = { udid: string; name: string; state: string; isAvailable?: boolean; deviceTypeIdentifier?: string }
  const [devs, rts] = await Promise.all([
    run('xcrun', ['simctl', 'list', 'devices', 'available', '-j'], { maxBuffer: 16 << 20 })
      .then((r) => (JSON.parse(r.stdout) as { devices: Record<string, Sim[]> }).devices)
      .catch(() => ({}) as Record<string, Sim[]>),
    run('xcrun', ['simctl', 'list', 'runtimes', '-j'], { maxBuffer: 8 << 20 })
      .then((r) => (JSON.parse(r.stdout) as { runtimes: Array<{ identifier: string; version: string; platform?: string; name: string }> }).runtimes)
      .catch(() => []),
  ])
  for (const [rt, list] of Object.entries(devs)) {
    const r = rts.find((x) => x.identifier === rt)
    if (!r || (r.platform && r.platform !== 'iOS') || !/iOS/.test(rt)) continue
    for (const d of list) {
      const tooNew = !!simSdk && newer(r.version, simSdk)
      out.push({
        kind: 'sim',
        id: d.udid,
        name: d.name,
        os: r.version,
        family: /iPad/.test(d.deviceTypeIdentifier ?? d.name) ? 'iPad' : /iPhone/.test(d.deviceTypeIdentifier ?? d.name) ? 'iPhone' : 'other',
        on: d.state === 'Booted',
        usable: !tooNew,
        note: tooNew ? `iOS ${r.version} mới hơn ${xcode} (iOS ${simSdk})` : '',
        destination: `platform=iOS Simulator,id=${d.udid}`,
      })
    }
  }
  const tmp = path.join(os.tmpdir(), `devicectl-run-${process.pid}-${Date.now()}.json`)
  type Dev = { identifier: string; deviceProperties?: { name?: string; osVersionNumber?: string; developerModeStatus?: string }; hardwareProperties?: { udid?: string; reality?: string; deviceType?: string; marketingName?: string }; connectionProperties?: { tunnelState?: string; pairingState?: string } }
  const phys = await run('xcrun', ['devicectl', 'list', 'devices', '--json-output', tmp], { timeout: 30_000 })
    .then(() => fs.readFile(tmp, 'utf8'))
    .then((x) => (JSON.parse(x) as { result?: { devices?: Dev[] } }).result?.devices ?? [])
    .catch(() => [] as Dev[])
    .finally(() => fs.rm(tmp, { force: true }))
  for (const d of phys) {
    if (d.hardwareProperties?.reality !== 'physical') continue
    const udid = d.hardwareProperties?.udid ?? d.identifier
    const on = d.connectionProperties?.tunnelState !== 'unavailable'
    const osv = d.deviceProperties?.osVersionNumber ?? ''
    const why = !on
      ? 'không kết nối (cắm cáp hoặc cùng mạng, mở khoá máy)'
      : d.connectionProperties?.pairingState !== 'paired'
        ? 'chưa tin cậy máy Mac này'
        : d.deviceProperties?.developerModeStatus !== 'enabled'
          ? 'chưa bật Developer Mode (Cài đặt › Quyền riêng tư & Bảo mật)'
          : ''
    out.push({
      kind: 'device',
      id: udid,
      name: `${d.deviceProperties?.name ?? 'Thiết bị'} (${d.hardwareProperties?.marketingName ?? d.hardwareProperties?.deviceType ?? ''})`,
      os: osv,
      family: d.hardwareProperties?.deviceType === 'iPad' ? 'iPad' : d.hardwareProperties?.deviceType === 'iPhone' ? 'iPhone' : 'other',
      on,
      usable: !why,
      note: why || (devSdk && osv && newer(osv, devSdk) ? `iOS ${osv} mới hơn ${xcode} (iOS ${devSdk}) — có thể không cài được` : ''),
      destination: `platform=iOS,id=${udid}`,
    })
  }
  out.sort((a, b) => (a.kind !== b.kind ? (a.kind === 'device' ? -1 : 1) : Number(b.usable) - Number(a.usable) || (newer(b.os, a.os) ? 1 : newer(a.os, b.os) ? -1 : 0) || a.name.localeCompare(b.name)))
  return { dests: out, xcode, sdk: simSdk }
}

/** The local SDK embedded in an app task's worktree, and what its build was made for. */
export interface EmbeddedSdk {
  sdkTaskId: number
  label: string
  /** Slices of the SDK build: 'sim' = simulators only, 'device' = iPhone / iPad only. null = unknown / not built. */
  target: IosTarget | null
}

export async function embeddedSdk(appTaskId: number): Promise<EmbeddedSdk | null> {
  const app = getTaskRow(appTaskId)
  if (!app?.worktree) return null
  let id = 0
  try {
    id = Number((JSON.parse(app.basis || '{}') as { sdkEmbed?: { sdkTaskId?: number } }).sdkEmbed?.sdkTaskId ?? 0)
  } catch {}
  if (!id) return null
  const { embedState } = await import('./sdk-embed')
  if (!(await embedState(app.worktree)).embedded) return null
  const sdk = getTaskRow(id)
  if (!sdk?.worktree) return { sdkTaskId: id, label: `#${id}`, target: null }
  const v = await sdkLocalView(id, sdk.worktree, sdk.baseRef).catch(() => null)
  const b = v?.jobs.build
  return { sdkTaskId: id, label: toTask(sdk).keys[0] ?? `#${id}`, target: v?.packageReady && b?.state === 'ok' ? (b.target ?? null) : null }
}

/** Destinations the embedded SDK build can't run on are locked, with why. */
export function limitBySdk(dests: RunDest[], sdk: EmbeddedSdk | null): RunDest[] {
  if (!sdk?.target || sdk.target === 'both') return dests
  return dests.map((d) =>
    (sdk.target === 'sim' && d.kind === 'device') || (sdk.target === 'device' && d.kind === 'sim')
      ? { ...d, usable: false, note: `SDK local của ${sdk.label} chỉ build cho ${sdk.target === 'sim' ? 'simulator' : 'máy thật'} — build lại «iPhone thật + simulator» ở task ${sdk.label}` }
      : d,
  )
}

/** Whether a worktree holds an iOS app project (not the Rust SDK). */
export function isIosApp(worktree: string): boolean {
  if (!worktree || !existsSync(worktree) || isRustSdk(worktree)) return false
  if (existsSync(path.join(worktree, 'project.yml'))) return true
  try {
    return readdirSync(worktree).some((n) => n.endsWith('.xcodeproj') || n.endsWith('.xcworkspace'))
  } catch {
    return false
  }
}

/** -project / -workspace for xcodebuild: the repo's test arguments, else what the worktree has. */
function containerArgs(worktree: string, repoId: string): string[] {
  const extra = getCodingConfig().repoTests[repoId]?.testArgs || getCodingConfig().testArgs || ''
  const m = /-(project|workspace)\s+(\S+)/.exec(extra)
  if (m) return [`-${m[1]}`, m[2]]
  const names = readdirSync(worktree)
  const ws = names.find((n) => n.endsWith('.xcworkspace'))
  if (ws) return ['-workspace', ws]
  const pj = names.find((n) => n.endsWith('.xcodeproj'))
  return pj ? ['-project', pj] : []
}

const schemeCache = new Map<string, { at: number; schemes: string[] }>()

/**
 * The app schemes of the worktree: the shared .xcscheme files of its project /
 * workspace (instant — `xcodebuild -list` takes minutes on a big project and
 * lists every package). Apps first, the one the repo tests with first of all;
 * tests, extensions and NSE after. Falls back to `xcodebuild -list`.
 */
export async function appSchemes(worktree: string, repoId: string): Promise<{ schemes: string[]; error?: string }> {
  const hit = schemeCache.get(worktree)
  if (hit && Date.now() - hit.at < 10 * 60_000) return { schemes: hit.schemes }
  let all: string[] = []
  for (const n of readdirSync(worktree).filter((x) => x.endsWith('.xcodeproj') || x.endsWith('.xcworkspace'))) {
    const dir = path.join(worktree, n, 'xcshareddata', 'xcschemes')
    if (existsSync(dir)) all.push(...readdirSync(dir).filter((x) => x.endsWith('.xcscheme')).map((x) => x.slice(0, -'.xcscheme'.length)))
  }
  if (!all.length) {
    const env = { ...process.env, ...xcodeEnv(getCodingConfig(), repoId) }
    try {
      const r = await run('xcodebuild', ['-list', '-json', ...containerArgs(worktree, repoId)], { cwd: worktree, env, timeout: 240_000, maxBuffer: 8 << 20 })
      const j = JSON.parse(r.stdout.slice(r.stdout.indexOf('{'))) as { project?: { schemes?: string[] }; workspace?: { schemes?: string[] } }
      all = j.workspace?.schemes ?? j.project?.schemes ?? []
    } catch (err) {
      return { schemes: [], error: `Không đọc được scheme (xcodebuild -list): ${(err as Error).message.split('\n')[0]}` }
    }
  }
  all = [...new Set(all)].sort((a, b) => a.localeCompare(b))
  const side = (s: string) => /tests?$|NSE$|extension$|widget|intents?$/i.test(s)
  const testScheme = getCodingConfig().repoTests[repoId]?.scheme || ''
  const mine = testScheme.replace(/(Unit|UI|Integration|Preview|Accessibility)?Tests?$/i, '')
  const apps = all.filter((s) => !side(s)).sort((a, b) => Number(b === mine) - Number(a === mine))
  const schemes = [...apps, ...all.filter(side)]
  schemeCache.set(worktree, { at: Date.now(), schemes })
  return { schemes }
}

export type RunState = 'none' | 'running' | 'ok' | 'failed' | 'lost'

export interface AppRunView {
  state: RunState
  startedAt: number
  endedAt: number
  dest: { kind: 'sim' | 'device'; id: string; name: string }
  scheme: string
  /** The last step the script reached (Build / Cài app / Mở app). */
  step: string
  bundleId: string
  log: string
  /** The app's process on the device after launch (0 = unknown). */
  appPid: number
  /** The launched app is still running: simulator checked live; a real device unknown (null). */
  appAlive: boolean | null
}

const files = (taskId: number) => {
  const base = path.join(JOB_DIR, `${taskId}-run`)
  return { log: `${base}.log`, status: `${base}.log.status`, meta: `${base}.json` }
}

export async function appRunView(taskId: number): Promise<AppRunView | null> {
  const f = files(taskId)
  const meta = await fs
    .readFile(f.meta, 'utf8')
    .then((x) => JSON.parse(x) as { pid: number; startedAt: number; dest: AppRunView['dest']; scheme: string })
    .catch(() => null)
  if (!meta) return null
  const status = await fs
    .readFile(f.status, 'utf8')
    .then((x) => JSON.parse(x) as { exitCode?: number | null; endedAt?: number })
    .catch(() => null)
  const alive = !status && meta.startedAt > (await bootTime()) && pidAlive(meta.pid)
  const log = stripAnsi(await tail(f.log, 64 * 1024))
  const steps = [...log.matchAll(/^### (.+)$/gm)].map((m) => m[1])
  const bundleId = /^BUNDLE_ID=(\S+)$/m.exec(log)?.[1] ?? ''
  const appPid = Number(/^APP_PID=(\d+)$/m.exec(log)?.[1] ?? 0)
  const launched = status?.exitCode === 0 && !!bundleId
  const appAlive = !launched ? false : meta.dest.kind === 'sim' ? await simAppRunning(meta.dest.id, bundleId) : null
  return {
    appPid,
    appAlive,
    state: status ? (status.exitCode === 0 ? 'ok' : 'failed') : alive ? 'running' : 'lost',
    startedAt: meta.startedAt,
    endedAt: status?.endedAt ?? 0,
    dest: meta.dest,
    scheme: meta.scheme,
    step: steps.at(-1) ?? '',
    bundleId,
    log,
  }
}

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

/**
 * The build, and once more from scratch when it stops on what the last SDK left behind: the package swapped (local ⇄
 * released) or built again puts new headers under modules compiled from the old ones, and Xcode does not rebuild those.
 */
export const buildOnceMore = (build: string, derived: string): string[] => [
  'OUT=$(mktemp)',
  `build() { ${build} 2>&1 | tee "$OUT"; }`,
  'if ! build; then',
  `  if ! grep -q 'has been modified since the module file' "$OUT"; then rm -f "$OUT"; exit 1; fi`,
  '  echo "### SDK vừa đổi: xoá cache build cũ, build lại từ đầu"',
  `  rm -rf ${q(path.join(derived, 'Build', 'Intermediates.noindex'))} ${q(path.join(derived, 'Build', 'Products'))}`,
  '  build',
  'fi',
  'rm -f "$OUT"',
]

/**
 * Builds the scheme for the destination, installs and opens the app. One run per task at a time.
 * `installed`: the bundle id of an app already there, only opened again — nothing is built (a proxy that breaks builds may stay on).
 */
export async function startAppRun(taskId: number, worktree: string, repoId: string, dest: RunDest, scheme: string, force = false, installed = ''): Promise<{ ok: boolean; message: string; busy?: boolean }> {
  if (!isIosApp(worktree)) return { ok: false, message: 'Worktree này không phải app iOS.' }
  if ((await appRunView(taskId))?.state === 'running') return { ok: false, message: 'Đang build / chạy app cho task này — đợi xong hoặc dừng trước.' }
  if (!dest.usable) return { ok: false, message: `Không chạy được trên ${dest.name}: ${dest.note}.` }
  if (!force && !installed) {
    const { busyBuilds, busyText } = await import('./busy')
    const b = busyText(await busyBuilds())
    if (b) return { ok: false, message: b, busy: true }
  }
  const cfg = getCodingConfig()
  const env = xcodeEnv(cfg, repoId)
  // Same derived data as the agent's tests: the second build is incremental.
  const derived = path.join(path.dirname(worktree), `.derived-${path.basename(worktree)}`)
  const sim = dest.kind === 'sim'
  // The scheme's own Run configuration (e.g. DebugCTalkDev): products land in <config>-iphonesimulator / -iphoneos.
  const products = `${q(path.join(derived, 'Build', 'Products'))}/*-${sim ? 'iphonesimulator' : 'iphoneos'}`
  const lines = [
    'set -eo pipefail',
    ...Object.entries(env).map(([k, v]) => `export ${k}=${q(v)}`),
    ...(sim ? ['echo "### Mở simulator"', `xcrun simctl boot ${q(dest.id)} 2>/dev/null || true`, `open -a Simulator --args -CurrentDeviceUDID ${q(dest.id)} || true`] : []),
    ...(installed ? [`BID=${q(installed)}`, 'echo "BUNDLE_ID=$BID"'] : [
    'echo "### Build"',
    ...buildOnceMore(
      `xcodebuild build -quiet -scheme ${q(scheme)} ${containerArgs(worktree, repoId).map(q).join(' ')} -destination ${q(dest.destination)} -derivedDataPath ${q(derived)}${sim ? '' : ' -allowProvisioningUpdates'}`,
      derived,
    ),
    `APP=$(ls -td ${products}/*.app 2>/dev/null | grep -v -i -E '(tests|runner)\\.app$' | head -1 || true)`,
    'if [ -z "$APP" ]; then echo "Không thấy file .app sau khi build"; exit 1; fi',
    `BID=$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$APP/Info.plist")`,
    'echo "APP=$APP"',
    'echo "BUNDLE_ID=$BID"',
    // A dynamic package product (the local SDK's MatrixRustSDK.framework) stays in PackageFrameworks: Xcode's Run
    // finds it there through DYLD_FRAMEWORK_PATH, an installed app does not — copy the ones the app links into it, re-sign.
    'FW="$(dirname "$APP")/PackageFrameworks"',
    `EXE=$(/usr/libexec/PlistBuddy -c 'Print CFBundleExecutable' "$APP/Info.plist")`,
    `NEED=$(for b in "$APP/$EXE" "$APP"/*.dylib; do [ -f "$b" ] && otool -L "$b" 2>/dev/null || true; done | sed -n 's#.*@rpath/\\([^/]*\\.framework\\)/.*#\\1#p' | sort -u)`,
    'ADDED=""',
    'for n in $NEED; do if [ ! -e "$APP/Frameworks/$n" ] && [ -d "$FW/$n" ]; then mkdir -p "$APP/Frameworks"; cp -R "$FW/$n" "$APP/Frameworks/"; ADDED="$ADDED $n"; fi; done',
    'if [ -n "$ADDED" ]; then',
    '  echo "### Nhúng framework vào app:$ADDED"',
    sim ? '  SIGN=-' : `  SIGN=$(codesign -dvv "$APP" 2>&1 | sed -n 's/^Authority=//p' | head -1)`,
    '  ENT=$(mktemp); codesign -d --entitlements :- "$APP" > "$ENT" 2>/dev/null || true',
    '  for n in $ADDED; do codesign --force --sign "$SIGN" --timestamp=none "$APP/Frameworks/$n"; done',
    '  if [ -s "$ENT" ]; then codesign --force --sign "$SIGN" --timestamp=none --entitlements "$ENT" --preserve-metadata=identifier,flags "$APP"; else codesign --force --sign "$SIGN" --timestamp=none --preserve-metadata=identifier,entitlements,flags "$APP"; fi',
    '  rm -f "$ENT"',
    'fi',
    'echo "### Cài app"',
    sim ? `xcrun simctl install ${q(dest.id)} "$APP"` : `xcrun devicectl device install app --device ${q(dest.id)} "$APP"`,
    ]),
    'echo "### Mở app"',
    // Like Xcode's Run: an app already running is stopped and started again. The pid is kept for «Dừng app».
    sim
      ? `OUT=$(xcrun simctl launch --terminate-running-process ${q(dest.id)} "$BID"); echo "$OUT"; echo "APP_PID=$(echo "$OUT" | grep -o '[0-9]*$')"`
      : `J=$(mktemp); xcrun devicectl device process launch --terminate-existing --device ${q(dest.id)} --json-output "$J" "$BID"; echo "APP_PID=$(grep -o '"processIdentifier" *: *[0-9]*' "$J" | grep -o '[0-9]*$' | head -1)"; rm -f "$J"`,
    'echo "### Đã mở app"',
  ]
  const f = files(taskId)
  await fs.mkdir(JOB_DIR, { recursive: true })
  await fs.rm(f.status, { force: true })
  await fs.writeFile(f.log, `# ${installed || scheme} → ${dest.name}${dest.os ? ` (iOS ${dest.os})` : ''}\n# ${worktree}\n`)
  const child = spawn(process.execPath, [SUPERVISE, f.log, f.status, '/bin/bash', '-lc', lines.join('\n')], { cwd: worktree, detached: true, stdio: 'ignore', env: { ...process.env, ...env } })
  child.unref()
  await fs.writeFile(f.meta, JSON.stringify({ pid: child.pid ?? 0, startedAt: Math.floor(Date.now() / 1000), dest: { kind: dest.kind, id: dest.id, name: `${dest.name}${dest.os ? ` · iOS ${dest.os}` : ''}` }, scheme }))
  return { ok: true, message: '' }
}

async function simAppRunning(udid: string, bundleId: string): Promise<boolean> {
  const out = await promisify(execFile)('xcrun', ['simctl', 'spawn', udid, 'launchctl', 'list'], { timeout: 8000, maxBuffer: 4 << 20 })
    .then((r) => r.stdout)
    .catch(() => '')
  return out.includes(`UIKitApplication:${bundleId}[`)
}

/** Stops what «Build & chạy» started: the build while it runs, else the app it opened (like Xcode's Stop). */
export async function stopAppRun(taskId: number): Promise<{ ok: boolean; message: string }> {
  const v = await appRunView(taskId)
  if (v?.state === 'ok' && v.bundleId) {
    const run = promisify(execFile)
    try {
      if (v.dest.kind === 'sim') await run('xcrun', ['simctl', 'terminate', v.dest.id, v.bundleId], { timeout: 20_000 })
      else if (v.appPid) await run('xcrun', ['devicectl', 'device', 'process', 'terminate', '--device', v.dest.id, '--pid', String(v.appPid)], { timeout: 30_000 })
      else return { ok: false, message: 'Không biết pid của app trên máy thật — tắt app trên máy.' }
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err)
      // Already closed (crashed / swiped away): nothing to stop.
      if (/found nothing to terminate|No such process|not running|ESRCH/i.test(m)) return { ok: true, message: 'App đã tắt sẵn.' }
      return { ok: false, message: `Không dừng được app: ${m.split('\n')[0]}` }
    }
    return { ok: true, message: `Đã dừng app trên ${v.dest.name}.` }
  }
  if (v?.state !== 'running') return { ok: false, message: 'Không có gì đang chạy.' }
  const meta = JSON.parse(await fs.readFile(files(taskId).meta, 'utf8')) as { pid: number }
  try {
    process.kill(-meta.pid, 'SIGTERM')
  } catch {
    try {
      process.kill(meta.pid, 'SIGTERM')
    } catch {}
  }
  return { ok: true, message: 'Đã dừng.' }
}
