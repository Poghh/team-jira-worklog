import fs from 'node:fs/promises'
import path from 'node:path'

import { getCodingConfig } from '@/lib/modules/coding/config'
import { folderExists } from '@/lib/modules/coding/drive'
import { REF_FILE, REF_FORMATS, REF_OFFICE_EXT, slugify } from '@/lib/modules/coding/model'
import { writeOfficeText } from '@/lib/modules/coding/ref-text'
import { getFeature } from '@/lib/modules/coding/store'
import { isModuleEnabled } from '@/lib/modules/state'

export const runtime = 'nodejs'

const MAX = 25 * 1024 * 1024

/**
 * Files the user attaches to a work item (spec PDF, screenshots, notes),
 * saved as their own files into the shared folder's docs/refs/ — the agents
 * of this work, and the other members', read them from there. A route
 * handler because files are bigger than a server action may carry.
 */
export async function POST(request: Request) {
  if (!isModuleEnabled('coding')) return Response.json({ ok: false, message: 'Module Coding đang tắt.' }, { status: 403 })
  const form = await request.formData()
  const f = getFeature(Number(form.get('featureId')))
  const cfg = getCodingConfig()
  if (!f?.folder || !(await folderExists(f.folder))) return Response.json({ ok: false, message: 'Chưa có thư mục chung của việc này trên máy.' }, { status: 400 })
  if (!cfg.member) return Response.json({ ok: false, message: 'Chưa đặt tên member trong Cấu hình.' }, { status: 400 })
  // dir=mockups: illustrations of the functional description (images only), named after the file.
  const mockups = form.get('dir') === 'mockups'
  const files = form.getAll('files').filter((x): x is File => x instanceof File && x.size > 0)
  if (!files.length) return Response.json({ ok: false, message: 'Chưa chọn file nào.' }, { status: 400 })
  const bad = files.find((x) => !(mockups ? /\.(png|jpe?g|svg)$/i : REF_FILE).test(x.name) || x.size > MAX)
  if (bad) return Response.json({ ok: false, message: `"${bad.name}": ${mockups ? 'hình minh hoạ chỉ nhận PNG, JPG, SVG' : `chỉ nhận ${REF_FORMATS}`}, tối đa 25 MB.` }, { status: 400 })
  const dir = path.join(f.folder, 'docs', mockups ? 'mockups' : 'refs')
  await fs.mkdir(dir, { recursive: true })
  const d = new Date()
  const p2 = (n: number) => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`
  const saved: string[] = []
  const converted: string[] = []
  const unread: string[] = []
  for (const file of files) {
    const ext = path.extname(file.name).toLowerCase()
    // name=: the file name an agent asked for (screenshot request), single file only.
    const asked = mockups && files.length === 1 ? slugify(String(form.get('name') ?? ''), 60) : ''
    const base = asked || slugify(path.basename(file.name, ext), 50) || 'file'
    const stem = mockups ? base : `${stamp}-${cfg.member}-${base}`
    let name = `${stem}${ext}`
    for (let i = 2; await fs.stat(path.join(dir, name)).then(() => true, () => false); i++) name = `${stem}-${i}${ext}`
    await fs.writeFile(path.join(dir, name), Buffer.from(await file.arrayBuffer()))
    saved.push(`docs/${mockups ? 'mockups' : 'refs'}/${name}`)
    // Word / Excel / PowerPoint…: a text copy beside it — the agents read that.
    if (!mockups && REF_OFFICE_EXT.includes(ext.slice(1))) {
      const copy = await writeOfficeText(path.join(dir, name))
      if (copy) converted.push(copy)
      else unread.push(file.name)
    }
  }
  const note = [converted.length ? ` Đã tạo bản text cho ${converted.length} file Word / Excel / PowerPoint để agent đọc.` : '', unread.length ? ` Không đọc được chữ trong: ${unread.join(', ')} — agent sẽ không đọc được, nên xuất sang PDF rồi kéo lại.` : ''].join('')
  return Response.json({ ok: true, message: `Đã lưu ${saved.length} file vào docs/${mockups ? 'mockups' : 'refs'}/.${note}`, files: saved })
}
