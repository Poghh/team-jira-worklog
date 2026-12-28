/**
 * When the line about an agent's check of a change leaves the work page by itself (checkSettled).
 *
 * Run: npx tsx tests/coding-check-settled.mts
 */
import { checkSettled } from '@/lib/modules/coding/check-settled'

let n = 0
let bad = 0
const eq = (a: unknown, b: unknown, m: string) => {
  n++
  if (a !== b) {
    bad++
    console.log('FAIL', m, '\n  got: ', a, '\n  want:', b)
  }
}
const msg = (id: number, role: string, body = '', state = 'done') => ({ id, role, body, state })
const reply = msg(1, 'agent', '[Cần bạn quyết] …')
const code = { editedDoc: false, allApproved: false }
const after = (...m: ReturnType<typeof msg>[]) => checkSettled([reply, ...m], reply, code)

eq(after(), false, 'nothing since')
eq(after(msg(2, 'user', 'Sửa theo TDD')), false, 'asked, not answered')
eq(after(msg(2, 'user', 'Sửa theo TDD'), msg(3, 'agent', '', 'running')), false, 'answer under way')
eq(after(msg(2, 'user', 'Sửa theo TDD'), msg(3, 'agent')), true, 'asked and answered')
eq(after(msg(2, 'user', '[Phần «2. API»] giữ như cũ\n\n(Chỉ sửa phần «2. API»; các phần khác giữ nguyên văn)'), msg(3, 'agent')), true, 'answered on one part')
for (const app of ['[Sửa theo review] …', '[Đầu vào đổi] TDD đã đổi', '[Nhánh có code mới] …', '[[tự review]]', '[Gửi lại chỗ sửa] …']) eq(after(msg(2, 'user', app), msg(3, 'agent')), false, `the app's own message: ${app}`)
eq(checkSettled([reply], reply, { editedDoc: true, allApproved: true }), true, 'document edited, all approved')
eq(checkSettled([reply, msg(2, 'user', 'ok'), msg(3, 'agent')], reply, { editedDoc: true, allApproved: false }), false, 'document edited, parts left to approve')

console.log(bad ? `${bad}/${n} failed` : `coding check-settled: ${n} ok`)
if (bad) process.exit(1)
