import 'server-only'

import { type BatchItem, blankItem } from '../batch/model'
import { pointRulesText, runPrompt } from './claude'
import { RetryableError } from './retry'

/** Characters of markdown per call. Above this the file is sent in parts, split at headings. */
const CHUNK = 18000

const RULES = `Quy tắc chung:
- title: một dòng tiếng Việt, ngắn gọn, nêu rõ việc phải làm. KHÔNG thêm tiền tố trong ngoặc vuông (app tự ghép). Giữ nguyên thuật ngữ kỹ thuật, tên màn hình, tên API.
- description: các gạch đầu dòng mô tả việc cần xử lý, lấy từ nội dung file. Viết rõ hơn được, nhưng KHÔNG thêm yêu cầu mới mà file không nói.
- dod: các gạch đầu dòng, mỗi dòng là một điều kiện kiểm chứng được. Có DoD trong file thì giữ.
- points (chỉ subtask): số nguyên 1, 2 hoặc 3. File đã ghi point thì giữ nguyên số đó. Không có point lớn hơn 3.`

function buildStructurePrompt(md: string, part: string): string {
  return `Bạn là trợ lý lập task Jira cho một team phát triển phần mềm người Việt.

Dưới đây là ${part}một file markdown mô tả công việc, viết tự do, không theo mẫu cố định. Hãy tách thành Task (task cha) và Subtask (task con).

Cách chia:
- Task là một nhóm việc / một tính năng. Subtask là một việc cụ thể một người làm và ước lượng được.
- File đã chia cha/con rõ ràng thì giữ đúng cách chia đó. Giữ thứ tự như trong file.
- KHÔNG bịa thêm việc file không nói. KHÔNG bỏ sót việc nào file có nêu.
- Phần không phải việc cần làm (bối cảnh, ghi chú, link) đưa vào description của task liên quan, không tạo task riêng.
- Tiêu đề / mục lớn bọc cả file (tên tài liệu, tên sprint) không phải là task.
- Việc đã đánh dấu xong ([x], "done", "đã xong") vẫn liệt kê, kèm "done": true.
- Task cha là mã Jira có sẵn (ví dụ ABC-123) thì điền existing_key và giữ nguyên title trong file.
- Việc quá lớn (hơn 3 point) thì tách thành nhiều subtask.

${RULES}

Quy tắc story point của team:
${pointRulesText()}

- source: trích NGUYÊN VĂN dòng trong file mà task này dựa vào, để người dùng đối chiếu.
- notes: góp ý ngắn cho người dùng về chỗ file mơ hồ, việc trùng, việc nên tách. Chỉ nêu điều thật sự đáng xem, tối đa 6 ý, mỗi ý nói rõ task nào. Không có thì để mảng rỗng.

File:
"""
${md}
"""

Trả về một object JSON dạng:
{"tasks":[{"title":"...","existing_key":"","description":"- ...","dod":"","source":"...","done":false,"subtasks":[{"title":"...","description":"- ...","dod":"- ...","points":2,"source":"...","done":false}]}],"notes":["..."]}`
}

interface RawNode {
  title?: unknown
  existing_key?: unknown
  description?: unknown
  dod?: unknown
  points?: unknown
  source?: unknown
  done?: unknown
  subtasks?: unknown
}

const NODE = {
  title: { type: 'string' },
  description: { type: 'string' },
  dod: { type: 'string' },
  source: { type: 'string' },
  done: { type: 'boolean' },
}
const STRUCTURE_SCHEMA = {
  type: 'object',
  properties: {
    tasks: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          ...NODE,
          existing_key: { type: 'string' },
          subtasks: {
            type: 'array',
            items: { type: 'object', properties: { ...NODE, points: { type: 'integer', minimum: 1, maximum: 3 } }, required: ['title'] },
          },
        },
        required: ['title', 'subtasks'],
      },
    },
    notes: { type: 'array', items: { type: 'string' } },
  },
  required: ['tasks', 'notes'],
}
const REVIEW_SCHEMA = {
  type: 'object',
  properties: {
    notes: {
      type: 'array',
      items: { type: 'object', properties: { id: { type: 'string' }, note: { type: 'string' } }, required: ['id', 'note'] },
    },
    general: { type: 'array', items: { type: 'string' } },
  },
  required: ['notes', 'general'],
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const pts = (v: unknown) => {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null
}

function readStructure(raw: unknown): { items: BatchItem[]; notes: string[] } {
  const obj = (raw ?? {}) as { tasks?: unknown; notes?: unknown }
  if (!Array.isArray(obj.tasks)) throw new RetryableError('Claude trả về thiếu danh sách task')
  const items: BatchItem[] = []
  for (const t of obj.tasks as RawNode[]) {
    const key = /^[A-Z][A-Z0-9]{1,9}-\d+$/.test(str(t.existing_key)) ? str(t.existing_key) : null
    if (!str(t.title) && !key) continue
    const task = blankItem(null, {
      title: str(t.title),
      description: str(t.description),
      dod: str(t.dod),
      existingKey: key,
      source: str(t.source),
      include: t.done !== true,
    })
    items.push(task)
    for (const s of Array.isArray(t.subtasks) ? (t.subtasks as RawNode[]) : []) {
      if (!str(s.title)) continue
      items.push(
        blankItem(task.id, {
          title: str(s.title),
          description: str(s.description),
          dod: str(s.dod),
          points: pts(s.points),
          source: str(s.source),
          include: s.done !== true,
        }),
      )
    }
  }
  if (!items.length) throw new RetryableError('Claude không tách được task nào')
  const notes = Array.isArray(obj.notes) ? (obj.notes as unknown[]).map(str).filter(Boolean) : []
  return { items, notes }
}

/** Splits a long file at headings so no part is over {@link CHUNK}. */
export function chunkMarkdown(md: string, size = CHUNK): string[] {
  if (md.length <= size) return [md]
  const sections: string[] = []
  let cur: string[] = []
  for (const line of md.split('\n')) {
    if (/^#{1,3}\s/.test(line) && cur.length) {
      sections.push(cur.join('\n'))
      cur = []
    }
    cur.push(line)
  }
  if (cur.length) sections.push(cur.join('\n'))
  const out: string[] = []
  let buf = ''
  for (const s of sections) {
    if (buf && buf.length + s.length + 1 > size) {
      out.push(buf)
      buf = ''
    }
    buf = buf ? `${buf}\n${s}` : s
  }
  if (buf) out.push(buf)
  return out
}

/**
 * The whole file → Tasks and Subtasks, rewritten, plus remarks. Used when the
 * file's layout is too loose for the plain parser, or to tidy the wording.
 */
export async function structureBatch(md: string): Promise<{ items: BatchItem[]; notes: string[]; model: string; calls: number }> {
  const parts = chunkMarkdown(md)
  const items: BatchItem[] = []
  const notes: string[] = []
  let model = ''
  for (let i = 0; i < parts.length; i++) {
    const label = parts.length > 1 ? `phần ${i + 1}/${parts.length} của ` : ''
    const r = await runPrompt(buildStructurePrompt(parts[i], label), readStructure, { schema: STRUCTURE_SCHEMA, timeoutMs: 300_000 })
    items.push(...r.value.items)
    notes.push(...r.value.notes)
    model = r.model
  }
  return { items, notes, model, calls: parts.length }
}

/**
 * A second look at the batch as it stands after the user's edits: only real
 * problems, attached to rows. Never rewrites anything.
 */
export async function reviewBatch(items: BatchItem[]): Promise<{ notes: Record<string, string>; general: string[]; model: string }> {
  const lines: string[] = []
  for (const i of items) {
    if (!i.include) continue
    const desc = i.description.replace(/\s+/g, ' ').slice(0, 160)
    lines.push(
      i.parentId === null
        ? `[${i.id}] TASK ${i.existingKey ? `(${i.existingKey} có sẵn) ` : ''}${i.title}${desc ? ` — ${desc}` : ''}`
        : `  [${i.id}] SUBTASK ${i.title}${i.points != null ? ` · ${i.points} point` : ' · chưa có point'}${desc ? ` — ${desc}` : ''}`,
    )
  }
  const prompt = `Bạn đang xem lại danh sách task Jira sắp tạo hàng loạt cho một team phát triển phần mềm người Việt.

Quy tắc story point của team:
${pointRulesText()}
Không có point lớn hơn 3.

Chỉ nêu vấn đề THẬT SỰ cần sửa trước khi tạo, ví dụ:
- subtask có vẻ lớn hơn số point ghi, hoặc lớn hơn 3 point → nên tách;
- hai dòng trùng ý nhau;
- title mơ hồ, đọc không biết phải làm gì;
- subtask đặt nhầm task cha.
Không góp ý văn phong, không đề xuất thêm việc mới. Danh sách ổn thì trả về rỗng. Tối đa 10 ý, mỗi ý một câu ngắn tiếng Việt.

Danh sách:
${lines.join('\n')}

Trả về JSON: {"notes":[{"id":"<id trong ngoặc vuông>","note":"..."}],"general":["góp ý chung cho cả lô, nếu có"]}`
  const r = await runPrompt(prompt, (raw) => {
    const obj = (raw ?? {}) as { notes?: unknown; general?: unknown }
    const ids = new Set(items.map((i) => i.id))
    const notes: Record<string, string> = {}
    for (const n of Array.isArray(obj.notes) ? (obj.notes as Array<{ id?: unknown; note?: unknown }>) : []) {
      const id = str(n.id).replace(/^\[|\]$/g, '')
      if (ids.has(id) && str(n.note)) notes[id] = notes[id] ? `${notes[id]} · ${str(n.note)}` : str(n.note)
    }
    const general = Array.isArray(obj.general) ? (obj.general as unknown[]).map(str).filter(Boolean) : []
    return { notes, general }
  }, { schema: REVIEW_SCHEMA })
  return { ...r.value, model: r.model }
}
