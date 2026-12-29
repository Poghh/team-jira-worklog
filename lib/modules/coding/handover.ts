import 'server-only'

import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'

import { withAccount } from '../code-review/accounts'
import { checkClaude } from '../code-review/claude'
import { getRepo, runAccount } from '../code-review/config'
import { getCodingConfig, memberSlug } from './config'
import { changedFiles, commitsIn, mergeBase, refExists } from './git'
import { AGENT_FLAGS, INVESTIGATE_ALLOWED_TOOLS, INVESTIGATE_DISALLOWED_TOOLS, agentEnv } from './guard'
import { parseSteps, taskStateLabel } from './model'
import { stagePick } from './stages'
import { getFeature, listMessages, listTasks } from './store'

/** `claude -p` with stdin closed (it would wait on a piped one); stdout back, or the error it printed. */
function run(bin: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs)
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    child.on('error', reject)
    child.on('close', (code) => {
      clearTimeout(timer)
      if (out.trim()) resolve(out)
      else reject(new Error(err.trim() || `claude thoát với mã ${code}`))
    })
  })
}

const SCHEMA = {
  type: 'object',
  properties: {
    handover: { type: 'string', description: 'Bản bàn giao, markdown tiếng Việt.' },
  },
  required: ['handover'],
} as const

const clip = (t: string, n: number) => {
  const x = t.replace(/\s+/g, ' ').trim()
  return x.length > n ? `${x.slice(0, n)}…` : x
}

/**
 * What this member did on the work, from this machine's own records — every task with its state, branch and
 * result; the commits it has on origin and the files they touch (local refs, no GitHub call); documents put on
 * Confluence; the decisions this member wrote; the last turns of each task. The facts the handover is written from.
 */
async function facts(featureId: number): Promise<string> {
  const f = getFeature(featureId)
  if (!f) return ''
  const me = memberSlug(getCodingConfig().member)
  const out: string[] = [`# Việc ${f.jiraKey} · ${f.title}`, `Người rời: ${me}`]
  for (const t of listTasks(f.id).filter((x) => x.mode !== 'impact')) {
    const lines = [`## Task #${t.id} · ${t.jiraKey ? `${t.jiraKey} · ` : ''}${t.title}`, `- Loại: ${t.mode}${t.uiMockup ? ' (UI mockup)' : ''} · trạng thái: ${taskStateLabel(t.state, t.mode, t.uiMockup)}`]
    if (t.fromTeam) lines.push(`- Nhận làm tiếp từ ${t.fromTeam.split(':')[0]}${t.handedBack ? ' (đã trả lại)' : ''}`)
    if (t.keys.length > 1) lines.push(`- Subtask Jira: ${t.keys.join(', ')}`)
    if (t.branch) {
      lines.push(`- Nhánh: ${t.branch} (tách từ ${t.baseRef})`)
      const repo = getRepo(t.repoId)
      if (repo && (await refExists(repo.localPath, `refs/remotes/origin/${t.branch}`))) {
        const c = await commitsIn(repo.localPath, `origin/${t.baseRef}`, `origin/${t.branch}`, 15)
        if (c?.count) lines.push(`- ${c.count} commit trên origin so với ${t.baseRef}:`, ...c.subjects.map((s) => `  - ${s}`))
        const from = await mergeBase(repo.localPath, `origin/${t.baseRef}`, `origin/${t.branch}`)
        const files = from ? await changedFiles(repo.localPath, from, `origin/${t.branch}`).catch(() => [] as string[]) : []
        if (files.length) lines.push(`- File đã đổi (${files.length}): ${files.slice(0, 25).join(', ')}${files.length > 25 ? ', …' : ''}`)
      } else if (t.mode === 'code') lines.push('- Nhánh chưa có trên origin.')
    }
    if (t.publish?.url) lines.push(`- Đã đăng Confluence: ${t.publish.title || ''} bản ${t.publish.version} (${t.publish.url})`)
    if (t.result?.summary) lines.push(`- Kết quả gần nhất của agent: ${clip(t.result.summary, 800)}`)
    if (t.state === 'question' && t.result?.question) lines.push(`- Agent đang hỏi: ${clip(t.result.question, 500)}`)
    const talk = listMessages(t.id)
      .filter((m) => (m.role === 'user' || m.role === 'agent') && m.state === 'done' && (m.body || m.message))
      .slice(-6)
      .map((m) => `  - ${m.role === 'user' ? me : 'agent'}: ${clip(m.body || m.message, 400)}`)
    if (talk.length) lines.push('- Trao đổi gần nhất:', ...talk)
    out.push(lines.join('\n'))
  }
  // Decisions this member wrote in the shared folder (decisions/<time>-<member>-<slug>.md).
  const dir = path.join(f.folder, 'decisions')
  const mine = (await fs.readdir(dir).catch(() => [] as string[])).filter((n) => n.endsWith('.md') && n.includes(`-${me}-`)).sort().slice(-15)
  if (mine.length) {
    const items: string[] = []
    for (const n of mine) items.push(`- ${n}: ${clip(await fs.readFile(path.join(dir, n), 'utf8').catch(() => ''), 300)}`)
    out.push(`## Quyết định ${me} đã ghi\n${items.join('\n')}`)
  }
  const answers = parseSteps(f.steps).mateAnswers ?? []
  if (answers.length) out.push(`## Câu ${me} đã trả lời thay đồng đội\n${answers.map((a) => `- ${a.member} #${a.taskId}: ${clip(a.text, 300)}`).join('\n')}`)
  return out.join('\n\n')
}

const PROMPT = `Một thành viên vừa vào hỗ trợ việc dưới đây và nay rời đi. Viết bản BÀN GIAO cho người làm chính, để họ quay lại là biết ngay người này đã làm gì và phải làm tiếp gì.

Chỉ dựa trên dữ kiện bên dưới (có thể đọc thêm thư mục hiện tại — thư mục chung của việc — nếu cần kiểm chứng). Không bịa, không đoán việc không có trong dữ kiện.

Bố cục (markdown, tiếng Việt, ngắn gọn, câu đầu nêu thẳng ý):
1. **Đã làm** — theo từng task: làm gì, nhánh, số commit / PR / bản Confluence nếu có, trạng thái hiện tại.
2. **Còn dở** — task chưa xong, đang chờ gì (câu agent đang hỏi, chờ duyệt commit, chờ gói SDK…).
3. **Đã quyết** — các quyết định đã ghi, mỗi dòng một ý.
4. **Lưu ý khi làm tiếp** — điều người làm chính cần biết trước khi tiếp (nhánh cần rebase, thứ tự merge, chỗ dễ sai). Không có thì bỏ mục.

Không chép lại dữ kiện thô (danh sách file dài, log). Task không làm gì thì bỏ qua.`

/** The handover of this member's work on the feature, written by an agent from {@link facts}. Throws when it cannot. */
export async function writeHandover(featureId: number, extra: string): Promise<string> {
  const f = getFeature(featureId)
  if (!f) throw new Error('Không thấy việc.')
  const claude = await checkClaude()
  if (!claude.ok) throw new Error(claude.problem)
  const pick = stagePick(getCodingConfig().stageModels, 'chat')
  const prompt = [PROMPT, extra.trim() ? `Người rời ghi thêm (đưa vào đúng mục):\n${extra.trim()}` : '', `# Dữ kiện\n\n${await facts(featureId)}`].filter(Boolean).join('\n\n')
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
    '--model',
    pick.model,
    '--effort',
    pick.effort,
  ]
  const stdout = await run(claude.bin, args, f.folder, withAccount(agentEnv(process.env), runAccount()), 300_000)
  const res = JSON.parse(stdout) as { is_error?: boolean; result?: string; structured_output?: { handover?: string } }
  const text = res.structured_output?.handover?.trim()
  if (res.is_error || !text) throw new Error(res.result || 'Agent không trả bản bàn giao.')
  return text
}
