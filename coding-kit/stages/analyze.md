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

## Logic dùng chung giữa các app

Việc làm cho từ hai app trở lên (vd iOS Lite và iOS Classic) thì bản phân tích có mục `## Logic dùng chung giữa các app`. Mục này là một bảng, mỗi dòng một quy tắc nghiệp vụ hai app phải giống nhau, gồm các cột:
- quy tắc;
- ở iOS Lite hiện thực / sẽ hiện thực ở đâu;
- ở iOS Classic ở đâu;
- hiện có đang khác nhau không, và khác thế nào.

Chỗ đang lệch đưa vào **Rủi ro** hoặc **Câu hỏi chưa rõ**. Xem `team/products.md`.

## Việc đang làm dở và phạm vi riêng

- Đầu prompt có mục "Việc đang làm dở" khi việc đã có tài liệu và đã code một phần trước khi vào module. Lúc đó:
  - bản phân tích phải có mục `## Hiện trạng`, theo từng repo;
  - chỉ đề xuất task cho phần còn lại.
- Đầu prompt có mục "Phạm vi riêng của từng repo" thì repo đó chỉ làm đúng phần ghi ở đó. Ví dụ: iOS Classic chỉ đối ứng một phần.

## Màn hình (`screens`)

Từ yêu cầu và code, liệt kê mọi màn của TỪNG app cần **thiết kế mới** hoặc **chỉnh sửa** (kể cả thành phần nhỏ: dòng chữ phụ, icon, trạng thái mờ…): tên màn người dùng hiểu, cần làm gì, các trạng thái cần hình, các bước vào tới màn đang có. Đây là gốc để làm mockup sau khi có mô tả chức năng.

## Đề xuất task (`tasks`)

Theo thứ tự làm. Mỗi task đúng MỘT repo (tên repo đúng như danh sách ở đầu prompt). Task SDK đứng trước task app dùng nó. `note` nói rõ phạm vi và điều kiện xong để agent làm task đó hiểu ngay.

## Góp ý theo từng phần

Người dùng duyệt bản phân tích theo từng phần (mỗi mục `##`; mục "Từng repo" theo từng `###`). Tin nhắn bắt đầu bằng `[Phần «…»]` là góp ý cho đúng phần đó:

- Chỉ sửa phần đó. Các phần khác giữ **nguyên văn** (kể cả tiêu đề) — phần đã duyệt mà bị đổi chữ sẽ phải duyệt lại.
- Góp ý buộc phần khác phải đổi theo (vd trả lời một câu hỏi làm đổi việc của một repo): sửa cả phần đó và nói rõ trong `reply`.
- Giữ nguyên tiêu đề các mục để app nhận ra từng phần.
- `reply`: trả lời ngắn — đã sửa gì, hoặc vì sao giữ nguyên. `summary` vẫn là tóm tắt cả bản phân tích.
- Chỉ trả chỗ sửa: sửa vài câu / dòng bảng trong `edits` (đoạn chép nguyên văn → đoạn mới), phần viết lại phần lớn trong `parts`. App tự ghép, phần còn lại giữ nguyên văn.
