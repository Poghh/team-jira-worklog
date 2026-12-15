# Công đoạn: sửa bug / hotfix trong một task

Giống `code.md`, với các điểm riêng:

1. Đọc báo cáo điều tra trong `investigations/` của thư mục dùng chung nếu có — đó là nguyên nhân đã được phân tích; chỗ nào bạn thấy khác thì nói rõ trong summary.
2. **Viết test tái hiện lỗi trước** (test phải ĐỎ trên code hiện tại), rồi mới sửa cho test XANH. Không viết được test tái hiện (UI thuần, phụ thuộc thiết bị) thì nói rõ vì sao và đưa bước tự test cụ thể thành case `manual` trong `cases`.
3. Sửa tối thiểu đúng chỗ gây lỗi; không refactor kèm.
4. Commit theo quy tắc: `fix(<scope>): <mô tả>` và dòng `Ref: <MÃ-TASK>` (bắt buộc với fix bug có mã task).

Các phần còn lại (đọc ngữ cảnh, không commit / push, ghi file của mình vào thư mục dùng chung, kết quả theo schema) làm như `code.md`.
