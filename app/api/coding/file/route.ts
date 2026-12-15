import fs from 'node:fs/promises'
import path from 'node:path'

import { getFeature } from '@/lib/modules/coding/store'
import { isItemKind } from '@/lib/modules/coding/model'
import { teamWorkDir } from '@/lib/modules/coding/team-works'
import { isModuleEnabled } from '@/lib/modules/state'

export const runtime = 'nodejs'

const TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml' }

/** An image of a work's documents (docs/mockups/, docs/refs/), for the preview. Nothing else is served. */
export async function GET(request: Request) {
  if (!isModuleEnabled('coding')) return new Response('off', { status: 403 })
  const q = new URL(request.url).searchParams
  // A work of this machine (featureId), or one in the team's shared folder viewed read-only (team=<kind>/<name>).
  const team = (q.get('team') ?? '').split('/')
  const folder = q.get('team') ? (isItemKind(team[0]) ? teamWorkDir(team[0], team.slice(1).join('/')) : null) : (getFeature(Number(q.get('featureId')))?.folder ?? null)
  const f = folder ? { folder } : null
  const rel = q.get('rel') ?? ''
  if (!f?.folder || !/^docs\/(mockups(\/sketch)?|refs|history\/[^/]+\/published-files)\/[^/]+\.(png|jpe?g|svg)$/i.test(rel)) return new Response('not found', { status: 404 })
  const full = path.join(f.folder, rel)
  if (!full.startsWith(path.join(f.folder, 'docs') + path.sep)) return new Response('not found', { status: 404 })
  const bytes = await fs.readFile(full).catch(() => null)
  if (!bytes) return new Response('not found', { status: 404 })
  return new Response(new Uint8Array(bytes), {
    headers: {
      'Content-Type': TYPES[path.extname(full).toLowerCase()] ?? 'application/octet-stream',
      // An SVG opened directly must not run anything.
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
      'Cache-Control': 'no-store',
    },
  })
}
