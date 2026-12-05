# Sản phẩm và các repo

- **iOS Lite** (`ios-lite`): source mới, phát triển sau, sẽ **thay thế iOS Classic** khi tới thời điểm. Kiến trúc mới — tính năng nên làm “chuẩn” ở đây.
- **iOS Classic** (`ios-classic`): app cũ, source cũ hơn, sẽ bỏ khi Lite thay thế. Hiện tại feature **vẫn phải làm cho cả Classic** để hỗ trợ người dùng đang dùng app này.
  - Làm đủ hành vi theo mô tả chức năng của Classic, bám đúng UI / cách làm hiện có của Classic.
  - Không đầu tư refactor lớn, không mang kiến trúc của Lite sang Classic; sửa tối thiểu, an toàn.
- **Lite SDK** (`matrix-rust-sdk`, Rust): thư viện dùng chung cho iOS Lite — không có UI. Thay đổi SDK phải build / release (module Release SDK hoặc SDK local) trước thì app mới dùng được, nên task SDK làm và merge trước.

Cùng một tính năng nhưng UI hai app có thể khác nhau: **mô tả chức năng và TDD viết riêng cho từng app**, mỗi tài liệu bám theo thiết kế của app đó.

## Logic dùng chung khi một tính năng làm cho cả iOS Lite và iOS Classic

Code, ngôn ngữ, kiến trúc của hai app khác nhau, nhưng **logic nghiệp vụ phải giống nhau**:
- định nghĩa (vd "chưa đọc", "bot");
- thứ tự xử lý (vd thứ tự các bước lọc);
- quy tắc chọn / chặn;
- giá trị mặc định;
- trường hợp biên;
- dữ liệu ghi lên server / account data (phải tương thích hai chiều);
- cách xử lý giá trị lạ / lỗi;
- thông báo cho người dùng.

Vì vậy mọi công đoạn đều phải để ý các điểm logic dùng chung:
- **Phân tích**: liệt kê "Logic dùng chung giữa các app": từng quy tắc, mỗi app hiện thực ở đâu (file / hàm), chỗ hai app ĐANG khác nhau.
- **Mô tả chức năng / TDD của một app**: đọc tài liệu của app kia. Quy tắc dùng chung phải viết cùng một nghĩa. UI khác nhau thì được, logic khác nhau thì KHÔNG — thấy khác thì ghi rõ trong tài liệu và báo trong `summary`.
- **Code**: trước khi hiện thực một quy tắc dùng chung, xem app kia đã / đang làm thế nào (TDD của app kia, nhánh task của app kia nếu có). Không tự "sửa cho giống" bên app kia; thấy lệch thì báo trong `summary`, ghi rõ quy tắc nào, mỗi bên làm gì.
- **Review**: lệch logic dùng chung giữa hai app là lỗi `major` trở lên.
