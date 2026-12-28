/*
 * A test tool: a small script the task's agent writes so that cases needing something hard to set up (an ended
 * session, a server error…) can be tested without asking another team. The agent only hands over the text; the app
 * keeps it in the work's shared folder and runs it when the user turns it on. Pure, client-safe.
 */

import { PANEL_MAX } from './tool-panel'

/** mitmproxy = an addon for mitmdump · node / python = a plain script. */
export type ToolRunner = 'mitmproxy' | 'node' | 'python'

export interface ToolOption {
  /** The script reads it as the environment variable TOOL_<key>. */
  key: string
  label: string
  hint: string
  value: string
  required: boolean
}

export interface TestTool {
  slug: string
  title: string
  about: string
  runner: ToolRunner
  /** mitmproxy: the only servers whose traffic is opened; the rest passes through untouched. */
  hosts: string[]
  script: string
  options: ToolOption[]
  /** What the tester does once it is on. */
  use: string
  /** The cases it is for, each with the values to turn it on with: the tester only presses a button. `{Tài khoản thứ nhất}` = the real name of that account, typed once. */
  cases: ToolCase[]
  /** HTML of its control panel ('' = none): the tester changes the situation while it is on, see tool-panel.ts. */
  panel: string
}

export interface ToolCase {
  title: string
  values: Record<string, string>
  /** With a panel: which of its buttons to press, and when. */
  press: string
}

/** The account names a case's values wait for, as the cases call them. */
export const namesIn = (values: Record<string, string>) => [...new Set(Object.values(values).flatMap((v) => [...v.matchAll(/\{([^{}]+)\}/g)].map((m) => m[1].trim())))]

export const fillNames = (v: string, names: Record<string, string>) => v.replace(/\{([^{}]+)\}/g, (_, n: string) => names[n.trim()] ?? '')

/** The tool a case is tested with: the one that lists it, else one with a panel (it serves any case) that its text names. */
export const toolOf = <T extends Pick<TestTool, 'title' | 'cases' | 'panel'>>(tools: T[], c: { title: string; setup: string }): T | undefined =>
  tools.find((t) => t.cases.some((x) => x.title === c.title && (t.panel || Object.keys(x.values).length > 0))) ?? tools.find((t) => t.panel && c.setup.toLowerCase().includes(`tool test «${t.title.toLowerCase()}»`))

/** The case's setup without the line's list of values: the button under it has them. */
export const shortSetup = (setup: string, panel = false) => setup.replace(/Bật tool test «[^»]*»(?::[^\n]*?)?(?:\.(?=\s|$)|(?=\n|$))/, panel ? 'Bật tool bằng nút «Bật tool» (đang bật sẵn thì thôi).' : 'Bật tool bằng nút «Bật tool cho case này».')

export const PANEL_FILE = 'panel.html'
export const SCRIPT_FILE: Record<ToolRunner, string> = { mitmproxy: 'tool.py', python: 'tool.py', node: 'tool.mjs' }

/** TOOL_<key> the app itself sets for the script: an option of that name would replace it. */
const OWN_KEYS = ['STATE', 'CONTROL', 'PORT']

const HOST = /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/i

/** One tool as the agent sent it; a string = what is wrong with it. */
export function parseTestTool(raw: unknown): TestTool | string {
  const r = (raw ?? {}) as Record<string, unknown>
  const s = (v: unknown) => String(v ?? '').trim()
  const list = (v: unknown) => (Array.isArray(v) ? v : [])
  const slug = s(r.slug).toLowerCase()
  if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(slug)) return `tên thư mục «${slug}» không hợp lệ`
  const runner = s(r.runner)
  if (runner !== 'mitmproxy' && runner !== 'node' && runner !== 'python') return `«${slug}»: loại script «${runner}» không hỗ trợ`
  const script = String(r.script ?? '')
  if (script.trim().length < 20) return `«${slug}»: script trống`
  if (script.length > 200_000) return `«${slug}»: script quá dài`
  const panel = String(r.panel ?? '').trim()
  if (panel.length > PANEL_MAX) return `«${slug}»: bảng điều khiển quá dài`
  if (panel && runner !== 'mitmproxy') return `«${slug}»: bảng điều khiển chỉ dùng được với tool mitmproxy`
  const hosts = [...new Set(list(r.hosts).map((x) => s(x).toLowerCase()).filter(Boolean))]
  const badHost = hosts.find((h) => !HOST.test(h))
  if (badHost) return `«${slug}»: tên máy chủ «${badHost}» không hợp lệ`
  if (runner === 'mitmproxy' && !hosts.length) return `«${slug}»: chưa ghi máy chủ nào được đọc (hosts)`
  const options = list(r.options).map((x) => {
    const o = (x ?? {}) as Record<string, unknown>
    return { key: s(o.key).toUpperCase(), label: s(o.label), hint: s(o.hint), value: s(o.value), required: o.required === true }
  })
  const badKey = options.find((o) => !/^[A-Z][A-Z0-9_]{0,30}$/.test(o.key) || OWN_KEYS.includes(o.key) || !o.label)
  if (badKey) return `«${slug}»: ô nhập «${badKey.key || badKey.label}» không hợp lệ`
  return { slug, title: s(r.title) || slug, about: s(r.about), runner, hosts, script, options: options.slice(0, 10), use: s(r.use), cases: list(r.cases).map(toolCase).filter((c) => c.title), panel }
}

function toolCase(x: unknown): ToolCase {
  if (typeof x === 'string') return { title: x.trim(), values: {}, press: '' }
  const c = (x ?? {}) as { title?: unknown; values?: unknown; press?: unknown }
  const values = c.values && typeof c.values === 'object' ? Object.entries(c.values as Record<string, unknown>) : []
  return { title: String(c.title ?? '').trim(), values: Object.fromEntries(values.map(([k, v]) => [k.trim().toUpperCase(), String(v ?? '').trim()])), press: String(c.press ?? '').trim() }
}

export function parseTestTools(raw: unknown): { tools: TestTool[]; bad: string[] } {
  const all = (Array.isArray(raw) ? raw : []).slice(0, 5).map(parseTestTool)
  return { tools: all.filter((x): x is TestTool => typeof x !== 'string'), bad: all.filter((x): x is string => typeof x === 'string') }
}

/** mitmproxy matches a host as «name:port» against a pattern. */
export const hostPattern = (h: string) => (h.startsWith('*.') ? `^(.+\\.)?${esc(h.slice(2))}:` : `^${esc(h)}:`)
const esc = (x: string) => x.replace(/[.\\+*?[^\]$(){}|-]/g, '\\$&')

/** The command that runs a tool. `lan`: other devices on the network may use the proxy (a real iPhone). */
export function toolCommand(t: Pick<TestTool, 'runner' | 'hosts'>, file: string, port: number, lan: boolean): { bin: string; args: string[] } {
  if (t.runner === 'mitmproxy')
    return { bin: 'mitmdump', args: ['--listen-host', lan ? '0.0.0.0' : '127.0.0.1', '--listen-port', String(port), '--set', 'flow_detail=0', ...t.hosts.flatMap((h) => ['--allow-hosts', hostPattern(h)]), '-s', file] }
  return { bin: t.runner === 'node' ? 'node' : 'python3', args: [file] }
}

/** Tokens never reach the page or the agent, whatever the script printed. */
export const hideTokens = (x: string) =>
  x
    .replace(/\b(Bearer|DPoP)\s+[A-Za-z0-9._~+/=-]{8,}/g, '$1 ***')
    .replace(/((?:access|refresh)_?token|password|authorization|secret)(["']?\s*[:=]\s*["']?)[^\s"',}]{4,}/gi, '$1$2***')
    .replace(/\b(?:syt|syr|mat|mar)_[A-Za-z0-9_-]{6,}/g, '***')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9._-]+/g, '***')

/** Cases written before the agent said so itself (`needs_proxy`): their text waits on something only the server can cause. */
export function needsServer(c: { title: string; setup: string }): boolean {
  // A preview in Xcode shows sample data: no server behind it.
  if (/xem trước trong Xcode|Xcode preview/i.test(c.setup)) return false
  return /hết hạn|hết phiên|chờ đăng nhập lại|«đăng nhập lại»|(thời|đến) hạn (gia hạn|phiên)|phiên có thời hạn|nhờ (BE|backend|server)|máy chủ (test )?(trả|lỗi)|server (trả|lỗi)/i.test(`${c.title}\n${c.setup}`)
}

/** How the schema describes it to the agent. */
export const TEST_TOOLS_SCHEMA = {
  type: 'array',
  description: 'CHỈ khi được nhờ viết / sửa tool test: script giúp người dùng tự dựng tình huống khó. App lưu và chạy, bạn không tự ghi file. Không được nhờ thì bỏ trống.',
  items: {
    type: 'object',
    properties: {
      slug: { type: 'string', description: 'Tên thư mục, chữ thường không dấu, nối bằng «-», vd `het-phien`. Sửa tool đã có thì giữ đúng slug.' },
      title: { type: 'string', description: 'Tên tiếng Việt ngắn, vd «Hết phiên đăng nhập».' },
      about: { type: 'string', description: 'Tiếng Việt, 1-2 câu: tool giả tình huống gì, và KHÔNG giả được gì so với server thật.' },
      runner: { type: 'string', enum: ['mitmproxy'], description: 'Addon cho mitmdump (đổi phản hồi HTTPS). Tool test chỉ dành cho case phải đi qua proxy.' },
      hosts: { type: 'array', items: { type: 'string' }, description: 'mitmproxy: đúng tên máy chủ test cần đọc (vd `matrix.example.com`); máy chủ khác đi qua nguyên vẹn, script không thấy.' },
      script: { type: 'string', description: 'Toàn bộ nội dung script.' },
      panel: { type: 'string', description: 'Chỉ với mitmproxy: HTML bảng điều khiển (một đoạn HTML kèm <style>, <script>), nhúng ngay trên trang để người dùng tự đổi tình huống khi tool đang bật. Sửa tool mà không đổi bảng thì bỏ trống: app giữ bản cũ.' },
      options: {
        type: 'array',
        description: 'Ô của tool (vd tài khoản nào hết phiên), càng ít càng tốt. Script đọc từ biến môi trường TOOL_<key>. Mỗi case đặt sẵn giá trị ở `cases[].values`, người dùng không phải điền tay.',
        items: { type: 'object', properties: { key: { type: 'string', description: 'CHỮ_HOA; không dùng STATE, CONTROL, PORT (app đã dùng).' }, label: { type: 'string' }, hint: { type: 'string', description: 'Vd giá trị mẫu, lấy ở đâu trên app.' }, value: { type: 'string', description: 'Giá trị mặc định.' }, required: { type: 'boolean' } }, required: ['key', 'label'] },
      },
      use: { type: 'string', description: 'Tiếng Việt, đánh số: làm gì trên app sau khi bật tool, và khi nào phải tắt tool.' },
      cases: {
        type: 'array',
        description: 'Các case dùng tool này. Trang có nút bật tool ngay tại case với đúng các giá trị ở đây.',
        items: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'Tiêu đề, đúng từng chữ.' },
            values: { type: 'object', additionalProperties: { type: 'string' }, description: 'key của ô → giá trị cho case này; ô không ghi thì lấy mặc định. Tên tài khoản thật bạn không biết: ghi tên dùng trong case, đặt trong ngoặc nhọn, vd "{Tài khoản thứ nhất}" — người dùng điền tên thật một lần.' },
            press: { type: 'string', description: 'Tool có bảng điều khiển: bấm nút nào, lúc nào trong case này. Một, hai câu ngắn, gọi đúng tên nút.' },
          },
          required: ['title', 'values'],
        },
      },
    },
    required: ['slug', 'title', 'about', 'runner', 'script', 'use', 'cases'],
  },
} as const

export const TOOL_RULE = [
  'Trước hết tự đánh giá TỪNG case: tool chỉ dành cho case CHỈ dựng được bằng cách đổi / chặn phản hồi của server qua proxy. Case làm được bằng thao tác trên app hay cài đặt máy thì không đưa vào tool: trả lại case đó với `needs_proxy: false`, phần khác giữ nguyên, và viết `setup` lại nếu đang bảo dùng proxy / nhờ BE. Không case nào cần thì để trống `test_tools` và nói vì sao trong `summary`.',
  'Cách làm:',
  '- Đọc code app / SDK để biết CHÍNH XÁC request nào, mã HTTP và nội dung lỗi nào đưa app vào tình huống đó (endpoint, errcode, các cờ kèm theo), và app có đi qua proxy, có tin chứng chỉ cài thêm không. Không đoán. Ghi dẫn chứng file:dòng trong `summary`.',
  '- Ưu tiên MỘT tool dùng được cho nhiều case. Có nhiều tài khoản trên máy thì tool phải nhắm đúng MỘT tài khoản (ô nhập), tài khoản khác đi qua nguyên vẹn.',
  '- Tắt tool là mọi thứ về như cũ. Không gọi server làm mất phiên, xoá thiết bị hay đổi dữ liệu thật. Chỉ nhắm máy chủ test / staging, không production.',
  '- Case cần BE đổi cài đặt hay dựng tình huống (vd phiên có thời hạn ngắn) thì tool phải giả được TOÀN BỘ các bước, kể cả bước thành công ở cuối: không nhờ BE chỉnh vì ảnh hưởng nhiều bên. Phần nào của BE mà tool không kiểm được thì nói rõ trong `summary` và `about`.',
  '- Request phải tới server thật thì cho qua (vd đăng xuất), kể cả khi tool đang bật. Server thật sẽ từ chối vì tình huống chỉ là giả (vd đăng nhập lại khi phiên thật còn hạn) thì tool trả kết quả thành công dùng được thật, không để app nhận lời từ chối làm mất tài khoản / dữ liệu.',
  '- Script KHÔNG ghi file, KHÔNG gửi dữ liệu đi nơi khác, KHÔNG chạy lệnh khác. Không để token / mật khẩu trong script, trong ô nhập hay trong log.',
  '- Mỗi lần đổi một phản hồi thì in một dòng tiếng Việt ngắn (giờ, request nào, tài khoản nào) để người test biết tool đã chạy. mitmproxy: dùng `logging.info`.',
  '- Người test chỉ bấm một nút ở mỗi case: đặt sẵn mọi giá trị của case trong `cases[].values`, thứ duy nhất phải điền là tên tài khoản. Trong một việc dùng ít tên tài khoản nhất có thể (`Tài khoản thứ nhất`, `Tài khoản thứ hai`), không đặt nhiều tên cho cùng một vai.',
  '- Tool mitmproxy PHẢI có bảng điều khiển (`panel`): người dùng bật tool MỘT lần rồi tự bấm nút đổi tình huống cho mọi case, không phải tắt bật tool, không đăng nhập lại, không gõ tên, không chờ hết phút. Bật lên với các ô mặc định thì chưa giả gì cả; trang bật tool bằng giá trị mặc định, không dùng `cases[].values`, và hiện `cases[].press`.',
  '- Script nối với bảng: `import tool_control`; `tool_control.on("ten-lenh", ham)` (hàm nhận dict, chạy trong vòng lặp của mitmproxy nên không được chặn; raise lỗi tiếng Việt thì bảng hiện lỗi đó); `tool_control.state(ham)` (hàm trả dict để bảng vẽ, gọi 4 lần mỗi giây nên phải nhẹ). Tên lệnh: chữ thường, số, dấu «-». Trạng thái KHÔNG có token / mật khẩu.',
  '- Bảng dùng `tool.send("ten-lenh", {…})` khi bấm và `tool.onState(function (s) {…})` để vẽ lại (gọi mỗi lần trạng thái đổi; chỉ vẽ lại phần đổi, đừng làm mất ô đang gõ). Không tải gì từ mạng, không link, không form, không lưu dữ liệu. Chữ lấy từ trạng thái thì gán bằng `textContent`, không `innerHTML`. Trang đã có sẵn kiểu cho `button` (và `aria-pressed`) và các biến màu `--ink --ink-2 --ink-3 --surface --surface-2 --line --accent --accent-soft --accent-ink --warn --warn-soft --crit --crit-soft --good --good-soft`; phải đọc được ở khung hẹp 320px.',
  '- Bảng tự liệt kê những gì tool thấy (vd các tài khoản đang chạy trên máy test), mỗi dòng ghi đang ở tình huống nào và việc gần nhất vừa xảy ra, kèm nút tiếng Việt nói đúng việc sẽ xảy ra («Cho hết phiên ngay», «Dùng bình thường»). Luôn có nút trở về bình thường.',
  '- App tự lo cổng, chứng chỉ và phần hướng dẫn đặt proxy trên máy; `use` chỉ nói thao tác với app.',
  '- Case không giả được bằng tool thì để nguyên case và nói rõ trong `summary`. Tool chỉ làm được khi thêm code vào app thì KHÔNG tự thêm: nói rõ cần thêm gì trong `summary`.',
].join('\n')
