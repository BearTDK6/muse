# Deployment — Company Poker Club

How to run the server in production, and the pre-public checklist
(PRD §10: "TLS in transit, encryption at rest" and "JWT/session secure").
Follow-up QA-03, issue #59.

## Architecture

The API server **only ever listens plain HTTP** — it never terminates TLS
itself. In production it sits behind TLS termination:

```text
Internet ── HTTPS ──▶ reverse proxy / load balancer ── HTTP (private network) ──▶ server :3001
                                                                          └─▶ Postgres
```

Put a reverse proxy in front (Caddy, nginx, Cloudflare Tunnel, or your
cloud load balancer). **Never expose port 3001 directly to the internet**:
without the proxy there is no TLS, no HTTP→HTTPS redirect, and no HSTS.

The web client (`apps/web`) is served separately; the browser origin(s)
it runs on must be on the server's CORS allowlist (see below).

## Required environment (production)

| Variable | Required | Notes |
|---|---|---|
| `NODE_ENV` | yes | Must be exactly `production`. This switches on the fail-fast checks below. |
| `JWT_SECRET` | yes | Long random secret (≥ 32 random characters) from your secret manager / host env. **Never commit it to the repo, never reuse the dev default.** |
| `DATABASE_URL` | yes | Postgres connection string. Without it the server falls back to an in-memory store and all data is lost on restart. |
| `CORS_ALLOWED_ORIGINS` | yes | Comma-separated browser origins of the real web app, e.g. `https://poker.company.example`. Unset means the dev default (`http://localhost:3000`, `http://127.0.0.1:3000`) — wrong for production. |
| `AUTH_ALLOWED_EMAILS` | yes | Comma-separated company emails allowed to log in. Empty means nobody can log in. |
| `PORT` | no | Default `3001`. Only the proxy talks to this port. |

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
- [ ] **Database**: `DATABASE_URL` points at the production Postgres
      (migrations applied via `prisma migrate deploy`); backups and
      encryption at rest are the host's job — confirm both with the host.
- [ ] **Login whitelist**: `AUTH_ALLOWED_EMAILS` lists the company emails
      only; a non-whitelisted email gets `403 not_whitelisted`.
- [ ] **Secrets audit**: no secret in the repo, the image, or the compose
      file — `docker-compose.yml` ships a clearly-marked **local-dev-only**
      `JWT_SECRET` placeholder for `docker compose up`; production must
      override it from the secret manager.

## Local stack vs production

`docker-compose.yml` is the **local** stack: it runs the production image
(`NODE_ENV=production` is baked into the `Dockerfile`) with a dev-only
`JWT_SECRET` placeholder so `docker compose up` works out of the box and
CI's smoke test passes. That placeholder is not a production secret —
deploying the compose file as-is to a public host would fail the spirit
of the fail-fast check while looking like it passed. Production deploys
override `JWT_SECRET` (and the other variables above) from the host.
