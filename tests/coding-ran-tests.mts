/**
 * When a case's result was last made: by a turn that ran tests, or — for a case whose command is no test (cargo
 * clippy) — by the turn that ran that very command, for this case only.
 *
 * Run: npx tsx tests/coding-ran-tests.mts
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { commandRanAt, lastTestedAt, ranCommand } from '@/lib/modules/coding/ran-tests'

const clippy = 'cargo clippy --manifest-path matrix-rust-sdk/Cargo.toml -p matrix-sdk-ffi --lib'
assert.ok(ranCommand([clippy], clippy))
assert.ok(ranCommand([`cd /w && ${clippy} 2>&1 | tail -20`], clippy))
assert.ok(!ranCommand(['cargo clippy -p matrix-sdk-ffi'], 'cargo clippy -p matrix-sdk'), 'another crate')
assert.ok(!ranCommand([`${clippy} --tests`], clippy), 'other arguments')
assert.ok(!ranCommand([clippy], ''))
assert.ok(ranCommand(['cargo a', 'cargo b'], 'cargo a && cargo b'))
assert.ok(!ranCommand(['cargo a'], 'cargo a && cargo b'))

const dir = mkdtempSync(path.join(os.tmpdir(), 'ran-'))
try {
  const turn = (id: number, command: string) => {
    const logPath = path.join(dir, `${id}.jsonl`)
    writeFileSync(logPath, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command } }] } }) + '\n')
    return { id, logPath, result: '{}', createdAt: id * 100, endedAt: id * 100 + 50 }
  }
  const turns = [turn(1, 'cargo test -p matrix-sdk'), turn(2, clippy), turn(3, 'git status')]
  assert.equal(await lastTestedAt(turns), 150, 'clippy does not refresh the tests')
  assert.equal(await commandRanAt(turns, clippy, 150), 250)
  assert.equal(await commandRanAt(turns, clippy, 250), 0, 'not run again since')
  assert.equal(await commandRanAt(turns, 'cargo clippy -p ruma', 150), 0)
  console.log('coding-ran-tests ok')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
