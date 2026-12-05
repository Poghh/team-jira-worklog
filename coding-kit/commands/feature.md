---
description: Nạp ngữ cảnh một feature (thư mục Google Drive dùng chung) trước khi làm tiếp
argument-hint: <đường dẫn thư mục feature>
---

Thư mục ngữ cảnh feature: $ARGUMENTS

Đọc theo thứ tự rồi tóm tắt ngắn cho tôi (đang ở đâu, ai đang làm gì, quyết định quan trọng, việc tiếp theo):
1. `_feature.md`
2. tất cả `status/*.md`
3. `decisions/*.md` (mới nhất trước; quyết định mới thay quyết định cũ)
4. `docs/spec.md`, `docs/tdd.md` nếu có
5. `tasks/*.md`, `memory/*.md`, 3 file mới nhất trong `journal/`

Khi làm việc trong phiên này, chỉ ghi vào thư mục đó những file của tôi theo quy ước trong `_feature.md` (journal/decisions/memory có tên tôi). Không sửa file của người khác.
