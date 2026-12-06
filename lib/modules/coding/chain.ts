import 'server-only'

import fs from 'node:fs/promises'
import path from 'node:path'

import { getRepo } from '../code-review/config'
import { getCodingConfig, syncOf } from './config'
import { docHash, stripFrontMatter } from './doc-storage'
import { docFingerprint } from './drive'
import { contains, mergeBase } from './git'
import { type StepId, featureRepos, parsePublish } from './model'
import { docPath, talkToAgent } from './runner'
import { sectionState, splitSections } from './sections'
import { type TaskView, getFeature, getTaskRow, insertTask, listMessages, listTasks, patchTask, queuedMessages } from './store'
import { reviewsFor } from './team'

/**
 * The chain of a work: each step is made from the ones before it.
 *   analysis → functional description (per app) → TDD → Jira split → code tasks
 *   functional description → UI mockups
 *   master (or develop) synced into the work's branch → code tasks, impact scan
 * Each task keeps (column `basis`) the version of every input it was last made
 * from. When an input changes and has settled (approved / reviewed clean), the
 * tasks made from the older version are flagged, and asked to follow — or,
 * where only the user can act (a merged task, a branch to rebase), warned
 * until done. Nothing that changed upstream is silently left behind.
 */

type FeatureRow = NonNullable<ReturnType<typeof getFeature>>

interface Basis {
  /** input key → hash of the version this task was made from */
  src: Record<string, string>
  /** inputs sent to its agent and not answered yet */
  pending?: { at: number; what: string[] }
}

interface Input {
  key: string
  label: string
  hash: string
  /** approved / reviewed clean — only then does it go down the chain */
  settled: boolean
  /** where its earlier versions are (docs/history/<name>/) and the text now — to show what changed */
  history?: string
  text?: string
}

export interface ChainItem {
  taskId: number
  title: string
  step: StepId
  /** updating: sent to its agent · act: the user has to do something · wait: will be sent when the agent is free */
  kind: 'updating' | 'act' | 'wait'
  what: string
}

const parseBasis = (s: string): Basis => {
  try {
    const v = JSON.parse(s) as Basis
    return v && typeof v.src === 'object' ? v : { src: {} }
  } catch {
    return { src: {} }
  }
}

/** A document's text without its images (a mockup inserted into the description does not change what a mockup is made from). */
const withoutImages = (t: string) => t.replace(/^!\[[^\]]*\]\([^)]*\)\s*$/gm, '').replace(/\n{3,}/g, '\n\n')

async function inputsOf(f: FeatureRow, tasks: TaskView[]): Promise<Map<string, Input>> {
  const out = new Map<string, Input>()
  if (!f.folder) return out
  const raw = await fs.readFile(path.join(f.folder, 'docs', 'analysis.md'), 'utf8').catch(() => '')
  if (raw.trim()) {
    const text = stripFrontMatter(raw).trim()
    const reviews = await reviewsFor(f, 'analysis', 'analysis')
    const parts = splitSections(raw)
    out.set('analysis', { key: 'analysis', label: 'Bản phân tích', hash: docHash(text), settled: parts.length > 0 && parts.every((p) => sectionState(p, reviews[p.id]) === 'ok'), history: 'analysis', text })
  }
  const repos = new Map(featureRepos(f).map((r) => [r.repoId, getRepo(r.repoId)?.name ?? r.repoId]))
  for (const t of tasks.filter((x) => x.mode === 'doc')) {
    const file = docPath(f, t as never)
    const text = stripFrontMatter(await fs.readFile(file, 'utf8').catch(() => '')).trim()
    if (!text) continue
    const fp = await docFingerprint(f.folder, text)
    const idle = t.state !== 'running' && t.state !== 'reviewing' && !queuedMessages(t.id).length
    const settled = idle && (fp === t.publish?.reviewedHash || fp === t.publish?.hash)
    const kind = t.docKind === 'spec' ? 'spec' : 'tdd'
    const name = `${kind === 'spec' ? 'Mô tả chức năng' : 'TDD'} ${repos.get(t.repoId) ?? ''}`.trim()
    const history = path.basename(file, '.md')
    out.set(`${kind}:${t.repoId}`, { key: `${kind}:${t.repoId}`, label: name, hash: docHash(text), settled, history, text })
    if (kind === 'spec') out.set(`specui:${t.repoId}`, { key: `specui:${t.repoId}`, label: name, hash: docHash(withoutImages(text)), settled, history, text })
  }
  // New code from master (develop for iOS Classic) synced into the work's branch: the point where they last met.
  const cfg = getCodingConfig()
  for (const r of featureRepos(f)) {
    const repo = getRepo(r.repoId)
    if (!repo?.localPath) continue
    const from = syncOf(cfg, r.repoId).from
    const mb = await mergeBase(repo.localPath, `origin/${r.baseRef}`, `origin/${from}`)
    if (mb) out.set(`sync:${r.repoId}`, { key: `sync:${r.repoId}`, label: `Code mới từ ${from} vào nhánh ${r.baseRef} (${repos.get(r.repoId)})`, hash: mb, settled: true })
  }
  return out
}

/** The inputs a task is made from (only those that exist). */
function keysOf(t: TaskView, inputs: Map<string, Input>): string[] {
  const has = (k: string) => inputs.has(k)
  const r = t.repoId
  let keys: string[] = []
  if (t.mode === 'doc') keys = t.docKind === 'spec' ? ['analysis'] : ['analysis', `spec:${r}`]
  else if (t.mode === 'code' && t.uiMockup) keys = [`specui:${r}`]
  else if (t.mode === 'code') keys = [`spec:${r}`, `tdd:${r}`, `sync:${r}`]
  else if (t.mode === 'plan') keys = [...inputs.keys()].filter((k) => k.startsWith('spec:') || k.startsWith('tdd:'))
  // The analysis task stands for the work itself: new code synced from master is scanned for impact on it.
  else if (t.mode === 'analyze') keys = [...inputs.keys()].filter((k) => k.startsWith('sync:'))
  return keys.filter(has)
}

function stepOf(t: TaskView): StepId {
  if (t.mode === 'doc') return t.docKind === 'spec' ? 'spec' : 'tdd'
  if (t.mode === 'code' && t.uiMockup) return 'spec'
  if (t.mode === 'plan') return 'jira'
  if (t.mode === 'analyze') return 'analyze'
  return 'tasks'
}

/** The earlier version (by hash) in docs/history/<name>/, to show what changed. */
async function earlier(f: FeatureRow, input: Input, hash: string): Promise<string | null> {
  if (!input.history) return null
  const dir = path.join(f.folder, 'docs', 'history', input.history)
  const names = (await fs.readdir(dir).catch(() => [] as string[])).filter((n) => n.endsWith('.md')).sort().reverse().slice(0, 40)
  for (const n of names) {
    const t = stripFrontMatter(await fs.readFile(path.join(dir, n), 'utf8').catch(() => '')).trim()
    if (docHash(t) === hash || docHash(withoutImages(t)) === hash) return t
  }
  return null
}

/** Changed lines of two texts (unified, 1 line of context), capped. */
export function lineDiff(before: string, after: string, cap = 8000): string {
  const a = before.split('\n')
  const b = after.split('\n')
  const n = a.length
  const m = b.length
  if (n * m > 4_000_000) return ''
  const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  const rows: Array<[string, string]> = []
  let i = 0
  let j = 0
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      rows.push([' ', a[i]])
      i++
      j++
    } else if (j >= m || (i < n && dp[i + 1][j] >= dp[i][j + 1])) rows.push(['-', a[i++]])
    else rows.push(['+', b[j++]])
  }
  const keep = rows.map((r, x) => r[0] !== ' ' || rows[x - 1]?.[0] !== ' ' || rows[x + 1]?.[0] !== ' ')
  let out = ''
  let gap = false
  rows.forEach((r, x) => {
    if (!keep[x] || (r[0] === ' ' && !rows.slice(Math.max(0, x - 1), x + 2).some((y) => y[0] !== ' '))) {
      if (!gap) out += '…\n'
      gap = true
      return
    }
    gap = false
    out += `${r[0]} ${r[1]}\n`
  })
  return out.length > cap ? `${out.slice(0, cap)}\n… (còn nữa — đọc bản đầy đủ trong thư mục chung)` : out
}

async function changeText(f: FeatureRow, inputs: Map<string, Input>, keys: string[], basis: Basis): Promise<string> {
  const parts: string[] = []
  for (const k of keys) {
    const inp = inputs.get(k)!
    if (k.startsWith('sync:')) continue
    const old = basis.src[k] ? await earlier(f, inp, basis.src[k]) : null
    const d = old !== null && inp.text ? lineDiff(k.startsWith('specui:') ? withoutImages(old) : old, k.startsWith('specui:') ? withoutImages(inp.text) : inp.text) : ''
    parts.push(d ? `### ${inp.label} — chỗ đã đổi\n\`\`\`diff\n${d}\`\`\`` : `### ${inp.label} — đã đổi (không tìm được bản cũ để so: đọc lại bản hiện tại)`)
  }
  return parts.join('\n\n')
}

function messageFor(t: TaskView, labels: string, changes: string): string {
  const head = `[Đầu vào đổi] ${labels} đã đổi (đã duyệt / review sạch) sau lần bạn làm task này.`
  if (t.mode === 'doc')
    return `${head}\n\n${changes}\n\nĐối chiếu tài liệu của bạn với chỗ đã đổi: cập nhật mọi phần bị ảnh hưởng (viết theo trạng thái hiện tại, không ghi lịch sử thay đổi), giữ nguyên phần còn lại. Không ảnh hưởng gì thì nói rõ và giữ nguyên tài liệu.`
  if (t.uiMockup)
    return `${head}\n\n${changes}\n\nXem các màn mockup có bị ảnh hưởng không (bố cục, thành phần, trạng thái, chuỗi). Có thì sửa code UI và chụp lại đúng tên file cũ, cập nhật mockup_options. Không ảnh hưởng thì nói rõ, không chụp lại.`
  if (t.mode === 'plan')
    return `${head}\n\n${changes}\n\nXem việc chia task có cần thêm / sửa / bỏ task nào không. Chỉ đề xuất lại phần bị ảnh hưởng; không ảnh hưởng thì nói rõ.`
  return `${head}\n\n${changes}\n\nKiểm tra code của task này còn đúng tài liệu mới không. Cần sửa thì sửa + viết / chạy test như thường (người dùng duyệt commit). Không ảnh hưởng thì nói rõ, không đổi code.`
}

const SYNC_MSG = (label: string) =>
  `[Nhánh có code mới] ${label}, và nhánh của task này đã rebase / merge theo. Build + chạy test của task; đọc code mới đụng tới phần task (API, model, màn hình, logic dùng chung) để xem có gì cần sửa theo. Cần sửa thì sửa (người dùng duyệt commit); không thì nói rõ.`

/**
 * One pass over a work's chain. `act`: send what is to be sent and remember it
 * (the ticker); without it, only what to warn about (the page).
 */
export async function scanChain(f: FeatureRow, act: boolean): Promise<ChainItem[]> {
  const tasks = listTasks(f.id)
  const inputs = await inputsOf(f, tasks)
  const out: ChainItem[] = []
  for (const t of tasks) {
    const keys = keysOf(t, inputs)
    if (!keys.length) continue
    const row = getTaskRow(t.id)
    if (!row) continue
    const basis = parseBasis(row.basis)
    let dirty = false
    // Inputs this task has not been measured against yet: it was made from what is there now.
    for (const k of keys)
      if (!(k in basis.src)) {
        basis.src[k] = inputs.get(k)!.hash
        dirty = true
      }
    const busy = t.state === 'running' || t.state === 'reviewing' || queuedMessages(t.id).length > 0
    // A follow-up sent earlier: answered once the agent is idle again with a newer turn.
    if (basis.pending) {
      const answered = !busy && listMessages(t.id).some((m) => m.role === 'agent' && m.state === 'done' && m.createdAt >= basis.pending!.at)
      if (answered) {
        delete basis.pending
        dirty = true
      } else out.push({ taskId: t.id, title: t.title, step: stepOf(t), kind: 'updating', what: `đang cập nhật theo: ${basis.pending.what.join(', ')}` })
    }
    const changed = keys.filter((k) => inputs.get(k)!.settled && basis.src[k] !== inputs.get(k)!.hash)
    const unsettled = keys.filter((k) => !inputs.get(k)!.settled && basis.src[k] !== inputs.get(k)!.hash)
    if (unsettled.length && !changed.length && !basis.pending)
      out.push({ taskId: t.id, title: t.title, step: stepOf(t), kind: 'wait', what: `${unsettled.map((k) => inputs.get(k)!.label).join(', ')} đang đổi — chờ duyệt / review xong sẽ cập nhật task này` })
    if (changed.length) {
      const ran = listMessages(t.id).some((m) => m.role === 'agent' && m.state === 'done')
      const docKeys = changed.filter((k) => !k.startsWith('sync:'))
      const syncKeys = changed.filter((k) => k.startsWith('sync:'))
      const take = (ks: string[]) => {
        for (const k of ks) basis.src[k] = inputs.get(k)!.hash
        dirty = true
      }
      // Not made yet / still being written for the first time: it reads what is there now.
      if (!ran && t.mode !== 'analyze') take(changed)
      else if (t.mode === 'analyze') {
        // New master code in the work's branch: an impact scan per repo, once per sync.
        for (const k of syncKeys) {
          const repoId = k.slice('sync:'.length)
          const fr = featureRepos(f).find((r) => r.repoId === repoId)
          if (act && fr) {
            const id = insertTask({ featureId: f.id, jiraKey: f.jiraKey, title: `Ảnh hưởng code mới · ${getRepo(repoId)?.name ?? repoId}`, mode: 'impact', repoId, baseRef: fr.baseRef })
            await talkToAgent(id, '').catch(() => {})
          }
          out.push({ taskId: t.id, title: t.title, step: 'analyze', kind: 'updating', what: `${inputs.get(k)!.label} — quét ảnh hưởng tới việc này` })
        }
        if (act) take(syncKeys)
      } else if (t.state === 'merged') {
        // Merged code cannot follow by itself: the user decides (a new task) and marks it seen.
        const docs = docKeys.map((k) => inputs.get(k)!.label)
        if (docs.length) out.push({ taskId: t.id, title: t.title, step: stepOf(t), kind: 'act', what: `đã merge, nhưng ${docs.join(', ')} đổi sau đó — xem có cần task bổ sung không` })
        if (syncKeys.length) take(syncKeys)
      } else {
        // Code tasks: new master code has to be in the task branch (rebase / merge by the user) before the agent checks it.
        const repo = getRepo(t.repoId)
        const ready: string[] = []
        for (const k of syncKeys) {
          const inBranch = repo?.localPath && t.branch ? await contains(repo.localPath, t.branch, inputs.get(k)!.hash) : null
          if (inBranch) ready.push(k)
          else out.push({ taskId: t.id, title: t.title, step: stepOf(t), kind: 'act', what: `${inputs.get(k)!.label} — rebase / merge nhánh task theo rule rồi agent sẽ tự kiểm tra` })
        }
        const send = [...docKeys, ...ready]
        if (send.length) {
          const labels = send.map((k) => inputs.get(k)!.label)
          if (busy) out.push({ taskId: t.id, title: t.title, step: stepOf(t), kind: 'wait', what: `${labels.join(', ')} đã đổi — gửi agent khi nó rảnh` })
          else if (!t.worktree && t.mode === 'code') take(send)
          else {
            if (act) {
              const parts: string[] = []
              if (docKeys.length) parts.push(messageFor(t, docKeys.map((k) => inputs.get(k)!.label).join(', '), await changeText(f, inputs, docKeys, basis)))
              for (const k of ready) parts.push(SYNC_MSG(inputs.get(k)!.label))
              const r = await talkToAgent(t.id, parts.join('\n\n---\n\n')).catch(() => null)
              if (r?.ok) {
                take(send)
                basis.pending = { at: Math.floor(Date.now() / 1000) - 1, what: labels }
              }
            }
            out.push({ taskId: t.id, title: t.title, step: stepOf(t), kind: 'updating', what: `đang cập nhật theo: ${labels.join(', ')}` })
          }
        }
      }
    }
    if (dirty && act) patchTask(t.id, { basis: JSON.stringify(basis) })
  }
  return out
}

/** "Đã xem — không cần task bổ sung": a merged task takes the inputs as they are now. */
export async function acknowledgeChain(taskId: number): Promise<void> {
  const row = getTaskRow(taskId)
  const f = row ? getFeature(row.featureId) : undefined
  if (!row || !f) return
  const tasks = listTasks(f.id)
  const t = tasks.find((x) => x.id === taskId)
  if (!t) return
  const inputs = await inputsOf(f, tasks)
  const basis = parseBasis(row.basis)
  for (const k of keysOf(t, inputs)) basis.src[k] = inputs.get(k)!.hash
  patchTask(taskId, { basis: JSON.stringify(basis) })
}

const lastScan = new Map<number, number>()

/** The ticker: every work's chain, at most once a minute each. */
export async function tickChains(features: FeatureRow[]): Promise<void> {
  for (const f of features) {
    if (Date.now() - (lastScan.get(f.id) ?? 0) < 60_000) continue
    lastScan.set(f.id, Date.now())
    await scanChain(f, true).catch((err) => console.error('[coding] chain', f.id, err))
  }
}
