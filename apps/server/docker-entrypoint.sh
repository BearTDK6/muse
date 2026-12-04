#!/bin/sh
# Company Poker Club — API server entrypoint.
# Applies pending Prisma migrations (DB-01) before starting the server,
# so a fresh `docker compose up` always lands on the current schema.
# Skips migrations when DATABASE_URL is unset (plain `npm run server` dev).
set -e
if [ -n "$DATABASE_URL" ]; then
  echo "Applying database migrations..."
  npx prisma migrate deploy --schema apps/server/prisma/schema.prisma
fi
exec node apps/server/src/index.ts
