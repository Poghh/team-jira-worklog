# Git & Task Management Rules — phần agent cần khi code

Nguồn: Confluence "Git & Task Management Rules" v6 — https://ossworks.atlassian.net/wiki/spaces/VipTalk/pages/451480597/Git+Task+Management+Rules
Trang Confluence là bản gốc; file này chỉ chép lại phần dùng khi code. Confluence đổi thì sửa file này theo.

## Nhánh

Nhánh cố định (bảo vệ, không push trực tiếp): `ctalk/develop` → `develop` → `staging` → `master`.

| Loại task | Tên nhánh | Tách từ | PR vào |
| --- | --- | --- | --- |
| Feature | `<team>/feature/<MÃ-TASK>_<mo-ta-ngan>` (vd `ctalk/feature/VT-100_video-call`) | `master` | `ctalk/develop` |
| Bug | `<team>/bugfix/<MÃ-TASK>` | `master` | `ctalk/develop` |
| Improve | `<team>/task/<MÃ-TASK>` | `master` | `ctalk/develop` |
| Hotfix | `<team>/hotfix/<MÃ-TASK>` | `master` | `staging` |
| Task con (của feature / bugfix / hotfix / improve) | `<team>/task/<MÃ-TASK>`; không có mã: `<team>/task/<MÃ-NHÁNH-CHA>_<mo-ta-ngan>` (vd `ctalk/task/VT-100_call-ui`) | nhánh cha | nhánh cha |
| Resolve conflict | `<team>/resolve/<MÃ-TASK>_<nhánh-đích>` (vd `ctalk/resolve/VT-245_ctalk-develop`) | nhánh gốc bị conflict | nhánh đích |

- Mã task viết hoa đúng như Jira (`VT-123`). Giữa mã task và mô tả dùng `_`; mô tả viết thường, không dấu, nối bằng `-`.
- Một nhánh – một task.
- **Riêng module Coding: chỉ được tạo, commit và push nhánh `ctalk/task/*`** (`ctalk/task/<MÃ-TASK>`, không có mã thì `ctalk/task/<MÃ-NHÁNH-CHA>_<mo-ta-ngan>`). Nhánh feature / bugfix / hotfix / resolve và các nhánh cố định do người làm tay.
- **Thứ tự trong một feature:** nhánh task tách từ nhánh feature `ctalk/feature/*` và PR vào lại đó. Làm xong một cụm chức năng → PR vào nhánh feature → review ok → merge, rồi mới tách nhánh task tiếp theo (từ nhánh feature mới nhất).

### Tiền tố nhánh theo từng repo

- **iOS Lite, Lite SDK**: `ctalk/feature/…`, `ctalk/bugfix/…`, `ctalk/hotfix/…`, nhánh task `ctalk/task/<MÃ>…`.
- **iOS Classic**: không có tiền tố, tức `feature/…`, `bugfix/…`, `task/<MÃ>…`. Nhánh `ctalk/…` vẫn được nhận.
- Module chỉ tạo / commit / push **nhánh task**: `ctalk/task/*`, và với repo Classic thêm `task/*`.

### Đồng bộ code mới theo từng repo

- **iOS Lite, Lite SDK**: lấy code mới từ `master` theo quy tắc §2 (nhánh chưa từng merge vào `ctalk/develop` thì rebase, đã merge thì merge).
- **iOS Classic**: **rebase `develop`** (repo không có `ctalk/develop`).
- Task con luôn rebase từ nhánh cha, sau khi nhánh cha đã sync và push. Rebase thì push bằng `--force-with-lease`, chỉ rebase nhánh của mình.

## Đặt tên trong code (mọi task)

- Tên file, tên class / struct / hàm, **tên test case** (`func testShowMoreRooms()`), tên thư mục: **tiếng Anh**, không dấu. Tiếng Việt chỉ nằm trong chuỗi hiển thị (Localizable / strings) và comment khi cần.
- App từ chối commit file có tên không phải ASCII, hoặc test có tên tiếng Việt.

## Commit

```
<type>(<scope>): <mô tả ngắn>

Ref: <MÃ-TASK>, <MÃ-TASK>    ← khi có mã task
```

- `Ref:` **bắt buộc** khi fix bug / improve có mã task; commit khác: ghi nếu có mã, không có thì bỏ.
- Dòng đầu ≤ 72 ký tự, không chấm cuối câu, mô tả tiếng Anh thể mệnh lệnh. Để 1 dòng trống trước `Ref:`.
- `scope` là module bị ảnh hưởng (vd `chat`, `call`, `auth`); bỏ trống nếu thay đổi nhiều module.
- Mỗi commit một thay đổi trọn vẹn, build được. Không commit `.env`, key, token, file build.
- Type hay dùng: `feat`, `fix`, `refactor`, `perf`, `test`, `chore`. Ít dùng: `style`, `docs`, `ci`, `revert`.

| Type | Dùng khi | Ví dụ |
| --- | --- | --- |
| `feat` | Thêm tính năng, màn hình, API mới | `feat(chat): add message reactions` |
| `fix` | Sửa lỗi | `fix(call): fix echo when switching speaker` |
| `refactor` | Sửa cấu trúc, không đổi hành vi | `refactor(api): split user service` |
| `perf` | Tối ưu hiệu năng | `perf(chat): lazy load message list` |
| `test` | Thêm / sửa test | `test(auth): add login unit tests` |
| `chore` | Cấu hình, script, nâng thư viện | `chore(deps): upgrade axios to 1.7` |

Ngoài quy tắc team: KHÔNG thêm `Co-Authored-By`, `Signed-off-by` hay bất kỳ dòng nào nhắc tới AI / công cụ (app cũng tự bỏ các dòng đó).

## PR

App soạn PR theo quy tắc (tiêu đề, label, mô tả); người dùng tự bấm tạo trên GitHub.
