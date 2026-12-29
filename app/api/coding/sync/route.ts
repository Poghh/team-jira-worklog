import { startSyncAction, syncAction } from '@/app/m/coding/actions'

export const runtime = 'nodejs'

/**
 * Where new code (master / develop) moved past a work's branches. A route,
 * not a server action: it fetches every repo and asks GitHub (seconds), and
 * server actions share one queue with navigation — a click away would wait
 * for it. Kept a minute; `fresh=1` checks again now.
 */
const cache = new Map<number, { at: number; body: string }>()
const TTL = 60_000

export async function GET(request: Request) {
  const q = new URL(request.url).searchParams
  const id = Number(q.get('featureId'))
  if (!id) return Response.json({ ok: false, message: 'featureId?' }, { status: 400 })
  const hit = cache.get(id)
  if (hit && q.get('fresh') !== '1' && Date.now() - hit.at < TTL) return new Response(hit.body, { headers: { 'Content-Type': 'application/json' } })
  const body = JSON.stringify(await syncAction(id))
  cache.set(id, { at: Date.now(), body })
  return new Response(body, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
}

/**
 * Starts a sync task for one branch (the «Rebase / Merge & giao agent» button). A route for the same reason as GET:
 * it checks every repo again first (seconds), and as a server action it waited in line behind the page's polls —
 * the click seemed to do nothing until a reload. The feature's cached rows are dropped: the button turns into
 * «Mở task đồng bộ».
 */
export async function POST(request: Request) {
  const b = (await request.json().catch(() => ({}))) as { featureId?: unknown; repoId?: unknown; branch?: unknown; pause?: unknown }
  const id = Number(b.featureId)
  if (!id || typeof b.repoId !== 'string' || typeof b.branch !== 'string') return Response.json({ ok: false, message: 'Thiếu featureId / repoId / branch.' }, { status: 400 })
  const res = await startSyncAction(id, b.repoId, b.branch, b.pause === true)
  cache.delete(id)
  return Response.json(res, { headers: { 'Cache-Control': 'no-store' } })
}
