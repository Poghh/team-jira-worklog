# Sản phẩm và các repo

- **iOS Lite** (`ios-lite`): source mới, phát triển sau, sẽ **thay thế iOS Classic** khi tới thời điểm. Kiến trúc mới — tính năng nên làm “chuẩn” ở đây.
- **iOS Classic** (`ios-classic`): app cũ, source cũ hơn, sẽ bỏ khi Lite thay thế. Hiện tại feature **vẫn phải làm cho cả Classic** để hỗ trợ người dùng đang dùng app này.
  - Làm đủ hành vi theo mô tả chức năng của Classic, bám đúng UI / cách làm hiện có của Classic.
  - Không đầu tư refactor lớn, không mang kiến trúc của Lite sang Classic; sửa tối thiểu, an toàn.
- **Lite SDK** (`matrix-rust-sdk`, Rust): thư viện dùng chung cho iOS Lite — không có UI. Thay đổi SDK phải build / release (module Release SDK hoặc SDK local) trước thì app mới dùng được, nên task SDK làm và merge trước.

Cùng một tính năng nhưng UI hai app có thể khác nhau: **mô tả chức năng và TDD viết riêng cho từng app**, mỗi tài liệu bám theo thiết kế của app đó.
