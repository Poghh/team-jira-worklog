import { syncAction } from '@/app/m/coding/actions'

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
