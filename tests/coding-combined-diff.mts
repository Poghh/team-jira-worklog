/**
 * A merge's combined diff read as where each line of the result came from.
 *
 * Run: npx tsx tests/coding-combined-diff.mts
 */
import assert from 'node:assert/strict'

import { parseMergeDiff } from '@/lib/modules/coding/combined-diff'

const cc = [
  'diff --cc a.swift',
  'index 111,222..000',
  '--- a/a.swift',
  '+++ b/a.swift',
  '@@@ -10,4 -10,4 +10,5 @@@ final class Foo',
  '  same',
  ' +from work',
  '+ from env',
  '++written new',
  '- dropped work',
  ' -dropped env',
  '  tail',
  '',
].join('\n')
const d = parseMergeDiff(cc)
assert.equal(d.combined, true)
assert.equal(d.hunks.length, 1)
assert.equal(d.hunks[0].scope, 'final class Foo')
assert.equal(d.hunks[0].from, 10)
assert.equal(d.hunks[0].to, 14)
assert.deepEqual(d.hunks[0].lines.map((l) => l.kind), ['ctx', 'work', 'env', 'new', 'dropWork', 'dropEnv', 'ctx'])
assert.deepEqual(d.hunks[0].lines.map((l) => l.n), [10, 11, 12, 13, null, null, 14])
assert.equal(d.hunks[0].lines[1].text, 'from work')
assert.equal(d.counts.work, 1)
assert.equal(d.counts.ctx, 2, 'trailing newline is not a line')

const plain = parseMergeDiff(['diff --git a/x b/x', '@@ -1,2 +1,2 @@', ' a', '-b', '+c', ''].join('\n'))
assert.equal(plain.combined, false)
assert.deepEqual(plain.hunks[0].lines.map((l) => l.kind), ['ctx', 'dropBoth', 'new'])

assert.equal(parseMergeDiff('diff --cc img.png\nBinary files differ\n').binary, true)
console.log('coding combined diff: ok')

// Sorting both sides' keys together: lines moved, not written nor dropped; blank lines not counted.
import { resolveCounts } from '@/lib/modules/coding/combined-diff'
const sorted = parseMergeDiff(['diff --cc s', '@@@ -1,3 -1,3 +1,4 @@@', '- "b" = 1;', ' +"a" = 0;', '++"b" = 1;', '+ "c" = 2;', '++', '++ "new" = 9;', ''].join('\n'))
assert.deepEqual(resolveCounts(sorted), { work: 1, env: 1, written: 1, dropped: 0, moved: 1, followed: 0 }, 'moved line, one truly new, blank ignored')
console.log('coding combined diff counts: ok')

// A line the base had, removed by one side: the result following it is not a drop.
assert.deepEqual(resolveCounts(parseMergeDiff(['diff --cc k', '@@@ -1,2 -1,1 +1,1 @@@', '- old_key = 1;', '- added_by_work = 2;', '  same', ''].join('\n')), 'old_key = 1;\nsame\n'), { work: 0, env: 0, written: 0, dropped: 1, moved: 0, followed: 1 }, 'base line followed, added line dropped')
console.log('coding combined diff base: ok')
assert.equal(resolveCounts(parseMergeDiff(['diff --cc f', '@@@ -1,1 -1,1 +1,2 @@@', '++func setupWorkBadges() {', '++let brandNew = 1', ''].join('\n')), '', 'x\nfunc setupWorkBadges() {\n').written, 1, 'a line a side has elsewhere is copied, not written')
console.log('coding combined diff sides: ok')
