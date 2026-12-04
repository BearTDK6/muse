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
`/game-room`, `/leaderboard`, `/profile`. Pages render honest empty
states until their backend features land (AUTH, TRN, WS, LB tasks) —
no fake data.

## Docker

The web app is not baked into the API Docker image yet (see `Dockerfile`).
Baking `next build` + serving it is a follow-up once the first
data-backed pages exist.
