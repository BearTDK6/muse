# Development Task Breakdown — small issues

Source: PRD §14 (6-week roadmap) and the five follow-up deliverables named
in issue #1. Each item below is one small, reviewable GitHub issue:
title ready to paste, scope limited to one focused change, acceptance
criteria checkable without reading the whole PRD.

**Status: not yet created on GitHub** — this repo has no GitHub write
access from the agent yet, so this file is the source of truth until the
issues are created (see `SETUP-03`). When creating them, use the titles
verbatim and the `agent` label.

Conventions: `[Muse]` = dev task for the agent. A matching `[QA]` issue is
created after each dev task lands, per the repo workflow.

---

## SETUP — Foundation (Week 1)

### SETUP-01 — [Muse] Repo INIT: monorepo scaffold + poker-engine core
- **Status: done in #1** (branch `muse/issue-1-init`).
- Scope: workspaces, `packages/poker-engine` (deck, evaluator, seating,
  blinds, points) with tests, server `/health`, docs.
- Acceptance: `npm test` passes (20 tests); server answers `GET /health`.

### SETUP-02 — [Muse] Docker + CI: build, test, lint on every PR
- **Status: qa-passed** (dev commit `62f71df`, branch `muse/setup-02-docker-ci`, merged to `main` 2026-12-04; QA ĐẠT 2026-12-04 23:25 +07 — xem checkpoint `[QA] #2`).
- Scope: `Dockerfile` + `docker-compose.yml` (app + Postgres + Redis
  optional), GitHub Actions workflow running `npm test`.
- Acceptance: a PR with a failing test cannot merge; `docker compose up`
  starts the server and answers `/health`.
- Ghi chú dev: CI chạy lint + typecheck + test và job `docker`
  (build image + `compose up --wait` + curl `/health`). Không có docker
  daemon trong VM dev nên bước docker thật được kiểm bằng mô phỏng
  layout image (`npm ci --omit=dev` + chạy server, `/health` 200) và
  bằng job CI trên GitHub. Cần Nguyen bật branch protection trên
  `main` yêu cầu 2 check `test` và `docker` thì PR lỗi test mới thật sự
  không merge được (deploy key không set được repo setting này).

### SETUP-03 — [Muse] Create the GitHub issues from this breakdown
- Scope: create one GitHub issue per item in this file (titles verbatim,
  label `agent`), link each to #1, then mark this item done.
- Acceptance: every open item below exists as a GitHub issue; this file
  notes the created issue numbers. Blocked on: GitHub write access.

## WEB-01 — [Muse] Scaffold Next.js web app with design tokens
- **Status: qa-passed** (dev commit `4689725`, branch `muse/web-01-nextjs-web`, merged to `main` 2026-12-04; QA ĐẠT 2026-12-04 [QA] #3 nội bộ: `npm ci` + lint + typecheck + `next build` + `npm test` 20/20 từ clone sạch, dev server 5 route → 200, 4 token PRD §5.1 có trong CSS build, Inter qua `next/font/google`, CI run `47377757101` trên `main` `2c5069c` xanh cả 2 job).
- Scope: `create-next-app` in `apps/web` (TypeScript, Tailwind), Inter
  font, PRD §5.1 tokens (bg `#101713`, surface `#18231D`, primary
  `#267A54`, text `#D6E7DA`), app shell + navigation (Dashboard,
  Tournaments, Game Room, Leaderboard, Profile).
- Acceptance: `npm run dev` renders the shell; tokens applied; no dead
  placeholder pages beyond the shell.
- Ghi chú dev: Next 16.5 + Tailwind v4, App Router, `src/` dir; tokens
  qua `@theme` trong `globals.css` (đã kiểm trong CSS build);
  5 route đều 200 từ dev server, `next build` pass; các page dùng
  empty state trung thực (chưa có backend). Web chưa bake vào image
  Docker — follow-up khi có page có dữ liệu thật.

## DB — Database schema (Week 1)

### DB-01 — [Muse] Prisma schema: users + tournaments + registrations
- Scope: `users`, `tournaments`, `tournament_registrations` (unique
  `(tournament_id, user_id)`), enums for role/status; migration runs.
- Acceptance: migration applies cleanly on empty Postgres; unique email
  and unique registration enforced by the DB.
- Status: qa-passed — dev commit `622e3ef`, QA 2026-12-05 (clone sạch
  `main` `75dc3cc`, CI run `47383070774` success; migration deploy sạch
  trên Postgres trống, unique email/registration + FK enforced, `npm
  test` 27/27); issue GitHub #2 đã đóng, issue QA đã đóng.

### DB-02 — [Muse] Prisma schema: tables, seats, hands, game actions
- Scope: `poker_tables`, `table_seats` (unique seat per table),
  `hands`, `game_actions` (sequence per hand); chip balance check
  constraint (never negative).
- Acceptance: migration applies; constraints reject a duplicate seat and
  a negative chip balance.
- Status: qa-passed — QA 2026-12-05 (issue [QA] #30, đã đóng); dev commit
  `c413b40`, QA xác nhận trên clone sạch `main` `f35de1d`: `npm ci`,
  lint/typecheck/`db:validate` pass, `npm test` 35/35, migration deploy
  sạch trên Postgres 16 trống (DB-01 + DB-02, re-deploy idempotent);
  duplicate seat → 23505, negative chipBalance → 23514 (CHECK
  `TableSeat_chipBalance_non_negative`), duplicate action sequence /
  tableNumber / handNumber → 23505, FK user lạ → 23503, balance 0 được
  phép; server smoke `/health` 200, route lạ 404; CI run `47385675075`
  trên `f35de1d` success (cả 2 job); issue GitHub #3.

### DB-03 — [Muse] Prisma schema: results, points, chat, audit logs
- Scope: `tournament_results`, `user_points`, `chat_messages`,
  `blind_levels`, `audit_logs`.
- Acceptance: migration applies; results table prevents recording the
  same tournament result twice (unique `(tournament_id, user_id)`).
- Status: qa-passed — dev commit `8c383b4`; QA issue #31 đã comment
  kết quả + đóng (2026-12-05); migration
  `20261205102911_db03_results_points_chat_audit` (5 bảng + uniques +
  FK, gồm `BlindLevel.tournamentId` và `ChatMessage.tableId` nối về
  bảng cha), `npm test` 41/41 (6 test DB-03 mới), lint/typecheck/
  `db:validate` pass, deploy sạch trên Postgres 16 trống
  (DB-01+DB-02+DB-03, re-deploy idempotent); duplicate result /
  UserPoints / blind level → 23505, FK lạ → 23503, chat `tableId` NULL
  được phép; CI `47473982883` success; issue GitHub #4.

## AUTH — Authentication & users (Week 1)

### AUTH-01 — [Muse] Login with company email + JWT
- Scope: `POST /api/auth/login`, email whitelist check, JWT issue,
  `GET /api/users/me`.
- Acceptance: whitelisted email logs in; non-whitelisted email is
  rejected; `GET /api/users/me` requires a valid token.
- Status: qa-passed — dev commit `687f222`; QA issue #32 ĐẠT 2026-12-05 11:00 +07 (clone `/home/hatch/qa-db-02`, `main` `489a97c`): `POST /api/auth/login` (whitelist
  check, JWT HS256 via node:crypto, find-or-create user) + `GET
  /api/users/me` (Bearer required) live; 9 test AUTH-01 mới, `npm test`
  50/50, lint/typecheck pass; live trên Postgres 16 trống
  (`pokerclub_auth01_qa`): whitelisted login → 200 + JWT, `/me` → 200,
  non-whitelisted → 403 `not_whitelisted`, email sai → 400, `/me`
  không token/token rác/hết hạn → 401, disabled → 403
  `account_disabled`, login lần 2 không tạo user trùng; CI run
  `47475266452` trên `489a97c` completed/success; issue
  GitHub #5 (dev, đã đóng), #32 (QA, đã đóng).

### AUTH-02 — [Muse] User profile + nickname/avatar
- Scope: profile read/update, nickname + avatar URL, department field.
- Acceptance: a player can update nickname/avatar; email is immutable.
- Status: qa-passed — dev commit `8d2438e`; `PATCH /api/users/me`
  (fullName/nickname/avatarUrl/department, `null` clears, email ignored
  as immutable) + `GET /api/users/:id` (public profile, no email/status);
  validation 400, auth 401, unknown user 404; 6 test AUTH-02 mới,
  `npm test` 56/56, lint/typecheck pass, `db:validate` valid; live trên
  Postgres 16 trống (`pokerclub_auth02`): login → PATCH → 200, email
  không đổi dù gửi kèm trong body, `GET /me` + `GET /users/:id` đúng,
  nickname `null` xóa được và đã persist trong DB, nickname 31 ký tự →
  400, không token → 401, user lạ → 404; `docs/api-contract.md` §1.2.
  Issue GitHub #6 (dev, đã đóng), QA issue #33 ĐẠT 2026-12-05 11:03 +07
  (clone QA `/home/hatch/qa-db-02`, `main` `2d9ab6e`): `npm ci` pass,
  lint exit 0, typecheck exit 0, `db:validate` valid, `npm test` 56/56,
  migrate deploy sạch (DB-01+DB-02+DB-03) trên Postgres trống
  `pokerclub_qa_auth02`, re-deploy idempotent; live 26 check pass
  (PATCH/fullName/nickname/avatar/department, email/role/status
  immutable, `null` xóa field, 8 case validation → 400, 401/404,
  public profile không email/status, persist đúng trong DB);
  CI run `47476256818` trên `2d9ab6e` completed/success, cả 2 job xanh
  (run trên `9d2ba44` bị cancelled do push `2d9ab6e` supersede).

### AUTH-03 — [Muse] Admin user management (disable/enable)
- Scope: admin-only list users, disable/enable account; disabled users
  cannot log in.
- Acceptance: disabled user gets a clear login error; admin actions are
  written to `audit_logs`.
- Status: **dev-done** (commit `86e388f`, 2026-12-05 11:11 +07) — Issue
  GitHub #7 (dev, đã đóng); **qa-passed** (2026-12-05 11:18 +07, QA issue
  #34 đã comment kết quả + đóng).
- QA: clone `/home/hatch/qa-db-02` ở `main` `9a7afb0`: `npm ci` pass;
  lint exit 0, typecheck exit 0, `db:validate` valid; `npm test` 59/59;
  `prisma migrate deploy` sạch trên Postgres 16 trống
  `pokerclub_qa_auth03`, re-deploy idempotent; live 28/28 check pass
  (list + pagination, 403/401/400, disable → login 403
  `account_disabled`, audit `user.disable` đúng detail
  `previousStatus: ACTIVE`, re-enable → login 200 + audit
  `user.enable`, self-disable 403, no-op không ghi audit); CI run
  `47477175742` trên `9a7afb0` completed/success, cả 2 job xanh.
- Dev: `GET /api/admin/users` (admin-only, `?limit=` 1–100/`?offset=`,
  full user shape incl. email/status, total) + `PATCH
  /api/admin/users/:id/status` (`ACTIVE`/`DISABLED`; đổi status ghi
  `audit_logs`: action `user.disable`/`user.enable`, entity `User`,
  detail `{previousStatus, newStatus}`; no-op cùng status → 200 không
  ghi audit; admin không disable được chính mình → 403); login user
  disabled → 403 `account_disabled` (đã có từ AUTH-01); `AuditLogStore`
  mới (`src/audit.ts`: in-memory + Prisma, wire ở `index.ts`);
  `UserStore.listAll()` + `role?` khi create; `docs/api-contract.md`
  §1.3. Test mới `auth-03.test.ts` (3 test); `npm test` 59/59, lint/
  typecheck pass, `db:validate` valid; live trên Postgres 16 trống
  (`pokerclub_auth03`): disable → login 403, row audit đúng trong DB,
  re-enable → login 200, pagination, 403/401/400/404. Bug bắt được
  trong dev: `previousStatus` phải lưu trước `updateStatus` (in-memory
  store mutate record alias tại chỗ).

## TRN — Tournament system (Week 2)

### TRN-01 — [Muse] Admin tournament CRUD
- Scope: `POST/GET/PATCH /api/tournaments` with config from PRD §Module 02
  (name, max 20, starting chips 10,000, blinds, blind interval 10 min).
- Acceptance: admin creates a tournament with defaults; validation
  rejects max players > 20 or starting chips ≤ 0.
- Status: **qa-passed** (2026-12-05 11:33 +07) — Issue GitHub #8 (dev,
  đã đóng); QA issue #35 đã comment kết quả + đóng.
- Dev: `POST /api/tournaments` (admin-only, 201, PRD defaults
  20/10000/50/100/10, status DRAFT), `GET /api/tournaments` (paginated,
  oldest first, any authenticated user), `GET /api/tournaments/:id`,
  `PATCH /api/tournaments/:id` (admin-only, DRAFT-only → 409
  `tournament_not_editable` khi đã rời DRAFT; `status` không patch được,
  validation chạy trên giá trị đã merge nên `smallBlind` vượt `bigBlind`
  hiện tại cũng bị chặn). Không cần migration mới (bảng `Tournament` đã
  có từ DB-01). `TournamentStore` mới (in-memory + Prisma) +
  `updateStatus` dùng chung cho TRN-04/TRN-05; `docs/api-contract.md`
  §1.4. Test mới `apps/server/test/trn-01.test.ts` (5 test); root
  `npm test` 64/64; lint/typecheck pass.
- QA: **ĐẠT** (2026-12-05 11:33 +07, issue #35, clone đã được phép
  `/home/hatch/qa-db-02` ở `main` `3f07e6a`): `npm ci` pass (lần đầu lỗi
  postinstall `@prisma/engines` thiếu `@prisma/get-platform` do
  node_modules dở — xóa node_modules, `npm ci` lại thì pass); lint exit
  0, typecheck exit 0, `db:validate` valid; `npm test` 64/64; `prisma
  migrate deploy` sạch trên Postgres 16 trống `pokerclub_qa_trn01`
  (DB-01+DB-02+DB-03), re-deploy idempotent; live 49/49 check pass
  (create defaults/full → 201 đúng, 8 case validation → 400 và không ghi
  row, player 403/anon 401/bad token 401, list 2/total 2 + phân trang,
  get 200/404, PATCH 200/invalid 400/player 403/unknown 404, `status`
  trong body bị bỏ qua, PATCH sau REGISTRATION → 409
  `tournament_not_editable`; psql đúng 2 row); server smoke `/health`
  200, route lạ 404; CI run `47478092911` trên `3f07e6a`
  completed/success, cả 2 job xanh.

### TRN-02 — [Muse] Tournament registration (once per user)
- Scope: `POST /api/tournaments/:id/register`, capacity check (20 max),
  duplicate registration rejected, cancel before start.
- Acceptance: second registration returns a conflict, no duplicate row;
  21st registration is rejected when full.
- Status: **qa-passed** (2026-12-05 11:52 +07) — Issue GitHub #9 (dev,
  đã đóng); QA issue #36 đã comment kết quả + đóng. Dev commit `0848aba`,
  QA fix commit `3e36979` (sửa 2 lỗi typecheck do QA phát hiện, xem ghi chú
  QA bên dưới); `main` ở `3e36979` lúc QA xong (chưa gồm commit docs này).
- Dev: `POST /api/tournaments/:id/register` (201; đăng ký lần 2 → 409
  `already_registered`, đủ `maxPlayers` → 409 `tournament_full`, đăng ký
  khi đã CHECK_IN trở đi → 409 `registration_closed`), `DELETE
  /api/tournaments/:id/register` (hủy trước khi bắt đầu → 200, row giữ
  lại với status `CANCELLED`, ghế được giải phóng, đăng ký lại kích hoạt
  đúng row cũ; không có đăng ký active → 404 `registration_not_found`;
  hủy sau STARTING → 409 `registration_closed`), `GET
  /api/tournaments/:id/registrations` (active only, cũ nhất trước, kèm
  public profile từng player). Đăng ký mở khi DRAFT hoặc REGISTRATION
  (chưa có endpoint mở đăng ký riêng nên DRAFT đã nhận đăng ký); hủy
  được phép tới hết CHECK_IN. Không cần migration mới (bảng
  `TournamentRegistration` + unique `(tournamentId, userId)` đã có từ
  DB-01). `RegistrationStore` mới (in-memory + Prisma; `register` chạy
  trong transaction, unique constraint là backstop chống duplicate).
  `docs/api-contract.md` §1.5. Test mới `apps/server/test/trn-02.test.ts`
  (7 test, gồm đăng ký đủ 20 người rồi người thứ 21 bị 409); root
  `npm test` 71/71; lint/typecheck/`db:validate` pass. Live trên
  Postgres 16 trống `pokerclub_trn02`: migrate deploy sạch; 25/26 check
  pass (1 check đếm row toàn DB bị sai do chạy script 2 lần — mỗi
  tournament đúng 3 row, không duplicate); create maxPlayers=2,
  register 201, lần 2 → 409 `already_registered`, người thứ 3 → 409
  `tournament_full`, cancel → 200 rồi đăng ký lại 201 đúng row cũ,
  CHECK_IN → 409 `registration_closed`, cancel trong CHECK_IN 200,
  STARTING → cancel 409, anon 401/unknown 404.
- QA (2026-12-05 11:52 +07, clone `/home/hatch/qa-db-02` ở `main`
  `dfac1cf`): `npm ci` pass; lint exit 0 (đo đúng, không qua pipe),
  typecheck lúc đầu FAIL — phát hiện 2 lỗi dev: (1) CI run `47479441231`
  trên `dfac1cf` failure, job test fail ở bước typecheck, annotation
  `Parameter 'tx' implicitly has an 'any' type` tại `db.ts:218`; (2)
  typecheck local với client thật báo `db.ts:113` TS2322 (audit `detail`
  `Record<string, unknown>` không gán được cho Prisma Json input).
  Nguyên nhân gốc: `npm ci` chỉ để lại stub client (`PrismaClient: any`)
  vì postinstall generate không tìm thấy schema ở root monorepo — dưới
  stub, `$transaction` không có contextual type nên `tx` thành implicit
  any. QA đã sửa trong cùng lần chạy, commit `3e36979`: annotate
  `tx: Prisma.TransactionClient`, JSON round-trip cho audit `detail`,
  thêm bước `prisma generate` vào CI trước typecheck. Sau fix:
  typecheck exit 0 cả với client thật lẫn stub, lint 0, `npm test`
  71/71, `prisma migrate deploy` sạch trên Postgres 16 trống
  `pokerclub_qa_trn02` + re-deploy idempotent, live 53/53 check pass
  (đăng ký 201 đúng shape không lộ email, lần 2 → 409, đủ 20 người rồi
  người 21 → 409, cancel 200 + đăng ký lại đúng row cũ, cancel lần 2 →
  404, CHECK_IN → 409 / cancel trong CHECK_IN 200 / sau STARTING → 409,
  anon 401, tournament lạ 404, list total 20 + cũ nhất trước, đúng 23
  row trong DB không duplicate); server smoke `/health` 200, route lạ
  404; CI run `47480226341` trên `3e36979` completed/success, cả 2 job
  xanh. Bài học: đo exit code KHÔNG qua pipe (`$?` sau pipe là của
  `tail`); lần QA TRN-02 đầu đã đo sai lint/typecheck vì pipe.

### TRN-03 — [Muse] Waiting room + check-in + countdown
- Scope: waiting-room screen (participants, ready state, countdown),
  `POST /api/tournaments/:id/checkin`.
- Acceptance: only registered players can check in; countdown shows
  server time, not browser time.
- Status: **qa-passed** (2026-12-05 12:15 +07) — Issue GitHub #10 (dev,
  đã đóng), QA issue #37 (đã đóng). Dev commit `532f6ec`. QA: `npm ci`
  pass; lint exit 0, typecheck exit 0, `db:validate` valid; `npm test`
  77/77; `prisma migrate deploy` sạch trên Postgres 16 trống
  `pokerclub_qa_trn03` (DB-01+DB-02+DB-03), re-deploy idempotent; live
  43/44 check pass (check-in 200 đúng row, lần 2 → 409
  `already_checked_in`, chưa đăng ký/hủy → 409 `not_registered` không
  tạo row, đăng ký lại đúng row, CHECK_IN → 200, sau STARTING → 409
  `checkin_closed`, `serverTime` trong cửa sổ request, countdown
  3599726ms ≈ 3600s, counts 2/1/1/18, anon 401, tournament lạ 404, DB
  đúng 4 row không duplicate; 1 check "khớp startsAt" trong script QA
  fail do so sánh chuỗi — server trả `...29.285Z` (ms, Postgres
  timestamp(3)) thay vì `...29.285149Z` (µs) lúc gửi, cùng một thời
  điểm, không phải lỗi sản phẩm); web `next build` pass, `next start`
  trả `/tournaments/:id` 200 với shell; CI run `47481694915` trên
  `acc04b5` completed/success, cả 2 job xanh.
- Dev: `POST /api/tournaments/:id/checkin` (đăng ký active `REGISTERED`
  → `CHECKED_IN`, đúng row cũ; chưa đăng ký hoặc đã hủy → 409
  `not_registered`, không tạo row; check-in lần 2 → 409
  `already_checked_in`; sau STARTING → 409 `checkin_closed`; mở khi
  DRAFT/REGISTRATION/CHECK_IN), `GET /api/tournaments/:id/waiting-room`
  (tournament + `serverTime` là giờ server lúc trả response +
  `startsAt` + participants kèm public profile + `registeredCount` /
  `checkedInCount` / `total` / `seatsLeft`, cũ nhất trước). Countdown
  chạy theo giờ server: client lấy offset = `serverTime - Date.now()`
  mỗi lần fetch rồi tick `startsAt - (Date.now() + offset)`. Không cần
  migration mới (status `CHECKED_IN` đã có trong enum từ DB-01).
  `RegistrationStore.checkIn` mới (in-memory + Prisma).
  `docs/api-contract.md` §1.6. Trang waiting-room web
  `/tournaments/:id` (participants Ready/Not ready, countdown theo giờ
  server, settings, nút Check in/Register; token JWT đọc từ
  localStorage `cpc_token`, chưa có trang login nên không token thì
  hiện trạng thái "sign in" thay vì dữ liệu giả). `SiteNav` bọc
  `usePathname()` trong `<Suspense>` (Next 16 `cacheComponents` bắt
  buộc khi có route động, theo docs `blocking-prerender-client-hook.md`
  trong Next đã cài); page `[id]` đọc `params` trong child component
  sau `<Suspense>` nên build ra Partial Prerender. Test mới
  `apps/server/test/trn-03.test.ts` (6 test); root `npm test` 77/77;
  lint/typecheck pass; `next build` web pass. Live trên Postgres 16
  trống `pokerclub_trn03`: migrate deploy sạch + re-deploy idempotent;
  21/21 check pass (đăng ký 201, check-in 200 `CHECKED_IN`, chưa đăng
  ký → 409 `not_registered`, lần 2 → 409 `already_checked_in`,
  `serverTime` nằm trong cửa sổ request, countdown đúng 3600s,
  counts 2/1/1/18, participants đúng thứ tự + ready state, anon 401,
  tournament lạ 404, hủy rồi check-in → 409, đăng ký lại 201, sau
  STARTING → 409 `checkin_closed`, DB đúng 2 row không duplicate);
  web `next start` trả `/tournaments/:id` 200 với shell fallback.

### TRN-04 — [Muse] Tournament start: lock list + auto table assignment
- Scope: start transitions Draft → Starting, uses `balanceTables`
  (20 → 4×5), assigns dealer buttons, creates `poker_tables` rows.
- Acceptance: starting with 20 registered players creates 4 tables of 5;
  registration closes at start.
- Status: **qa-passed** (2026-12-05 12:30 +07) — Issue GitHub #11 (dev, đã đóng); QA issue #38 đã comment kết quả + đóng. Dev commit `fbebafa`
  (`TRN-04: Tournament start: lock list + auto table assignment`,
  10 files, +828 dòng) + commit docs này. Dev-done lúc 12:20 +07 (giờ ghi
  trong breakdown trước đây là 12:24, đã sửa cho khớp commit thật).
- Dev: `POST /api/admin/tournaments/:id/start` (admin-only, từ
  DRAFT/REGISTRATION/CHECK_IN → STARTING; < 2 người đăng ký → 409
  `not_enough_players`; đã STARTING trở đi → 409
  `tournament_not_startable`; player → 403, anon → 401, lạ → 404;
  ghi audit `tournament.start` với `playerCount`/`tableCount`),
  `GET /api/tournaments/:id/tables` (bất kỳ user đã đăng nhập; rỗng
  trước khi start); `TableStore` mới (`apps/server/src/tables.ts`:
  in-memory + Prisma, `createTables` idempotent theo tournament,
  transaction + unique `(tournamentId, tableNumber)` làm backstop cho
  start đồng thời); migration
  `20261205121701_trn04_table_dealer_seat` thêm `dealerSeatNumber
  Int?` vào `PokerTable` (1 button/bàn, ghế ngẫu nhiên bằng CSPRNG);
  server khai báo dependency `@company-poker-club/poker-engine`
  (`"*"` — npm 10 không hỗ trợ protocol `workspace:*`, đã thử và lỗi
  `EUNSUPPORTEDPROTOCOL`); `docs/api-contract.md` §1.7. Test mới
  `apps/server/test/trn-04.test.ts` (6 test) +
  `migration-trn04.test.ts` (3 test tĩnh); root `npm test` 86/86;
  lint/typecheck pass; `db:validate` valid. Live dev trên Postgres 16
  trống `pokerclub_trn04` (script `/home/hatch/live-dev-trn04.sh`,
  secret qua env caller): migrate deploy sạch + re-deploy idempotent;
  33/33 check pass (start 200 → STARTING, 4 bàn × 5 ghế, đúng 1 dealer
  mỗi bàn, 10000 chips/ghế, 20 userId distinct, start lần 2 → 409,
  1 người → 409 `not_enough_players`, đăng ký/check-in/hủy sau start
  → 409, player 403/anon 401/lạ 404, GET /tables 4 bàn + dealer,
  DB đúng 4 `PokerTable` + 20 `TableSeat` + 1 audit
  `tournament.start`). Quyết định: ghế ngồi dùng active registration
  (`REGISTERED` + `CHECKED_IN`) theo đúng acceptance ("20 registered
  players"); chưa có nút Start trên web — follow-up cho WS-04 /
  ADMIN-01.
- QA: **ĐẠT** (2026-12-05 12:30 +07, issue #38, clone đã được phép
  `/home/hatch/qa-db-02` ở `main` `4be61d6`): `npm ci` pass; lint exit 0,
  typecheck exit 0, `db:validate` valid; `npm test` 86/86; `prisma migrate
  deploy` sạch trên Postgres 16 trống `pokerclub_qa_trn04` (DB-01+DB-02+
  DB-03+TRN-04), re-deploy idempotent; live 47/47 check pass (start 200 →
  STARTING, 4 bàn × 5 ghế, đúng 1 dealer/bàn, 10000 chips/ghế, 20 userId
  distinct, `GET /tables` rỗng trước start, start 1 người → 409
  `not_enough_players` không tạo bàn, start lần 2 → 409, đăng ký/check-in/
  hủy sau start → 409 đúng mã, player 403/anon 401/lạ 404, DB đúng 4
  `PokerTable` + 20 `TableSeat` + 1 audit `tournament.start` với detail
  `playerCount: 20, tableCount: 4`); web `next build` pass; CI run
  `47483351911` trên `4be61d6` completed/success, cả 2 job xanh. Lần chạy
  live đầu fail giả 41/47 do `@prisma/client` chưa generate sau `npm ci`
  (bẫy đã biết từ QA TRN-02) — chạy `db:generate` rồi chạy lại thì pass.
  Live script QA mới: `/home/hatch/live-qa-trn04.sh`.

### TRN-05 — [Muse] Blind clock + pause/resume/cancel (admin)
- Status: **qa-passed** (2026-12-05 12:59 +07) — Issue GitHub #12 (dev, đã
  đóng); QA issue #39 đã comment kết quả + đóng. Dev commit `1b5c015`,
  branch `muse/trn-05-blind-clock`, đã merge/push lên `main` (xác nhận
  `git ls-remote`, `main` ở `1b5c015`).
- Scope: server-side blind timer from `blindLevelAt`, admin
  start/pause/resume/cancel endpoints, tournament status transitions.
- Acceptance: blind level advances on server time while paused it does
  not; cancel is only possible before/in progress with audit record.
- Dev: `POST /api/admin/tournaments/:id/begin` (chỉ STARTING →
  IN_PROGRESS, neo `blindClockStartedAt` = giờ server, reset pause;
  khác → 409 `tournament_not_beginable`), `POST .../pause` (chỉ
  IN_PROGRESS → PAUSED, ghi `pausedAt` đóng băng đồng hồ; khác → 409
  `tournament_not_pausable`), `POST .../resume` (chỉ PAUSED →
  IN_PROGRESS, cộng `now - pausedAt` vào `pausedDurationMs`, xóa
  `pausedAt`; khác → 409 `tournament_not_resumable`), `POST .../cancel`
  (từ DRAFT/REGISTRATION/CHECK_IN/STARTING/IN_PROGRESS/PAUSED →
  CANCELLED; COMPLETED/CANCELLED → 409 `tournament_not_cancellable`),
  `GET /api/tournaments/:id/clock` (mọi user đã đăng nhập: `started`,
  `paused`, `elapsedMs` trừ pause, `level`/`smallBlind`/`bigBlind`
  theo `blindLevelAt(elapsed, blindInterval)`, `levelEndsAt` khi đang
  chạy, `levelRemainingMs` đóng băng khi pause, `serverTime`; chưa
  begin → level 1, elapsed 0). Cả 4 endpoint admin ghi audit
  (`tournament.begin`/`pause`/`resume`/`cancel`, detail có
  `previousStatus`/`newStatus`, resume thêm `pausedMs`). Migration
  `20261205123100_trn05_blind_clock` thêm `blindClockStartedAt`/
  `pausedAt`/`pausedDurationMs` vào `Tournament` (schema.prisma +
  `TournamentRecord`/`PublicTournament` + `TournamentStore.
  updateBlindClock` cho cả in-memory và Prisma). `blind-clock.ts` mới
  (`computeBlindClock` thuần: elapsed = now - startedAt -
  pausedDurationMs - pause hiện tại; `blindLevelAt` trong engine thêm
  tham số `levelDurationMinutes` tùy chọn, mặc định 10 nên không đổi
  hành vi cũ). `docs/api-contract.md` §1.8. Test mới
  `trn-05.test.ts` (3 unit `computeBlindClock` + 5 HTTP) +
  `migration-trn05.test.ts` (3 test tĩnh); `npm test` 98/98;
  lint/typecheck pass; `db:validate` valid. Live dev trên Postgres 16
  trống `pokerclub_trn05` (script `/home/hatch/live-dev-trn05.sh`,
  secret qua env caller): migrate deploy sạch + re-deploy idempotent;
  51/51 check pass (clock chưa begin → level 1/elapsed 0, begin 200 →
  IN_PROGRESS + neo đồng hồ, begin lần 2 → 409, pause trước begin →
  409, level 1 → 2 sau 65s với `blindInterval`=1 (blinds 100/200),
  pause → elapsed/remaining đóng băng y hệt sau 3s, resume →
  `pausedDurationMs` ≥ 3000, cancel DRAFT + IN_PROGRESS → 200 + audit
  đúng 2 row, player 403/anon 401/lạ 404, DB đúng 1 row audit mỗi
  begin/pause/resume + 2 cancel). Bẫy: (1) VM reset lại làm mất
  Postgres 16 + `/tmp/pg-minimal.sources` — cài lại qua apt
  (`postgresql-16`, `apt-get update` mất ~11 phút do tải full lists
  72.6 MB qua proxy chậm 106 kB/s; lần sau nên dùng sources tối giản),
  start cluster `main` port 5432, tạo lại role `poker`. (2) Script live
  quên export `PORT` nên server chạy mặc định 3001 thay vì 3105 — lần
  chạy đầu 45/51 fail giả với 000; đã fix bằng `PORT="$PORT"` trong
  lệnh start server. Chưa có nút Begin/Pause/Resume/Cancel trên web —
  follow-up cho WS-04/ADMIN-01.
- QA: **ĐẠT** (2026-12-05 12:59 +07, issue #39, clone đã được phép
  `/home/hatch/qa-db-02` ở `main` `2e79131`): `npm ci` pass; lint exit 0,
  typecheck exit 0, `db:validate` valid (cần `DATABASE_URL` trong env —
  thiếu thì lỗi P1012, không phải lỗi schema); `npm test` 98/98; `prisma
  migrate deploy` sạch trên Postgres 16 trống `pokerclub_qa_trn05`
  (DB-01+DB-02+DB-03+TRN-04+TRN-05), re-deploy idempotent; live 59/59
  check pass (clock chưa begin → level 1/elapsed 0, begin 200 →
  IN_PROGRESS + neo đồng hồ, begin lần 2 → 409
  `tournament_not_beginable`, pause/resume trước begin → 409 đúng mã,
  level 1 → 2 sau 65s với `blindInterval`=1 (blinds 100/200), pause →
  elapsed/remaining đóng băng y hệt sau 3s, `levelEndsAt` null khi
  pause, resume → `pausedDurationMs` ≥ 3000 + `pausedAt` null, cancel
  DRAFT + IN_PROGRESS → 200, cancel lần 2 → 409
  `tournament_not_cancellable`, player 403/anon 401/lạ 404 cả 4
  endpoint admin, clock đọc được bởi player, anon 401/lạ 404, DB đúng
  1 row audit mỗi begin/pause/resume + 2 cancel với `previousStatus`
  DRAFT/IN_PROGRESS đúng, resume audit có `pausedMs` ≥ 3000,
  `blindClockStartedAt` persist); server smoke `/health` 200, route lạ
  404; CI run `47486079064` trên `2e79131` completed/success, cả 2 job
  xanh. Live script QA mới: `/home/hatch/live-qa-trn05.sh` (secret qua
  env caller). Bẫy: 2 server thừa từ lần dev TRN-05 còn chiếm port
  3105 — đã kill trước khi chạy QA; `git pull` lần đầu lỗi SSH vì thiếu
  `GIT_SSH_COMMAND` qua proxy (đã pull lại với biến đó).

## ENG — Poker game engine (Week 3)

### ENG-01 — [Muse] Betting rounds + legal-action validation
- Status: **qa-passed** (dev commit `da3c5d2`, QA 2026-12-05 13:22 +07) —
  Issue GitHub #13 (dev, đã đóng); QA issue #40 đã comment kết quả + đóng.
  QA: `npm ci` pass; lint exit 0; typecheck exit 0; `db:validate` valid;
  `npm test` 122/122; script QA độc lập 72/72 check pass (blinds/UTG,
  illegal check, min-raise, BB option, heads-up, short all-in reopen,
  all-in call thiếu chip, mã lỗi + bất biến, advanceStreet); CI run
  `47487965969` trên `main` `29ecc69` completed/success, cả 2 job xanh
  (run trên `da3c5d2` bị cancelled do push docs supersede, không phải lỗi).
  Không cần migration/live DB (engine thuần).
- Scope: turn order, legal actions per street (Fold/Check/Call/Bet/Raise/
  All-in), min-raise, server-side validation of every action.
- Acceptance: an illegal action (e.g. Check when facing a bet) is
  rejected with no state change; unit tests per street.
- Dev: `packages/poker-engine/src/betting.ts` mới (thuần, không
  dependency): `createBettingRound` (post blind pre-flop, SB = ghế sau
  button, BB = ghế tiếp theo, UTG hành động đầu; post-flop ghế sau
  button hành động đầu; heads-up button = BB, SB hành động đầu;
  blind thiếu chip thì all-in phần còn lại),
  `legalActions`/`validateAction`/`applyAction` (Fold/Check/Call/Bet/
  Raise/All-in; `amount` của Bet/Raise là tổng bet của street — "raise-to";
  min-raise = cỡ bet/raise trước, khởi đầu = big blind; Bet mở tối thiểu
  = big blind; Raise tối thiểu = currentBet + minRaise, chỉ all-in thiếu
  mới được dưới mức; short all-in raise không reopen betting cho người
  đã hành động — chỉ Call/Fold, người chưa hành động vẫn được Raise;
  `BettingError` với mã ổn định: `not_your_turn`, `player_not_found`,
  `player_folded`, `player_all_in`, `round_complete`, `illegal_check`,
  `illegal_call`, `illegal_bet`, `bet_too_small`, `illegal_raise`,
  `raise_too_small`, `amount_exceeds_stack`, `invalid_amount`,
  `unknown_action`), `applyAction` bất biến (validate trước, trả state
  mới — action lậu không đổi state), `advanceStreet` (reset bet,
  giữ pot, 1 người còn hành động được + chưa có bet thì street mới xong
  ngay), `streetPot`/`isStreetComplete`/`amountToCall`. Test mới
  `betting.test.ts` (24 test, theo từng street: blinds/UTG, BB option,
  min-raise tăng dần, short all-in reopen, all-in call thiếu, fold hết,
  heads-up, out-of-turn/unknown player, street xong thì reject, input
  validation); `npm test` 122/122; lint/typecheck pass; `db:validate`
  valid (cần `DATABASE_URL` trong env — thiếu thì P1012, không phải lỗi
  schema; task này không đổi schema). Không cần migration, không cần
  live DB (engine thuần). Bẫy: (1) `isStreetComplete` từng ghi đè
  `complete=true` của trường hợp 1 người hành động được — đã thêm điều
  kiện `currentBet === 0` + chỉ 1 người hành động được vào chính
  `isStreetComplete`. (2) All-in từng được offer cả khi betting không
  reopen — đã chặn ở cả `legalActions` lẫn `validateAction` khi all-in
  vượt currentBet mà `canRaise=false`. `docs/poker-engine-spec.md` §3/§4
  cập nhật (betting đã implemented).

### ENG-02 — [Muse] Pot manager: main pot, side pots, split pots
- Status: **qa-passed** (dev commit `9b54b4b`, QA 2026-12-05 13:36 +07) —
  Issue GitHub #14 (dev, đã đóng); QA issue #41 đã comment kết quả + đóng.
- Scope: pot accumulation, side pots for uneven all-ins, split-pot
  distribution on tied hands.
- Acceptance: all-in scenarios from PRD §13.2 produce exact chip totals;
  no chips created or lost (pot conservation test).
- Dev: `packages/poker-engine/src/pots.ts` mới (thuần, không dependency):
  `computePots` (layer algorithm trên tổng contribution cả hand: main pot
  + side pot cho all-in lệch; người đã fold vẫn góp chip nhưng không được
  thắng pot đó; bet không ai call thành pot chỉ bettor được thắng nên tự
  trả lại), `distributePot` (chia đều, chip lẻ từng chip một theo chiều
  kim đồng hồ bắt đầu sau button), `awardPots` (showdown: thắng theo
  `bestHandFrom7`/`compareHands` từng pot, hòa thì split; thiếu hand của
  người eligible thì `PotError missing_hand`), `awardToWinner` (một người
  còn lại thắng hết khi mọi người khác fold), `verifyConservation` (tổng
  payout = tổng pot = tổng contribution), `accumulateStreetBets`/
  `potsFromBettingRound` (cầu nối từ betting round: gộp bet từng street
  thành contribution cả hand), `PotError` với mã ổn định
  (`invalid_contribution`, `duplicate_player`, `no_eligible_players`,
  `invalid_pot`, `no_winners`, `unknown_winner`, `duplicate_winner`,
  `missing_hand`). Test mới `pots.test.ts` (18 test: main/side pot 2–3
  tầng, folded góp chip, uncalled bet, chia lẻ, royal flush trên board
  hòa cả 3, short all-in thắng main pot + side pot hòa, conservation
  ngẫu nhiên 50 hand, pot thật từ betting round qua 2 street);
  `npm test` 140/140; lint/typecheck pass; `db:validate` valid (task này
  không đổi schema). Không cần migration, không cần live DB (engine
  thuần). Bẫy: test royal-flush ban đầu kỳ vọng 1 pot cho contribution
  334/334/333 — thực tế là 2 tầng (999 cho cả 3 + 2 cho a,b); đã sửa test
  theo đúng layer algorithm. `docs/poker-engine-spec.md` §3/§4 cập nhật
  (pots đã implemented).

### ENG-03 — [Muse] Hand state machine + showdown
- Status: **qa-passed** (dev commit `b1788d3`, QA 2026-12-05 14:16 +07) —
  Issue GitHub #15 (dev, đã đóng); QA issue #42 (đã comment kết quả + đóng).
  QA fix commit `0d90923` (test flaky, xem ghi chú QA bên dưới).
- Scope: `WAITING → PRE_FLOP → FLOP → TURN → RIVER → SHOWDOWN →
  HAND_COMPLETED → NEXT_HAND`, showdown via `bestHandFrom7`, early win
  when all others fold.
- Acceptance: a full hand plays through all streets; a single remaining
  player wins immediately without board reveal.
- Dev: `packages/poker-engine/src/hand.ts` mới (thuần, không dependency):
  `createHand`/`dealHand`/`createWaitingHand` (xào bài CSPRNG, chia 2 lá
  mỗi người theo chiều kim đồng hồ từ sau button, blind qua
  `createBettingRound`), `applyHandAction` (ủy quyền validate cho
  `betting.ts`, `BettingError` lậu thì state không đổi; xong street thì
  chia board street sau — burn 1 lá, flop 3 / turn 1 / river 1 — qua
  `advanceStreet`, chạy board khi mọi người all-in, thắng sớm khi chỉ
  còn 1 người chưa fold và không chia thêm board), `runShowdown` (đánh
  giá `bestHandFrom7` từng người chưa fold, trao pot bằng `awardPots`,
  thứ tự reveal: aggressor cuối ở river trước, rồi chiều kim đồng hồ từ
  sau button — theo dõi bằng `lastAggressorId`, all-in call không tính
  là aggression), `completeHand` (SHOWDOWN → HAND_COMPLETED),
  `startNextHand` (HAND_COMPLETED → NEXT_HAND: button tiến tới ghế còn
  chip, người 0 chip bị loại, < 2 người còn lại thì lỗi
  `not_enough_players`), `publicHandView`/`privateHandView` (deck không
  bao giờ rời server, hole cards chỉ cho chủ sở hữu),
  `verifyHandConservation`, `HandError` với mã ổn định
  (`invalid_phase`, `not_enough_players`, `duplicate_player`,
  `invalid_chips`, `invalid_blinds`, `invalid_dealer`, `invalid_deck`,
  `hand_not_started`). Test mới `hand.test.ts` (18 test: deal/blind/
  UTG, full hand qua mọi street tới showdown + complete, thắng sớm
  pre-flop và flop không chia thêm board, AA thắng KK, split royal
  flush trên board, side pot short all-in thắng main + side pot cho
  người kế, all-in pre-flop chạy board, cả 2 all-in trên blind, action
  lậu không đổi state, action sau khi hand xong, reveal order theo
  aggressor river, next hand (button tiến, loại người 0 chip),
  startNextHand < 2 người, views ẩn deck/hole cards, conservation);
  `npm test` 158/158; lint/typecheck pass; `db:validate` valid (cần
  `DATABASE_URL` trong env — thiếu thì P1012, không phải lỗi schema).
  Không cần migration, không cần live DB (engine thuần).
  `docs/poker-engine-spec.md` §3/§4 cập nhật (hand state machine +
  showdown đã implemented). Bẫy: (1) heads-up theo ENG-01: button =
  BB, SB hành động đầu — test ban đầu giả định button hành động đầu
  nên 9 test fail, đã sửa thứ tự action theo đúng engine hiện có.
  (2) `dealHand` phải tự chạy board khi round pre-flop đã complete
  ngay lúc tạo (cả 2 all-in trên blind) — nếu không hand kẹt ở pre-flop
  không ai hành động được. (3) `lastAction` của betting round không
  phân biệt được all-in call với all-in raise nên reveal order phải
  theo dõi aggressor riêng trong hand state.
- QA (2026-12-05 14:16 +07, issue #42 — ĐẠT): `npm ci` pass; lint/typecheck
  exit 0; `db:validate` valid; `npm test` 158/158; script QA độc lập
  `/tmp/qa-eng03-verify.ts` 14/14 check pass × 3 lần (hand đầy đủ tới
  showdown AA thắng KK/QQ pot 2800; thắng sớm pre-flop/flop; side pot
  short all-in thắng main 300 + KK thắng side 3000; all-in chạy board tự
  động kể cả cả 2 all-in trên blind; reveal order — all-in call ngắn
  không tính aggression; next hand button tiến/loại 0 chip/
  `not_enough_players`; views ẩn deck/hole cards; action lậu không đổi
  state; conservation 100 hand ngẫu nhiên); CI run `47491493915` trên
  `aad8317` completed/success, cả 2 job xanh. **Fix trong cùng lần QA,
  commit `0d90923`:** test dev `startNextHand with fewer than 2 survivors
  throws` flaky — deck ngẫu nhiên, showdown hòa thì pot chia 100/100
  không ai bị loại (tái hiện 1 lần trong `npm test` đầu, 1/20 và 1/6
  trong các vòng lặp); đã seed deck AA vs KK để `a` thắng chắc, `b` bị
  loại. Sau fix `hand.test.ts` 50/50 pass. Không đổi code production.

### ENG-04 — [Muse] Action timer + auto Check/Fold + elimination
- Status: **qa-passed** (dev commit `5620ec5`, QA 2026-12-05 14:44 +07) —
  Issue GitHub #16 (dev, đã đóng); QA issue #43 (đã đóng, ĐẠT).
- Scope: 20s timer per turn, auto Check if legal else Fold, elimination
  when chips hit 0, final-table merge between hands only.
- Acceptance: timeout auto-plays the correct fallback; eliminated player
  leaves the table; merge never happens mid-hand.
- QA notes: chạy trong clone `/home/hatch/qa-db-02` (pull `main` lên
  `cf846a3`), KHÔNG tạo clone mới. `npm ci` pass; lint exit 0, typecheck
  exit 0, `db:validate` valid; `npm test` 181/181. Script QA độc lập
  `/tmp/qa-eng04-verify.ts` 114/114 check pass × 3 lần (timer 20s đúng
  deadline ± 1ms, extension 10s dời deadline, auto-fold khi đối mặt bet,
  auto-check khi không có bet, 3 timeout check chơi hết flop → chia turn,
  2 timeout fold → thắng sớm BB nhận pot 150 board rỗng, timer stale sai
  người/street/hand + tick trước deadline + fire 2 lần đều no-op, short
  stack BB all-in thua showdown KK thắng QQ/72o board A-5-6-7-8 → `c`
  eliminated chip 0, `startNextHand` loại khỏi bàn, tổng chip bảo toàn
  20100; merge: `canMergeTables` false ở cả 5 phase giữa hand, true giữa
  các hand, `merge_mid_hand` khi merge giữa hand, 7 người/3 bàn → 2 bàn
  4+3 giữ id t1/t2, 6 người/2 bàn → 1 bàn final giữ id t1, no-op khi chưa
  giải thể được bàn, duplicate player / bàn rỗng bị từ chối).
  CI run `47494711465` trên `cf846a3` completed/success, cả 2 job xanh.
  Không cần migration/live DB (engine thuần).
- Dev notes: `packages/poker-engine/src/timer.ts` mới (thuần): `TURN_TIMEOUT_MS`
  = 20000, `TURN_EXTENSION_MS` = 10000 (PRD đề xuất extension), `createTurnTimer` /
  `createTimerForTurn` / `timeRemainingMs` / `isTimedOut` / `extendTimer`,
  `fallbackActionForTurn` (Check nếu hợp lệ, else Fold), `applyTimeout` qua
  `applyHandAction` — timeout có thể kết thúc street, chạy board, thắng sớm
  hoặc showdown như action thật; timer stale (sai người/hand/street) và tick
  trước deadline đều no-op (`not_timed_out` / `stale_timer` / `no_turn`) nên
  server tick chỉ fire đúng 1 lần cho đúng lượt. `packages/poker-engine/src/tables.ts`
  mới (thuần): `canMergeTables` (chỉ true giữa các hand), `mergeTables` ném
  `TableError('merge_mid_hand')` khi bàn đang giữa hand, no-op khi chưa
  giải thể được bàn nào, còn lại rebalance qua `balanceTables` và giữ id
  các bàn còn lại. Elimination dùng sẵn hand machine: người mất chip cuối
  (kể cả qua timeout) vào `eliminatedPlayerIds`, rời bàn ở `startNextHand`.
  Test mới `timer.test.ts` (13) + `tables.test.ts` (9); `npm test` 181/181;
  lint/typecheck pass; `db:validate` valid. Không cần migration, không cần
  live DB (engine thuần). `docs/poker-engine-spec.md` §3/§4 cập nhật (engine
  core đã hoàn thành). Bẫy: (1) `Card['rank']` là số 2–14, không phải chuỗi
  'A'/'K' — test rig deck ban đầu không match lá nào (`node --test` strip
  type nên không báo lỗi type). (2) Reveal order ở showdown bắt đầu theo
  chiều kim đồng hồ từ button khi không có aggression ở river — test ban
  đầu kỳ vọng người thắng reveal trước nên fail, đã sửa assert theo đúng
  thứ tự reveal của engine.

## WS — Realtime gameplay (Week 4)

### WS-01 — [Muse] Socket.IO gateway: auth + rooms + game state snapshot
- Status: **qa-passed** (dev commit `3bc6d3a`, QA 2026-12-05 15:14 +07, issue QA #44 đã comment + đóng) —
  Issue GitHub #17 (dev, đã đóng); QA issue #44 (đã đóng).
- Scope: JWT validation on connect, tournament/table rooms, `game:state`
  with private/public split (hole cards owner-only, deck never sent).
- Acceptance: unauthenticated socket is rejected; a player receives only
  their own hole cards in the snapshot.
- Dev notes: `socket.io` 4.8.4 (server) + `socket.io-client` 4.8.4 (dev,
  cho test). `apps/server/src/gateway.ts` mới: `createGateway` gắn vào
  cùng HTTP server trong `createAppServer`; middleware verify JWT từ
  `auth.token` hoặc header Bearer, sai/thiếu/hết hạn → `connect_error`
  `unauthorized`; rooms `tournament:<id>` (player đã đăng ký hoặc admin)
  và `table:<id>` (ghế `isActive` hoặc admin spectator — không phải
  player nên `holeCards` null); `game:join_table` join cả 2 room rồi chỉ
  gửi `game:state` cho socket đó; ack `{ok:true}` / `{ok:false, error}`
  (`invalid_payload`/`tournament_not_found`/`not_registered`/
  `table_not_found`/`not_seated`), không ack thì lỗi emit `gateway:error`.
  `apps/server/src/game-state.ts` mới: `GameStateStore` in-memory (1 hand
  live/bàn, seam cho WS-02/WS-03) + `buildGameStateSnapshot` (table public
  + hand `privateHandView` của người xem, `null` khi chưa có hand; deck
  không bao giờ rời server). `TableStore.findById` mới (InMemory +
  Prisma). Không cần migration, không cần live DB cho gateway (chỉ thêm
  method đọc). `docs/api-contract.md` §2 cập nhật (auth/rooms/snapshot/
  ack/error codes; CORS mở `origin: true` — follow-up QA-03, issue #58).
  Test mới `ws-01.test.ts` (6 test qua stack HTTP+WS thật với
  socket.io-client); `npm test` 187/187; lint/typecheck pass;
  `db:validate` valid. Live dev trên server thật + Postgres 16 trống
  `pokerclub_live_ws01` (script `/home/hatch/live-ws01.mjs`): 12/12 check
  pass (create/register/start qua REST, 1 bàn 2 ghế, socket không token
  và token sai đều `unauthorized`, join_table ack ok + snapshot đúng bàn,
  `hand` null, không có key `deck`). Bẫy: (1) VM reset làm mất role
  `poker` trong Postgres — tạo lại role + DB, start cluster `main`.
  (2) Login đầu tạo user PLAYER nên live phải `UPDATE "User" SET
  role='ADMIN'` rồi login lại mới có token admin. (3) `pkill -f` match
  luôn shell chứa chuỗi lệnh — kill server live bằng `fuser -k <port>/tcp`.
  (4) `db:validate` không có `DATABASE_URL` thì P1012 — không phải lỗi
  schema, chạy lại với URL dummy thì valid.

### WS-02 — [Muse] Realtime action broadcast + idempotency
- Status: **qa-passed** (dev commit `6d1c7d4`, QA 2026-12-05 15:47 +07, issue QA #45 đã comment + đóng) —
  Issue GitHub #18 (dev, đã đóng); QA issue #45 (đã đóng).
- Scope: `game:action` → validate → `game:action_updated` broadcast,
  idempotency key prevents double-processing.
- Acceptance: replaying the same action key changes nothing; all table
  members see the update within the 200 ms target on LAN.
- Dev notes: `apps/server/src/idempotency.ts` mới: `InMemoryIdempotencyStore`
  (key gắn với (table, player, handNumber); chỉ ghi khi action đã apply;
  prune key hand cũ khi hand mới, cap 10.000 key). `gateway.ts` thêm
  `game:start_hand` (admin-only — chưa có cách nào bắt đầu hand trước
  WS-02 — deal từ ghế active với blind của tournament, `hand_in_progress`
  khi hand đang chạy, sau hand xong thì `completeHand`/`startNextHand` +
  `dealHand`; broadcast `game:hand_started` public + `game:state` riêng
  từng socket để mỗi người biết lá của mình) và `game:action` (người gửi
  phải có ghế active — admin spectator `not_seated`; `no_hand` khi chưa có
  hand, `hand_mismatch` khi `handId` khác handNumber; validate qua engine
  `applyHandAction`, lỗi trả đúng mã engine và không đổi state; xong thì
  store hand, broadcast `game:action_updated` public view cho cả room,
  thắng sớm thêm `game:hand_completed` với winner + payouts; replay key
  trả ack cũ + `duplicate: true`, không apply/broadcast). Serialize
  mutation theo từng bàn (promise chain) để 2 action cùng lúc không
  apply trên cùng state cũ. Không cần migration, không cần live DB cho
  gateway. `docs/api-contract.md` §2/§4 cập nhật (WS-02 events, error
  codes, payload `handId` = handNumber dạng chuỗi, optional).
  Test mới `ws-02.test.ts` (7 test qua stack HTTP+WS thật);
  `npm test` 194/194; lint/typecheck pass; `db:validate` valid. Live dev
  trên server thật + Postgres 16 trống `pokerclub_ws02` (script
  `/home/hatch/live-dev-ws02.sh` + `/home/hatch/live-ws02.mjs`): 33/33
  check pass (start_hand admin-only, 6 lá riêng biệt, UTG call →
  broadcast tới cả 4 socket trong 5 ms, pot 250, replay duplicate không
  thêm broadcast, thắng sớm hand_completed 250, hand 2 start được;
  migrate deploy sạch + idempotent; DB đúng 1 `PokerTable` + 3 `TableSeat`
  + 1 audit `tournament.start`). Bẫy: (1) `bet` khi đã có bet thì engine
  trả `illegal_bet` (phải raise) — test ban đầu kỳ vọng `bet_too_small`,
  đã sửa: `bet_too_small` chỉ kiểm được ở street chưa có bet (flop).
  (2) Assert số broadcast đồng bộ ngay sau ack là race — ack có thể về
  trước broadcast tới socket khác; đã thêm helper `waitFor` polling.
  (3) Listener `once` cho `game:action_updated` gắn sớm sẽ bắt update của
  action trước — gắn listener ngay trước action cần bắt. Ghi chú: chip
  của ghế trong `TableRecord` không cập nhật giữa các hand (hand sau lấy
  chip từ hand state trước qua `startNextHand`, chỉ hand đầu lấy từ ghế)
  — persist kết quả hand về seat/DB là việc của LB-01.

### WS-03 — [Muse] Disconnect / reconnect with 60s grace
- Status: **qa-passed** (dev commit `8934a5f`, QA 2026-12-05 16:17 +07, issue QA #46 đã comment + đóng) —
  Issue GitHub #19 (dev, đã đóng); QA issue #46 (đã đóng).
- Scope: keep seat + chips on disconnect, `game:reconnect` returns the
  latest snapshot, no action replay, timer auto-plays after grace.
- Acceptance: refresh mid-hand restores the exact state; chips unchanged.
- Dev notes: `apps/server/src/reconnect.ts` mới (`InMemoryReconnectStore`:
  record (user, table) + `disconnectedAtMs`/`graceEndsAtMs`, grace mặc
  định `RECONNECT_GRACE_MS` = 60.000; `graceRemainingMs`/`isWithinGrace`).
  `gateway.ts` thêm `disconnect` handler (chỉ ghi khi không còn socket
  nào của user đó trong room — tab thứ 2 còn mở thì không ghi; broadcast
  `game:player_disconnected` với `disconnectedAt`/`graceEndsAt`),
  `game:reconnect` (`{ tableId }`: seated hoặc admin; clear record,
  rejoin table + tournament room, emit `game:state` snapshot mới nhất,
  broadcast `game:player_reconnected` khi resume thật; ack
  `{ ok, tableId, reconnected, graceRemainingMs }`; reconnect sau grace
  vẫn được — ghế giữ nguyên, chỉ có thể đã bị auto-play),
  và turn-timer driver (ENG-04 engine: `createTimerForTurn`/
  `applyTimeout` sau mỗi deal/action; `game:action_updated` khi timeout
  có thêm `timeout: true` + `game:hand_completed` khi hand kết thúc;
  deadline của turn không bao giờ dời — chỉ thời điểm kiểm tra dời tới
  cuối grace khi người tới lượt đang disconnect trong grace; reconnect
  sau deadline được cấp turn mới nguyên 20s; timer `unref` để không giữ
  process). `server.ts` chuyển tiếp `reconnectGraceMs`/`turnTimeoutMs`
  (mặc định 60s/20s; test inject giá trị ngắn). `docs/api-contract.md`
  §2 cập nhật (WS-03 events, grace, timer). Không cần migration, không
  cần live DB cho gateway (chỉ thêm store in-memory). Test mới
  `ws-03.test.ts` (6 test qua stack HTTP+WS thật, timeout inject
  300–1000ms / grace 900–5000ms); `npm test` 200/200; lint/typecheck
  pass; `db:validate` valid. Live dev trên server thật + Postgres 16
  trống `pokerclub_ws03` (script `/home/hatch/live-dev-ws03.sh` +
  `/home/hatch/live-ws03.mjs`, secret qua env caller): 32/32 check WS +
  20/20 check shell pass (start_hand, UTG call, disconnect →
  `player_disconnected` grace đúng 60s, hand đánh tới flop pot 300 khi
  vắng mặt, reconnect → snapshot flop đúng hole cards/pot 300/ghế 10000,
  không replay action, `player_reconnected`, chơi tiếp được, admin
  reconnect `reconnected: false`, table lạ → `table_not_found`; migrate
  deploy sạch + idempotent; DB đúng 1 `PokerTable` + 3 `TableSeat` + 1
  audit `tournament.start`). Bẫy: (1) test nghe broadcast trên socket
  của chính người disconnect thì không bao giờ nhận được (dealer ngẫu
  nhiên nên UTG có thể là bất kỳ ai) — phải chọn observer socket khác
  người disconnect. (2) Script live gắn collector `action_updated`
  sau khi UTG đã call nên miss broadcast đầu và kẹt ở `waitFor` — gắn
  collector trước khi action đầu tiên diễn ra. Grace-expiry auto-play
  live không chạy (server thật dùng 60s/20s) — đã cover bằng test
  inject timing.

### WS-04 — [Muse] Poker table UI (game room)
- Status: **qa-passed** (dev commit `2a85437`, QA 2026-12-05 17:14 +07, issue QA #47 đã comment + đóng) —
  Issue GitHub #20 (dev, đã đóng); QA issue #47 (đã đóng).
- Scope: table, seats, hole/community cards, pot, blinds, dealer button,
  action panel (Fold/Check/Call/Raise), 20s timer — PRD §5.3 Screen 4.
- Acceptance: a player can complete a hand from the UI; timer and pot are
  always visible; chat does not cover the table.
- Dev notes: `apps/web/src/components/PokerTable.tsx` mới (client
  component: kết nối Socket.IO bằng JWT `cpc_token`, `game:join_table` /
  `game:reconnect` khi socket rớt, render `game:state` /
  `game:hand_started` / `game:action_updated` / `game:hand_completed` /
  `game:player_disconnected|reconnected`; ghế xếp quanh felt, viewer ở
  dưới cùng; hole cards lớn, community cards + pot + timer 20s ở giữa
  bàn, pot/timer lặp lại ở header action panel nên luôn thấy; action
  panel Fold/Check/Call/Bet/Raise/All-in + ô nhập amount, lỗi server
  hiện đúng mã engine; nút Start hand / Deal next hand cho admin; nút
  Leave table; banner kết quả hand suy từ view — showdown không có
  `winnerId` nên liệt kê mọi payout; chat là panel docked ở cột bên,
  không bao giờ che bàn — "Chat arrives with CHAT-01").
  `apps/web/src/lib/poker-table.ts` mới (pure helpers:
  `deriveActionPanel` — toCall/currentBet từ public view, Bet mở ở big
  blind, Raise mặc định currentBet + big blind, server enforce min-raise
  thật; `turnRemainingMs` — đếm 20s từ `serverTime` của update cuối +
  clock offset; `seatPosition` — ghế trên ellipse, viewer ở đáy;
  `formatCard`/`phaseLabel`/`displayName`) + test
  `apps/web/test/poker-table.test.ts` (12 test); root `test` script thêm
  `apps/web/test/*.test.ts`; `apps/web` thêm dependency
  `socket.io-client@^4.8.4` (khớp server); `tsconfig.json` web thêm
  `allowImportingTsExtensions` (như server/engine).
  `apps/web/src/components/GameRoomLoader.tsx` mới + `game-room/page.tsx`
  viết lại (`?tableId=` trực tiếp, `?tournamentId=` tìm ghế của viewer
  qua `/tables` + `/users/me`, không param thì liệt kê tournament live;
  `useSearchParams` sau `<Suspense>` theo đúng rule Next 16).
  `WaitingRoom.tsx` thêm link "Open my table" khi STARTING/IN_PROGRESS.
  **Fix kèm theo (phát hiện khi live dev):** hand kết thúc ở showdown
  không bao giờ hoàn thành — engine tách "run showdown" (`phase =
  showdown`) khỏi "mark complete" (`completeHand`), mà gateway không
  gọi `completeHand` nên không có `game:hand_completed`, UI không hiện
  banner/không có nút Deal next hand. Đã sửa `gateway.ts` ở cả 2 đường
  (`game:action` và turn-timeout auto-play): nếu phase là `showdown`
  thì `completeHand` trước khi store/broadcast — `action_updated` mang
  phase `hand-completed` + showdown results, `game:hand_completed` bắn
  ra với `winnerId: null` + payouts. Test mới `apps/server/test/ws-04.test.ts`
  (1 test: chơi hand tới showdown bằng đúng flow UI → phase
  `hand-completed`, payouts = pot, `hand_completed` broadcast, deal
  hand 2 được). `docs/api-contract.md` §2 cập nhật (WS-04 client flow +
  hand_completed cho cả showdown). Không cần migration.
  `npm test` 213/213; lint/typecheck pass; `db:validate` valid;
  `next build` pass (`/game-room` static + Suspense fallback).
  Live dev trên server thật + Postgres 16 trống `pokerclub_dev_ws04`
  (script `/home/hatch/live-dev-ws04.sh` + `/home/hatch/live-dev-ws04.mjs`,
  secret qua env caller): 39/39 check WS + 25/25 check shell pass
  (REST `/users/me` role ADMIN, `/tournaments` list, `/tables` seats kèm
  user profile + tìm được ghế alice; join 4 socket, snapshot hand null,
  start_hand admin, mỗi player nhận đúng 2 hole cards, pot = SB+BB,
  chơi hand tới showdown bằng action check/call suy từ public view đúng
  như UI, phase `hand-completed`, `hand_completed` có payouts = pot,
  không view nào lộ `deck`, `serverTime` trong 10s; deal hand 2 ok,
  snapshot pre-flop 2 lá mới; migrate deploy sạch + idempotent; DB đúng
  1 `PokerTable` + 3 `TableSeat` + 1 audit `tournament.start`).
  `next start` trả `/game-room` 200 với shell Suspense. Bẫy: (1) test
  WS-04 treo >120s — listener `game:state` gắn sau khi `start_hand`
  đã emit snapshot nên miss mãi; phải gắn listener TRƯỚC khi emit
  start_hand (cùng bẫy trong script live hand 1/hand 2). (2) Test chạy
  xong nhưng runner cancel — quên `socket.close()` cho các socket test
  (WS-02 đã đóng trong finally). (3) `react-hooks/set-state-in-effect`
  cấm setState đồng bộ trong effect — reset amount theo turn phải làm
  bằng adjust-state-during-render, không dùng effect. (4) Pot sau deal
  với tournament mặc định là 150 (blind 50/100), không phải 300 —
  assert theo `smallBlind + bigBlind` trong snapshot. (5) `serverTime`
  nằm ở envelope của broadcast, không nằm trong `hand` view — script
  live đọc sai nên NaN. Chưa kiểm bằng trình duyệt thật (không có
  Chromium/Playwright trên VM) — QA kiểm render UI.

## CHAT — Chat (Week 5)

### CHAT-01 — [Muse] Table chat + tournament chat (realtime)
- Status: **qa-passed** (QA issue #48 đã comment kết quả + đóng, 2026-12-05 17:59 +07; QA fix commit `bf315ba`) — Issue GitHub #21 (dev, đã đóng).
- Scope: `chat:send` / `chat:new_message`, table-scoped and
  tournament-scoped rooms, history, timestamps, avatars.
- Acceptance: table chat is visible only at that table; tournament chat
  reaches all players; history loads on join.
- Dev notes: `apps/server/src/chat.ts` mới (pure + in-memory store:
  `ChatMessage` `{ id, scope, scopeId, userId, displayName, avatarUrl,
  text, createdAt }`, `InMemoryChatStore` cap 100 tin/room, evict cũ
  nhất; `isChatScope`/`cleanChatText` trim + từ chối blank (limit
  500 + sanitize + mute + rate limit là CHAT-02, xem dưới);
  `gateway.ts` thêm `chat:send` (`{ scope, scopeId, text }`: table chỉ
  ghế active của bàn đó hoặc admin, tournament chỉ registered hoặc
  admin; displayName + avatar snapshot từ user record lúc gửi; ack
  `{ ok: true, message }` + broadcast `chat:new_message` tới room của
  scope; lỗi `invalid_payload`/`table_not_found`/`tournament_not_found`/
  `not_seated`/`not_registered`) và `chat:history` khi join
  (`game:join_table` gửi cả table + tournament, `tournament:join` gửi
  tournament, `game:reconnect` gửi lại cả hai; chỉ socket vừa join);
  `server.ts` truyền `users` vào gateway. `apps/web/src/lib/poker-table.ts`
  thêm `ChatMessage` + `sortChatMessages`/`replaceChatHistory`/
  `appendChatMessage` (dedupe theo id — sender nhận cả ack lẫn
  broadcast) + test `apps/web/test/chat.test.ts` (3 test);
  `PokerTable.tsx` thay placeholder bằng panel chat docked ở cột bên
  (tab Table/Tournament, avatar hoặc chữ cái đầu, tên + giờ, input +
  nút Send, Enter để gửi, lỗi server hiện đúng mã).
  Test mới `apps/server/test/chat-01.test.ts` (4 test qua stack HTTP+WS
  thật: store cap/order/validate; table chat chỉ tới bàn đó + tournament
  chat tới cả người chỉ ở tournament room; history khi join muộn cả 2
  scope; từ chối scope/room lạ, outsider, blank/quá dài). Không cần
  migration (history in-memory như game state). `docs/api-contract.md`
  §2 cập nhật (CHAT-01 events, message shape, history).
  `npm test` 220/220; lint/typecheck pass; `db:validate` valid;
  `next build` pass; `next start` trả `/game-room` 200.
  Live dev trên server thật + Postgres 16 trống `pokerclub_dev_chat01`
  (script `/home/hatch/live-dev-chat01.sh` +
  `/home/hatch/live-dev-chat01.mjs`, secret qua env caller): 35/35
  check WS + 27/27 check shell pass (2 tournament, 2 bàn; table chat
  chỉ tới bàn đó, tournament chat tới cả người chỉ ở tournament room,
  history khi join muộn + khi reconnect, displayName "Alice (ali)" +
  avatar snapshot đúng, text trim, createdAt tươi trong 10s, từ chối
  not_seated/not_registered/invalid_payload, tin bị từ chối không
  broadcast; migrate deploy sạch + idempotent; DB đúng 2 `PokerTable` +
  6 `TableSeat` + 2 audit `tournament.start`). Bẫy: (1) test
  deepStrictEqual broadcast vs ack fail vì broadcast thêm `serverTime`
  — assert theo `{...sent, serverTime: sent.createdAt}`. (2) Listener
  `chat:history` phải gắn TRƯỚC khi join (history emit trong handler
  join) — cùng bẫy WS-04 với snapshot. Chưa kiểm bằng trình duyệt thật
  (không có Chromium/Playwright trên VM) — QA kiểm render UI.

### CHAT-02 — [Muse] Chat moderation: mute + rate limit + length limit
- Status: **qa-passed** (2026-12-05, QA issue #49 đã đóng; dev commit `09cb0ad`) — Issue GitHub #22 (dev, đã đóng sau khi comment + tạo issue QA).
- Scope: admin mute, per-user rate limit, message length limit, input
  sanitization; chat failure never blocks gameplay.
- Acceptance: muted user cannot send; spam burst is throttled; killing
  the chat path leaves the game running.
- Dev notes: `apps/server/src/chat.ts` thêm `CHAT_MESSAGE_MAX_LENGTH`
  = 500 (limit sản phẩm thay transport bound 2000 của CHAT-01;
  `cleanChatText` giờ trả `{ ok, text }` / `{ ok: false, error:
  'invalid_payload' | 'message_too_long' }`), `sanitizeChatText` (strip
  control chars trừ tab/newline, strip `\r`; emoji giữ nguyên),
  `InMemoryChatRateLimiter` (10 tin/10s sliding window per user, chung
  cả 2 scope; chỉ tin được chấp nhận mới tính budget; `check`/`record`
  nhận `nowMs` để test tua clock), `InMemoryChatMuteStore` (mute theo
  từng room `scope`+`scopeId`; indefinite hoặc `durationMs`, hết hạn
  tự hết; prune lười khi đọc); `gateway.ts` thêm `chat:mute` (`{
  scope, scopeId, userId, muted, durationMs? }`, admin-only, tối đa
  24h; kiểm tra room + user tồn tại; broadcast `chat:muted` tới room;
  lỗi `forbidden`/`user_not_found`/`invalid_payload`) và trong
  `chat:send` kiểm tra mute (`muted`) rồi rate limit (`rate_limited`
  kèm `retryAfterMs`) trước khi store; tin bị từ chối không store,
  không broadcast, không tốn budget; `emitChatHistory` bọc try/catch
  (history lỗi không phá join); `chat.add` + broadcast bọc try/catch
  → `chat_unavailable`; `server.ts` truyền `chat`/`chatMutes`/
  `chatRateLimiter` qua `AppConfig` để test inject store lỗi.
  `PokerTable.tsx`: input `maxLength={500}` + đếm ký tự, nút
  Mute/Unmute của admin cạnh mỗi tin nhắn người khác, nghe
  `chat:muted` để cập nhật, input disable + thông báo khi tự bị mute,
  lỗi `muted`/`rate_limited`/`message_too_long` hiện đúng message
  server. Test mới `apps/server/test/chat-02.test.ts` (8 test: unit
  sanitize/limit/rate-limiter/mute-store; gateway mute + unmute +
  hết hạn + per-room + validation + forbidden; burst 10 ok → 11th
  `rate_limited`, user khác không ảnh hưởng; length/sanitize qua
  `chat:send`; isolation với `FailingChatStore` — `chat:send` →
  `chat_unavailable`, join vẫn ok, `chat:mute` vẫn chạy vì store
  riêng, `game:start_hand` + `game:action` vẫn trả lời bình thường).
  `npm test` 228/228; lint/typecheck pass; `db:validate` valid; `next
  build` pass; `next start` trả `/game-room` 200. Live dev trên
  server thật + Postgres 16 trống `pokerclub_dev_chat02` (script
  `/home/hatch/live-dev-chat02.sh` + `/home/hatch/live-dev-chat02.mjs`,
  secret qua env caller): 34/34 check WS + 19/19 check shell pass
  (mute table → `muted`, không broadcast, `chat:muted` tới room,
  tournament vẫn gửi được, non-admin `forbidden`, unmute + hết hạn
  1s, 501 → `message_too_long`, 500 ok, control chars strip, burst
  10 ok → 11th `rate_limited` + `retryAfterMs`, bob không ảnh hưởng,
  `start_hand` sau đó deal đủ 2 lá riêng không `deck`; migrate deploy
  sạch + idempotent; DB đúng 1 `PokerTable` + 4 `TableSeat` + 1 audit
  `tournament.start`). Bẫy: (1) Node type-stripping không hỗ trợ
  constructor parameter properties (`private readonly` trong
  constructor) — dùng field thường + gán trong constructor. (2)
  `isAdmin` đã có sẵn trong `PokerTable.tsx` (dòng 179) — dùng lại,
  không khai báo thêm. (3) `chat:mute` không chạm tới message store
  nên store chết thì mute vẫn chạy — test isolation ban đầu kỳ vọng
  `chat_unavailable` cho mute là sai, đã sửa test. Chưa kiểm bằng
  trình duyệt thật (không có Chromium/Playwright trên VM) — QA kiểm
  render UI.
- QA: issue QA #49 đã tạo — đang chờ QA.

## LB — Leaderboard (Week 5)

### LB-01 — [Muse] Tournament completion: champion + fixed points
- Status: **qa-passed** (2026-12-05, QA issue #50 đã đóng; dev commit `40499ac` + QA fix `1c657e1`) — Issue GitHub #23 (dev, đã đóng); QA issue #50 (đã đóng).
- Scope: on last player standing, close tournament, record results once,
  award points via `pointsForRank`, tie-break by later elimination.
- Acceptance: points match the PRD table; re-running completion changes
  nothing (idempotent).
- Dev notes: `apps/server/src/results.ts` mới (pure `buildTournamentStandings`:
  champion rank 1, các hạng còn lại theo thứ tự loại — loại sớm nhất hạng
  tệ nhất, loại cuối cùng hạng 2; cùng hand tie-break theo chip lúc bắt
  đầu hand — nhiều chip hơn = loại muộn hơn = hạng tốt hơn; với người bị
  loại thì `contributed` chính bằng stack lúc bắt đầu hand; người bị loại
  không có record (restart) nhận các hạng tệ nhất, dưới các record đã có,
  theo user-id; `TournamentEliminationStore` + in-memory impl first-write-wins;
  `TournamentResultStore.recordResults` idempotent — kết quả + `UserPoints`
  cùng một bước nguyên tử, lần 2 trả `created: false` không ghi gì thêm;
  `getUserPoints`). `tables.ts` thêm `TableStore.updateSeats` (+ Prisma
  impl trong `db.ts`, một transaction); `db.ts` thêm
  `PrismaTournamentResultStore` (results + points upsert trong một
  `$transaction`, P2002 adopt kết quả đã có). `gateway.ts`: sau mỗi hand
  completed (action path + turn-timeout path + lazy showdown trong
  `start_hand`) chạy `onHandCompleted` — persist seat (chip cuối hand,
  0 chip → inactive), ghi elimination + broadcast `game:player_eliminated`
  (`finalRank` + `pointsEarned` tính ngay lúc loại), còn đúng 1 người có
  chip thì `finalizeTournament`: status COMPLETED, `recordResults`, audit
  `tournament.complete` (actor `system`), broadcast `tournament:completed`
  + `leaderboard:updated`, clear live hand + turn timer; `game:start_hand`
  trên tournament đã xong → `tournament_completed`, và khi `startNextHand`
  báo `not_enough_players` thì thử finalize lại (retry khi hook hoàn thành
  hand bị lỗi seat write). Seat write lỗi được log + bỏ qua — game không
  bao giờ chặn vì persistence. `server.ts`/`index.ts` nối `results`/
  `eliminations`/`audit` vào gateway (production dùng Prisma result store,
  elimination vẫn in-memory — xem `results.ts`). Không cần migration
  (`TournamentResult`/`UserPoints` đã có từ DB-03). `docs/api-contract.md`
  §2 thêm mục LB-01 (events, ranking, tie-break, idempotency) + cập nhật
  bảng event (`game:player_eliminated`, `tournament:completed`,
  `leaderboard:updated`) và `game:start_hand` (`tournament_completed`).
  Test mới `apps/server/test/lb-01.test.ts` (7 test: ranking, tie-break
  cùng hand, fallback unrecorded, recordResults idempotent + points,
  elimination dedupe, gateway chơi 3 người 200 chip tới khi đóng tournament
  — đúng 1 `tournament:completed`, ranks 1/2/3, points 100/80/65,
  champion 600 chip, seats + results + points + audit, start_hand sau đó
  → `tournament_completed`); `npm test` 235/235; lint 0 errors (1 warning
  `<img>` cũ ở `PokerTable.tsx`); typecheck pass; `db:validate` valid.
  Live dev trên server thật + Postgres 16 trống `pokerclub_dev_lb01`
  (script `/home/hatch/live-dev-lb01.sh` + `/home/hatch/live-dev-lb01.mjs`,
  secret ngẫu nhiên qua env caller): 34/34 check WS + 28/28 check shell
  pass (migrate deploy sạch 5 migration, không migration mới; 7 hand chơi
  tới khi đóng; DB đúng 3 `TournamentResult` ranks 1/2/3 points 100/80/65,
  champion 600 chip, 3 `UserPoints` tổng 245, audit `tournament.complete`
  x1, seat champion 600 active + 2 seat 0 inactive, tổng chip bảo toàn 600);
  `next build` pass, `next start` trả `/game-room` 200.
  Bẫy: (1) `tournament:completed` đếm 4 lần vì listener gắn trên cả 4
  socket trong room — chỉ đếm event tournament-level trên 1 socket.
  (2) `psql` in boolean là `true`, không phải `t` — assert theo `true`.
  (3) Role `poker` trong Postgres có mật khẩu từ lần chạy trước, không khớp
  PGPASSWORD mới — phải `ALTER ROLE poker PASSWORD` lại trước khi chạy
  live script. **Đã xong:** tournament nhiều bàn tới được last player
  standing — merge ENG-04 đã nối vào gateway trong LB-01b (xem dưới).
- QA: issue QA #50 đã tạo — đang chờ QA.

### LB-01b — [Muse] Multi-table merge: wire ENG-04 into the gateway
- Status: **qa-passed** (2026-12-05 19:53 +07, QA issue #52 đã comment + đóng) — dev commit `5af7b1c` + docs `0c0a3ba` trên `main`; QA: `npm test` 239/239, lint/typecheck pass, `db:validate` valid, script QA độc lập `hidden_files/qa-lb01b-verify.ts` 63/63, 61/61, 61/61 × 3 lần, live 41/41 WS + 39/39 shell trên server thật + Postgres, CI run `47520692902` trên `0c0a3ba` xanh cả 2 job. Không phát hiện lỗi.
- Scope: follow-up của LB-01 — khi số người còn lại vừa đủ ít bàn hơn,
  gateway merge các bàn giữa các hand (không bao giờ giữa hand), người
  chơi được chuyển bàn vẫn nhận `game:state` và chơi tiếp trên bàn còn
  lại, tournament nhiều bàn chơi tới champion với kết quả/điểm LB-01.
- Acceptance: tournament 7 người/2 bàn merge về 1 bàn sau lần loại đầu
  tiên; đúng 1 `game:table_balanced`; người chuyển bàn vẫn nhận
  `game:state`; bàn đã merge chơi tới champion với kết quả/điểm LB-01
  đúng; không merge giữa hand; không merge khi không bàn nào tan được.
- Dev notes: `tables.ts` thêm `TableStore.applyMerge` (+ Prisma impl
  trong `db.ts`, một `$transaction`: ghế plan bị xóa rồi tạo lại 1..N
  với dealer mới, ghế người đã loại được GIỮ (standings cần mọi ghế
  từng chia bài) và đánh số lại N+1…, bàn tan → `CLOSED`). `gateway.ts`:
  `tryMergeTables` (lock các bàn theo thứ tự id để tránh deadlock,
  chạy sau khi lock của hand vừa xong được thả; snapshot từ
  `survivorsAtTable` — hand đang live thì mọi người trong hand đều
  còn sống, giữa các hand thì ghế là chuẩn; `canMergeTables` +
  `mergeWouldDissolveTable` của engine; `applyMerge`; clear hand/timer
  ở bàn tan; chuyển socket người chơi, emit `game:state` mới +
  `chat:history` mới, broadcast `game:table_balanced`); `onHandCompleted`
  trả tournament id để 3 đường gọi (`game:action`, timeout,
  `game:start_hand`) đều thử merge sau khi xong hand; `game:start_hand`
  từ chối bàn `CLOSED` bằng `table_closed`, và khi hand đã lưu là stale
  (sau merge) thì chia hand mới từ ghế hiện tại với `handNumber + 1`
  (giữ chuỗi số hand để idempotency key cũ không trùng); `alivePlayers`
  bỏ qua bàn `CLOSED`. `results.ts`: sửa bug thật do multi-table lòi ra
  — `buildTournamentStandings` xếp loại theo `handNumber` nhưng số hand
  là per-table, nay xếp theo thứ tự record (chronological), tie-break
  trong cùng hand theo `chipsAtHandStart` tăng dần rồi userId.
  `PokerTable.tsx`: `currentTableIdRef` theo snapshot mới nhất (người
  chơi bị chuyển bàn emit đúng bàn mới), listener `game:table_balanced`
  đẩy feed notice. Test mới `apps/server/test/lb-01b.test.ts` (4 test:
  standings cross-table, `applyMerge` in-memory, gateway: không merge
  khi bàn B giữa hand → đúng 1 merge khi hand B xong + snapshot mới +
  `table_closed`, gateway: 7 người chơi tới champion — 7 results,
  ranks 1–7, points 100/80/65/55/45/45/30, champion 700 chip, rank
  event loại khớp standings cuối); `npm test` 239/239; lint 0 errors
  (1 warning `<img>` cũ); typecheck pass; `db:validate` valid. Live dev
  trên server thật + Postgres 16 trống `pokerclub_dev_lb01b` (script
  `/home/hatch/live-dev-lb01b.sh` + `/home/hatch/live-dev-lb01b.mjs`,
  secret ngẫu nhiên qua env caller): WS 41/41 + shell 39/39 pass
  (migrate deploy sạch 5 migration, idempotent; merge đúng 1 lần sau
  khi hand B xong, không merge khi B giữa hand; 3 người chuyển bàn
  nhận snapshot mới; bàn tan → `table_closed`; DB đúng 7
  `TournamentResult` ranks 1–7 points 100/80/65/55/45/45/30, champion
  700 chip, 7 `UserPoints` tổng 420, audit `tournament.complete` x1,
  7 ghế tổng chip bảo toàn 700, ghế champion 700 active + 6 ghế 0
  inactive); `next build` pass, `next start` trả `/game-room` 200.
  Bẫy sửa trong lần này: (1) `alivePlayers` tin hand đã lưu thay vì
  ghế — hand `hand-completed` cũ sau merge thiếu người vừa chuyển tới
  nên đếm nhầm còn 1 người và đóng giải sớm với champion 400 chip;
  nay hand đang live thì đếm mọi người trong hand (kể cả all-in 0 chip
  — họ vẫn có thể thắng pot), giữa các hand thì đếm ghế active.
  (2) Cùng gốc đó, rank event loại sai khi bàn khác đang giữa hand có
  người all-in. (3) Một hand với stack 100 chip/blind 25/50 thường loại
  2 người cùng lúc — test không được hard-code đúng 6 survivors ở merge.
  (4) Tên bảng DB của model `PokerTable` là `"PokerTable"`, không phải
  `"Table"` — assert live script theo đúng tên đó.
- QA: issue QA #52 đã tạo — đang chờ QA.

### LB-02 — [Muse] Leaderboard UI: tournament + global, filters
- Status: **qa-passed** (2026-12-05, dev commit `de413fa` + docs `673adbf`) — Issue GitHub #24 (dev, đã đóng); QA issue #53 (đã đóng, QA ĐẠT 2026-12-05 21:23 +07).
- Scope: current-tournament / monthly / all-time tabs, filters by
  tournament, month, department (PRD §5.3 Screen 5).
- Acceptance: global board aggregates points across tournaments;
  filters change the list.
- Dev notes: `GET /api/tournaments/:id/leaderboard` + `GET /api/leaderboard/global` (`docs/api-contract.md` §1.9, no migration — đọc `TournamentResult` của LB-01); global aggregate `pointsEarned` qua mọi giải đã xong, `?month=YYYY-MM` theo tháng hoàn thành (`createdAt`), `?department=X` case-insensitive, `departments` liệt kê đủ trước khi filter; thứ tự points desc → wins → top3 → user-id, rank = vị trí (không chia hạng); tournament board rank = `finalRank` đã ghi, giải chưa xong → `completed: false` + entries rỗng; `results.ts` thêm `aggregateLeaderboard`/`tournamentLeaderboard`/`isMonthKey`/`monthKeyOf` + `TournamentResultStore.listAllResults()` (in-memory + Prisma); `createAppServer` giữ một result store chung cho gateway + routes (trước đó gateway tự tạo store riêng khi không inject — route sẽ đọc store rỗng khác). Web: `LeaderboardBoard.tsx` (3 tab, filter tournament/month/department, bảng rank/player/department/points/tournaments/wins/top3/best, highlight dòng của mình + badge "You", empty state trung thực) + `lib/leaderboard.ts` (pure helpers) + `page.tsx` là server shell `<Suspense>` với `await connection()` bên trong boundary (thay `force-dynamic` — `next.config.ts` bật `cacheComponents` nên cấm `dynamic`; cũng giữ `new Date()` — tháng hiện tại mặc định — khỏi static prerender, nơi Next 16 chặn) → route Partial Prerender. Test mới `lb-02.test.ts` (10 test) + `web/test/leaderboard.test.ts` (5 test); `npm test` 254/254; lint 0 errors (2 warning `<img>` — 1 cũ ở `PokerTable.tsx`, 1 mới avatar leaderboard); typecheck pass; `db:validate` valid; `next build` pass. Live dev trên server thật + Postgres 16 trống `pokerclub_dev_lb02` (script `hidden_files/live-dev-lb02.sh`, tái dùng driver WS của LB-01b): 65/65 check (migrate deploy sạch + idempotent; chơi 7 người tới champion; global 7 entries points 100/80/65/55/45/45/30; monthly 2026-12 7 entries / 2026-11 rỗng / 2026-13 → 400; department Engineering 4 / Design 3 / Sales 0; tournament board khớp ranks/points; giải chưa xong rỗng; 401s; `next build` + `next start` trả `/leaderboard` 200 với Suspense fallback stream). Bẫy: (1) `db:validate` lần đầu fail P1012 do thiếu `DATABASE_URL` trong env — bẫy đã biết. (2) `new Date()` trong `useState` initializer của client component bị chặn khi static prerender (Next 16 `cacheComponents`): tách shell server + `connection()` trong `<Suspense>`, không dùng `force-dynamic`. (3) `react-hooks/set-state-in-effect` cấm setState đồng bộ trong effect và cấm gọi hàm chứa setState từ effect — effect chỉ fetch pure + setState trong promise callback, theo đúng pattern `WaitingRoom.tsx`. (4) Live lần đầu 64/65: driver `live-qa-lb01b.mjs` assert `leaderboard:updated` đồng bộ ngay sau khi loop thoát vì `tournament:completed` — event thứ 2 phát ngay sau event thứ nhất nhưng packet chưa được xử lý (bẫy đã biết từ WS-02); đã sửa driver chờ tối đa 5s trước khi assert, chạy lại 65/65 — không phải lỗi sản phẩm. Chưa kiểm bằng trình duyệt thật (không có Chromium/Playwright trên VM) — QA kiểm render UI.
- QA: issue #53 ĐẠT 2026-12-05 21:23 +07 (clone `/home/hatch/qa-db-02`, `main` `cbadc39`): `npm ci` + lint 0 errors + typecheck + `db:validate` valid + `npm test` 254/254; script QA độc lập `hidden_files/qa-lb02-verify.ts` 67/67 × 3 (tie-break points → wins → top3 → user-id; 3 giải/3 tháng; filter kết hợp; 400/401/404; Prisma idempotent + cộng điểm qua 2 giải); live 100/100 trên server thật + Postgres `pokerclub_qa_lb02` (giải 7 người + giải thứ 2 3 người, cộng dồn global 665 = 420+245, kiểm tĩnh UI 3 tab + highlight "You" + empty states); CI run `47527450926` trên `cbadc39` success. Không phát hiện lỗi; không sửa code production. Chưa kiểm render bằng trình duyệt thật.

## ADMIN — Admin dashboard (Week 5)

### ADMIN-01 — [Muse] Admin dashboard: stats + live tables + history
- Status: **qa-passed** (2026-12-05 22:26 +07) — Issue GitHub #25 (dev, đã
  đóng); QA issue #54 đã comment kết quả + đóng. Dev commit `cf6a7f8`, docs
  commit `488330e`, QA fix commit `1baabd5` (overview `hand: null` giữa các
  hand) + `bed2296` (typecheck `onlineUsers: PublicProfile[]`), branch
  `muse/admin-01-dashboard`, đã merge/push lên `main` (xác nhận
  `git ls-remote`, `main` ở `bed2296`).
- Scope: totals (employees, online, active/completed tournaments),
  live table view, tournament history, game logs.
- Acceptance: admin sees live tables and can open any finished
  tournament's history.
- Dev: `GET /api/admin/overview` (admin-only: employees total/active/
  disabled, online = distinct users behind connected sockets, tournaments
  total/active/completed + byStatus, recentTournaments newest first max 20,
  liveTables của mọi giải STARTING/IN_PROGRESS/PAUSED với seats + profile và
  hand summary từ public hand view — phase/handNumber/pot/boardCards/
  playersActive/playersAllIn/toActPlayerId, không hole cards/deck, hand null
  khi chưa có hand; recentAudit 20 mới nhất kèm actor profile),
  `GET /api/admin/audit-log?limit=&offset=` (game log newest first, limit
  1–100 mặc định 20, total để phân trang, actor `system` → null),
  `GET /api/admin/tournaments/:id/history` (tournament + final standings
  như leaderboard + tables + audit rows của giải đó newest first;
  chưa xong → completed false + entries rỗng; lạ → 404). `AuditLogStore`
  thêm `listByEntity(entity, entityId, limit)` + `count()` và `list(limit,
  offset)` (in-memory + Prisma); gateway trả `io` về `server.ts` để đếm
  online. Web: `/admin` (`AdminDashboard.tsx`: 4 stat card, live tables,
  history — mở giải đã xong xem standings/tables/audit, game log có Load
  more; trạng thái sign-in / admin-only trung thực) + link Admin ở SiteNav;
  `lib/admin.ts` pure helpers + test `apps/web/test/admin.test.ts`.
  Không cần migration. Test mới `apps/server/test/admin-01.test.ts`
  (7 test); `npm test` 265/265; lint 0 errors (2 warning `<img>` cũ);
  typecheck pass; `db:validate` valid. Live dev trên server thật +
  Postgres 16 trống `pokerclub_dev_admin01` (script
  `hidden_files/live-dev-admin01.sh` + `live-dev-admin01.mjs`, secret
  qua env caller): 81/81 check pass (migrate deploy sạch + idempotent;
  giải A 7 người/2 bàn chơi tới champion qua driver LB-01b 41/41; history
  A completed + 7 entries ranks 1–7 points 100/80/65/55/45/45/30 + 2 bàn +
  audit complete/start + actor là admin; giải B 3 người live với hand
  pre-flop pot 150 + 4 socket online → overview employees 8/8/0, online 4
  (alice + admin đúng), tournaments 2 active 1 completed 1, liveTables 1
  đúng giải B + 3 ghế + hand summary, không có `holeCards`/`"deck"` trong
  toàn bộ overview JSON; history B completed false + entries rỗng; audit-log
  total ≥ 5 + phân trang không trùng lặp; 401/403/404 đúng mã; online về 0
  sau khi driver tắt; `next build` pass, `next start` trả `/admin` 200 với
  Suspense fallback). Bẫy: (1) `grep -c` in 0 nhưng exit 1 nên `|| echo 0`
  in thêm dòng 0 — check "không có holeCards" dùng `grep -q` + true/false.
  (2) `recentAudit` có 2 `tournament.begin` vì có 2 giải — assert theo
  đúng số giải. Chưa kiểm bằng trình duyệt thật (không có Chromium/
  Playwright trên VM) — QA kiểm render UI.
- QA: ĐẠT (2026-12-05 22:26 +07, issue #54 đã đóng). QA chạy trong clone đã
  được phép `/home/hatch/qa-db-02` (pull `main` lên `bed2296`): `npm ci`
  pass; lint 0 errors (2 warning `<img>`); typecheck exit 0 với Prisma
  client thật; `db:validate` valid; `npm test` 265/265; script QA độc lập
  `hidden_files/qa-admin01-verify.ts` 83/83 × 3 lần; live 81/81 trên server
  thật + Postgres 16 trống `pokerclub_qa_admin01` (script
  `hidden_files/live-qa-admin01.sh`); `next build` pass, `next start` trả
  `/admin` 200 với Suspense fallback; CI run `47535979706` trên `bed2296`
  completed/success, cả 2 job xanh. 2 lỗi đã sửa trong cùng lần chạy:
  (1) overview báo hand summary của hand đã xong giữa các hand — commit
  `1baabd5` (`liveHandSummary` trả `null` khi `phase === 'hand-completed'`
  + regression test); (2) CI fail typecheck — commit `bed2296`
  (`onlineUsers: PublicProfile[]`, không đổi runtime). Bẫy QA: typecheck
  qua pipe `tail` làm mất exit code; luôn `db:generate` trước typecheck
  như CI. Chưa kiểm render bằng trình duyệt thật — chỉ kiểm tĩnh source +
  shell `/admin` 200.

## QA — Testing & release (Week 6)

### QA-01 — [Muse] Game-engine test pack (PRD §13.2)
- Scope: hand rankings, best-of-7, side pots, split pots, dealer/blind
  rotation, betting rounds, all-in, showdown, elimination.
- Acceptance: every case in PRD §13.2 has a test; suite passes in CI.
- Status: **qa-passed** (dev commit `e43274e`, QA 2026-12-05 22:52 +07) —
  Issue GitHub #26 (dev, đã đóng); QA issue #55 đã comment kết quả + đóng.
  QA: `npm ci` pass; lint exit 0 (2 warning `<img>` đã biết); typecheck
  exit 0 (sau `db:generate`); `db:validate` valid; `npm test` 290/290
  (engine 129: `qa-01` 25, `betting` 24, `pots` 18, `hand` 18, `timer` 15,
  `tables` 8, `evaluator` 7, `blinds-points` 5, `cards` 4, `seating` 5);
  script QA độc lập 31/31 check pass × 3 lần (dữ liệu khác dev test, blind
  25/50: ladder + tiebreaker từng loại, best-of-7, side pot 150/400/400,
  split chip lẻ 103 và 100 chia 3, folded góp chip, uncalled bet trả lại,
  conservation ngẫu nhiên 200 hand, rotation 6 người qua 7 hand + wrap,
  heads-up button post BB, raise/re-raise + mã lỗi + short all-in không
  reopen, showdown kicker Q thắng J, board-play split 50/50/50, 2 người
  bust cùng 1 hand + `not_enough_players`, all-in runout wheel, public
  view không lộ deck/holeCards); đủ 11 case PRD §13.2 đều có test; CI run
  `47537417331` trên `3d9ab3d` completed/success, cả 2 job xanh. Không phát
  hiện lỗi; không sửa code production. Bẫy: 9 lỗi kỳ vọng trong script QA,
  không phải lỗi sản phẩm — board B1 có sẵn 2 đôi thành full house, tay
  đôi Át thua two pair (C1/C5), người thắng phải góp vào mọi tầng pot (C6),
  blind đã trừ lúc deal nên delta BB là +75, `streetPot` chỉ tính street
  hiện tại, E3 tổng pot 750, board G1 2-3-4-5 + Át tạo wheel. Không cần
  migration/live DB (engine thuần).
  `packages/poker-engine/test/qa-01.test.ts` (25 tests, 25/25 × 10 runs):
  card order (straight chain wheel → Broadway + pair 2s < 3s < 4s);
  full 10-category ladder + exact tiebreakers, incl. wheel straight
  flush vs 6-high and same-ranks-different-suits tie; `bestHandFrom7`
  (trips over two pair, 1-hole-card flush, board plays, wheel, quads,
  straight flush, flush over straight, useless hole card ignored);
  dealer + blind rotation clockwise across 4 hands with wrap-around
  (SB/BB/UTG asserted per hand) + heads-up button posts BB; showdown
  kicker decides the pot (AAK vs AAQ, rigged deck) + board-play split
  100/100; elimination of two players in one hand (AA vs two short
  stacks, rigged deck) + `not_enough_players` after. Side pots, split
  pots, betting rounds and all-in were already covered by
  `pots.test.ts` (18), `betting.test.ts` (24) and `hand.test.ts` — the
  header of `qa-01.test.ts` maps all 11 PRD §13.2 cases to their
  suites. No production code changed, no migration. `npm test`
  290/290; lint 0 errors (2 warning `<img>` cũ); typecheck pass;
  `db:validate` valid. Bẫy: 3 lỗi kỳ vọng trong test mới, không phải
  lỗi sản phẩm — kicker trùng rank trips thành four-of-a-kind
  (`trips(14, 12)` với trips Q), board Broadway tự thành straight
  trong test "hole card vô dụng", chip của người thắng elimination
  là 10200 (10000 − 100 BB + 300 pot) chứ không phải 10000.

### QA-02 — [Muse] 20-player realtime simulation test
- Scope: scripted 20 concurrent connections, register + play across
  4 tables, chat, disconnect/reconnect, browser refresh mid-hand.
- Acceptance: simulation completes without state corruption or lost chips.
- Status: **qa-passed** (2026-12-05, QA issue #56 đã đóng; dev commit
  `a477e70`) — Issue GitHub #27 (dev, đã đóng sau khi comment + tạo
  issue QA); QA issue #56 (đã đóng).
  QA độc lập (script `hidden_files/qa-qa02-verify.ts`, 216/216 check ×
  3 lần, dữ liệu khác dev: 19 người thành 4 bàn 5/5/5/4, 300 chip,
  blind 10/20, 3 hand/bàn; chat 3 tin table + 2 tin tournament mỗi
  người, rate limit 10 tin/10s không chặn nhầm; refresh ở flop,
  turn, river và người vừa all-in pre-flop — đều trả đúng hand/pot/
  hole cards, grace ~60s, nhận lại chat history; bảo toàn chip tổng
  5700, payout mỗi hand cộng đúng bằng pot; không lộ deck/hole cards
  ngoài showdown reveal); `npm test` 291/291; CI run `47539861533`
  trên `997de70` success, cả 2 job xanh. Không phát hiện lỗi.
  Test mới `apps/server/test/qa-02.test.ts` (1 test, 5/5 lần chạy):
  20 người đăng ký + seat thành 4 bàn × 5 (1000 chip, blind 25/50),
  21 socket cùng lúc (20 người chơi + admin xem cả 4 bàn); mỗi bàn
  chơi 5 hand (check/call) với kiểm tra bảo toàn chip từ seats sau
  mỗi hand — 20 ghế, mỗi người đúng 1 ghế, tổng luôn 20000 chip,
  không số dư âm, payout mỗi hand cộng đúng bằng pot; chat: mỗi
  người 1 tin table + 1 tin tournament — tin table chỉ tới đúng 5
  người bàn đó + admin, tin tournament tới đủ 21 socket; refresh
  giữa hand 2 lần (1 người rảnh ở bàn 2, 1 người tới lượt ở bàn 3):
  socket cũ đóng → `game:player_disconnected` (grace ~60s) → socket
  mới `game:reconnect` trả đúng hand/pot/hole cards cũ, chip không
  đổi, `game:player_reconnected`, nhận lại chat history, người tới
  lượt hành động được ngay; không view nào lộ deck, hole cards chỉ
  xuất hiện trong public broadcast ở `showdown` reveal có chủ đích,
  snapshot riêng tư chỉ có đúng 1 trường `holeCards` của chính người
  xem. Không sửa code production, không migration. `npm test` 291/291;
  lint 0 errors (2 warning `<img>` đã biết); typecheck pass;
  `db:validate` valid. Bẫy: public view ở hand-completed có
  `showdown.results[].holeCards` (reveal có chủ đích) nên check rò rỉ
  phải loại trừ `showdown`; `GET /api/tournaments/:id` không trả
  `registeredCount` — đếm qua `/registrations`; `game:hand_completed`
  broadcast trước khi persist seats nên check bảo toàn phải retry
  ngắn; check/call-only mỗi hand mất tối đa 50 chip nên 5 hand không
  thể loại ai — không elimination/merge trong simulation, test assert
  điều đó. Chưa kiểm bằng trình duyệt thật (không có Chromium/
  Playwright trên VM) — QA kiểm render UI nếu cần.

### QA-03 — [Muse] Security review: auth, WS, anti-cheat checks
- Status: **qa-passed** (dev commit `7a6ba40`, docs `4065f21`; QA issue
  #57 đã comment kết quả + đóng) — Issue GitHub #28 (dev, đã đóng);
  QA issue #57 (đã đóng).
- QA notes: QA chạy trong clone đã được phép `/home/hatch/qa-db-02`
  (pull `main` lên `0e11f70`). `npm ci` pass; lint 0 errors (2 warning
  `<img>` đã biết); typecheck pass; `db:validate` valid; `npm test`
  302/302. Script QA độc lập `hidden_files/qa-qa03-verify.ts`:
  3216/3216 check × 3 lần, dữ liệu khác dev test (eve/frank/grace,
  blind 10/20, 5000 chip, pot 30; giả mạo đoạn signature token; ghost
  token thử cả REST; disable grace; call rồi raise lên 80 với field
  chèn thêm; rate limit ở scope table; tin đúng 500 ký tự được chấp
  nhận; mute ở scope table; RNG 3000 lần xào đếm lá về cuối, bounds
  [28, 92]; grep toàn repo không có `Math.random`; audit kiểm qua
  REST audit-log + history). Live QA trên server thật + Postgres 16
  trống `pokerclub_qa_qa03` (script `hidden_files/live-qa-qa03.sh` +
  `live-qa-qa03.mjs`): 44/44 shell + 33/33 driver WS pass (migrate
  sạch + idempotent; audit rows có thật trong `AuditLog` với actor
  đúng — mute/unmute ghi `entityId` là table id vì mute ở scope
  table; token grace trước khi disable → 401 REST + WS
  `connect_error` trong lúc DISABLED, re-enable dùng lại được; hand
  thật pot 30→50 sau call, không `deck` ở payload nào; rate limit
  live 10 tin/10s, tin 11 → `rate_limited`). CI run `47543300728`
  trên `4065f21` và `47543492745` trên `0e11f70` đều success. Cả 2
  fix của dev đứng vững khi kiểm độc lập. Không phát hiện lỗi; không
  sửa code production. Bẫy QA: (1) broadcast tin 500 ký tự về muộn
  làm sai check "tin bị từ chối không broadcast" — thêm sleep trước
  khi chụp baseline. (2) Live driver treo vì tạo cả 5 socket rồi mới
  `awaitConnect` — kiểm `socket.connected` trước + timeout 10s.
  (3) Driver crash vì shell quên truyền `GRACE_ID` — bổ sung env +
  guard. (4) Assert sai `entityId` của row `chat.mute` (là table id
  khi mute ở scope table). (5) Ngưỡng RNG [30, 90] hơi chặt (~3.7σ)
  nên 1/7 lần chạy chạm ngưỡng — nới thành [28, 92].
- Scope: role guards on admin endpoints, WS room permission checks,
  no deck/chip mutation from client, audit log coverage.
- Acceptance: checklist from PRD §10 passes; findings filed as issues.
- Dev notes: `apps/server/test/qa-03.test.ts` mới (11 test, 11/11 × 10
  lần chạy): auth — token thiếu/sai secret/hết hạn/giả payload →
  401, login ngoài whitelist → 403, token ký cho user không tồn tại
  → WS `connect_error`; admin-guard matrix — 12 admin endpoint ×
  anon 401 / player 403 / admin qua guard; WS rooms — chưa đăng ký
  không vào được tournament room (`not_registered`), chưa ngồi không
  vào được table room (`not_seated`), admin spectator nhận snapshot
  với `holeCards: null`, không `deck` ở bất kỳ payload nào; WS
  actions — admin không act được (`not_seated`), người chưa tới lượt
  không act được (`not_your_turn`) kể cả khi giả `userId` trong
  payload, action kèm field chèn thêm (`chips`/`chipBalance`/`deck`/
  `holeCards`) chỉ áp dụng phần hợp lệ (call 100 → pot 150→250, chip
  9900, người khác không đổi); no client mutation — PATCH /me bỏ qua
  `role`/`status`/`chipBalance`, PATCH tournament với `status` → 400
  và status vẫn DRAFT, route seat/chip không tồn tại → 404, profile
  công khai không lộ email/status; chat — rate limit 10 tin/10s (tin
  11 → `rate_limited` + `retryAfterMs`), ký tự điều khiển bị strip,
  markup lưu nguyên dạng text, >500 ký tự → `message_too_long`, chỉ
  admin mute được (player → `forbidden`), người bị mute gửi →
  `muted` và không broadcast; RNG — `shuffleDeck` là hoán vị 52 lá
  (5200 lần xào, mỗi lá về đầu ~100 lần trong [55,145]), source dùng
  `node:crypto randomInt`, không `Math.random`; audit — create/edit
  tournament, disable/enable user, start, mute/unmute đều có row.
  PRD §10 rows không test được ở đây: TLS/encryption-at-rest (thuộc
  deployment) và CORS — đều filed thành issue follow-up (xem dưới).
  `npm test` 302/302; lint 0 errors (2 warning `<img>` đã biết);
  typecheck pass; `db:validate` valid. Live dev trên server thật +
  Postgres 16 trống `pokerclub_dev_qa03` (script
  `hidden_files/live-dev-qa03.sh` + `live-dev-qa03.mjs`, secret qua
  env caller): 36/36 check pass (migrate deploy sạch 5 migration,
  idempotent; audit rows `tournament.create`/`update`,
  `user.disable`/`enable`, `chat.mute`/`unmute` có thật trong bảng
  `AuditLog` với actor đúng; token của bob trước khi disable → 401
  REST + WS `connect_error` trong lúc DISABLED, re-enable thì token
  cũ dùng lại được; mute/unmute live qua WS). Bẫy: (1) VM đã reset
  làm mất Postgres — cài lại `postgresql-16` qua apt rồi mới chạy
  live. (2) Driver live lần đầu fail `MODULE_NOT_FOUND` vì
  `createRequire` từ `hidden_files/` không thấy `socket.io-client`
  — import ESM bằng đường dẫn tuyệt đối vào `work/node_modules`
  như các driver trước. (3) Check WS token-disabled phải chạy TRONG
  lúc tài khoản còn DISABLED — chạy sau khi re-enable thì token cũ
  hợp lệ trở lại (đúng thiết kế) nên driver chia 2 mode
  `disabled`/`live`. (4) Test `game:action` lần đầu assert broadcast
  đồng bộ sau ack — race đã biết từ WS-02, chờ event thay vì assert
  ngay. (5) `contributed` của hand player chỉ fold-in khi chuyển
  street — giữa street phải assert qua betting round (`pot`/`bet`).
  (6) `privateHandView` luôn có key `holeCards` (null với
  non-player) nên assert `=== null`, không assert thiếu key.
  (7) `[...cards].sort()` mặc định không sắp xếp object — so sánh
  theo string key. Chưa kiểm bằng trình duyệt thật (không có
  Chromium/Playwright trên VM) — QA kiểm render UI nếu cần.
- Findings (2 lỗi thật đã sửa trong cùng lần chạy): (1) Token của
  tài khoản bị disable vẫn dùng được tới hết hạn 24h trên mọi
  endpoint REST và WS connect — `authenticate` chỉ kiểm JWT, gateway
  middleware chỉ tin payload token (role cũng lấy từ token). Đã sửa:
  cả hai đều tra user từ store, từ chối DISABLED, role WS lấy từ DB
  (`server.ts` `authenticate`, `gateway.ts` middleware). (2) Thiếu
  audit row cho 3 thay đổi game state của admin: tạo tournament,
  sửa tournament, mute/unmute chat. Đã sửa: thêm
  `tournament.create` / `tournament.update` / `chat.mute` /
  `chat.unmute` (gateway best-effort như row completion). Test
  `admin-01.test.ts` cập nhật expectation history audit (thêm
  `tournament.create` — hành vi mới đúng).
- Follow-up issues đã tạo: CORS `origin: true` (#58) và production
  hardening TLS/JWT_SECRET (#59).
- **#58 DEV-DONE (2026-12-06 00:17 +07):** dev commit `e1e381a` + docs
  `199ff4c` đã push lên `main` (xác nhận `git ls-remote`); issue dev
  #58 đã comment + đóng; issue QA #60 đã tạo — **QA ĐẠT 2026-12-06
  00:35 +07** (xem dưới; breakdown qa-passed commit này). Không phát
  hiện lỗi; không sửa code production.
  Branch `muse/cors-allowlist-58` (đã merge `--ff-only` vào `main`,
  đã xóa). Nội dung: `apps/server/src/cors.ts` mới (pure):
  `normalizeOrigin` (chỉ bare http(s) origin — lowercase scheme/host,
  bỏ trailing slash; path/query/fragment/userinfo/scheme khác → null),
  `parseAllowedOrigins` (comma-separated, trim, dedupe, bỏ entry lỗi),
  `resolveAllowedOrigins` (env có ≥1 origin hợp lệ thì dùng, không thì
  default dev `http://localhost:3000` + `http://127.0.0.1:3000`),
  `isOriginAllowed` (không có header `Origin` → cho qua — không phải
  browser cross-origin request; có thì phải khớp đúng allowlist),
  `createSocketCorsChecker` (dạng callback cho Socket.IO),
  `corsHeadersForOrigin` / `corsPreflightHeaders` (ACAO echo +
  credentials + `Vary: Origin`; preflight thêm Allow-Methods
  GET/POST/PATCH/DELETE/OPTIONS, Allow-Headers Content-Type +
  Authorization, Max-Age 86400). `gateway.ts` dùng checker thay cho
  `origin: true`; `server.ts` set ACAO cho REST + trả preflight OPTIONS
  204 ngay đầu handler (origin lạ → 204 không ACAO); `index.ts` đọc
  `CORS_ALLOWED_ORIGINS`, log allowlist khi khởi động, truyền vào
  `createAppServer` qua `corsAllowedOrigins` (mặc định dev khi test
  không truyền). Không cần migration. `docs/api-contract.md` thêm mục
  CORS. Test mới `apps/server/test/cors.test.ts` (9 test: unit
  normalize/parse/resolve/isAllowed/headers/checker + integration qua
  stack HTTP+WS thật — REST ACAO chỉ cho origin allowlist, preflight
  204 đúng headers, WS origin allowlist connect / evil
  `connect_error` / không Origin connect, default allowlist
  localhost:3000 connect + evil bị từ chối; lưu ý `fetch` của Node
  cấm set header `Origin` nên test REST dùng `node:http` thô).
  `npm test` 311/311; lint 0 errors (2 warning `<img>` đã biết);
  typecheck pass. Live dev trên server thật (script
  `hidden_files/live-dev-cors58.sh` + `live-dev-cors58.mjs`, secret qua
  env caller, in-memory store — CORS là tầng transport, không cần DB):
  11/11 check shell + 6/6 check driver pass (log khởi động in đúng
  allowlist; REST ACAO echo + credentials chỉ cho origin allowlist,
  preflight 204; WS origin allowlist connect, evil bị từ chối, không
  Origin connect, origin allowlist + không token/token sai vẫn bị từ
  chối — CORS là lớp thứ hai, JWT vẫn là biên auth). Chưa kiểm bằng
  trình duyệt thật (không có Chromium/Playwright trên VM) — QA kiểm
  render UI nếu cần.
  **QA #60 ĐẠT (2026-12-06 00:35 +07):** issue QA #60 đã comment kết
  quả + đóng. QA chạy trong clone đã được phép `/home/hatch/qa-db-02`
  (pull `main` lên `a060ca4`), KHÔNG tạo clone mới. Kết quả QA:
  `npm ci` pass; lint exit 0 (2 warning `@next/next/no-img-element`
  đã biết); typecheck exit 0; `db:validate` valid; `npm test`
  311/311; script QA độc lập `hidden_files/qa-qa60-verify.ts` 72/72
  check pass × 3 lần (dữ liệu khác dev test: allowlist
  `https://play.pokerclub.example` + `http://127.0.0.1:3000`, user
  mia PLAYER + omar ADMIN, env lẫn junk `ftp://x`/`bogus`/`ws://` +
  duplicate + uppercase + trailing slash; WS: player + origin
  allowlist connect, uppercase+slash connect, evil/subdomain
  spoof/suffix spoof/`:8443`/`null`/`localhost:3000`-không-trong-list
  đều `connect_error`, origin allowlist + không token/token sai secret
  vẫn `connect_error`, không Origin connect; default allowlist:
  `http://127.0.0.1:3000` connect + origin lạ bị từ chối; REST: ACAO
  echo lowercase đã normalize + credentials + `Vary: Origin` chỉ cho
  origin allowlist, 401 vẫn mang ACAO cho origin allowlist, preflight
  trên `/api/auth/login` 204 + methods gồm PATCH/DELETE + headers gồm
  Authorization + max-age 86400, origin lạ 204 không ACAO, preflight
  không Origin 204 không ACAO; normalize: `:443` mặc định bị strip,
  `:8443` giữ nguyên, `null`/`ws:`/`wss:` bị từ chối; grep source:
  không còn `origin: true` trong code gateway); live QA trên server
  thật + Postgres 16 trống `pokerclub_qa_qa60` (script
  `hidden_files/live-qa-qa60.sh` + `live-qa-qa60.mjs`, secret random
  tạo mới cho lần chạy): 32/32 check shell + 10/10 check driver pass
  (migrate deploy sạch 5 migration, idempotent; log khởi động in đúng
  allowlist đã resolve từ env lẫn junk; REST ACAO/preflight live đúng;
  WS live: evil/`localhost:3000` bị từ chối, không token/token rác bị
  từ chối, join_table trả `game:state` không có key `deck`; server thứ
  hai với env chỉ toàn junk → log fallback về default dev
  `http://localhost:3000` + `http://127.0.0.1:3000` và REST ACAO đúng
  theo default). CI run `47547079770` trên `a060ca4`
  completed/success, cả 2 job xanh (run trên `199ff4c` bị cancelled do
  push `a060ca4` supersede, không phải lỗi — pattern đã biết).
  **Bẫy:** (1) check grep `origin: true` trong gateway fail giả —
  chuỗi đó chỉ còn trong comment mô tả hành vi cũ, code thật dùng
  `createSocketCorsChecker`; đã sửa script QA strip comment trước khi
  grep. (2) `signJwt` cần `sub` là user id (gateway tra
  `users.findById(payload.sub)`), không phải email — script QA ban đầu
  ký `sub: email`; đã sửa lấy id từ user đã tạo. (3) `createRequire`
  từ `hidden_files/` không thấy `socket.io-client` — require bằng
  đường dẫn tuyệt đối vào `qa-db-02/node_modules` (bẫy đã biết từ
  QA-03). Chưa kiểm bằng trình duyệt thật (không có
  Chromium/Playwright trên VM) — test pack chỉ, không có UI mới.
- **#59 DEV-DONE (2026-12-06 00:47 +07):** dev commit `9a3c429` đã push
  lên `main` (xác nhận `git ls-remote`, `main` ở `9a3c429`); issue dev
  #59 đã comment + đóng; issue QA #61 đã tạo — **QA ĐẠT 2026-12-06
  00:54 +07** (xem dưới; breakdown qa-passed commit này). Không tạo
  branch task (dev thẳng trên `main` sau khi rebase lên `fcec874` —
  commit qa-passed của #58 từ lần chạy QA song song). Nội dung:
  `apps/server/src/config.ts` mới (pure): `resolveJwtSecret` —
  `NODE_ENV=production` + `JWT_SECRET` thiếu/trống/bằng dev default
  công khai → throw (fail-fast, exit 1 với `[auth] Refusing to start`);
  dev giữ default để local stack zero-config; `index.ts` dùng hàm này,
  in lỗi ra stderr + `process.exit(1)`, log xác nhận khi production
  chạy với secret thật. `docs/deployment.md` mới: server chỉ listen
  HTTP thường, production phải chạy sau TLS termination (reverse
  proxy / load balancer, không expose :3001 trực tiếp), bảng env bắt
  buộc production, hành vi fail-fast, checklist pre-public (TLS +
  redirect HTTP→HTTPS, HSTS, CORS allowlist = domain thật,
  `JWT_SECRET` từ secret manager, DB + backup/encryption at rest,
  whitelist login, audit secret). `README.md` thêm mục Production
  deployment + link docs; `docs/api-contract.md` §1.1 ghi chú
  fail-fast. `docker-compose.yml` set `JWT_SECRET` placeholder ghi rõ
  local-dev-only — image bake `NODE_ENV=production` nên không có nó
  thì container từ chối start, kể cả smoke test CI; production phải
  override từ secret manager. Test mới
  `apps/server/test/prod-hardening.test.ts` (7 test: unit
  resolveJwtSecret + spawn entrypoint thật — production thiếu secret
  và dùng dev default đều exit 1, production có secret thật và dev
  không secret đều start + `/health` 200). Không cần migration.
  `npm test` 318/318; lint 0 errors (2 warning `<img>` đã biết);
  typecheck pass; `docker-compose.yml` parse đúng (không có Docker
  CLI trên VM nên smoke test compose chờ CI). Live dev trên server
  thật (script `hidden_files/live-dev-prod59.sh`, secret random tạo
  mới cho lần chạy, in-memory store — fail-fast chạy trước khi chạm
  DB): 8/8 check pass (prod thiếu secret / dev default đều exit 1;
  prod secret thật start, `/health` 200, login ký token bằng secret
  production và `/users/me` chấp nhận; dev không secret start kèm
  warning dev default). Bẫy: push đầu bị reject vì `main` remote đã
  tiến lên `fcec874` (commit qa-passed #58 của lần chạy QA song song)
  — rebase dev commit lên `origin/main` rồi push lại, không push
  --force. Chưa kiểm bằng trình duyệt thật (không có
  Chromium/Playwright trên VM) — test pack chỉ, không có UI mới.
  **QA #61 ĐẠT (2026-12-06 00:54 +07):** issue QA #61 đã comment kết
  quả + đóng. QA chạy trong clone đã được phép `/home/hatch/qa-db-02`
  (pull `main` lên `b229b08`), KHÔNG tạo clone mới. Kết quả QA:
  `npm ci` pass; lint exit 0 (2 warning `@next/next/no-img-element`
  đã biết); typecheck exit 0; `db:validate` valid; `npm test`
  318/318; script QA độc lập `hidden_files/qa-qa61-verify.ts` 19/19
  check pass × 3 lần (dữ liệu khác dev test: secret random mới mỗi
  lần chạy, email `qa61.verifier@company.example` — unit
  `resolveJwtSecret`: dev fallback, `NODE_ENV='Production'` /
  `'production '` không tính là production, dev default bọc whitespace
  ở production vẫn bị từ chối, secret chỉ whitespace/tab bị từ chối;
  spawn entrypoint thật: prod thiếu secret / whitespace-only / dev
  default bọc whitespace đều exit 1 + stderr `[auth] Refusing to
  start`; prod + secret random mới start, log `[auth]
  NODE_ENV=production — JWT_SECRET is set.`, `/health` 200, login
  whitelist → token, `/users/me` 200, token giả ký bằng dev default →
  401, token giả ký bằng secret random khác → 401, login ngoài
  whitelist → 403 `not_whitelisted`, token verify được dưới secret
  production và KHÔNG verify được dưới dev default; dev (không
  `NODE_ENV`) + không secret start kèm warning dev default,
  `/health` 200; `NODE_ENV='Production'` + không secret start);
  live QA trên server thật + Postgres 16 trống `pokerclub_qa_qa61`
  (script `hidden_files/live-qa-qa61.sh`): 17/17 check pass
  (`prisma generate`, `migrate deploy` sạch + idempotent, đủ 5 bảng;
  fail-fast vẫn nổ exit 1 khi đã có `DATABASE_URL` thật, chưa tạo
  user row nào; prod + Postgres + secret random: `/health` 200,
  login → token, `/users/me` 200, user row persist trong Postgres,
  token giả dev default → 401, ngoài whitelist → 403; restart server
  cùng DB + cùng secret: token cũ vẫn dùng được, re-login 200, vẫn
  đúng 1 user row). Docs: `docs/deployment.md` đúng kiến trúc + checklist
  pre-public đầy đủ; README link tới docs; `docs/api-contract.md`
  §1.1 ghi chú fail-fast. Docker/CI: `docker-compose.yml` YAML hợp lệ,
  placeholder `dev-only-compose-secret-change-me` ghi rõ local-dev-only;
  CI run `47549046303` trên `b229b08` completed/success, cả 2 job xanh
  (`lint + typecheck + test` và `docker build + compose smoke test` —
  smoke test chạy `docker compose up -d --wait`). Run trên `9a3c429` bị
  cancelled do push `b229b08` supersede, không phải lỗi — pattern đã
  biết. **Ghi chú:** chỉ exact-match dev default bị từ chối ở
  production (secret nhìn giống nhưng khác ký tự được coi là secret
  riêng — đúng rule đã ghi); `docker-compose.yml` ship placeholder
  secret công khai để local chạy được — docs đã cảnh báo rõ không phải
  production secret, production phải override từ secret manager.
  **Bẫy:** (1) script QA gõ `/users/me` thiếu tiền tố `/api` ở 3 chỗ
  nên nhận 404 giả — đã sửa thành `/api/users/me`. (2) Live QA lần
  đầu fail vì `prisma generate` chưa chạy trong clone QA và DB mới
  tạo chưa `OWNER poker` nên migrate bị `permission denied for schema
  public` — đã sửa script theo pattern các lần live trước. (3) Check
  token-giả live lần đầu pass giả vì one-liner `node -e` parse id sai
  (JSON.parse trên UUID trần) khiến token rỗng → 401 vì thiếu token —
  đã sửa dùng `process.argv[1]` trực tiếp, chạy lại 17/17 sạch. Chưa
  kiểm bằng trình duyệt thật (không có Chromium/Playwright trên VM) —
  test pack chỉ, không có UI mới. **Toàn bộ task trong breakdown + cả
  2 follow-up QA-03 (#58, #59) đã qa-passed — game Company Poker Club
  hoàn thành theo danh sách task đã duyệt.**

## WEB — Web UI completion (post-breakdown)

### WEB-02 — [Muse] Sign-in UI + wired dashboard/tournaments/profile
- Status: **qa-passed** (2026-12-06) — Issue GitHub #62 (dev, đã đóng);
  QA issue #63 (đã comment kết quả + đóng).
- Kiểm chứng QA: `npm ci` + `npm test` 330/330; lint 0 errors (2 warning
  `<img>` đã biết); typecheck pass; `next build` pass; script QA độc lập
  `qa-web02-verify.ts` cho `lib/session.ts` 10/10 (dữ liệu QA tự chọn).
  Live trên server thật + Postgres riêng của QA (`pokerclub_qa_web02`):
  25/25 check API pass (ngoài whitelist → 403, email sai → 400, admin
  tạo giải, player tạo giải → 403, đăng ký giải, PATCH/GET `/users/me`,
  token giả/hết hạn → 401). Live bằng trình duyệt thật trên stack QA
  (web build same-origin qua proxy + tunnel): 9/10 bước PASS — form đăng
  nhập, lỗi whitelist đúng wording, dashboard chào "Ali" + giải
  "QA WEB-02 Sunday", Tournaments đúng giải + player không thấy form tạo
  giải, Profile sửa nickname/department lưu bền + reload giữ, đăng xuất
  về form đăng nhập, admin thấy form tạo giải + tạo "QA UI Created",
  waiting room/leaderboard/admin/game-room hồi quy tốt với token từ UI.
  Bước token giả không chạy trực tiếp được trên trình duyệt QA (không mở
  được DevTools Console) — đã bao phủ bằng API 401 live + code map 401 →
  xóa token → render `SignIn` + luồng đăng xuất chứng minh live. Ghi chú
  nhỏ: `displayNameOf` trả nickname có khoảng trắng thừa nguyên dạng
  (browser collapse khi render nên không thấy). Bẫy: domain free
  localhost.run rotate 2 lần giữa chừng (browser đầu fail "no tunnel")
  — QA chuyển sang proxy same-origin + 1 tunnel duy nhất và chạy lại từ
  đầu; mật khẩu role Postgres `poker` bị QA đổi tạm rồi khôi phục về
  `poker` + restart demo `poker-api` (demo `/health` 200).
- Bối cảnh: khi mở lại link demo (2026-12-06) mới phát hiện web app
  chưa từng có màn hình đăng nhập — mọi component chỉ đọc JWT từ
  `localStorage` (`cpc_token`), không UI nào gọi `POST
  /api/auth/login`; trang chủ, danh sách giải đấu và profile vẫn là
  khung tĩnh WEB-01. Game chơi được qua API/WS nhưng không qua trình
  duyệt. Task này bổ sung đúng tầng UI còn thiếu, không đổi backend.
- Đã làm: `lib/session.ts` (helper thuần: validate email, map mã lỗi
  đăng nhập → thông báo thân thiện, chọn giải đấu tiếp theo, tìm hàng
  leaderboard của tôi); component `SignIn` (form email + tên → login →
  lưu token → reload); `DashboardHome` nối API thật (chào theo tên,
  giải tiếp theo, thống kê của tôi, giải gần đây, preview
  leaderboard, đăng xuất); `TournamentList` nối API thật + form tạo
  giải cho admin; `ProfileView` xem/sửa profile qua `PATCH
  /api/users/me` + đăng xuất; các trang `/`, `/tournaments`,
  `/profile` chuyển sang shell `connection()` + `<Suspense>` như
  LB-02; sửa các dòng chữ cũ "sign in through the API" trong
  GameRoomLoader/PokerTable/WaitingRoom/LeaderboardBoard/
  AdminDashboard trỏ về đăng nhập ở dashboard. Test mới
  `apps/web/test/session.test.ts` (12 test).
- Kiểm chứng dev: `npm test` 330/330; lint 0 errors (2 warning
  `<img>` đã biết); typecheck pass; `next build` pass. Kiểm chứng
  live bằng trình duyệt thật trên bản demo công khai (tunnel
  localhost.run, DB Postgres `pokerclub_demo`): form đăng nhập hiện,
  đăng nhập `nguyen@pokerclub.demo` thành công không cần mật khẩu,
  dashboard hiện "Welcome back, Nguyen" + giải "Sunday Demo -
  Company Poker Club", trang Tournaments liệt kê đúng giải, phòng
  chờ đăng ký thành công (1/20 players).

### DOC-01 — [Muse] Complete deployment docs + Docker Compose (web + API)
- Status: **qa-passed** (2026-12-07) — Issue GitHub #64 (dev, đã đóng);
  QA issue #65 (đã comment kết quả + đóng).
- Đã làm (commit `e60ecef`): web service trong `docker-compose.yml`
  (`apps/web/Dockerfile`: `next build` + `next start` trên :3000);
  `.env.example` thêm `NODE_ENV`, `CORS_ALLOWED_ORIGINS`,
  `NEXT_PUBLIC_API_URL`; `docs/deployment.md` viết lại thành hướng dẫn
  deploy end-to-end (compose + manual, same-origin vs separate-origins,
  mẫu Caddy/nginx, tạo admin đầu tiên + giải đấu đầu tiên,
  troubleshooting); `README.md` và `apps/web/README.md` sửa các đoạn
  lỗi thời (server không còn "chỉ có GET /health", test là 330 không
  phải 20, web đã có data thật + image riêng).
- Kiểm chứng QA: `npm test` 330/330; lint 0 errors (2 warning `<img>`
  đã biết); typecheck pass; `next build` pass với
  `NEXT_PUBLIC_API_URL` khác nhau — bundle in đúng origin được build
  (kiểm chứng `https://api.qa.example` in vào chunk, không còn
  `localhost:3001`); `docker compose config` hợp lệ; không đổi code
  runtime (chỉ docs/compose/Dockerfile, `git diff` không có file
  `.ts`/`.tsx`/`.js`); không có secret thật được commit. CI trên
  `main` xanh cả 2 job, gồm job `docker build + compose smoke test`
  (`docker compose up -d --wait` + `curl /health`) — bước này không
  chạy được trên VM dev (daemon không pull được image từ Docker Hub).
- QA sửa 2 lỗi nhỏ trong cùng lần chạy (commit `1b0b89e`): (1)
  `docker-compose.yml` dùng `${NEXT_PUBLIC_API_URL:-...}` nên giá trị
  rỗng (cách deploy same-origin theo docs) bị thay bằng default
  localhost — đổi sang `${NEXT_PUBLIC_API_URL-...}`, kiểm chứng
  `docker compose config` cả 3 trường hợp (unset → localhost:3001,
  rỗng → `""`, origin riêng → giữ nguyên); (2) ví dụ tạo giải trong
  `docs/deployment.md` dùng `blindIntervalMinutes` — API chỉ nhận
  `blindInterval` (theo `docs/api-contract.md`), trường lạ bị bỏ qua
  lặng lẽ nên đổi thành `blindInterval`.

## XÌ RÁCH — Blackjack, bàn tự do, luân phiên làm cái (post-breakdown)

Nguyen chốt 2026-12-07 ~21:23 +07: thêm game xì rách kiểu bàn tự do,
luân phiên làm cái (không phải bot cái, không phải giải đấu). Luật: cái
rút < 16, dằn ≥ 16; thắng thường 1:1, xì dách/ngũ linh/xì bàn 2:1, hòa
hoàn cược; làm cái cần chip ≥ 5× maxBet, quyền cái xoay chiều kim đồng
hồ mỗi ván; buy-in chip ví → ghế, rời bàn trả chip. Plan tổng thể ở
`docs/xi-rach-breakdown.md` (XB-01..XB-08, issue GitHub #66..#73).

### XB-01 — [Muse] DB cho xì rách (bàn, ghế, ván, hành động)
- Status: **qa-passed** (2026-12-07) — Issue GitHub #66 (đã đóng);
  QA issue #74 đã đạt và đóng.
- Đã làm: thêm 4 enum (`BlackjackTableStatus`, `BlackjackHandStatus`,
  `BlackjackActionType`, `BlackjackPlayerStatus`) + 5 model
  (`BlackjackTable`, `BlackjackSeat`, `BlackjackHand`,
  `BlackjackHandPlayer`, `BlackjackAction`) vào `schema.prisma`, nối
  relation vào `User`; migration mới
  `20261207213000_xb01_blackjack_tables` (sinh bằng
  `prisma migrate diff` với shadow DB `prisma_migrate_shadow_db`, vì
  role `poker` không có quyền tạo DB); `chipBalance` không âm bằng CHECK
  constraint `BlackjackSeat_chipBalance_non_negative` (raw SQL như
  DB-02); plan tổng thể ghi vào `docs/xi-rach-breakdown.md`; test mới
  `apps/server/test/migration-xb01.test.ts` (9 test).
### XB-02 — [Muse] Engine xì rách thuần (chia bài, tính điểm, settle)
- Status: **qa-passed** (2026-12-07, QA issue #77) — Issue GitHub #67; dev commit `e65ce7f`.
- Đã làm: file mới `apps/server/src/blackjack-engine.ts` (pure function,
  không chạm DB/WS, tái dùng `Card`/`createDeck`/`shuffleDeck` từ
  `@company-poker-club/poker-engine`): `handValue` (A linh hoạt 1/11),
  `isBlackjack` (A + 10/J/Q/K, đúng 2 lá), `isXiBan` (2 lá A),
  `isFiveCard` (đúng 5 lá, tổng ≤ 21), `isBust`, `handKind`,
  `dealerShouldHit` (rút < 16, dằn ≥ 16), `dealBlackjack` (chia vòng
  tròn, không trùng lá, không mutate deck), `newShuffledDeck`,
  `dealerPlay` (cái rút tới ≥ 16 từ bộ bài cho trước), `settleHand`
  (thắng thường 2× cược, xì dách/xì bàn/ngũ linh 3× cược, hòa hoàn cược,
  thua 0; cái quắc thì mọi người chưa quắc đều thắng, xì dách vẫn 3×;
  cái xì dách thắng mọi tay không phải xì dách, xì dách gặp xì dách hòa;
  người quắc luôn thua kể cả khi cái quắc). Test mới
  `apps/server/test/blackjack-02.test.ts` (17 test).
- Kiểm chứng dev: `npm test` 359/359 (342 cũ + 17 mới); lint 0 errors
  (2 warning `<img>` đã biết ở PokerTable.tsx); typecheck pass.
- Kiểm chứng QA (#77): `npm test` 359/359, lint 0 errors, typecheck pass
  trên commit dev `e65ce7f`; 22 kiểm chứng biên độc lập gọi thẳng engine
  đều PASS (A linh hoạt nhiều lá, ngũ linh đúng 5 lá, dằn soft 16, không
  mutate deck/hand, xì bàn/ngũ linh thua cái xì dách nhưng thắng 3× trước
  21 thường của cái, hòa 21–21, cái ngũ linh 21 chỉ tính là 21).
### XB-03 — [Muse] API bàn xì rách + đặt cược + luân phiên làm cái
- Status: **qa-passed** (2026-12-07) — Issue GitHub #68 (đã đóng);
  QA issue #78 đã đóng (QA đạt).
- Đã làm: file mới `apps/server/src/blackjack.ts` —
  `BlackjackTableStore` + `InMemoryBlackjackTableStore` (create/list/
  find/join/leave/topup/bet), `nextDealerSeatNumber` (xoay chiều kim
  đồng hồ, bỏ qua ghế < 5× maxBet / không active / đã cược mở ván,
  wrap-around, giữ cái khi chỉ còn 1 người đủ chip, null khi không ai
  đủ), `nextFreeSeatNumber`, `validateBlackjackTableCreate`,
  `validateChipAmount`; `WalletStore` (`walletBalance`/`adjustWallet`,
  ví không bao giờ âm) trên cả 2 user store; `PrismaBlackjackTableStore`
  trong `db.ts` (mọi chuyển chip trong 1 transaction, `@@unique` +
  CHECK ví là backstop chống race); migration mới
  `20261207220500_xb03_blackjack_wallet` (sinh bằng
  `prisma migrate diff` với shadow DB): `User.chipBalance` BIGINT
  DEFAULT 10000 + CHECK `User_chipBalance_non_negative`; 7 route mới
  trong `server.ts` (`POST/GET /api/blackjack/tables`, `GET .../:id`,
  `POST .../join|leave|topup|bet`), audit `blackjack.table.*`, kèm
  `GET /api/users/me` lộ `chipBalance` read-only (PATCH vẫn không sửa
  được — test QA-03 cập nhật theo hợp đồng mới); docs api-contract §1.11.
  Test mới `apps/server/test/blackjack-03.test.ts` (16 test) +
  `migration-xb03.test.ts` (3 test).
- Kiểm chứng dev: `npm test` 378/378 (359 cũ + 19 mới); lint 0 errors;
  typecheck pass; `prisma migrate deploy` sạch trên DB scratch mới (7
  migration, `chipBalance` DEFAULT 10000, CHECK có mặt, UPDATE ví về -1
  bị DB từ chối); DB scratch đã xóa.

### XB-04 — [Muse] WebSocket gameplay xì rách
- Status: **qa-passed** (2026-12-07) — Issue GitHub #69; QA issue #84 đã đóng.
- Đã làm: file mới `apps/server/src/blackjack-game.ts` — live hand
  machine thuần + view riêng/công khai (`createLiveHand`,
  `applyBlackjackAction`, `runDealerPlayAndSettle`, `dealerNet`,
  `privateBlackjackHandView` / `publicBlackjackHandView` /
  `bettingBlackjackHandView`, `InMemoryBlackjackGameStore`); mở rộng
  `BlackjackTableStore` (`openHand` / `deal` / `recordAction` /
  `settle`) trên cả 2 store (`blackjack.ts` in-memory + `db.ts`
  Prisma, settle trong 1 transaction, idempotent); gateway
  (`gateway.ts`) thêm room `blackjack-table:<id>` + events
  `blackjack:join_table` / `leave_table` / `deal` / `action` /
  `reconnect` (+ `disconnect` ghi nhận reconnect như poker), timer
  đặt cược 20s (arm từ route bet qua `blackjackEvents`, lazy-arm khi
  join) + lượt 20s (tự dằn, grace-aware), idempotency key cho action;
  `server.ts` nối store + hook + config timeouts/deck; docs
  api-contract §2 (mục XB-04 + bảng Server → Client). Test mới
  `apps/server/test/blackjack-04.test.ts` (12 test, deck cố định qua
  seam `blackjackDeck`).
- Kiểm chứng dev: `npm test` 390/390 (378 cũ + 12 mới); lint 0 errors
  (2 warning `<img>` đã biết ở PokerTable.tsx); typecheck pass.
- Kiểm chứng QA (#84, 2026-12-07): 12 kiểm chứng biên độc lập
  (`apps/server/test/qa-xb04-checks.test.ts`, giữ lại làm regression)
  đều PASS — xì bàn 3×, cái quắc trả 2×, blackjack vs blackjack hòa,
  ngũ linh thua cái xì dách, cái tự thấy bài mình / khán giả chỉ thấy
  lá ngửa, sai phase bị từ chối, hết bài không rút được, input hand
  không bị mutate; reconnect sau deadline được lượt mới, action không
  có ván live / reconnect khi chưa ngồi bàn bị từ chối,
  `action_updated` chỉ mang view công khai, cái tự rút < 16 lên 18
  qua WS thật; settle Prisma idempotent trên Postgres thật (DB scratch:
  settle 2 lần chỉ trừ chip 1 lần, bob 10.400 / cái 9.600, bàn OPEN).
  Live demo: 1 ván thật qua WS (cái quắc 24, người 18 thắng 400, tổng
  chip bảo toàn 30.000; 12 state trước settle không lộ bài) + 1 ván
  cái xì dách thắng ngay; dữ liệu test đã dọn (0 bàn, 0 ván, 5 ví về
  10.000). QA sửa 3 lỗi nhỏ trong cùng lần chạy: (1) bài cái lộ ở
  `blackjack:action_updated` khi phase chuyển DEALER_PLAY — giờ chỉ
  lật ở SETTLED; (2) snapshot `blackjack:reconnect` gửi trước khi cấp
  lượt mới nên deadline đã hết hạn vẫn hiện cho người reconnect — giờ
  cấp lượt mới trước rồi mới gửi snapshot (+ broadcast state cho cả
  bàn); (3) `value` của cái ở view của chính cái vẫn tính theo lá
  ngửa dù cái thấy đủ 2 lá — giờ tính đủ bài khi người xem là cái.
  Sau fix: `npm test` 402/402, lint 0 errors, typecheck pass.
- Lưu ý: cái chỉ cần ≥ 5× maxBet để làm cái (XB-03) nhưng một bàn
  toàn thắng đặc biệt có thể nợ hơn số đó — người chơi luôn được trả
  đủ, ghế cái floor ở 0 (phần thiếu coi như nhà cái bù); QA/XB-06 có
  thể đặt lại luật khi kiểm toán chip.

### XB-05 — [Muse] Web UI bàn xì rách
- Status: **qa-passed** (2026-12-08) — Issue GitHub #70 (đã đóng); QA issue #90 đã đóng (QA ĐẠT, QA commit `85cb9c3`).
- Đã làm: lib thuần mới `apps/web/src/lib/blackjack-table.ts`
  (shape snapshot `blackjack:state`, nhãn phase/status/outcome,
  đếm ngược deadline tuyệt đối, `canBetBlackjack` /
  `canDealBlackjack` / `clampBlackjackBet`, số lá úp
  `hiddenCardCount` / `hiddenDealerCardCount`, `newBettors` cho
  feed); component `BlackjackTable.tsx` (ghế quanh felt tái dùng
  khung `PokerTable.tsx`, bài cái 1 lá ngửa + 1 lá úp, bài từng
  người — chỉ bài mình trước khi lật, badge DEALER, slider cược
  min–max, nút Rút / Dằn, đồng hồ cược 20s + lượt 20s, nút Deal,
  join/leave/topup qua REST, banner kết quả, feed) +
  `BlackjackLobby.tsx` (danh sách bàn mở + tạo bàn + buy-in) +
  route `/blackjack` + `/blackjack/[id]` + mục "Blackjack" trong
  `SiteNav`. Test mới `apps/web/test/xb-05.test.ts` (15 test) +
  2 test gateway mới trong `blackjack-04.test.ts`.
- Sửa trong lúc dev (đều kiểm chứng live + có test regression):
  (1) gateway không đẩy state sau REST bet nên UI mù trong lúc
  BETTING — `onBlackjackBetPlaced` giờ arm timer + push
  `blackjack:state` cho cả bàn; (2) sau settle, snapshot vẫn trả
  ván đã kết thúc, che ván cược mới — `blackjackSnapshot` giờ ưu
  tiên open hand (BETTING view) khi có, ván settled chỉ hiện khi
  chưa ai cược ván mới; (3) bàn kẹt sau settle: panel bảo "place a
  bet" nhưng không có form cược, Deal báo `no_open_hand` —
  `canBetBlackjack` cho cược lại ở SETTLED, `canDealBlackjack`
  chỉ cho Deal khi BETTING; (4) vào trang bàn khi chưa ngồi thì chỉ
  có màn hình lỗi Retry — giờ load bàn qua REST để hiện form buy-in;
  (5) một `restBusy` chung làm nút Top up hiện "Topping up…" khi
  đang đặt cược — tách busy state riêng từng nút; (6) feed không ghi
  cược của người khác — `newBettors` thông báo từ state push.
- Kiểm chứng dev: `npm test` 628/628; lint 0 errors (2 warning
  `<img>` đã biết); typecheck pass; `next build` pass (route
  `/blackjack`, `/blackjack/[id]`).
- Kiểm chứng live bằng trình duyệt thật (bàn "XB-05 Live", nguyen +
  alice + bob, 4 ván): ván 1 cược 100, cái Alice xì dách 20 thắng
  (nguyen 16 auto-stand do hết giờ); ván 2 bob cược 200, cái xì
  dách 21 thắng ngay, bài bob chỉ hiện lá úp trước khi lật; ván 3
  nguyen Hit A♣ lên 20, cái quắc 25, thắng +100; ván 4 hòa 18–18
  Push hoàn cược; chip bảo toàn (nguyen 5.000, alice 5.200, bob
  4.800 trước khi dọn). Bài cái luôn 1 ngửa + 1 úp, tổng chỉ tính
  lá ngửa; bài người khác chỉ lộ sau khi lật (đúng thiết kế XB-04).
  Dữ liệu test đã dọn (3 người rời bàn, ví về 10.000, 0 bàn, 0 ván).
- Lưu ý cho QA: đồng hồ lượt 20s chạy theo giờ máy chủ — qua tunnel
  chậm, trình duyệt có thể thấy chỉ còn ~5s khi ván vừa chia (ván 1);
  khi mạng nhanh thì còn ~19s (ván 3–4); countdown hiển thị làm
  tròn lên (`Math.ceil`) nên có thể hiện 21s lúc mới chia; feed
  activity chỉ lưu trong bộ nhớ trang — tải lại là mất (lịch sử ván
  là XB-06).
- QA #90 ĐẠT (2026-12-08, QA commit `85cb9c3`): `npm test` 650/650
  (22 kiểm chứng biên độc lập mới `qa-xb05-checks.test.ts`), lint 0
  errors, typecheck pass, `next build` pass. Live 4 ván thật (bàn
  "XB-05 QA Table", nguyen + alice + bob, nhà cái luân phiên): form
  buy-in khi chưa ngồi, cược/Deal + đếm ngược 20s, cái 1 ngửa + 1
  úp (tổng chỉ lá ngửa), Hit/Stand qua UI, hết giờ auto-stand với
  feed "(auto-stand — time expired)", banner kết quả + form cược
  hiện lại ngay sau settle, feed báo cược ván mới ("Bob bet 100"),
  chip bảo toàn 30.000 (thắng 2× kiểm chứng; cuối alice 10.100,
  bob 10.100, nguyen 9.800). QA sửa 2 lỗi nhỏ (đều có regression
  test): (1) `newBettors` bỏ sót cược ván mới khi người cược cũng
  chơi ván trước — nay khác `handId` thì báo đủ; (2) `mergePublicHand`
  lấy tổng công khai (chỉ lá ngửa) đè tổng riêng của nhà cái — live
  nhà cái cầm 4♥ 6♠ mà tổng hiện "4"; nay chỉ lấy tổng công khai khi
  view mang đủ bài (sau lật), còn không giữ tổng riêng trước đó;
  `mergePublicHand` chuyển sang lib thuần. Lưu ý: trả 3×/hòa chưa
  gặp trong 4 ván live (đã phủ bằng unit test XB-02); bàn test không
  có nút đóng trong UI (scope XB-08), đã dọn trực tiếp DB; dữ liệu
  test đã dọn (ví về 10.000, 0 bàn, 0 ván).

### XB-06 — [Muse] Chip + lịch sử ván xì rách
- Status: qa-passed (2026-12-08) — Issue GitHub #71 (đã đóng); QA issue #91 (đã đóng).
- QA 2026-12-08: kiểm chứng độc lập trên commit dev `2596905` (có trên `main`): `npm test` 653/653 (gồm 1 kiểm chứng biên độc lập mới `apps/server/test/qa-xb06-checks.test.ts`, giữ lại làm regression), lint 0 errors (2 warning `<img>` cũ), typecheck pass, `next build` pass. Kiểm chứng biên đều PASS — stats push/ngũ linh/xì bàn, scope `?tableId=` trên 2 bàn, làm cái chỉ tính vào `handsDealt` (không tính `handsPlayed`), đúng 1 audit row settle với `dealerNet`, ván đang mở + ván bàn khác → 404, `limit`/`offset` sai → 400, không token → 401 (cả detail + stats), bảo toàn chip 50.000 trên 2 bàn. Live bằng trình duyệt thật (bàn "QA XB-06 Live", nguyen + alice + bob, 3 ván, cược 100): history mới nhất trước + net khớp, replay đủ bài + action log đúng thứ tự, stats từng người khớp (bob 3 ván 1/1/1 lời +0; alice làm cái 1 ván, nguyen làm cái 2 ván — không tính vào `handsPlayed`), panel tự cập nhật sau settle không tải lại (trễ ~1–2s), bảo toàn chip 30.000. QA sửa 1 lỗi nhỏ trong cùng lần chạy (commit `4e88330`, push `main`): replay giấu số tiền ở dòng SETTLE khi payout = 0 (ván thua hiện `SETTLE` trơ trọi) → thêm helper `blackjackActionAmountText` (SETTLE luôn hiện số, kể cả 0) + test web `qa-xb06-checks.test.ts`; kiểm chứng lại live: Hand 3 hiện `#3 Bob · SETTLE 0`, Hand 2 `SETTLE 200`, Hand 1 `SETTLE 100`. `npm test` sau sửa 654/654. Lưu ý: lợi nhuận/xì dách của người làm cái KHÔNG tính vào "Total profit"/"Blackjack" của stats cá nhân (chỉ tính khi làm người chơi; dealer net có trong audit row) — đúng định nghĩa stats theo vai người chơi của spec; feed có lúc hiện "Seat ?" trong tab dùng chung session đăng nhập (test artifact, không tái hiện ở luồng thường). Dữ liệu test đã dọn (0 bàn, 0 ván, 4 ví về 10.000, audit blackjack về 0).
- Đã làm: store thêm `listHandHistory` / `getHandDetail` /
  `playerStats` (cả in-memory + Prisma; chỉ ván SETTLED mới vào lịch
  sử, ván đang mở trả 404 để không lộ bài); route mới
  `GET /api/blackjack/tables/:id/history` (phân trang limit 1–100, mặc
  định 20), `GET .../history/:handId` (replay + action log theo
  sequence), `GET /api/blackjack/me/stats` (`?tableId=` tùy chọn);
  gateway ghi audit `blackjack.hand.settle` (actor `system`, chỉ khi
  settle thật — replay không ghi thêm), hoàn thiện sổ cái chip
  (join/leave/topup/bet/settle đều có audit row); in-memory store nay
  ghi cả action BET (khớp Prisma). Web: panel "Your stats at this
  table" + "Hand history" (10 ván mới nhất, bấm để replay bài +
  action log) trong `BlackjackTable.tsx`, refresh sau mỗi settle.
  Test mới `apps/server/test/blackjack-06.test.ts` (2 test).
- Kiểm chứng dev: `npm test` 652/652; lint 0 errors (2 warning
  `<img>` đã biết); typecheck pass; `next build` pass. Bảo toàn chip
  40.000 (4 người) qua join/bet/settle/leave; settle lại không động
  chip + không thêm lịch sử; stats đúng từng người (bob xì dách +400,
  carol −200 rồi +200 → 0).
- Kiểm chứng live bằng trình duyệt thật (bàn "XB-06 Live", nguyen +
  alice + bob, 3 ván): history liệt kê đúng ván mới nhất trước + net
  từng người, replay hiện đủ bài + action log theo thứ tự, stats khớp
  từng người, bảo toàn chip 30.000 qua join/bet/settle/leave, ví cuối
  mỗi người về đúng 10.000. Phát hiện 2 lỗi, đã sửa trong cùng lần
  dev: (1) panel history/stats không tự cập nhật sau settle nếu lỡ
  event `hand_completed` — nay refresh thêm khi snapshot chuyển sang
  SETTLED (lỗi TDZ kèm theo: `useCallback` khai báo sau socket effect
  nên deps array đọc biến chưa khởi tạo — đã chuyển lên trước effect);
  (2) banner kết quả hiện "Seat ?" khi thiếu profile — nay merge
  profile từ history vào map tên. Kiểm chứng lại live 1 ván (Hand 3,
  nguyen bust −100, cái Bob 23): history + stats + banner "You −100"
  + feed đều PASS trong ~10 giây, không tải lại trang (lúc settle
  xong vẫn còn số cũ vài giây rồi mới cập nhật — độ trễ tunnel).
- Lưu ý cho QA: chưa xử lý khôi phục ván dở khi server restart giữa
  ván (ván PLAYING trong DB sẽ kẹt, cược giữ trong ván) — settle
  idempotent đã có, nhưng restart-recovery là việc riêng, chưa thuộc
  scope XB-06.

### XB-07 — [Muse] Bảng xếp hạng xì rách riêng
- Status: **qa-passed** (2026-12-08) — Issue GitHub #72 (đã đóng);
  QA issue #92 đã đóng (QA ĐẠT, không sửa code dev).
- Đã làm: model `UserBlackjackPoints` (migration
  `20261208060000_xb07_blackjack_points`); store thêm
  `getUserBlackjackPoints` / `listBlackjackLeaderboard` (cả in-memory
  + Prisma; settle cộng điểm trong cùng transaction, re-settle không
  cộng trùng, ván mở không tính; lợi nhuận làm cái không tính vào
  `totalProfit`, chỉ `handsDealt` — giống stats XB-06); route mới
  `GET /api/blackjack/leaderboard` (xếp profit desc rồi wins desc,
  `?department=` như board poker) + `GET /api/blackjack/me/points`
  (chưa chơi ván nào trả row 0, không 404); aggregation
  `blackjackLeaderboard` trong `results.ts`; web: tab "Blackjack"
  trong `LeaderboardBoard` + mục "Blackjack" trong `ProfileView`;
  test mới `blackjack-07.test.ts` (2 test) +
  `blackjack-leaderboard.test.ts` (web).
- Kiểm chứng dev: `npm test` 657/657 (gồm 2 test mới `blackjack-07.test.ts`
  + 1 test web `blackjack-leaderboard.test.ts`); lint 0 errors (3 warning
  `<img>` — 2 cũ + 1 mới ở bảng leaderboard, cùng pattern có sẵn);
  typecheck pass; `next build` pass. Migration + Prisma settle đã kiểm
  chứng trên scratch DB Postgres thật (migrate deploy OK, settle ghi
  đúng row điểm, re-settle không cộng trùng; DB scratch đã xóa).
- Kiểm chứng live bằng trình duyệt thật (bàn "XB-07 Live", nguyen +
  alice + bob, 2 ván cược 100): tab "Blackjack" trong leaderboard hiện
  đúng hạng (Bob 1: 2 ván 1/1/0 lời +0, best hand "Win"; Alice + Nguyen
  0 ván, mỗi người làm cái 1 ván → "Dealt" 1, profit 0); mục
  "Blackjack" trong profile của nguyen hiện đúng (0 ván, làm cái 1,
  best hand "—"); các tab poker không lẫn số xì rách; bảo toàn chip
  30.000. Lưu ý: phiên đăng nhập dùng chung giữa các tab trình duyệt
  (test artifact đã biết từ XB-06 — cược ở tab Nguyen bị ghi thành
  cược của Bob, ghế hiện "Seat ?") nên chỉ Bob chơi được 2 ván với tư
  cách người chơi; nút "Deal the hand" vẫn hiện cả với người không
  phải nhà cái (hành vi XB-05 có sẵn, ngoài scope XB-07); lợi nhuận
  khi làm cái không tính vào Profit là đúng thiết kế (giống stats
  XB-06). Dữ liệu test đã dọn (0 bàn, 0 ván, 0 điểm, 4 ví về 10.000).
- QA 2026-12-08: kiểm chứng độc lập trên commit dev `43e689d` (có trên
  `main`): `npm test` 660/660 (gồm 3 kiểm chứng biên độc lập mới
  `apps/server/test/qa-xb07-checks.test.ts`, giữ lại làm regression),
  lint 0 errors (3 warning `<img>` cũ), typecheck pass, `next build`
  pass (route `/leaderboard`, `/profile`). Kiểm chứng biên đều PASS —
  tie-break leaderboard (profit → wins → userId), row không có profile
  bị bỏ qua, delta lose/xì bàn/ngũ linh, bestHand không bao giờ tụt
  hạng, row chỉ-làm-cái (0 ván, Dealt 1) vẫn lên board, `?department=`
  lọc không phân biệt hoa/thường + danh sách departments. Prisma kiểm
  chứng trên scratch DB Postgres thật (migrate deploy OK, settle cộng
  điểm trong cùng transaction, re-settle không cộng trùng, ván mở
  không tính, poker `UserPoints` vẫn 0 row; DB scratch đã xóa). Live
  trên demo đang chạy qua REST + Socket.IO thật (3 JWT riêng, bàn
  "QA XB-07 Live 2", 3 ván cược 100): V1 cái Alice — Bob thắng +100,
  Nguyen thắng +100; V2 cái Bob — Nguyen thua −100, Alice thua −100;
  V3 cái Nguyen — Bob thắng +100, Alice hòa 0. Leaderboard qua API:
  Bob #1 +200 (2 thắng), Nguyen #2 0 (1/1/0), Alice #3 −100 (0/1/1),
  mỗi người Dealt 1, `me/points` từng người khớp đúng; board poker
  global trống (không lẫn số xì rách); bảo toàn chip 40.000; gặp đúng
  409 `no_eligible_dealer` khi không ghế nào còn ≥ 5× maxBet để làm
  cái (đúng luật). Không phát hiện lỗi, không sửa code dev. Giới hạn:
  kiểm chứng live bằng tab trình duyệt thật không hoàn thành trong lần
  này — 4 lần thử đều gãy do môi trường (tunnel rotate 4 lần, VM
  reset lần 11 giữa chừng, phiên đăng nhập dùng chung giữa các tab),
  nên gameplay chạy qua gateway REST+WS thật của server đang chạy;
  phần render tab Blackjack/profile đã được dev kiểm chứng live bằng
  trình duyệt thật + test web. Dữ liệu test đã dọn (0 bàn, 0 ván,
  0 điểm, 4 ví về 10.000).

### XB-08 — [Muse] Chat trong bàn + admin xì rách
- Status: **qa-passed** (2026-12-08) — Issue GitHub #73 (đã đóng);
  QA issue #93 (đã đóng).
- Đã làm: chat scope `blackjack` tái dùng `chat.ts` + `ChatMessage`
  (room `blackjack-table:<id>`): chỉ người ngồi ở bàn (và admin xem
  bàn) mới gửi/nhận; history khi `blackjack:join_table`/`reconnect`;
  mute/unmute per-room, rate limit + 500 ký tự như poker (CHAT-02).
  Store thêm `closeTable` / `kick` / `listAllTables` (cả in-memory +
  Prisma): close hủy ván dở (cược hoàn về ghế, hand CANCELLED, player
  push/payout=bet), hoàn ghế về ví, CLOSED; kick = leave cho người
  khác, từ chối khi có cược ở ván mở hoặc đang làm cái. Route mới
  `GET /api/admin/blackjack/tables` (kể cả CLOSED),
  `POST .../close`, `POST .../kick` (admin-only, audit
  `blackjack.table.close`/`kick`); gateway báo room
  `blackjack:table_closed` / `blackjack:player_kicked`, dọn live hand
  + timer; web: panel "Table chat" (nút Mute/Unmute cạnh từng tin
  nhắn, chỉ admin thấy) + mục "Admin controls" (Close table, Kick
  từng ghế) trong `BlackjackTable`, nút "Close table"
  ở `BlackjackLobby`; test mới `blackjack-08.test.ts` (server 6 +
  web 3).
- Kiểm chứng dev: `npm test` 669/669; lint 0 errors (3 warning
  `<img>` cũ); typecheck pass; `next build` pass (route `/blackjack`,
  `/blackjack/[id]`). Prisma kiểm chứng trên scratch DB Postgres thật
  (migrate deploy OK, close hủy ván BETTING đúng, hoàn ghế + ví đủ,
  không rò điểm/history; DB đã xóa).
- Kiểm chứng live bằng trình duyệt thật (bàn "XB-08 Live UI", nguyen
  + admin): panel Table chat hiện, nguyen gửi "hello from nguyen"
  hiện trong list, không thấy Admin controls; admin thấy nút Close
  table ở lobby + mục Admin controls (Close table, Kick, nút Mute
  cạnh tin nhắn), gửi "hello from admin" hiện dưới tin nhắn nguyen.
  Live qua REST + Socket.IO thật của server đang chạy: chat realtime
  nguyen → alice, mute chặn gửi + unmute mở lại, kick bob (bob nghe
  trực tiếp, alice nghe room, ví bob về 10.000), close khi ván đang
  BETTING (cancelledHandId có, hoàn 2×5.000, nguyen nghe
  `table_closed`). Lưu ý: 1 lần ván BETTING kẹt quá 20s không tự deal
  ở lần chạy script đầu (đã đóng bằng close mới, hoàn chip đủ); kiểm
  chứng lại 2 lần sau timer chạy đúng (BETTING → PLAYING sau 25s, ván
  tự settle, bàn về OPEN) — sự cố thoáng qua không tái hiện được, đã
  ghi vào issue QA #93. Dữ liệu test đã dọn (0 bàn mở, 0 ván mở,
  4 ví về 10.000).
- QA #93 (2026-12-08): **QA ĐẠT** (không sửa code dev). Kiểm chứng độc
  lập trên commit dev `5c3ea24`: `npm test` **673/673** (gồm 4 kiểm
  chứng biên mới `qa-xb08-checks.test.ts`, giữ lại làm regression),
  lint 0 errors, typecheck + `next build` pass. Kiểm chứng biên đều
  PASS — close khi PLAYING, kick 409 qua REST, 500 ký tự + rate
  limit, không lọt bàn khác, admin chưa ngồi vẫn nói được, mute
  theo phòng. Live qua REST + Socket.IO thật: timer tự deal sau
  20,0s/20,3s (ghi chú ván kẹt của dev không tái hiện được; 1 lần
  ván bỏ qua PLAYING vì người chơi duy nhất được xì dách — đúng
  luật), kick 409/200 đúng, close khi PLAYING hoàn đủ, ván
  CANCELLED không rò history/leaderboard, bảo toàn chip. Live bằng
  trình duyệt thật (bàn "QA XB-08 Browser"): panel chat + gửi/nhận
  được, nguyen không thấy Admin controls, admin thấy nút Close table
  ở lobby + Admin controls, Mute → "Unmute" + huy hiệu "muted" →
  Unmute trở lại, Close table → CLOSED + "5,000 chips returned to
  players". Đính chính: nút Mute/Unmute nằm cạnh từng tin nhắn
  trong panel chat, không nằm trong mục Admin controls (đã sửa câu
  chữ ở trên). Dữ liệu test đã dọn (0 bàn, 0 ván, 0 ghế, 0 điểm
  Blackjack, 5 ví về 10.000).

## VUA TIẾNG VIỆT — Đại Chiến Tết 2027 (post-breakdown)

Nguyen chốt 2026-12-07 ~22:22 +07: thêm gameshow "Vua Tiếng Việt – Đại
Chiến Tết 2027" thành 1 tab của app poker hiện tại (route `/tet`, nav
"Tết 2027"), không làm project riêng: 2 đội (3–5 người/đội), 1 MC, 5
vòng / 30 câu, tối đa 700 điểm, offline 1 laptop nối TV, 35–45 phút.
Plan tổng thể ở `docs/tet-breakdown.md` (TET-01..TET-05, issue GitHub
#79..#83).

### TET-01 — [Muse] Tab mới + Welcome + Setup
- Status: **qa-passed** (2026-12-08) — Issue GitHub #79 (đã đóng);
  QA issue #85 đã đóng (QA ĐẠT).
- Đã làm: route `apps/web/src/app/tet/page.tsx` (pattern `connection()`
  + `<Suspense>` như dashboard) + tab "Tết 2027" trong `SiteNav`;
  component `TetGame.tsx` (Welcome đỏ–vàng → Setup tên 2 đội/MC →
  màn sẵn sàng); theme đỏ–vàng scoped trong `TetGame.module.css`
  (không đổi token poker ở `globals.css`); lib thuần
  `apps/web/src/lib/tet/setup.ts` (tên mặc định "Đội Mâm Ngũ Quả" /
  "Đội Bánh Chưng", normalize/validate/serialize/parse setup,
  localStorage key `tet-setup-v1`, cấu hình 5 vòng); test mới
  `apps/web/test/tet-01.test.ts` (13 test). Kiểm chứng: `npm test`
  415/415, lint 0 errors, typecheck pass, `next build` pass (route
  `/tet` có trong danh sách route). QA (2026-12-08, issue #85, ĐẠT):
  `npm test` 428/428 (gồm 13 kiểm chứng biên độc lập
  `qa-tet01-checks.test.ts`, giữ lại làm regression), lint 0 errors,
  typecheck pass, `next build` pass; live bằng trình duyệt thật: nav →
  Welcome → Setup (đúng tên mặc định, luật đủ 5 vòng) → màn sẵn sàng,
  trùng tên bị từ chối, refresh khôi phục setup đã lưu,
  Dashboard/Tournaments không đổi giao diện. localStorage hỏng được
  `parseSetup` trả null và component giữ tên mặc định (kiểm chứng bằng
  code + unit test — trình duyệt QA không có DevTools console để ghi
  trực tiếp); mục "Tết 2027" có trong cả sidebar desktop và top bar
  mobile (cùng `NAV_ITEMS`).

### TET-02 — [Muse] Game engine (state machine, timer, tính điểm)
- Status: **qa-passed** (2026-12-08) — Issue GitHub #80 (đã đóng);
  QA issue #86 (đã đóng, ĐẠT).
- Đã làm: engine thuần `apps/web/src/lib/tet/engine.ts` (state machine
  Ready → QuestionVisible → TimerRunning → Answering/TimeUp →
  AnswerReveal → Scoring → Ready … → RoundOver … → GameOver; không
  chuyển câu khi chưa xác nhận kết quả, không cộng điểm 2 lần một câu,
  `undoLastScore` hoàn tác đúng điểm); chế độ từng vòng — V1/V3 cướp
  lượt, V2 hai đội cùng trả lời, V4 luân phiên đội được chỉ định,
  V5 cược điểm (đúng cộng, sai trừ, sàn 0); timer timestamp thực
  (`deadlineMs`); lưu tiến trình localStorage key `tet-game-v1`
  (parse hỏng → null, deadline qua → 0 ms); `resetGame` (UI hỏi xác
  nhận ở TET-05); test mới `apps/web/test/tet-02.test.ts` (35 test).
  Kiểm chứng: `npm test` 463/463, lint 0 errors, typecheck pass,
  `next build` pass (route `/tet`).
- QA (2026-12-08, issue #86, **ĐẠT**): kiểm chứng độc lập trên commit
  dev `5c6790c` (đã merge `main`, `61c1dd0` là con của nó): `npm test`
  491/491 (gồm 28 kiểm chứng biên độc lập `qa-tet02-checks.test.ts`,
  giữ lại làm regression), lint 0 errors (2 warning cũ), typecheck
  pass, `next build` pass (route `/tet`). Kiểm chứng biên đều pass:
  chuyển trạng thái sai phase không làm hỏng game, cướp lượt V1/V3
  (timer mới đủ thời lượng, đội đã sai không buzz lại), V2 cùng trả
  lời + sửa đáp án, V4 luân phiên A/B và MC override bằng
  `assignAnswering`, V5 cược (clamp 0..điểm, sai/không trả lời trừ
  cược, sàn 0, hoàn tác khôi phục đúng kể cả delta đã clamp),
  timer timestamp (pause/resume, nhảy giờ lớn → hết giờ),
  serialize/parse round-trip + localStorage hỏng → null, chơi trọn
  30 câu → gameOver (A 890 / B 0, 28 log điểm) và hòa → `draw`.
  Không sửa code dev; chỉ thêm file test QA.

### TET-03 — [Muse] Bộ 30 câu hỏi Tết
- Status: **qa-passed** (2026-12-08) — Issue GitHub #81 (đã đóng);
  QA issue #87 (đã đóng).
- Đã làm: file dữ liệu `apps/web/src/lib/tet/questions.ts` (type
  `Question` theo PRD §5.4 + `category` cho tỷ trọng §9, `scrambled`
  cho V2, `svgHint` cho V3) + helper `questionsForRound`/`getQuestion`;
  đủ 30 câu đúng số lượng/điểm/thời gian từng vòng (10+5+5+5+5);
  tỷ trọng §9 thực tế: từ vựng 6, thành ngữ/tục ngữ 6, văn hóa/phong
  tục 9, chơi chữ/câu đố mẹo 6, ca dao/câu đối/văn học 3 (trong dung
  sai ±1 câu của checklist QA; dev ghi nhầm 7/8, đã đính chính);
  V2 xáo chữ kiểm tra
  đúng đa tập chữ cái của đáp án; V3 gợi ý SVG nội tuyến (bánh chưng,
  hoa đào, lì xì, mâm ngũ quả, câu đối), không chứa đáp án; V4/V5
  trắc nghiệm 4 lựa chọn, đáp án nằm trong options; mọi câu có đáp
  án + giải thích cho MC, độ khó tăng dần trong từng vòng; test mới
  `apps/web/test/tet-03.test.ts` (14 test). Kiểm chứng: `npm test`
  505/505, lint 0 errors (2 warning cũ), typecheck pass, `next build`
  pass (route `/tet`).
- QA #87 (2026-12-08): **QA ĐẠT**. Kiểm chứng độc lập trên commit dev
  `e1d9113`: `npm test` 514/514 (gồm 9 kiểm chứng biên độc lập mới
  `qa-tet03-checks.test.ts`, giữ lại làm regression), lint 0 errors
  (2 warning cũ), typecheck pass, `next build` pass (route `/tet`).
  QA phát hiện và sửa 2 lỗi nội dung trong cùng lần chạy: (1) v4-q04
  gán câu đối dân gian "Thịt mỡ, dưa hành, câu đối đỏ / Cây nêu,
  tràng pháo, bánh chưng xanh" cho Nguyễn Công Trứ (sai — mọi nguồn
  đều ghi là câu đối dân gian); đã đổi sang câu đối tương truyền của
  Nguyễn Công Trứ ("Tối ba mươi, co cẳng đạp thằng Bần ra cửa /
  Sáng mồng một, giơ tay bồng ông Phúc vào nhà"). (2) v5-q05 trích
  sai câu thơ ("Năm mới thắng lợi mới"); đã sửa theo đúng câu trong
  bài thơ chúc Tết Giáp Ngọ 1954 của Hồ Chí Minh ("Năm mới, thắng
  lợi càng mới, thành công càng nhiều").

### TET-04 — [Muse] Sân khấu (stage UI)
- Status: **qa-passed** (2026-12-08) — Issue GitHub #82 (đã đóng);
  QA issue #88 (đạt, đã đóng; QA commit `c9dd23a`).
- Đã làm: component `TetStage.tsx` (tên game + vòng, bảng điểm 2 đội,
  thẻ câu hỏi theo từng loại, đồng hồ đếm ngược + thanh tiến trình,
  hiệu ứng đúng/sai, animation chuyển câu, màn tổng kết vòng, màn
  chung kết "VUA TIẾNG VIỆT 2027" + pháo giấy CSS); đáp án chỉ hiện
  ở `answerReveal`/`scoring`, cược V5 không hiện trên sân khấu; âm
  thanh đúng/sai/chiến thắng bằng Web Audio API tổng hợp
  (`sound.ts`); fullscreen + tối ưu 1920×1080 (`clamp()`); `TetGame`
  nối stage (khôi phục trận từ localStorage `tet-game-v1`, tick
  100 ms, lưu trận mỗi lần đổi state); `TetHostControls.tsx` —
  điều khiển MC tạm (TET-05 thay bằng panel đầy đủ); lib thuần
  `stage.ts` (countdown, gating đáp án, âm thanh theo transition,
  delta vòng, confetti xác định); test mới `apps/web/test/tet-04.test.ts`
  (22 test). Kiểm chứng: `npm test` 536/536, lint 0 errors (2 warning
  cũ), typecheck pass, `next build` pass (route `/tet`).
- Live bằng trình duyệt thật (2026-12-08 ~01:15–01:24 +07): chơi trọn
  30 câu qua 5 vòng — V1 100–0, V2 200–0, V3 300–0, V4 390–30, V5
  490–0 → màn "VUA TIẾNG VIỆT 2027" + confetti; đồng hồ đếm đúng,
  không rò đáp án trước khi mở, highlight lựa chọn đúng chỉ sau khi
  mở. Hai mục không xác minh được bằng trình duyệt headless (kiểm
  chứng bằng code, để QA thử trên trình duyệt thật): hộp thoại
  `window.confirm` của nút "Kết thúc trận đấu" và fullscreen.
  Hai quan sát của trình duyệt không phải lỗi (đúng luật TET-02 đã
  QA): V4 chỉ đội được chỉ định mới giành quyền được, và V5 điểm
  chỉ đến từ cược.
- QA #88 **ĐẠT** (2026-12-08 ~01:31–02:00 +07, QA commit `c9dd23a`):
  kiểm chứng độc lập trên commit dev `2731b79`: `npm test` 563/563
  (gồm 27 kiểm chứng biên mới `qa-tet04-checks.test.ts`, giữ lại làm
  regression), lint 0 errors (2 warning cũ), typecheck pass,
  `next build` pass (route `/tet`). Chơi trọn 30 câu bằng trình duyệt
  thật qua 2 lần chạy (390–100, Mâm Ngũ Quả thắng; cược V5 tính đúng
  cả chiều cộng/trừ) + kiểm chứng lại toàn bộ 5 sửa chữa. QA sửa 5 lỗi
  nhỏ trong cùng lần chạy: (1) nút "Hết giờ" là no-op (gọi
  `expireTimer` vốn chỉ chạy khi deadline đã qua) → thêm
  `forceExpireTimer`; (2) V2/V5 không hiện đội nào đã trả lời → thêm
  hint `answeredTeams` (không lộ đúng/sai); (3) nút disable vẫn vàng
  đậm như nút bật → style `:disabled` mờ đi; (4) `window.confirm`
  của kết thúc/chơi lại không hiện trong trình duyệt tự động → xác
  nhận 2 bước ngay trong panel; (5) fullscreen bị từ chối thì im lặng
  → hiện thông báo gợi ý F11; đồng hồ `timeUp` nay về 0. Không phải
  lỗi: đáp án tự hiện sau khi MC chấm đúng/sai là thiết kế TET-02
  (engine chuyển sang `answerReveal`), V4 sai thì hết câu không cướp
  lượt (luật `alternate`), gợi ý V3 là SVG nội tuyến theo đúng quyết
  định đã ghi. Fullscreen thật vẫn chưa xác minh được: trình duyệt
  thử nghiệm từ chối `requestFullscreen` (đã kiểm chứng: promise
  reject → hiện đúng thông báo), handler gọi đúng API chuẩn — cần thử
  lại một lần trên trình duyệt laptop thật của Nguyen.

### TET-05 — [Muse] Bảng điều khiển MC (host panel)
- Status: **qa-passed** (2026-12-08) — Issue GitHub #83 (đã đóng);
  QA issue #89 (đạt, đã đóng; QA commit `68501fe`).
- Đã làm: viết lại `TetHostControls.tsx` thành panel MC đầy đủ
  (bộ chọn câu hỏi theo vòng, điều khiển đồng hồ + reset timer, chọn
  đội trả lời/giành quyền/cướp lượt, chấm điểm + xem trước điểm sẽ
  chốt, cược V5 + nút "cược hết", ô đáp án "chỉ MC thấy", log 5 điểm
  vừa chốt, xác nhận 2 bước cho kết thúc/chơi lại, danh sách phím tắt,
  thu gọn bằng nút hoặc phím H); lib thuần mới `host.ts`
  (`resolveShortcut`, `applyHostAction`, `questionStatuses`,
  `HOST_SHORTCUTS`, nhãn phase/mode tiếng Việt); engine thêm
  `selectQuestion` (chỉ ở pha `ready`, từ chối câu đã chấm) và
  `resetTimerAction`; `TetGame` nối `nowMs` cho đồng hồ trực tiếp của
  panel; test mới `apps/web/test/tet-05.test.ts` (23 test). Kiểm chứng:
  `npm test` 586/586, lint 0 errors (2 warning cũ), typecheck pass,
  `next build` pass (route `/tet`).
- Live bằng trình duyệt thật (2026-12-08 ~02:09–02:17 +07): chơi trọn
  30 câu qua 5 vòng bằng cả chuột lẫn phím tắt — V1 200–70, V2 140–30,
  V3 200–70, V4 290–130, V5 cược hết 4640 sai → Hòa 0–0; phím tắt
  Q/Space/1/2/D/S/C/U/N/H/T/E đều chạy, R chỉ có tác dụng sau khi hết
  giờ (đúng thiết kế engine), bộ chọn câu nhảy sang câu 5 và khóa câu
  đã chấm (✓), panel thu gọn được, đáp án không rò lên sân khấu trước
  khi mở, hoàn tác V5 khôi phục đúng điểm trước khi chốt.
- Trong lúc kiểm chứng live sửa 3 lỗi (kiểm chứng lại bằng trình duyệt
  thật ~02:20–02:24 +07, cả 2 fix đều PASS): (1) câu chấm 0 điểm
  không có mục log nên bộ chọn vẫn cho chọn lại → engine thêm
  `scoredQuestions`; (2) nút "cược hết" đặt cược nhưng ô nhập vẫn giữ
  số cũ, "Đặt cược" sau đó ghi đè cược về 0 → `betAll` đồng bộ ô nhập
  + ô trống giữ nguyên cược hiện tại; (3) "Bắt đầu trận đấu" khôi phục
  cả trận đã kết thúc (`gameOver`) → thêm `resumeGame` (chỉ khôi phục
  trận đang dở, cùng setup). Sau fix: `npm test` 593/593, lint 0
  errors, typecheck pass, build pass.
