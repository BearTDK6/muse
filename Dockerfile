# syntax=docker/dockerfile:1

# Company Poker Club — API server image.
# Node 24 runs the TypeScript server directly (type stripping), so the
# runtime image needs no build step; the poker-engine workspace is copied
# alongside the server for the `import` in later tasks (TRN/ENG).
# The web client (apps/web) is scaffolded (WEB-01) but NOT baked into
# this image yet — baking `next build` + serving it is a follow-up once
# the first data-backed pages exist.

FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/poker-engine/package.json packages/poker-engine/
COPY apps/server/prisma apps/server/prisma
# Production dependencies only; dev tools (typescript, eslint) run in CI,
# not in the image. No --ignore-scripts: Prisma needs its install scripts
# to download the query/schema engine binaries, and @prisma/client
# postinstall generates the client from the schema copied above.
# The Prisma CLI itself ships in the image (apps/server dependency) so the
# entrypoint can run `prisma migrate deploy` on container start (DB-01).
RUN npm ci --omit=dev
RUN npx prisma generate --schema apps/server/prisma/schema.prisma

FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY apps/server ./apps/server
COPY packages/poker-engine ./packages/poker-engine
USER node
EXPOSE 3001
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=5 \
  CMD wget -qO- http://127.0.0.1:3001/health || exit 1
CMD ["sh", "apps/server/docker-entrypoint.sh"]
