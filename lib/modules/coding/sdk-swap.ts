/*
 * An app worktree's files as they read whichever SDK package is in: embedding the local SDK build, or taking it out
 * to commit, is no change of the app's code, so the results of its tests stand. A new SDK version still counts
 * (`exactVersion` in project.yml). Pure.
 */

/** Written by xcodegen from project.yml and the files on disk, each counted on its own. */
const GENERATED = /\.xcodeproj\/project\.pbxproj$/
const RESOLVED = /(^|\/)Package\.resolved$/

/** Files the swap rewrites in a project of xcodegen. */
export const swapFile = (name: string) => name === 'project.yml' || GENERATED.test(name) || RESOLVED.test(name)

/** The file without what the swap does to it; null = generated, nothing of its own to compare. */
export function withoutSwap(name: string, text: string): string | null {
  if (GENERATED.test(name)) return null
  if (name === 'project.yml')
    return text
      .split('\n')
      .filter((l) => !/^\s*path:.*#\s*SDK-LOCAL\b/.test(l))
      .map((l) => l.replace(/^(\s*)#\s*SDK-LOCAL-ORIG\s/, '$1'))
      .join('\n')
  if (!RESOLVED.test(name)) return text
  try {
    const v = JSON.parse(text) as { originHash?: string; pins?: Array<{ identity?: string }> }
    delete v.originHash
    v.pins = v.pins?.filter((p) => !/matrix-rust-components-swift/i.test(p.identity ?? ''))
    return JSON.stringify(v)
  } catch {
    return text
  }
}
