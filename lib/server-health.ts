import 'server-only'

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { sql } from 'drizzle-orm'

import { db } from '@/lib/db'

/**
 * Whether the app server can be restarted now, and whether it should be: its
 * memory, and the work still running in any module (a restart cuts it off).
 */

export interface ServerHealth {
  /** Memory the server holds, compressed pages included (what Activity Monitor shows). */
  memBytes: number
  uptimeSec: number
  dev: boolean
  busy: Array<{ label: string; href: string }>
}

/** Above this the server is worth restarting. */
export const RESTART_AT = 4 * 1024 ** 3

const UNIT: Record<string, number> = { B: 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 }

/** macOS RSS leaves out compressed memory, which is most of a long-running dev server: ask `top` for the footprint. */
async function footprint(): Promise<number> {
  const rss = process.memoryUsage().rss
  if (process.platform !== 'darwin') return rss
  try {
    const { stdout } = await promisify(execFile)('top', ['-l', '1', '-pid', String(process.pid), '-stats', 'mem'], { timeout: 5000 })
    const m = /^\s*([\d.]+)([BKMGT])\+?\s*$/m.exec(stdout.trim().split('\n').pop() ?? '')
    return m ? Math.max(rss, Number(m[1]) * UNIT[m[2]]) : rss
  } catch {
    return rss
  }
}

function rows<T>(q: ReturnType<typeof sql>): T[] {
  try {
    return db.all(q) as T[]
  } catch {
    return []
  }
}

function busyWork(): ServerHealth['busy'] {
  const out: ServerHealth['busy'] = []
  for (const t of rows<{ id: number; title: string; state: string }>(sql`SELECT id, title, state FROM coding_tasks WHERE state IN ('running', 'reviewing')`))
    out.push({ label: `Coding: ${t.state === 'reviewing' ? 'đang review' : 'agent đang chạy'} — ${t.title || `task #${t.id}`}`, href: `/m/coding/t/${t.id}` })
  for (const m of rows<{ taskId: number; n: number }>(sql`SELECT task_id AS taskId, COUNT(*) AS n FROM coding_messages WHERE state IN ('running', 'queued') AND role IN ('user', 'agent', 'review') GROUP BY task_id`))
    if (!out.some((x) => x.href === `/m/coding/t/${m.taskId}`)) out.push({ label: `Coding: ${m.n} lượt đang chạy / chờ agent — task #${m.taskId}`, href: `/m/coding/t/${m.taskId}` })
  for (const r of rows<{ itemId: number; round: number; title: string }>(
    sql`SELECT r.item_id AS itemId, r.round AS round, i.title AS title FROM review_rounds r JOIN review_items i ON i.id = r.item_id WHERE r.state IN ('queued', 'preparing', 'running', 'finalizing')`,
  ))
    out.push({ label: `Code review: vòng ${r.round} — ${r.title}`, href: `/m/code-review/${r.itemId}` })
  for (const c of rows<{ itemId: number }>(sql`SELECT DISTINCT r.item_id AS itemId FROM review_messages m JOIN review_rounds r ON r.id = m.round_id WHERE m.state = 'running'`))
    out.push({ label: 'Code review: Claude đang trả lời trong trao đổi', href: `/m/code-review/${c.itemId}` })
  for (const s of rows<{ version: string }>(sql`SELECT version FROM sdk_release_run WHERE state IN ('running', 'queued')`))
    out.push({ label: `Phát hành SDK ${s.version} đang chạy`, href: '/m/sdk-release' })
  return out
}

export async function serverHealth(): Promise<ServerHealth> {
  return { memBytes: await footprint(), uptimeSec: Math.round(process.uptime()), dev: process.env.NODE_ENV !== 'production', busy: busyWork() }
}

/** What `next dev` keeps on disk and never trims (Turbopack's cache, the trace): it only grows while the server runs. */
const DEV_CACHE = ['.next/dev/cache', '.next/dev/trace']

/** Bytes the dev caches take now (`du`, so a huge cache still answers in a few seconds). */
export async function devCacheBytes(): Promise<number> {
  const fs = await import('node:fs/promises')
  const path = await import('node:path')
  const dirs: string[] = []
  for (const d of DEV_CACHE) if (await fs.stat(path.join(process.cwd(), d)).then(() => true, () => false)) dirs.push(d)
  if (!dirs.length) return 0
  try {
    const { stdout } = await promisify(execFile)('du', ['-sk', ...dirs], { cwd: process.cwd(), timeout: 60000 })
    return stdout.split('\n').reduce((n, l) => n + (Number(l.split('\t')[0]) || 0), 0) * 1024
  } catch {
    return 0
  }
}

/**
 * Deletes the dev caches. Next makes them again as it needs; the build output it serves from
 * (.next/dev/server, .next/dev/static) stays — deleting that under a running server breaks its pages.
 */
export async function clearDevCache(): Promise<number> {
  const fs = await import('node:fs/promises')
  const path = await import('node:path')
  const before = await devCacheBytes()
  for (const d of DEV_CACHE) await fs.rm(path.join(process.cwd(), d), { recursive: true, force: true })
  return before
}
