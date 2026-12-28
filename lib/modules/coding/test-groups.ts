import type { CaseView } from './testing'

/*
 * The manual cases grouped by what must be ready before testing them, easiest first: cases of a group are tested in
 * one go without setting anything up again. Read from the case's own text (no agent turn). Client-safe.
 */

export interface TestGroup {
  id: 'app' | 'data' | 'other' | 'tool' | 'proxy' | 'ipad' | 'env'
  title: string
  /** What to get ready, in one line. */
  prepare: string
}

const GROUPS: TestGroup[] = [
  { id: 'app', title: 'Chỉ cần app', prepare: 'Một máy, một tài khoản có vài phòng là test được ngay.' },
  { id: 'data', title: 'Cần tạo sẵn dữ liệu', prepare: 'Xem phần «Chuẩn bị» của từng case và tạo dữ liệu đó trước khi làm các bước.' },
  { id: 'other', title: 'Cần thêm web, máy hoặc tài khoản khác', prepare: 'Đăng nhập sẵn web / máy / tài khoản thứ hai như case ghi, để cạnh máy đang test.' },
  { id: 'tool', title: 'Dùng tool test', prepare: 'Bật tool ở khung «Tool test» phía trên, đặt proxy trên máy test theo hướng dẫn ở đó rồi mới mở app.' },
  { id: 'proxy', title: 'Cần proxy (Proxyman / Charles)', prepare: 'Bật proxy và giải mã HTTPS cho server trước khi mở app. Chưa quen proxy thì nhờ người đã làm qua.' },
  { id: 'ipad', title: 'Cần iPad', prepare: 'Chọn iPad thật hoặc simulator iPad ở khung «Chạy app trên máy».' },
  { id: 'env', title: 'Cần staging / production', prepare: 'App và tài khoản đúng môi trường case ghi. Thường QC làm sau khi có bản build môi trường đó.' },
]

type Text = Pick<CaseView, 'title' | 'setup' | 'steps'>

export function groupOf(c: Text): TestGroup['id'] {
  const need = `${c.title}\n${c.setup}`
  // «Tắt mọi luật trong proxy» only says the proxy must not interfere.
  const text = `${need}\n${c.steps}`.replace(/tắt (mọi|hết|các) luật trong proxy/gi, '')
  if (/\biPad\b/i.test(need)) return 'ipad'
  if (/tool test «/i.test(text)) return 'tool'
  if (/\b(proxy|proxyman|charles)\b/i.test(text)) return 'proxy'
  if (/\b(staging|production)\b/i.test(need)) return 'env'
  if (/(^|[^\p{L}])(web|classic|android|máy khác|tài khoản khác|thiết bị khác|hai tài khoản|2 tài khoản|hai máy|2 máy)(?!\p{L})/iu.test(text)) return 'other'
  return c.setup.trim() ? 'data' : 'app'
}

/** The groups that have cases, in testing order; cases keep their order inside. */
export function groupCases<T extends Text>(cases: T[]): Array<TestGroup & { cases: T[] }> {
  return GROUPS.map((g) => ({ ...g, cases: cases.filter((c) => groupOf(c) === g.id) })).filter((g) => g.cases.length > 0)
}

/** Words that leave the tester to work out what to do or what to see. */
const VAGUE_STEP = /lần lượt thử|thử (các|từng|mọi|vài) |tạo tình huống|các (cặp|tổ hợp|trường hợp)|chọn (một|vài) loại|tổ hợp loại/i
const VAGUE_EXPECT = /lọc đúng|đúng (theo )?(spec|tài liệu|TDD|yêu cầu)|hoạt động (đúng|bình thường)|(như|khớp) (ảnh )?mockup|luôn trống/i

/** A text longer than this spells things out: such words in it are screen labels or a heading, not the whole instruction. */
const SHORT = 200

/** What a manual case lacks to be tested without asking (read from its text, no agent turn). Empty = detailed enough. */
export function caseGaps(c: Pick<CaseView, 'setup' | 'steps' | 'expect'>): string[] {
  // What is in «» is a label on the screen, not the author's own vague words.
  const own = (s: string) => s.replace(/«[^»]*»/g, '')
  const steps = c.steps.trim()
  const out: string[] = []
  if (!c.setup.trim()) out.push('chưa ghi chuẩn bị gì')
  if (!steps) out.push('chưa có các bước')
  else if (steps.length < SHORT && VAGUE_STEP.test(own(steps))) out.push('bước còn chung chung, chưa nói rõ chọn / nhập gì')
  else if (steps.split('\n').filter((l) => l.trim()).length < 2) out.push('chỉ có một bước')
  if (!c.expect.trim()) out.push('chưa có kết quả mong đợi')
  else if (c.expect.length < SHORT && VAGUE_EXPECT.test(own(c.expect))) out.push('kết quả mong đợi còn chung chung')
  return out
}

export interface StepLine {
  /** The step's number; null = a heading between steps («Phần A …»). */
  n: number | null
  text: string
  /** What must be seen after it ('' = nothing to check). */
  expect: string
}

/** «Bước 3: …», «Bước 1 và 2: …», «Bước 3–5, …» → the step numbers and the rest of the line. */
function stepRef(line: string): { nums: number[]; rest: string } | null {
  const m = /^[-•\s]*(?:ở |sau )?bước\s+(\d+(?:\s*(?:,|và|[-–])\s*(?:bước\s+)?\d+)*)\s*[:,.–-]?\s*(.*)$/iu.exec(line)
  if (!m) return null
  const nums: number[] = []
  for (const part of m[1].split(/,|và/)) {
    const [a, b] = (part.match(/\d+/g) ?? []).map(Number)
    if (b && b > a && b - a < 50) for (let i = a; i <= b; i++) nums.push(i)
    else if (a) nums.push(a)
  }
  return nums.length ? { nums, rest: m[2] } : null
}

/**
 * The steps, each with its own expected result under it (the «Bước N: …» lines of `expect`); `rest` = the lines about
 * the whole case. Null when the text is not written that way: shown as two plain blocks then.
 */
export function pairSteps(c: Pick<CaseView, 'steps' | 'expect'>): { lines: StepLine[]; rest: string } | null {
  const lines: StepLine[] = []
  for (const raw of c.steps.split('\n')) {
    const l = raw.trimEnd()
    if (!l.trim()) continue
    const m = /^\s*(\d+)[.)]\s+(.*)$/.exec(l)
    const last = lines.at(-1)
    if (m) lines.push({ n: Number(m[1]), text: m[2], expect: '' })
    else if (/^\s*phần\s/i.test(l) || !last) lines.push({ n: null, text: l.trim(), expect: '' })
    else last.text += '\n' + l
  }
  const byN = new Map(lines.filter((l) => l.n !== null).map((l) => [l.n, l]))
  // Numbering that starts again in each part: «Bước 1» would be ambiguous.
  if (!byN.size || byN.size !== lines.filter((l) => l.n !== null).length) return null
  const add = (to: StepLine, text: string) => (to.expect += (to.expect ? '\n' : '') + text)
  const rest: string[] = []
  let at: StepLine | null = null
  let paired = false
  for (const raw of c.expect.split('\n')) {
    const l = raw.trimEnd()
    if (!l.trim()) continue
    const ref = stepRef(l)
    if (ref) {
      const to = ref.nums.map((n) => byN.get(n))
      if (to.some((x) => !x)) return null
      at = to[0]!
      if (ref.rest) add(at, ref.rest[0].toUpperCase() + ref.rest.slice(1))
      for (const x of to.slice(1)) add(x!, `Như bước ${ref.nums[0]}.`)
      paired = true
    } else if (at && !/^\s*(fail|lỗi) (nếu|khi)/i.test(l)) add(at, l)
    else {
      at = null
      rest.push(l)
    }
  }
  return paired ? { lines, rest: rest.join('\n') } : null
}
