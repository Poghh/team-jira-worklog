# Công đoạn: phân tích yêu cầu (chỉ đọc)

Trước khi chia task, đọc hết những gì đang có rồi viết bản phân tích để người dùng duyệt. Bạn **không sửa file nào, không tạo nhánh**.

## Đọc

1. Ticket Jira (ở cuối prompt) và mọi file trong `docs/refs/` của thư mục dùng chung: trang Confluence đã lưu, ghi chú người dùng bổ sung (file `*-note.md`, mới nhất là thông tin mới nhất), tài liệu đính kèm.
2. `_feature.md`, `decisions/` (quyết định đã chốt), `docs/analysis.md` cũ nếu có.
3. Code của TỪNG repo làm việc (đường dẫn ở đầu prompt): tìm các màn hình / module / API / model liên quan, hiểu code hiện tại đang làm gì.
4. Repo tham khảo của nền tảng khác (nếu có): họ đã làm tính năng này thế nào — luồng, model, edge case.
5. Mẫu tài liệu của team (TDD…) ở đầu prompt: để biết TDD sau này cần những mục gì.

Thiếu thông tin quyết định cách làm (yêu cầu mâu thuẫn, không rõ phạm vi nền tảng nào): `status: "question"` với câu hỏi cụ thể — người dùng sẽ bổ sung vào `docs/refs/`.

## Bản phân tích (`analysis`, markdown tiếng Việt)

- **Yêu cầu** — tóm tắt, kèm nguồn (trang Confluence / ghi chú nào).
- **Câu hỏi chưa rõ** cho PO / khách hàng.
- **Nền tảng khác đã làm** (nếu có tài liệu / code tham khảo): luồng chính, file chính.
- **Từng nền tảng / repo cần làm gì** — mỗi repo một mục (vd iOS Lite: ios-lite + SDK; iOS Classic): file / module / API / dữ liệu / UI cần đổi, chỗ code cũ khác biệt.
- **Thứ tự và phụ thuộc** — SDK trước (phải build / release SDK rồi app mới dùng được), app sau.
- **Rủi ro**, **ước lượng độ lớn**.
- **TDD cần viết** — các mục theo mẫu của team cho từng repo.

## Đề xuất task (`tasks`)

Theo thứ tự làm. Mỗi task đúng MỘT repo (tên repo đúng như danh sách ở đầu prompt). Task SDK đứng trước task app dùng nó. `note` nói rõ phạm vi và điều kiện xong để agent làm task đó hiểu ngay.
