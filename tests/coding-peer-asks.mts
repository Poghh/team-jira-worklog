/** Two TDD agents asking each other stop after a few rounds. Run: npx tsx tests/coding-peer-asks.mts */
import assert from 'node:assert/strict'

import { PEER_ASK, PEER_REPLY, PEER_ROUNDS, peerRefusal, peerRounds } from '../lib/modules/coding/peer-asks'

const u = (id: number, body: string) => ({ id, role: 'user', body })
const app = (b: string) => b.startsWith('[')
const rounds = (a: ReturnType<typeof u>[], b: ReturnType<typeof u>[]) => peerRounds({ id: 1, msgs: a }, { id: 2, msgs: b }, app)

// 1 asks 2, 2 answers and asks back: two rounds, whatever the words.
const one = [u(1, 'Viết TDD'), u(12, `${PEER_REPLY}SDK · #2] dùng API x`), u(13, `${PEER_ASK}SDK · #2]\nmàn nào gọi?`)]
const two = [u(2, 'Viết TDD'), u(10, `${PEER_ASK}iOS · #1]\nAPI nào?`)]
assert.equal(rounds(one, two), 2)
assert.equal(rounds(two, one), 0, 'only questions between these two tasks count')
assert.notEqual(peerRefusal({ state: 'ready', published: false }, PEER_ROUNDS), '')
// The user wrote to one of them: they may ask again.
assert.equal(rounds([...one, u(20, 'Chọn API x, hỏi tiếp đi')], two), 0)
assert.equal(peerRefusal({ state: 'ready', published: false }, 1), '')
assert.match(peerRefusal({ state: 'new', published: false }, 0), /chưa bắt đầu/)
assert.match(peerRefusal({ state: 'ready', published: true }, 0), /đã đăng/)
console.log('coding peer-asks: ok')
