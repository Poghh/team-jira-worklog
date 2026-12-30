/**
 * After a merge: which tests to run where two sides meet, and what a CI log says failed.
 *
 * Run: npx tsx --conditions=react-server tests/coding-resolve-tests.mts
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { ciExcerpt, ciStateOf } from '@/lib/modules/coding/ci-log'
import { sharedCrateTests } from '@/lib/modules/coding/resolve-tests'

const dir = mkdtempSync(path.join(os.tmpdir(), 'resolve-tests-'))
try {
  const put = (f: string, t: string) => (mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }), writeFileSync(path.join(dir, f), t))
  put('sdk/Cargo.toml', '[workspace]\nmembers = ["crates/*"]\n')
  put('sdk/crates/core/Cargo.toml', '[package]\nedition = "2024"\nname = "core-x"\n\n[features]\ntesting = []\n')
  put('sdk/crates/ffi/Cargo.toml', '[package]\nname = "ffi-x"\n')
  put('sdk/crates/ui/Cargo.toml', '[package]\nname = "ui-x"\n')
  // The two sides edit different files of one crate: git sees nothing, the crate's tests do.
  assert.deepEqual(sharedCrateTests(dir, ['sdk/crates/core/src/client/mod.rs', 'sdk/crates/ffi/src/lib.rs'], ['sdk/crates/core/src/task/tests.rs', 'sdk/crates/ffi/src/a.rs', 'sdk/crates/ui/src/a.rs']), [
    'cargo test --manifest-path sdk/Cargo.toml -p core-x -p ffi-x --features core-x/testing --no-fail-fast',
  ])
  assert.deepEqual(sharedCrateTests(dir, ['sdk/crates/ffi/src/lib.rs'], ['sdk/crates/ui/src/a.rs', 'README.md']), [], 'no crate in common')
} finally {
  rmSync(dir, { recursive: true, force: true })
}

const T = '2026-12-30T02:57:41.6965240Z '
const block = (n: number) => [`${T}\u001b[31;1mTRY ${n} FAIL\u001b[0m [ 0.1s] core tests::a`, `${T}thread 'tests::a' (${n}) panicked at src/tests.rs:9561:5:`, `${T}assertion \`left == right\` failed`, `${T}  left: 2`, `${T} right: 1`]
const log = [...Array.from({ length: 5000 }, (_, i) => `${T}   PASS [ 0.0${i}s] core tests::ok_${i}`), ...block(1), ...block(2), `${T}     Summary [ 80s] 1126/5083 tests run: 1125 passed, 1 failed`, `${T}##[error]Process completed with exit code 100.`].join('\n')
const x = ciExcerpt(log)
assert.match(x, /panicked at src\/tests\.rs:9561/)
assert.match(x, /left: 2/)
assert.match(x, /1125 passed, 1 failed/)
assert.equal(x.match(/panicked at/g)?.length, 1, 'a retried test told once')
assert.ok(x.length < 2000 && !x.includes('\u001b') && !x.includes(T.trim()), 'short, no colours, no times')
assert.ok(ciExcerpt('a\nb').includes('b'), 'nothing known: the end of the log')

const run = (id: number, status: string, conclusion: string | null) => ({ id, name: `j${id}`, status, conclusion, html_url: 'u' })
assert.equal(ciStateOf('s', []), null)
assert.equal(ciStateOf('s', [run(1, 'completed', 'success'), run(2, 'in_progress', null)])?.state, 'run')
assert.equal(ciStateOf('s', [run(1, 'completed', 'failure'), run(2, 'in_progress', null)])?.state, 'fail', 'told before the rest ends')
assert.equal(ciStateOf('s', [run(1, 'completed', 'success'), run(2, 'completed', 'skipped')])?.state, 'ok')
console.log('ok')
