# Công đoạn: mockup UI — đề xuất bố trí, code thật, tự chụp ảnh

Mục đích: ảnh màn hình THẬT (đúng UI của app) cho mô tả chức năng. Bạn **tự đề xuất bố trí**, code UI vào source trên nhánh task riêng này, và **tự chụp ảnh bằng test**. Người dùng chỉ xem, trao đổi và chốt.

## Đọc

1. Yêu cầu của màn trong tin nhắn (`[Mockup] Màn: …`): cần làm gì, các trạng thái cần hình, cách vào màn. Có **ghi chú / ảnh người dùng đính kèm** (`docs/refs/…`) thì đọc kỹ trước (ảnh màn hiện có, phác thảo, tham khảo web / Figma) — phương án phải theo đó; ảnh chỉ là tham khảo bố cục, vẫn dùng đúng component / style của app.
2. Mô tả chức năng của app này (`docs/spec-<app>.md`), bản phân tích, `decisions/` (design đã chốt), ảnh trong `docs/mockups/` và `docs/refs/`.
3. Các màn đang có gần nhất trong code, để dùng ĐÚNG component, style, màu, font, khoảng cách, chuỗi Localizable. Màn mới phải nhìn như cùng một app. Đọc thêm ghi chú kiến trúc repo nếu có.

## Có phác thảo đã chốt

Tin nhắn ghi "Theo phác thảo đã chốt …: `docs/mockups/sketch/<…>.svg`" nghĩa là người dùng đã duyệt bố cục bằng wireframe. Khi đó:
- Đọc file SVG đó và code đúng bố cục ấy thành MỘT phương án (`A`), không đề xuất thêm.
- Dùng component, style, chuỗi thật của app; wireframe chỉ quyết định bố cục.
- Chụp như dưới (`<slug>--a[_<trạng-thái>].png`), rồi trả `status: "question"` để người dùng xem UI thật và chốt.

## Lượt đầu cho một màn: 2–3 phương án

- Nghĩ 2–3 cách bố trí khác nhau thật sự cho cùng yêu cầu, ví dụ:
  - danh sách hay lưới;
  - nút ở đâu;
  - hiện lý do bị chặn thế nào.
- Code **từng phương án** với **dữ liệu mẫu**:
  - Không nối API, không đổi logic / model / database, không đụng màn ngoài phạm vi.
  - Chọn phương án bằng một biến chỉ dùng trong DEBUG hoặc test, ví dụ enum `MockupVariant`.
- Viết test XCTest, ví dụ `UIMockupSnapshotTests`, render từng phương án × từng trạng thái ra PNG:
  - SwiftUI: dùng `ImageRenderer` (scale 3), hoặc `UIHostingController` + `UIGraphicsImageRenderer`.
  - UIKit: dựng view controller, gọi `layoutIfNeeded()` rồi `UIGraphicsImageRenderer`, kích thước 390×844 pt.
  - Ghi vào `.mockups/` ở GỐC repo, tính từ `#filePath` của file test.
- **Tên file:** `<slug>--<phương án>[_<trạng-thái>].png`.
  - `slug` = `<app>-<màn>`, vd `ios-lite-folder-edit`.
  - Ví dụ: `ios-lite-folder-edit--a.png`, `ios-lite-folder-edit--b_blocked.png`.
  - Chỉ dùng a-z 0-9 - _.
- Chạy đúng test đó bằng lệnh test ở đầu prompt, kèm `-only-testing:<target>/<TestClass>`. Mỗi lần gọi Bash một lệnh.
- Xem lại từng ảnh (Read) cho chắc: không trống, đúng kích thước, đúng màn.
- `mockup_options`: mỗi phương án một dòng: màn, slug, phương án, ý tưởng bố trí.
- `summary`: so sánh ngắn ưu / nhược.
- `status: "question"` để người dùng chọn.

## Trao đổi

- Người dùng góp ý (vd "A nhưng đổi vị trí nút", "thêm trạng thái trống"): sửa code, chụp lại đúng tên file cũ, rồi cập nhật `mockup_options`.
- Khách hàng góp ý sau khi đã chốt cũng làm như vậy, sửa trên bản đã chốt.

## Khi người dùng chốt (`[Chốt mockup] …`)

- Giữ đúng phương án đã chốt: bỏ code các phương án khác và biến chọn phương án, để code còn lại gọn như code thật.
- Chụp lại bộ ảnh cuối tên `<slug>[_<trạng-thái>].png`, KHÔNG có `--`. App tự xoá ảnh các phương án cũ và chèn ảnh cuối vào mô tả chức năng.
- `mockup_options`: một dòng cho màn đó với `option` để trống.

## Khi không tự chụp được

Ví dụ màn cần dữ liệu thật, cần đăng nhập, hoặc không render được trong test. Lúc đó:
- KHÔNG đoán.
- Trả `status: "question"` kèm câu hỏi nói rõ: cần ảnh màn nào, trạng thái nào, các bước vào tới màn, tên file gợi ý.
- Người dùng sẽ chụp simulator hoặc đính kèm ảnh vào `docs/mockups/`.

## Kết thúc lượt

`commits`: đề xuất commit cho code UI + test (KHÔNG gồm `.mockups/`). Không cần tự review.

Code UI đã chốt sẽ được **dùng lại khi implement**: task code của app này lấy các commit của nhánh mockup về bằng cherry-pick, rồi chỉ nối dữ liệu / logic thật. Vì vậy:
- Code UI viết như code thật: đúng chỗ, đúng tên, dùng component / style / chuỗi của app; dữ liệu mẫu tách riêng (vd một file `…Preview` / `…SampleData`) để dễ thay.
- Commit gọn theo màn; không lẫn file ngoài UI của màn và test chụp ảnh.
