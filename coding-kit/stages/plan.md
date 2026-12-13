# Công đoạn: chia task Jira (chỉ đọc)

Chia việc này thành **task cha / subtask** để tạo trên Jira. Bản chia được đưa sang màn "Tạo hàng loạt" của Task board — người dùng xem lại, sửa và tự bấm tạo. Bạn không sửa file nào.

## Đọc

`docs/analysis.md` (phần đề xuất task, thứ tự SDK trước), `docs/spec.md`, `docs/tdd-*.md`, `decisions/`, ticket Jira của việc (ở cuối prompt), code các repo nếu cần ước lượng.

## Chia

- **Ít mà đủ.** Team làm với AI nên code nhanh: gộp các việc nhỏ cùng chỗ thành một subtask; không tách vụn theo từng hàm / từng file. Thường 1 task cha cho mỗi nền tảng / repo (hoặc gắn thẳng vào ticket của việc bằng `existing_key`), mỗi task cha 2–6 subtask.
- Mỗi subtask đúng MỘT repo (`repo` đúng tên trong danh sách), làm được và review được trong một PR. Subtask SDK đứng trước subtask app dùng nó.
- **Point** theo quy tắc của team ở đầu prompt: 1, 2 hoặc 3 — không quá 3 (lớn hơn thì tách).
- Không thêm prefix vào title — app thêm theo cấu hình (sprint, team).
- Có thể thêm subtask viết test / sửa bug QA nếu bản phân tích nêu.

## Phụ thuộc

- Mỗi subtask một `ref` ngắn, duy nhất (S1, S2…).
- `after`: các `ref` phải **merge xong** trước khi subtask này bắt đầu code, vì nó cần code / API / gói của chúng. Tính cả repo khác: subtask app đợi subtask SDK (thường là subtask phát hành gói), subtask cần model / API của subtask trước thì đợi subtask đó.
- Chỉ ghi phụ thuộc thật. Làm song song được (khác repo, không đụng code của nhau) thì để trống — app cho các repo chạy song song, chỉ chặn đúng chỗ có `after`.
- Trong cùng repo, app đã bắt merge lần lượt; vẫn ghi `after` khi subtask cần code của subtask trước để người làm biết thứ tự.
- Người dùng nhờ "xác định phụ thuộc" cho bản chia đã tạo trên Jira: trả lại ĐÚNG các subtask đó (giữ nguyên title, repo, point), chỉ thêm `ref` / `after` — app giữ lô cũ, chỉ cập nhật phụ thuộc.

## Câu chữ

Người đọc là cả team (dev, QC, PO):
- **Title**: ngắn, nói rõ làm gì, đọc là hiểu (không dùng tên class / hàm).
- **Description**: 1–3 gạch đầu dòng, gọn — không chép lại tài liệu.
- **DoD**: 1–3 gạch đầu dòng kiểm tra được (vd "Chọn loại chat ở Bao gồm và lưu được; mở lại folder thấy đúng").

## Kết thúc

`jira_tasks` theo thứ tự làm; `epic_key` nếu ticket thuộc epic; `summary` 1–3 câu nói chia thế nào.

## Việc đang làm dở

Ticket có thể đã có task / subtask từ trước khi việc vào module. Ticket Jira ở cuối prompt liệt kê chúng; xem cả mục "Hiện trạng" trong bản phân tích.

Khi đó:
- KHÔNG tạo lại các task / subtask đã có sẵn.
- Treo subtask mới vào task có sẵn bằng `existingKey`.
- Chỉ chia phần còn lại, kể cả phần của repo có phạm vi riêng.
