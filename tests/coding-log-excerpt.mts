import assert from 'node:assert/strict'

import { accountsIn, excerptOf, logVerdict } from '../lib/modules/coding/log-excerpt'

const at = (s: number) => new Date(Date.UTC(2026, 11, 25, 10, 0, 0) + s * 1000).toISOString()
const lines: string[] = []
for (let i = 0; i < 3000; i++) lines.push(`${at(i / 10)}  WARN matrix_sdk_crypto::machine: Failed to decrypt event $abc${i} ${'x'.repeat(200)}`)
lines.push(`${at(301)}  INFO elementx: switched account`, `${at(302)} ERROR elementx: the one that matters`)
for (let i = 0; i < 400; i++) lines.push(`${at(303 + i)} DEBUG matrix_sdk: sync ${i} ${'y'.repeat(200)}`)
const out = excerptOf(lines.join('\n'))

assert.ok(out.length <= 48_000, `over the cap: ${out.length}`)
assert.match(out, /the one that matters/, 'an error after a flood of one warning is kept')
assert.match(out, /switched account/, "the app's own steps are kept")
assert.match(out, /sync 399 /, 'the end of the test is kept')
assert.match(out, /3000 lần: /, 'the repeated warning is counted')
assert.ok((out.match(/\$abc/g)?.length ?? 0) <= 9, 'and shown three times, with the lines next to them')

const marks = Array.from({ length: 5 }, (_, i) => `${at(i)}  INFO elementx: [DEBUG-TEMP] step ${i}`).join('\n')
assert.equal(excerptOf(marks).match(/DEBUG-TEMP/g)?.length, 5, 'temporary debug lines are never folded')
assert.equal(excerptOf(''), '')
assert.deepEqual(logVerdict('KẾT LUẬN: PASS — log khớp.\n\nchi tiết'), { verdict: 'pass', why: 'log khớp.' })
assert.deepEqual(logVerdict('**KẾT LUẬN: FAIL** — phòng không mở'), { verdict: 'fail', why: 'phòng không mở' })
assert.equal(logVerdict('KẾT LUẬN: CHƯA RÕ — thiếu log. Nếu đúng thì PASS'), null)
assert.equal(logVerdict('Đã sửa code.\nKẾT LUẬN: PASS'), null, 'only the first line is a verdict')
const acc = (what: string, id: string) => `${at(1)}  INFO elementx: Successfully ${what}: ${id}_https_3a_2f_2fhs_2f_DEV | AccountManagerProxy.swift:1`
assert.deepEqual(accountsIn([acc('switched to account', '_40an_2eb_3ahs_2eus'), acc('opened account client', '_40binh_3ahs_2eus'), acc('switched to account', '_40an_2eb_3ahs_2eus')].join('\n')), ['@an.b', '@binh'], 'last opened first, once each')
assert.deepEqual(accountsIn('nothing'), [])
console.log('coding log-excerpt: ok')
