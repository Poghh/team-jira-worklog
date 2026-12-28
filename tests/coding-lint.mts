/**
 * The format check before a push: the Rust SDK's own when none is set (the nightly its xtask pins), and a check that
 * could not run told apart from files the task broke. No cargo here: a shell line stands in with cargo fmt's output.
 *
 * Run: npx tsx --conditions=react-server tests/coding-lint.mts
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { lintBlock, lintCheck, rustStyleChecks } from '@/lib/modules/coding/lint'

const root = mkdtempSync(path.join(os.tmpdir(), 'lint-'))
try {
  assert.deepEqual(rustStyleChecks(''), [])
  assert.deepEqual(rustStyleChecks(root), [], 'not the Rust SDK')
  for (const dir of ['matrix-rust-sdk', 'ruma']) {
    mkdirSync(path.join(root, dir, 'xtask/src'), { recursive: true })
    writeFileSync(path.join(root, dir, '.rustfmt.toml'), 'wrap_comments = true\n')
    writeFileSync(path.join(root, dir, 'xtask/src/main.rs'), 'const NIGHTLY: &str = "nightly-2026-07-18";\n')
  }
  // ruma's CI job checks no format: only matrix-rust-sdk.
  assert.deepEqual(rustStyleChecks(root), ['cd matrix-rust-sdk && rustup run nightly-2026-07-18 cargo fmt -- --check'])

  writeFileSync(path.join(root, 'out.txt'), `Diff in ${root}/matrix-rust-sdk/a.rs:41:\n-x\n+y\nDiff in ${root}/matrix-rust-sdk/a.rs:90:\n`)
  const bad = await lintCheck('none', root, '', ['cat out.txt; false # cargo fmt -- --check'])
  assert.equal(bad.ok, false)
  assert.deepEqual([bad.own, bad.broken, bad.fixable], [['matrix-rust-sdk/a.rs'], [], ['matrix-rust-sdk/a.rs']])
  assert.deepEqual(bad.fixes, ['cat out.txt; false # cargo fmt'])

  // The command itself fails: still blocks, but names no file and offers no fix.
  const broken = await lintCheck('none', root, '', ['echo "Failed to find targets" >&2; false # cargo fmt -- --check'])
  assert.equal(broken.ok, false)
  assert.deepEqual([broken.own, broken.fixes, broken.broken.length], [[], [], 1])
  assert.match(broken.text, /Failed to find targets/)
  assert.match(lintBlock(broken), /^không chạy được lệnh/)
  console.log('coding-lint ok')
} finally {
  rmSync(root, { recursive: true, force: true })
}
