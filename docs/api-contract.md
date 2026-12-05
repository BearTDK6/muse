# Backend API Contract

Source: PRD §9 (Realtime WebSocket Design) and §11 (API Specification).
Status: **specification only, except §1.1** — the server skeleton
(`apps/server`) serves `GET /health` plus the AUTH-01 endpoints
(`POST /api/auth/login`, `GET /api/users/me`). Each remaining
endpoint/event below is a small issue in `docs/task-breakdown.md`
(API-* / WS-*).

## 1. REST API

Base: `/api`. Auth: JWT (company-email whitelist, PRD §Module 01).
Admin endpoints require the Admin role.

| Method | Endpoint | Purpose |
| --- | --- | --- |
| POST | `/api/auth/login` | Login (company email) |
| GET | `/api/users/me` | Current user |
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
| POST | `/api/admin/tournaments/:id/pause` | Pause (Admin) |
| POST | `/api/admin/tournaments/:id/resume` | Resume (Admin) |

Error shape (all endpoints):

```json
{ "error": "not_found", "message": "Tournament not found" }
```

### 1.1 Auth — implemented (AUTH-01)

JWT is HS256, signed with `JWT_SECRET` (node:crypto, no extra dependency).
Payload: `{ "sub": "<user id>", "email": "...", "role": "PLAYER|ADMIN", "iat": ..., "exp": ... }`.
Lifetime: `JWT_EXPIRES_IN_SECONDS` (default 86400 = 24h). The whitelist is
`AUTH_ALLOWED_EMAILS` (comma-separated, case-insensitive).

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

## 2. WebSocket events (Socket.IO)

Connection flow: login → JWT → connect → validate JWT → join tournament
room → join table room → receive game state snapshot.

### Client → Server

| Event | Description |
| --- | --- |
| `tournament:register` | Register for a tournament |
| `tournament:checkin` | Check in |
| `game:join_table` | Join a table |
| `game:action` | Submit a game action (with idempotency key) |
| `game:reconnect` | Reconnect and request a state snapshot |
| `chat:send` | Send a message |
| `chat:typing` | Typing status |

### Server → Client

| Event | Description |
| --- | --- |
| `tournament:updated` | Tournament update |
| `tournament:started` | Tournament started |
| `game:state` | Current game state (private view per player) |
| `game:hand_started` | New hand |
| `game:action_updated` | Action update |
| `game:community_cards` | Board update |
| `game:hand_completed` | Hand result |
| `game:player_eliminated` | Player eliminated |
| `game:table_balanced` | Table redistribution |
| `chat:new_message` | New chat message |
| `leaderboard:updated` | Ranking update |

## 3. State visibility

| State | Visibility |
| --- | --- |
| Community cards, nicknames, chip balances, pot | All players at the table |
| Own hole cards | Owner only |
| Other players' hole cards | Hidden until showdown |
| Internal deck order, server random seed | Server only |

## 4. Payload sketch — `game:action`

Client → server:

```json
{
  "tableId": "uuid",
  "handId": "uuid",
  "action": "call",
  "amount": 200,
  "idempotencyKey": "uuid"
}
```

Server validates turn, chips and rules, then broadcasts
`game:action_updated` with the new public state. Invalid actions are
rejected with an error event and no state change.
