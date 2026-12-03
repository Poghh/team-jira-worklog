/**
 * Reading a markdown file into Tasks and Subtasks (parseBatchMarkdown), and the
 * review rules before a batch is created.
 *
 * Run: npx tsx tests/batch-md.mts
 *
 * The files have no fixed format, so each case is a shape seen in practice.
 */
import {
  composeSummary,
  indent,
  ordered,
  outdent,
  parseBatchMarkdown,
  similarTitle,
  splitPoints,
  toCreate,
  validateBatch,
} from '@/lib/batch/model'

let n = 0
let bad = 0
const eq = (a: unknown, b: unknown, m: string) => {
  n++
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    bad++
    console.log('FAIL', m, '\n  got: ', JSON.stringify(a), '\n  want:', JSON.stringify(b))
  }
}
/** Tree as text: `T title` / `  S title (p)`. */
const shape = (md: string) =>
  parseBatchMarkdown(md).items.map((i) =>
    i.parentId === null ? `T ${i.existingKey ? i.existingKey + ' ' : ''}${i.title}` : `  S ${i.title}${i.points != null ? ` (${i.points})` : ''}`,
  )

// 1. Headings are tasks, bullets are subtasks; a document title wraps them.
{
  const md = `# Thread v2

## Màn hình Thread
Mô tả task cha.
- [ ] Layout cell reply (2)
  Mô tả thêm cho subtask
- [ ] Highlight khi nhấn giữ [1sp]

## Fix crash timeline
`
  const r = parseBatchMarkdown(md)
  eq(r.name, 'Thread v2', 'document title becomes the batch name')
  eq(shape(md), ['T Màn hình Thread', '  S Layout cell reply (2)', '  S Highlight khi nhấn giữ (1)', 'T Fix crash timeline'], 'headings + bullets')
  eq(r.items[0].description, 'Mô tả task cha.', 'task description')
  eq(r.items[1].description, 'Mô tả thêm cho subtask', 'subtask description from indented line')
}

// 2. No headings at all: nested list.
eq(
  shape(`- Login
  - Form đăng nhập — 2 điểm
  - Gọi API login
    - xử lý lỗi 401
- Logout
  - Nút logout`),
  ['T Login', '  S Form đăng nhập (2)', '  S Gọi API login', 'T Logout', '  S Nút logout'],
  'nested list only; deeper levels fold into the subtask',
)
{
  const r = parseBatchMarkdown(`- Login\n  - Gọi API login\n    - xử lý lỗi 401`)
  eq(r.items[1].description, '- xử lý lỗi 401', 'third level kept as description bullets')
}

// 3. Group headings (## Frontend → ### Task) are not tasks.
eq(
  shape(`## Frontend
### Login screen
- UI
### Logout
- Nút
## Backend
### API token
- Endpoint`),
  ['T Login screen', '  S UI', 'T Logout', '  S Nút', 'T API token', '  S Endpoint'],
  'grouping headings unwrapped',
)

// 4. DoD sections belong to their node, in every spelling.
{
  const r = parseBatchMarkdown(`## Task A
- Sub 1
  DoD: chạy được trên iOS 16
- Sub 2

DoD:
- build pass
- review xong

## Task B
### DoD
- có test`)
  eq(shape(`## Task A\n- Sub 1\n- Sub 2\n\nDoD:\n- build pass\n\n## Task B\n### DoD\n- có test`), ['T Task A', '  S Sub 1', '  S Sub 2', 'T Task B'], 'DoD bullets are not subtasks')
  eq(r.items[0].dod, '- build pass\n- review xong', 'task DoD from a DoD: section')
  eq(r.items[1].dod, 'chạy được trên iOS 16', 'inline DoD on a subtask')
  eq(r.items[3].dod, '- có test', 'task DoD from a ### DoD heading')
}

// 5. Existing Jira key as the parent; ticked items start unchecked; bold-line headings.
{
  const r = parseBatchMarkdown(`## VT-626: Media backfill
- [x] Đã làm rồi
- [ ] Còn phải làm
  SP: 3

**Task 2: Push notification**
- Đăng ký token`)
  eq(shape(`## VT-626: Media backfill\n- a\n\n**Task 2: Push notification**\n- b`), ['T VT-626 Media backfill', '  S a', 'T Push notification', '  S b'], 'existing key + bold heading')
  eq(r.items.map((i) => i.include), [true, false, true, true, true], 'ticked checkbox starts unchecked')
  eq(r.items[2].points, 3, 'SP: line read as points')
}

// 6. A code fence never turns into tasks.
eq(shape('## Task\n```\n- not a subtask\n# not a heading\n```\n- real'), ['T Task', '  S real'], 'fenced code ignored')

eq([splitPoints('Login (2)'), splitPoints('Login [3 sp]'), splitPoints('Login — 1 điểm'), splitPoints('Login v2')].map((x) => x.points), [2, 3, 1, null], 'point spellings')

// Tree edits.
{
  const items = parseBatchMarkdown('## A\n- a1\n## B\n- b1\n- b2').items
  const id = (t: string) => items.find((i) => i.title === t)!.id
  const t = (xs: typeof items) => xs.map((i) => (i.parentId === null ? 'T ' : '  S ') + i.title)
  eq(t(indent(items, id('B'))), ['T A', '  S a1', '  S B', '  S b1', '  S b2'], 'indent a task carries its subtasks')
  eq(t(outdent(items, id('b1'))), ['T A', '  S a1', 'T B', '  S b2', 'T b1'], 'outdent goes after the old group')
  eq(t(ordered(items.filter((i) => i.title !== 'A'))), ['T B', '  S b1', '  S b2', 'T a1'], 'orphan becomes a task at the end')
}

// Titles and checks.
eq(composeSummary('Login', ['[spt 67]', '[Mobile]'], '[CTALK]'), '[CTALK][spt 67][Mobile] Login', 'prefixes composed')
eq(composeSummary('[CTALK][spt 67] Login', ['[spt 67]'], '[CTALK]'), '[CTALK][spt 67] Login', 'no double prefix')
eq([similarTitle('[CTALK] Màn hình Thread', 'man hinh thread'), similarTitle('Login', 'Logout')], [true, false], 'similar titles')
{
  const { items } = parseBatchMarkdown('## A\n- a1 (5)\n- a2\n## VT-1 old\n- b1 (1)\n- a2')
  items[0].include = true
  const s = { epicKey: null, sprintId: null, prefixes: [], assignToMe: true }
  const v = validateBatch(items, s, { dups: {}, existing: { 'VT-1': null } })
  eq(v.global.map((g) => g.text), ['Chưa chọn epic cho các Task mới'], 'epic required for new tasks')
  eq((v.rows.get(items[1].id) ?? []).map((r) => r.level), ['error'], '5 points blocks')
  eq((v.rows.get(items[2].id) ?? []).map((r) => r.text), ['Chưa có point'], 'missing point warns')
  eq((v.rows.get(items[3].id) ?? []).map((r) => r.level), ['error'], 'unknown existing key blocks')
  eq(toCreate(items).map((i) => i.title), ['A', 'a1', 'a2', 'b1', 'a2'], 'existing parent is not created')
  items[0].include = false
  const v2 = validateBatch(items, { ...s, epicKey: 'E-1' }, null)
  eq((v2.rows.get(items[2].id) ?? []).some((r) => r.text === 'Task cha đang bị bỏ chọn'), true, 'subtask of an unchecked task blocks')
}

console.log(bad ? `${bad}/${n} failed` : `batch md: ${n} ok`)
process.exit(bad ? 1 : 0)
