/* What one TDD's agent may ask the other repo's TDD by itself, and when the question goes to the user instead. Pure. */

export const PEER_ASK = '[Hỏi từ TDD '
export const PEER_REPLY = '[Trả lời từ TDD '

/** Times two TDDs may ask each other, counting both ways, before the user has to step in. */
export const PEER_ROUNDS = 2

type Msg = { id: number; role: string; body: string }

/** Questions passed between the two tasks since the user last wrote to either. `fromApp`: a message the app wrote, not the user. */
export function peerRounds(a: { id: number; msgs: Msg[] }, b: { id: number; msgs: Msg[] }, fromApp: (body: string) => boolean): number {
  const since = Math.max(0, ...[...a.msgs, ...b.msgs].filter((m) => m.role === 'user' && m.body.trim() && !fromApp(m.body.trim())).map((m) => m.id))
  const asked = (msgs: Msg[], from: number) => msgs.filter((m) => m.id > since && m.role === 'user' && m.body.startsWith(PEER_ASK) && m.body.split('\n')[0]!.endsWith(`#${from}]`)).length
  return asked(a.msgs, b.id) + asked(b.msgs, a.id)
}

/** Why the question is not passed on ('' = it is). A turn there costs tokens and can change that document. */
export function peerRefusal(to: { state: string; published: boolean }, rounds: number): string {
  if (to.state === 'new') return 'TDD bên đó chưa bắt đầu, bấm Bắt đầu ở task đó trước'
  if (to.published) return 'TDD bên đó đã đăng Confluence, app không tự sửa'
  if (rounds >= PEER_ROUNDS) return `hai agent đã hỏi nhau ${rounds} lượt mà chưa xong, cần bạn quyết`
  return ''
}
