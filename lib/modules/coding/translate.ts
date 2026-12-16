import 'server-only'

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'

import { withAccount } from '@/lib/modules/code-review/accounts'
import { resolveClaudeBin } from '@/lib/modules/code-review/claude'
import { getReviewConfig } from '@/lib/modules/code-review/config'

/**
 * Vietnamese for text shown in the Coding module that comes in English from outside (Copilot / PR comments).
 * One Haiku call for the texts not seen yet; results kept on disk by content hash, so each text is paid once.
 */
const FILE = path.join(process.cwd(), 'data', 'translate-vi.json')
const key = (t: string) => createHash('sha1').update(t).digest('hex').slice(0, 16)

function readCache(): Record<string, string> {
  try {
    return existsSync(FILE) ? (JSON.parse(readFileSync(FILE, 'utf8')) as Record<string, string>) : {}
  } catch {
    return {}
  }
}

/** The cached Vietnamese of each text ('' = not translated yet). */
export function cachedVi(texts: string[]): string[] {
  const c = readCache()
  return texts.map((t) => c[key(t)] ?? '')
}

export async function translateVi(texts: string[]): Promise<string[]> {
  const cache = readCache()
  const todo = [...new Set(texts.filter((t) => t.trim() && !cache[key(t)]))]
  if (todo.length) {
    const { claudeBin, claudeAccount } = getReviewConfig()
    const bin = resolveClaudeBin(claudeBin)
    if (!bin) throw new Error('Không tìm thấy Claude Code CLI (Cấu hình Code review).')
    const prompt = [
      'Dịch từng mục JSON dưới đây sang tiếng Việt, tự nhiên, ngắn gọn, giữ nguyên tên code / file / hàm / thuật ngữ kỹ thuật quen dùng (trong `backtick` giữ nguyên), giữ markdown và khối code.',
      'Chỉ trả về một mảng JSON các chuỗi, cùng số mục và thứ tự, không thêm gì khác.',
      '',
      JSON.stringify(todo),
    ].join('\n')
    const { stdout } = await promisify(execFile)(bin, ['-p', prompt, '--model', 'claude-haiku-5-5', '--output-format', 'json', '--tools', ''], {
      timeout: 120_000,
      maxBuffer: 16 << 20,
      env: withAccount(process.env, claudeAccount),
    })
    const raw = String((JSON.parse(stdout) as { result?: string }).result ?? '')
    const arr = JSON.parse(raw.slice(raw.indexOf('['), raw.lastIndexOf(']') + 1)) as unknown[]
    if (!Array.isArray(arr) || arr.length !== todo.length) throw new Error('Bản dịch trả về không khớp số mục.')
    todo.forEach((t, i) => (cache[key(t)] = String(arr[i] ?? '').trim()))
    mkdirSync(path.dirname(FILE), { recursive: true })
    writeFileSync(FILE, JSON.stringify(cache))
  }
  return texts.map((t) => cache[key(t)] ?? '')
}
