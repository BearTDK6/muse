# Web client — scaffold pending

This package is the Next.js + React + TypeScript + Tailwind web client
(PRD §7.1: Next.js, Zustand, TanStack Query, Socket.IO client).

It is intentionally almost empty in this INIT: the real scaffold
(`create-next-app` + Tailwind + design tokens from PRD §5.1) is tracked as
issue **WEB-01** in `docs/task-breakdown.md`, so the web setup stays a
small, reviewable change of its own instead of bloating the INIT commit.

Design tokens (PRD §5.1):

- Background `#101713`, surface `#18231D`, primary `#267A54`, text `#D6E7DA`
- Font: Inter (400 body / 500 navigation / 600 heading), tabular numbers
  for chips, timers and rankings
