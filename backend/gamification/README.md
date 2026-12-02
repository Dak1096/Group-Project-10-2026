# Module Gamification (Người 4)

XP ledger bất biến, level, streak, huy hiệu, bảng xếp hạng tuần, nhiệm vụ ngày, nhắc streak và thưởng luyện nói.
Node.js (CommonJS), lõi không phụ thuộc thư viện ngoài. Đặt trong `backend/` vì `docker-compose.yml` build backend với context `./backend`
(thư mục ở gốc repo sẽ không vào image).

## Chạy test

```bash
npm test                  # repo bộ nhớ + Redis giả, chạy mọi nơi (Node >= 20)
npm run test:pg           # Postgres 16 + Redis 7 thật qua phiên psql (xem test/helpers.js)
node scripts/check-schema-drift.js   # prisma/gamification.prisma khớp prisma/gamification.sql
GAMIF_BACKEND=prisma node --test --test-concurrency=1 "test/*.test.js"   # Prisma Client thật, xem bên dưới
```

## Kiến trúc

| File | Vai trò |
|---|---|
| `src/service.js` | Consumer sự kiện (mỗi sự kiện = một giao dịch), job, hàm đọc cho API |
| `src/ledger.js` | Sổ cái append-only, trần ngày, dòng bù trừ |
| `src/streak.js`, `src/dates.js` | Streak/freeze và ngày địa phương (hàm thuần, tính theo ngày lịch) |
| `src/leaderboard.js` | Postgres (nguồn sự thật) + Redis Sorted Set (đọc nhanh) + reconcile |
| `src/quests.js`, `src/badges.js`, `src/pronunciation.js` | Nhiệm vụ, huy hiệu JSON, quy tắc "đạt" |
| `src/api.js` | Handler + `registerRoutes` (mặc định dưới `/api`, vì Caddy không cắt tiền tố) |
| `src/jobs.js` | Job định kỳ: phát outbox, nhắc streak, chốt ngày |
| `src/adapters/pg-repo.js` | Repo Postgres dùng Prisma `$queryRaw/$executeRaw` |
| `src/adapters/memory-repo.js`, `fake-redis.js` | Bản bộ nhớ cho test |
| `prisma/gamification.prisma`, `gamification.sql`, `xp_ledger_append_only.sql` | Model, DDL tham chiếu, trigger chặn sửa/xóa sổ cái |
| `openapi.gamification.yaml` | Đoạn OpenAPI để Người 3 gộp, Người 5 dựng mock |
| `config/*.json` | Mọi con số (XP, trần, ngưỡng) và huy hiệu |

Quyết định thiết kế đáng biết:
- **Một sự kiện = một giao dịch Postgres**: khóa advisory theo người dùng, đánh dấu đã xử lý, ghi sổ cái, streak, huy hiệu, outbox. Lỗi giữa chừng thì rollback toàn bộ (kể cả dấu "đã xử lý") nên giao lại vẫn đúng một lần. Khóa theo người dùng giữ trần 300 XP/ngày, streak và combo nhất quán khi có nhiều consumer.
- **Redis cập nhật sau commit** và lỗi Redis (ví dụ đầy `maxmemory` với `noeviction`) chỉ ghi log, không làm mất XP. `leaderboard.reconcile(weekId)` dựng lại từ bảng `leaderboard_weekly`. API trả 503 gọn khi Redis đọc lỗi.
- **Sổ cái chỉ ghi thêm**: hủy/sửa kết quả = dòng âm có `ref_event_id` + ZINCRBY; mỗi dòng gốc bù trừ tối đa một lần. Trigger SQL chặn UPDATE/DELETE.
- **Học viên cá nhân** (chưa thuộc trung tâm/lớp): `tenant_id`/`class_id` để trống được; chỉ có bảng toàn hệ thống.
- Phạm vi bảng xếp hạng lấy từ phiên đăng nhập, không tin tham số từ client (cách ly tenant). Hiển thị nickname hoặc `Learner-xxxx`, không bao giờ lộ tên thật.

## Đã kiểm chứng và chưa kiểm chứng

Đã chạy (52 test, đạt cả hai chế độ): repo bộ nhớ, và Postgres 16.15 + Redis 7.0 thật (SQL, giao dịch, rollback, UNIQUE, ON CONFLICT, trigger append-only, sorted set, lỗi Redis, 52/52).
Ước lượng Redis đo thật: 5000 người dùng x 3 bảng (toàn hệ thống, trung tâm, lớp) ≈ 1,8 MB mỗi tuần; giữ 3 tuần ≈ 5,6 MB trên giới hạn 96 MB.

**Chưa kiểm chứng:**
- Phần gắn kết Prisma Client (môi trường làm việc không cài được gói). Bộ test dùng `test/support/psql-shim.js` mô phỏng `$queryRaw/$executeRaw/$transaction` bằng psql thật, nên SQL đã chạy thật nhưng kiểu trả về của Prisma (BigInt, Date, JSON) và cách Prisma gửi tham số thì chưa. Mã đã viết tránh các chỗ hay lệch (ép kiểu `::int/::bigint/::timestamp/::jsonb`, đọc số qua `Number()`, thời gian qua `to_char`), nhưng cần chạy `GAMIF_BACKEND=prisma` trên máy nhóm để chắc chắn.
- Tranh chấp thật giữa nhiều consumer chạy song song (khóa advisory chỉ được dùng, chưa được thử đua).
- Workflow CI mới (`gamification-test`) chưa chạy trên GitHub Actions; các lệnh trong đó đã chạy local.
- `prisma validate` / `prisma migrate dev` chưa chạy (xem bước ghép bên dưới).

## Ghép vào backend (khi repo backend có mặt)

1. Dán các model trong `prisma/gamification.prisma` vào `backend/prisma/schema.prisma` (hoặc dùng schema nhiều file nếu bản Prisma hỗ trợ), chạy `npx prisma migrate dev --name gamification`, rồi **nối nội dung `prisma/xp_ledger_append_only.sql` vào cuối file `migration.sql` vừa sinh**.
2. Chạy lại `node scripts/check-schema-drift.js` và `GAMIF_BACKEND=prisma ...` (với `docker-compose.dev.yml` đã mở Postgres/Redis trên 127.0.0.1; đặt `DATABASE_URL` và `REDIS_URL` trỏ vào đó).
3. Trong server và worker:

```js
const { PrismaClient } = require('@prisma/client');
const Redis = require('ioredis');
const { createGamification, registerRoutes, startJobs } = require('./gamification/src');
const { PgRepo } = require('./gamification/src/adapters/pg-repo');

const g = createGamification({ repo: new PgRepo(new PrismaClient()), redis: new Redis(process.env.REDIS_URL), flags: tenantFlags });
registerRoutes(app, g.handlers, requireAuth);                 // requireAuth gán req.auth = { userId, tenantId, classId }
await g.service.dispatch(event.type, event.payload);          // mỗi sự kiện nhận được
startJobs({ service: g.service, publish: (e) => xaddToStream(e) });   // trong worker.js, đúng một bản worker
```

## Hợp đồng sự kiện (phần đã giả định, cần người sở hữu xác nhận)

Mọi sự kiện có `event_id`, `user_id`, `tenant_id` (có thể null), `class_id` (có thể null), `occurred_at` (ISO), tùy chọn `user_tz` (IANA).

| Sự kiện | Người phát | Trường module cần |
|---|---|---|
| `answer.graded` | 3 | `question_id`, `correct`, `kc_ids[]`, tùy chọn `previously_wrong` |
| `attempt.submitted` | 3 | `mode` (PRACTICE), `total_questions`, `correct_count` |
| `mastery.updated` | 1 | `kc_id`, `kc_type`, `kc_name`, `mastery`, `is_due_review` hoặc `reason_code: "DUE_REVIEW"`, `correct`, tùy chọn `weak_phonemes[]` |
| `pronunciation.scored` | 3 | `item_id`, `audio_hash`, `audio_quality_ok`, `sentence_score`, `words[{score,color?}]`, `errors[{confident,on_target_sound}]`, tùy chọn `item_phonemes[]` |
| `chat.answered` | 2 | chỉ các trường chung |
| `result.adjusted` | 3 | `ref_event_ids[]` (hoặc `ref_event_id`) |

Module phát (qua outbox): `xp.awarded`, `badge.unlocked`.

## Cần chốt với nhóm

**Người 3 (backend)**
1. Cấu trúc backend, framework (Express?), CommonJS hay ESM, nơi gắn route và `worker.js`: git hiện chưa có thư mục `backend/`.
2. Phiên bản Prisma và cách ghép schema (một file hay nhiều file); chạy `migrate dev` và nối trigger vào migration (bước 1 ở trên).
3. Dạng `req.auth`; kiểu id của `users` (module lưu TEXT, không có khóa ngoại); học viên thuộc nhiều lớp thì `classId` là lớp nào.
4. Outbox: dùng bảng outbox chung của Người 3 hay `gamification_outbox` riêng; envelope và transport của sự kiện (Redis Streams? tên stream); `worker.js` ai viết.
5. Xác nhận các trường sự kiện trong bảng trên, nhất là `attempt.submitted` (có `total_questions`, `correct_count`), `result.adjusted` (sự kiện mới khi giáo viên hủy/sửa) và `pronunciation.scored` (lỗi có cờ `confident`, `on_target_sound`).
6. Mã lỗi chuẩn hóa: module đang trả `{error:{code,message}}`; gộp `openapi.gamification.yaml` vào OpenAPI chung.
7. Múi giờ người dùng nằm ở đâu: trong `users` của Người 3 (gửi kèm `user_tz`) hay trang cài đặt gọi vào module; mặc định đang là Asia/Ho_Chi_Minh.
8. Xóa tài khoản và sổ cái bất biến (Nghị định 13/2023): xóa hay ẩn danh hóa `user_id` trong `xp_ledger`? Trigger hiện chặn mọi sửa/xóa, cần một ngoại lệ có kiểm soát.

**Người 1:** thêm vào `mastery.updated`: `is_due_review` (hoặc `reason_code`), `correct`, `kc_type`, `kc_name`, `weak_phonemes`. Không có `correct` thì mọi lượt ôn đến hạn đều được +3.

**Người 2:** phát `chat.answered` cho +1 XP hỏi chatbot (hoặc nói rõ nguồn khác như `llm_usage`).

**Người 5:** dựa trên `openapi.gamification.yaml` để dựng mock; thông báo nhắc streak hiện chỉ được ghi vào bảng `notifications`, chưa có API đọc và chưa có kênh gửi (in-app, email Resend hay push): cần chốt rồi mới làm.

**Người 6 (DevOps)**
1. Redis: `maxmemory 96mb` + `noeviction` dùng chung cho hàng đợi sự kiện và bảng xếp hạng. Bảng xếp hạng chỉ tốn vài MB, nhưng Streams phải được cắt (MAXLEN) nếu không Redis đầy sẽ làm lỗi ghi.
2. Job chạy trong một bản worker (profile `worker`); nếu muốn chạy nhiều bản thì cần khóa job.
3. Chính sách dọn bảng `gamification_processed_events` (hiện giữ mãi) và `pron_audio_hashes`.
4. Có muốn thêm job CI tích hợp (service container Postgres + Redis, `GAMIF_PSQL_DIRECT=1`, `npm run test:pg`) hay không.

**Cả nhóm (nghiệp vụ, hiện đang chọn mặc định)**
- Trần 300 XP/ngày đã gồm XP phát âm (phát âm còn có trần riêng 100): đúng ý chưa.
- Chỉ chế độ `PRACTICE` được XP phiên và tính streak (placement, thi thử thì không): đúng ý chưa.
- Cách hiểu level: bắt đầu level 1 ở 0 XP, lên level n+1 khi đủ 100 x n^1.5 XP tích lũy.
- Huy hiệu đã mở và combo luyện nói không bị thu hồi khi giáo viên bù trừ XP.
- Bảng "toàn hệ thống" gộp cả học viên cá nhân và mọi trung tâm (chỉ hiển thị nickname).
- "Sửa được câu từng sai" tính theo câu (`question_id`), bất kể phiên bản câu hỏi.
- Ôn từ vựng đúng lịch được +3 chỉ khi trả lời đúng (nếu Người 1 gửi `correct`).
