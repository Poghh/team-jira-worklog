import 'server-only'

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'

import { withAccount } from '@/lib/modules/code-review/accounts'
import { resolveClaudeBin } from '@/lib/modules/code-review/claude'
import { getReviewConfig } from '@/lib/modules/code-review/config'

/**
 * The description of a mocked-up screen changed: instead of the changed text, the user gets one short question —
 * does the screen have to look different? — with what the images on hand already say about it.
 * One light call per change (changed text + images), kept on disk: opening the page again costs nothing.
 */
export interface MockupAsk {
  /** Yes = the screen has to be drawn again. */
  question: string
  suggest: 'keep' | 'redraw'
  why: string
  /** The images the question is about. */
  images: string[]
}

export interface MockupAskInput {
  /** docs/mockups/ of the work. */
  dir: string
  screen: string
  diff: string
  images: string[]
}

const FILE = path.join(process.cwd(), 'data', 'mockup-asks.json')

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['question', 'suggest', 'why', 'images'],
  properties: {
    question: { type: 'string', description: 'MỘT câu hỏi có / không, tối đa 30 từ, về thứ người dùng NHÌN THẤY trên màn; trả lời «có» nghĩa là phải vẽ lại. Nêu tình huống bằng lời thường, vd: «Khi mất mạng lúc lưu, màn có cần hiện gì khác ngoài hộp thoại Lỗi đang có không?». Không ghi mã BR / AC / US, không trích tài liệu.' },
    suggest: { type: 'string', enum: ['keep', 'redraw'], description: 'keep = mọi thứ mô tả mới cần hiện đã có đúng trong ảnh (chữ, nút, trạng thái); redraw = có chữ / nút / trạng thái mới chưa ảnh nào thể hiện, hoặc ảnh đang khác mô tả.' },
    why: { type: 'string', description: 'MỘT câu, tối đa 30 từ: vì sao gợi ý vậy, theo cái thấy trong ảnh. redraw thì nêu đúng thứ phải khác.' },
    images: { type: 'array', items: { type: 'string' }, description: 'Tên file các ảnh liên quan trực tiếp tới câu hỏi (1–3 ảnh).' },
  },
}

const readCache = (): Record<string, MockupAsk> => {
  try {
    return existsSync(FILE) ? (JSON.parse(readFileSync(FILE, 'utf8')) as Record<string, MockupAsk>) : {}
  } catch {
    return {}
  }
}

const keyOf = (i: MockupAskInput) => {
  const shots = i.images.map((n) => `${n}:${existsSync(path.join(i.dir, n)) ? Math.floor(statSync(path.join(i.dir, n)).mtimeMs) : 0}`)
  return createHash('sha1').update([i.dir, i.screen, i.diff, ...shots].join('\n')).digest('hex').slice(0, 20)
}

export const cachedMockupAsk = (i: MockupAskInput): MockupAsk | null => readCache()[keyOf(i)] ?? null

const running = new Map<string, Promise<MockupAsk>>()

export function mockupAsk(i: MockupAskInput): Promise<MockupAsk> {
  const had = cachedMockupAsk(i)
  if (had) return Promise.resolve(had)
  const key = keyOf(i)
  // Two tabs / a reload while it runs: the same call.
  const now = running.get(key) ?? run(i, key).finally(() => running.delete(key))
  running.set(key, now)
  return now
}

async function run(i: MockupAskInput, key: string): Promise<MockupAsk> {
  const { claudeBin, claudeAccount } = getReviewConfig()
  const bin = resolveClaudeBin(claudeBin)
  if (!bin) throw new Error('Không tìm thấy Claude Code CLI (Cấu hình Code review).')
  const prompt = [
    `Mô tả chức năng của màn «${i.screen}» vừa đổi, sau khi mockup đã chốt. Giúp người dùng quyết định nhanh: màn có phải VẼ LẠI không.`,
    '',
    'Ảnh mockup đang có (thư mục hiện tại, mở bằng Read). Chỉ mở ảnh cần để đối chiếu với chỗ đổi, chọn theo tên file:',
    ...i.images.map((n) => `- ${n}`),
    '',
    'Chỗ mô tả đã đổi (+ mới, - cũ). Chỗ chỉ sửa câu chữ của tài liệu, đánh lại số, hoặc về màn khác thì bỏ qua:',
    '```diff',
    i.diff.slice(0, 30_000),
    '```',
    '',
    'So chữ, nút, trạng thái mà mô tả mới đòi hỏi với ảnh. Nhiều chỗ đổi thì hỏi về chỗ có khả năng làm màn khác đi nhất. Tiếng Việt, câu ngắn, lời thường.',
  ].join('\n')
  const { stdout } = await promisify(execFile)(
    bin,
    ['-p', prompt, '--model', 'sonnet', '--effort', 'low', '--output-format', 'json', '--json-schema', JSON.stringify(SCHEMA), '--tools', 'Read', '--allowedTools', 'Read', '--permission-mode', 'dontAsk', '--setting-sources', '', '--strict-mcp-config'],
    { cwd: i.dir, timeout: 180_000, maxBuffer: 16 << 20, env: withAccount(process.env, claudeAccount) },
  )
  const res = JSON.parse(stdout) as { is_error?: boolean; result?: string; structured_output?: Partial<MockupAsk>; total_cost_usd?: number }
  const o = res.structured_output
  if (res.is_error || !o?.question?.trim()) throw new Error(res.result || 'AI không trả câu hỏi.')
  console.log('[coding] mockup ask', i.screen, res.total_cost_usd)
  const ask: MockupAsk = { question: o.question.trim(), suggest: o.suggest === 'redraw' ? 'redraw' : 'keep', why: (o.why ?? '').trim(), images: (o.images ?? []).map((n) => path.basename(n)).filter((n) => i.images.includes(n)).slice(0, 3) }
  mkdirSync(path.dirname(FILE), { recursive: true })
  writeFileSync(FILE, JSON.stringify({ ...readCache(), [key]: ask }))
  return ask
}
