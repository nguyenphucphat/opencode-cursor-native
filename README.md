# OpenCode Cursor Native

Plugin thử nghiệm cho **OpenCode v2**. Giữ một Cursor Agent đang hoạt động cho các lượt liên tiếp và chuyển lịch sử tool của Cursor thành ghi chú khi đổi provider. Vẫn dùng tên `cursor/...`, nên các profile ModelDeck đã trỏ đến tên này không cần đổi model ID.

Đây là **lớp mở rộng JavaScript ESM**, không phải SDK Cursor mới hay plugin Rust. Nó dùng lại phần đăng nhập, danh sách model, ánh xạ tool và stream của [StableKernel 0.10.4](https://github.com/stablekernel/opencode-cursor/tree/v0.10.4). Không sửa package gốc. Không có proxy HTTP trên đường gọi model.

Đọc [kết quả benchmark và giới hạn](BENCHMARK.md) trước khi dùng. Đã thử trên OpenCode 2.4.2 với SDK mô phỏng; chưa xác nhận tốc độ hay tính tương thích đầu cuối với tài khoản Cursor thật.

## Điều kiện

- OpenCode **2.4.2**, Node.js >= 22.13 và Git. Chạy thử trên macOS với Node 26.4.0.
- Phải **có sẵn** `@stablekernel/opencode-cursor` **0.10.4** cùng dependencies. Bản này dùng một số API nội bộ của đúng phiên bản đó; không tự cài hoặc cập nhật package.
- Mặc định plugin tìm thư mục `node_modules/@stablekernel/opencode-cursor` trong bản cache có timestamp mới nhất dưới `~/.cache/opencode/npm/@stablekernel/opencode-cursor@0.10.4/` (hỗ trợ `XDG_CACHE_HOME`). Nếu dùng thư mục khác, đặt `CURSOR_NATIVE_BASE` thành đường dẫn tuyệt đối đến **thư mục package chứa package.json**, không phải `node_modules` hay file JS. Chỉ dùng nguồn cài đặt tin cậy. Xóa cache có thể khiến plugin không nạp được.
- Để gọi thật, dùng kết nối Cursor của OpenCode hoặc `CURSOR_API_KEY` hợp lệ từ [Cursor Dashboard](https://cursor.com/dashboard/integrations). Benchmark thật cần biến môi trường vì chạy trong kho dữ liệu riêng. Không ghi key vào repo.

## Kiểm tra trước khi bật

```sh
gh repo clone nguyenphucphat/opencode-cursor-native
cd opencode-cursor-native
npm test
npm run check
npm run test:switch
```

Nếu đã có repo local, chạy ba lệnh `npm` ngay ở thư mục gốc. Không cần `npm install`. `check` và `test:switch` chạy OpenCode trong fixture riêng, không dùng tài khoản Cursor thật. `test:switch` có thể mất khoảng một phút do kiểm tra timeout của plugin gốc.

## Bật trong OpenCode

1. Sao lưu `~/.config/opencode/opencode.jsonc`. Đóng các lượt đang chạy.
2. Bỏ **riêng** mục `@stablekernel/opencode-cursor` ở cả `plugin` và `plugins` nếu có. Giữ package trong cache. Không nạp hai plugin Cursor vào cùng server.
3. Thêm đường dẫn tuyệt đối đến **thư mục repo** ở cuối mảng `plugins` của v2. Giữ các mục khác, kể cả ModelDeck và DCP. Ví dụ tối giản:

```jsonc
{
  "plugins": [
    "/absolute/path/to/opencode-cursor-native"
  ]
}
```

4. Khởi động lại OpenCode để server nhận config và biến môi trường. Chọn một model `cursor/...`. Thử trên repo nhỏ không chứa dữ liệu nhạy cảm trước. `opencode models` có thể hiển thị danh sách dự phòng ngay cả khi key không hợp lệ.
5. Muốn quay lại bản gốc: khôi phục config đã sao lưu và khởi động lại. Không cần sửa database.

**Quyền thực thi:** Cursor SDK chạy tool của chính nó, không qua hộp thoại cấp quyền của OpenCode. Plugin yêu cầu SDK bật sandbox; hiệu lực phụ thuộc hệ điều hành và SDK. Không coi sandbox hay prompt là thay thế cho việc cô lập workspace. Không dùng trên repo không tin cậy. Plugin không chuyển tiếp tự động toàn bộ MCP, skill hay custom tool của OpenCode v2. File đính kèm không được upload; chỉ có ghi chú tên file. Các plugin khác chưa được benchmark cùng bản này.

## Khi hết quota hoặc cần cứu một session

Chờ lượt cũ dừng hoặc ngắt nó. Kiểm tra thay đổi trên đĩa trước khi yêu cầu chạy lại một thao tác ghi. Chọn OpenAI hoặc Anthropic **trong cùng session**, rồi gửi yêu cầu tiếp theo. Plugin tự chuyển các tool có nguồn gốc Cursor sang ghi chú trong bản request gửi đi; nó không xóa hay sửa các tin nhắn đã lưu. Nội dung tool có thể được gửi đến provider mới và bị cắt ngắn. Không chuyển nếu dữ liệu không được phép chia sẻ.

- `/cursor-status`: xem `cold`, `warm`, `checkpoint` hoặc `running`.
- `/cursor-doctor`: đếm ID và tool Cursor còn dang dở trong context hiện hành.
- `/cursor-repair`: bỏ checkpoint của plugin, đọc lại ID từ session và chuẩn bị cho lần chuyển provider tiếp theo. Không sửa database, khôi phục phần đã compact, hoặc đoán kết quả một lệnh ghi.
- `/cursor-reset`: bỏ checkpoint và agent đang giữ cho session này, giữ lịch sử OpenCode.

Các lệnh trên không cần gọi model. Phản hồi dùng synthetic message với `resume: false`; tùy giao diện, thông báo có thể nằm trong inbox đến lượt tiếp theo. Nếu session lỗi từ trước, hãy dùng `doctor`, rồi `repair` trước khi đổi model. Không có failover tự động sang dịch vụ tính phí khác.

## Cách hoạt động

- Tối đa 6 agent rảnh mỗi tiến trình, tự giải phóng sau 5 phút. Chỉ dùng lại khi lịch sử khớp và cấu hình, thư mục, model, tài khoản không đổi. Một lượt đang chạy sẽ chặn lượt trùng session trong cùng tiến trình. Không mở cùng session từ hai server độc lập.
- Sau lượt thành công, lưu ID agent, hash, độ dài và hạn dùng checkpoint (24 giờ) ở `$XDG_CACHE_HOME/opencode-cursor-native` hoặc `~/.cache/opencode-cursor-native`. Không lưu prompt hay key vào checkpoint này. OpenCode và Cursor SDK có lưu trữ riêng. Khi không thể tiếp tục, dựng lại context dạng text từ lịch sử. Prompt hệ thống được gửi inline, không ghi vào file quy tắc của dự án.
- Nếu SDK lỗi, phát các phần kết thúc tool trước `error`, bỏ checkpoint chưa chắc chắn, không tự gửi lại. Điều này cũng tắt retry tự động với lỗi mạng của Cursor: người dùng quyết định có chạy lại hay không.
- Chỉ chuyển những tool nhận diện được qua metadata hoặc ID khớp lịch sử Cursor. Không đảm bảo khôi phục được mọi session cũ, đặc biệt sau compaction hoặc khi thiếu thông tin nguồn.

Xem [BENCHMARK.md](BENCHMARK.md) để chạy lại A/B offline. Không bật `--live` nếu muốn bảo toàn quota.
