# syntax=docker/dockerfile:1

# Company Poker Club — web client image (Next.js, App Router).
# Companion to the API image in the repo-root Dockerfile: that image
# serves the API on :3001, this one serves the web client on :3000.
# Together with Postgres they are the whole stack — see
# docker-compose.yml and docs/deployment.md.
#
# NEXT_PUBLIC_API_URL is a BUILD-TIME variable: Next.js inlines it into
# the client bundle during `next build`. If the API lives at a different
# origin than the default (http://localhost:3001), pass it as a build
# argument and rebuild — changing it at runtime alone does nothing.

FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/poker-engine/package.json packages/poker-engine/
# Full install (dev tools included): `next build` needs TypeScript and
# the Tailwind compiler. The runtime stage below reinstalls prod-only.
RUN npm ci

FROM node:24-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/package.json ./package.json
COPY --from=deps /app/package-lock.json ./package-lock.json
COPY apps/web ./apps/web
WORKDIR /app/apps/web
ARG NEXT_PUBLIC_API_URL=http://localhost:3001
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
RUN npx next build

FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/poker-engine/package.json packages/poker-engine/
RUN npm ci --omit=dev
COPY --from=builder /app/apps/web/.next ./apps/web/.next
COPY --from=builder /app/apps/web/public ./apps/web/public
COPY --from=builder /app/apps/web/next.config.ts ./apps/web/next.config.ts
COPY --from=builder /app/apps/web/package.json ./apps/web/package.json
WORKDIR /app/apps/web
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=5 \
  CMD wget -qO- http://127.0.0.1:3000/ || exit 1
CMD ["npx", "next", "start", "-p", "3000"]
