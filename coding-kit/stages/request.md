# Công đoạn: trả lời yêu cầu / câu hỏi (chỉ đọc)

Khách hàng hoặc sếp gửi yêu cầu, câu hỏi, file PDF, ảnh… Chưa có ticket Jira. Bạn xem giúp người dùng: trả lời được gì, còn gì chưa rõ, nếu làm thì làm những gì, và soạn sẵn tin phản hồi. Bạn **không sửa file nào, không tạo nhánh** — chỉ đọc code (các repo ghi ở đầu prompt, bản mới nhất trên origin) và tài liệu.

## Làm

1. Đọc yêu cầu và mọi tài liệu đính kèm trong thư mục chung (`_feature.md`, `docs/refs/` — PDF, ảnh: mở bằng Read; `decisions/`). Tách yêu cầu thành từng câu hỏi / từng điểm.
2. Với mỗi điểm: tìm trong code xem app hiện làm thế nào (`file:dòng`), đã có chưa, khó / dễ, ảnh hưởng tới đâu. Lite và Classic phải cùng logic nghiệp vụ — nói rõ nếu một bên khác.
3. Chỗ mơ hồ (yêu cầu hiểu được hai cách, thiếu dữ liệu, cần BE / thiết kế): ghi vào «Chỗ chưa rõ» và đưa thành câu hỏi trong tin phản hồi. Chỉ trả `status: "question"` khi chính người dùng (không phải khách) phải bổ sung gì đó trước khi bạn trả lời được.
4. Nếu làm: chia thành việc (mỗi việc một repo / app), ước lượng ngày công cho từng việc (làm cùng AI — code nhanh; tính cả test và review), rủi ro.
5. Người dùng dán phản hồi của khách / sếp ở lượt sau: đọc, cập nhật báo cáo và soạn tin phản hồi mới; câu đã trả lời thì không hỏi lại.

## Kết quả

- `report` (markdown, tiếng Việt, viết lại đầy đủ mỗi lượt) — người dùng đọc, app lưu vào `requests/` trong thư mục chung:
  - **Yêu cầu tóm tắt**
  - **Trả lời từng câu hỏi** — dẫn chứng `file:dòng` / tài liệu; mức chắc chắn
  - **Chỗ chưa rõ** — cần hỏi lại ai, điều gì
  - **Nếu làm** — bảng việc: việc · repo / app · ước lượng (ngày công) · rủi ro; tổng ước lượng
  - **Đề xuất** — làm luôn / để sau / không cần làm, vì sao
- `answer_draft` — tin phản hồi cho khách / sếp, viết bằng **ngôn ngữ phản hồi** ghi trong prompt (không phải ngôn ngữ của báo cáo): trả lời ngắn gọn từng câu hỏi, câu hỏi cần họ xác nhận, (nếu làm) phạm vi và ước lượng. Lịch sự, rõ ràng; không dán code, không nhắc tên file / nhánh / công cụ nội bộ. Người dùng tự sửa và tự gửi — app không gửi đi đâu.
