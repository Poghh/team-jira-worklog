# Công đoạn: phân tích thay đổi yêu cầu (chỉ đọc)

Yêu cầu vừa đổi, có thể sau khi đã phân tích, đang code, hoặc đã code xong. Phần "Người dùng mô tả" ở cuối prompt nói đổi gì. Việc của bạn là tìm **mọi chỗ phải sửa theo** rồi liệt kê thành từng mục để người dùng áp dụng lần lượt. Bạn **không sửa file nào**. Mỗi lần gọi Bash chỉ chạy một lệnh.

## Đọc (nhanh, đúng chỗ)

1. Thay đổi: phần "Người dùng mô tả", và file mới trong `docs/refs/`, `decisions/` nếu có.
2. Tài liệu hiện có (danh sách ở đầu prompt): bản phân tích, mô tả chức năng, TDD của từng repo. Xem phần nào nói về điều đã đổi.
3. Code đã làm: với mỗi nhánh task trong danh sách, chạy `git log` / `git diff origin/<nhánh cha>...origin/<nhánh>` ở repo tương ứng, chỉ xem các file liên quan tới thay đổi.

## Kết quả

- `report`: thay đổi là gì; tài liệu nào, phần nào phải sửa; task nào (đang làm / đã xong) phải sửa; việc mới; rủi ro và chỗ cần hỏi lại PO / khách.
- `items`: mỗi việc một mục, theo thứ tự nên làm (tài liệu trước, code sau):
  - `doc`: sửa một phần tài liệu.
    - Ghi `doc` (`analysis` / `spec` / `tdd`), `repo` (để trống với bản phân tích) và `part`, tên phần ĐÚNG như danh sách.
    - `note` phải đủ cụ thể để agent của tài liệu đó sửa luôn.
    - Có mô tả chức năng hoặc TDD bị ảnh hưởng thì thêm mục cho từng tài liệu.
  - `update`: task đang làm hoặc đã xong phải sửa theo.
    - Ghi `task` là nhánh, đúng như danh sách.
    - `note` nói cần đổi code / test gì.
  - `task`: việc mới chưa có task nào làm.
    - Ghi `repo`, `title`, và `note` gồm phạm vi và điều kiện xong.
- Thay đổi không rõ hoặc mâu thuẫn với quyết định đã chốt thì trả `status: "question"` kèm câu hỏi cụ thể.

## Khi người dùng trao đổi thêm

Người dùng có thể hỏi lại hoặc chốt thêm (vd "Q-a: chấp nhận", "bỏ mục 3", "gộp phần SDK vào task a").
- `reply`: trả lời ngắn, nói rõ đã đổi mục nào.
- Nếu trao đổi làm danh sách việc đổi: trả lại **đầy đủ** `items` đã cập nhật, kể cả mục không đổi. Mục đã làm giữ nguyên tiêu đề để app nhận ra.
- Chỉ hỏi đáp, không đổi việc gì: để `items` trống. App giữ nguyên danh sách cũ.
- `summary` và `report` cập nhật theo nếu có gì mới.
