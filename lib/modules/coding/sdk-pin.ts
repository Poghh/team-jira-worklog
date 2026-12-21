import 'server-only'

import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'

import { and, desc, eq } from 'drizzle-orm'

import { db } from '@/lib/db'
import { sdkReleaseRun } from '@/lib/db/schema'

import { pairedTasks } from './deps'
import { EMBED_MARK } from './sdk-embed'
import { getTaskRow, insertMessage, listFeatures, listTasks, patchTask } from './store'

const run = promisify(execFile)

/**
 * The SDK task's branch released with the Release SDK module (`swift run release`): the app tasks that go with it
 * pin that version instead of the local build. Read from the module's runs — the tag is the run's version.
 */
export interface SdkRelease {
  version: string
  commitSha: string
  at: number
  /** The release holds the SDK task's code as it is now (same commit, nothing uncommitted on top). */
  current: boolean
  /** The released commit's title, and what came on the branch after it (not in the release). */
  title: string
  after: Array<{ sha: string; title: string }>
  dirty: boolean
}

export async function sdkReleaseOf(sdkWorktree: string, branch: string): Promise<SdkRelease | null> {
  if (!branch) return null
  const r = db
    .select()
    .from(sdkReleaseRun)
    .where(and(eq(sdkReleaseRun.branch, branch), eq(sdkReleaseRun.state, 'ok'), eq(sdkReleaseRun.localOnly, false)))
    .orderBy(desc(sdkReleaseRun.startedAt))
    .limit(1)
    .get()
  if (!r) return null
  const head = await run('git', ['-C', sdkWorktree, 'rev-parse', 'HEAD'])
    .then((x) => x.stdout.trim())
    .catch(() => '')
  const dirty = await run('git', ['-C', sdkWorktree, 'status', '--porcelain', '--untracked-files=no'])
    .then((x) => x.stdout.trim().length > 0)
    .catch(() => true)
  const out = (args: string[]) =>
    run('git', ['-C', sdkWorktree, ...args])
      .then((x) => x.stdout.trim())
      .catch(() => '')
  const title = await out(['log', '-1', '--format=%s', r.commitSha])
  const after = (await out(['log', '--format=%H%x09%s', `${r.commitSha}..HEAD`]))
    .split('\n')
    .filter(Boolean)
    .map((l) => ({ sha: l.split('\t')[0], title: l.split('\t').slice(1).join('\t') }))
  return { version: r.version, commitSha: r.commitSha, at: r.endedAt ?? r.startedAt, current: !!head && r.commitSha === head && !dirty, title, after, dirty }
}

/** The SDK package entry in project.yml: its lines (start..end exclusive). */
function sdkPackage(lines: string[]): { start: number; end: number } | null {
  const top = lines.findIndex((l) => /^packages:\s*$/.test(l))
  if (top < 0) return null
  for (let i = top + 1; i < lines.length && !/^\S/.test(lines[i]); i++) {
    if (!/^ {2}[\w.-]+:\s*$/.test(lines[i])) continue
    let j = i + 1
    while (j < lines.length && (/^ {4,}\S/.test(lines[j]) || /^\s*$/.test(lines[j]))) j++
    if (/rust-components-swift|matrix-rust-sdk|SDK-LOCAL/i.test(lines.slice(i + 1, j).join('\n'))) return { start: i, end: j }
  }
  return null
}

const VERSION_LINE = new RegExp(`^(\\s*)(?:#\\s*${EMBED_MARK}-ORIG\\s+)?(exactVersion|from|version|minorVersion|branch|revision):\\s*(\\S+)`)

/** The SDK version the app's project.yml pins (the released one, also while the local build is embedded). */
export async function pinnedSdkVersion(appWorktree: string): Promise<string> {
  const lines = (await fs.readFile(path.join(appWorktree, 'project.yml'), 'utf8').catch(() => '')).split('\n')
  const pkg = sdkPackage(lines)
  if (!pkg) return ''
  for (const l of lines.slice(pkg.start + 1, pkg.end)) {
    const m = VERSION_LINE.exec(l)
    if (m) return m[3]
  }
  return ''
}

/**
 * Writes `exactVersion: <version>` for the SDK package in project.yml (the local build must be taken out first),
 * then xcodegen. Package.resolved follows on the next resolve / build.
 */
export async function pinSdkVersion(appWorktree: string, version: string): Promise<{ ok: boolean; message: string }> {
  const file = path.join(appWorktree, 'project.yml')
  const lines = (await fs.readFile(file, 'utf8').catch(() => '')).split('\n')
  const pkg = sdkPackage(lines)
  if (!pkg) return { ok: false, message: 'Không thấy gói Rust SDK trong project.yml.' }
  const body = lines.slice(pkg.start + 1, pkg.end)
  if (body.some((l) => l.includes(EMBED_MARK) && !l.includes(`${EMBED_MARK}-ORIG`))) return { ok: false, message: 'SDK local vẫn đang nhúng — bỏ SDK local trước.' }
  const at = body.findIndex((l) => VERSION_LINE.test(l) && !l.trim().startsWith('#'))
  if (at < 0) return { ok: false, message: 'Gói SDK trong project.yml không ghi version (exactVersion…) — sửa tay.' }
  const indent = VERSION_LINE.exec(body[at])![1]
  body[at] = `${indent}exactVersion: ${version}`
  lines.splice(pkg.start + 1, pkg.end - pkg.start - 1, ...body)
  await fs.writeFile(file, lines.join('\n'))
  try {
    await run('xcodegen', ['generate', '--quiet'], { cwd: appWorktree, timeout: 180_000, maxBuffer: 16 << 20 })
  } catch (err) {
    return { ok: true, message: `Đã ghi exactVersion: ${version} vào project.yml nhưng xcodegen lỗi: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}` }
  } finally {
    // project.yml and the regenerated project: the module's own edit, not an outside one.
    await import('./outside').then((m) => m.noteTree(appWorktree)).catch(() => {})
  }
  return { ok: true, message: `Đã ghim SDK ${version} trong project.yml và chạy xcodegen.` }
}

/**
 * A release of an SDK task's branch: each app task going with it hears of it once (a note in its chat and on the
 * SDK line of the page), so the user pins it. Runs on the coding tick; reads the DB and git only.
 */
export async function tickSdkReleases(): Promise<void> {
  for (const f of listFeatures('active')) {
    for (const sdk of listTasks(f.id).filter((t) => t.mode === 'code' && t.worktree && t.branch && t.state !== 'merged')) {
      const { isRustSdk } = await import('./sdk-local')
      if (!isRustSdk(sdk.worktree)) continue
      const rel = await sdkReleaseOf(sdk.worktree, sdk.branch)
      if (!rel) continue
      for (const app of pairedTasks(f.id, sdk.id).filter((p) => p.worktree && !isRustSdk(p.worktree))) {
        const row = getTaskRow(app.id)
        let basis: Record<string, unknown> = {}
        try {
          basis = JSON.parse(row?.basis || '{}')
        } catch {}
        if (basis.sdkReleaseSeen === rel.version) continue
        const pinned = await pinnedSdkVersion(app.worktree)
        patchTask(app.id, { basis: JSON.stringify({ src: {}, ...basis, sdkReleaseSeen: rel.version }) })
        if (pinned === rel.version) continue
        const label = sdk.keys[0] ?? '#' + sdk.id
        insertMessage({
          taskId: app.id,
          role: 'app',
          body: `📦 SDK ${label} đã phát hành bản **${rel.version}** (Release SDK, nhánh ${sdk.branch}).${rel.current ? '' : ' ⚠ Bản này chưa có code SDK mới nhất (code đã đổi sau commit được phát hành).'} App đang ghim ${pinned || '?'}. Bấm «Ghim ${rel.version}» ở dòng SDK đầu trang để bỏ SDK local, ghim bản này và nhờ agent build / test / commit.`,
          state: 'done',
        })
      }
    }
  }
}

/**
 * After a task branch is pushed: the Release SDK module builds from its own clone of the SDK repo, which only knows
 * the branches it last fetched. Same origin → fetch just this branch there (refs only, no working tree touched), so
 * the branch is in the Release list right away. Best effort: any failure leaves it to «Fetch» on the Release page.
 */
export async function shareBranchWithRelease(worktree: string, branch: string): Promise<void> {
  const { getSdkConfig } = await import('@/lib/modules/sdk-release/config')
  const sdkPath = getSdkConfig().sdkPath
  if (!sdkPath || !branch) return
  const run = promisify(execFile)
  const url = async (dir: string) => (await run('git', ['-C', dir, 'remote', 'get-url', 'origin'], { timeout: 10_000 })).stdout.trim().replace(/^https:\/\/[^@/]+@/, 'https://').replace(/\.git$/, '')
  try {
    if ((await url(worktree)) !== (await url(sdkPath))) return
    await run('git', ['-C', sdkPath, 'fetch', '--no-tags', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`], { timeout: 60_000 })
  } catch {
    /* the Release page can still fetch it */
  }
}
