/**
 * Indented blank lines after an agent turn: spaces the agent's Edit / Write dropped come back; spaces a formatter
 * added (swiftformat --indent-blank-lines) stay.
 *
 * Run: npx tsx --conditions=react-server tests/coding-blank-indent.mts
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { restoreBlankIndent } from '@/lib/modules/coding/blank-indent'

const dir = mkdtempSync(path.join(os.tmpdir(), 'blank-indent-'))
const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' }).toString()
let ok = 0
try {
  git('init', '-q', '-b', 'base')
  git('config', 'user.email', 't@t')
  git('config', 'user.name', 't')
  // a.swift: blank lines indented at the base (the agent strips them). b.swift: an empty one at the base (a formatter indents it).
  writeFileSync(path.join(dir, 'a.swift'), 'struct A {\n    let x = 1\n    \n    let y = 2\n}\n')
  writeFileSync(path.join(dir, 'b.swift'), 'struct B {\n    let x = 1\n\n    let y = 2\n}\n')
  git('add', '.')
  git('commit', '-qm', 'base')
  git('checkout', '-qb', 'task')
  writeFileSync(path.join(dir, 'a.swift'), 'struct A {\n    let x = 1\n\n    let y = 2\n}\n')
  writeFileSync(path.join(dir, 'b.swift'), 'struct B {\n    let x = 1\n    \n    let y = 2\n}\n')
  const fixed = await restoreBlankIndent(dir, 'base')
  assert.deepEqual(fixed, ['a.swift'])
  ok++
  assert.equal(readFileSync(path.join(dir, 'a.swift'), 'utf8'), 'struct A {\n    let x = 1\n    \n    let y = 2\n}\n', 'stripped spaces come back')
  ok++
  assert.equal(readFileSync(path.join(dir, 'b.swift'), 'utf8'), 'struct B {\n    let x = 1\n    \n    let y = 2\n}\n', 'added indent stays')
  ok++
} finally {
  rmSync(dir, { recursive: true, force: true })
}
console.log(`coding-blank-indent: ${ok} ok`)
