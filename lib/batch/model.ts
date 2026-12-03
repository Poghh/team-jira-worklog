/**
 * A batch of Jira issues read from a markdown file: Tasks, each with its
 * Subtasks, reviewed in the app before anything is created.
 *
 * Pure — no server import — so the parser runs in the browser for an instant
 * preview and is exercised directly by tests/batch-md.mts.
 *
 * The files come in no fixed format, so the parser reads the outline the file
 * already has (headings, nested lists) and makes a best guess at which level
 * is a Task. Anything it guesses wrong is fixed in the review screen (indent /
 * outdent a row), or the whole file is handed to Gemini instead.
 */

export interface BatchItem {
  id: string
  /** null → a Task; otherwise the id of the Task this Subtask hangs off. */
  parentId: string | null
  title: string
  description: string
  dod: string
  /** Subtasks only; a Task's estimate is the sum of its children on the board. */
  points: number | null
  include: boolean
  /** Task level only: hang the subtasks off this existing Jira issue instead of creating a Task. */
  existingKey: string | null
  /** The line in the file this row came from, for checking against the source. */
  source: string
  /** The row as it was before Gemini rewrote it, to switch back. */
  orig: { title: string; description: string; dod: string; points: number | null } | null
  /** A short remark from Gemini's review of the batch. */
  note: string
  /** Set once created on Jira — never created twice. */
  key: string | null
  url: string | null
  error: string | null
}

export interface BatchSettings {
  epicKey: string | null
  sprintId: number | null
  prefixes: string[]
  assignToMe: boolean
}

export const newId = () => Math.random().toString(36).slice(2, 10)

export function blankItem(parentId: string | null, over: Partial<BatchItem> = {}): BatchItem {
  return {
    id: newId(),
    parentId,
    title: '',
    description: '',
    dod: '',
    points: null,
    include: true,
    existingKey: null,
    source: '',
    orig: null,
    note: '',
    key: null,
    url: null,
    error: null,
    ...over,
  }
}

// ---------------------------------------------------------------- parsing

interface ONode {
  kind: 'heading' | 'item'
  level: number
  text: string
  checked: boolean
  body: string[]
  children: ONode[]
}

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/
/** `**Task 1: Login**` alone on a line — a heading in files that do not use `#`. */
const BOLD_LINE = /^\s*\*\*([^*].*?)\*\*\s*:?\s*$/
const LIST = /^(\s*)(?:[-*+]|\d{1,3}[.)])\s+(?:\[( |x|X)\]\s+)?(.*)$/
const FENCE = /^\s*(```|~~~)/
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/
const DOD_LABEL = /^(?:dod|definition of done|acceptance criteria|ac|tiêu chí (?:hoàn thành|nghiệm thu|done))$/i
const POINT_LINE = /^\s*[-*]?\s*(?:\*\*)?(?:story\s*points?|sp|points?|điểm|estimate)(?:\*\*)?\s*[:=]\s*(?:\*\*)?\s*(\d{1,2})\b.*$/i
const JIRA_KEY = /^\[?([A-Z][A-Z0-9]{1,9}-\d+)\]?(?:\s*[:\-–—|]\s*|\s+|$)(.*)$/

function indentOf(ws: string): number {
  return ws.replace(/\t/g, '    ').length
}

/** Markdown → outline. Headings nest by level, list items by indent under the current heading. */
function outline(md: string): ONode {
  const root: ONode = { kind: 'heading', level: 0, text: '', checked: false, body: [], children: [] }
  const headings: ONode[] = [root]
  let list: Array<{ indent: number; node: ONode }> = []
  let fence = false
  /** Where a plain line goes: the open list item, else the current heading. */
  const owner = () => (list.length ? list[list.length - 1].node : headings[headings.length - 1])

  for (const raw of md.replace(/\r\n?/g, '\n').split('\n')) {
    if (fence || FENCE.test(raw)) {
      if (FENCE.test(raw)) fence = !fence
      owner().body.push(raw)
      continue
    }
    const h = HEADING.exec(raw)
    // An indented bold line continues a list item; only one at the margin is a heading.
    const bold = !h && indentOf(/^\s*/.exec(raw)![0]) === 0 ? BOLD_LINE.exec(raw) : null
    const boldHeading = bold && !DOD_LABEL.test(bold[1].trim().replace(/:$/, '')) ? bold[1] : null
    if (h || boldHeading) {
      // A bold line after a heading that already has bullets is that heading's
      // sibling (the file switched style); otherwise it nests under it.
      const top = headings[headings.length - 1]
      const level = h ? h[1].length : top.level > 0 && top.children.some((c) => c.kind === 'item') ? top.level : 7
      const text = h ? h[2] : boldHeading!
      // A `DoD:` section (half level) always closes at the next heading.
      while (headings.length > 1 && (headings[headings.length - 1].level >= level || headings[headings.length - 1].level % 1)) headings.pop()
      const node: ONode = { kind: 'heading', level, text, checked: false, body: [], children: [] }
      headings[headings.length - 1].children.push(node)
      headings.push(node)
      list = []
      continue
    }
    const li = LIST.exec(raw)
    if (li && !RULE.test(raw)) {
      const indent = indentOf(li[1])
      while (list.length && list[list.length - 1].indent >= indent) list.pop()
      const node: ONode = { kind: 'item', level: indent, text: li[3], checked: /x/i.test(li[2] ?? ''), body: [], children: [] }
      ;(list.length ? list[list.length - 1].node : headings[headings.length - 1]).children.push(node)
      list.push({ indent, node })
      continue
    }
    if (RULE.test(raw)) continue
    if (!raw.trim()) {
      owner().body.push('')
      continue
    }
    // A paragraph flush with the margin ends the list; an indented one continues its item.
    if (list.length && indentOf(/^\s*/.exec(raw)![0]) === 0) list = []
    // `DoD:` at the margin opens a section: the bullets after it are conditions, not subtasks.
    const label = list.length ? null : /^\s*(?:\*\*)?([^:*]{2,30}?)(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.*)$/.exec(raw)
    if (label && DOD_LABEL.test(label[1].trim())) {
      const top = headings[headings.length - 1]
      const node: ONode = { kind: 'heading', level: top.level + 0.5, text: 'DoD', checked: false, body: label[2].trim() ? [label[2].trim()] : [], children: [] }
      top.children.push(node)
      headings.push(node)
      continue
    }
    owner().body.push(raw.trim())
  }
  return root
}

/** Plain text of a title: no emphasis, code ticks or link targets. */
function cleanTitle(s: string): string {
  return s
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|`)/g, '')
    .replace(/^\s*(?:(?:sub-?)?task|việc)\s*#?\d*\s*[:.\-–—]\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim()
}

const TRAILING_POINTS =
  /\s*(?:[([]\s*(?:sp|pts?|points?|điểm|est)?\s*[:=]?\s*(\d{1,2})\s*(?:sp|pts?|points?|điểm|đ|d|p)?\s*[)\]]|[-–—·|,]\s*(\d{1,2})\s*(?:sp|pts?|points?|điểm|đ))\s*$/i

/** `Login (2)`, `Login [2sp]`, `Login — 2 điểm` → title + 2. */
export function splitPoints(title: string): { title: string; points: number | null } {
  const m = TRAILING_POINTS.exec(title)
  if (!m) return { title, points: null }
  const n = Number(m[1] ?? m[2])
  return { title: title.slice(0, m.index).trim(), points: n > 0 ? n : null }
}

/** Body lines → description + DoD + points. A `DoD:` line starts the DoD part. */
function splitBody(lines: string[]): { description: string; dod: string; points: number | null } {
  const desc: string[] = []
  const dod: string[] = []
  let points: number | null = null
  let inDod = false
  for (const line of lines) {
    const p = POINT_LINE.exec(line)
    if (p) {
      points = Number(p[1])
      continue
    }
    const label = /^\s*(?:\*\*)?([^:*]{2,30}?)(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.*)$/.exec(line)
    if (label && DOD_LABEL.test(label[1].trim())) {
      inDod = true
      if (label[2].trim()) dod.push(label[2].trim())
      continue
    }
    if (!label && DOD_LABEL.test(line.replace(/[*#:]/g, '').trim())) {
      inDod = true
      continue
    }
    ;(inDod ? dod : desc).push(line)
  }
  const tidy = (a: string[]) => a.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  return { description: tidy(desc), dod: tidy(dod), points }
}

/** Everything under a node, flattened to markdown bullet lines. */
function flatten(nodes: ONode[], depth = 0): string[] {
  const out: string[] = []
  for (const n of nodes) {
    out.push(`${'  '.repeat(depth)}- ${n.text.trim()}`)
    for (const b of n.body) if (b.trim()) out.push(`${'  '.repeat(depth + 1)}${b.trim()}`)
    out.push(...flatten(n.children, depth + 1))
  }
  return out
}

const isDodNode = (n: ONode) => DOD_LABEL.test(cleanTitle(n.text).replace(/:$/, ''))

/**
 * A heading that only groups other headings ("## Frontend" → "### Login") is
 * not a task: its children are. Applied until the level stops changing.
 */
function ungroup(nodes: ONode[]): ONode[] {
  const out: ONode[] = []
  for (const n of nodes) {
    const kids = n.children.filter((c) => !isDodNode(c))
    const grouping =
      n.kind === 'heading' &&
      kids.length > 0 &&
      kids.every((c) => c.kind === 'heading') &&
      kids.some((c) => c.children.length > 0)
    if (grouping) out.push(...ungroup(kids))
    else out.push(n)
  }
  return out
}

function toItem(n: ONode, parentId: string | null, extraBody: string[]): BatchItem {
  const dodKids = n.children.filter(isDodNode)
  const body = splitBody([...n.body, ...extraBody])
  const dodExtra = dodKids.flatMap((d) => [...d.body.filter((b) => b.trim()), ...flatten(d.children)])
  const { title: t1, points: p1 } = splitPoints(cleanTitle(n.text))
  let title = t1
  let existingKey: string | null = null
  if (parentId === null) {
    const k = JIRA_KEY.exec(title)
    if (k) {
      existingKey = k[1]
      title = k[2].trim()
    }
  }
  return blankItem(parentId, {
    title,
    description: body.description,
    dod: [body.dod, ...dodExtra].filter(Boolean).join('\n').trim(),
    points: parentId === null ? null : (p1 ?? body.points),
    include: !n.checked,
    existingKey,
    source: n.text.trim(),
  })
}

/**
 * Markdown → Tasks with their Subtasks, in file order.
 *
 * - A single top node wrapping everything (the document title) is unwrapped and
 *   becomes the batch name.
 * - The top level after that is the Task level; their children are Subtasks;
 *   anything deeper is folded into the Subtask's description.
 * - A `DoD` / `Acceptance criteria` section belongs to its node, not a child.
 * - A ticked checkbox (`- [x]`) is read as done and starts unchecked.
 */
export function parseBatchMarkdown(md: string): { name: string; items: BatchItem[] } {
  const root = outline(md)
  let name = ''
  let roots = root.children.filter((n) => cleanTitle(n.text))
  const intro = root.body
  // Only a heading over other headings is a document title; a lone heading or
  // bullet with bullets under it is one task with its subtasks.
  while (roots.length === 1 && roots[0].kind === 'heading' && roots[0].children.some((c) => c.kind === 'heading' && !isDodNode(c))) {
    name = name || cleanTitle(roots[0].text)
    roots = roots[0].children.filter((n) => cleanTitle(n.text))
  }
  roots = ungroup(roots)

  const items: BatchItem[] = []
  for (const t of roots) {
    if (isDodNode(t)) continue
    const task = toItem(t, null, [])
    items.push(task)
    for (const s of t.children) {
      if (isDodNode(s) || !cleanTitle(s.text)) continue
      items.push(toItem({ ...s, children: s.children.filter(isDodNode) }, task.id, flatten(s.children.filter((c) => !isDodNode(c)))))
    }
  }
  if (!name && intro.some((l) => l.trim())) name = intro.find((l) => l.trim())!.slice(0, 80)
  return { name, items }
}

// ---------------------------------------------------------------- tree helpers

/** Tasks in order, each followed by its own subtasks. Repairs any drift in the flat array. */
export function ordered(items: BatchItem[]): BatchItem[] {
  const tasks = items.filter((i) => i.parentId === null)
  const ids = new Set(tasks.map((t) => t.id))
  const out: BatchItem[] = []
  for (const t of tasks) out.push(t, ...items.filter((i) => i.parentId === t.id))
  // Orphans (their task was removed) become tasks rather than vanishing.
  for (const i of items) if (i.parentId !== null && !ids.has(i.parentId)) out.push({ ...i, parentId: null, points: null })
  return out
}

/** Task → subtask of the task above it; its own subtasks follow it there. */
export function indent(items: BatchItem[], id: string): BatchItem[] {
  const list = ordered(items)
  const i = list.findIndex((x) => x.id === id)
  const me = list[i]
  if (!me || me.parentId !== null || me.key) return list
  const above = [...list.slice(0, i)].reverse().find((x) => x.parentId === null)
  if (!above) return list
  return ordered(
    list.map((x) =>
      x.id === id || x.parentId === id ? { ...x, parentId: above.id, existingKey: null } : x,
    ),
  )
}

/** Subtask → task of its own, placed after its old task's group. */
export function outdent(items: BatchItem[], id: string): BatchItem[] {
  const list = ordered(items)
  const me = list.find((x) => x.id === id)
  if (!me || me.parentId === null || me.key) return list
  const rest = list.filter((x) => x.id !== id)
  const parentAt = rest.findIndex((x) => x.id === me.parentId)
  let end = parentAt + 1
  while (end < rest.length && rest[end].parentId === me.parentId) end++
  rest.splice(end, 0, { ...me, parentId: null, points: null })
  return ordered(rest)
}

export function removeItem(items: BatchItem[], id: string): BatchItem[] {
  return items.filter((x) => x.id !== id && x.parentId !== id)
}

// ---------------------------------------------------------------- titles & checks

/** `[CTALK][spt 67] Login` — prefixes already in the title are not added twice. */
export function composeSummary(title: string, prefixes: string[], teamPrefix: string | null): string {
  const t = title.trim()
  const lower = t.toLowerCase()
  const add = [...(teamPrefix ? [teamPrefix] : []), ...prefixes].filter((p) => p && !lower.includes(p.toLowerCase()))
  const px = add.join('')
  if (!px) return t
  return t.startsWith('[') ? `${px}${t}` : `${px} ${t}`
}

/** For matching titles: no [tags], no accents, no punctuation, lower case. */
export function normTitle(s: string): string {
  return s
    .replace(/\[[^\]]*\]/g, ' ')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/** Same task in other words? Equal once normalised, or nearly the same words. */
export function similarTitle(a: string, b: string): boolean {
  const x = normTitle(a)
  const y = normTitle(b)
  if (!x || !y) return false
  if (x === y) return true
  const wa = new Set(x.split(' '))
  const wb = new Set(y.split(' '))
  if (wa.size < 4 || wb.size < 4) return false
  let both = 0
  for (const w of wa) if (wb.has(w)) both++
  return both / (wa.size + wb.size - both) >= 0.85
}

export interface RowIssue {
  level: 'error' | 'warn'
  text: string
}

export interface JiraCheck {
  /** Open issues on Jira whose title looks the same, per item id. */
  dups: Record<string, Array<{ key: string; summary: string }>>
  /** Existing keys named in the file: what Jira says about each, null when not found. */
  existing: Record<string, { summary: string; subtask: boolean } | null>
}

/**
 * What blocks the batch (errors) and what is worth a second look (warnings),
 * per row, plus problems that belong to the batch as a whole.
 */
export function validateBatch(
  items: BatchItem[],
  settings: BatchSettings,
  check: JiraCheck | null,
): { rows: Map<string, RowIssue[]>; global: RowIssue[] } {
  const rows = new Map<string, RowIssue[]>()
  const add = (id: string, level: RowIssue['level'], text: string) => rows.set(id, [...(rows.get(id) ?? []), { level, text }])
  const byId = new Map(items.map((i) => [i.id, i]))
  const global: RowIssue[] = []
  const live = items.filter((i) => i.include && !i.key)

  for (const i of live) {
    const isTask = i.parentId === null
    if (isTask && i.existingKey) {
      const ex = check?.existing[i.existingKey]
      if (check && ex === null) add(i.id, 'error', `Không thấy ${i.existingKey} trên Jira`)
      else if (ex?.subtask) add(i.id, 'error', `${i.existingKey} là subtask — không gắn subtask vào subtask được`)
      continue
    }
    if (!i.title.trim()) add(i.id, 'error', 'Thiếu title')
    if (i.title.length > 240) add(i.id, 'error', 'Title quá dài (Jira giới hạn 255 ký tự)')
    if (!isTask) {
      const p = i.parentId ? byId.get(i.parentId) : null
      if (p && !p.include && !p.key && !p.existingKey) add(i.id, 'error', 'Task cha đang bị bỏ chọn')
      if (i.points != null && i.points > 3) add(i.id, 'error', `${i.points} point — tối đa 3, cần tách nhỏ`)
      if (i.points == null) add(i.id, 'warn', 'Chưa có point')
    }
    for (const d of check?.dups[i.id] ?? []) add(i.id, 'warn', `Giống ${d.key}: ${d.summary}`)
  }

  // Twice in the same file, under the same parent.
  for (let a = 0; a < live.length; a++) {
    for (let b = a + 1; b < live.length; b++) {
      const x = live[a]
      const y = live[b]
      if (x.parentId === y.parentId && x.title.trim() && similarTitle(x.title, y.title)) {
        add(y.id, 'warn', `Trùng với dòng “${x.title.trim()}” trong lô`)
      }
    }
  }

  if (live.some((i) => i.parentId === null && !i.existingKey) && !settings.epicKey) {
    global.push({ level: 'error', text: 'Chưa chọn epic cho các Task mới' })
  }
  if (!live.length) global.push({ level: 'error', text: 'Không còn dòng nào để tạo' })
  return { rows, global }
}

/** What "Tạo" would send, in order: each new Task, then its Subtasks. */
export function toCreate(items: BatchItem[]): BatchItem[] {
  const list = ordered(items)
  return list.filter((i) => i.include && !i.key && !(i.parentId === null && i.existingKey))
}
