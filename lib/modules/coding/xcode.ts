import 'server-only'

import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

export interface XcodeApp {
  path: string
  version: string
}

const out = (cmd: string, args: string[]) =>
  run(cmd, args, { timeout: 8000 })
    .then((r) => r.stdout.trim())
    .catch(() => '')

/** An Xcode path as typed (the .app, its Contents/Developer, ~/…, a trailing slash) → the .app. */
export function xcodeAppOf(p: string): string {
  const s = p.trim().replace(/\/+$/, '').replace(/^~(?=\/)/, os.homedir())
  return s.replace(/\/Contents(\/Developer)?$/, '')
}

/** The Xcode version of an app ('' = not an Xcode). Reads the plist as text, else with plutil (binary plists). */
export async function xcodeVersion(app: string): Promise<string> {
  for (const f of ['version.plist', 'Info.plist']) {
    const file = path.join(app, 'Contents', f)
    const text = await fs.readFile(file, 'utf8').catch(() => '')
    const v = /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(text)?.[1]
    if (v) return v
    if (text) {
      const raw = await out('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', file])
      if (raw) return raw
    }
  }
  // No readable version but xcodebuild is there: an Xcode of unknown version.
  return (await fs.stat(path.join(app, 'Contents', 'Developer', 'usr', 'bin', 'xcodebuild')).catch(() => null)) ? '?' : ''
}

/**
 * The Xcode apps on this Mac, with their versions: /Applications and
 * ~/Applications (one folder deep too — e.g. /Applications/Xcodes/Xcode-26.1.app),
 * what Spotlight knows by bundle id, and the one xcode-select points to.
 */
export async function listXcodes(): Promise<XcodeApp[]> {
  const found = new Set<string>()
  for (const root of ['/Applications', path.join(os.homedir(), 'Applications')]) {
    for (const n of await fs.readdir(root).catch(() => [] as string[])) {
      const p = path.join(root, n)
      if (/^Xcode.*\.app$/i.test(n)) found.add(p)
      else if (!n.endsWith('.app') && /xcode/i.test(n)) for (const m of await fs.readdir(p).catch(() => [] as string[])) if (/^Xcode.*\.app$/i.test(m)) found.add(path.join(p, m))
    }
  }
  for (const p of (await out('mdfind', ["kMDItemCFBundleIdentifier == 'com.apple.dt.Xcode'"])).split('\n')) if (p.endsWith('.app')) found.add(p)
  const selected = await out('xcode-select', ['-p'])
  if (selected.includes('.app/')) found.add(xcodeAppOf(selected))
  const list: XcodeApp[] = []
  for (const p of found) {
    const version = await xcodeVersion(p)
    if (version) list.push({ path: p, version })
  }
  return list.sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }))
}
