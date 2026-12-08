# Xì rách — breakdown (XB-01..XB-08)

Bàn tự do, luân phiên làm cái — không phải bot cái, không phải giải đấu.
Nguyen chốt ngày 2026-12-07 ~21:23 +07. Issue GitHub #66..#73.

## Luật chốt

- Cái rút khi < 16, dằn từ 16 trở lên.
- Thắng thường 1:1 (nhận 2× cược), hòa hoàn cược.
- Xì dách (A + 10/J/Q/K), ngũ linh (5 lá ≤ 21), xì bàn (2 lá A): 2:1 (nhận 3× cược).
- Làm cái cần chip tại bàn ≥ 5× maxBet; quyền cái xoay theo chiều kim đồng
  hồ mỗi ván (ghế tiếp theo đủ chip, bỏ qua người không đủ).
- Buy-in: chip ví → ghế; rời bàn: trả chip ghế → ví.

## Task

### XB-01 — DB cho xì rách (bàn, ghế, ván, hành động) — Issue #66
- Status: **qa-passed** (2026-12-07, QA issue #74) — xem `docs/task-breakdown.md`.
- Model Prisma: `BlackjackTable` (id, name, status, minBet, maxBet,
  maxPlayers=6, currentDealerSeatNumber, currentHandId, createdById,
  createdAt), `BlackjackSeat` (tableId, userId, seatNumber, chipBalance,
  isActive), `BlackjackHand` (tableId, handNumber, dealerUserId,
  dealerCards Json, status, startedAt, completedAt),
  `BlackjackHandPlayer` (handId, userId, cards Json, bet, status, result,
  payout), `BlackjackAction` (handId, userId, actionType, amount,
  sequence). Enum: `BlackjackTableStatus` (OPEN/PLAYING/CLOSED),
  `BlackjackHandStatus` (BETTING/PLAYING/DEALER_PLAY/SETTLED/CANCELLED),
  `BlackjackActionType` (BET/HIT/STAND/DEAL/SETTLE),
  `BlackjackPlayerStatus`
  (BETTING/PLAYING/STAND/BUST/BLACKJACK/FIVE_CARD/DONE).
- Migration `20261207213000_xb01_blackjack_tables`; `chipBalance` không âm
  (CHECK constraint như DB-02).

### XB-02 — Engine xì rách thuần (chia bài, tính điểm, settle) — Issue #67
- Status: **qa-passed** (2026-12-07, QA issue #77) — xem `docs/task-breakdown.md`.
- File mới `apps/server/src/blackjack-engine.ts`: bộ bài 52 lá, xào, chia;
  tính điểm (A = 1 hoặc 11, có lợi nhất); nhận diện xì dách, xì bàn,
  ngũ linh, quắc (> 21). Luật cái: rút < 16, dằn ≥ 16. Hàm settle so từng
  người chơi với cái theo bảng trả ở trên; cái quắc thì mọi người chơi
  chưa quắc đều thắng; cái xì dách thắng mọi tay không phải xì dách.
- Pure function, không chạm DB/WS để test dễ.

### XB-03 — API bàn xì rách + đặt cược + luân phiên làm cái — Issue #68
- Status: **qa-passed** (2026-12-07) — QA issue #78 đã đóng (QA đạt).
- REST: `POST /api/blackjack/tables`, `GET /api/blackjack/tables`,
  `GET /api/blackjack/tables/:id`, `POST .../join` (buy-in ví → ghế),
  `POST .../leave` (trả chip ghế → ví), `POST .../topup` (nạp thêm ví
  → ghế, cho người có chip < minBet), `POST .../bet` (minBet–maxBet).
- Luân cái: mỗi ván ghế cái chuyển sang người tiếp theo theo chiều kim
  đồng hồ; cần chip ≥ 5× maxBet, không đủ thì tự bỏ qua; người mở cược
  không làm cái ván đó (cái không đặt cược); chip < minBet phải nạp thêm
  hoặc rời bàn. Ví chip chung `User.chipBalance` (mặc định 10.000, CHECK
  ≥ 0). Auth + validation + idempotency (cược trùng hoàn lại, join/leave
  trùng không trừ/hoàn 2 lần) + audit log như các API poker.

### XB-04 — WebSocket gameplay xì rách — Issue #69
- Status: **qa-passed** (2026-12-07) — QA issue #84 đã đóng. QA sửa 3 lỗi
  nhỏ: bài cái chỉ lật ở SETTLED (không lộ ở `action_updated` khi phase
  DEALER_PLAY), snapshot `blackjack:reconnect` mang deadline mới (cấp
  lượt mới trước khi gửi snapshot), `value` của cái tính đủ bài khi
  người xem là chính cái. 12 kiểm chứng biên độc lập giữ lại ở
  `apps/server/test/qa-xb04-checks.test.ts`.
- WS events trên gateway hiện có, room riêng `blackjack-table:<id>`
  (tách khỏi room poker `table:<id>`): `blackjack:join_table` /
  `leave_table` (snapshot riêng `blackjack:state` — chỉ bài của mình,
  bài cái úp 1 lá, người khác chỉ thấy số lá + status),
  `blackjack:deal` (người ngồi bàn bất kỳ hoặc admin; hết 20s đặt cược
  tự chia), `blackjack:action` hit/stand (ack mang view riêng để thấy
  lá vừa rút, room nghe `blackjack:action_updated` view công khai +
  state riêng từng socket; idempotency key như `game:action`),
  `blackjack:reconnect` (snapshot mới nhất, fresh turn nếu deadline
  đã trôi, grace 60s như poker; `blackjack:player_disconnected` /
  `player_reconnected`). Cái tự chơi cuối ván (rút < 16, dằn ≥ 16),
  settle theo XB-02 rồi broadcast `blackjack:hand_completed` (lật hết
  bài + results + payouts). Timer: đặt cược 20s (arm từ route REST bet
  qua hook `blackjackEvents`, lazy-arm khi join), mỗi lượt 20s (hết giờ
  tự dằn, `timeout: true`; rút bài không gia hạn lượt; người kế được
  lượt mới). Live hand chỉ ở memory (`blackjack-game.ts`, như
  `HandState` poker); deal/settle ghi xuống DB qua store mới
  (`openHand`/`deal`/`recordAction`/`settle`, cả 2 store): settle
  idempotent (settle lần 2 không động chip), trả payout về ghế, cái
  nhận net (bets − payouts, floor 0 — người chơi luôn được trả đủ),
  bàn về OPEN, hand SETTLED + completedAt, action DEAL/HIT/STAND/
  SETTLE. Test mới `blackjack-04.test.ts` (12 test, deck cố định qua
  seam `blackjackDeck`).

### XB-05 — Web UI bàn xì rách — Issue #70
- Status: **qa-passed** (2026-12-08), QA #90 đã đóng (QA commit `85cb9c3`).
- Trang `/blackjack`: danh sách bàn mở + tạo bàn. Trang
  `/blackjack/[id]`: bàn chơi tái dùng khung `PokerTable.tsx`/`game-room`,
  bài cái (1 lá úp), bài từng người chơi, ghế cái có badge, thanh đặt
  cược (slider min–max), nút Rút / Dằn, đồng hồ lượt 20s. Dùng chung
  `lib/session.ts` + WS client hiện có; UI tiếng Anh như poker.
- Đã làm: lib `apps/web/src/lib/blackjack-table.ts` (15 test
  `apps/web/test/xb-05.test.ts`); component `BlackjackTable.tsx` +
  `BlackjackLobby.tsx`; route `/blackjack`, `/blackjack/[id]`; mục
  "Blackjack" trong `SiteNav`. Sửa trong lúc dev: gateway push
  `blackjack:state` ngay sau REST bet + snapshot ưu tiên open hand
  sau settle (2 test mới `blackjack-04.test.ts`); cho cược lại ở
  SETTLED và chỉ Deal khi BETTING (hết kẹt bàn sau settle); form
  buy-in khi vào bàn chưa ngồi; tách busy state Bet/Top up/Join/
  Leave; feed ghi cược của người khác (`newBettors`).
- Kiểm chứng: `npm test` 628/628, lint 0 errors, typecheck pass,
  `next build` pass. Live bằng trình duyệt thật 4 ván (nguyen +
  alice + bob): cược/deal/Hit/Stand/kết quả đều chạy, bài cái 1
  ngửa + 1 úp, bài người khác chỉ lộ sau khi lật, chip bảo toàn.
  Dữ liệu test đã dọn (ví về 10.000, 0 bàn, 0 ván).
- QA #90 ĐẠT (2026-12-08): `npm test` 650/650 (22 kiểm chứng biên
  độc lập mới `qa-xb05-checks.test.ts`), lint 0 errors, typecheck
  pass, build pass. Live 4 ván (bàn "XB-05 QA Table"): buy-in form
  khi chưa ngồi, cược/Deal + đếm ngược 20s, auto-stand với feed
  "(auto-stand — time expired)", form cược hiện lại ngay sau settle,
  feed báo cược ván mới, chip bảo toàn 30.000. QA sửa 2 lỗi nhỏ
  (commit `85cb9c3`, có regression test): `newBettors` bỏ sót cược
  ván mới; `mergePublicHand` lấy tổng công khai đè tổng riêng của
  nhà cái (4♥ 6♠ hiện "4") — nay giữ tổng riêng đến khi lật bài.

### XB-06 — Chip + lịch sử ván xì rách — Issue #71
- Status: qa-passed (QA #91 đóng 2026-12-08).
- Nối ví chip chung: buy-in/rời bàn (XB-03) và settle từng ván (XB-04)
  đều ghi giao dịch rõ ràng, không để chip âm, không mất chip khi server
  restart giữa ván (settle idempotent). Lịch sử ván:
  `GET /api/blackjack/tables/:id/history` + xem lại một ván. Thống kê cá
  nhân: số ván, thắng/thua/hòa, tổng lời/lỗ, số lần xì dách/ngũ linh.
- Dev 2026-12-08: store thêm `listHandHistory` / `getHandDetail` /
  `playerStats` (cả in-memory + Prisma; chỉ ván SETTLED mới vào lịch
  sử, ván đang mở trả 404 để không lộ bài); route mới
  `GET /api/blackjack/tables/:id/history` (phân trang limit 1–100, mặc
  định 20), `GET .../history/:handId` (replay + action log theo
  sequence), `GET /api/blackjack/me/stats` (`?tableId=` tùy chọn);
  gateway ghi audit `blackjack.hand.settle` (actor `system`, chỉ khi
  settle thật — replay không ghi thêm); in-memory store nay ghi cả
  action BET (khớp Prisma). Web: panel "Your stats at this table" +
  "Hand history" (10 ván mới nhất, bấm để replay bài + action log) ở
  `BlackjackTable.tsx`, refresh sau mỗi settle. Test mới
  `blackjack-06.test.ts` (2 test): 2 ván (1 qua WS + 1 qua store),
  bảo toàn chip 40.000 qua join/bet/settle/leave, settle lại không
  động chip + không thêm lịch sử, stats đúng từng người, audit settle
  đủ chi tiết. `npm test` 652/652, lint 0 errors, typecheck pass,
  `next build` pass.

### XB-07 — Bảng xếp hạng xì rách riêng — Issue #72
- Status: **qa-passed** (2026-12-08) — QA issue #92 đã đóng (QA ĐẠT).
- Model `UserBlackjackPoints` (userId, totalHands, totalWins,
  totalLosses, totalPushes, totalProfit, totalBet, totalPayout,
  blackjackCount, xiBanCount, fiveCardCount, handsDealt, bestHand) +
  tính điểm riêng, không trộn với `UserPoints`. Trang leaderboard xì
  rách + mục xì rách trong profile; xếp theo tổng lời (profit) rồi số
  ván thắng. Điểm chỉ tính từ ván đã settle xong.
- Dev 2026-12-08: migration `20261208060000_xb07_blackjack_points`;
  store thêm `getUserBlackjackPoints` / `listBlackjackLeaderboard`
  (cả in-memory + Prisma; settle cộng điểm trong cùng transaction,
  re-settle không cộng trùng, ván mở không tính; lợi nhuận làm cái
  không tính vào `totalProfit`, chỉ `handsDealt` — giống stats XB-06);
  route mới `GET /api/blackjack/leaderboard` (xếp profit desc rồi
  wins desc, `?department=` như board poker) +
  `GET /api/blackjack/me/points` (chưa chơi ván nào trả row 0, không
  404); aggregation `blackjackLeaderboard` trong `results.ts`; web:
  tab "Blackjack" trong `LeaderboardBoard` (bảng riêng: Profit/Hands/
  Wins/Losses/Pushes/Blackjack/Xì bàn/Ngũ linh/Dealt/Best hand) +
  mục "Blackjack" trong `ProfileView` (kèm link sang leaderboard);
  lib `formatBlackjackBestHand`; test mới `blackjack-07.test.ts`
  (2 test: điểm cộng đúng qua 2 ván settle + ván mở không tính +
  re-settle không trùng + leaderboard đúng thứ hạng qua HTTP;
  `bestHand` chỉ đi lên) + `blackjack-leaderboard.test.ts` (web).

### XB-08 — Chat trong bàn + admin xì rách — Issue #73
- Status: **qa-passed** (2026-12-08, dev commit `5c3ea24`, QA issue #93 đóng) — xem `docs/task-breakdown.md`.
- Chat trong bàn xì rách tái dùng `chat.ts` + `ChatMessage` hiện có (gắn
  theo `blackjackTableId`). Admin: đóng bàn (settle ván dở rồi đóng, trả
  chip), kick người chơi khỏi bàn, xem danh sách bàn đang mở.
  Mute/unmute trong bàn xì rách như poker (CHAT-02).
- Chat scope `blackjack` (room `blackjack-table:<id>`): chỉ người ngồi ở
  bàn (và admin xem bàn) mới gửi/nhận; history khi join/reconnect; mute
  per-room, rate limit + 500 ký tự như poker. Admin REST:
  `GET /api/admin/blackjack/tables` (kể cả CLOSED),
  `POST .../close` (hủy ván dở — hoàn cược về ghế — rồi hoàn ghế về ví,
  CLOSED; room nghe `blackjack:table_closed`), `POST .../kick` (hoàn ghế,
  từ chối khi có cược ở ván mở hoặc đang làm cái; room + socket bị kick
  nghe `blackjack:player_kicked`). Web: panel "Table chat" (nút
  Mute/Unmute cạnh từng tin nhắn, chỉ admin thấy) + mục "Admin
  controls" (Close table, Kick từng ghế) trong `BlackjackTable`, nút
  "Close table" ở `BlackjackLobby`. Test: `blackjack-08.test.ts`
  (server 6 + web 3) + `qa-xb08-checks.test.ts` (QA, 4 test);
  `npm test` 673/673 lúc QA xong.
