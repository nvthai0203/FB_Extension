# FB Clean — Tùy chỉnh giao diện Facebook

Chrome extension (Manifest V3) giúp ẩn các thành phần gây xao nhãng trên Facebook: tin (Stories), quảng cáo, Reels, cột phải, khung chat, gợi ý, Watch, hoặc toàn bộ bảng tin.

## Tính năng

| Tùy chọn | Mô tả | Mặc định |
|---|---|---|
| Ẩn tin (Stories) | Thanh Stories trên đầu feed | Bật |
| Ẩn quảng cáo | Bài Sponsored / Được tài trợ | Bật |
| Ẩn Reels | Lối tắt Reels, bài Reels và khối «Reels and short videos» trong feed | Tắt |
| Ẩn cột phải | Right rail (contacts, ads…) | Tắt |
| Ẩn khung chat | Popup Messenger góc phải | Tắt |
| Ẩn bảng tin | Chế độ tập trung — ẩn feed ở trang chủ (trang cá nhân, nhóm, tìm kiếm vẫn hiện) | Tắt |
| Ẩn gợi ý | Nhóm / người bạn có thể biết | Tắt |
| Ẩn Watch | Lối tắt Video / Watch | Tắt |

Cài đặt được đồng bộ qua `chrome.storage.sync` và áp dụng ngay lên các tab Facebook đang mở.
Giao diện có tiếng Việt (mặc định) và tiếng Anh, theo ngôn ngữ của Chrome.

## Cài đặt (chế độ developer)

1. Clone repo hoặc tải mã nguồn về máy.
2. Mở Chrome → `chrome://extensions`
3. Bật **Developer mode** (góc trên bên phải).
4. Chọn **Load unpacked** → trỏ vào thư mục gốc của repo (chứa `manifest.json`).
5. Mở [facebook.com](https://www.facebook.com), bấm icon extension trên thanh công cụ và bật/tắt từng mục.

Nếu vừa cài xong mà chưa thấy hiệu lực: reload lại tab Facebook.

## Cấu trúc

```
manifest.json
shared/defaults.js             # cài đặt mặc định (dùng chung cho content + popup)
content/content.js             # ẩn phần tử + theo dõi DOM
content/content.css            # CSS theo class trên <html>
popup/popup.html|css|js        # giao diện bật/tắt
_locales/{vi,en}/messages.json # chuỗi giao diện
icons/                         # icon 16 / 48 / 128
tests/                         # test Playwright trên DOM giả lập Facebook
scripts/check.js               # kiểm tra cú pháp, manifest, i18n
```

## Phát triển

CI (GitHub Actions, `.github/workflows/ci.yml`) chạy `npm run lint` và `npm test` cho mọi PR và mỗi lần push lên `main`.

```bash
npm ci
npx playwright install chromium   # lần đầu
npm run lint                      # kiểm tra cú pháp JS, file trong manifest, chuỗi i18n
npm test                          # chạy test trên trang Facebook giả lập (không cần mạng)
```

## Cách hoạt động

- Các khối ổn định (Stories, cột phải, Watch…) được ẩn bằng CSS dựa trên class gắn vào thẻ `<html>`. Selector dùng so khớp `aria-label` chính xác để không ẩn nhầm vùng khác.
- Chống nháy khi tải trang: cho tới khi đọc xong cài đặt (`<html>` chưa có class `fbc-ready`), CSS ẩn sẵn mọi khối có thể ẩn; sau đó chỉ những khối đang tắt mới hiện lại. Nếu `chrome.storage` không trả lời trong 1,5 giây, extension dùng cài đặt mặc định để trang không bị kẹt.
- Quảng cáo, Reels trong feed (cả khối «Reels and short videos» — nhận theo tiêu đề hoặc từ 2 link `/reel/` trở lên không thuộc bài viết nào) và khối gợi ý được phát hiện bằng `MutationObserver`, dựa trên `aria-label`, `data-pagelet` và chữ «Sponsored» / «Được tài trợ» — tránh phụ thuộc class name bị Facebook đổi thường xuyên.
- Observer chỉ xử lý phần DOM vừa thay đổi (node mới thêm và bài viết chứa chúng), gộp theo từng frame; mọi thao tác đọc DOM chạy trước khi ghi để tránh tính lại layout liên tục. Comment (bài viết lồng trong bài viết) không được tính khi phân loại bài cha.

## Lưu ý

Facebook thay đổi DOM thường xuyên. Một số selector có thể cần cập nhật theo thời gian. Extension chỉ chạy trên `*.facebook.com`.

## License

[MIT](LICENSE)
