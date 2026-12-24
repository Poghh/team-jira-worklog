/**
 * Conflict markers: what collides in a file (shown before a merge) and whether a file still holds a conflict.
 *
 * Run: npx tsx tests/coding-conflict-text.mts
 */
import assert from 'node:assert/strict'

import { hasMarkers, hunksOf } from '@/lib/modules/coding/conflict-text'

const text = ['a', 'b', '<<<<<<< ours', 'x', '=======', 'y', '>>>>>>> theirs', 'c', 'd', 'e', 'f', '<<<<<<< ours', '1', '||||||| base', '0', '=======', '2', '>>>>>>> theirs', 'g'].join('\n')

assert.equal(hasMarkers(text), true, 'markers found')
assert.equal(hasMarkers('a\n=======\nb'), false, 'a lone separator (markdown underline) is not a conflict')
assert.equal(hasMarkers('<<<<<<< x\nonly open'), false, 'unclosed marker is not a conflict')
assert.equal(hasMarkers('a\nb\n'), false, 'clean file')

const { hunks, total } = hunksOf(text, { context: 1 })
assert.equal(total, 2, 'two conflicts')
assert.equal(hunks[0].line, 3, 'first at line 3')
assert.deepEqual(hunks[0].lines, ['b', '<<<<<<< ours', 'x', '=======', 'y', '>>>>>>> theirs', 'c'], 'context around the first')
assert.equal(hunks[1].lines.includes('||||||| base'), true, 'diff3 base kept')

const capped = hunksOf(text, { context: 0, max: 1, maxLines: 3 })
assert.equal(capped.total, 2, 'total counts all')
assert.equal(capped.hunks.length, 1, 'max hunks')
assert.equal(capped.hunks[0].lines.length, 3, 'max lines')
assert.equal(capped.hunks[0].cut, 2, 'cut lines counted')

console.log('coding conflict text: ok')
