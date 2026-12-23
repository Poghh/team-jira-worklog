import 'server-only'

import { execFile } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { eq } from 'drizzle-orm'

import { db } from '@/lib/db'
import { codingDiscuss, codingTasks, settings } from '@/lib/db/schema'

import { ALL_READONLY } from './storage-ids'

/*
 * What the app keeps on disk (task worktrees and their builds, read-only worktrees, agent logs, the agents'
 * simulators, Next's dev cache) measured and cleaned safely: only inside the folders the app owns, never what an
 * agent / build is using, never code that is not committed. What is not the app's (Xcode, SwiftPM, the user's
 * simulators) is only measured, with the way to clean it by hand.
 */

const run = promisify(execFile)
const HOME = os.homedir()
const KEY = 'app:storage'
/** Next's dev cache is removed by `npm run dev` (scripts/clean-next.mjs) when this file is there. */
export const NEXT_MARK = path.join(process.cwd(), 'data', '.clean-next-on-start')
const LOG_DIRS = [
  { dir: path.join(process.cwd(), 'data', 'coding', 'logs'), label: 'Log agent Coding' },
  { dir: path.join(process.cwd(), 'data', 'code-review', 'logs'), label: 'Log Code review' },
  { dir: path.join(process.cwd(), 'data', 'coding-test-logs'), label: 'Log test tay (Coding)' },
]
/** Logs of finished turns older than this go with «Xoá log cũ». */
export const LOG_DAYS = 30
const REVIEW_TMP = path.join(os.tmpdir(), 'jira-logwork-review')

export type StorageAction = 'derived' | 'cargo' | 'worktree' | 'move' | 'readonly' | 'logs' | 'sim' | 'review' | 'next'

export interface StorageItem {
  id: string
  group: 'task' | 'readonly' | 'logs' | 'sim' | 'next' | 'outside' | 'other'
  label: string
  detail: string
  paths: string[]
  bytes: number
  /** What the button does ('' = shown only). */
  action: StorageAction | ''
  actionLabel: string
  /** Why it cannot be cleaned now ('' = it can). */
  locked: string
  /** Outside the app: how to clean it by hand. */
  hint?: string
  /** logs: what «Xoá log cũ» frees. */
  freeable?: number
}

export interface Disk {
  label: string
  path: string
  total: number
  free: number
}

export interface DriveState {
  /** The volume name (/Volumes/<name>) the worktree folder is on; '' = the Mac's own disk. */
  name: string
  mounted: boolean
}

export interface StorageReport {
  at: number
  root: string
  drive: DriveState
  disks: Disk[]
  items: StorageItem[]
}

/* ── the worktree folder's drive ─────────────────────────────────────────── */

/** Where the worktree folder lives: the Mac's disk, or a removable drive (plugged in or not). */
export function driveOf(root: string): DriveState {
  const m = /^\/Volumes\/([^/]+)/.exec(root)
  if (!m) return { name: '', mounted: true }
  return { name: m[1], mounted: isMounted(`/Volumes/${m[1]}`) }
}

function isMounted(mount: string): boolean {
  try {
    // A folder left in /Volumes by an unplugged drive sits on the Mac's own disk: same device as /.
    return existsSync(mount) && statSync(mount).dev !== statSync('/').dev
  } catch {
    return false
  }
}

/** '' when the folder can be used; otherwise what to tell the user (the drive is unplugged). */
export function rootProblem(root: string): string {
  const d = driveOf(root)
  return d.name && !d.mounted ? `Ổ «${d.name}» (thư mục worktree ${root}) chưa cắm — cắm ổ vào rồi chạy lại.` : ''
}

/* ── measuring ───────────────────────────────────────────────────────────── */

async function du(p: string): Promise<number> {
  try {
    const { stdout } = await run('du', ['-sk', p], { timeout: 600_000, maxBuffer: 1 << 20 })
    return Number(stdout.split('\t')[0]) * 1024 || 0
  } catch (err) {
    // du exits 1 on a file it cannot read but still prints the total.
    const out = (err as { stdout?: string }).stdout ?? ''
    return Number(out.split('\t')[0]) * 1024 || 0
  }
}

async function disk(label: string, p: string): Promise<Disk | null> {
  try {
    const { stdout } = await run('df', ['-k', p], { timeout: 10_000 })
    const cols = stdout.trim().split('\n').at(-1)!.split(/\s+/)
    return { label, path: p, total: Number(cols[1]) * 1024, free: Number(cols[3]) * 1024 }
  } catch {
    return null
  }
}

async function exists(p: string) {
  return fs.stat(p).then(
    () => true,
    () => false,
  )
}

async function pool<T, R>(xs: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(xs.length)
  let i = 0
  await Promise.all(
    Array.from({ length: Math.min(n, xs.length) }, async () => {
      while (i < xs.length) {
        const k = i++
        out[k] = await fn(xs[k])
      }
    }),
  )
  return out
}

const derivedOf = (worktree: string) => path.join(path.dirname(worktree), `.derived-${path.basename(worktree)}`)

/** Cargo build folders in a worktree (a CACHEDIR.TAG marks them): the worktree's own and its crates'. */
async function cargoTargets(worktree: string): Promise<string[]> {
  const out: string[] = []
  const look = async (dir: string) => {
    if (await exists(path.join(dir, 'target', 'CACHEDIR.TAG'))) out.push(path.join(dir, 'target'))
  }
  await look(worktree)
  for (const e of await fs.readdir(worktree, { withFileTypes: true }).catch(() => [])) if (e.isDirectory() && !e.name.startsWith('.')) await look(path.join(worktree, e.name))
  return out
}

/**
 * Everything the page lists, with what each button may do now (sizes not measured: `measure` adds them). Also what a
 * clean checks again right before it acts.
 */
export async function buildItems(): Promise<{ root: string; items: StorageItem[] }> {
  const { getCodingConfig, syncOf } = await import('@/lib/modules/coding/config')
  const { getFeature, listMessages } = await import('@/lib/modules/coding/store')
  const { busyBuilds } = await import('@/lib/modules/coding/busy')
  const { getRepo } = await import('@/lib/modules/code-review/config')
  const { changes } = await import('@/lib/modules/coding/git')
  const cfg = getCodingConfig()
  const root = cfg.worktreeRoot
  const rootOk = !rootProblem(root)
  const busy = await busyBuilds().catch(() => [])
  const xcodeBusy = busy.some((b) => b.kind === 'xcode')
  const items: StorageItem[] = []
  const known = new Set<string>()
  const running = (taskId: number) => listMessages(taskId).some((m) => (m.role === 'agent' || m.role === 'review') && m.state === 'running')
  const discussing = new Set(db.select().from(codingDiscuss).where(eq(codingDiscuss.state, 'running')).all().map((m) => m.taskId))

  for (const t of db.select().from(codingTasks).all()) {
    // Only a code task owns its worktree; the others point at a read-only one (listed below with those).
    if (!t.worktree || t.mode !== 'code') continue
    const wt = t.worktree
    const f = getFeature(t.featureId)
    const key = t.jiraKey || t.title
    const name = path.basename(wt)
    const busyName = busy.filter((b) => b.worktree === name || b.worktree === `${name}-${syncOf(cfg, t.repoId).from}`)
    const live = running(t.id) ? 'Agent đang chạy' : discussing.has(t.id) ? 'Đang trao đổi với Claude trên task này' : ''
    const done = t.state === 'merged' || f?.status === 'released' || f?.status === 'archived'
    const label = `${key}${t.uiMockup ? ` (mockup ${t.branch.replace(/^.*\//, '')})` : ''}`
    const where = `${f?.title ?? ''} · ${t.branch}`.replace(/^ · /, '')
    known.add(path.resolve(wt))
    const d = derivedOf(wt)
    known.add(path.resolve(d))
    if (await exists(d)) {
      items.push({
        id: `derived:${t.id}`,
        group: 'task',
        label: `${label} · build Xcode`,
        detail: `${where}. Build lại được (lần build đầu sau đó chậm hơn).`,
        paths: [d],
        bytes: 0,
        action: 'derived',
        actionLabel: 'Xoá build',
        locked: live || (busyName.some((b) => b.kind === 'xcodebuild') ? 'Đang build' : xcodeBusy ? 'Xcode đang build (không rõ worktree nào)' : ''),
      })
    }
    if (!(await exists(wt))) continue
    for (const tg of await cargoTargets(wt)) {
      items.push({
        id: `cargo:${t.id}:${path.relative(wt, tg)}`,
        group: 'task',
        label: `${label} · build Rust (${path.relative(wt, tg)})`,
        detail: `${where}. Như cargo clean: build lại được nhưng build SDK lại khá lâu.`,
        paths: [tg],
        bytes: 0,
        action: 'cargo',
        actionLabel: 'Xoá build Rust',
        locked: live || (busyName.some((b) => b.kind === 'cargo') ? 'cargo đang chạy' : ''),
      })
    }
    const outside = rootOk && path.resolve(path.dirname(wt)) !== path.resolve(root)
    let dirty = ''
    if (!live && (done || outside)) {
      const ch = await changes(wt).catch(() => null)
      dirty = ch === null ? 'Không đọc được git status' : ch.length ? `Còn ${ch.length} file chưa commit — commit hoặc bỏ trước` : ''
    }
    items.push({
      id: `worktree:${t.id}`,
      group: 'task',
      label: `${label} · worktree${outside ? ' (chỗ cũ)' : ''}`,
      detail: outside
        ? `${where}. Nằm ngoài thư mục worktree hiện tại (${root}). Chuyển = gỡ ở đây (nhánh giữ nguyên trong repo); lượt agent sau app tạo lại ở thư mục mới (xác nhận tạo worktree, build đầu chậm).`
        : `${where}. Gỡ worktree và build của nó — nhánh vẫn còn trong repo / origin.`,
      paths: [wt],
      bytes: 0,
      action: outside ? 'move' : 'worktree',
      actionLabel: outside ? 'Chuyển sang thư mục mới' : 'Gỡ worktree',
      locked: live || (outside || done ? dirty : 'Task chưa merge — còn dùng'),
    })
    // The mainline worktree beside it («So với master»).
    const cmp = `${wt.replace(/\/+$/, '')}-${syncOf(cfg, t.repoId).from.replace(/[^A-Za-z0-9._-]+/g, '_')}`
    if (await exists(cmp)) {
      known.add(path.resolve(cmp))
      known.add(path.resolve(derivedOf(cmp)))
      items.push({
        id: `compare:${t.id}`,
        group: 'readonly',
        label: `${label} · worktree so với ${syncOf(cfg, t.repoId).from}`,
        detail: 'Bản origin để agent so lỗi; tạo lại được ở tab Code của task.',
        paths: [cmp, ...((await exists(derivedOf(cmp))) ? [derivedOf(cmp)] : [])],
        bytes: 0,
        action: 'readonly',
        actionLabel: 'Xoá',
        locked: live || (busyName.length ? 'Đang build' : ''),
      })
    }
  }

  // The read-only worktrees the agents read the code in (made again on each turn that needs one).
  if (rootOk) {
    for (const e of await fs.readdir(root, { withFileTypes: true }).catch(() => [])) {
      const full = path.join(root, e.name)
      if (!e.isDirectory() || known.has(path.resolve(full))) continue
      const m = /^([a-z]+)_(\d+)_(.+)$/.exec(e.name) ?? /^(notes)_()(.+)$/.exec(e.name)
      const repo = m ? getRepo(m[3]) : undefined
      if (m && repo) {
        const taskId = Number(m[2]) || 0
        items.push({
          id: `readonly:${e.name}`,
          group: 'readonly',
          label: `Worktree đọc · ${m[1]}${taskId ? ` · task ${db.select().from(codingTasks).where(eq(codingTasks.id, taskId)).get()?.jiraKey || taskId}` : ''} · ${repo.name}`,
          detail: 'Agent chỉ đọc code ở đây; lượt sau cần thì app tạo lại.',
          paths: [full],
          bytes: 0,
          action: 'readonly',
          actionLabel: 'Dọn',
          locked: taskId && (running(taskId) || discussing.has(taskId)) ? 'Agent đang dùng' : '',
        })
        continue
      }
      // A build of a worktree that is gone: only build output.
      const orphan = /^\.derived-(.+)$/.exec(e.name)
      if (orphan && !(await exists(path.join(root, orphan[1])))) {
        items.push({ id: `orphan:${e.name}`, group: 'task', label: `Build mồ côi · ${orphan[1]}`, detail: 'Build Xcode của một worktree không còn nữa.', paths: [full], bytes: 0, action: 'derived', actionLabel: 'Xoá build', locked: xcodeBusy ? 'Xcode đang build' : '' })
        continue
      }
      if (e.name === '.claude-context') continue
      items.push({ id: `other:${e.name}`, group: 'other', label: e.name, detail: 'App không biết thư mục này của ai — không dọn. Xem rồi xoá tay nếu chắc.', paths: [full], bytes: 0, action: '', actionLabel: '', locked: 'Không rõ chủ' })
    }
  }

  // Code review: a round's worktree is removed when it ends; one left by a crash stays.
  const { getRound } = await import('@/lib/modules/code-review/store')
  for (const e of await fs.readdir(REVIEW_TMP, { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory()) continue
    const r = getRound(Number(/^r(\d+)$/.exec(e.name)?.[1] ?? 0))
    items.push({
      id: `review:${e.name}`,
      group: 'readonly',
      label: `Worktree Code review · vòng ${e.name.slice(1)}`,
      detail: 'Worktree tạm của một vòng review (thường tự xoá khi xong).',
      paths: [path.join(REVIEW_TMP, e.name)],
      bytes: 0,
      action: 'review',
      actionLabel: 'Dọn',
      locked: r && ['preparing', 'running', 'finalizing'].includes(r.state) ? 'Vòng review đang chạy' : '',
    })
  }

  for (const l of LOG_DIRS) {
    if (!(await exists(l.dir))) continue
    items.push({ id: `logs:${path.basename(path.dirname(l.dir))}/${path.basename(l.dir)}`, group: 'logs', label: l.label, detail: `Nhật ký từng lượt (xem lại hoạt động của lượt cũ). «Xoá log cũ» bỏ log hơn ${LOG_DAYS} ngày; kết quả các lượt vẫn còn trong app.`, paths: [l.dir], bytes: 0, action: 'logs', actionLabel: `Xoá log hơn ${LOG_DAYS} ngày`, locked: '' })
  }

  // The agents' own simulators («Agent …»); the user's are only measured (below).
  for (const s of await agentSims()) {
    items.push({ id: `sim:${s.udid}`, group: 'sim', label: `Simulator ${s.name}`, detail: `${s.runtime}. Xoá dữ liệu = như máy mới (app đã cài, dữ liệu trên máy mất); máy vẫn còn để agent dùng.`, paths: [s.dir], bytes: 0, action: 'sim', actionLabel: 'Xoá dữ liệu', locked: s.state === 'Shutdown' ? '' : 'Đang bật' })
  }

  const next = path.join(process.cwd(), '.next')
  if (await exists(next)) {
    const marked = await exists(NEXT_MARK)
    items.push({ id: 'next', group: 'next', label: 'Cache Next.js (.next)', detail: marked ? 'Đã hẹn: lần tới chạy `npm run dev` sẽ xoá trước khi khởi động.' : 'Server đang dùng nên không xoá ngay được. Hẹn dọn: lần tới chạy `npm run dev` app xoá .next trước rồi build lại (lần đầu mở trang chậm hơn chút).', paths: [next], bytes: 0, action: marked ? '' : 'next', actionLabel: 'Dọn khi khởi động lại', locked: '' })
  }

  const outside: Array<[string, string, string, string]> = [
    ['xcode-derived', 'Xcode DerivedData', path.join(HOME, 'Library/Developer/Xcode/DerivedData'), 'Build của Xcode cho mọi project. Xoá an toàn (Xcode → Settings → Locations → mũi tên cạnh Derived Data, xoá thư mục); build đầu sau đó chậm.'],
    ['swiftpm', 'Cache Swift Package Manager', path.join(HOME, 'Library/Caches/org.swift.swiftpm'), 'Package đã tải. Xoá an toàn khi không build: rm -rf ~/Library/Caches/org.swift.swiftpm — build sau tải lại.'],
    ['sims', 'Mọi simulator', path.join(HOME, 'Library/Developer/CoreSimulator/Devices'), 'Gồm cả máy «Agent …» ở trên. Xoá máy không dùng: Xcode → Window → Devices and Simulators; máy hỏng: xcrun simctl delete unavailable.'],
    ['device-support', 'iOS DeviceSupport', path.join(HOME, 'Library/Developer/Xcode/iOS DeviceSupport'), 'Symbol của các bản iOS máy thật từng cắm. Xoá các bản iOS cũ an toàn (cắm máy lại thì Xcode tải lại).'],
    ['npm', 'Cache npm', path.join(HOME, '.npm'), 'npm cache clean --force'],
  ]
  for (const [id, label, p, hint] of outside) if (await exists(p)) items.push({ id: `outside:${id}`, group: 'outside', label, detail: p.replace(HOME, '~'), paths: [p], bytes: 0, action: '', actionLabel: '', locked: '', hint })

  return { root, items }
}

async function agentSims(): Promise<Array<{ udid: string; name: string; state: string; runtime: string; dir: string }>> {
  try {
    const { stdout } = await run('xcrun', ['simctl', 'list', 'devices', '-j'], { timeout: 30_000, maxBuffer: 16 << 20 })
    const devices = (JSON.parse(stdout) as { devices: Record<string, Array<{ udid: string; name: string; state: string; dataPath?: string }>> }).devices
    return Object.entries(devices).flatMap(([rt, list]) =>
      list.filter((d) => /^agent\b/i.test(d.name)).map((d) => ({ udid: d.udid, name: d.name, state: d.state, runtime: rt.replace(/.*SimRuntime\./, '').replace(/-/g, ' '), dir: path.join(HOME, 'Library/Developer/CoreSimulator/Devices', d.udid) })),
    )
  } catch {
    return []
  }
}

async function oldLogs(dir: string): Promise<{ files: string[]; bytes: number }> {
  const cut = Date.now() - LOG_DAYS * 86_400_000
  const files: string[] = []
  let bytes = 0
  for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (!e.isFile()) continue
    const p = path.join(dir, e.name)
    const st = await fs.stat(p).catch(() => null)
    if (st && st.mtimeMs < cut) {
      files.push(p)
      bytes += st.size
    }
  }
  return { files, bytes }
}

async function sizeOf(it: StorageItem): Promise<StorageItem> {
  const bytes = (await Promise.all(it.paths.map(du))).reduce((a, b) => a + b, 0)
  if (it.group === 'logs') return { ...it, bytes, freeable: (await oldLogs(it.paths[0])).bytes }
  return { ...it, bytes }
}

type Job = { promise: Promise<void>; startedAt: number } | null
const g = globalThis as { __storageJob?: Job }

export function lastReport(): StorageReport | null {
  try {
    const v = db.select().from(settings).where(eq(settings.key, KEY)).get()?.value
    return v ? (JSON.parse(v) as StorageReport) : null
  } catch {
    return null
  }
}

function saveReport(r: StorageReport) {
  const value = JSON.stringify(r)
  db.insert(settings).values({ key: KEY, value }).onConflictDoUpdate({ target: settings.key, set: { value } }).run()
}

export const measuring = () => (g.__storageJob ? g.__storageJob.startedAt : 0)

/** Measure everything in the background (du on hundreds of GB takes a minute or more); the report is kept. */
export function startMeasure(): void {
  if (g.__storageJob) return
  const job = (async () => {
    try {
      const { root, items } = await buildItems()
      const drive = driveOf(root)
      const sized = await pool(items, 6, sizeOf)
      const disks = (await Promise.all([disk('Ổ của máy', '/'), drive.name && drive.mounted ? disk(`Ổ rời «${drive.name}»`, `/Volumes/${drive.name}`) : null])).filter((d): d is Disk => !!d)
      saveReport({ at: Date.now(), root, drive, disks, items: sized.sort((a, b) => b.bytes - a.bytes) })
    } catch (err) {
      console.error('[storage] measure', err)
    } finally {
      g.__storageJob = null
    }
  })()
  g.__storageJob = { promise: job, startedAt: Date.now() }
}

/* ── cleaning ────────────────────────────────────────────────────────────── */

/** Removes a folder only inside the places the app owns. */
async function rmOwned(p: string, roots: string[]) {
  const full = path.resolve(p)
  if (!roots.some((r) => full.startsWith(path.resolve(r) + path.sep))) throw new Error(`Không xoá ngoài thư mục của app: ${p}`)
  await fs.rm(full, { recursive: true, force: true })
}

/** Every read-only worktree that can go now (not the «So với master» ones: the user made those). */


export async function cleanItem(id: string): Promise<{ ok: boolean; message: string }> {
  // Checked again now, not from the page's copy: an agent may have started since.
  const { root, items } = await buildItems()
  const owned = [root, ...items.filter((x) => x.action === 'move').map((x) => path.dirname(x.paths[0]))]
  const picked = id === ALL_READONLY ? items.filter((x) => x.id.startsWith('readonly:') && !x.locked) : items.filter((x) => x.id === id)
  const it = picked[0]
  if (!it) return { ok: false, message: id === ALL_READONLY ? 'Không còn worktree đọc nào dọn được.' : 'Mục này không còn (đã dọn hoặc đã đổi) — đo lại.' }
  if (it.locked) return { ok: false, message: `Chưa dọn được: ${it.locked}.` }
  if (!it.action) return { ok: false, message: 'Mục này app chỉ hiển thị, không dọn.' }
  const failed: string[] = []
  for (const x of picked) {
    const r = await cleanOne(x, owned)
    if (r) failed.push(picked.length > 1 ? `${x.label}: ${r}` : r)
  }
  // The kept report follows: these items measured again (gone, smaller, or marked).
  const rep = lastReport()
  if (rep) {
    const ids = new Set(picked.map((x) => x.id))
    const now = (await buildItems()).items.filter((x) => ids.has(x.id))
    const items = [...rep.items.filter((x) => !ids.has(x.id)), ...(await pool(now, 6, sizeOf))]
    const disks = (await Promise.all(rep.disks.map((d) => disk(d.label, d.path)))).filter((d): d is Disk => !!d)
    saveReport({ ...rep, disks, items: items.sort((a, b) => b.bytes - a.bytes) })
  }
  if (failed.length === picked.length) return { ok: false, message: failed.join(' · ') }
  const what = picked.length > 1 ? `${picked.length - failed.length} worktree đọc` : it.label
  return { ok: true, message: it.action === 'next' ? 'Đã hẹn — lần tới chạy `npm run dev` sẽ xoá .next trước.' : `Đã dọn: ${what}.${failed.length ? ` Không dọn được: ${failed.join(' · ')}` : ''}` }
}

/** One item, already checked; '' when done, else why not. */
async function cleanOne(it: StorageItem, owned: string[]): Promise<string> {
  const { getRepo } = await import('@/lib/modules/code-review/config')
  const { removeWorktreeDir } = await import('@/lib/modules/coding/git')
  try {
    switch (it.action) {
      case 'derived':
      case 'cargo':
        for (const p of it.paths) await rmOwned(p, owned)
        break
      case 'worktree':
      case 'move': {
        const taskId = Number(it.id.split(':')[1])
        const t = db.select().from(codingTasks).where(eq(codingTasks.id, taskId)).get()
        const repo = t ? getRepo(t.repoId) : undefined
        if (!t || !repo) return 'Không thấy task / repo của worktree này.'
        // Not forced: git refuses a worktree with changes.
        await removeWorktreeDir(repo.localPath, t.worktree)
        const d = derivedOf(t.worktree)
        if (await exists(d)) await rmOwned(d, owned)
        const { patchTask } = await import('@/lib/modules/coding/store')
        patchTask(taskId, { worktree: '' })
        break
      }
      case 'readonly': {
        const dir = it.paths[0]
        const m = /^(?:[a-z]+)_(?:\d+_)?(.+)$/.exec(path.basename(dir))
        const taskId = it.id.startsWith('compare:') ? Number(it.id.split(':')[1]) : 0
        const repoId = taskId ? db.select().from(codingTasks).where(eq(codingTasks.id, taskId)).get()?.repoId : m?.[1]
        const repo = repoId ? getRepo(repoId) : undefined
        if (repo) await removeWorktreeDir(repo.localPath, dir).catch(() => rmOwned(dir, owned))
        else await rmOwned(dir, owned)
        for (const p of it.paths.slice(1)) await rmOwned(p, owned)
        break
      }
      case 'review': {
        const { removeWorktree } = await import('@/lib/modules/code-review/git')
        const { getRound, getItem } = await import('@/lib/modules/code-review/store')
        const r = getRound(Number(it.id.replace('review:r', '')))
        const repo = r ? getItem(r.itemId)?.repoId : ''
        const rp = repo ? getRepo(repo) : undefined
        if (rp) await removeWorktree(rp.localPath, it.paths[0])
        await rmOwned(it.paths[0], [REVIEW_TMP])
        break
      }
      case 'logs': {
        const old = await oldLogs(it.paths[0])
        for (const f of old.files) await fs.rm(f, { force: true })
        break
      }
      case 'sim':
        await run('xcrun', ['simctl', 'erase', it.id.slice(4)], { timeout: 120_000 })
        break
      case 'next':
        await fs.mkdir(path.dirname(NEXT_MARK), { recursive: true })
        await fs.writeFile(NEXT_MARK, new Date().toISOString())
        break
    }
  } catch (err) {
    const why = (err as { stderr?: string; message?: string }).stderr || (err as Error).message
    return /modified or untracked|contains modified/i.test(why) ? 'Worktree còn thay đổi chưa commit — git không cho gỡ.' : why.trim().slice(0, 400)
  }
  return ''
}
