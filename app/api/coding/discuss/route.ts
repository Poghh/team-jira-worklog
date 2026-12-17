import fs from 'node:fs/promises'
import path from 'node:path'

import { type DiscussFile, sendDiscuss, taskDiscussDir } from '@/lib/modules/coding/discuss'
import { REF_OFFICE_EXT, slugify } from '@/lib/modules/coding/model'
import { writeOfficeText } from '@/lib/modules/coding/ref-text'
import { ensureCodingTicker } from '@/lib/modules/coding/runner'
import { getTaskRow } from '@/lib/modules/coding/store'
import { isModuleEnabled } from '@/lib/modules/state'

export const runtime = 'nodejs'

const MAX = 25 * 1024 * 1024
const IMAGE = /\.(png|jpe?g|gif|webp|heic)$/i
const TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', pdf: 'application/pdf' }

/**
 * «Trao đổi» on a task: a message with its files (screenshots pasted or dropped, logs, PDFs…). The files are kept
 * on this machine only (data/coding/discuss/t<id>/) — a talk is the user's own, not the team's shared folder.
 * A route handler because files are bigger than a server action may carry.
 */
export async function POST(request: Request) {
  if (!isModuleEnabled('coding')) return Response.json({ ok: false, message: 'Module Coding đang tắt.' }, { status: 403 })
  const form = await request.formData()
  const taskId = Number(form.get('taskId'))
  if (!getTaskRow(taskId)) return Response.json({ ok: false, message: 'Không thấy task.' }, { status: 400 })
  const files = form.getAll('files').filter((x): x is File => x instanceof File && x.size > 0)
  const big = files.find((x) => x.size > MAX)
  if (big) return Response.json({ ok: false, message: `"${big.name}" lớn hơn 25 MB.` }, { status: 400 })
  const dir = taskDiscussDir(taskId)
  await fs.mkdir(dir, { recursive: true })
  const saved: DiscussFile[] = []
  for (const file of files) {
    const ext = path.extname(file.name).toLowerCase() || (file.type.startsWith('image/') ? `.${file.type.slice(6).replace('jpeg', 'jpg')}` : '')
    const stem = `${Date.now().toString(36)}-${slugify(path.basename(file.name, path.extname(file.name)), 40) || 'file'}`
    const name = `${stem}${ext}`
    await fs.writeFile(path.join(dir, name), Buffer.from(await file.arrayBuffer()))
    // Word / Excel / PowerPoint: a text copy beside it, for Claude to read.
    if (REF_OFFICE_EXT.includes(ext.slice(1))) await writeOfficeText(path.join(dir, name)).catch(() => '')
    saved.push({ name: file.name || name, file: name, image: IMAGE.test(name), size: file.size })
  }
  ensureCodingTicker()
  const r = await sendDiscuss(taskId, String(form.get('text') ?? ''), saved, form.get('deep') === '1')
  return Response.json(r, { status: r.ok ? 200 : 400 })
}

/** A file attached to the talk, to show it (thumbnails, open in a tab). */
export async function GET(request: Request) {
  if (!isModuleEnabled('coding')) return new Response('off', { status: 403 })
  const u = new URL(request.url)
  const taskId = Number(u.searchParams.get('task'))
  const name = path.basename(u.searchParams.get('file') ?? '')
  if (!taskId || !name) return new Response('bad', { status: 400 })
  try {
    const buf = await fs.readFile(path.join(taskDiscussDir(taskId), name))
    const ext = path.extname(name).slice(1).toLowerCase()
    return new Response(new Uint8Array(buf), { headers: { 'content-type': TYPES[ext] ?? 'text/plain; charset=utf-8', 'cache-control': 'private, max-age=3600' } })
  } catch {
    return new Response('not found', { status: 404 })
  }
}
