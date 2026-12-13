/*
 * What may go into a commit the app makes for an agent's work.
 * - Every task: file names and test names in English (no accented / non-ASCII names).
 * - A UI-mockup task: the UI code only — never its images (`.mockups/`), nor the
 *   tests that shoot them; tests of the feature belong to implementing / testing.
 */

/** Images and HTML the mockup agent made for the documents: kept out of the repo. */
export const isMockupArtifact = (p: string) => p === '.mockups' || p.startsWith('.mockups/')

/** A test file (Swift test targets / *Tests.swift, Rust tests/). */
export const isTestFile = (p: string) => /(^|\/)[^/]*Tests?\//.test(p) || /Tests?\.swift$/.test(p) || /(^|\/)tests\//.test(p) || /_test\.rs$/.test(p)

/** Not plain English: accented / non-ASCII letters in a path. */
export const nonAsciiName = (p: string) => /[^\x20-\x7E]/.test(p)

/** Test functions added with a non-English (non-ASCII) name: `func test…` / `fn …` lines of the diff. */
export function nonAsciiTests(diff: string): string[] {
  return diff
    .split('\n')
    .filter((l) => l.startsWith('+') && /\b(func\s+test|fn\s+\w*test|#\[test\])/i.test(l) && /[^\x20-\x7E\t]/.test(l))
    .map((l) => l.slice(1).trim())
    .slice(0, 5)
}

/** Why these files cannot be committed for this task, or '' when they can. */
export function commitBlock(files: string[], uiMockup: boolean): string {
  const odd = files.filter(nonAsciiName)
  if (odd.length) return `Tên file phải bằng tiếng Anh (không dấu): ${odd.slice(0, 5).join(', ')}.`
  const art = files.filter(isMockupArtifact)
  if (art.length) return `Ảnh / HTML mockup (\`.mockups/\`) chỉ dùng cho tài liệu, không commit vào repo: ${art.slice(0, 5).join(', ')}.`
  if (!uiMockup) return ''
  const tests = files.filter(isTestFile)
  if (tests.length) return `Task mockup chỉ commit code UI — test chụp ảnh để lại trong worktree, test chức năng làm ở bước implement / testing: ${tests.slice(0, 5).join(', ')}.`
  return ''
}

/** The changes offered for commit, and the ones kept out (mockup images always; snapshot tests of a mockup task). */
export function splitCommittable<T extends { path: string }>(files: T[], uiMockup: boolean): { keep: T[]; held: T[] } {
  const out = (f: T) => isMockupArtifact(f.path) || (uiMockup && isTestFile(f.path))
  return { keep: files.filter((f) => !out(f)), held: files.filter(out) }
}

/**
 * The one commit a squash merge of a task's PR should leave, per the team's
 * commit rule (`type(scope): imperative English`, ≤ 72, `Ref:` line), built
 * from the branch's commits. A suggestion: the user edits it on GitHub.
 */
export function squashMessage(subjects: string[], opts: { uiMockup: boolean; jiraKey: string }): { title: string; body: string } | null {
  if (!subjects.length) return null
  const parsed = subjects.map((s) => /^(\w+)(?:\(([^)]*)\))?!?:\s*(.+)$/.exec(s)).map((m, i) => ({ type: m?.[1] ?? '', scope: m?.[2] ?? '', desc: m?.[3] ?? subjects[i] }))
  const type = parsed.some((p) => p.type === 'feat') ? 'feat' : parsed.find((p) => p.type)?.type || 'feat'
  const count = new Map<string, number>()
  for (const p of parsed) if (p.scope) count.set(p.scope, (count.get(p.scope) ?? 0) + 1)
  const scope = [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? ''
  const main = parsed.find((p) => p.type === type) ?? parsed[0]
  const desc = opts.uiMockup ? 'add UI mockup screens' : subjects.length === 1 ? main.desc : main.desc
  const title = `${type}${scope ? `(${scope})` : ''}: ${desc}`.replace(/\.$/, '').slice(0, 72)
  const lines = subjects.length > 1 ? subjects.map((s) => `- ${s}`) : []
  const ref = opts.jiraKey ? `Ref: ${opts.jiraKey}` : ''
  return { title, body: [lines.join('\n'), ref].filter(Boolean).join('\n\n') }
}
