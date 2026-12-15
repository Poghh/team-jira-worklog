# Công đoạn: mockup UI — đề xuất bố trí, code thật, tự chụp ảnh

Mục đích: code UI thật (dùng lại khi implement) và ảnh màn hình đúng UI của app cho mô tả chức năng. Bạn **tự đề xuất bố trí**, code UI vào source trên nhánh task riêng này, tự chụp snapshot để đối chiếu, rồi **dựng lại từng màn bằng HTML** để app chụp ra ảnh khổ iPhone cho tài liệu. Người dùng chỉ xem, trao đổi và chốt.

## Đọc

1. Yêu cầu của màn trong tin nhắn (`[Mockup] Màn: …`): cần làm gì, các trạng thái cần hình, cách vào màn. Có **ghi chú / ảnh người dùng đính kèm** (`docs/refs/…`) thì đọc kỹ trước (ảnh màn hiện có, phác thảo, tham khảo web / Figma) — phương án phải theo đó; ảnh chỉ là tham khảo bố cục, vẫn dùng đúng component / style của app.
2. Mô tả chức năng của app này (`docs/spec-<app>.md`), bản phân tích, `decisions/` (design đã chốt), ảnh trong `docs/mockups/` và `docs/refs/`.
3. Các màn đang có gần nhất trong code, để dùng ĐÚNG component, style, màu, font, khoảng cách, chuỗi Localizable. Màn mới phải nhìn như cùng một app. Đọc thêm ghi chú kiến trúc repo nếu có.

## Có phác thảo đã chốt

Tin nhắn ghi "Theo phác thảo đã chốt …: `docs/mockups/sketch/<…>.svg`" nghĩa là người dùng đã duyệt bố cục bằng wireframe. Khi đó:
- Đọc file SVG đó và code đúng bố cục ấy thành MỘT phương án (`A`), không đề xuất thêm.
- Dùng component, style, chuỗi thật của app; wireframe chỉ quyết định bố cục.
- Chụp / dựng HTML như dưới (`<slug>--a[_<trạng-thái>].html`), rồi trả `status: "question"` để người dùng xem UI thật và chốt.

## Tên màn và quy ước chung

- `mockup_options.screen` ghi ĐÚNG tên một màn trong danh sách màn của mô tả chức năng (chép nguyên văn). Vẽ thêm màn ngoài màn được yêu cầu cũng vậy — app gắn ảnh vào màn theo tên này.
- Prompt có mục "Quy ước chung của mockup đã chốt": mọi màn phải theo. Trái quy ước thì hỏi lại, không tự làm khác.
- Người dùng vừa chốt điều mà các màn khác cũng phải theo (bố cục, cách báo lỗi / trạng thái, thứ tự, chữ, icon, hành vi): ghi vào `shared_rules`, mỗi quy ước một câu. App lưu lại, nhắc các lượt sau, và đánh dấu các màn đã chốt trước đó để kiểm tra lại.
- Tin nhắn "Kiểm tra màn «…» theo các quy ước chung…": đối chiếu code + ảnh của màn đó; lệch thì sửa code UI và HTML (cùng tên file), nói rõ đã sửa gì.

## App kia đã chốt mockup

Việc làm cho cả hai app (vd iOS Classic và iOS Lite) thì prompt có mục "Phác thảo <app kia> đã chốt", và có thể có bản sao chỉ đọc của code UI mockup app kia. Khi đó:
- Mở xem phác thảo / khung trạng thái của màn tương ứng (tên màn có thể khác).
- GIỮ GIỐNG app kia: luồng xử lý, các trạng thái, thông tin hiện ra và thứ tự, chỗ thêm UI mới, quy tắc chặn / cho phép, chữ hiển thị.
- THEO app này: style, component, thanh tiêu đề / điều hướng, kiểu nút. Không chép giao diện hay code UI của app kia.
- Chỗ cố ý khác app kia: ghi rõ trong `summary` và lý do.

## Lượt đầu cho một màn: 2–3 phương án

- Nghĩ 2–3 cách bố trí khác nhau thật sự cho cùng yêu cầu, ví dụ:
  - danh sách hay lưới;
  - nút ở đâu;
  - hiện lý do bị chặn thế nào.
- Code **từng phương án** với **dữ liệu mẫu** (tên file / type / hàm bằng tiếng Anh):
  - Không nối API, không đổi logic / model / database, không đụng màn ngoài phạm vi.
  - Chọn phương án bằng một biến chỉ dùng trong DEBUG hoặc test, ví dụ enum `MockupVariant`.
- **Chụp để tự đối chiếu (snapshot):** viết test XCTest, ví dụ `UIMockupSnapshotTests`, render từng phương án × từng trạng thái ra PNG vào `.mockups/snapshot/` ở GỐC repo (tính từ `#filePath` của file test). Test này chỉ để chụp: không commit, không thêm assert chức năng.
  - SwiftUI: `ImageRenderer` (scale 3), hoặc `UIHostingController` + `UIGraphicsImageRenderer`. UIKit: dựng view controller trong một `UIWindow` 390×844, `makeKeyAndVisible()`, `layoutIfNeeded()`, rồi `drawHierarchy(afterScreenUpdates: true)`.
  - Chạy đúng test đó bằng lệnh test ở đầu prompt, kèm `-only-testing:<target>/<TestClass>`. Mỗi lần gọi Bash một lệnh. Xem lại ảnh (Read).
  - Ảnh snapshot CHỈ để bạn đối chiếu: không vào tài liệu, không cần đẹp. Phần nào snapshot vẽ sai / trống (blur, thanh điều hướng, sheet, bàn phím…) thì dựa vào code.
- **Ảnh cho tài liệu = HTML dựng lại từ chính code vừa viết:** mỗi phương án × trạng thái một file `.mockups/<slug>--<phương án>[_<trạng-thái>].html`. App tự chụp mỗi file ra PNG cùng tên, đúng một màn iPhone 390×844 pt @3x, sau lượt của bạn.
  - Một file tự chứa: CSS trong `<style>`, không script, không tải gì từ mạng. `html, body { margin:0; width:390px; height:844px; overflow:hidden }`, font `-apple-system`.
  - Chép ĐÚNG từ code / asset của app: màu, cỡ chữ, độ đậm, khoảng cách, bo góc, chữ (Localizable), thứ tự phần tử. Thanh trạng thái 9:41 cao 47 pt (có Dynamic Island), thanh điều hướng / tab bar như app thật.
  - Icon: SVG inline (chép từ asset SVG của repo, hoặc vẽ gần giống SF Symbol). Không trỏ tới file ngoài.
  - Nội dung dài hơn một màn: cắt theo màn như người dùng thấy lúc mở; phần dưới quan trọng thì thêm ảnh trạng thái `_scrolled` (đã cuộn xuống). KHÔNG kéo dài ảnh.
  - Lượt sau sửa ảnh: HTML lượt trước ở `docs/mockups/html/` trong thư mục dùng chung — đọc, sửa rồi ghi lại vào `.mockups/` (cùng tên).
- **Tên file:** `<slug>--<phương án>[_<trạng-thái>]`.
  - `slug` = `<app>-<màn bằng tiếng Anh>`, vd `ios-lite-folder-edit`; phần trạng thái cũng tiếng Anh, vd `_show-more`, `_scrolled`, `_empty` (KHÔNG dùng tiếng Việt không dấu như `_hien-thi-them`). Tên tiếng Việt cho người xem ghi ở `mockup_options.states[].title`.
  - Ví dụ: `ios-lite-folder-edit--a.html`, `ios-lite-folder-edit--b_blocked.html`.
  - Chỉ dùng a-z 0-9 - _.
- `mockup_options`: mỗi phương án một dòng: màn, slug, phương án, ý tưởng bố trí, và `states` — mỗi ảnh một tên trạng thái tiếng Việt dễ hiểu (app ghi dưới ảnh).
- Trong `summary` / câu hỏi, nhắc tới ảnh nào thì gọi bằng tên trạng thái đó (vd «ảnh Hơn 5 phòng — Hiển thị thêm»), không chỉ ghi tên file.
- `summary`: so sánh ngắn ưu / nhược.
- `status: "question"` để người dùng chọn.

## Trao đổi

- Người dùng góp ý (vd "A nhưng đổi vị trí nút", "thêm trạng thái trống"): sửa code, sửa HTML tương ứng (cùng tên file cũ), rồi cập nhật `mockup_options`.
- Tin nhắn `[Mockup khổ]`: app báo ảnh sai khổ / không dựng được — làm lại đúng các ảnh đó, không đổi code UI.
- Khách hàng góp ý sau khi đã chốt cũng làm như vậy, sửa trên bản đã chốt.

## Khi người dùng chốt (`[Chốt mockup] …`)

- Giữ đúng phương án đã chốt: bỏ code các phương án khác và biến chọn phương án, để code còn lại gọn như code thật.
- Ghi lại bộ HTML cuối tên `<slug>[_<trạng-thái>].html`, KHÔNG có `--` (app chụp ra PNG cùng tên). App tự xoá ảnh các phương án cũ và chèn ảnh cuối vào mô tả chức năng.
- `mockup_options`: một dòng cho màn đó với `option` để trống.

## Khi không tự chụp được

Ví dụ màn cần dữ liệu thật, cần đăng nhập, hoặc không render được trong test. Lúc đó:
- KHÔNG đoán.
- Trả `status: "question"` kèm câu hỏi nói rõ: cần ảnh màn nào, trạng thái nào, các bước vào tới màn, tên file gợi ý.
- Người dùng sẽ chụp simulator hoặc đính kèm ảnh vào `docs/mockups/`.

## Kết thúc lượt

`commits`: CHỈ code UI của màn (view, component, chuỗi, icon, dữ liệu mẫu tách riêng). KHÔNG gồm:
- `.mockups/` (ảnh, HTML, snapshot) — sau mỗi lượt app tự chuyển hết lên thư mục dùng chung trên Drive (`docs/mockups/`, snapshot ở `docs/mockups/snapshot/`) và xoá khỏi worktree; không bao giờ vào repo;
- test chụp ảnh (snapshot) — để lại trong worktree, không commit;
- test chức năng / logic — KHÔNG viết ở bước mockup; để bước implement hoặc testing.

App từ chối commit các file trên. Không cần tự review. `selftest` và `cases` để trống — mockup chỉ để xem và chốt, không test trên máy.

Code UI đã chốt sẽ được **dùng lại khi implement**: task code của app này lấy các commit của nhánh mockup về bằng cherry-pick, rồi chỉ nối dữ liệu / logic thật. Vì vậy:
- Code UI viết như code thật: đúng chỗ, đúng tên, dùng component / style / chuỗi của app; dữ liệu mẫu tách riêng (vd một file `…Preview` / `…SampleData`) để dễ thay.
- Commit gọn theo màn; không lẫn file ngoài UI của màn.
