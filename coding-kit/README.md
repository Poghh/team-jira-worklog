# coding-kit

Quy tắc và hướng dẫn dùng chung cho module **Coding** của jira-logwork — ai cài app cũng có, sửa qua PR như code.

- `team/` — quy tắc của team (Git & PR, quy ước code, thuật ngữ). Agent đọc trước khi làm bất kỳ task nào.
- `stages/` — hướng dẫn cho agent ở từng công đoạn (`code.md`: code một task).
- `commands/feature.md` — lệnh `/feature` cho Claude Code trong terminal: nạp ngữ cảnh một feature khi không dùng app.

Ngữ cảnh **riêng của từng feature** (trạng thái, quyết định, nhật ký, đặc tả, TDD) không nằm ở đây mà ở thư mục Google Drive của feature đó, chia sẻ cho các member làm cùng. Quy ước đặt tên trong thư mục feature: xem `_feature.md` do app tạo.

## Dùng ngữ cảnh feature khi chỉ có terminal

1. Mở thư mục Drive của feature trên máy (Google Drive for desktop, đã "Add shortcut to Drive").
2. Chép `commands/feature.md` vào `~/.claude/commands/feature.md`.
3. Trong repo code: `/feature <đường dẫn thư mục feature>`.
