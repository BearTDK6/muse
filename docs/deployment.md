# Deployment — Company Poker Club

How to run the game on your own server, and the pre-public checklist
(PRD §10: "TLS in transit, encryption at rest" and "JWT/session secure").
Follow-up QA-03, issue #59; deploy guide + Docker Compose for the web
client, issue #64 (DOC-01).

## What runs where

| Piece | What it is | Default port |
|---|---|---|
| `web` | Next.js client (`apps/web`) — what players open in the browser | 3000 |
| `app` | API + realtime server (`apps/server`) — REST + WebSocket | 3001 |
| `db` | Postgres 16 — the only durable store | 5432 |
| `redis` | Optional cache (compose profile `cache`) | 6379 |

The API server **only ever listens plain HTTP** — it never terminates TLS
itself. In production it sits behind TLS termination:

```text
Internet ── HTTPS ──▶ reverse proxy / load balancer ── HTTP (private network) ──▶ web :3000
                                                                          └─▶ server :3001
                                                                          └─▶ Postgres
```

Put a reverse proxy in front (Caddy, nginx, Cloudflare Tunnel, or your
cloud load balancer). **Never expose port 3001 directly to the internet**:
without the proxy there is no TLS, no HTTP→HTTPS redirect, and no HSTS.

The web client (`apps/web`) is served separately; the browser origin(s)
it runs on must be on the server's CORS allowlist (see below).

## Option A — Docker Compose (recommended)

Prerequisites: a Linux server with Docker + Docker Compose, ports 80/443
open, and a domain pointing at the server (e.g. `poker.company.example`).

```bash
git clone https://github.com/BearTDK6/muse.git company-poker-club
cd company-poker-club
cp .env.example .env   # then edit .env — see "Required environment" below
docker compose up -d --build
curl localhost:3001/health        # {"status":"ok", ...}
curl -s localhost:3000 | head -c 200   # web HTML
```

That starts web (:3000) + API (:3001) + Postgres (:5432). The API runs
`prisma migrate deploy` on start, so a fresh `docker compose up` always
lands on the current schema. Data lives in the `pgdata` volume and
survives `docker compose down` (it is only deleted by
`docker compose down -v`).

To also run Redis: `docker compose --profile cache up -d`.

### Same origin or separate origins?

Two ways to wire web and API together — pick one before the first build:

1. **Same origin through the proxy (simplest, recommended).** The proxy
   serves the web app and forwards `/api/*` and `/socket.io/*` to the API
   on :3001. The browser then calls the API on the same origin, so no
   CORS setup is needed for gameplay. Set `NEXT_PUBLIC_API_URL=` (empty)
   when building the web image, and `CORS_ALLOWED_ORIGINS` to the web
   origin anyway (defense in depth). The Caddy example below does this.
2. **Separate origins.** Web at `https://poker.company.example`, API at
   `https://api.poker.company.example`. Set `NEXT_PUBLIC_API_URL` to the
   API origin **before building the web image** — Next.js inlines it into
   the client bundle at build time, so changing it later needs a rebuild
   (`docker compose build web && docker compose up -d web`). Also list
   the web origin in `CORS_ALLOWED_ORIGINS`, or logins and API calls
   from the browser will be rejected.

### Reverse proxy examples

Caddy (same-origin setup — one domain, automatic HTTPS):

```caddy
poker.company.example {
	reverse_proxy /api/* localhost:3001
	reverse_proxy /socket.io/* localhost:3001
	reverse_proxy localhost:3000
}
```

nginx (same-origin setup — get a certificate first, e.g. with certbot):

```nginx
server {
	listen 443 ssl;
	server_name poker.company.example;
	ssl_certificate     /etc/letsencrypt/live/poker.company.example/fullchain.pem;
	ssl_certificate_key /etc/letsencrypt/live/poker.company.example/privkey.pem;

	location /api/ { proxy_pass http://127.0.0.1:3001; }
	location /socket.io/ {
		proxy_pass http://127.0.0.1:3001;
		proxy_http_version 1.1;
		proxy_set_header Upgrade $http_upgrade;
		proxy_set_header Connection "upgrade";
	}
	location / { proxy_pass http://127.0.0.1:3000; }
}
```

WebSocket upgrades (`/socket.io/`) must be proxied with upgrade headers,
or realtime play breaks while REST still works — that is the first thing
to check if the game loads but tables never update.

### First admin and first tournament

Login is email-only, no password. The first login of a whitelisted email
creates a PLAYER account. To make an admin, promote the user directly in
the database (there is no bootstrap-admin endpoint yet — see
`docs/api-contract.md` §AUTH):

```bash
# Inside the db container:
docker compose exec db psql -U poker -d pokerclub \
  -c "UPDATE \"User\" SET role='ADMIN' WHERE email='admin@company.example';"
```

Then, as that admin, create a tournament (replace the token — log in once
in the browser and copy the `cpc_token` value from localStorage, or call
the login endpoint):

```bash
TOKEN=$(curl -s -X POST http://localhost:3001/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"admin@company.example"}' | python3 -c "import sys,json;print(json.load(sys.stdin)['token'])")

curl -s -X POST http://localhost:3001/api/tournaments \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"name":"Friday Night","maxPlayers":20,"startingChips":10000,"smallBlind":50,"bigBlind":100,"blindInterval":10,"startsAt":"2026-12-11T19:00:00+07:00"}'
```

Players register from the Tournaments page (waiting room → Register), then
Check in. The admin starts the tournament from the Admin page.

## Option B — without Docker (manual)

Prerequisites: Node.js ≥ 22, Postgres 16.

```bash
git clone https://github.com/BearTDK6/muse.git company-poker-club
cd company-poker-club
npm ci
cp .env.example .env   # edit .env — see below
# Database: create the role/database, then apply migrations:
#   sudo -u postgres psql -c "CREATE ROLE poker LOGIN PASSWORD 'poker';"
#   sudo -u postgres psql -c "CREATE DATABASE pokerclub OWNER poker;"
npm run db:migrate -w @company-poker-club/server
# Web: build once (NEXT_PUBLIC_API_URL is baked in at build time!),
# then run web + API together (two terminals, or systemd — see below):
NEXT_PUBLIC_API_URL=http://localhost:3001 npm run build -w @company-poker-club/web
npm run server & npm run start -w @company-poker-club/web
curl localhost:3001/health
```

`npm run server` starts the API on :3001; `npm run start -w
@company-poker-club/web` starts the web client on :3000. For a server
that survives reboots, run both under systemd (or a process manager)
with `Restart=always`, with the same environment from `.env`. Keep the
reverse proxy from Option A in front of both for TLS.

## Required environment (production)

| Variable | Required | Notes |
|---|---|---|
| `NODE_ENV` | yes | Must be exactly `production`. This switches on the fail-fast checks below. |
| `JWT_SECRET` | yes | Long random secret (≥ 32 random characters) from your secret manager / host env. **Never commit it to the repo, never reuse the dev default.** |
| `DATABASE_URL` | yes | Postgres connection string. Without it the server falls back to an in-memory store and all data is lost on restart. |
| `CORS_ALLOWED_ORIGINS` | yes | Comma-separated browser origins of the real web app, e.g. `https://poker.company.example`. Unset means the dev default (`http://localhost:3000`, `http://127.0.0.1:3000`) — wrong for production. |
| `AUTH_ALLOWED_EMAILS` | yes | Comma-separated company emails allowed to log in. An entry starting with `@` (e.g. `@airdata.com.vn`) allows a whole domain. Empty means nobody can log in. |
| `NEXT_PUBLIC_API_URL` | yes* | Browser origin of the API, e.g. `https://api.poker.company.example` — or empty (`''`) for the same-origin proxy setup. *Build-time for the web client: set it before `next build` / `docker compose build web`; changing it at runtime alone does nothing. |
| `PORT` | no | Default `3001`. Only the proxy talks to this port. |
| `JWT_EXPIRES_IN_SECONDS` | no | Default `86400` (24h). |
| `REDIS_URL` | no | Default `redis://localhost:6379`; only used when the cache profile runs. |

## Fail-fast checks at startup

With `NODE_ENV=production` the server refuses to start instead of
running insecurely:

- `JWT_SECRET` missing, blank, or equal to the public dev default
  (`dev-only-secret-change-me`) → exit 1 with `[auth] Refusing to start`.
  The dev default is printed in the public source, so any token signed
  with it can be forged — including admin tokens. Generate the secret
  with e.g. `openssl rand -base64 48` and store it in the host's secret
  manager, not in the repo or the image.
- The check lives in `apps/server/src/config.ts` (`resolveJwtSecret`) and
  is covered by `apps/server/test/prod-hardening.test.ts`, including
  spawning the real entrypoint: production without a secret exits 1,
  production with a secret starts and answers `/health`.

In any other `NODE_ENV` the server keeps the dev default so the local
stack (`docker compose up`, `npm run server`) still starts with zero
config, and logs a warning saying so.

## Pre-public checklist

Before the demo goes public, verify each row (check the live server, not
just the config files):

- [ ] **TLS**: the public URL is `https://…` with a valid certificate;
      plain `http://…` redirects to HTTPS at the proxy.
- [ ] **HSTS**: the proxy sends `Strict-Transport-Security`
      (e.g. `max-age=31536000; includeSubDomains`) once the HTTPS redirect
      is proven — it tells browsers to never use plain HTTP for the domain
      again, so enable it only after HTTPS is known-good.
- [ ] **JWT_SECRET**: set from the secret manager, long and random, not
      the dev default; the server log shows
      `[auth] NODE_ENV=production — JWT_SECRET is set.` at startup.
- [ ] **CORS**: `CORS_ALLOWED_ORIGINS` lists exactly the production web
      origin(s); the startup log prints the resolved allowlist.
- [ ] **Web ↔ API wiring**: the built web bundle calls the right API
      origin (open the site, log in, and confirm a tournament loads —
      a wrong `NEXT_PUBLIC_API_URL` fails here, not at build time).
- [ ] **WebSocket**: open a game room and confirm realtime updates work
      (the proxy forwards `/socket.io/` with upgrade headers).
- [ ] **Database**: `DATABASE_URL` points at the production Postgres
      (migrations applied via `prisma migrate deploy`); backups and
      encryption at rest are the host's job — confirm both with the host.
- [ ] **Login whitelist**: `AUTH_ALLOWED_EMAILS` lists the company emails
      only (or a `@domain` entry for a whole domain); a non-whitelisted email gets `403 not_whitelisted`.
- [ ] **Secrets audit**: no secret in the repo, the image, or the compose
      file — `docker-compose.yml` ships a clearly-marked **local-dev-only**
      `JWT_SECRET` placeholder for `docker compose up`; production must
      override it from the secret manager.

## Troubleshooting

- **Login returns `403 not_whitelisted`** — the email (or its domain) is not in
  `AUTH_ALLOWED_EMAILS`. Add the email or a `@domain` entry and restart the API.
- **Login works but tournaments never load / API calls fail in the
  browser** — the web bundle was built with the wrong
  `NEXT_PUBLIC_API_URL`. Rebuild the web image
  (`docker compose build web`) with the right value.
- **Page loads but tables never update** — the proxy is not forwarding
  WebSocket upgrades on `/socket.io/`. Check the proxy config above.
- **Server exits at startup with `[auth] Refusing to start`** — production
  `JWT_SECRET` is missing or still the dev default. Set a real secret.
- **Data disappears after a restart** — `DATABASE_URL` is unset, so the
  server fell back to the in-memory store. Point it at Postgres.

## Local stack vs production

`docker-compose.yml` is the **local** stack: it runs the production image
(`NODE_ENV=production` is baked into the `Dockerfile`) with a dev-only
`JWT_SECRET` placeholder so `docker compose up` works out of the box and
CI's smoke test passes. That placeholder is not a production secret —
deploying the compose file as-is to a public host would fail the spirit
of the fail-fast check while looking like it passed. Production deploys
override `JWT_SECRET` (and the other variables above) from the host.
