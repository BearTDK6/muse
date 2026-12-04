# Company Poker Club

Private multiplayer Texas Hold'em tournament platform for Company A
(20 employees). Virtual chips and tournament points only — no real money.

> Spec: [`docs/prd.md`](docs/prd.md) — Product Specification v1.0 (MVP).
> Source issue: [#1](https://github.com/BearTDK6/muse/issues/1).

## What is built so far (INIT, issue #1)

- **Monorepo** (npm workspaces): `apps/web`, `apps/server`,
  `packages/poker-engine`.
- **`packages/poker-engine`** — tested core of the game engine: 52-card
  deck with CSPRNG shuffle, 5-card / best-of-7 hand evaluation, balanced
  table seating (20 players → 4 tables of 5), blind levels, fixed ranking
  points. See [`docs/poker-engine-spec.md`](docs/poker-engine-spec.md).
- **`apps/server`** — minimal API skeleton, currently only `GET /health`.
  Full REST + WebSocket contract: [`docs/api-contract.md`](docs/api-contract.md).
- **Database schema** — [`apps/server/prisma/schema.prisma`](apps/server/prisma/schema.prisma)
  (users, tournaments, tables, hands, actions, results, chat, audit).
- **Task breakdown** — [`docs/task-breakdown.md`](docs/task-breakdown.md):
  25 small issues (SETUP / WEB / DB / AUTH / TRN / ENG / WS / CHAT / LB /
  ADMIN / QA) so every next step is a small, reviewable change.

## Quickstart

Requires Node.js ≥ 22 (TypeScript runs via Node type stripping, no build
step for the engine and server skeleton).

```bash
npm test            # poker-engine test suite (20 tests)
npm run server      # start the API skeleton on http://localhost:3001
curl localhost:3001/health
```

## Layout

```text
apps/
  web/                 Next.js client (scaffolded by issue WEB-01)
  server/              API + realtime server (NestJS adoption: SETUP/WS issues)
    prisma/schema.prisma
packages/
  poker-engine/        Pure-TS game engine core (tested, no dependencies)
docs/
  prd.md               Full product spec (from issue #1)
  poker-engine-spec.md Engine spec + fairness invariants
  api-contract.md      REST + WebSocket contract
  task-breakdown.md    Small-issue breakdown for all remaining work
```

## Product decisions (MVP, from the PRD)

- Texas Hold'em No-Limit, freezeout, 10,000 starting chips.
- Blinds 50/100, +1 level every 10 minutes (server clock).
- 20s action timer, 60s reconnect grace, fixed ranking points.
- Server authoritative: clients never decide cards, winners, or chips.
