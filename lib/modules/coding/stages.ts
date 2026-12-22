/*
 * Which model / effort each kind of agent turn runs with. The strong model where a
 * mistake spreads (analysis, the documents customers and QC read, product code,
 * catching bugs); the cheaper one where the work is narrow or already settled
 * (a part to fix, a review, a wireframe, UI drawn from a chosen sketch).
 * Pure — the settings form shows the same table.
 */

export type Stage = 'chat' | 'analyze' | 'docWrite' | 'docEdit' | 'docReview' | 'sketch' | 'mockup' | 'code' | 'codeReview' | 'investigate' | 'scan' | 'plan' | 'lessons'

export const MODELS = [
  { id: 'claude-opus-5-6', label: 'Opus 5.6', price: '$4 / $20' },
  { id: 'claude-opus-5-5', label: 'Opus 5.5', price: '$4 / $20' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', price: '$2 / $10' },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5', price: '$0.1 / $0.5' },
] as const

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const

export interface StagePick {
  model: string
  effort: string
}

export const STAGES: Array<{ id: Stage; label: string; why: string } & StagePick> = [
  { id: 'analyze', label: 'Phân tích yêu cầu', model: 'claude-opus-5-6', effort: 'high', why: 'Gốc của cả chuỗi: hiểu sai ở đây thì mọi bước sau sai theo. Chạy ít lần.' },
  { id: 'docWrite', label: 'Viết mô tả chức năng / TDD (cả bản)', model: 'claude-opus-5-6', effort: 'high', why: 'Khách hàng và QC đọc; cần suy luận nghiệp vụ, đối chiếu code, đủ case. Chạy vài lần mỗi tài liệu.' },
  { id: 'docEdit', label: 'Sửa một phần tài liệu', model: 'claude-sonnet-5-5', effort: 'medium', why: 'Góp ý từng phần, sửa theo review, cập nhật theo thay đổi: phạm vi hẹp, đã rõ phải sửa gì.' },
  { id: 'docReview', label: 'Tự review tài liệu', model: 'claude-sonnet-5-5', effort: 'high', why: 'Chạy nhiều lần nhất; chủ yếu đọc và đối chiếu. Giữ effort high để soát kỹ.' },
  { id: 'sketch', label: 'Phác thảo bố cục (wireframe)', model: 'claude-sonnet-5-5', effort: 'medium', why: 'Hình nháp để trao đổi nhanh, vẽ lại được.' },
  { id: 'mockup', label: 'Code UI mockup', model: 'claude-sonnet-5-5', effort: 'high', why: 'Code UI theo phác thảo đã chốt + dựng ảnh HTML: việc đã rõ hướng, nhiều bước công cụ.' },
  { id: 'code', label: 'Code task (sản phẩm)', model: 'claude-opus-5-6', effort: 'high', why: 'Code thật vào sản phẩm: lỗi ở đây tốn nhất.' },
  { id: 'codeReview', label: 'Tự review code', model: 'claude-opus-5-6', effort: 'medium', why: 'Bắt bug cần model mạnh; effort vừa đủ vì diff đã khoanh vùng.' },
  { id: 'investigate', label: 'Điều tra lỗi', model: 'claude-opus-5-6', effort: 'high', why: 'Tìm nguyên nhân gốc cần suy luận sâu.' },
  { id: 'scan', label: 'Quét thay đổi / ảnh hưởng code mới', model: 'claude-sonnet-5-5', effort: 'high', why: 'Đọc diff, đối chiếu tài liệu: đọc nhiều, kết luận gọn.' },
  { id: 'plan', label: 'Chia task Jira', model: 'claude-sonnet-5-5', effort: 'medium', why: 'Dựa trên tài liệu đã duyệt, việc có khuôn.' },
  { id: 'chat', label: 'Trao đổi (chat chỉ đọc)', model: 'claude-sonnet-5-5', effort: 'medium', why: 'Hỏi đáp, giải thích, bàn hướng làm — đọc là chính, nhiều lượt. Câu khó thì bật «Hỏi kỹ» cho lượt đó.' },
  { id: 'lessons', label: 'Rút bài học', model: 'claude-haiku-5-5', effort: 'medium', why: 'Tóm tắt ngắn.' },
]

/** The model / effort a stage runs with: the user's choice, else the default above. */
export function stagePick(saved: Partial<Record<string, Partial<StagePick>>> | undefined, stage: Stage): StagePick {
  const d = STAGES.find((s) => s.id === stage)!
  const s = saved?.[stage]
  return { model: s?.model || d.model, effort: s?.effort || d.effort }
}

export const modelLabel = (id: string) => MODELS.find((m) => m.id === id)?.label ?? id
