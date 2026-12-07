/**
 * The "Sửa tay" editor's markdown side: a part split into blocks gives the
 * same text back when nothing changed (so an untouched block is not counted
 * as edited), and each block draws as the HTML the editor shows.
 *
 * Run: npx tsx tests/coding-rich-md.mts
 */
import { blockHtml, docHtml, inlineHtml, joinRich, splitRich } from '@/lib/modules/coding/rich-md'

let n = 0
let bad = 0
const eq = (a: unknown, b: unknown, m: string) => {
  n++
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    bad++
    console.log('FAIL', m, '\n  got: ', JSON.stringify(a), '\n  want:', JSON.stringify(b))
  }
}

const part = [
  '## Hiện trạng từng repo › SDK Lite (matrix-rust-sdk)',
  '',
  '### SDK Lite (`matrix-rust-sdk`)',
  'Phần lõi `matrix-sdk` đã có đủ máy móc:',
  '- `login_builder.rs:165` — `request_refresh_token()` (mặc định `false`).',
  '- **Khoá** trong cùng tiến trình',
  '  (`auth_ctx().refresh_token_lock`).',
  '  - mục con',
  '',
  '',
  '**Bốn chỗ thiếu:**',
  '',
  '1. Không đường đăng nhập nào gọi `.request_refresh_token()`',
  '2. `CxAccountManager` không gắn session delegate.',
  '',
  '| Quy tắc | iOS Lite | Khác nhau không |',
  '| :--- | --- | ---: |',
  '| BR1 | `a | b` trong code | **Khác** |',
  '| BR4 | dòng một<br>dòng hai | Giống |',
  '',
  '```swift',
  'let x = 1',
  '',
  'print(x)',
  '```',
  '![Màn đăng nhập](mockups/login.png)',
  '---',
  '> Ghi chú',
  '> dòng hai',
  'Đoạn cuối, dòng một',
  'dòng hai',
  '',
].join('\n')

const doc = splitRich(part)
eq(joinRich(doc), part, 'không đổi gì: ghép lại đúng từng ký tự')
eq(
  doc.blocks.map((b) => b.kind),
  ['heading', 'heading', 'para', 'list', 'para', 'list', 'table', 'fence', 'image', 'hr', 'quote', 'para'],
  'các khối',
)
eq(
  doc.blocks.map((b) => b.gap),
  [0, 1, 0, 0, 2, 1, 1, 1, 0, 0, 0, 0],
  'dòng trống trước mỗi khối',
)
eq(doc.tail, 1, 'dòng trống cuối')
eq(joinRich(splitRich('')), '', 'phần rỗng')
eq(joinRich(splitRich('\n\n## A\nchữ\n\n\n')), '\n\n## A\nchữ\n\n\n', 'dòng trống đầu / cuối giữ nguyên')

// Each block drawn with its index, so the editor knows which one is untouched.
eq(docHtml(doc).match(/data-b="\d+"/g)?.length, doc.blocks.length, 'mỗi khối một data-b')
eq(blockHtml(doc.blocks[0], 0), '<h2 data-b="0">Hiện trạng từng repo › SDK Lite (matrix-rust-sdk)</h2>', 'tiêu đề')

const list = blockHtml(doc.blocks[3], 3)
eq(list.startsWith('<ul data-b="3"><li>'), true, 'danh sách')
eq(list.includes('<ul><li>mục con</li></ul>'), true, 'danh sách lồng')
eq(list.includes('<strong>Khoá</strong> trong cùng tiến trình<br>(<code>auth_ctx().refresh_token_lock</code>)'), true, 'dòng nối của một mục')
eq(blockHtml(doc.blocks[5], 5).startsWith('<ol data-b="5">'), true, 'danh sách đánh số')

const table = blockHtml(doc.blocks[6], 6)
eq(table.includes('data-sep="| :--- | --- | ---: |"'), true, 'bảng giữ dòng căn cột')
eq(table.includes('<th>Quy tắc</th>'), true, 'hàng tiêu đề')
eq(table.includes('<td><code>a | b</code> trong code</td>'), true, '| trong code không tách ô')
eq(table.includes('<td>dòng một<br>dòng hai</td>'), true, '<br> trong ô là xuống dòng')

eq(blockHtml(doc.blocks[7], 7), '<pre data-b="7" data-lang="swift">let x = 1\n\nprint(x)</pre>', 'khối code giữ dòng trống bên trong')
eq(blockHtml(doc.blocks[8], 8, '/img/'), '<p data-b="8"><img src="/img/mockups%2Flogin.png" alt="Màn đăng nhập" data-src="mockups/login.png"></p>', 'ảnh: src để xem, data-src để ghi lại')

eq(inlineHtml('a <b> & `x<y>` **đậm** *nghiêng* ~~bỏ~~ [link](https://x.y)'), 'a &lt;b&gt; &amp; <code>x&lt;y&gt;</code> <strong>đậm</strong> <em>nghiêng</em> <s>bỏ</s> <a href="https://x.y">link</a>', 'inline')
eq(inlineHtml('snake_case_name và `**không đậm**`'), 'snake_case_name và <code>**không đậm**</code>', 'gạch dưới trong tên và markup trong code giữ nguyên')

eq(inlineHtml('xem [`client.rs:706`](https://gh/x?a=1&b=2)'), 'xem <a href="https://gh/x?a=1&amp;b=2"><code>client.rs:706</code></a>', 'link có code bên trong, & trong url')

console.log(`${n - bad}/${n} ok`)
if (bad) process.exit(1)
