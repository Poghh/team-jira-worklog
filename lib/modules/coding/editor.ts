import 'server-only'

import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { getCodingConfig } from './config'

const run = promisify(execFile)
const exists = (p: string) =>
  fs
    .stat(p)
    .then(() => true)
    .catch(() => false)

/** A path as typed (~/…, a trailing slash) → absolute. */
const expand = (p: string) => p.trim().replace(/\/+$/, '').replace(/^~(?=\/)/, os.homedir())

const seen = ((globalThis as { __editorSeen?: { at: number; key: string; v: { app: string; name: string } | null } }).__editorSeen ??= { at: 0, key: '', v: null })

/**
 * The code editor to open worktrees with: the app set in Settings (VS Code, Cursor… any .app), else VS Code found on
 * this Mac (/Applications, ~/Applications, Spotlight by bundle id). null = none.
 */
export async function findEditor(): Promise<{ app: string; name: string } | null> {
  // Looked up again after 5 minutes or when Settings change it: a page load does not run Spotlight each time.
  const key = getCodingConfig().editorApp ?? ''
  if (seen.key === key && Date.now() - seen.at < 5 * 60_000) return seen.v
  const v = await lookEditor(key)
  Object.assign(seen, { at: Date.now(), key, v })
  return v
}

async function lookEditor(editorApp: string): Promise<{ app: string; name: string } | null> {
  const set = expand(editorApp)
  if (set) return (await exists(set)) ? { app: set, name: path.basename(set, '.app') } : null
  for (const p of ['/Applications/Visual Studio Code.app', path.join(os.homedir(), 'Applications', 'Visual Studio Code.app')]) if (await exists(p)) return { app: p, name: 'VS Code' }
  const found = await run('mdfind', ["kMDItemCFBundleIdentifier == 'com.microsoft.VSCode'"], { timeout: 5000 })
    .then((r) => r.stdout.split('\n').find((x) => x.endsWith('.app')) ?? '')
    .catch(() => '')
  return found ? { app: found, name: 'VS Code' } : null
}

/** What Xcode opens in a folder: its workspace, else its project (top level only); null = not an Xcode project. */
export async function xcodeTarget(dir: string): Promise<string | null> {
  const names = await fs.readdir(dir).catch(() => [] as string[])
  const pick = names.find((n) => n.endsWith('.xcworkspace')) ?? names.find((n) => n.endsWith('.xcodeproj'))
  if (pick) return path.join(dir, pick)
  // xcodegen projects before generation, Swift packages: Xcode opens the folder.
  return names.includes('project.yml') || names.includes('Package.swift') ? dir : null
}

/** The Xcode a repo builds with (Settings → per repo), when that app is on this Mac; else the default Xcode. */
export async function xcodeFor(repoId: string): Promise<string> {
  const app = expand(getCodingConfig().repoTests[repoId]?.xcode ?? '')
  return app && (await exists(app)) ? app : 'Xcode'
}
