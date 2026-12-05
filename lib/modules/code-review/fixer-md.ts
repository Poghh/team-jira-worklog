/**
 * Self review, in files: the open findings go out as markdown for the agent
 * fixing the code, each with a reply frame; the agent fills the frames and the
 * file comes back. Pure — the client previews with the same parser the server
 * trusts.
 *
 *   ### F-1234 · [Quan trọng] `Foo.swift:42` — title
 *   …finding…
 *   > Trạng thái: không sửa
 *   > Commit: 3f2a91c
 *   > Giải thích: …
 *
 * A finding is matched by its `F-<id>` heading only; the rest of the heading is
 * for people. The frame starts at the first quoted line that names a field.
 */

import { type FindingView, type Severity, SEVERITY_LABEL, STANCE_LABEL, type Stance, where } from './model'

export type FixerStatus = 'fixed' | 'partly' | 'wontfix' | 'question'

export const FIXER_STATUS_LABEL: Record<FixerStatus, string> = {
  fixed: 'Đã sửa',
  partly: 'Sửa một phần',
  wontfix: 'Không sửa',
  question: 'Cần hỏi',
}

const STATUS_WORDS: Array<[RegExp, FixerStatus]> = [
  [/^(sửa một phần|sua mot phan|partly fixed|partially fixed|partly|partial)$/, 'partly'],
  [/^(đã sửa|da sua|fixed|done)$/, 'fixed'],
  [/^(không sửa|khong sua|won'?t fix|wont fix|not fixed|no fix)$/, 'wontfix'],
  [/^(cần hỏi|can hoi|question|need clarification)$/, 'question'],
]

export function fixerStatus(raw: string): FixerStatus | null {
  const v = raw.trim().toLowerCase().replace(/[.*_`]/g, '').replace(/\s+/g, ' ')
  for (const [re, s] of STATUS_WORDS) if (re.test(v)) return s
  return null
}

export interface FixerEntry {
  id: number
  /** null = written but not one of the four. */
  status: FixerStatus | null
  rawStatus: string
  commits: string[]
  note: string
}

export interface FixerReply {
  /** The round the file was made for (marker in the file), if it says. */
  round: number | null
  general: string
  /** Only the frames that were filled in. */
  entries: FixerEntry[]
  /** `F-…` headings seen more than once. */
  duplicates: number[]
}

const FIELD = /^(trạng thái|trang thai|status|commits?|giải thích|giai thich|explanation|note|notes|ghi chú)\s*:\s*(.*)$/i
const HEADING = /^#{2,4}\s*F-(\d+)\b/
const GENERAL = /^#{1,3}\s*(ghi chú chung|general notes?)\s*$/i
const stripComments = (s: string) => s.replace(/<!--[\s\S]*?-->/g, '')

export function parseFixerMd(md: string): FixerReply {
  const text = stripComments(md.replace(/\r\n?/g, '\n').replace(/^﻿/, ''))
  const roundMark = /fixer-md\s+v1\s*·\s*round\s+(\d+)/.exec(md)
  const lines = text.split('\n')
  const entries = new Map<number, FixerEntry>()
  const duplicates = new Set<number>()
  const general: string[] = []

  let mode: 'none' | 'general' | 'finding' = 'none'
  let cur: { id: number; fields: Record<'status' | 'commit' | 'note', string[]>; last: 'status' | 'commit' | 'note' | null } | null = null

  const flush = () => {
    if (!cur) return
    const status = cur.fields.status.join(' ').trim()
    const commits = cur.fields.commit
      .join(' ')
      .split(/[\s,;]+/)
      .map((c) => c.replace(/[`()]/g, '').trim())
      .filter(Boolean)
    const note = cur.fields.note.join('\n').trim()
    if (status || commits.length || note) {
      if (entries.has(cur.id)) duplicates.add(cur.id)
      entries.set(cur.id, { id: cur.id, status: status ? fixerStatus(status) : null, rawStatus: status, commits, note })
    }
    cur = null
  }

  for (const line of lines) {
    const h = HEADING.exec(line)
    if (h) {
      flush()
      mode = 'finding'
      cur = { id: Number(h[1]), fields: { status: [], commit: [], note: [] }, last: null }
      continue
    }
    if (GENERAL.test(line.trim())) {
      flush()
      mode = 'general'
      continue
    }
    if (mode === 'general') {
      if (line.trim() !== '---') general.push(line.replace(/^>\s?/, ''))
      continue
    }
    if (mode !== 'finding' || !cur) continue
    const q = /^\s*>\s?(.*)$/.exec(line)
    if (!q) {
      // Agents forget the `>` on later lines of an explanation: keep them.
      if (cur.last === 'note') cur.fields.note.push(line)
      continue
    }
    const body = q[1]
    const f = FIELD.exec(body.trim())
    if (f) {
      const key = /^(trạng thái|trang thai|status)$/i.test(f[1]) ? 'status' : /^commits?$/i.test(f[1]) ? 'commit' : 'note'
      cur.fields[key] = f[2].trim() ? [f[2].trim()] : []
      cur.last = key
    } else if (cur.last) {
      cur.fields[cur.last === 'status' ? 'note' : cur.last].push(body)
    }
  }
  flush()

  return {
    round: roundMark ? Number(roundMark[1]) : null,
    general: general.join('\n').trim(),
    entries: [...entries.values()],
    duplicates: [...duplicates],
  }
}

const FILE_LINE = /[\w./-]+\.\w+:\d+/

/** What is wrong with one reply, and what is only worth a look. */
export function checkFixerEntry(e: FixerEntry, finding: Pick<FindingView, 'status'> | undefined): { errors: string[]; warnings: string[] } {
  const errors: string[] = []
  const warnings: string[] = []
  if (!finding) errors.push(`F-${e.id} không có trong vòng review này`)
  else if (finding.status === 'dismissed' || finding.status === 'fixed') warnings.push('finding này đã đóng ở vòng này')
  if (!e.status) errors.push(e.rawStatus ? `trạng thái "${e.rawStatus}" không hợp lệ` : 'thiếu trạng thái')
  const badCommit = e.commits.find((c) => !/^[0-9a-f]{7,40}$/i.test(c))
  if (badCommit) errors.push(`commit "${badCommit}" không phải mã commit`)
  if (e.status === 'fixed' && !e.commits.length) errors.push('"đã sửa" cần mã commit')
  if (e.status === 'partly') {
    if (!e.commits.length) errors.push('"sửa một phần" cần mã commit')
    if (!e.note) errors.push('"sửa một phần" cần giải thích phần chưa sửa')
  }
  if (e.status === 'wontfix') {
    if (!e.note) errors.push('"không sửa" cần giải thích')
    else if (!FILE_LINE.test(e.note)) warnings.push('chưa có dẫn chứng file:dòng')
  }
  if (e.status === 'question' && !e.note) errors.push('"cần hỏi" cần ghi câu hỏi')
  return { errors, warnings }
}

/** One finding's reply as its thread shows it. */
export function fixerTurnText(e: FixerEntry): string {
  return [
    `${FIXER_STATUS_LABEL[e.status ?? 'question']}${e.commits.length ? ` · commit ${e.commits.join(', ')}` : ''}`,
    e.note,
  ]
    .filter(Boolean)
    .join('\n')
}

export interface ThreadTurn {
  role: 'user' | 'assistant'
  body: string
  stance: Stance | ''
}

const indent = (s: string, pad: string) =>
  s
    .trim()
    .split('\n')
    .map((l) => (l.trim() ? pad + l : ''))
    .join('\n')

/**
 * The file for the agent fixing the code: every still-open finding with what
 * was said about it so far, and an empty frame to answer in.
 */
export function fixerMarkdown(input: {
  roundId: number
  round: number
  title: string
  head: string
  base: string
  findings: FindingView[]
  threads: Map<number, ThreadTurn[]>
}): string {
  const open = input.findings.filter((f) => f.status !== 'dismissed' && f.status !== 'fixed')
  const out: string[] = [
    `# Review cần phản hồi — ${input.title}`,
    `<!-- fixer-md v1 · round ${input.roundId} — giữ nguyên dòng này -->`,
    '',
    `Nhánh \`${input.head}\` → \`${input.base}\` · vòng review ${input.round} · ${open.length} finding còn mở`,
    '',
    '## Hướng dẫn cho agent sửa code',
    '',
    '1. Đọc từng finding bên dưới, kiểm tra lại code, rồi sửa và commit như bình thường.',
    '2. Sau mỗi finding, điền khung `>` ngay bên dưới nó:',
    '   - `Trạng thái:` đúng một trong: `đã sửa` · `sửa một phần` · `không sửa` · `cần hỏi`.',
    '   - `Commit:` mã commit đã sửa (nhiều mã cách nhau bằng dấu phẩy). Bắt buộc với `đã sửa` và `sửa một phần`.',
    '   - `Giải thích:` bắt buộc với `sửa một phần` (phần nào chưa sửa, vì sao), `không sửa` (vì sao finding không đúng / không cần, dẫn chứng `file:dòng`) và `cần hỏi` (câu hỏi). Viết được nhiều dòng, mỗi dòng bắt đầu bằng `>`.',
    '3. Không xoá hay sửa dòng `### F-…` và dòng `fixer-md` ở đầu file. Finding nào chưa xử lý thì để trống khung.',
    '4. Không đồng ý thì đừng sửa cho xong chuyện: chọn `không sửa` và đưa dẫn chứng từ code, phía review sẽ đọc lại code và trả lời.',
    '5. Xong thì trả lại nguyên file này.',
    '',
    '## Ghi chú chung',
    '',
    '> ',
    '',
    '---',
  ]
  for (const f of open) {
    const loc = where(f)
    out.push('', `### F-${f.id} · [${SEVERITY_LABEL[f.severity as Severity] ?? f.severity}]${loc ? ` \`${loc}\`` : ''} — ${f.title}`, '', f.body.trim())
    const turns = (input.threads.get(f.id) ?? []).filter((t) => t.body.trim())
    if (turns.length) {
      out.push('', 'Trao đổi trước:')
      for (const t of turns) {
        const who = t.role === 'user' ? 'Agent sửa code' : `Claude review${t.stance ? ` (${STANCE_LABEL[t.stance]})` : ''}`
        out.push(`- **${who}:**`, indent(t.body, '  '))
      }
    }
    out.push('', '> Trạng thái: ', '> Commit: ', '> Giải thích: ')
  }
  return out.join('\n') + '\n'
}
