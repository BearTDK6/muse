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
  → màn sẵn sàng (nút "Bắt đầu trận đấu" mở sân khấu TET-04). Tab yêu cầu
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

- Status: **qa-passed** (2026-12-08) — dev commit `2731b79`, QA issue #88 (đạt, đã đóng; QA commit `c9dd23a`).
- Component `apps/web/src/components/TetStage.tsx` (presentational, chỉ
  đọc `TetGameState`): tên game + vòng, bảng điểm 2 đội (đội dẫn đầu
  viền vàng, đội đang trả lời viền sáng), thẻ câu hỏi theo từng loại
  (V1 câu hỏi mở, V2 ô chữ xáo trộn, V3 gợi ý SVG nội tuyến, V4/V5
  4 lựa chọn), đồng hồ đếm ngược lớn + thanh tiến trình (đỏ nhấp nháy
  ≤ 3 giây), hiệu ứng đúng (viền xanh + flash) / sai (rung), animation
  chuyển câu (`fadeSlideIn`, key theo `question.id`), màn tổng kết
  vòng (điểm từng đội + delta vòng + đội dẫn đầu + vòng tiếp theo),
  màn chung kết công bố "VUA TIẾNG VIỆT 2027" + tên đội thắng + pháo
  giấy CSS (48 mảnh, vị trí xác định — không `Math.random`).
- **Đáp án không bao giờ lộ trước khi MC mở:** stage chỉ render đáp
  án / giải thích / highlight lựa chọn đúng khi `phase` là
  `answerReveal`/`scoring` (`isAnswerRevealed` trong
  `apps/web/src/lib/tet/stage.ts`); cược V5 không hiện trên sân khấu.
- Âm thanh đúng/sai/chiến thắng bằng Web Audio API tổng hợp
  (`apps/web/src/lib/tet/sound.ts`: arpeggio đúng C5–C6, buzz sai
  A3→G3, fanfare thắng 6 nốt; schedule thuần để test được,
  `playTetSound` no-op khi không có `AudioContext`, không throw);
  phát 1 lần mỗi lần chuyển phase (`soundForTransition`), có nút
  bật/tắt âm thanh.
- Fullscreen: nút "Toàn màn hình" gọi
  `document.documentElement.requestFullscreen()` /
  `exitFullscreen()`, theo dõi `fullscreenchange`; tối ưu 1920×1080
  bằng `clamp()` (chữ câu hỏi tới 2.75rem, đồng hồ tới 4.5rem).
- `TetGame.tsx` nối stage vào màn "stage": khôi phục trận đang dở từ
  localStorage `tet-game-v1` (khớp setup) hoặc tạo mới, tick 100 ms
  (đồng hồ + tự hết giờ khi deadline qua), lưu trận mỗi lần đổi state.
- `apps/web/src/components/TetHostControls.tsx` — điều khiển MC **tạm**
  (TET-05 thay bằng panel đầy đủ): các nút gọi đúng 1 transition
  engine mỗi lần (hiện câu, chạy/dừng đồng hồ, giành quyền/chọn đội,
  đúng/sai, mở đáp án, chốt điểm, hoàn tác, câu/vòng tiếp theo, cược
  V5, kết thúc, chơi lại), thu gọn được, hiện đáp án "chỉ MC thấy".
- Test mới `apps/web/test/tet-04.test.ts` (22 test): schedule âm thanh,
  countdown, `timerFraction`, gating đáp án, `stageOutcome`,
  `soundForTransition` (không phát trùng), delta vòng, tên đội
  thắng/dẫn đầu, confetti xác định. Kiểm chứng: `npm test` 536/536,
  lint 0 errors (2 warning cũ), typecheck pass, `next build` pass
  (route `/tet`).
- Live bằng trình duyệt thật (2026-12-08 ~01:15–01:24 +07, tunnel
  `3ab53f90699510.app.lhr.life`): đăng nhập nguyen@pokerclub.demo OK;
  chơi trọn 30 câu qua 5 vòng — V1 10 câu (100–0), V2 xáo chữ
  (200–0), V3 SVG hint (300–0), V4 trắc nghiệm (390–30), V5 cược
  (490–0) → màn "VUA TIẾNG VIỆT 2027" + confetti; đồng hồ đếm đúng
  mọi vòng, không rò đáp án trước khi mở, highlight lựa chọn đúng
  chỉ sau khi mở. Hai mục **không xác minh được bằng trình duyệt
  headless** (kiểm chứng bằng code, để QA thử trên trình duyệt thật):
  (a) nút "Kết thúc trận đấu" dùng `window.confirm` — hộp thoại
  native bị headless tự đóng nên không thấy; kết thúc trận vẫn đạt
  được bằng cách chơi hết V5 (gameOver tự nhiên); TET-05 sẽ dùng
  hộp thoại xác nhận trong trang thay cho `window.confirm`;
  (b) fullscreen — bấm không lỗi nhưng headless không chuyển màn
  hình thật. Hai quan sát của trình duyệt KHÔNG phải lỗi (đúng luật
  TET-02 đã QA): V4 chỉ đội được chỉ định mới giành quyền được
  (luân phiên A/B), và V5 điểm chỉ đến từ cược (cược 0 → 0 điểm,
  không cộng 40 điểm cơ bản).
- QA #88 **ĐẠT** (2026-12-08 ~01:31–02:00 +07, QA commit `c9dd23a`):
  `npm test` 563/563 (27 kiểm chứng biên mới
  `qa-tet04-checks.test.ts`), lint 0 errors, typecheck pass,
  `next build` pass. Chơi trọn 30 câu bằng trình duyệt thật
  (390–100, cược V5 đúng cả cộng/trừ) + kiểm chứng lại 5 sửa chữa
  của QA: `forceExpireTimer` cho nút "Hết giờ", hint đội đã trả lời
  ở V2/V5 (`answeredTeams`), nút disable mờ đi, xác nhận 2 bước
  trong panel thay `window.confirm`, thông báo khi fullscreen bị
  từ chối, đồng hồ `timeUp` về 0. Fullscreen thật chưa xác minh
  được (trình duyệt thử nghiệm từ chối `requestFullscreen` — đã
  kiểm chứng bằng thông báo lỗi hiện đúng; handler gọi đúng API
  chuẩn, cần thử lại trên trình duyệt laptop thật).

### TET-05 — Bảng điều khiển MC (host panel) — Issue #83

- Status: **todo**.
- Panel MC thu gọn được trong tab `/tet`: chọn câu, bắt đầu/dừng/reset
  timer, chọn đội trả lời, mở đáp án, xác nhận đúng/sai + cộng điểm,
  chuyển quyền/cướp lượt, chuyển câu/vòng, kết thúc game; hoàn tác lần
  cộng/trừ gần nhất; không cộng điểm 2 lần một câu; phím tắt (Space,
  phím số); panel + sân khấu chạy cùng 1 trình duyệt.
