import 'server-only'

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

/*
 * «Nhúng SDK local»: point an app worktree (xcodegen project) at the local
 * build of an SDK task — the Swift package in <sdk worktree>/matrix-rust-sdk —
 * instead of the released package, so the app code and the SDK change are
 * built and tested together before either merges. The original lines stay in
 * project.yml as comments marked SDK-LOCAL; the app refuses a commit while
 * they are there and «Bỏ SDK local» puts everything back (project.yml,
 * xcodegen, the Package.resolved files it touched).
 */

const run = promisify(execFile)
export const EMBED_MARK = 'SDK-LOCAL'

export interface EmbedState {
  /** The app has an xcodegen project with a Rust SDK package to swap. */
  supported: boolean
  /** Package name in project.yml (MatrixRustSDK…). */
  pkg: string
  embedded: boolean
  /** The local path in use when embedded. */
  path: string
}

/** The package entry of the Rust SDK (its url names the Swift components repo) in project.yml. */
function sdkPackage(yml: string): { name: string; start: number; end: number } | null {
  const lines = yml.split('\n')
  const top = lines.findIndex((l) => /^packages:\s*$/.test(l))
  if (top < 0) return null
  for (let i = top + 1; i < lines.length && !/^\S/.test(lines[i]); i++) {
    const m = /^ {2}([\w.-]+):\s*$/.exec(lines[i])
    if (!m) continue
    let j = i + 1
    while (j < lines.length && (/^ {4,}\S/.test(lines[j]) || /^\s*$/.test(lines[j]))) j++
    const body = lines.slice(i + 1, j).join('\n')
    if (/rust-components-swift|matrix-rust-sdk|SDK-LOCAL/i.test(body)) return { name: m[1], start: i, end: j }
  }
  return null
}

export async function embedState(appWorktree: string): Promise<EmbedState> {
  const yml = await fs.readFile(path.join(appWorktree, 'project.yml'), 'utf8').catch(() => '')
  const pkg = yml ? sdkPackage(yml) : null
  if (!pkg) return { supported: false, pkg: '', embedded: false, path: '' }
  const body = yml.split('\n').slice(pkg.start + 1, pkg.end).join('\n')
  const p = new RegExp(`^\\s*path:\\s*(\\S+)\\s*#\\s*${EMBED_MARK}`, 'm').exec(body)
  return { supported: true, pkg: pkg.name, embedded: !!p, path: p?.[1] ?? '' }
}

/**
 * The changes left once the local SDK's own edits are set aside (project.yml's package lines, the regenerated project,
 * the pins): those are never committed. A project.yml with any other edit counts whole.
 */
export async function besidesEmbed<T extends { path: string }>(appWorktree: string, files: T[]): Promise<T[]> {
  if (!files.length || !(await embedState(appWorktree)).embedded) return files
  const diff = await run('git', ['-C', appWorktree, 'diff', 'HEAD', '-U0', '--', 'project.yml'])
    .then((r) => r.stdout)
    .catch(() => null)
  const edits = diff?.split('\n').filter((l) => /^[+-](?![+-]{2} )/.test(l))
  if (!edits || edits.some((l) => !/^[+-]\s*(#.*|(url|path|exactVersion|version|from|branch|revision):.*)?$/.test(l))) return files
  return files.filter((f) => f.path !== 'project.yml' && !f.path.startsWith('ElementX.xcodeproj/') && !RESOLVED.includes(f.path))
}

const RESOLVED = ['Package.resolved', 'ElementX.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved']

async function dirtyFiles(worktree: string, files: string[]): Promise<string[]> {
  const out = await run('git', ['-C', worktree, 'status', '--porcelain', '--', ...files])
    .then((r) => r.stdout)
    .catch(() => '')
  return out
    .split('\n')
    .filter(Boolean)
    .map((l) => l.slice(3).trim())
}

/** `xcodegen generate` in a worktree: '' when it went fine, else the first lines of the error. */
export async function xcodegen(worktree: string): Promise<string> {
  try {
    await run('xcodegen', ['generate', '--quiet'], { cwd: worktree, timeout: 180_000, maxBuffer: 16 << 20 })
    return ''
  } catch (err) {
    return err instanceof Error ? err.message.split('\n').slice(0, 3).join(' ') : String(err)
  } finally {
    // The regenerated project is the module's own edit, not an outside one.
    await import('./outside').then((m) => m.noteTree(worktree)).catch(() => {})
  }
}

/** Swaps the released SDK package for the local one; returns the Package.resolved files that were clean before (restored on unembed). */
export async function embedSdk(appWorktree: string, sdkPackageDir: string): Promise<{ ok: boolean; message: string; cleanResolved?: string[] }> {
  const file = path.join(appWorktree, 'project.yml')
  const yml = await fs.readFile(file, 'utf8').catch(() => '')
  const pkg = yml ? sdkPackage(yml) : null
  if (!pkg) return { ok: false, message: 'Worktree app không có project.yml với gói Rust SDK (xcodegen).' }
  if (!existsSync(path.join(sdkPackageDir, 'Package.swift'))) return { ok: false, message: 'Task SDK chưa có bản build local (Package.swift) — bấm «Build lại» ở tab Test & build SDK của task SDK trước.' }
  const state = await embedState(appWorktree)
  if (state.embedded && state.path === sdkPackageDir) return { ok: true, message: 'SDK local đã được nhúng.' }
  const cleanResolved = RESOLVED.filter((f) => existsSync(path.join(appWorktree, f)))
  const dirty = await dirtyFiles(appWorktree, cleanResolved)
  const lines = yml.split('\n')
  const body = lines.slice(pkg.start + 1, pkg.end)
  const indent = '    '
  const kept = body.filter((l) => l.trim() && !l.includes(EMBED_MARK))
  const next = [
    `${indent}path: ${sdkPackageDir} # ${EMBED_MARK} — app nhúng bản build của task SDK; «Bỏ SDK local» trước khi commit`,
    ...kept.map((l) => (l.trim().startsWith('#') ? l : `${indent}# ${EMBED_MARK}-ORIG ${l.trim()}`)),
  ]
  // Already embedded with another path: keep the original lines it saved.
  const orig = body.filter((l) => l.includes(`${EMBED_MARK}-ORIG`))
  const merged = orig.length ? [next[0], ...orig] : next
  lines.splice(pkg.start + 1, pkg.end - pkg.start - 1, ...merged)
  await fs.writeFile(file, lines.join('\n'))
  await import('./outside').then((m) => m.noteTree(appWorktree)).catch(() => {})
  const gen = await xcodegen(appWorktree)
  return {
    ok: true,
    message: gen ? `Đã sửa project.yml nhưng xcodegen lỗi: ${gen}` : `Đã nhúng SDK local (${sdkPackageDir}) và chạy xcodegen. Mở / build lại trong Xcode.`,
    cleanResolved: cleanResolved.filter((f) => !dirty.includes(f)),
  }
}

/** Puts the released package back. */
export async function unembedSdk(appWorktree: string, cleanResolved: string[] = []): Promise<{ ok: boolean; message: string }> {
  const file = path.join(appWorktree, 'project.yml')
  const yml = await fs.readFile(file, 'utf8').catch(() => '')
  const pkg = yml ? sdkPackage(yml) : null
  if (!pkg) return { ok: false, message: 'Không thấy gói Rust SDK trong project.yml.' }
  const lines = yml.split('\n')
  const body = lines.slice(pkg.start + 1, pkg.end)
  if (!body.some((l) => l.includes(EMBED_MARK))) return { ok: true, message: 'Không có SDK local đang nhúng.' }
  const restored = body
    .filter((l) => !new RegExp(`path:.*#\\s*${EMBED_MARK}`).test(l))
    .map((l) => {
      const m = new RegExp(`^(\\s*)#\\s*${EMBED_MARK}-ORIG\\s(.*)$`).exec(l)
      return m ? `${m[1]}${m[2]}` : l
    })
  lines.splice(pkg.start + 1, pkg.end - pkg.start - 1, ...restored)
  await fs.writeFile(file, lines.join('\n'))
  await import('./outside').then((m) => m.noteTree(appWorktree)).catch(() => {})
  const gen = await xcodegen(appWorktree)
  // Resolved files that were clean before the swap go back to the committed version.
  const back = cleanResolved.filter((f) => existsSync(path.join(appWorktree, f)))
  if (back.length) await run('git', ['-C', appWorktree, 'checkout', '--', ...back]).catch(() => null)
  await import('./outside').then((m) => m.noteTree(appWorktree)).catch(() => {})
  return { ok: true, message: gen ? `Đã trả project.yml nhưng xcodegen lỗi: ${gen}` : 'Đã bỏ SDK local, trả gói SDK đã phát hành và chạy xcodegen.' }
}
