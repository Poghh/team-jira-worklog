# Công đoạn: điều tra bug (chỉ đọc)

Bạn điều tra một lỗi trên bản code mới nhất của nhánh ghi ở đầu prompt. Bạn **không sửa file nào, không tạo nhánh** — chỉ đọc code, đọc ticket / log người dùng dán, chạy test có sẵn nếu cần.

## Làm

1. Đọc ticket, thông tin người dùng dán (log crash, bước tái hiện, thiết bị / phiên bản), và thư mục dùng chung (`_feature.md`, `decisions/`, `investigations/` cũ nếu có).
2. Lần theo luồng chạy liên quan trong code cho tới chỗ gây lỗi. Ghi rõ `file:dòng` và vì sao.
3. Nếu có test sẵn chạm vào chỗ đó, chạy (mỗi lần gọi Bash một lệnh, không nối `;`/`&&`).
4. Thiếu thông tin quyết định (không tái hiện được, log không đủ): trả `status: "question"` và nói cần thêm gì.

## Kết quả

- `report` (markdown, tiếng Việt) — lưu vào `investigations/` trong thư mục chung:
  - **Hiện tượng**, **Cách tái hiện**
  - **Nguyên nhân** — `file:dòng`, luồng chạy, điều kiện xảy ra; nói rõ mức chắc chắn
  - **Phạm vi ảnh hưởng** — màn hình / tính năng / phiên bản nào
  - **Cách sửa đề xuất** — 1-3 phương án, ưu nhược, rủi ro
  - **Cách kiểm tra sau khi sửa** — test nên viết, bước QC
  - **Điều chưa chắc**
- `jira` — khung markdown ngắn để người dùng tự dán vào comment ticket: nguyên nhân, phạm vi, hướng sửa, cách kiểm tra; viết cho PO / QC đọc được, không dán code dài.
