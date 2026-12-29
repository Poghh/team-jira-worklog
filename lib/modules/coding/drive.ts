import 'server-only'

import fs from 'node:fs/promises'
import path from 'node:path'

import { docHash } from './doc-storage'
import { FOLDER_DIRS, REF_FILE, REF_IMAGE_EXT, type TaskState, taskStateLabel, docImages, featureTemplate, folderIssue, isRefTextCopy } from './model'

/**
 * The feature's shared folder (Google Drive for desktop). The app writes only
 * what this machine's member owns: the folder skeleton when it creates the
 * feature, and `status/<member>.md`. Reading never changes anything.
 */

export async function folderExists(dir: string): Promise<boolean> {
  try {
    return (await fs.stat(dir)).isDirectory()
  } catch {
    return false
  }
}

/** A new feature's folder: the sub-folders and `_feature.md`; an existing `_feature.md` is never overwritten. */
export async function createFeatureFolder(dir: string, input: Parameters<typeof featureTemplate>[0]) {
  await fs.mkdir(dir, { recursive: true })
  for (const d of FOLDER_DIRS) await fs.mkdir(path.join(dir, d), { recursive: true })
  const file = path.join(dir, '_feature.md')
  try {
    await fs.writeFile(file, featureTemplate(input), { flag: 'wx' })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
  }
}

export interface FolderFile {
  rel: string
  size: number
  mtime: number
  issue: string
}

/** Every file in the folder (two levels), with what breaks the naming rules. */
export async function listFolder(dir: string): Promise<FolderFile[]> {
  const out: FolderFile[] = []
  const walk = async (sub: string, depth: number) => {
    let entries: import('node:fs').Dirent[]
    try {
      entries = await fs.readdir(path.join(dir, sub), { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue
      const rel = sub ? `${sub}/${e.name}` : e.name
      if (e.isDirectory()) {
        if (depth < 2) await walk(rel, depth + 1)
        continue
      }
      const st = await fs.stat(path.join(dir, rel)).catch(() => null)
      if (!st) continue
      out.push({ rel, size: st.size, mtime: Math.floor(st.mtimeMs / 1000), issue: folderIssue(rel) })
    }
  }
  await walk('', 0)
  return out.sort((a, b) => a.rel.localeCompare(b.rel))
}

/** The newest change in the folder — a few seconds ago means Drive may still be syncing. */
export function lastChange(files: FolderFile[]): number {
  return files.reduce((m, f) => Math.max(m, f.mtime), 0)
}

export async function readText(dir: string, rel: string, max = 4000): Promise<string> {
  const full = path.join(dir, rel)
  if (!full.startsWith(dir)) return ''
  const text = await fs.readFile(full, 'utf8').catch(() => '')
  return text.length > max ? `${text.slice(0, max)}\n…` : text
}

/** The member's own status file, rewritten from the tasks this machine runs. */
export async function writeStatus(
  dir: string,
  member: string,
  feature: string,
  tasks: Array<{ jiraKey: string; title: string; branch: string; state: TaskState; mode?: string; uiMockup?: boolean; summary: string }>,
) {
  if (!member || !(await folderExists(dir))) return
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ')
  const body = [
    '---',
    `owner: ${member}`,
    'type: status',
    `feature: ${feature}`,
    `updated: ${stamp}`,
    '---',
    '',
    `# ${member} đang làm`,
    '',
    ...tasks.map((t) => `- **${t.jiraKey}** ${t.title} — ${taskStateLabel(t.state, t.mode, t.uiMockup)} · nhánh \`${t.branch}\`${t.summary ? `\n  ${t.summary.replace(/\s+/g, ' ').slice(0, 300)}` : ''}`),
    '',
  ].join('\n')
  await fs.mkdir(path.join(dir, 'status'), { recursive: true })
  await fs.writeFile(path.join(dir, 'status', `${member}.md`), body)
}

/** Documents the user gave this work: Confluence pages saved and notes in docs/refs/. */
export async function countRefs(dir: string): Promise<number> {
  if (!dir) return 0
  try {
    // Documents, not images; an office file's text copy is the same document.
    return (await fs.readdir(path.join(dir, 'docs', 'refs'))).filter((n) => REF_FILE.test(n) && !REF_IMAGE_EXT.some((e) => n.toLowerCase().endsWith(`.${e}`)) && !isRefTextCopy(n)).length
  } catch {
    return 0
  }
}

/**
 * A document's fingerprint: its text plus the images it embeds (size and
 * time), so a re-taken screenshot counts as a change to review and publish.
 */
export async function docFingerprint(folder: string, text: string): Promise<string> {
  const parts = [text]
  for (const im of docImages(text)) {
    const st = await fs.stat(path.join(folder, 'docs', im.rel)).catch(() => null)
    parts.push(`${im.rel}:${st ? `${st.size}:${Math.floor(st.mtimeMs)}` : 'missing'}`)
  }
  return docHash(parts.join('\n'))
}
