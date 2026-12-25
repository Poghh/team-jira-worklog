# Quy ước code

<!-- Team điền: kiến trúc (MVVM / Coordinator…), đặt tên, cách viết test, thư viện được dùng, những điều hay bị review nhắc. Agent đọc file này trước khi code. -->

- Viết test trước cho hành vi mới / bug cần sửa, rồi mới code cho test qua.
- Không đổi code ngoài phạm vi task; thấy chỗ cần sửa khác thì ghi lại trong summary.
- Chuỗi hiển thị cho người dùng đi qua Localizable, không viết cứng.
- **Ghim (pin) bản SDK mới là việc chắc chắn làm khi implement feature mới**, team tự làm ở bước phát hành SDK. Không nhắc trong summary / `replies`, không hỏi, không nêu thành điểm review, không ghi thành case hay thay đổi tài liệu việc «SDK đang ghim còn cũ», «cần nâng pin», «bản đang ghim đã có code của PR SDK chưa». Vẫn nêu khi code gọi SAI API / hành vi so với code SDK của task đi cùng.
