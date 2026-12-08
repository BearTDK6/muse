# Backend API Contract

Source: PRD §9 (Realtime WebSocket Design) and §11 (API Specification).
Status: **specification only, except §1.1–§1.9** — the server skeleton
(`apps/server`) serves `GET /health` plus the AUTH-01 endpoints
(`POST /api/auth/login`, `GET /api/users/me`), the AUTH-02 endpoints
(`PATCH /api/users/me`, `GET /api/users/:id`), the AUTH-03 admin
endpoints (`GET /api/admin/users`, `PATCH /api/admin/users/:id/status`),
the TRN-01 tournament endpoints, the TRN-02 registration endpoints,
the TRN-03 check-in / waiting-room endpoints, the TRN-04 start /
tables endpoints, the TRN-05 blind-clock / pause / resume / cancel
endpoints, and the LB-02 leaderboard endpoints
(`GET /api/tournaments/:id/leaderboard`, `GET /api/leaderboard/global`).
Each remaining endpoint/event below is a small issue in
`docs/task-breakdown.md` (API-* / WS-*).

## 1. REST API

Base: `/api`. Auth: JWT (company-email whitelist, PRD §Module 01).
Admin endpoints require the Admin role.

| Method | Endpoint | Purpose |
| --- | --- | --- |
| POST | `/api/auth/login` | Login (company email) |
| GET | `/api/users/me` | Current user |
| PATCH | `/api/users/me` | Update own profile (AUTH-02) |
| GET | `/api/users/:id` | Public profile of a player (AUTH-02) |
| GET | `/api/admin/users` | List users, admin only (AUTH-03) |
| PATCH | `/api/admin/users/:id/status` | Disable/enable account, admin only (AUTH-03) |
| GET | `/api/tournaments` | List tournaments |
| POST | `/api/tournaments` | Create tournament (Admin) |
| GET | `/api/tournaments/:id` | Tournament detail |
| POST | `/api/tournaments/:id/register` | Register (once per user) |
| POST | `/api/tournaments/:id/checkin` | Check-in |
| GET | `/api/tournaments/:id/players` | Participants |
| GET | `/api/tournaments/:id/leaderboard` | Tournament ranking |
| GET | `/api/leaderboard/global` | Global ranking |
| GET | `/api/users/:id/statistics` | Player statistics |
| GET | `/api/tables/:id/history` | Table hand history |
| POST | `/api/admin/tournaments/:id/start` | Start (Admin) |
| POST | `/api/admin/tournaments/:id/begin` | Begin play, anchor blind clock (Admin) |
| POST | `/api/admin/tournaments/:id/pause` | Pause (Admin) |
| POST | `/api/admin/tournaments/:id/resume` | Resume (Admin) |
| POST | `/api/admin/tournaments/:id/cancel` | Cancel (Admin) |
| GET | `/api/tournaments/:id/clock` | Server-side blind clock |

Error shape (all endpoints):

```json
{ "error": "not_found", "message": "Tournament not found" }
```

### 1.1 Auth — implemented (AUTH-01)

JWT is HS256, signed with `JWT_SECRET` (node:crypto, no extra dependency).
In production (`NODE_ENV=production`) the server refuses to start without
a real `JWT_SECRET` — a missing, blank, or dev-default secret is a startup
error, not a warning (issue #59; see `docs/deployment.md`).
Payload: `{ "sub": "<user id>", "email": "...", "role": "PLAYER|ADMIN", "iat": ..., "exp": ... }`.
Lifetime: `JWT_EXPIRES_IN_SECONDS` (default 86400 = 24h). The whitelist is
`AUTH_ALLOWED_EMAILS` (comma-separated, case-insensitive). An entry starting
with `@` (e.g. `@airdata.com.vn`) is a domain rule: it allows any email at
that domain; plain entries require an exact match.

**`POST /api/auth/login`** — body `{ "email": "...", "fullName": "..." }`
(`fullName` optional; derived from the email local part when absent).
Whitelisted email → 200 `{ "token": "<jwt>", "user": { ... } }`; the user
row is created on first login (find-or-create by email). Non-whitelisted
email → 403 `{ "error": "not_whitelisted" }`; disabled account → 403
`{ "error": "account_disabled" }`; missing/invalid email → 400
`{ "error": "validation_error" }`.

**`GET /api/users/me`** — header `Authorization: Bearer <token>`.
Valid token → 200 with the current user
(`id`, `email`, `fullName`, `nickname`, `avatarUrl`, `department`, `role`,
`status`, `createdAt`). Missing, malformed, or expired token → 401
`{ "error": "unauthorized" }`.

### 1.2 Profile — implemented (AUTH-02)

**`PATCH /api/users/me`** — header `Authorization: Bearer <token>`,
body any subset of `{ "fullName", "nickname", "avatarUrl", "department" }`
(`null` clears an optional field; an absent key leaves it unchanged).
Valid token + valid fields → 200 with the updated current user (same
shape as `GET /api/users/me`). Email is immutable: an `email` field in
the body is ignored, as are `role`, `status`, `id` and `createdAt`.
Validation (400 `{ "error": "validation_error" }`): `fullName` non-empty,
≤ 100 chars (cannot be `null`); `nickname` 1–30 chars; `avatarUrl` a
valid `http(s)` URL ≤ 2048 chars; `department` 1–100 chars; at least one
updatable field must be present. Missing/invalid token → 401.

**`GET /api/users/:id`** — header `Authorization: Bearer <token>`.
Any authenticated user may read another player's public profile:
200 `{ "id", "fullName", "nickname", "avatarUrl", "department", "role",
"createdAt" }` (no email, no account status). Unknown id → 404
`{ "error": "not_found" }`; missing/invalid token → 401.

### 1.3 Admin user management — implemented (AUTH-03)

**`GET /api/admin/users`** — header `Authorization: Bearer <token>`
of an ADMIN user. Query `?limit=` (1–100, default 100) and `?offset=`
(≥ 0, default 0). 200 `{ "users": [ ... ], "total": <n> }` where each
user has the full shape of `GET /api/users/me` (incl. `email` and
`status`), oldest first. Missing/invalid token → 401; non-admin → 403
`{ "error": "forbidden" }`; invalid pagination → 400
`{ "error": "validation_error" }`.

**`PATCH /api/admin/users/:id/status`** — header `Authorization: Bearer
<token>` of an ADMIN user, body `{ "status": "ACTIVE" | "DISABLED" }`.
200 with the updated user (same shape as `GET /api/users/me`). A status
change is written to `audit_logs` (`action` `user.disable` /
`user.enable`, `entity` `User`, `entityId` the target user,
`detail` `{ "previousStatus", "newStatus" }`, `actorId` the admin). A
disabled user cannot log in: `POST /api/auth/login` returns 403
`{ "error": "account_disabled" }` (see §1.1). Setting the current
status again is a no-op (200, no audit row). An admin cannot disable
their own account → 403 `{ "error": "cannot_disable_self" }`.
Non-admin → 403 `{ "error": "forbidden" }`; unknown id → 404; invalid
`status` → 400 `{ "error": "validation_error" }`. Note: there is no
bootstrap-admin endpoint yet — the first admin is created directly in
the database (`UPDATE users SET role='ADMIN' ...`); ADMIN-01 may add a
proper flow. A disabled account's token stops working immediately on
every endpoint and on WS connect (QA-03): the server resolves the user
from the database on each request, so a token issued before the
disable is rejected with 401/`unauthorized` until the account is
re-enabled.

### 1.4 Tournaments — implemented (TRN-01)

Tournament shape: 200/201 `{ "id", "name", "description", "status",
"maxPlayers", "startingChips", "smallBlind", "bigBlind",
"blindInterval", "startsAt", "createdById", "createdAt" }`
(`startsAt`/`createdAt` ISO-8601; `description`/`startsAt` may be
`null`). `status` is one of `DRAFT`, `REGISTRATION`, `CHECK_IN`,
`STARTING`, `IN_PROGRESS`, `PAUSED`, `COMPLETED`, `CANCELLED`. No
migration was needed: the `Tournament` table already exists from DB-01.

**`POST /api/tournaments`** — header `Authorization: Bearer <token>`
of an ADMIN user. Body `{ "name" }` plus any of `{ "description",
"maxPlayers", "startingChips", "smallBlind", "bigBlind",
"blindInterval", "startsAt" }`. Omitted fields use the PRD §Module 02
defaults: `maxPlayers` 20, `startingChips` 10000, `smallBlind` 50,
`bigBlind` 100, `blindInterval` 10 (minutes). 201 with the created
tournament in status `DRAFT`; `createdById` is the calling admin.
Validation (400 `{ "error": "validation_error" }`): `name` non-empty,
≤ 100 chars; `description` ≤ 1000 chars; `maxPlayers` an integer 2–20;
`startingChips` an integer 1–1000000; `smallBlind`/`bigBlind` integers
1–100000 with `bigBlind >= smallBlind`; `blindInterval` an integer
1–120; `startsAt` a valid ISO-8601 date string or `null`.
Missing/invalid token → 401; non-admin → 403 `{ "error": "forbidden" }`.
Creating a tournament is written to `audit_logs` (`action`
`tournament.create`, `entity` `Tournament`, `detail` `{ "name" }`,
`actorId` the admin) — QA-03.

**`GET /api/tournaments`** — header `Authorization: Bearer <token>`.
Any authenticated user may list tournaments (players need it to browse
and register in TRN-02). Query `?limit=` (1–100, default 100) and
`?offset=` (≥ 0, default 0). 200 `{ "tournaments": [ ... ],
"total": <n> }`, oldest first. Missing/invalid token → 401; invalid
pagination → 400 `{ "error": "validation_error" }`.

**`GET /api/tournaments/:id`** — header `Authorization: Bearer
<token>`. Any authenticated user. 200 with the tournament; unknown id
→ 404 `{ "error": "not_found" }`; missing/invalid token → 401.

**`PATCH /api/tournaments/:id`** — header `Authorization: Bearer
<token>` of an ADMIN user, body any subset of `{ "name",
"description", "maxPlayers", "startingChips", "smallBlind", "bigBlind",
"blindInterval", "startsAt" }` (`null` clears `description` /
`startsAt`; an absent key leaves it unchanged). 200 with the updated
tournament. Only a `DRAFT` tournament can be edited — otherwise 409
`{ "error": "tournament_not_editable" }`. `status` is not patchable
here (it moves only through the lifecycle endpoints, TRN-04 start and
TRN-05 pause/cancel) and a `status` field in the body is ignored, as
are `id`, `createdById` and `createdAt`. Validation runs on the merged
values, so e.g. raising `smallBlind` above the current `bigBlind` is
rejected. At least one updatable field must be present. Non-admin →
403; unknown id → 404; invalid values → 400. Editing a tournament is
written to `audit_logs` (`action` `tournament.update`, `entity`
`Tournament`, `detail` `{ "patch" }`, `actorId` the admin) — QA-03.

### 1.5 Tournament registration — implemented (TRN-02)

Registration shape: 200/201 `{ "id", "tournamentId", "userId",
"status", "registeredAt", "user": <public profile> }` (`registeredAt`
ISO-8601; `status` is one of `REGISTERED`, `CHECKED_IN`, `CANCELLED`;
the nested `user` is the AUTH-02 public profile — no email, no account
status). No migration was needed: the `TournamentRegistration` table
already exists from DB-01 with a unique `(tournamentId, userId)`
constraint.

**`POST /api/tournaments/:id/register`** — header `Authorization:
Bearer <token>`. Any authenticated user registers themselves (one
active registration per user per tournament). Registration is open
while the tournament is `DRAFT` or `REGISTRATION`: there is no
separate open-registration endpoint yet, so a freshly created (DRAFT)
tournament already accepts registrations; registration closes once
check-in starts (TRN-03) or the tournament starts (TRN-04) — then 409
`{ "error": "registration_closed" }`. A second registration while
active → 409 `{ "error": "already_registered" }` and no duplicate row
is created (the store checks first; the unique constraint is the
backstop). When the number of active registrations reaches the
tournament's `maxPlayers` → 409 `{ "error": "tournament_full" }`
(the 21st registration for a default 20-player tournament). 201 with
the registration. Unknown id → 404; missing/invalid token → 401.

**`DELETE /api/tournaments/:id/register`** — header `Authorization:
Bearer <token>`. Cancels the caller's own registration before the
tournament starts: allowed while `DRAFT`, `REGISTRATION` or
`CHECK_IN`; once `STARTING` (or later) → 409 `{ "error":
"registration_closed" }`. The row is kept with status `CANCELLED`,
which frees the seat — the same user may register again, which
reactivates the same row instead of creating a second one. No active
registration → 404 `{ "error": "registration_not_found" }`. 200 with
the cancelled registration. Unknown id → 404; missing/invalid token
→ 401.

**`GET /api/tournaments/:id/registrations`** — header `Authorization:
Bearer <token>`. Any authenticated user. 200 `{ "registrations": [
... ], "total": <n> }`: active registrations (`REGISTERED` +
`CHECKED_IN`), oldest first, each with the player's public profile.
Cancelled registrations are not listed. Unknown id → 404;
missing/invalid token → 401.

### 1.6 Waiting room + check-in — implemented (TRN-03)

Waiting-room shape: 200 `{ "tournament": <tournament>,
"serverTime": "<ISO-8601>", "startsAt": "<ISO-8601|null>",
"participants": [ <registration with public profile> ... ],
"registeredCount": <n>, "checkedInCount": <n>, "total": <n>,
"seatsLeft": <n> }`. `participants` are the active registrations
(`REGISTERED` + `CHECKED_IN`), oldest first; a `CHECKED_IN`
registration is "ready", a `REGISTERED` one is "not ready".
`seatsLeft` is `maxPlayers - total` (never below 0). No migration was
needed: check-in reuses the `TournamentRegistration` status enum from
DB-01.

**`POST /api/tournaments/:id/checkin`** — header `Authorization:
Bearer <token>`. The caller checks themselves in: their active
`REGISTERED` registration becomes `CHECKED_IN` (same row, no new
registration). Only registered players can check in — a player with
no active registration (never registered, or cancelled) → 409
`{ "error": "not_registered" }` and no row is created. Checking in
twice → 409 `{ "error": "already_checked_in" }` with no state
change. Check-in is open while the tournament is `DRAFT`,
`REGISTRATION` or `CHECK_IN`; once `STARTING` (or later) → 409
`{ "error": "checkin_closed" }`. 200 with the checked-in
registration + the caller's public profile. Unknown id → 404;
missing/invalid token → 401.

**`GET /api/tournaments/:id/waiting-room`** — header `Authorization:
Bearer <token>`. Any authenticated user. 200 with the waiting-room
shape above. The countdown shows **server time, not browser time**:
`serverTime` is the server clock at response time, and the client
derives its clock offset from it (`offset = serverTime - Date.now()`
at fetch) and ticks `startsAt - (Date.now() + offset)` — so a wrong
client clock cannot shift the countdown. `startsAt` may be `null`
(no start time set yet) — then there is no countdown. Unknown id →
404; missing/invalid token → 401. The web waiting-room screen lives
at `/tournaments/:id` and renders this endpoint (participants, ready
state, countdown, tournament settings, check-in / register buttons).

### 1.7 Tournament start — implemented (TRN-04)

**`POST /api/admin/tournaments/:id/start`** — header `Authorization:
Bearer <token>` of an ADMIN user. Locks the player list and seats the
tournament: the active registrations (`REGISTERED` + `CHECKED_IN`,
oldest first — a registered-but-not-checked-in player is still seated;
the acceptance counts *registered* players) are split with
`balanceTables` (max 6 per table, sizes differ by at most 1), one
`PokerTable` row per group (table numbers 1..N, status `WAITING`) with
one `TableSeat` per player (seat numbers 1..size, `chipBalance` =
tournament `startingChips`, `isActive`), and one dealer button per
table on a random seat (`PokerTable.dealerSeatNumber`, TRN-04
migration). The tournament moves `DRAFT` / `REGISTRATION` / `CHECK_IN`
→ `STARTING`; registration, check-in and cancel already reject once
the status leaves those three (409 `registration_closed` /
`checkin_closed`). Starting needs at least 2 registered players →
409 `{ \"error\": \"not_enough_players\" }` with no tables created;
starting from any other status → 409
`{ \"error\": \"tournament_not_startable\" }`. The start is written to
`audit_logs` (`action` `tournament.start`, `entity` `Tournament`,
`detail` `{ \"previousStatus\", \"newStatus\": \"STARTING\",
\"playerCount\", \"tableCount\" }`). 200
`{ \"tournament\": <tournament>, \"tables\": [ <table> ... ] }` where a
table is `{ \"id\", \"tournamentId\", \"tableNumber\", \"status\",
\"dealerSeatNumber\", \"seats\": [ { \"id\", \"tableId\", \"userId\",
\"seatNumber\", \"chipBalance\", \"isActive\", \"dealerButton\", \"user\":
<public profile> } ... ], \"createdAt\" }`. Non-admin → 403
`{ \"error\": \"forbidden\" }`; unknown id → 404; missing/invalid token
→ 401. Table creation is idempotent per tournament (existing tables
are returned if a previous start crashed after creating them), and the
`@@unique([tournamentId, tableNumber])` constraint is the backstop
against a concurrent second start. No web UI yet: the admin starts
from this endpoint; a Start button on the waiting-room page is a
follow-up for WS-04 / ADMIN-01.

**`GET /api/tournaments/:id/tables`** — header `Authorization:
Bearer <token>`. Any authenticated user. 200
`{ \"tables\": [ <table> ... ], \"total\": <n> }` (same table shape as
above, by table number; empty before the tournament starts). Unknown
id → 404; missing/invalid token → 401.

### 1.8 Blind clock + pause/resume/cancel — implemented (TRN-05)

The blind clock is server-side (PRD §Module 02): the level is derived
from the server time at the call, never from a client clock.

**`POST /api/admin/tournaments/:id/begin`** — header `Authorization:
Bearer <token>` of an ADMIN user. Only a `STARTING` tournament
(tables already assigned by TRN-04) can begin play: the status moves
to `IN_PROGRESS` and the blind clock is anchored at the server time of
this call (`Tournament.blindClockStartedAt`, `pausedAt` cleared,
`pausedDurationMs` reset to 0). Beginning from any other status → 409
`{ "error": "tournament_not_beginable" }`. Written to `audit_logs`
(`action` `tournament.begin`, `entity` `Tournament`, `detail`
`{ "previousStatus": "STARTING", "newStatus": "IN_PROGRESS",
"blindClockStartedAt" }`). 200 with the tournament (which now carries
`blindClockStartedAt`, `pausedAt`, `pausedDurationMs`). Non-admin →
403 `{ "error": "forbidden" }`; unknown id → 404; missing/invalid
token → 401. No web UI yet: the admin begins from this endpoint; a
Begin button on the waiting-room page is a follow-up for WS-04 /
ADMIN-01.

**`POST /api/admin/tournaments/:id/pause`** — admin only. Only
`IN_PROGRESS` → `PAUSED`: the pause instant is stored
(`Tournament.pausedAt`) so the blind clock freezes — elapsed play
time stops growing until `resume`. Any other status → 409
`{ "error": "tournament_not_pausable" }`. Written to `audit_logs`
(`action` `tournament.pause`, `detail` `{ "previousStatus":
"IN_PROGRESS", "newStatus": "PAUSED", "pausedAt" }`). 200 with the
tournament.

**`POST /api/admin/tournaments/:id/resume`** — admin only. Only
`PAUSED` → `IN_PROGRESS`: the finished pause (`now - pausedAt`) is
added to `Tournament.pausedDurationMs` and `pausedAt` is cleared, so
the blind clock continues exactly where it froze. Any other status →
409 `{ "error": "tournament_not_resumable" }`. Written to `audit_logs`
(`action` `tournament.resume`, `detail` `{ "previousStatus":
"PAUSED", "newStatus": "IN_PROGRESS", "pausedMs" }`). 200 with the
tournament.

**`POST /api/admin/tournaments/:id/cancel`** — admin only. Allowed
from `DRAFT`, `REGISTRATION`, `CHECK_IN`, `STARTING`, `IN_PROGRESS`
and `PAUSED` — any time before the tournament completes — but not
from `COMPLETED` or `CANCELLED` → 409
`{ "error": "tournament_not_cancellable" }`. Written to `audit_logs`
(`action` `tournament.cancel`, `detail` `{ "previousStatus",
"newStatus": "CANCELLED" }`). 200 with the tournament.

**`GET /api/tournaments/:id/clock`** — header `Authorization:
Bearer <token>`. Any authenticated user. 200
`{ "tournament": <tournament>, "clock": { "started": <bool>,
"paused": <bool>, "elapsedMs": <ms of play time, pauses excluded>,
"level": <n>, "smallBlind": <n>, "bigBlind": <n>, "levelEndsAt":
<ISO string | null>, "levelRemainingMs": <ms | null>,
"serverTime": <ISO string> } }`. The level follows `blindLevelAt`
with the tournament's `blindInterval` as the per-level duration
(default 10 minutes, PRD blind structure, capped at level 8);
`levelEndsAt` is the wall-clock end of the current level while
running and `null` while paused (the end is frozen — use the frozen
`levelRemainingMs` instead), not started, or on the last level.
Before `begin` the clock reports `started: false`, level 1,
`elapsedMs: 0`. Unknown id → 404; missing/invalid token → 401.

### 1.9 Leaderboard — implemented (LB-02)

The leaderboard page (PRD §5.3 Screen 5: Current Tournament / Monthly
/ All Time tabs, filters by tournament, month, department) reads two
endpoints. Both need a valid Bearer <redacted> any authenticated user may
call them; the board is public to players, not admin-only.

**`GET /api/tournaments/:id/leaderboard`** — this tournament's final
standings (LB-01 result rows, best rank first), each entry enriched
with the player's display name (`"Alice (ali)"`, same rule as chat),
avatar and department. 200
`{ "tournament": <tournament>, "completed": <bool>, "entries": [{ "rank",
"userId", "displayName", "avatarUrl", "department", "totalPoints",
"tournaments": 1, "wins", "top3Finishes", "bestRank" }] }`. The rank
here is the recorded `finalRank`, so it always matches the rank the
player was given at completion time. A tournament that has not
completed yet has no results: `completed: false` and an empty `entries`
list — live chip standings are not a leaderboard, so the page says so
instead of showing them as final. Unknown id → 404
`{ "error": "not_found" }`; missing/invalid token → 401.

**`GET /api/leaderboard/global`** — the global board, aggregated across
every completed tournament ("All Time Ranking" tab). `?month=YYYY-MM`
narrows to the tournaments that completed in that month ("Monthly
Ranking" tab — a result counts for the month of its `createdAt`, which
is the completion time, LB-01); `?department=X` keeps only players of
that department (case-insensitive exact match). Both filters combine.
200
`{ "scope": "all-time" | "monthly", "month": <"YYYY-MM" | null>,
"department": <string | null>, "departments": [<every department on
the unfiltered board, alphabetical>], "entries": [{ "rank", "userId",
"displayName", "avatarUrl", "department", "totalPoints",
"tournaments", "wins", "top3Finishes", "bestRank" }] }`. Aggregation
sums `pointsEarned` across the counted tournaments (`UserPoints`
cannot answer a monthly board — it carries no dates); the order is
deterministic — total points desc, then wins desc, then top-3
finishes desc, then user id asc — and rank is the position in that
order (1, 2, 3, … — no shared ranks). `departments` is computed before
the department filter, so the filter dropdown keeps every option.
An invalid month (`?month=2026-13`, `2026-1`, …) → 400
`{ "error": "validation_error" }`; missing/invalid token → 401. No
migration: the boards read the LB-01 `TournamentResult` rows.

### 1.10 Admin dashboard — implemented (ADMIN-01)

The admin dashboard (`/admin`, PRD §5.3) reads three admin-only
endpoints. Anonymous → 401 `{ "error": "unauthorized" }`, a signed-in
player → 403 `{ "error": "forbidden" }`.

**`GET /api/admin/overview`** — everything the dashboard needs in one
call. 200
`{ "employees": { "total", "active", "disabled" }, "online": { "count",
"users": [<public profile of each connected user>] }, "tournaments": {
"total", "active", "completed", "byStatus": { "<status>": <n>, … } },
"recentTournaments": [<tournament>, … newest first, max 20],
"liveTables": [{ "tournament", "table": <table with seats + each
seat's public profile>, "hand": <hand summary> | null }], "recentAudit":
[<audit entry with actor profile>, … newest first, max 20] }`.
"Active" tournaments are `STARTING` / `IN_PROGRESS` / `PAUSED` —
those are the ones with tables in play. "Online" counts distinct
users behind the connected Socket.IO sockets (two tabs of one user
count once). The hand summary (`phase`, `handNumber`, `pot`,
`boardCards`, `playersActive`, `playersAllIn`, `toActPlayerId`) is
built from the *public* hand view, so no hole cards — and never the
deck — can reach the dashboard; a table between hands reports
`hand: null`.

**`GET /api/admin/audit-log?limit=&offset=`** — the game log, newest
first, paginated (`limit` 1–100, default 20; `offset` default 0). 200
`{ "entries": [{ "id", "actorId", "actor": <public profile> | null,
"action", "entity", "entityId", "detail", "createdAt" }], "total",
"limit", "offset" }`. The `system` actor (e.g. `tournament.complete`)
has `actor: null`. An invalid `limit`/`offset` → 400
`{ "error": "validation_error" }`.

**`GET /api/admin/tournaments/:id/history`** — one tournament's history
for the dashboard: the tournament, its final standings (the same
entries as `GET /api/tournaments/:id/leaderboard`), its tables with
seats, and the audit rows about this tournament, newest first. 200
`{ "tournament", "completed": <bool>, "entries": […],
"tables": […], "audit": […] }`. A tournament that has not finished
yet reports `completed: false` with an empty `entries` list. Unknown
id → 404 `{ "error": "not_found" }`. No migration: the endpoints read
the existing stores (users, tournaments, tables, results, audit log)
plus the gateway's live sockets and game states.

### 1.11 Blackjack tables — implemented (XB-03)

Free-play xì rách tables (not tournaments, no bot dealer — a player at
the table deals, rotating clockwise each hand). The shared chip wallet
is `User.chipBalance`: every user starts with 10,000 chips (migration
`20261207220500_xb03_blackjack_wallet`, CHECK `chipBalance >= 0`), and
`GET /api/users/me` exposes it read-only — a profile PATCH can never
set it (QA-03). All endpoints require a valid Bearer token (anonymous
→ 401 `{ "error": "unauthorized" }`).

**`POST /api/blackjack/tables`** — any authenticated user opens a table.
Body `{ "name", "minBet", "maxBet", "maxPlayers"? }`: `name` non-empty
(≤ 100 chars), `1 ≤ minBet ≤ maxBet ≤ 1,000,000`, `maxPlayers` 2–6
(default 6). 201 with the table (`status: "OPEN"`,
`currentDealerSeatNumber: null`, `currentHandId: null`, `seats: []`,
each seat carries its player's public profile). Invalid body → 400
`{ "error": "validation_error" }`. Writes audit
`blackjack.table.create` (entity `BlackjackTable`).

**`GET /api/blackjack/tables`** — open + in-play tables, oldest first,
200 `{ "tables": [<table with seats + profiles>], "total" }`. Closed
tables are not listed.

**`GET /api/blackjack/tables/:id`** — one table with seats + profiles.
Unknown id → 404 `{ "error": "not_found" }`.

**`POST /api/blackjack/tables/:id/join`** — buy in: moves `buyIn`
chips wallet → a new seat (lowest free seat number). Body
`{ "buyIn" }` (integer 1–1,000,000). `buyIn` must be ≥ the table's
`minBet` and ≤ the wallet balance. 201
`{ "table", "seat", "walletBalance" }`. A second join → 409
`{ "error": "already_seated" }` (no second seat, no second deduction);
closed table → 409 `table_closed`, full table → 409 `table_full`,
short wallet → 409 `insufficient_wallet`, buy-in below minBet → 409
`buy_in_too_small`; unknown table → 404. Writes audit
`blackjack.table.join` (`{ buyIn, seatNumber }`).

**`POST /api/blackjack/tables/:id/leave`** — leave the table: refunds
the seat's full chip balance to the wallet and removes the seat. 200
`{ "table", "refundedChips", "walletBalance" }`. Refused while the
caller has a bet in the table's open hand (409 `has_active_bet`) or is
dealing it (409 `dealer_of_active_hand`) — those chips are at stake
until the hand settles (XB-04). No seat → 404 `not_seated`. Writes
audit `blackjack.table.leave` (`{ refundedChips }`).

**`POST /api/blackjack/tables/:id/topup`** — move more chips wallet →
seat (a player whose seat fell below `minBet` tops up instead of
leaving and rejoining). Body `{ "amount" }`. 200
`{ "table", "seat", "walletBalance" }`. No seat → 409 `not_seated`,
short wallet → 409 `insufficient_wallet`, closed table → 409
`table_closed`. Writes audit `blackjack.table.topup`.

**`POST /api/blackjack/tables/:id/bet`** — bet in the table's open
hand. Body `{ "amount" }`. The first bet opens the hand (`BETTING`,
dealer picked by rotation, table flips to `PLAYING`); later bets join
it. The bet is deducted from the seat at once and held in the hand
until XB-04 settles it. 201 for a new bet, 200 when the request replays
an identical earlier bet (same amount, same hand — no second
deduction); a different amount in the same hand → 409 `already_bet`.
Response `{ "table", "hand", "bet", "replayed" }`. The dealer cannot
bet in their own hand (409 `dealer_cannot_bet`); a bet outside
`[minBet, maxBet]` → 409 `bet_out_of_range`; more than the seat holds
→ 409 `insufficient_seat_chips`; no seat → 409 `not_seated`; no seat
at the table can deal → 409 `no_eligible_dealer`; betting into a hand
already past betting → 409 `betting_closed`. A new (non-replayed) bet
writes audit `blackjack.table.bet` (`{ amount, handId, handNumber }`).

Dealer rotation: the dealer seat moves clockwise (increasing seat
number, wrapping) to the next *eligible* seat at the start of each
hand. Eligible = active seat holding at least 5× `maxBet` chips. A
player who already bet in the hand being opened cannot be its dealer
(the dealer never bets in their own hand), so the opener is skipped
for that hand. When nobody is eligible the hand cannot open; when the
only eligible seat is the current dealer, they stay dealer. There is
never more than one dealer per hand: the dealer is picked once, when
the hand is created, and stored on the hand + the table. Chip
conservation: wallets + seats + bets held in open hands always sum to
the total starting wallets (10,000 per user).

**XB-06 implemented (2026-12-08):** the chip ledger is complete — a
settle writes audit `blackjack.hand.settle` (actor `system`, entity
`BlackjackHand`, `{ tableId, handNumber, dealerUserId, dealerNet,
players: [{ userId, bet, outcome, payout }] }`), next to the join /
leave / topup / bet rows, so every chip move has an audit row.
Settling an already-SETTLED hand moves no chips and writes no second
audit row (idempotent, XB-04).

**`GET /api/blackjack/tables/:id/history`** — settled hands at one
table, newest first, paginated (`limit` 1–100, default 20; `offset` ≥
0, default 0; invalid → 400 `validation_error`). 200
`{ "hands": [<settled hand with dealerCards, dealerValue, players
(bet, cards, result, payout, net) + profiles>], "total", "limit",
"offset" }`. Only SETTLED hands appear — cards are revealed only at
settle. Unknown table → 404.

**`GET /api/blackjack/tables/:id/history/:handId`** — replay one
settled hand in full: the hand above plus `actions` (BET / DEAL / HIT
/ STAND / SETTLE rows in `sequence` order, with profiles). Unknown
table or hand — or a hand that has not settled yet — → 404, so live
cards never leak through this endpoint.

**`GET /api/blackjack/me/stats`** — the caller's personal blackjack
stats from settled hands only: `{ "userId", "tableId" (null = all
tables), "handsPlayed", "wins", "losses", "pushes", "totalBet",
"totalPayout", "totalProfit", "blackjackCount", "xiBanCount",
"fiveCardCount", "handsDealt" }`. Wins count blackjack / xì bàn / ngũ
linh / normal wins; the dealer never bets, so hands they dealt are
`handsDealt`, not `handsPlayed`. `?tableId=` scopes the stats to one
table (unknown table → 404).

**XB-07 implemented (2026-12-08):** the separate blackjack leaderboard
(`UserBlackjackPoints`, migration `20261208060000_xb07_blackjack_points`),
never mixed with poker `UserPoints`. A settle folds each settled hand
into the row in the same transaction (Prisma) or the same synchronous
block (in-memory): `totalHands` / wins / losses / pushes, `totalProfit`
= payout − bet in the player role only (the dealer net never enters
`totalProfit` — same rule as XB-06 stats), `totalBet` / `totalPayout`,
special counts, `handsDealt` +1 for the dealer, and `bestHand` (best
outcome ever: xì dách > xì bàn > ngũ linh > thắng thường). Re-settling
adds nothing (idempotent); an open hand adds nothing.

**`GET /api/blackjack/leaderboard`** — the blackjack board, ranked by
total profit desc then total wins desc: 200 `{ "department",
"departments", "entries": [{ "rank", "userId", "displayName",
"avatarUrl", "department", "totalHands", "totalWins", "totalLosses",
"totalPushes", "totalProfit", "totalBet", "totalPayout",
"blackjackCount", "xiBanCount", "fiveCardCount", "handsDealt",
"bestHand" }] }`. `?department=X` filters (case-insensitive exact
match, like the global poker board). Any authenticated user; no token
→ 401. The leaderboard page shows it as a fourth tab ("Blackjack").

**`GET /api/blackjack/me/points`** — the caller's own leaderboard row
(`UserBlackjackPoints` fields, no `rank`). A player with no settled
hand yet gets a zero row, not a 404, so the profile's Blackjack section
renders without a special case. Any authenticated user; no token → 401.

**XB-08 implemented (2026-12-08):** blackjack table chat + admin
(`chat.ts` scope `blackjack`, room `blackjack-table:<id>`).
`chat:send` / `chat:mute` accept scope `blackjack` with the same rules
as the poker `table` scope: only the seated players of that blackjack
table (and spectating admins) may send; a mute is per-room, the
per-user rate limit and the 500-char limit apply; joining the table's
room (`blackjack:join_table` / `blackjack:reconnect`) also sends
`chat:history` for the scope.

**`GET /api/admin/blackjack/tables`** — every blackjack table
including CLOSED ones, oldest first, with seats + public profiles
(`enrichBlackjackTable`). Admin-only: anonymous → 401, player → 403.

**`POST /api/admin/blackjack/tables/:id/close`** — admin closes a
table: the open hand (if any) is cancelled with every bet refunded to
its seat (hand `CANCELLED`, players read as a push), every seat's chips
go back to its owner's wallet, the table becomes CLOSED
(`currentHandId` cleared). 200 `{ table, cancelledHandId,
refundedSeats: [{ userId, refundedChips }] }`; unknown table → 404,
already closed → 409 `table_closed`. Writes audit
`blackjack.table.close`; the gateway clears the live hand + timers and
emits `blackjack:table_closed` to the room.

**`POST /api/admin/blackjack/tables/:id/kick`** (`{ userId }`) —
admin kicks one seated player: the seat's full chip balance goes back
to that player's wallet. 200 `{ table, refundedChips, walletBalance }`;
unknown table → 404, no seat → 404 `not_seated`, bet in the open hand
→ 409 `has_active_bet`, dealing the open hand → 409
`dealer_of_active_hand`; missing `userId` → 400. Writes audit
`blackjack.table.kick`; the gateway drops the kicked player's sockets
from the room and emits `blackjack:player_kicked` (to the kicked socket
directly, so it hears it before leaving, and to the room).

## 2. WebSocket events (Socket.IO)

**WS-01 implemented (2026-12-05):** the Socket.IO gateway runs on the
same HTTP server as the REST API (`apps/server/src/gateway.ts`, attached
in `createAppServer`). Auth, rooms and the `game:state` snapshot below
are live.

**WS-02 implemented (2026-12-05):** `game:start_hand` (admin only) and
`game:action` with idempotency (see below).

**WS-03 implemented (2026-12-05):** disconnect / reconnect with a 60s
grace period, `game:reconnect`, and the turn timer (see below).

**XB-04 implemented (2026-12-07):** `blackjack:*` events for free-play
xì rách tables — deal, hit/stand, dealer auto-play, settle, betting
and turn timers, reconnect with grace (see below).

**CHAT-01 implemented (2026-12-05):** `chat:send` / `chat:new_message`
/ `chat:history` — table-scoped and tournament-scoped rooms (see
below).

Connection flow: login → JWT → connect → validate JWT → join tournament
room → join table room → receive game state snapshot.

### WS-01 — connection auth

The client sends its login JWT as `auth: { token }` on connect (an
`Authorization: Bearer <token>` header is also accepted). A missing,
malformed, expired or wrongly-signed token is rejected in the
connection middleware: the client sees `connect_error` with message
`unauthorized` and never reaches a room.

### WS-01 — rooms and permissions (PRD §10)

| Room | Who may join |
| --- | --- |
| `tournament:<id>` | a registered player of that tournament, or an admin |
| `table:<id>` | a player seated at that table (`isActive` seat), or an admin (spectator — not a hand player, so no hole cards) |

Joining a table also joins the table's tournament room.

### WS-01 — events

Client → server:

| Event | Payload | Server answer |
| --- | --- | --- |
| `tournament:join` | `{ tournamentId }` | ack `{ ok: true, tournamentId }` |
| `game:join_table` | `{ tableId }` | ack `{ ok: true, tableId }` + `game:state` snapshot to that socket only |
| `game:reconnect` | `{ tableId }` | ack `{ ok: true, tableId, reconnected, graceRemainingMs }` + `game:state` snapshot to that socket only (WS-03) |
| `game:leave_table` | `{ tableId }` | ack `{ ok: true, tableId }` |

Ack protocol: every handler takes an optional ack callback. With an
ack, the server answers `{ ok: true, ... }` or
`{ ok: false, error: <code>, message: <...> }`. Without an ack, a
failure is also emitted as `gateway:error` (`{ error, message }`).
Error codes: `invalid_payload`, `tournament_not_found`,
`not_registered`, `table_not_found`, `not_seated`.

### WS-02 — starting a hand and playing actions

Client → server:

| Event | Payload | Server answer |
| --- | --- | --- |
| `game:start_hand` | `{ tableId }` | ack `{ ok: true, tableId, handNumber }` + `game:hand_started` to the table room + a private `game:state` snapshot to every socket in the room (each player learns their new hole cards) |
| `game:action` | `{ tableId, action, amount?, idempotencyKey, handId? }` | ack `{ ok: true, tableId, handNumber, action }` + `game:action_updated` to the table room |

`game:start_hand` is admin-only (`forbidden` otherwise). It deals the
first hand from the table's active seats (chip balances are the starting
stacks, blinds from the tournament, dealer seat from the table); while
a hand is live it is rejected (`hand_in_progress`); after a hand
finishes (`showdown` / `hand-completed`) it advances to the next hand
(button moves, 0-chip players are eliminated by the engine) and deals
again. Too few players with chips → `not_enough_players`. On a
completed tournament it is rejected with `tournament_completed`
(LB-01); when the table is down to one player and that player is the
last one standing in the whole tournament, the tournament is closed
first and the answer is `tournament_completed` instead.

`game:action` submits one betting action: `action` is `fold` / `check` /
`call` / `bet` / `raise` / `all-in`; `amount` is the raise-to total for
`bet` / `raise` (the engine rejects an amount on the other actions);
`idempotencyKey` is a client-generated UUID, required; `handId`, when
present, must equal the live hand's `handNumber` (`hand_mismatch`
otherwise). The sender must hold an active seat at the table — admin
spectators cannot act (`not_seated`). With no live hand the error is
`no_hand`. The action is validated by the engine: an illegal action is
rejected with the engine's stable code (`not_your_turn`,
`illegal_check`, `illegal_call`, `illegal_bet`, `bet_too_small`,
`illegal_raise`, `raise_too_small`, `amount_exceeds_stack`,
`invalid_amount`, `invalid_phase`, …) and the hand is untouched.

On success the server stores the new hand and broadcasts
`game:action_updated` to the whole table room:

```json
{
  "tableId": "uuid", "handNumber": 1,
  "action": { "playerId": "uuid", "type": "call" },
  "hand": { "...public hand view…", "pot": 250, "toActPlayerId": "uuid" },
  "serverTime": "2026-12-05T07:00:00.000Z"
}
```

The broadcast carries the *public* hand view only — no hole cards, no
deck — so every member of the room, including the actor and admin
spectators, sees the same update (target: within 200 ms on LAN). An
action that ends the hand additionally broadcasts
`game:hand_completed` with `winnerId` and `payouts` — both for an
early win (everyone else folded, `winnerId` set) and for a showdown
finish. The engine separates "run the showdown" from "mark the hand
complete", so the gateway completes the hand (`completeHand`) when an
action — or a turn-timeout auto-play (WS-03) — runs the showdown out:
the `action_updated` then carries phase `hand-completed` with the
showdown results, and `game:hand_completed` follows with
`winnerId: null` and the payouts (every payout recipient is a winner).
Before this fix (WS-04 live dev) a showdown hand stayed at phase
`showdown` forever and no completion was broadcast.

Idempotency: the key is bound to (table, player, hand number). Replaying
a key answers with the stored ack result plus `duplicate: true` and
applies nothing — no state change, no second broadcast. Only
successfully applied actions record their key, so a rejected action can
be retried with the same key later when it has become legal. In a new
hand the same key is a fresh submission. Actions at one table are
serialized server-side, so two submissions arriving together cannot
both apply against the same stale hand state.

### WS-03 — disconnect / reconnect with 60s grace

A disconnect never costs a seat or chips: seats live in the table
store (and the DB) and the live hand in the game-state store, so
dropping a socket changes neither. When a seated player's socket
drops, the table room hears `game:player_disconnected`:

```json
{
  "tableId": "uuid", "userId": "uuid",
  "disconnectedAt": "2026-12-05T07:00:00.000Z",
  "graceEndsAt": "2026-12-05T07:01:00.000Z",
  "serverTime": "2026-12-05T07:00:00.000Z"
}
```

A second tab of the same player still in the room means no
disconnect is recorded at all.

`game:reconnect` (`{ tableId }`) resumes the session: the player
rejoins the table + tournament rooms and receives the latest
`game:state` snapshot (their own hole cards, never the deck). No
action is ever replayed — the snapshot *is* the current state — and
the room hears `game:player_reconnected` (`{ tableId, userId,
serverTime }`). The ack is `{ ok: true, tableId, reconnected,
graceRemainingMs }`: `reconnected` is true when a disconnect record
was resumed, `graceRemainingMs` is the grace left at reconnect time
(0 when expired or absent). Reconnecting after grace still works —
the seat is kept — the player just may have been auto-played in the
meantime. Errors: `invalid_payload`, `table_not_found`, `not_seated`
(admin spectators may reconnect too, with `reconnected: false` when
they hold no disconnect record).

Turn timer (ENG-04 engine, driven by the gateway): after every deal
and every action the server arms a turn timer for the player to act
(20s, PRD §Module 03). When it fires, the fallback (Check if legal,
else Fold) is applied through the hand machine and broadcast as
`game:action_updated` with `timeout: true` (plus
`game:hand_completed` when the hand ends). While the player to act is
disconnected and still inside grace, the timer waits for grace to end
instead of firing — the timer only auto-plays *after* grace. A player
who reconnects after their turn deadline slipped by gets a fresh full
turn instead of being auto-played the instant they return.

### XB-04 — blackjack WS gameplay (xì rách)

Free-play blackjack tables (§1.11) are played over Socket.IO in their
own room, `blackjack-table:<id>`, with `blackjack:*` events — separate
from the poker `table:<id>` room and `game:*` events. A REST bet
(XB-03) opens the hand in `BETTING`; the gateway deals it, drives the
turns, plays the dealer and settles it.

Client → server:

| Event | Payload | Server answer |
| --- | --- | --- |
| `blackjack:join_table` | `{ tableId }` | ack `{ ok: true, tableId }` + `blackjack:state` snapshot to that socket only |
| `blackjack:leave_table` | `{ tableId }` | ack `{ ok: true, tableId }` |
| `blackjack:deal` | `{ tableId }` | ack `{ ok: true, tableId, handNumber }` + `blackjack:hand_started` to the room + a private `blackjack:state` to every socket in the room |
| `blackjack:action` | `{ tableId, action: "hit" \| "stand", idempotencyKey? }` | ack `{ ok: true, tableId, handNumber, action, drawnCard, hand }` (private view) + `blackjack:action_updated` to the room + a fresh private `blackjack:state` to every socket |
| `blackjack:reconnect` | `{ tableId }` | ack `{ ok: true, tableId, reconnected, graceRemainingMs }` + `blackjack:state` snapshot to that socket only |

A REST bet also pushes a fresh private `blackjack:state` to every
socket in the room at once (XB-05) — the open hand (dealer, bets so
far, `bettingDeadlineMs`) is visible immediately, not only when the
betting timer fires the deal. The snapshot prefers the store's open
hand over a settled live hand, so a new bet after a settle replaces
the results view with the BETTING view; a settled hand with no open
hand still shows, so the results banner survives a reload.

Only seated players (or admins) may join, deal or act; a non-seated
player gets `not_seated`, an unknown table `blackjack_table_not_found`.
`blackjack:deal` is any seated player (or an admin) — the dealer is a
player at the table, never a bot. Dealing with no open hand is
`no_open_hand`; dealing a hand already in progress is
`hand_in_progress`. A bet placed after the deal is refused by REST
with `betting_closed` (§1.11).

The `blackjack:state` snapshot is `{ table, hand, serverTime }` where
`hand` is the private view for the requester: their own cards, the
dealer's face-up card (1 card, hole card hidden), other players' card
counts + statuses only — never the deck, never another player's cards.
Before the deal, `hand` is the `BETTING` view (dealer, bets so far,
`bettingDeadlineMs`). At settle everything is revealed, so
`blackjack:hand_completed` carries the full view with `results`
(`[{ userId, bet, outcome, payout, net }]`, XB-02 payouts: normal win
2×, blackjack / xì bàn / ngũ linh 3×, push 1×, loss 0).

Timers: the betting window is 20s — armed by the REST bet route (and
lazily on join for a hand opened before the server started); when it
fires, the hand is dealt automatically. Each hit/stand turn is 20s;
when it fires, the player is auto-stood and the room hears
`blackjack:action_updated` with `timeout: true`. A hit keeps the same
turn deadline (drawing a card grants no fresh turn); the next player
gets a full new turn. When the last player stands, busts, or hits
ngũ linh / xì dách, the dealer plays automatically (draws < 16,
stands ≥ 16) and the hand settles: seat chips move (payouts to the
players, the net to the dealer seat — the dealer seat is floored at
0, players are always paid in full) and the table flips back to `OPEN`.
Settle is idempotent: settling an already-settled hand moves no chips
(XB-06).

Idempotency mirrors `game:action`: a replayed `idempotencyKey` on
`blackjack:action` answers the stored ack with `duplicate: true` and
applies nothing (no second card drawn, no second broadcast). Only a
successfully applied action records its key.

Reconnect mirrors WS-03: a disconnect is recorded with the same 60s
grace (`blackjack:player_disconnected` with `disconnectedAt` /
`graceEndsAt`); while the player to act is inside grace the turn timer
waits for grace to end. `blackjack:reconnect` rejoins the room and
returns the latest private snapshot; a player whose turn deadline
slipped by while away gets a fresh full turn. A second tab of the same
player still in the room means no disconnect is recorded.

### WS-04 — poker table UI (game room)

**WS-04 implemented (2026-12-05):** the web game room
(`apps/web/src/app/game-room/page.tsx`, `GameRoomLoader` +
`PokerTable`) drives the whole hand from the UI over the gateway above
— no new server events. Entry points: `/game-room?tableId=<id>`,
`/game-room?tournamentId=<id>` (resolves the viewer's seat through
`GET /api/tournaments/:id/tables` + `GET /api/users/me`), or plain
`/game-room`, which lists the live tournaments. The waiting room links
here once the tournament is STARTING / IN_PROGRESS.

Client flow: connect with the JWT (`auth: { token }`) → `game:join_table`
(after a dropped socket, `game:reconnect` instead — WS-03) → render
each `game:state` snapshot, `game:hand_started`,
`game:action_updated` (public view — the client's hole cards are kept
from the last `game:state` of the same hand) and `game:hand_completed`.
The room shows the table, seats (viewer at the bottom), hole and
community cards, pot, blinds, dealer button, disconnect grace badges,
a table-activity feed, and the action panel. Admins also get a
Start hand / Deal next hand button (`game:start_hand`); spectators see
the table read-only.

Action panel rules (derived from the public hand view; the gateway
still re-validates every action through the engine and the UI surfaces
the server's error code on rejection):
- Fold is always offered on the viewer's turn; Check when nothing to
  call (`toCall = 0`); Call `min(toCall, stack)` when facing a bet.
- Bet (no bet yet this street) opens at the big blind; Raise defaults
  to `currentBet + bigBlind` — the exact minimum raise (last raise
  size) is not in the public view, so the server enforces it
  (`raise_too_small`); All-in sends `all-in` with no amount.
- `currentBet` is the largest `bet` on the street; amounts are
  raise-to totals; every `game:action` carries a fresh
  `idempotencyKey` (`crypto.randomUUID()`) and `handId` =
  `String(handNumber)`.

Turn timer: the gateway arms 20s per turn but sends no deadline, so
the UI counts 20s down from the `serverTime` of the last state update
(clock offset = `serverTime - Date.now()`), resetting on every new
state, and shows "time up — auto-play pending" at 0 until the server
broadcasts the auto-play. Pot and timer are always visible — pot and
timer sit in the centre of the table and are repeated in the action
panel header.

Chat is part of CHAT-01: the room has a docked chat panel in the side
column (tabs "Table" / "Tournament") so chat can never cover the table
(PRD §5.3 Screen 4).

### CHAT-01 — table chat + tournament chat

Client → server:

| Event | Payload | Server answer |
| --- | --- | --- |
| `chat:send` | `{ scope: "table" \| "tournament", scopeId, text }` | ack `{ ok: true, message }` + `chat:new_message` to the scope's room |

- Scope `table` (`scopeId` = table id) is only for the seated players
  of that table (admins may spectate + speak); scope `tournament`
  (`scopeId` = tournament id) is only for the registered players of
  that tournament (or admins). Table chat never leaves its table;
  tournament chat reaches every registered player at any table.
- `text` is trimmed server-side and control characters are stripped
  before storage (CHAT-02 sanitization); blank text is rejected as
  `invalid_payload`, text over the 500-char product limit as
  `message_too_long`. Unknown scopes → `invalid_payload`; unknown
  table/tournament → `table_not_found` / `tournament_not_found`;
  outsiders → `not_seated` / `not_registered`.
- A message is `{ id, scope, scopeId, userId, displayName, avatarUrl,
  text, createdAt }`: the display name ("Alice (ali)" / "Alice") and
  avatar URL are snapshotted from the sender's user record at send
  time, and `createdAt` is the server timestamp (ISO-8601). The
  broadcast carries the same message plus `serverTime` (= `createdAt`).
  The ack carries the stored message, so the sender can render it
  immediately (the broadcast reaches them too; the UI dedupes by id).
- History: joining a room also sends `chat:history`
  (`{ scope, scopeId, messages, serverTime }`, oldest first, at most
  100) to the joining socket only — `game:join_table` sends both the
  table and the tournament history, `tournament:join` sends the
  tournament history, `game:reconnect` sends both again. History is
  in-memory per room (oldest evicted past 100); persisting chat to the
  DB is a follow-up, not part of CHAT-01.

### CHAT-02 — chat moderation (mute + rate limit + length limit)

Client → server:

| Event | Payload | Server answer |
| --- | --- | --- |
| `chat:mute` (admin only) | `{ scope: "table" \| "tournament", scopeId, userId, muted: boolean, durationMs? }` | ack `{ ok: true, scope, scopeId, userId, muted, mutedUntil }` + `chat:muted` to the scope's room |

- Mute (PRD CHAT-06): an admin mutes/unmutes one user in one room.
  `muted: true` mutes until unmuted, or `durationMs` (positive
  integer, at most 24h) later; `mutedUntil` in the ack/broadcast is an
  ISO-8601 timestamp or `null` for an indefinite mute. The mute is
  per-room: muting a spammer at one table never silences them in
  tournament chat. A muted user sending in that room gets `muted` and
  nothing is stored or broadcast. Non-admins get `forbidden`; unknown
  room → `table_not_found` / `tournament_not_found`; unknown user →
  `user_not_found`; bad `muted`/`durationMs` → `invalid_payload`.
  Muting/unmuting is written to `audit_logs` (`action` `chat.mute` /
  `chat.unmute`, `entity` `Chat`, `entityId` the room, `detail`
  `{ "scope", "userId", "muted", "mutedUntil" }`) — QA-03.
- Rate limit (PRD CHAT-08): 10 accepted messages per 10s sliding
  window per user, shared across both scopes. A burst past that is
  rejected with `rate_limited` (the ack carries `retryAfterMs`); a
  rejected message never consumes budget and is never broadcast.
- Length limit (PRD CHAT-07): 500 chars per message
  (`message_too_long` past that); the web input caps at 500 and shows
  a live character count.
- Isolation (PRD: "chat server lỗi, người chơi vẫn tiếp tục được ván
  Poker"): the chat path is fallible by design — a chat store that
  throws answers `chat_unavailable` on `chat:send`, a history failure
  never breaks a join, and the game handlers never touch the chat
  store, so killing chat leaves the game running. Mutes live in their
  own store, so `chat:mute` keeps working even when the message store
  is dead.

### LB-01 — tournament completion: champion + fixed points

When a hand completes (action path, turn-timeout path, or the lazy
`showdown` completion inside `game:start_hand`), the gateway persists
the result before the next hand is dealt:

- Seats take the hand's final chips (`TableSeat.chipBalance`), and
  players at 0 chips go inactive (`isActive: false`) — they are out
  of the tournament. The next hand's players still come from the
  engine state, so a seat write that fails is logged and skipped
  rather than blocking the game; the next hand completion (or the
  next `game:start_hand`) retries the completion check.
- Each player the engine eliminated in this hand is recorded in
  elimination order and announced to the whole tournament room:

```json
{
  "tableId": "uuid", "tournamentId": "uuid", "userId": "uuid",
  "handNumber": 1, "finalRank": 3, "pointsEarned": 65,
  "serverTime": "2026-12-05T07:00:00.000Z"
}
```

`finalRank` is known at elimination time: survivors + position among
this hand's eliminations, most chips at hand start first. (For an
eliminated player, chips at hand start equal their total contribution
this hand — they put everything in and won nothing back.)

When exactly one player still has chips anywhere in the tournament,
it closes: status COMPLETED, one `TournamentResult` row per player,
the `UserPoints` aggregates move in the same atomic step (one Prisma
transaction), an audit row (`tournament.complete`, actor `system`),
and the tournament room hears `tournament:completed` +
`leaderboard:updated`:

```json
{
  "tournamentId": "uuid", "championId": "uuid",
  "results": [{ "userId": "uuid", "finalRank": 1, "finalChips": 60000,
                "pointsEarned": 100 }],
  "serverTime": "2026-12-05T07:00:00.000Z"
}
```

Ranking (PRD §Module 05, "ưu tiên vị trí bị loại muộn hơn"): the
champion is rank 1; every other player is ranked by elimination order
— first eliminated is last, last eliminated is rank 2. Players
eliminated in the same hand tie-break by chips at the start of that
hand (more chips = eliminated later = better rank). Points follow the
fixed PRD table (1st 100, 2nd 80, 3rd 65, 4th 55, 5–6th 45, 7–10th 30,
11–15th 20, 16–20th 10) via the engine's `pointsForRank`, and are only
awarded after the tournament is Completed.

Idempotency (PRD §8.3 "Không cập nhật kết quả tournament nhiều
lần"): recording checks for existing results first, so re-running
completion changes nothing — no second result row, no second points
award. `game:start_hand` on a completed tournament is rejected with
`tournament_completed`. A server restart mid-tournament loses the
in-memory elimination order (as it loses the live hands); completion
still ranks correctly — players whose seat is inactive but who have
no elimination record take the worst ranks, below the recorded
eliminations, in user-id order.

Multi-table note: a tournament with several tables reaches a single
last player standing once tables merge between hands (ENG-04 engine,
wired into the gateway by LB-01b). When the survivors fit on fewer
tables, the gateway merges them after a hand completes — never
mid-hand — and broadcasts `game:table_balanced` to the tournament
room; dissolved tables become `CLOSED` and answer `table_closed` to
`game:start_hand`. Moved players keep receiving `game:state` for the
surviving table and play on there. `game:table_balanced` carries
`{ tournamentId, tables, closedTableIds, serverTime }`, where `tables`
are the surviving tables as public tables (seats included).

### WS-01 — `game:state` snapshot

```json
{
  "table": { "id": "uuid", "tournamentId": "uuid", "tableNumber": 1,
             "status": "WAITING", "dealerSeatNumber": 2,
             "seats": [{ "userId": "uuid", "seatNumber": 1,
                         "chipBalance": 10000, "isActive": true,
                         "dealerButton": false }], "createdAt": "…" },
  "hand": { "...public hand view…", "holeCards": [{ "rank": 14, "suit": "spades" }, { "rank": 13, "suit": "diamonds" }] },
  "serverTime": "2026-12-05T07:00:00.000Z"
}
```

`hand` is the engine's `privateHandView` for the requesting player
(their own hole cards, everyone else's hidden behind `hasHoleCards`)
and is `null` when no hand is in progress at the table. The deck
never leaves the server.

### CORS — implemented (issue #58, follow-up QA-03)

REST and the Socket.IO gateway share one origin allowlist
(`apps/server/src/cors.ts`): `CORS_ALLOWED_ORIGINS`, comma-separated
(`https://poker.company.example,https://play.company.example`).
Dev default when unset: `http://localhost:3000` and
`http://127.0.0.1:3000` (the web app on :3000, the API on :3001).
An allowed browser origin gets `Access-Control-Allow-Origin`
(echoed) + `Access-Control-Allow-Credentials: true` on REST
responses, preflight (`OPTIONS`) is answered 204 with
`Allow-Methods`/`Allow-Headers`, and the WS handshake succeeds; any
other origin gets no CORS headers (REST) or a refused handshake
(WS). A request with no `Origin` header is not a browser
cross-origin request and passes through (curl, native clients, test
clients). CORS is a second layer only — the JWT is still the auth
boundary: an allowed origin with no/invalid token is still refused.
Production must set `CORS_ALLOWED_ORIGINS` to the real web domain(s)
before going public.

### Client → Server (planned)

| Event | Description |
| --- | --- |
| `tournament:register` | Register for a tournament |
| `tournament:checkin` | Check in |
| `chat:typing` | Typing status |

### Server → Client

| Event | Description |
| --- | --- |
| `tournament:updated` | Tournament update |
| `tournament:started` | Tournament started |
| `game:state` | Current game state (private view per player) — WS-01 |
| `game:hand_started` | New hand — WS-02 |
| `game:action_updated` | Action update — WS-02 |
| `game:community_cards` | Board update |
| `game:hand_completed` | Hand result — WS-02 (early win or showdown finish; at a showdown `winnerId` is null and `payouts` carry the winners) |
| `game:player_disconnected` | A seated player dropped; grace window (`disconnectedAt`, `graceEndsAt`) — WS-03 |
| `game:player_reconnected` | A dropped player resumed their session — WS-03 |
| `game:player_eliminated` | A player hit 0 chips (`{ tableId, tournamentId, userId, handNumber, finalRank, pointsEarned, serverTime }`) — LB-01 |
| `game:table_balanced` | Tables merged between hands (`{ tournamentId, tables, closedTableIds, serverTime }`) — LB-01b; dissolved tables are `CLOSED` and answer `table_closed` to `game:start_hand` |
| `tournament:completed` | Tournament closed (`{ tournamentId, championId, results: [{ userId, finalRank, finalChips, pointsEarned }], serverTime }`) — LB-01 |
| `chat:new_message` | New chat message — CHAT-01 (table or tournament scope; see §2) |
| `chat:history` | Recent chat history on join — CHAT-01 (`{ scope, scopeId, messages, serverTime }`) |
| `chat:muted` | A user was muted/unmuted in a room — CHAT-02 (`{ scope, scopeId, userId, muted, mutedUntil, serverTime }`) |
| `leaderboard:updated` | Ranking update (`{ tournamentId, results, serverTime }`) — LB-01 |
| `blackjack:state` | Current blackjack state (private view per player) — XB-04 |
| `blackjack:hand_started` | Blackjack hand dealt — XB-04 |
| `blackjack:action_updated` | Blackjack hit/stand (with `timeout: true` on auto-stand) — XB-04 |
| `blackjack:hand_completed` | Blackjack hand settled, cards revealed (`{ tableId, handNumber, hand, results, serverTime }`) — XB-04 |
| `blackjack:player_disconnected` | A seated blackjack player dropped; grace window — XB-04 |
| `blackjack:player_reconnected` | A dropped blackjack player resumed their session — XB-04 |

## 3. State visibility

| State | Visibility |
| --- | --- |
| Community cards, nicknames, chip balances, pot | All players at the table |
| Own hole cards | Owner only |
| Other players' hole cards | Hidden until showdown |
| Internal deck order, server random seed | Server only |

## 4. Payload sketch — `game:action` (implemented, WS-02)

Client → server:

```json
{
  "tableId": "uuid",
  "handId": "1",
  "action": "call",
  "amount": 200,
  "idempotencyKey": "uuid"
}
```

`handId` is the live hand's `handNumber` as a string, optional;
`amount` is the raise-to total, only for `bet` / `raise`. Server
validates turn, chips and rules through the engine, stores the new hand,
then broadcasts `game:action_updated` with the new public state to the
whole table room. Invalid actions are rejected with an error event and
no state change. Replaying an `idempotencyKey` returns the stored ack
with `duplicate: true` and changes nothing. See §2 (WS-02) for the full
event table, error codes and the `game:start_hand` / `game:hand_completed`
events.
