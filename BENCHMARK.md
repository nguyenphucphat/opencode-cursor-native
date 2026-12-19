# Benchmark OpenCode Cursor Native — 19/12/2026

**Kết quả offline:** bản mới giảm số lần gọi `Agent.resume()` từ 15 xuống 1 trong 15 lượt tiếp theo. Thời gian CLI trung vị chỉ giảm 2 ms (1134 → 1132 ms). Mức chênh này nhỏ hơn nhiều so với độ dao động giữa các lần chạy. **Chưa chứng minh được tăng tốc khi gọi model thật.**

## Phạm vi đo

- macOS, Node 26.4.0, OpenCode 2.4.2, StableKernel 0.10.4, `@cursor/sdk` 1.6.1.
- Hai tiến trình `opencode serve` riêng trên loopback. Mỗi bên có thư mục Git, config, state, cache và dữ liệu OpenCode riêng. Không nạp ModelDeck, DCP hay Oh My OpenCode Slim. Cả hai dùng cùng bản StableKernel từ ổ đĩa; wrapper baseline chỉ đổi đường dẫn nạp factory, không đổi logic của provider gốc.
- 5 vòng, đảo thứ tự A/B sau mỗi vòng. Mỗi bên bắt đầu một session mới mỗi vòng, chạy 4 lượt tuần tự trên cùng ID: trả lời `READY`, nhớ câu trả lời, đọc `fixture.txt`, nhớ giá trị đã đọc. Mỗi lượt gọi một CLI `opencode run --server`. Hai server không khởi động lại giữa các vòng.
- SDK được thay bằng fixture tại `models.list`, `Agent.create` và `Agent.resume`. Fixture giữ trạng thái, đọc file thực trên đĩa và phát sự kiện tool, không thêm sleep. Không đo inference, độ trễ mạng, xử lý tool thật của Cursor hoặc chi phí restore trong SDK thật. Lệnh CLI và phần chuyển đổi, lưu session của OpenCode là thật.
- `firstTextMs`: từ lúc bắt đầu gọi CLI đến sự kiện JSON `text` đầu tiên. Không phải TTFT đo trên kết nối tới model. `totalMs`: đến khi CLI đóng. `prepareMs` chỉ có ở bản mới: từ đầu `nativeRun` đến khi dựng xong thông điệp trước `send`, chưa gồm cập nhật checkpoint cuối lượt.

## Kết quả 40 lượt

Tất cả 40 lượt đúng kết quả kỳ vọng, bao gồm 10 lượt đọc có tool hoàn tất. [Dữ liệu từng lượt](offline-results.json) chỉ chứa số đo, nhãn và trạng thái. `C` = tạo agent, `R` = khôi phục agent, `S` = gửi tin nhắn.

Trung vị `totalMs` (ms), ghi theo thứ tự **StableKernel → Native**, mỗi loại 5 mẫu mỗi bên:

- Lượt đầu trong session: 1137 → 1145. Chỉ vòng đầu bao gồm nạp plugin lần đầu.
- Hỏi tiếp: 1133 → 1141.
- Đọc file qua tool: 1135 → 1131.
- Nhớ giá trị đã đọc: 1133 → 1132.

Gộp 15 lượt sau lượt đầu mỗi bên: `firstTextMs` trung vị 1113 → 1111; `totalMs` dao động 1122–1647 → 1127–1165. Native dùng lại trực tiếp agent 14/15 lần, khôi phục 1 lần. StableKernel khôi phục 15/15 lần. `prepareMs` của Native có trung vị 0,66 ms (0,42–1,34 ms). Đây là chi phí chuẩn bị trong fixture ngắn, không phải tổng chi phí plugin cho session dài. Không có bằng chứng ở đây rằng đổi sang Rust sẽ cải thiện thời gian phản hồi đáng kể.

## Gián đoạn và chuyển provider (chỉ mô phỏng)

`scripts/switch.mjs` cho SDK giả trả lỗi sau khi mở tool nhưng chưa trả kết quả. Không làm cạn quota thật. Mỗi bước chạy OpenCode standalone trên cùng session. Hai endpoint đặt trên `127.0.0.1`, sử dụng bộ mã hóa OpenAI Responses và Anthropic Messages của OpenCode. Server kiểm tra nội dung JSON rồi trả về SSE giả.

- **Session mới:** ghi nhận đúng 1 lần `send` trong lượt lỗi. Chuyển Cursor → OpenAI → Anthropic → Cursor thành công.
- **Session cũ:** bắt đầu bằng StableKernel chưa sửa. Lượt lỗi ghi nhận 4 lần `send` trong 25 giây trước khi test dừng CLI. Sau khi chuyển sang plugin mới trong config riêng của fixture, vẫn dùng được ID session cũ qua cả hai provider và trở lại Cursor.
- Trong cả hai bài, `/v1/responses` và `/v1/messages` đều chứa ghi chú lịch sử và giá trị đọc trước đó, không còn khối gọi/trả kết quả tool Cursor dưới dạng lệnh. Đây là kiểm tra payload cụ thể, không thay thế validation từ nhà cung cấp thật. Chưa xác nhận nguyên nhân của bất kỳ session thật nào.

## Chạy lại không dùng quota

```sh
npm test
npm run check
npm run test:switch
BENCH_ROUNDS=5 npm run bench -- --report
```

`--report` ghi đè `offline-results.json`. Bỏ cờ đó nếu chỉ muốn xem stdout. Fixture riêng ở `.bench/` bị loại khỏi Git. Mặc định không gọi model bên ngoài. Không bật `--live` nếu muốn bảo toàn quota.

**Trạng thái live:** lần thử với Composer 2.5 trong môi trường tách biệt trả `Invalid User API Key`. Đã dừng và không đưa thời gian của request lỗi vào số liệu. Không có benchmark trực tiếp so với Cursor IDE.
