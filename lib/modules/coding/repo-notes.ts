import 'server-only'

import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'

import { withAccount } from '../code-review/accounts'
import { checkClaude } from '../code-review/claude'
import { getRepo, getReviewConfig, isQuotaError, markAccountExhausted, runAccount } from '../code-review/config'
import { listRemoteBranches } from '../code-review/git'
import { pidAlive } from '../code-review/proc'
import { getCodingConfig } from './config'
import { ensureDetachedWorktree, gitSays, removeWorktreeDir } from './git'
import { AGENT_FLAGS, INVESTIGATE_ALLOWED_TOOLS, INVESTIGATE_DISALLOWED_TOOLS, agentEnv } from './guard'
import { slugify } from './model'
import { stagePick } from './stages'

/**
 * What each repo is like inside — architecture, where things go, how to build
 * and test, what to avoid — written once, kept in coding-kit/repos/<repo>.md
 * (shared with the team through git), and read by every agent before it
 * touches that repo. The first draft comes from a read-only agent; the user
 * edits and saves it.
 */

const KIT = path.join(process.cwd(), 'coding-kit')
const JOBS = path.join(process.cwd(), 'data', 'coding', 'repo-notes')
const SUPERVISOR = path.join(process.cwd(), 'lib/modules/code-review/supervise.mjs')

export const notesFile = (repoName: string) => path.join(KIT, 'repos', `${slugify(repoName, 40) || 'repo'}.md`)

const SCHEMA = {
  type: 'object',
  properties: { notes: { type: 'string', description: 'Toàn bộ ghi chú kiến trúc (markdown tiếng Việt).' } },
  required: ['notes'],
  additionalProperties: false,
} as const

interface Job {
  pid: number
  logPath: string
  worktree: string
  startedAt: number
}

const jobPath = (repoId: string) => path.join(JOBS, `${repoId}.job.json`)
const draftPath = (repoId: string) => path.join(JOBS, `${repoId}.draft.md`)
const errorPath = (repoId: string) => path.join(JOBS, `${repoId}.error.txt`)

async function readJob(repoId: string): Promise<Job | null> {
  try {
    return JSON.parse(await fs.readFile(jobPath(repoId), 'utf8')) as Job
  } catch {
    return null
  }
}

export interface NotesState {
  file: string
  current: string
  draft: string
  running: boolean
  startedAt: number
  error: string
}

/** The notes as saved, the draft waiting for review, and the draft job — finished jobs are collected here. */
export async function notesState(repoId: string): Promise<NotesState | null> {
  const repo = getRepo(repoId)
  if (!repo) return null
  const file = notesFile(repo.name)
  let job = await readJob(repoId)
  if (job && !pidAlive(job.pid)) {
    await collect(repoId, job)
    job = null
  }
  return {
    file,
    current: await fs.readFile(file, 'utf8').catch(() => ''),
    draft: await fs.readFile(draftPath(repoId), 'utf8').catch(() => ''),
    running: Boolean(job),
    startedAt: job?.startedAt ?? 0,
    error: await fs.readFile(errorPath(repoId), 'utf8').catch(() => ''),
  }
}

async function collect(repoId: string, job: Job) {
  const raw = await fs.readFile(job.logPath, 'utf8').catch(() => '')
  // --output-format json: the last JSON object in the log is the result.
  const start = raw.lastIndexOf('{"type":"result"')
  let res: { is_error?: boolean; result?: string; structured_output?: { notes?: string } } | null = null
  try {
    res = JSON.parse(start >= 0 ? raw.slice(start) : raw)
  } catch {}
  const notes = res?.structured_output?.notes?.trim()
  if (notes && !res?.is_error) {
    await fs.writeFile(draftPath(repoId), `${notes}\n`)
    await fs.rm(errorPath(repoId), { force: true })
  } else {
    const why = String(res?.result ?? raw.slice(-600) ?? 'agent dừng mà không trả kết quả.')
    if (isQuotaError(why)) markAccountExhausted(getReviewConfig().claudeAccount)
    await fs.writeFile(errorPath(repoId), why.slice(0, 600))
  }
  await fs.rm(jobPath(repoId), { force: true })
  const repo = getRepo(repoId)
  if (repo && job.worktree) await removeWorktreeDir(repo.localPath, job.worktree).catch(() => {})
}

/** A read-only agent drafts the notes from the repo's latest integration branch. */
export async function startNotes(repoId: string): Promise<{ ok: boolean; message: string }> {
  const repo = getRepo(repoId)
  if (!repo) return { ok: false, message: 'Không thấy repo.' }
  const job = await readJob(repoId)
  if (job && pidAlive(job.pid)) return { ok: false, message: 'Agent đang viết rồi.' }
  const claude = await checkClaude()
  if (!claude.ok) return { ok: false, message: claude.problem }
  const cfg = getCodingConfig()
  const review = getReviewConfig()
  try {
    const branches = await listRemoteBranches(repo.localPath)
    const base = ['ctalk/develop', 'develop', 'master', 'main'].find((b) => branches.includes(b))
    if (!base) return { ok: false, message: 'Repo không có nhánh ctalk/develop / develop / master trên origin.' }
    const worktree = await ensureDetachedWorktree(repo.localPath, cfg.worktreeRoot, `notes_${repo.id}`, base)
    const current = await fs.readFile(notesFile(repo.name), 'utf8').catch(() => '')
    const prompt = [
      `# Ghi chú kiến trúc repo ${repo.name}`,
      '',
      `Bạn đang ở bản sao CHỈ ĐỌC của repo **${repo.name}** (nhánh \`${base}\`, mới nhất). Đọc code (cấu trúc thư mục, project / package, vài màn và module tiêu biểu, test) rồi viết ghi chú kiến trúc để các agent sau đọc TRƯỚC khi phân tích, viết TDD hay code trong repo này. Không sửa file nào. Mỗi lần gọi Bash một lệnh.`,
      '',
      'Viết ngắn gọn, cụ thể, có đường dẫn file / class ví dụ thật (tối đa khoảng 200 dòng), các mục:',
      '1. Tổng quan: app / thư viện gì, ngôn ngữ, UIKit hay SwiftUI hay lẫn, target / module chính.',
      '2. Kiến trúc: pattern (MVVM / MVC / VIPER / Coordinator / TCA…), luồng dữ liệu, DI, nơi chứa state.',
      '3. Cấu trúc thư mục: mỗi thư mục chính chứa gì; một tính năng mới thường thêm file ở đâu.',
      '4. Cách thêm một màn / tính năng: theo một màn có sẵn làm mẫu (nêu tên file), các bước.',
      '5. Data / network / SDK: gọi API hay SDK thế nào, model, persistence, cache.',
      '6. UI dùng chung: component, theme, màu, font, Localizable — dùng cái nào, ở đâu.',
      '7. Build & test: scheme, lệnh build / test, cách viết unit test (mock, helper có sẵn), snapshot nếu có.',
      '8. Quy ước: đặt tên, logging, xử lý lỗi, feature flag.',
      '9. Chỗ cũ / dễ sai / cần tránh: phần legacy, API sắp bỏ, chỗ hay gây bug.',
      current ? `\nĐã có bản ghi chú hiện tại (cập nhật trên đó, giữ phần còn đúng, sửa phần đã cũ):\n"""\n${current.slice(0, 20_000)}\n"""` : '',
      review.globalRules ? `\nQuy tắc review chung của team (để biết điều team quan tâm):\n${review.globalRules.slice(0, 3000)}` : '',
      repo.rules ? `\nQuy tắc review riêng của repo:\n${repo.rules.slice(0, 3000)}` : '',
      '\nTrả toàn bộ ghi chú trong `notes`.',
    ]
      .filter(Boolean)
      .join('\n')
    await fs.mkdir(JOBS, { recursive: true })
    const logPath = path.join(JOBS, `${repo.id}.log`)
    await fs.writeFile(logPath, '')
    await fs.rm(`${logPath}.status`, { force: true })
    await fs.rm(errorPath(repo.id), { force: true })
    const args = [
      '-p',
      prompt,
      '--output-format',
      'json',
      '--json-schema',
      JSON.stringify(SCHEMA),
      '--allowedTools',
      INVESTIGATE_ALLOWED_TOOLS.join(','),
      '--disallowedTools',
      INVESTIGATE_DISALLOWED_TOOLS.join(','),
      ...AGENT_FLAGS,
      // Reading a repo to note how it is built: read-heavy, settled conclusions — the scan stage's model.
      ...(() => {
        const p = stagePick(cfg.stageModels, 'scan')
        return ['--model', p.model, '--effort', p.effort]
      })(),
    ]
    const child = spawn(process.execPath, [SUPERVISOR, logPath, `${logPath}.status`, claude.bin, ...args], {
      cwd: worktree,
      detached: true,
      stdio: 'ignore',
      env: withAccount(agentEnv(process.env), runAccount()),
    })
    child.unref()
    await fs.writeFile(jobPath(repo.id), JSON.stringify({ pid: child.pid ?? 0, logPath, worktree, startedAt: Math.floor(Date.now() / 1000) } satisfies Job))
    return { ok: true, message: 'Agent đang đọc repo và viết bản nháp — vài phút.' }
  } catch (err) {
    return { ok: false, message: gitSays(err) }
  }
}

/** The user's reviewed text becomes the notes every agent reads; the draft is done with. */
export async function saveNotes(repoId: string, text: string): Promise<{ ok: boolean; message: string }> {
  const repo = getRepo(repoId)
  if (!repo) return { ok: false, message: 'Không thấy repo.' }
  const file = notesFile(repo.name)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, `${text.trim()}\n`)
  await fs.rm(draftPath(repoId), { force: true })
  return { ok: true, message: `Đã lưu ${path.relative(process.cwd(), file)} — nhớ commit để team cùng dùng.` }
}

export async function discardDraft(repoId: string) {
  await fs.rm(draftPath(repoId), { force: true })
}
