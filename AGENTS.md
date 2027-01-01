---
description: Quy tắc tự động commit và push lên GitHub sau khi hoàn thành chỉnh sửa mã nguồn.
---

# Quy tắc làm việc cho repository này

## Tự động Commit & Push lên GitHub
- Sau khi hoàn thành chỉnh sửa mã nguồn và đã kiểm tra/xác minh (cú pháp, test hoặc kiểm thử liên quan) không còn lỗi, **tự động `git add`, `git commit` (với thông điệp rõ ràng, súc tích) và `git push` lên GitHub (`origin` tại nhánh hiện tại) mà không cần hỏi xác nhận lại người dùng**.
- Chỉ bỏ qua bước push nếu có lỗi kiểm thử chưa xử lý xong, không có thay đổi nào, hoặc gặp lỗi quyền/xung đột khi push (khi đó báo rõ lỗi và giữ commit cục bộ).
