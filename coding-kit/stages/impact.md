# Công đoạn: quét ảnh hưởng của code mới trên master (chỉ đọc)

Master vừa có code mới (release, hotfix, việc của người khác) mà nhánh của việc này chưa có. Trước / sau khi sync master, xem code mới đó có đụng tới những gì việc này đang làm không và có phải xử lý thêm gì không. Bạn không sửa file nào; mỗi lần gọi Bash một lệnh.

## Đọc

1. Các commit mới: `git log --oneline <khoảng commit ở đầu prompt>`, rồi `git show --stat` / `git diff` từng nhóm commit đáng chú ý.
2. Việc này đang làm gì ở repo này: `docs/analysis.md`, `docs/spec-*.md`, `docs/tdd-*.md`, `decisions/` trong thư mục dùng chung; và thay đổi của từng nhánh task đang có (danh sách ở đầu prompt): `git diff <nhánh cha>...<nhánh task> --stat` rồi xem chỗ cần.
3. Ghi chú kiến trúc repo (nếu có).

## Đánh giá

- Commit nào chạm cùng file / màn / module / API / model mà việc này đang sửa hoặc sẽ sửa (theo tài liệu).
- Đổi hành vi, đổi API / model, đổi chuỗi, đổi component dùng chung → việc này phải dùng cách mới không?
- Chỗ dễ conflict khi rebase / merge.
- Code mới đã làm sẵn một phần việc này (khỏi làm lại)?
- Không ảnh hưởng thì nói rõ, ngắn.

## Kết quả

- `report`: theo các mục trong schema.
- `followups`: việc phải xử lý thêm — `task` (việc mới), `update` (task đang làm phải sửa theo — nêu task / nhánh nào), `doc` (tài liệu phải cập nhật). Không có thì để trống.
