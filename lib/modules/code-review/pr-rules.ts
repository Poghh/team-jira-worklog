/**
 * The team's PR rules ("Git & Task Management Rules", Confluence page 451480597,
 * v6) as code: what kind of PR a head → base pair is, its title prefix, label,
 * approvals and merge method, and how big it is. Pure — the server action
 * gathers commits, tickets and the diff; this decides what they mean.
 */

export type PrKind =
  /** feature / bugfix / improve → ctalk/develop */
  | 'work'
  /** task con → its parent branch */
  | 'subtask'
  /** hotfix → staging (or master, when the Tech Lead says so) */
  | 'hotfix'
  /** resolve branch → the branch that conflicted */
  | 'resolve'
  /** ctalk/develop → develop → staging */
  | 'env'

export interface PrPlan {
  kind: PrKind
  /** "[CTalk]", "[Develop]", "[Staging][Hotfix]"… */
  prefix: string
  /** Whether the title must end with "(VT-1, VT-2)". */
  keyRequired: boolean
  /** Exactly one, only for PRs into ctalk/develop and hotfixes into staging. */
  label: string
  approvals: string
  merge: 'Squash and merge' | 'Merge commit'
  /** Things the branch pair breaks in the rules, for the reviewer to fix before opening. */
  warnings: string[]
}

export const INTEGRATION = 'ctalk/develop'

const PARENT_PREFIX: Record<string, string> = { feature: '[Feature]', bugfix: '[Bugfix]', hotfix: '[Hotfix]', task: '[Improve]' }
const LABEL: Record<string, string> = { feature: 'type: feature', task: 'type: improve', bugfix: 'type: bugfix', hotfix: 'type: hotfix' }

/** "<team>/<type>/<rest>" → its parts; null for develop, staging, master… */
export function branchParts(ref: string): { team: string; type: string; rest: string } | null {
  const m = ref.match(/^([a-z0-9-]+)\/(feature|bugfix|task|hotfix|resolve)\/(.+)$/i)
  return m ? { team: m[1].toLowerCase(), type: m[2].toLowerCase(), rest: m[3] } : null
}

/** Task keys as Jira writes them (VT-123), in order of first appearance — "VT-1_x" in a branch name too. */
export function taskKeys(...texts: string[]): string[] {
  const out: string[] = []
  for (const t of texts) for (const m of t.matchAll(/(?<![A-Za-z0-9])([A-Z][A-Z0-9]+-\d+)(?!\d)/g)) if (!out.includes(m[1])) out.push(m[1])
  return out
}

export function planPr(head: string, base: string): PrPlan {
  const h = branchParts(head)
  const b = branchParts(base)
  const warnings: string[] = []
  const squash = 'Squash and merge' as const

  if (h?.type === 'resolve') {
    // <team>/resolve/<KEY>_<target with / → ->
    const target = h.rest.split('_').slice(1).join('_')
    if (target && target !== base.replace(/\//g, '-')) warnings.push(`Nhánh resolve ghi đích "${target}" nhưng PR đang vào "${base}".`)
    const toStaging = base === 'staging'
    return {
      kind: 'resolve',
      prefix: base === INTEGRATION ? '[CTalk]' : toStaging ? '[Staging][Hotfix]' : '',
      keyRequired: base === INTEGRATION || toStaging,
      label: '',
      approvals: 'Như PR gốc — reviewer tập trung vào phần sửa conflict',
      merge: squash,
      warnings: [...warnings, 'Tiêu đề giữ nguyên như PR cũ; đóng PR cũ sau khi mở PR này. Label giữ như nhánh gốc.'],
    }
  }

  if (base === 'develop' || (base === 'staging' && h?.type !== 'hotfix') || base === 'master') {
    if (base === 'develop' && head !== INTEGRATION && h) warnings.push(`PR vào develop thường đi từ ${INTEGRATION}; nhánh "${head}" nên vào ${INTEGRATION} trước.`)
    if (base === 'staging' && head !== 'develop' && h) warnings.push('PR vào staging thường đi từ develop (trừ hotfix).')
    return {
      kind: 'env',
      prefix: base === 'develop' ? '[Develop]' : base === 'staging' ? '[Staging]' : '[Master]',
      keyRequired: false,
      label: '',
      approvals: 'Tối thiểu 3 approve (có Tech Lead hoặc Team Lead)',
      merge: 'Merge commit',
      warnings,
    }
  }

  if (h?.type === 'hotfix' && (base === 'staging' || base === 'master')) {
    if (base === 'master') warnings.push('Hotfix thẳng vào master chỉ khi Tech Lead quyết định (staging đang có code chưa sẵn sàng).')
    return {
      kind: 'hotfix',
      prefix: '[Staging][Hotfix]',
      keyRequired: true,
      label: LABEL.hotfix,
      approvals: 'Tối thiểu 3 approve trong ngày (có Tech Lead hoặc Team Lead); khẩn cấp: TL/Team Lead + 1 member',
      merge: squash,
      warnings,
    }
  }

  if (b && b.type !== 'resolve') {
    if (h && h.type !== 'task') warnings.push(`PR vào nhánh cha "${base}" nên đi từ nhánh task con (<team>/task/…).`)
    return {
      kind: 'subtask',
      prefix: PARENT_PREFIX[b.type] ?? '[Feature]',
      keyRequired: false,
      label: '',
      approvals: 'Tối thiểu 2 approve (member review chéo)',
      merge: squash,
      warnings,
    }
  }

  // Into ctalk/develop (or somewhere the rules do not name).
  if (base !== INTEGRATION) warnings.push(`Nhánh đích "${base}" không có trong quy tắc — feature / bugfix / improve vào ${INTEGRATION}.`)
  if (!h) warnings.push(`Tên nhánh "${head}" không đúng mẫu <team>/<feature|bugfix|task|hotfix>/<MÃ-TASK>…`)
  if (h?.type === 'hotfix') warnings.push('Nhánh hotfix vào staging, không vào ctalk/develop.')
  return {
    kind: 'work',
    prefix: '[CTalk]',
    keyRequired: true,
    label: h ? (LABEL[h.type] ?? '') : '',
    approvals: 'Tối thiểu 3 approve (member review chéo, có Tech Lead hoặc Team Lead)',
    merge: h?.type === 'feature' ? 'Merge commit' : squash,
    warnings,
  }
}

/* ── size ───────────────────────────────────────────────────────────────── */

/** Not counted: lock files, the Xcode project, images / assets and generated code. */
export function countsForSize(path: string): boolean {
  return !(
    /(^|\/)(Podfile\.lock|Package\.resolved|project\.pbxproj)$/.test(path) ||
    /\.(xcassets|imageset|colorset|appiconset)(\/|$)/.test(path) ||
    /\.(png|jpe?g|gif|pdf|svg|webp|heic|ttf|otf|mp3|mp4|json\.gz)$/i.test(path) ||
    /(^|\/)(Generated|generated|gen)\//.test(path) ||
    /\.generated\.\w+$/.test(path)
  )
}

export interface PrSize {
  lines: number
  files: number
  level: 'Bình thường' | 'Lớn' | 'Quá lớn' | 'Không áp dụng'
  note: string
}

export function sizeOf(numstat: { path: string; added: number; removed: number }[]): PrSize {
  const counted = numstat.filter((f) => countsForSize(f.path))
  const lines = counted.reduce((n, f) => n + f.added + f.removed, 0)
  const files = counted.length
  if (lines > 800 || files > 30) {
    return { lines, files, level: 'Quá lớn', note: 'Bắt buộc tách PR, trừ khi Tech Lead / Team Lead đồng ý trước — ghi lý do trong mô tả.' }
  }
  if (lines > 400 || files > 20) return { lines, files, level: 'Lớn', note: 'Mô tả PR cần chia rõ thay đổi theo từng task.' }
  return { lines, files, level: 'Bình thường', note: '' }
}

/* ── title & description ────────────────────────────────────────────────── */

/** "fix(chat): fix avatar not updating" → "Fix avatar not updating". */
export function subjectText(commitTitle: string): string {
  const s = commitTitle.replace(/^[a-z]+(\([^)]*\))?!?:\s*/i, '').trim()
  return s.charAt(0).toUpperCase() + s.slice(1)
}

/** Merge / squash commits name the PRs they brought in: "Merge pull request #12 …", "… (#12)". */
export function mergedPrNumbers(commitTitles: string[]): number[] {
  const out: number[] = []
  for (const t of commitTitles) {
    const m = t.match(/^Merge pull request #(\d+)/) ?? t.match(/\(#(\d+)\)\s*$/)
    if (m && !out.includes(Number(m[1]))) out.push(Number(m[1]))
  }
  return out
}

export interface Ticket {
  key: string
  summary: string
  url: string
}

export function prTitle(plan: PrPlan, text: string, keys: string[]): string {
  const k = keys.length ? ` (${keys.join(', ')})` : ''
  // Jira summaries and old PR titles carry their own tags ([CTALK], [Develop]…): the rules' prefix replaces them.
  const body = text.replace(/^(\[[^\]]+\]\s*)+/, '').replace(/\s*\((?:[A-Z][A-Z0-9]+-\d+(?:,\s*)?)+\)\s*$/, '').trim()
  return [plan.prefix, body].filter(Boolean).join(' ') + (plan.kind === 'env' ? '' : k)
}

export function prBody(o: {
  plan: PrPlan
  tickets: Ticket[]
  /** Commit subjects, oldest first, merges left out. */
  changes: string[]
  size: PrSize | null
  /** PRs a promotion carries, with their titles. */
  carried: { number: number; title: string; url: string }[]
  uiTouched: boolean
  oldPr: string
}): string {
  const out: string[] = []
  const ticketLine = (t: Ticket) => `- [${t.key}](${t.url})${t.summary ? ` — ${t.summary}` : ''}`

  if (o.plan.kind === 'env') {
    out.push('## Danh sách task')
    out.push(...(o.tickets.length ? o.tickets.map(ticketLine) : ['- <!-- chưa nhận ra mã task trong các commit — điền tay -->']))
    if (o.carried.length) {
      out.push('', '## PR được đưa lên')
      out.push(...o.carried.map((p) => `- [#${p.number}](${p.url}) ${p.title}`))
    }
    return out.join('\n')
  }

  out.push('## Jira')
  out.push(...(o.tickets.length ? o.tickets.map(ticketLine) : ['- <!-- link task Jira -->']))
  if (o.plan.kind === 'resolve') {
    out.push('', '## PR cũ', `- ${o.oldPr || '<!-- link PR cũ bị conflict -->'}`)
    out.push('', '## File bị conflict và cách xử lý', '- <!-- file — cách sửa -->')
  }
  out.push('', '## Thay đổi')
  if (o.size?.level === 'Lớn' && o.tickets.length > 1) out.push('<!-- PR lớn: chia thay đổi theo từng task -->')
  out.push(...(o.changes.length ? o.changes.map((c) => `- ${c}`) : ['- <!-- nội dung thay đổi -->']))
  if (o.plan.kind === 'hotfix') {
    out.push('', '## Nguyên nhân lỗi', '<!-- -->', '', '## Phạm vi ảnh hưởng', '<!-- -->', '', '## Cách rollback', '<!-- -->')
  }
  out.push('', '## Cách kiểm tra', '- [ ] <!-- bước kiểm tra -->')
  if (o.uiTouched) out.push('', '## Ảnh chụp', '<!-- ảnh trước / sau nếu có thay đổi UI -->')
  if (o.size?.level === 'Quá lớn') out.push('', '## Lý do PR lớn', '<!-- đã được Tech Lead / Team Lead đồng ý vì… -->')
  return out.join('\n')
}
