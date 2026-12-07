# Web client

Company Poker Club web client — Next.js (App Router) + React + TypeScript
+ Tailwind CSS v4 (PRD §7.1).

Design tokens (PRD §5.1) live in `src/app/globals.css` via Tailwind v4
`@theme`: background `#101713`, surface `#18231D`, primary `#267A54`,
text `#D6E7DA`; Inter (400 body / 500 navigation / 600 heading) loaded
with `next/font/google`; tabular numbers for chips, timers and rankings.

## Scripts

- `npm run dev` — start the dev server (http://localhost:3000)
- `npm run build` — production build
- `npm run start` — run the production build
- `npm run lint` — ESLint (Next.js config)
- `npm run typecheck` — `tsc --noEmit`

Run from the repo root, the workspace scripts are available as
`npm run dev -w @company-poker-club/web` (and likewise for the others).

## Routes

App shell + navigation (PRD §5.2): `/` Dashboard, `/tournaments`,
`/game-room`, `/leaderboard`, `/profile`, `/admin`. All pages are
data-backed: sign-in (email-only, `cpc_token` in localStorage), waiting
rooms, live game tables over WebSocket, leaderboards, admin.

## API origin

The client calls the API at `NEXT_PUBLIC_API_URL` (default
`http://localhost:3001` when unset — see every component's `API_URL`).
It is a **build-time** variable: Next.js inlines it into the client
bundle during `next build`, so changing it needs a rebuild. For the
same-origin proxy setup (web + API behind one domain) set it to `''`.
See [`docs/deployment.md`](../docs/deployment.md) for both setups.

## Docker

The web app ships as its own image (`apps/web/Dockerfile`: `next build`
+ `next start` on :3000) and runs as the `web` service in the repo-root
`docker-compose.yml`, next to the API image. `docker compose up` starts
the whole stack: web + API + Postgres.
