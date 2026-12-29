# Gemini Chat (Mobile-First SPA) — v0.1.0

Ứng dụng web Chat AI hoàn chỉnh sử dụng **HTML/CSS/JS thuần** (không cần bước build), thiết kế tối giản chế độ tối (Dark Mode) và ưu tiên trải nghiệm **điện thoại di động** (`100dvh`, `safe-area-inset`, `visualViewport` khi mở bàn phím ảo, cử chỉ vuốt mép mở sidebar, Bottom Sheet native).

## Cấu trúc thư mục

```text
gemini-mobile-chat/
├── index.html          # Khung HTML semantic, cổng xác thực, header, chat, drawer & các bottom sheet
├── styles/
│   ├── tokens.css      # Design tokens (màu OLED Graphite + Emerald/Teal, font, bo góc, spacing)
│   └── app.css         # Toàn bộ CSS tối ưu mobile-first
└── js/
    ├── config.js       # Hằng số cấu hình, model dự phòng, bộ nhân vật mẫu & bảng emoji/màu
    ├── ui.js           # Tiện ích UI: Toast, Dialog, Bottom Sheet, nén ảnh avatar, copy clipboard
    ├── storage.js      # Lưu trữ hoàn toàn ở trình duyệt (IndexedDB + fallback localStorage) & Xuất/Nhập
    ├── gemini-api.js   # Gọi Google Gemini API thực tế (xác thực key, tải model, SSE streaming, dịch lỗi)
    ├── markdown.js     # Render Markdown + syntax highlighting + bảng cuộn ngang + DOMPurify chống XSS
    └── app.js          # Bộ điều phối chính: Auth, branching hội thoại, streaming, CRUD nhân vật & cài đặt
```

## Tính năng chính

- **Cổng xác thực API Key bắt buộc**: Ẩn/hiện key, bấm *Kiểm tra & Đăng nhập* sẽ gọi `GET /v1beta/models` thực tế tới Google Gemini để xác thực (hiển thị loading spinner và lỗi tiếng Việt cụ thể nếu sai key/hết hạn/mạng lỗi). Chỉ lưu vào `localStorage` khi hợp lệ.
- **Hội thoại & Nhân vật (lưu cục bộ)**:
  - Sidebar dạng slide-over (vuốt từ mép trái để mở, vuốt trái để đóng trên mobile).
  - Tạo đoạn chat mới chọn nhân vật, đổi tên, xóa, tìm kiếm, gom nhóm theo ngày, tự khôi phục khi F5.
  - Quản lý danh sách nhiều nhân vật (tên, mô tả, System Prompt riêng, avatar emoji/màu nền hoặc tải ảnh lên tự nén).
  - Xuất/nhập sao lưu **JSON** (toàn bộ dữ liệu, không xuất API Key) và xuất **Markdown (`.md`)** cho cuộc trò chuyện hiện tại.
- **Khung Chat AI**:
  - Streaming SSE theo thời gian thực + nút **Dừng tạo**.
  - Render đầy đủ Markdown, bảng biểu cuộn ngang trên mobile, syntax highlighting kèm nút **Copy code**.
  - Hỗ trợ khối suy nghĩ (*Quá trình suy nghĩ*) cho các dòng model thinking.
  - Trên mỗi tin nhắn: **Copy**, **Chỉnh sửa & gửi lại (tạo nhánh mới)**, **Tạo lại (Regenerate)** và bộ chuyển nhánh **`< 1/2 >`**.
- **Cài đặt AI**:
  - System Prompt riêng cho từng cuộc trò chuyện hoặc mặc định.
  - Danh sách Model tải trực tiếp từ API (kèm nút làm mới & nhập tay mã model).
  - Điều chỉnh `Temperature`, `Max Output Tokens` và bật/tắt phím *Enter để gửi*.

## Cách chạy nhanh

- Mở trực tiếp `index.html` trên trình duyệt, hoặc chạy local server:
  ```bash
  cd gemini-mobile-chat
  python3 -m http.server 8080
  ```
- Có thể host miễn phí trên **GitHub Pages**, **Netlify** hoặc **Vercel** để mở và thêm vào màn hình chính điện thoại như app.
