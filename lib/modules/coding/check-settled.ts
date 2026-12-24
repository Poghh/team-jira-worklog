import { parseSectionMessage } from './sections'

/*
 * Whether an agent's check of a change ("Agent đã đối chiếu…" on the work page) still waits for the user. Pure.
 */

type Msg = { id: number; role: string; state: string; body: string }

/** Messages the app writes itself (its review-and-fix loop, a changed input, a retry…): not the user's word on the check. */
const APP_ASK = /^\[(Hoàn tác|Sửa theo review|Đầu vào đổi|Nhánh có code mới|Người dùng tự sửa|\[tự review\]|Gửi lại |Mockup chốt|Mockup khổ|Code review — vòng )/

/**
 * What the agent said when it checked a change (`reply`) is dealt with, so its line leaves the work page without a
 * click on «Đã xem»: when it edited a document, every part is approved; otherwise the agent answered a later ask of
 * the user on this task.
 */
export function checkSettled(msgs: Msg[], reply: Msg, o: { editedDoc: boolean; allApproved: boolean }): boolean {
  if (o.editedDoc) return o.allApproved
  const after = msgs.filter((m) => m.id > reply.id)
  const ask = after.findIndex((m) => {
    const text = (parseSectionMessage(m.body)?.text ?? m.body).trim()
    return m.role === 'user' && m.state === 'done' && Boolean(text) && !APP_ASK.test(text)
  })
  return ask >= 0 && after.slice(ask + 1).some((m) => m.role === 'agent' && m.state === 'done')
}
