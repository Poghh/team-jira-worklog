import 'server-only'

import fs from 'node:fs/promises'
import path from 'node:path'

export interface XcodeApp {
  path: string
  version: string
}

/** The Xcode apps installed in /Applications (Xcode.app, Xcode26.1.app, Xcode_27.2.app…), with their versions. */
export async function listXcodes(): Promise<XcodeApp[]> {
  const names = await fs.readdir('/Applications').catch(() => [] as string[])
  const out: XcodeApp[] = []
  for (const n of names.filter((x) => /^Xcode.*\.app$/i.test(x))) {
    const app = path.join('/Applications', n)
    const plist = await fs.readFile(path.join(app, 'Contents', 'version.plist'), 'utf8').catch(() => '')
    const version = /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1] ?? ''
    if (version) out.push({ path: app, version })
  }
  return out.sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }))
}
