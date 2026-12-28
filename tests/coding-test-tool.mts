/** Test tools the agent writes: what is taken in, the command that runs them, tokens hidden. Run: npx tsx tests/coding-test-tool.mts */
import assert from 'node:assert/strict'
import { mergeCases } from '../lib/modules/coding/merge-cases'
import { groupOf } from '../lib/modules/coding/test-groups'
import { fillNames, hideTokens, hostPattern, namesIn, needsServer, shortSetup, toolOf, parseTestTools, toolCommand } from '../lib/modules/coding/test-tool-model'
import { PANEL_MAX, panelDocument, panelMessage } from '../lib/modules/coding/tool-panel'

const ok = { slug: 'het-phien', title: 'Hết phiên', about: '', runner: 'mitmproxy', hosts: ['Matrix.Example.com'], script: 'def response(flow):\n    pass\n', options: [{ key: 'user', label: 'Tài khoản', required: true }], use: '', cases: ['A'] }
const got = parseTestTools([ok])
assert.deepEqual([got.tools.length, got.bad.length, got.tools[0].hosts[0], got.tools[0].options[0].key], [1, 0, 'matrix.example.com', 'USER'])
// Refused: a path as a name, no host named (it would open every site), a host that is a pattern, a bad variable name.
for (const bad of [{ slug: '../x' }, { hosts: [] }, { hosts: ['.*'] }, { hosts: ['*.com'] }, { runner: 'bash' }, { script: '' }, { options: [{ key: 'A B', label: 'x' }] }, { options: [{ key: 'state', label: 'x' }] }, { options: [{ key: 'PORT', label: 'x' }] }])
  assert.equal(parseTestTools([{ ...ok, ...bad }]).bad.length, 1, JSON.stringify(bad))
assert.deepEqual(parseTestTools(undefined), { tools: [], bad: [] })

const re = new RegExp(hostPattern('matrix.example.com'))
assert.deepEqual([re.test('matrix.example.com:443'), re.test('matrixxexample.com:443'), re.test('a.matrix.example.com:443'), re.test('matrix.example.com.evil.io:443')], [true, false, false, false])
assert.equal(new RegExp(hostPattern('*.example.com')).test('a.example.com:443'), true)
const cmd = (lan: boolean) => toolCommand(got.tools[0], '/t/tool.py', 8899, lan).args
assert.ok(cmd(false).includes('127.0.0.1') && cmd(true).includes('0.0.0.0'), 'open to the network only when asked')

assert.ok(!/abcdef|syt_|s3cret/.test(hideTokens('Authorization: Bearer abcdefghij "refresh_token": "abcdef12" syt_dXNlcg_abc password=s3cret')))
assert.equal(hideTokens('15:02 đổi /sync của @a:x.vn thành 401'), '15:02 đổi /sync của @a:x.vn thành 401')

assert.equal(needsServer({ title: 'x', setup: 'Phiên của `Tài khoản thứ nhất` đã hết hạn, app đang ở màn «Đăng nhập lại».' }), true)
assert.equal(needsServer({ title: 'Màn «Đăng nhập lại»', setup: 'Kiểm giao diện bằng bản xem trước trong Xcode' }), false)
assert.equal(needsServer({ title: 'Gửi ảnh', setup: 'Có `Phòng 1`' }), false)
assert.equal(groupOf({ title: 'x', setup: 'Bật tool test «Hết phiên», Tài khoản khác vẫn dùng được', steps: '' }), 'tool')
assert.equal(groupOf({ title: 'x', setup: 'Bật tool test «Hết phiên»', steps: '' }), 'tool')
// A case carries its own values: only the accounts are left to name.
const v = parseTestTools([{ ...ok, cases: ['A', { title: 'B', values: { user: '{Tài khoản thứ nhất}, {Tài khoản thứ hai}' } }] }]).tools[0].cases
assert.deepEqual(v[0], { title: 'A', values: {}, press: '' })
assert.deepEqual(namesIn(v[1].values), ['Tài khoản thứ nhất', 'Tài khoản thứ hai'])
assert.equal(fillNames(v[1].values.USER, { 'Tài khoản thứ nhất': '@a', 'Tài khoản thứ hai': '@b' }), '@a, @b')
const btn = 'Bật tool bằng nút «Bật tool cho case này».'
assert.equal(shortSetup('Có PIN.\nBật tool test «Hết phiên»: «Tài khoản» điền x; «Phút» điền 3. Chưa mở app.\nMạng chậm.'), `Có PIN.\n${btn} Chưa mở app.\nMạng chậm.`)
assert.equal(shortSetup('Bật tool test «Hết phiên».'), btn)
assert.equal(shortSetup('Có `Phòng 1`'), 'Có `Phòng 1`')
// A control panel: mitmproxy only, not endless; it says nothing but named commands of a small size.
assert.equal(got.tools[0].panel, '')
assert.equal(parseTestTools([{ ...ok, panel: ' <b>x</b> ' }]).tools[0].panel, '<b>x</b>')
for (const bad of [{ panel: 'x'.repeat(PANEL_MAX + 1) }, { panel: '<b>x</b>', runner: 'node' }]) assert.equal(parseTestTools([{ ...ok, ...bad }]).bad.length, 1)
assert.deepEqual(panelMessage({ tool: 'send', name: 'het-phien', data: { account: 'a' } }), { tool: 'send', name: 'het-phien', data: { account: 'a' } })
for (const bad of [null, 'x', { tool: 'send' }, { tool: 'send', name: '../x' }, { tool: 'send', name: 'a\nb' }, { tool: 'send', name: 'a', data: { x: 'y'.repeat(5000) } }, { tool: 'height', height: 'x' }]) assert.equal(panelMessage(bad), null)
assert.deepEqual(panelMessage({ tool: 'height', height: 1e9 }), { tool: 'height', height: 900 })
const page = panelDocument('<b>x</b>', { ink: '#111</style><script>' })
assert.ok(page.includes("default-src 'none'") && page.indexOf('Content-Security-Policy') < page.indexOf('<b>x</b>') && !page.includes('#111</style>'))
assert.ok(shortSetup('Bật tool test «Hết phiên».', true).includes('«Bật tool»'))
// A case written after the tool gets it by name, only when one run serves every case (a panel).
const [plain, withPanel] = [ok, { ...ok, panel: '<b>x</b>' }].map((x) => parseTestTools([x]).tools)
const later = { title: 'Mới', setup: 'Tool test «Hết phiên» đang bật cho `Tài khoản thứ nhất`' }
assert.deepEqual([toolOf(plain, later), toolOf(withPanel, later)?.slug, toolOf(withPanel, { title: 'Mới', setup: 'Có `Phòng 1`' })], [undefined, 'het-phien', undefined])
assert.equal(toolOf(withPanel, { title: 'A', setup: '' })?.slug, 'het-phien')

// Cases stay in their place whatever a turn rewrites; new ones go last.
const k = (title: string, more = {}) => ({ title, kind: 'manual', needs: [], command: '', result: null, ...more }) as never
// The agent's own call on needing a proxy: kept when a later answer leaves it out, changed when it says otherwise.
const px = (o: object, n: object) => mergeCases([k('P', o)], [k('P', n)])[0].needsProxy
assert.deepEqual([px({ needsProxy: true }, {}), px({ needsProxy: true }, { needsProxy: false }), px({}, {})], [true, false, undefined])
const names = (x: Array<{ title: string }>) => x.map((c) => c.title).join('')
assert.equal(names(mergeCases([k('A'), k('B'), k('C'), k('D')], [k('N'), k('C', { steps: 'x' })], ['b'])), 'ACDN')
assert.equal((mergeCases([k('A'), k('C')], [k('C', { steps: 'x' })])[1] as unknown as { steps: string }).steps, 'x')
console.log('coding test-tool: ok')
