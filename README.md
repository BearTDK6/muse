# Company Poker Club

Private multiplayer Texas Hold'em tournament platform for Company A
(20 employees). Virtual chips and tournament points only — no real money.

> Spec: [`docs/prd.md`](docs/prd.md) — Product Specification v1.0 (MVP).
> Source issue: [#1](https://github.com/BearTDK6/muse/issues/1).

## What is built (complete, QA-passed)

- **Monorepo** (npm workspaces): `apps/web`, `apps/server`,
  `packages/poker-engine`.
- **`packages/poker-engine`** — tested core of the game engine: 52-card
  deck with CSPRNG shuffle, 5-card / best-of-7 hand evaluation, balanced
  table seating (20 players → 4 tables of 5), blind levels, fixed ranking
  points. See [`docs/poker-engine-spec.md`](docs/poker-engine-spec.md).
- **`apps/server`** — full API + realtime server: email-only auth (JWT),
  tournaments, registrations, tables, game engine, WebSocket gateway,
  chat, leaderboards, admin, audit. Full REST + WebSocket contract:
  [`docs/api-contract.md`](docs/api-contract.md).
- **`apps/web`** — Next.js client: sign-in, dashboard, tournaments +
  waiting room, game room, leaderboard, profile, admin. See
  [`apps/web/README.md`](apps/web/README.md).
- **Database schema** — [`apps/server/prisma/schema.prisma`](apps/server/prisma/schema.prisma)
  (users, tournaments, tables, hands, actions, results, chat, audit).
- **Task breakdown** — [`docs/task-breakdown.md`](docs/task-breakdown.md):
  all 31 tasks dev-done and QA-passed (plus follow-ups); `main` is the
  finished game, not a skeleton.
- **Tests** — `npm test` runs the whole suite (330 tests: engine +
  server + web).

## Quickstart

Requires Node.js ≥ 22 (TypeScript runs via Node type stripping, no build
step for the engine and server).

```bash
npm ci              # install all workspaces
npm test            # full test suite: engine + server + web (330 tests)
npm run lint        # ESLint (JS + TS recommended sets)
npm run typecheck   # tsc --noEmit per workspace
npm run server      # start the API on http://localhost:3001
curl localhost:3001/health
npm run dev -w @company-poker-club/web   # start the web client on http://localhost:3000
```

The web client calls the API at `NEXT_PUBLIC_API_URL` (default
`http://localhost:3001`); set it before `next build` when the API lives
elsewhere — it is baked into the client bundle at build time.

## Docker & CI

```bash
docker compose up            # web on :3000 + API on :3001 + Postgres on :5432
docker compose --profile cache up   # also starts Redis on :6379
curl localhost:3001/health
curl -s localhost:3000 | head -c 200
```

To deploy on your own server (env vars, reverse proxy, first admin and
first tournament), follow [`docs/deployment.md`](docs/deployment.md).

CI (`.github/workflows/ci.yml`) runs on every PR: `npm ci`, lint,
typecheck, tests, plus a Docker image build and a `docker compose up`
smoke test against `/health`. To make a failing test actually block a
merge, enable branch protection on `main` requiring the `test` and
`docker` status checks (repo Settings → Branches; needs admin).

## Production deployment

The server only listens plain HTTP — production must run it behind TLS
termination (reverse proxy / load balancer), with a real `JWT_SECRET`
from the host's secret manager. See [`docs/deployment.md`](docs/deployment.md)
for the required environment and the pre-public checklist. In production
(`NODE_ENV=production`) the server refuses to start without a real
`JWT_SECRET` instead of silently using the public dev default.

## Layout

```text
apps/
  web/                 Next.js client (sign-in, tournaments, game room, leaderboard, admin)
  server/              API + realtime server (plain Node + TypeScript)
    prisma/schema.prisma
packages/
  poker-engine/        Pure-TS game engine core (tested, no dependencies)
docs/
  prd.md               Full product spec (from issue #1)
  poker-engine-spec.md Engine spec + fairness invariants
  api-contract.md      REST + WebSocket contract
  deployment.md        Production deployment: TLS, env, pre-public checklist
  task-breakdown.md    Small-issue breakdown for all remaining work
```

## Product decisions (MVP, from the PRD)

- Texas Hold'em No-Limit, freezeout, 10,000 starting chips.
- Blinds 50/100, +1 level every 10 minutes (server clock).
- 20s action timer, 60s reconnect grace, fixed ranking points.
- Server authoritative: clients never decide cards, winners, or chips.
