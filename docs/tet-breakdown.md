# Vua Tiếng Việt — Đại Chiến Tết 2027 (TET-01..TET-05)

Gameshow tiếng Việt cho 2 đội (mỗi đội 3–5 người) và 1 MC, chơi offline
trên 1 laptop nối TV/máy chiếu, 35–45 phút, 5 vòng / 30 câu, tối đa 700
điểm. Nguyen chốt ngày 2026-12-07 ~22:22 +07: làm thành **1 tab của app
Company Poker Club hiện tại** (route `/tet`, nav "Tết 2027"), không làm
project riêng. Issue GitHub #79..#83.

## Quy ước chốt (khác PRD gốc)

- Dùng sẵn Next.js/React/TS/Tailwind của `apps/web`; không thêm
  Framer Motion — animation bằng CSS.
- Tab nằm trong app shell (đăng nhập như các tab khác); bản thân game
  không cần tài khoản người chơi riêng, không backend, state lưu
  localStorage.
- Vòng 3 dùng gợi ý SVG nội tuyến thay ảnh binary.
- Theme đỏ–vàng chỉ trong phạm vi tab Tết (CSS module riêng), không đổi
  token poker ở `globals.css`.

## Luật chốt

- V1 Khởi động: 10 câu × 10 điểm, 10 giây/câu.
- V2 Xáo chữ: 5 × 20 điểm, 20 giây.
- V3 Đuổi hình bắt chữ: 5 × 20 điểm, 20 giây.
- V4 Đấu trí ngày Xuân: 5 × 30 điểm, 20 giây.
- V5 Chung kết: 5 × 40 điểm, 30 giây — hai đội cược bí mật tối đa bằng
  điểm đang có (đúng cộng, sai trừ), điểm không xuống dưới 0.
- Điểm cơ bản tối đa 650; PRD ghi tối đa 700 (tính thêm cược vòng chung kết).

## Task

### TET-01 — Tab mới + Welcome + Setup — Issue #79

- Status: **qa-passed** (2026-12-08) — dev commit `7249a30`, QA issue #85 đã đóng.
- Route `apps/web/src/app/tet/page.tsx` (pattern `connection()` +
  `<Suspense>` như dashboard) + tab "Tết 2027" trong `SiteNav`.
- Component `apps/web/src/components/TetGame.tsx`: Welcome (tiêu đề,
  nền đỏ đậm ánh vàng, nút BẮT ĐẦU + xem luật chơi) → Setup (tên 2 đội,
  mặc định "Đội Mâm Ngũ Quả" / "Đội Bánh Chưng", tên MC không bắt buộc)
  → màn sẵn sàng (lobby placeholder — sân khấu ở TET-04). Tab yêu cầu
  đăng nhập như các tab khác (hiện form SignIn khi chưa có `cpc_token`).
- Theme đỏ–vàng scoped: `TetGame.module.css` (không chạm token poker).
- Lib thuần `apps/web/src/lib/tet/setup.ts`: tên mặc định, normalize /
  validate / serialize / parse setup (localStorage key `tet-setup-v1`,
  TET-02 khôi phục cùng key), cấu hình 5 vòng (`TET_ROUNDS`, 30 câu,
  650 điểm cơ bản). Test mới `apps/web/test/tet-01.test.ts` (13 test).
  QA (2026-12-08, issue #85, **ĐẠT**): `npm test` 428/428 (gồm 13 kiểm
  chứng biên độc lập `qa-tet01-checks.test.ts`, giữ lại làm regression),
  lint 0 errors, typecheck pass, `next build` pass; live bằng trình
  duyệt thật: nav → Welcome → Setup → màn sẵn sàng, trùng tên bị từ
  chối, refresh khôi phục setup, Dashboard/Tournaments không đổi.
  localStorage hỏng: `parseSetup` trả null, component giữ tên mặc định
  (code + unit test — trình duyệt QA không có DevTools console).

### TET-02 — Game engine (state machine, timer, tính điểm) — Issue #80

- Status: **qa-passed** (2026-12-08) — dev commit `5c6790c`, QA issue #86 (đã đóng, ĐẠT).
- Engine thuần `apps/web/src/lib/tet/engine.ts` (không gọi API, không
  React/DOM): state machine Ready → QuestionVisible → TimerRunning →
  Answering/TimeUp → AnswerReveal → Scoring → Ready … → RoundOver →
  Ready … → GameOver; `nextQuestion` chỉ chạy từ `scoring` nên không
  chuyển câu khi chưa xác nhận kết quả; `applyScore` idempotent
  (cờ `scored`) nên không cộng điểm 2 lần một câu; `undoLastScore`
  hoàn tác lần cộng/trừ gần nhất, khôi phục đúng điểm nhờ log lưu cả
  delta đã clamp ở sàn 0 (TET-05 dùng cho nút hoàn tác).
- Chế độ từng vòng: V1/V3 `buzzSteal` (trả lời sai → đội còn lại cướp
  lượt với timer mới đủ thời lượng vòng, đội đã sai không buzz lại);
  V2 `bothAnswer` (hai đội trả lời độc lập, mỗi đội đúng đều được
  điểm); V4 `alternate` (đội được chỉ định luân phiên A/B/A… theo
  `questionIndex`, sai thì hết câu, không cướp lượt); V5 `betting`
  (`placeBet` ở phase `ready`, clamp 0..điểm đang có; đúng cộng cược,
  sai hoặc không trả lời trừ cược, điểm không xuống dưới 0).
  MC chọn đội trả lời trực tiếp bằng `assignAnswering` (TET-05).
- Timer dựa trên timestamp thực (`deadlineMs`, `remainingMs(now)`,
  `pause/resume`): lag/chuyển tab không lệch; hết giờ chỉ khi
  `now >= deadlineMs`.
- Lưu tiến trình: `serializeGame`/`parseGame`, localStorage key
  `tet-game-v1` (setup vẫn key `tet-setup-v1`); parse hỏng → null;
  deadline đã qua khi mở lại trang → còn 0 ms, UI gọi `expireTimer`
  để chuyển `timeUp`. `resetGame` tạo lại trận mới cùng setup — UI
  phải hỏi MC xác nhận trước (TET-05).
- Test mới `apps/web/test/tet-02.test.ts` (35 test): chuyển trạng
  thái, tính điểm từng vòng (kể cả cược V5 và cướp lượt), timer
  timestamp, không cộng điểm trùng, hoàn tác, khôi phục sau refresh,
  chơi trọn 30 câu → gameOver + người thắng. Kiểm chứng: `npm test`
  463/463, lint 0 errors, typecheck pass, `next build` pass (route
  `/tet`). Trong lúc dev sửa 1 lỗi tự phát hiện: `recordAnswer` khi
  cả hai đội đã trả lời chuyển sang `answerReveal` nhưng chưa tính
  `pendingScores` — đã tách helper `pendingScoresForAnswers` dùng
  chung với `revealAnswer`.
- QA (2026-12-08, issue #86, **ĐẠT**): `npm test` 491/491 (gồm 28
  kiểm chứng biên độc lập `qa-tet02-checks.test.ts`, giữ lại làm
  regression), lint 0 errors, typecheck pass, `next build` pass.
  Không sửa code dev; chỉ thêm file test QA + ghi qa-passed vào docs.

### TET-03 — Bộ 30 câu hỏi Tết — Issue #81

- Status: **qa-passed** (2026-12-08) — QA issue #87 (đã đóng).
- File dữ liệu `apps/web/src/lib/tet/questions.ts` (type `Question` theo
  PRD §5.4: id, roundId, type, question, answer, explanation, options?,
  points, duration; thêm `category` cho tỷ trọng §9, `scrambled` cho
  V2, `svgHint` cho V3) + helper `questionsForRound`/`getQuestion`;
  đủ 30 câu đúng số lượng/điểm/thời gian từng vòng (10+5+5+5+5);
  tỷ trọng §9 thực tế: từ vựng 6, thành ngữ/tục ngữ 6, văn hóa/phong
  tục 9, chơi chữ/câu đố mẹo 6, ca dao/câu đối/văn học 3 (trong dung
  sai ±1 câu; dev ghi nhầm 7/8, QA đã đính chính); V2 xáo chữ kiểm tra
  đúng đa tập chữ cái của đáp án (đã sửa 2 lỗi dữ liệu tự phát hiện:
  "Mai" dùng A thường không phải Á, "Lì xì" có hai chữ ì); V3 gợi ý
  SVG nội tuyến (bánh chưng, hoa đào, lì xì, mâm ngũ quả, câu đối),
  không chứa đáp án; V4/V5 trắc nghiệm 4 lựa chọn, đáp án nằm trong
  options; mọi câu có đáp án + giải thích cho MC, độ khó tăng dần
  trong từng vòng; test mới `apps/web/test/tet-03.test.ts` (14 test).
  Kiểm chứng: `npm test` 505/505, lint 0 errors (2 warning cũ),
  typecheck pass, `next build` pass (route `/tet`). Lưu ý: 1 lần chạy
  full suite test XB-04 fail thoáng qua do timing (flaky đã biết),
  chạy lại pass 505/505.
- QA #87 (2026-12-08): **QA ĐẠT** — `npm test` 514/514 (gồm 9 kiểm
  chứng biên độc lập mới `qa-tet03-checks.test.ts`), lint 0 errors,
  typecheck pass, `next build` pass. QA sửa 2 lỗi nội dung: (1) v4-q04
  gán câu đối dân gian "Thịt mỡ, dưa hành..." cho Nguyễn Công Trứ
  (sai) → đổi sang câu đối tương truyền của Nguyễn Công Trứ ("Tối ba
  mươi, co cẳng đạp thằng Bần ra cửa / Sáng mồng một, giơ tay bồng
  ông Phúc vào nhà"); (2) v5-q05 trích sai câu thơ → sửa theo đúng
  câu trong bài thơ chúc Tết Giáp Ngọ 1954 của Hồ Chí Minh ("Năm
  mới, thắng lợi càng mới, thành công càng nhiều").

### TET-04 — Sân khấu (stage UI) — Issue #82

- Status: **todo**.
- Màn hình sân khấu: tên game + vòng, bảng điểm 2 đội, thẻ câu hỏi,
  đồng hồ đếm ngược, hiệu ứng đúng/sai, animation chuyển câu/vòng, màn
  tổng kết vòng, màn chung kết công bố "VUA TIẾNG VIỆT 2027" (pháo giấy
  CSS); fullscreen; tối ưu 1920x1080; không lộ đáp án trước khi MC mở;
  âm thanh đúng/sai/chiến thắng bằng Web Audio API tổng hợp.

### TET-05 — Bảng điều khiển MC (host panel) — Issue #83

- Status: **todo**.
- Panel MC thu gọn được trong tab `/tet`: chọn câu, bắt đầu/dừng/reset
  timer, chọn đội trả lời, mở đáp án, xác nhận đúng/sai + cộng điểm,
  chuyển quyền/cướp lượt, chuyển câu/vòng, kết thúc game; hoàn tác lần
  cộng/trừ gần nhất; không cộng điểm 2 lần một câu; phím tắt (Space,
  phím số); panel + sân khấu chạy cùng 1 trình duyệt.
