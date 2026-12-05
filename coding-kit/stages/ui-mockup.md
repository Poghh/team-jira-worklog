# Công đoạn: code UI mockup để chụp ảnh cho tài liệu mô tả chức năng

Mục đích: có ảnh màn hình THẬT (đúng UI của app) cho tài liệu mô tả chức năng, trước khi làm tính năng. Bạn code UI vào source trên nhánh task riêng này, rồi viết một test chỉ để render màn ra ảnh PNG.

## Code UI

1. Đọc yêu cầu (ticket, `docs/refs/`, `docs/analysis.md`, `docs/spec.md` nếu có) và mô tả của người dùng ở đầu prompt: màn nào, trạng thái nào cần ảnh.
2. Đọc các màn đang có gần nhất để dùng ĐÚNG component, style, màu, font, khoảng cách, chuỗi Localizable hiện có. Màn mới phải nhìn như cùng một app.
3. Code UI với **dữ liệu mẫu** (tên, tin nhắn, số lượng hợp lý, tiếng Việt / tiếng Anh theo ngôn ngữ app). Không nối API, không đổi logic / model / database, không đổi màn khác ngoài phạm vi. Nếu cần chỗ vào màn, dùng code chỉ chạy ở DEBUG hoặc chỉ trong test.

## Chụp ảnh bằng test

4. Viết một test (XCTest) tên rõ ràng, vd `UIMockupSnapshotTests`, render từng màn / trạng thái ra PNG:
   - SwiftUI: `ImageRenderer` (scale = 3) hoặc host trong `UIHostingController` rồi `UIGraphicsImageRenderer`; UIKit: dựng view controller, `layoutIfNeeded()`, `UIGraphicsImageRenderer` theo kích thước iPhone 390×844 (pt).
   - Ghi file vào thư mục `.mockups/` ở GỐC repo, tính từ `#filePath` của file test (đi ngược lên tới gốc repo) — vd `.mockups/folder-edit-chat-type.png`. Tên file a-z 0-9 -, mô tả màn / trạng thái.
   - Mỗi trạng thái quan trọng một ảnh: mặc định, đã chọn, lỗi, trống… theo yêu cầu.
5. Chạy đúng test đó bằng lệnh test ở đầu prompt kèm `-only-testing:<target>/<TestClass>` (mỗi lần gọi Bash một lệnh). Sửa tới khi ảnh được tạo. Xem lại ảnh (Read) để chắc màn hiển thị đúng, không bị trống / sai kích thước.

## Kết thúc lượt

- `summary`: đã code màn nào, ảnh nào nằm ở `.mockups/`.
- `commits`: đề xuất commit cho code UI + test (KHÔNG gồm `.mockups/` — app tự lấy ảnh vào thư mục chung rồi xoá thư mục đó). Người dùng quyết định có commit hay bỏ.
- Không cần tự review: đây là code để chụp ảnh.
