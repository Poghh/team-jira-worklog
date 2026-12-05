/**
 * The catalogue of optional modules.
 *
 * One manifest per module, and nothing here touches the database — so this file
 * is safe to import from client components (the Settings toggles and the nav
 * both read it directly). Adding a module is adding an entry plus its route
 * under `app/m/<id>/`; nav, Settings and the route guard all derive from here.
 */
export type ModuleId = 'progress' | 'ios-publish' | 'releases' | 'branches' | 'sdk-release' | 'code-review' | 'pr' | 'coding'

export interface ModuleManifest {
  id: ModuleId
  name: string
  /** Emoji shown in nav and the Settings list. */
  icon: string
  description: string
  nav: { href: string; label: string }
  /** 'ready' = built; 'wip' = registered but the route is still a placeholder. */
  status: 'ready' | 'wip'
  /** Names the SQLite tables the module owns, shown as a hint in Settings. */
  tables?: string[]
  /** Short note when the module needs configuration before it works. */
  configHint?: string
}

export const MODULES: ModuleManifest[] = [
  {
    id: 'progress',
    name: 'Feature report',
    icon: '📈',
    description:
      'Ghi tiến độ feature theo Document / Implement / Fix, xuất text đúng mẫu để gửi group.',
    nav: { href: '/m/progress', label: 'Feature report' },
    status: 'ready',
    tables: ['progress_reports', 'progress_items'],
  },
  {
    id: 'ios-publish',
    name: 'iOS publish',
    icon: '🍎',
    description:
      'Submit build đã upload lên TestFlight external testing qua App Store Connect API — khỏi vào TestFlight bấm tay.',
    nav: { href: '/m/ios-publish', label: 'iOS publish' },
    status: 'ready',
    tables: ['ios_publish_log'],
    configHint: 'cần issuer · key · .p8',
  },
  {
    id: 'sdk-release',
    name: 'Release SDK',
    icon: '📦',
    description:
      'Chạy lệnh release iOS SDK ngay trong app: gợi ý tên version từ nhánh và lịch sử release, fetch + chuyển nhánh + fast-forward main, rồi theo dõi log tới lúc xong. Trong lúc build có canh remote — ai đó release trước thì dừng sớm thay vì mất 40 phút; hỏng rồi thì chỉ ra từng bước dọn.',
    nav: { href: '/m/sdk-release', label: 'Release SDK' },
    status: 'ready',
    tables: ['sdk_release_run'],
    configHint: 'cần đường dẫn 2 repo · ~/.netrc',
  },
  {
    id: 'branches',
    name: 'Nhánh & ghi chú',
    icon: '⑂',
    description:
      'Nhánh của từng task đang ở đâu và có lưu ý gì — kanban theo vòng đời nhánh, ghi chú gắn thẳng vào issue Jira và hiện luôn trên task board. Cảnh báo khi nhánh đi trước mà ticket đứng yên.',
    nav: { href: '/m/branches', label: 'Nhánh & ghi chú' },
    status: 'ready',
    tables: ['task_notes'],
  },
  {
    id: 'pr',
    name: 'Git & PR',
    icon: '⇄',
    description:
      'Làm việc với Git theo "Git & Task Management Rules": gợi ý tên nhánh từ ticket Jira (Claude gợi ý mô tả nhánh), gợi ý tiêu đề, label, mô tả PR và commit khi squash, rồi checklist soát PR — tên nhánh, sync master, phiên bản SDK, conflict, CI, cách merge. Mục nào đọc được từ GitHub thì app tự kiểm, còn lại người dùng tick. App không tạo hay sửa PR.',
    nav: { href: '/m/pr', label: 'Git & PR' },
    status: 'ready',
    tables: ['pr_checks'],
    configHint: 'dùng GitHub token của module Nhánh',
  },
  {
    id: 'releases',
    name: 'Releases',
    icon: '🚀',
    description:
      'Task của nhiều team đang ở môi trường nào — bảng Kanban theo môi trường, nhập tay.',
    nav: { href: '/m/releases', label: 'Releases' },
    status: 'ready',
    tables: ['release_tasks'],
  },
  {
    id: 'code-review',
    name: 'Code review',
    icon: '🔍',
    description:
      'Nhờ Claude Code trên máy review PR GitHub và tài liệu PDF: chạy nhiều PR song song, mỗi PR một worktree riêng; member sửa xong thì "Review tiếp" để biết điểm nào đã sửa. Comment viết sẵn tiếng Việt, bấm Copy là dán vào PR.',
    nav: { href: '/m/code-review', label: 'Code review' },
    status: 'ready',
    tables: ['review_items', 'review_rounds', 'review_findings'],
    configHint: 'cần Claude Code CLI đã đăng nhập · clone repo',
  },
  {
    id: 'coding',
    name: 'Coding',
    icon: '🛠',
    description:
      'Agent Claude Code làm task của một feature trong worktree riêng: đọc ngữ cảnh dùng chung (thư mục Google Drive), viết test trước, code, chạy xcodebuild test; bạn trao đổi với agent khi cần. Agent không tự commit hay push — bạn duyệt rồi app mới commit (tên bạn, không co-author) và push.',
    nav: { href: '/m/coding', label: 'Coding' },
    status: 'ready',
    tables: ['coding_features', 'coding_tasks', 'coding_messages'],
    configHint: 'cần Code review đã có repo · thư mục Google Drive',
  },
]

export function getModule(id: string): ModuleManifest | undefined {
  return MODULES.find((m) => m.id === id)
}
