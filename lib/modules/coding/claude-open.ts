import 'server-only'

import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

import { findAccount } from '../code-review/accounts'
import { getRepo, runAccount } from '../code-review/config'
import { getCodingConfig } from './config'
import { parseAgentResult } from './model'
import { getFeature, getTaskRow, listMessages, taskLinks } from './store'

const run = promisify(execFile)

/**
 * Claude outside the module, on a task: the Claude Code CLI in Terminal (in the task's worktree, the work's docs
 * folder added, the task's context in its system prompt — and, when the module's agent has a session, a fork of
 * that session so it remembers the whole talk), or Claude desktop with the same context copied to paste.
 * Commits made there are found by outside.ts like any outside commit.
 */

/** Text that tells a Claude outside the module where it stands. Written to a file outside the repo. */
async function contextFile(taskId: number): Promise<{ file: string; text: string } | null> {
  const t = getTaskRow(taskId)
  const f = t ? getFeature(t.featureId) : undefined
  if (!t?.worktree || !f) return null
  const r = t.result ? parseAgentResult(JSON.parse(t.result)) : null
  const keys = [t.jiraKey, ...taskLinks(t.basis).extraKeys].filter(Boolean)
  const lastUser = listMessages(t.id)
    .filter((m) => m.role === 'user')
    .slice(-3)
    .map((m) => `- ${m.body.replace(/\s+/g, ' ').slice(0, 300)}`)
  const text = [
    `# Task ${keys.join(', ')} — ${t.title}`,
    '',
    'Bạn đang làm tiếp một task của module Coding (app jira-logwork) — người dùng mở bạn ngoài module, trên đúng worktree của task.',
    `- Việc (feature): ${f.jiraKey} ${f.title}`,
    `- Repo: ${getRepo(t.repoId)?.name ?? t.repoId} · nhánh \`${t.branch}\` (tách từ \`${t.baseRef}\`) · worktree \`${t.worktree}\``,
    `- Tài liệu của việc (phân tích, mô tả chức năng, TDD, docs/refs): thư mục \`${f.folder}\` (đã thêm cho bạn đọc).`,
    r?.summary ? `- Agent của module báo lần cuối: ${r.summary.replace(/\s+/g, ' ').slice(0, 1200)}` : '',
    lastUser.length ? ['- Người dùng nhắn agent gần đây:', ...lastUser].join('\n') : '',
    '',
    'Quy tắc khi sửa / commit ở đây:',
    '- Chỉ commit vào nhánh task này; không push --force, không đụng nhánh feature / master / develop.',
    '- Tên file, tên test bằng tiếng Anh; theo CLAUDE.md / AGENTS.md của repo.',
    '- Module tự phát hiện commit và file sửa ở đây (thay đổi ngoài module) và báo trên trang task; người dùng ghi nhận để agent của module đọc lại.',
  ]
    .filter((x) => x !== '')
    .join('\n')
  const dir = path.join(getCodingConfig().worktreeRoot, '.claude-context')
  await fs.mkdir(dir, { recursive: true })
  const file = path.join(dir, `task-${t.id}.md`)
  await fs.writeFile(file, text)
  return { file, text }
}

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

/** Claude Code CLI in a new Terminal window, in the task's worktree. `fork`: carry on from the module agent's session (a copy). */
export async function openClaudeTerminal(taskId: number, fork: boolean): Promise<{ ok: boolean; message: string }> {
  const t = getTaskRow(taskId)
  const f = t ? getFeature(t.featureId) : undefined
  if (!t?.worktree || !f) return { ok: false, message: 'Task chưa có worktree.' }
  if (t.state === 'running' || t.state === 'reviewing') return { ok: false, message: 'Agent của module đang chạy trên worktree này — chờ xong (hoặc Dừng) rồi mở Claude, tránh hai bên cùng sửa.' }
  const ctx = await contextFile(taskId)
  if (!ctx) return { ok: false, message: 'Không soạn được ngữ cảnh task.' }
  const resume = fork && t.sessionId ? ` --resume ${q(t.sessionId)} --fork-session` : ''
  // The agent's sessions live in its account's config folder (Code review → accounts): the same one to find them.
  const conf = findAccount(runAccount())?.configDir
  const cmd = `cd ${q(t.worktree)} && ${conf ? `CLAUDE_CONFIG_DIR=${q(conf)} ` : ''}claude --add-dir ${q(f.folder)}${resume} --append-system-prompt "$(cat ${q(ctx.file)})"`
  const script = `tell application "Terminal"\nactivate\ndo script "${cmd.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"\nend tell`
  await run('osascript', ['-e', script], { timeout: 15_000 })
  return { ok: true, message: resume ? 'Đã mở Claude trong Terminal, tiếp từ phiên của agent (bản sao — phiên của module không đổi).' : 'Đã mở Claude trong Terminal với ngữ cảnh task.' }
}

/** Claude desktop opened, the task's context (worktree path, docs, rules) copied to paste into a Claude Code session there. */
export async function openClaudeDesktop(taskId: number): Promise<{ ok: boolean; message: string }> {
  const ctx = await contextFile(taskId)
  const t = getTaskRow(taskId)
  if (!ctx || !t) return { ok: false, message: 'Task chưa có worktree.' }
  await new Promise<void>((resolve, reject) => {
    const p = execFile('pbcopy', [], (err) => (err ? reject(err) : resolve()))
    p.stdin?.end(`${ctx.text}\n\nLàm việc trong thư mục: ${t.worktree}\n`)
  })
  await run('open', ['-a', 'Claude'], { timeout: 15_000 })
  return { ok: true, message: `Đã mở Claude desktop và chép ngữ cảnh task vào clipboard — tạo phiên Claude Code chọn thư mục ${t.worktree}, rồi dán (⌘V).` }
}

/** Whether Claude desktop is on this Mac. */
export async function hasClaudeDesktop(): Promise<boolean> {
  for (const p of ['/Applications/Claude.app', path.join(process.env.HOME ?? '', 'Applications', 'Claude.app')])
    if (await fs.stat(p).then(
      () => true,
      () => false,
    ))
      return true
  return false
}
