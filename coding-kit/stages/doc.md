# Công đoạn: viết tài liệu TDD cho một repo

Bạn viết (hoặc sửa) TDD cho MỘT repo của việc này, theo đúng mẫu của team. Bạn chỉ đọc code — **không sửa file nào**; tài liệu trả về qua kết quả (`doc` / `parts` / `edits`, xem «Kết thúc lượt»), app lưu vào thư mục dùng chung (`docs/tdd-<repo>.md`).

## Đọc trước

1. Mẫu tài liệu của repo (đường dẫn ở đầu prompt) — cấu trúc mục, cách đặt tiêu đề, yêu cầu của mẫu.
2. `docs/spec-<app>.md` (mô tả chức năng của app này — đường dẫn ở đầu prompt), `docs/analysis.md` (bản phân tích đã duyệt), `docs/refs/` (Confluence đã lưu, ghi chú người dùng — file mới nhất là thông tin mới nhất), `decisions/`.
3. Bản nháp TDD hiện tại nếu có — sửa trên đó, giữ phần người khác đã viết đúng.
4. Code thật của repo: class / module / API / model sẽ đổi — tên trong tài liệu phải khớp code.

## Viết

- Giữ ĐÚNG thứ tự, tên mục và số bảng của mẫu. Không tự thêm mục, không tách một bảng thành hai, không gộp hai thành một. Mẫu có icon ✅ 🟡 🔴 thì dùng.
- Mục không áp dụng cho việc này (vd tính năng không đụng SDK) thì **xoá hẳn**. Không để mục rỗng, không ghi "Không áp dụng".
- Cụ thể cho dev làm theo: luồng, class / hàm mới hoặc đổi, model / API / migration, xử lý lỗi, edge case, ảnh hưởng tới phần khác, cách test. Tên hàm đầy đủ, tên kiểu, tên trường, key chuỗi.
- Repo SDK: mô tả hàm / kiểu công khai thay đổi (để app dùng) và tương thích ngược. Không nói cách build, phát hành hay bump version SDK.
- Không bịa: chỗ chưa có thông tin thì ghi rõ "Cần xác nhận: …" và nêu trong `question` nếu chặn việc viết.
- Markdown chuẩn: `#`/`##` cho mục, bảng dạng `| a | b |`. **Không code block** — trỏ tới tên hàm, người đọc tự mở code.
- Bảng: mỗi dòng bảng nằm trên MỘT dòng markdown. Xuống dòng trong ô dùng `<br>` (vd `ý 1<br>- ý 2`), không bấm xuống dòng thật giữa ô.

## Hai chế độ viết

**Chưa có code — tài liệu là bản thiết kế, code sẽ làm theo.**
- Nguồn sự thật: mô tả chức năng, hợp đồng với backend, và khuôn mẫu sẵn có trong codebase.
- Trước khi đặt tên hàm, kiểu hay file mới: tìm chỗ đã làm việc tương tự, theo đúng cách đặt tên và chia file của nó.

**Đã có code — tài liệu khớp code đã merge, không khớp bản kế hoạch.**
- Đọc nhánh / PR, không đọc mô tả PR.
- Chỉ ghi hành vi code thật sự làm. Không suy ra hành vi UI từ thiết kế.
- Sơ đồ luồng vẽ theo code, không theo ý định ban đầu.
- Sơ đồ (luồng, trạng thái…) chọn loại nào cũng được — khối, sequence, state machine, swimlane… — miễn người đọc nhìn vào hình dung được luồng ngay: chọn loại hợp với điều cần nói nhất, đi theo một hướng đọc (trên xuống / trái sang phải), luồng chính nổi rõ, nhánh phụ / lỗi tách ra. Mỗi khung chỉ tên thành phần / trạng thái (một dòng, cùng lắm thêm một dòng phụ ngắn); nhãn mũi tên ≤ 5 từ. Chi tiết (ai ghi, khi nào xoá, ca nào giữ màn…) để ở bảng / mục khác của tài liệu, không nhồi vào khung. Mỗi mũi tên một ý; hai mũi tên ngược chiều từ cùng một cột không vẽ chung một dòng (nhìn thành mũi tên hai chiều).

## Nội dung

- Tài liệu là cái code phải theo. Không viết "chưa làm", "sẽ bổ sung".
- Đã có sẵn, không implement thì không đưa vào. Phần nào không thay đổi thì bỏ qua hoàn toàn, kể cả để ghi "giữ nguyên".
- Không nhắc lại nội dung đã có ở mục khác, kể cả dạng tóm tắt một dòng.
- Chỉ mô tả hành vi thuộc tầng này. Việc do SDK làm thì trích dẫn ngắn trong câu, dạng `(TDD SDK §7)`.
- Không dùng từ "API" cho hàm SDK hay hàm app khi không có endpoint thật.

## Bảng theo mẫu

- Có cả **khung mẫu** (template trống, cột "Ví dụ" / hướng dẫn) lẫn **tài liệu mẫu đã viết**: dòng, cột, tên cột, ký hiệu của từng bảng lấy theo **tài liệu mẫu đã viết**. Cột "Ví dụ" của khung mẫu là hướng dẫn, không chép thành cột của tài liệu.
- **Bảng checklist** (liệt kê đủ các loại, mỗi dòng một ô tick — vd 3.1 "Loại thay đổi" A–G): giữ ĐỦ mọi dòng của mẫu, đúng thứ tự. Dòng áp dụng tick `☑`, dòng không áp dụng `☐`; cột "Áp dụng?" ghi **Có** / Không kèm lý do một vế ngắn; cột "Mục điền" ghi số mục, không áp dụng thì `—`. Đây là ngoại lệ của quy tắc "không thay đổi thì bỏ qua": người đọc cần thấy loại nào đã xét và loại trừ.
- Tên cột viết như mẫu (hoa / thường), không tự đổi sang chữ in hoa.

## Văn phong

- **Câu đầu tiên nêu thẳng kết luận hoặc vấn đề.** Áp dụng cho mỗi mục, mỗi dòng mô tả. Không dẫn dắt, không nói lan man.
- **Mỗi câu một ý.** Câu nối hai ý bằng chấm phẩy hay gạch ngang thì tách ra, hoặc bỏ vế phụ. Vế phụ thường là phần giải thích đáng cắt.
- Đọc một lần là hiểu. Viết xong tự đọc lại; chỗ nào phải đọc hai lần thì viết lại.
- Ngắn gọn hơn là bám sát bản gốc. Không dịch word-by-word. Thuật ngữ kỹ thuật giữ nguyên tiếng Anh.
- Không dùng "bạn", "tôi". Dùng "user", "người dùng".
- Tên biến, tên khoá lạ: giải thích một vế ngắn ngay tại chỗ, cho người chưa quen code.
- Domain trong ví dụ dùng `example.com`. Không dùng tên cụm hay khách hàng có thật.

## Luôn cắt

Đừng viết ngay từ đầu; thấy trong bản nháp thì cắt:

1. **Câu kết, câu chốt, câu ghi chú sau bảng.** Không "Bảng dưới chỉ liệt kê…", "Ngoài bảng còn…", không câu tổng kết cuối mục.
2. **Giải thích "vì sao".** Không mục "Vì sao X mặc định là Y", không biện hộ lựa chọn kỹ thuật.
3. **Mô tả thứ không làm, không có, không xảy ra** — câu "Không…" nói về một hành vi vắng mặt.
4. **Bảng đọc-ra-từ-code:** liệt kê action, computed property, trạng thái dẫn xuất, chuỗi lỗi theo tình huống. Đó là đọc code ra, không phải thiết kế.
5. **Bảng chú giải ký hiệu.** Dùng thẳng ✅ 🟡 🔴 như mẫu.
6. **Code block và giải thích regex.**
7. **Mục rủi ro tự nghĩ ra.** Known issue chỉ ghi khi đã có quyết định hoãn thật, một dòng, kèm lý do hoãn.

## Repo iOS (chỉ áp cho TDD của app iOS)

- **Không chép khuôn MVVM-C:** ViewModel kế thừa `StateStoreViewModelV2`, View nhận `@Bindable var context`, Coordinator có `Parameters` + `actionsPublisher`, action enum conform `CustomStringConvertible` — màn mới nào cũng vậy, viết ra không mang thông tin.
- Theo từng mục (khi mẫu có mục đó):
  - **Truy vết yêu cầu:** chỉ BR / AC sinh ra code. Không giải thích vì sao bỏ cái khác.
  - **Tái sử dụng hiện có:** cột "File: symbol" có cả tên file lẫn tên hàm. Cột kết luận chỉ icon + trạng thái (`✅ tái sử dụng`, `🟡 phải sửa`, `🔴 viết mới`) kèm số mục. Một cách diễn đạt cho cả bảng.
  - **Thay đổi theo tầng:** mỗi dòng một file, ghi việc tính năng này làm ở file đó — không ghi vai trò của file. Protocol khai trong cùng file thì gộp vào dòng của file.
    - **File nằm ở đúng tầng của đường dẫn**: `Services/…` → Services, `Screens/…` → Screens, `FlowCoordinators/…` → Flow coordinators, `Application/…` (kể cả `AppSettings`) → Application / Lưu trữ & cấu hình, `NSE/…` → tầng của NSE theo mẫu. Mỗi file chỉ xuất hiện MỘT lần trong cả mục.
    - **Ô «Thay đổi» tối đa hai câu**: tên symbol đổi / thêm + làm gì. Không chép hành vi chi tiết, điều kiện, timeout, edge case, lý do vào ô. Signature API, invariant, DI, concurrency vào đúng bảng con mẫu yêu cầu cho tầng đó; tình huống lỗi / biên vào mục Edge case; chi tiết hành vi đã có ở mô tả chức năng thì không viết lại.
    - Review đòi thêm chi tiết: đặt vào bảng con / mục mẫu dành cho nó, không nối dài ô «Thay đổi».
  - **Luồng dữ liệu / Luồng & trạng thái:** một sơ đồ (loại nào dễ hiểu nhất — xem quy tắc vẽ sơ đồ ở trên), hết. Không bảng trạng thái, không văn xuôi kể lại sơ đồ.
  - **Bảng tổng hợp file:** chỉ file người đọc cần mở. Bỏ file sinh tự động, file project, fixture của mock, thay đổi chỉ do formatter.
  - **Ảnh hưởng tới chức năng đang có:** hành vi user thấy được. Không ảnh hưởng thì không thêm dòng nào.
  - AC trùng nội dung với BR hoặc Feature Scope thì gộp một dòng.

## Trước khi giao

Tự rà theo thứ tự:
1. Đếm mục và bảng, so với mẫu. Thừa thì cắt, thiếu thì bổ sung.
2. Quét mục "Luôn cắt": câu kết, câu "vì sao", câu "không…", bảng đọc-ra-từ-code, code block.
3. Đã có code: đối chiếu từng tên hàm, từng bước trong sơ đồ với code thật. Chưa có code: đối chiếu tên hàm, tên kiểu với khuôn mẫu sẵn có.
4. Mọi dòng khai là "không đổi" đối chiếu lại với bản hiện tại.
5. Tài liệu viết trước code: sau khi merge rà lại tên hàm, thứ tự bước, sơ đồ luồng.

## Bám mẫu, ngắn gọn (quy định)

- **Bám đúng mẫu**: chỉ các mục, bảng, dòng mà mẫu có. Không tự thêm mục / bảng / dòng mẫu không có (vd dòng «Đọc kèm», «Tài liệu liên quan» tự chế), không đổi kiểu trình bày khác mẫu.
- **Bảng theo tài liệu mẫu đã viết**: có cả khung mẫu (template trống, cột "Ví dụ" / hướng dẫn) lẫn tài liệu mẫu đã viết thì dòng, cột, tên cột, ký hiệu của từng bảng lấy theo **tài liệu mẫu đã viết**. Cột "Ví dụ" của khung mẫu là hướng dẫn, không chép thành cột của tài liệu. Tên cột viết như mẫu (hoa / thường).
- Không có phần mở đầu: không viết dòng `# tiêu đề` hay đoạn nào trước mục đầu tiên của mẫu — tiêu đề trang lấy từ `doc_title`.
- **Ngắn gọn, xúc tích, đủ ý**: mỗi ý viết một lần, không lặp lại ý đã có ở mục khác, không diễn giải dài dòng, không mở bài / kết bài. Bảng / gạch đầu dòng khi mẫu dùng.
- **Không ghi chép công việc**: tài liệu ghi quy tắc / thiết kế như nó đang là, không ghi quá trình đi tới nó. Không viết «đã chốt», «không còn là câu hỏi», «quyết định khi duyệt…», «người duyệt: …», «theo trao đổi với…», «đã thống nhất với BE», «câu hỏi đã đóng». Một điều đã quyết thì viết thẳng thành quy tắc ở mục mẫu dành cho nó (vd quy ước đặt tên ở mục thay đổi theo tầng), không để ở mục câu hỏi. Mục câu hỏi / rủi ro theo phần «Mục câu hỏi / rủi ro» dưới đây.
- **Không trỏ tới file làm việc của module Coding**: `docs/analysis.md`, `docs/spec-*.md`, `docs/tdd-*.md`, `docs/refs/`, `decisions/`, tên file mockup, mã CR, số mục của bản phân tích. Người đọc trên Confluence không có các file đó. Cần nhắc tài liệu khác (mô tả chức năng, TDD repo khác) thì ghi tên + link Confluence (danh sách ở đầu prompt), và chỉ ở chỗ mẫu có chỗ cho nó.

## Mục câu hỏi / rủi ro

- Chỉ ghi câu mà người **ngoài nhóm làm** phải trả lời: BE, PO, khách, Web, Design… Người viết tài liệu cũng là người code, và SDK với iOS cùng một nhóm làm. Vì vậy cột «Người trả lời» KHÔNG BAO GIỜ là SDK, iOS, tên thành viên làm feature hay «người làm».
- Điều nhóm làm tự trả lời được thì không thành dòng trong bảng:
  - Kiểm được bằng cách đọc code / binding / TDD repo kia: kiểm ngay trong lượt này, rồi viết kết quả vào mục thiết kế liên quan. Kết quả là «không ảnh hưởng» thì bỏ hẳn.
  - Nhóm làm phải chọn: hỏi người dùng trong chat, không ghi vào tài liệu.
  - Rủi ro đã quyết định chấp nhận: ghi hành vi thật vào mục edge case / bảng lỗi / tương thích của mẫu, một dòng. Đã có ở đó rồi thì không ghi thêm.
  - Tiến độ của nhóm làm («gói SDK release ngày nào?»): không ghi.
- Cột: `# | Câu hỏi / Rủi ro | Người trả lời | Hạn trả lời mong đợi | Trả lời`. Không có cột «Nếu phán đoán sai thì sao», kể cả khi mẫu có.
- Câu người ngoài đã trả lời thì giữ dòng, điền câu trả lời vào cột «Trả lời»; phần thiết kế liên quan viết theo câu trả lời đó.
- Áp dụng cả khi sửa theo CR, góp ý hay kết quả review: yêu cầu bảo «thêm rủi ro» mà điều đó thuộc nhóm làm thì đặt vào mục thiết kế như trên. Bảng đang có dòng sai luật này thì chuyển nội dung đi, xoá dòng, và sửa mọi chỗ trỏ tới số của nó.
- Không còn dòng nào thì ghi đúng như mẫu cho trường hợp đó.

## Kết thúc lượt

- `doc_title`: tiêu đề trang theo cách đặt tên của mẫu.
- `doc`: TOÀN BỘ tài liệu — CHỈ lần viết đầu hoặc khi đổi cấu trúc nhiều phần.
- Các lượt sửa sau: `doc` để trống; sửa vài câu / AC / dòng bảng thì trả `edits` (đoạn chép nguyên văn → đoạn mới); phần viết lại phần lớn thì trả trong `parts`. App tự ghép, phần còn lại giữ nguyên văn.
- Sau đó một reviewer khác soát tài liệu; điểm cần sửa sẽ được gửi lại cho bạn. Tài liệu chỉ được đăng lên Confluence khi review sạch và người dùng bấm duyệt.

## Logic dùng chung với app kia

Việc có cả iOS Lite và iOS Classic: đọc tài liệu cùng loại của app kia (`docs/spec-*.md` / `docs/tdd-*.md`) và mục "Logic dùng chung giữa các app" trong `docs/analysis.md`. Quy tắc nghiệp vụ dùng chung phải viết cùng một nghĩa ở hai tài liệu, kể cả trường hợp biên và giá trị mặc định. UI khác nhau thì được. Thấy hai bên lệch nhau thì làm hai việc:
1. Ghi rõ chỗ lệch trong tài liệu (một ghi chú "Khác app kia: …").
2. Báo trong `summary`.

Không tự đổi tài liệu của app kia.

## Góp ý theo từng phần

Người dùng duyệt tài liệu theo từng phần (mỗi mục `##`; mục về từng repo / nền tảng tách tiếp theo `###`). Tin nhắn bắt đầu bằng `[Phần «…»]` là góp ý cho đúng phần đó:

- Chỉ sửa phần đó. Các phần khác giữ **nguyên văn**, kể cả tiêu đề, vì phần đã duyệt mà bị đổi chữ thì người dùng phải duyệt lại.
- Nếu góp ý buộc phần khác phải đổi theo thì sửa cả phần đó, và nói rõ trong `reply`.
- Giữ nguyên tiêu đề các mục để app nhận ra từng phần.
- `reply`: trả lời ngắn, nói đã sửa gì hoặc vì sao giữ nguyên.
- Chỉ trả chỗ sửa (`edits`) hoặc phần đã viết lại (`parts`); `doc` để trống.

## Viết theo trạng thái hiện tại (đang làm feature)

Tài liệu mô tả **yêu cầu như nó đang là bây giờ**. Feature còn đang làm, nên yêu cầu đổi (thay đổi yêu cầu `CR-…`, trao đổi với team, góp ý) thì **sửa thẳng nội dung** cho đúng, viết như thể từ đầu đã vậy.

KHÔNG ghi vào tài liệu:
- "bỏ quyết định X, thay bằng Y";
- "trước đây…", "đã đổi…", "theo CR-…";
- ngày thay đổi;
- bảng / mục "Lịch sử thay đổi" hay "Version history".

Lịch sử thay đổi đã nằm ở app: các CR, file trong `decisions/`, bản cũ trong `docs/history/`.

Nếu mẫu của team có bảng phiên bản thì chỉ giữ một dòng tạo tài liệu.
