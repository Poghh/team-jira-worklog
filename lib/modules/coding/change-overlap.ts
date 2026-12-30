import type { ChangeItem, ChangeRequest, TeamThread } from './changes'

/*
 * Several change requests open on one work often ask for the same thing (two scans of the same new code, a batch
 * written down beside them). They are scanned one after the other; each scan reads what the others still have to do,
 * takes what overlaps into its own items and names the items it replaces — those are ticked off as merged.
 */

export interface Replaced {
  /** CR-32 */
  cr: string
  n: number
  /** The title of the item here that carries it now ('' = no longer needed at all, `why` says so). */
  by: string
  why: string
}

const waiting = (i: ChangeItem) => i.state === 'todo' && !i.waitDocs
/** No talk with another team still open (old drafts count as open talks, as threadsOf reads them). */
const settled = (c: ChangeRequest) => (c.threads ? c.threads.every((t) => t.status === 'agreed') : !c.drafts?.length)
const low = (s: string) => s.trim().toLowerCase()

/** What an item touches: the same part of the same document, or the same code task. '' = new work, compared by the agent only. */
const placeOf = (i: ChangeItem): string => (i.kind === 'doc' ? `doc|${i.doc || 'analysis'}|${low(i.repo)}|${low(i.part)}` : i.kind === 'update' ? `task|${low(i.task)}` : '')

/** The other requests with items not applied yet. */
export const othersOpen = (all: ChangeRequest[], cr: ChangeRequest): ChangeRequest[] => all.filter((c) => c.base !== cr.base && c.status === 'ready' && c.items.some(waiting))

/**
 * May `cr` take items of `other` over? Only its owner's machine writes a request; one still being talked over with
 * a team keeps its own items (merging them away would settle it too early).
 */
export const mayReplace = (cr: ChangeRequest, other: ChangeRequest): boolean => other.owner === cr.owner && other.status === 'ready' && settled(other)

/** The requests touching the same places as `cr` that were never compared with it. */
export function overlapOf(all: ChangeRequest[], cr: ChangeRequest): string[] {
  if (cr.status !== 'ready') return []
  const mine = new Set(cr.items.filter(waiting).map(placeOf).filter(Boolean))
  return othersOpen(all, cr)
    .filter((c) => (mayReplace(cr, c) || mayReplace(c, cr)) && !cr.checkedWith?.includes(c.id) && !c.checkedWith?.includes(cr.id) && c.items.some((i) => waiting(i) && mine.has(placeOf(i))))
    .map((c) => c.id)
}

/** The request whose agent should do the comparing: the one sharing the most places with the others (the newest of equals). */
export function dedupeTarget(all: ChangeRequest[], owner: string): ChangeRequest | undefined {
  const places = (c: ChangeRequest) => new Set(c.items.filter(waiting).map(placeOf).filter(Boolean))
  const score = (c: ChangeRequest) => {
    const mine = places(c)
    const ids = overlapOf(all, c)
    return all.filter((o) => ids.includes(o.id)).reduce((n, o) => n + [...places(o)].filter((p) => mine.has(p)).length, 0)
  }
  return all
    .filter((c) => c.owner === owner && c.taskId)
    .map((c) => ({ c, n: score(c) }))
    .filter((x) => x.n)
    .sort((a, b) => b.n - a.n || b.c.created.localeCompare(a.c.created))[0]?.c
}

/** Talks another request still has open that `cr`'s scan may close: what one asks a team, a newer document often answers. */
const openTalks = (cr: ChangeRequest, c: ChangeRequest): TeamThread[] => (c.base !== cr.base && c.owner === cr.owner && c.status === 'ready' ? (c.threads ?? []).filter((t) => t.status !== 'agreed') : [])

/** For the scan's prompt: the open talks of the other requests, to be closed when what it read answers them. */
function talksBlock(all: ChangeRequest[], cr: ChangeRequest): string {
  const asks = all.flatMap((c) => openTalks(cr, c).map((t) => `\n### ${c.id} · ${t.id} · hỏi ${t.to} — ${t.topic}\n${t.messages.filter((m) => m.from !== 'agent').slice(-3).map((m) => `- ${m.from === 'me' ? 'Mình' : m.from === 'team' ? t.to : 'Ghi chú'}: ${m.text.slice(0, 2500).replace(/\n/g, '\n  ')}`).join('\n')}`))
  if (!asks.length) return ''
  return [
    '## Câu hỏi các CR khác đang chờ team trả lời',
    'Tài liệu bạn vừa đọc có thể đã trả lời các câu này (đội kia sửa tài liệu thay vì nhắn lại). Với từng cuộc:',
    '- **Mọi ý trong cuộc đó đều đã có câu trả lời ghi rõ trong tài liệu mới**: khai trong `thread_notes` với `cr`, `thread`, `agreed: true`, `note` nêu tài liệu + mục + câu trả lời từng ý, `outcome` là kết luận. App tự chốt cuộc đó.',
    '- **Mới trả lời một phần, suy đoán, hoặc trái nhau**: không khai `agreed`; nói trong `report` còn thiếu ý nào.',
    ...asks,
  ].join('\n')
}

/** The other requests with the talks `cr`'s scan found answered closed; only those that changed. Hands-off switched off there = left to the user. */
export function settleTalks(all: ChangeRequest[], cr: ChangeRequest, notes: Array<{ cr: string; thread: string; note: string; agreed: boolean; outcome: string }>, at: string): ChangeRequest[] {
  return all.flatMap((c) => {
    if (c.auto === false) return []
    const open = openTalks(cr, c)
    const hits = notes.filter((n) => n.cr === c.id && n.agreed && n.outcome && open.some((t) => t.id === n.thread))
    if (!hits.length) return []
    const threads = c.threads!.map((t) => {
      const n = hits.find((x) => x.thread === t.id)
      return n ? { ...t, status: 'agreed' as const, outcome: n.outcome, byAgent: true, messages: [...t.messages, { from: 'agent' as const, text: `Theo ${cr.id}: ${n.note}`, at }] } : t
    })
    return [{ ...c, threads }]
  })
}

/** For the scan's prompt: the other requests' items to compare with, and their open talks. */
export const othersBlock = (all: ChangeRequest[], cr: ChangeRequest): string => [itemsBlock(all, cr), talksBlock(all, cr)].filter(Boolean).join('\n\n')

/** For the scan's prompt: what the other requests still have to do, and what to do about it. */
function itemsBlock(all: ChangeRequest[], cr: ChangeRequest): string {
  const others = othersOpen(all, cr)
  if (!others.length) return ''
  return [
    `## Các CR khác đang mở của việc này (bạn đang làm ${cr.id})`,
    'So từng mục dưới đây với các mục của bạn. Tài liệu và code hiện tại là căn cứ, không phải CR nào mới hơn.',
    '- **Trùng hoặc cùng sửa một chỗ, không trái nhau**: gộp thành MỘT mục của bạn, `note` chứa ĐỦ ý của cả hai bên (không bỏ ý chỉ có ở mục kia), rồi khai mục kia trong `replaces` với `by` là đúng tiêu đề mục của bạn. Mục gộp thêm ý ngoài danh sách ghi lại thì `from_held: false`.',
    '- **Mục kia không còn cần** (bạn đã mở code / tài liệu và thấy có sẵn): khai trong `replaces` với `by` trống, `why` nêu chỗ đã thấy.',
    '- **Trái nhau** (hai CR muốn hai kết quả khác nhau ở cùng một chỗ): KHÔNG tự chọn. Trả `status: "question"`, nêu hai bên và đề xuất của bạn; chưa đưa mục đó vào `items` hay `replaces`. Khi người dùng trả lời thì trả lại ĐẦY ĐỦ `items` theo câu trả lời.',
    '- **Không liên quan**: để yên, không chép vào danh sách của bạn.',
    '- CR ghi «chỉ đọc»: không khai trong `replaces`. Việc CR đó đã có thì bạn KHÔNG tạo mục trùng, chỉ tạo phần còn thiếu.',
    '- `report` có một đoạn ngắn: đã gộp gì, bỏ gì, từ CR nào.',
    ...others.map((c) =>
      [
        `\n### ${c.id} · ${c.title}${mayReplace(cr, c) ? '' : ' — chỉ đọc'}`,
        ...c.items.filter(waiting).map((i) => `- mục ${i.n} · ${i.kind}${i.doc ? ` ${i.doc}` : ''}${i.repo ? ` · ${i.repo}` : ''}${i.part ? ` · phần «${i.part}»` : ''}${i.task ? ` · task \`${i.task}\`` : ''} — ${i.title}\n  ${i.note.replace(/\n/g, '\n  ')}`),
      ].join('\n'),
    ),
  ].join('\n')
}

/** The other requests with the items `cr` took over ticked off; only those that changed. What was applied meanwhile stays. */
export function replaceItems(all: ChangeRequest[], cr: ChangeRequest, replaces: Replaced[], at: string): ChangeRequest[] {
  const titles = new Set(cr.items.map((i) => low(i.title)))
  // It says an item here carries it, and there is none: left alone rather than lost.
  const good = replaces.filter((r) => (r.by ? titles.has(low(r.by)) : r.why))
  return othersOpen(all, cr)
    .filter((c) => mayReplace(cr, c))
    .flatMap((c) => {
      const mine = good.filter((r) => r.cr === c.id)
      const items = c.items.map((i) => {
        const r = waiting(i) ? mine.find((x) => x.n === i.n) : undefined
        return r ? { ...i, state: 'skipped' as const, at, why: r.by ? `Đã gộp vào ${cr.id} — «${r.by}»` : `${r.why} (theo ${cr.id})`, mergedInto: cr.id } : i
      })
      return items.some((i, k) => i !== c.items[k]) ? [{ ...c, items }] : []
    })
}
