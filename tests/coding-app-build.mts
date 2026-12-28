/**
 * The app's build runs again from scratch, once, when the SDK under it changed — and only then.
 *
 * Run: npx tsx --conditions=react-server tests/coding-app-build.mts
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildOnceMore } from '@/lib/modules/coding/ios-run'

const STALE = "error: file 'x.h' has been modified since the module file 'x.pcm' was built"
/** `say[n]`: what the n-th build prints when it fails; none = it passes. */
function build(say: string[]) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "app build's "))
  const derived = path.join(dir, 'derived')
  for (const d of ['Build/Intermediates.noindex', 'Build/Products', 'SourcePackages']) mkdirSync(path.join(derived, d), { recursive: true })
  const fake = path.join(dir, 'fake.sh')
  writeFileSync(fake, `echo x >> "$(dirname "$0")/n"; N=$(wc -l < "$(dirname "$0")/n" | tr -d ' ')\n${say.map((s, i) => `if [ "$N" = ${i + 1} ]; then echo ${JSON.stringify(s)} >&2; exit 65; fi`).join('\n')}\necho built\n`)
  const r = spawnSync('/bin/bash', ['-c', ['set -eo pipefail', ...buildOnceMore(`/bin/bash "${fake}"`, derived), 'echo next'].join('\n')], { encoding: 'utf8' })
  const out = { code: r.status, log: r.stdout, runs: readFileSync(path.join(dir, 'n'), 'utf8').length / 2, kept: existsSync(path.join(derived, 'Build', 'Products')), packages: existsSync(path.join(derived, 'SourcePackages')) }
  rmSync(dir, { recursive: true, force: true })
  return out
}

const ok = build([])
assert.deepEqual([ok.code, ok.runs, ok.kept], [0, 1, true])
assert.match(ok.log, /built\nnext/)
const stale = build([STALE])
assert.deepEqual([stale.code, stale.runs, stale.kept, stale.packages], [0, 2, false, true], 'cleaned, built again, packages kept')
assert.match(stale.log, /modified since[\s\S]*### SDK vừa đổi[\s\S]*built\nnext/, 'all of it in the log')
const code = build(["error: cannot find type 'X' in scope"])
assert.deepEqual([code.code, code.runs, code.kept, code.log.includes('next')], [1, 1, true, false], 'a real error is not built twice')
const twice = build([STALE, STALE])
assert.deepEqual([twice.code !== 0, twice.runs, twice.log.includes('next')], [true, 2, false], 'once more, not for ever')
console.log('coding app-build: ok')
