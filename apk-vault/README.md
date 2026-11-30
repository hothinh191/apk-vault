# APK Vault — Kho lưu trữ & phân phối file APK

Ứng dụng web Node.js không phụ thuộc thư viện ngoài (`zero-dependency`), giúp lưu trữ file `.apk`, tự động đọc `AndroidManifest.xml`, quản lý phiên bản, tạo mã QR để tải thẳng về điện thoại/máy POS Android.

## 1. Chạy 24/24 trên Cloud / VPS (không dùng máy cá nhân)

### Cách A: Chạy trên VPS Linux (Ubuntu/Debian) với Docker hoặc PM2 (Khuyên dùng)
Phù hợp khi cần ổ cứng lớn (20–50GB) để chứa nhiều file APK nặng, chạy 24/24 ổn định, chi phí thấp.

**Dùng Docker:**
```bash
docker build -t apk-vault .
docker run -d \
  --name apk-vault \
  --restart always \
  -p 3000:3000 \
  -e ADMIN_PASSWORD="mat-khau-manh-cua-ban" \
  -e PUBLIC_BASE_URL="https://apk.tenmiencuaban.com" \
  -v /opt/apk-vault-data:/var/data/apk-vault \
  apk-vault
```
*(Gắn thêm Nginx hoặc Caddy làm reverse proxy để tự động có HTTPS `https://apk.tenmiencuaban.com`)*

**Hoặc chạy trực tiếp bằng Node.js + PM2:**
```bash
npm install -g pm2
ADMIN_PASSWORD="mat-khau-manh-cua-ban" pm2 start server.js --name apk-vault
pm2 save
pm2 startup
```

### Cách B: Deploy lên Render / Railway (Cloud PaaS)
> **Quan trọng:** Kho APK lưu file trực tiếp lên đĩa nên cần bật **Persistent Disk / Volume** (không dùng ổ đĩa tạm của gói Free vì sẽ bị mất file APK khi server khởi động lại).

- **Render:** Đã có sẵn file `render.yaml` cấu hình sẵn `disk` tại `/var/data/apk-vault` và `/api/health`. Đẩy thư mục lên GitHub -> vào Render chọn **Blueprint** -> đặt biến môi trường `ADMIN_PASSWORD`.
- **Railway:** Kết nối repo -> gắn Volume vào `/var/data/apk-vault` -> đặt biến `DATA_DIR=/var/data/apk-vault/data`, `STORAGE_DIR=/var/data/apk-vault/storage`, `ADMIN_PASSWORD=...`.

## 2. Biến môi trường hỗ trợ

| Biến | Mặc định | Mô tả |
|---|---|---|
| `PORT` | `3000` | Cổng HTTP lắng nghe |
| `HOST` | `0.0.0.0` | Địa chỉ lắng nghe |
| `DATA_DIR` | `./data` | Thư mục lưu `apks.json` |
| `STORAGE_DIR` | `./storage` | Thư mục lưu file `.apk` |
| `ADMIN_PASSWORD` | *(rỗng)* | Nếu đặt, yêu cầu đăng nhập để quản lý/tải lên/xóa APK |
| `PROTECT_DOWNLOAD` | `false` | Đặt `true` nếu muốn khóa cả link tải APK & QR bằng mật khẩu |
| `PUBLIC_BASE_URL` | *(tự động)* | Domain công khai (VD: `https://apk.domain.com`) cho link & QR |
| `MAX_FILE_BYTES` | `1073741824` | Giới hạn dung lượng tối đa mỗi lần upload (mặc định 1 GB) |

## 3. Chạy thử trên máy tính (Local)
Nhấp đúp `start.bat` hoặc chạy `node server.js`, sau đó mở `http://localhost:3000`.
