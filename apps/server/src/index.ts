import { DEV_JWT_SECRET, resolveJwtSecret } from './config.ts';
import { parseAllowedEmails } from './auth.ts';
import { resolveAllowedOrigins } from './cors.ts';
import { InMemoryAuditLogStore } from './audit.ts';
import {
  PrismaAuditLogStore,
  PrismaBlackjackTableStore,
  PrismaRegistrationStore,
  PrismaTableStore,
  PrismaTournamentResultStore,
  PrismaTournamentStore,
  PrismaUserStore,
} from './db.ts';
import { createAppServer } from './server.ts';
import { InMemoryRegistrationStore } from './registrations.ts';
import {
  InMemoryTournamentEliminationStore,
  InMemoryTournamentResultStore,
} from './results.ts';
import { InMemoryTableStore } from './tables.ts';
import { InMemoryTournamentStore } from './tournaments.ts';
import { InMemoryUserStore } from './users.ts';

/**
 * Company Poker Club — API server entrypoint (PRD §11).
 * Wires the HTTP factory (`server.ts`) with the Prisma user store when
 * DATABASE_URL is set; without a DB it falls back to an in-memory store
 * (dev-only, login state does not persist across restarts).
 */

const PORT = Number(process.env.PORT ?? 3001);

// Fail-fast (issue #59): in production (`NODE_ENV=production`) the
// server refuses to start without a real `JWT_SECRET` — a missing secret
// used to silently fall back to a public dev default. In dev the default
// keeps the local stack zero-config; the warning below says so.
let jwtSecret: string;
try {
  jwtSecret = resolveJwtSecret(process.env);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
if (jwtSecret === DEV_JWT_SECRET) {
  console.warn('[auth] JWT_SECRET is not set — using an insecure dev default. Set JWT_SECRET in production.');
} else if (process.env.NODE_ENV === 'production') {
  console.log('[auth] NODE_ENV=production — JWT_SECRET is set.');
}

const allowedEmails = parseAllowedEmails(process.env.AUTH_ALLOWED_EMAILS);
if (allowedEmails.size === 0) {
  console.warn('[auth] AUTH_ALLOWED_EMAILS is empty — no email can log in until the whitelist is configured.');
}

// CORS (issue #58) — browser origins allowed to use the REST API and
// the Socket.IO gateway. Comma-separated via CORS_ALLOWED_ORIGINS
// (e.g. `https://poker.company.example`); unset/empty falls back to
// the local web app (`http://localhost:3000`, `http://127.0.0.1:3000`).
// Set the real production domain before going public.
const corsAllowedOrigins = resolveAllowedOrigins(process.env.CORS_ALLOWED_ORIGINS);
console.log(`[cors] allowed origins: ${corsAllowedOrigins.join(', ')}`);

const users = process.env.DATABASE_URL ? new PrismaUserStore() : new InMemoryUserStore();
const audit = process.env.DATABASE_URL ? new PrismaAuditLogStore() : new InMemoryAuditLogStore();
const tournaments = process.env.DATABASE_URL ? new PrismaTournamentStore() : new InMemoryTournamentStore();
const registrations = process.env.DATABASE_URL
  ? new PrismaRegistrationStore()
  : new InMemoryRegistrationStore();
const tables = process.env.DATABASE_URL ? new PrismaTableStore() : new InMemoryTableStore();
const blackjack = process.env.DATABASE_URL ? new PrismaBlackjackTableStore() : undefined;
const results = process.env.DATABASE_URL
  ? new PrismaTournamentResultStore()
  : new InMemoryTournamentResultStore();
const eliminations = new InMemoryTournamentEliminationStore();
if (!process.env.DATABASE_URL) {
  console.warn('[auth] DATABASE_URL is not set — using an in-memory user store (dev-only).');
}

const server = createAppServer({
  auth: {
    jwtSecret,
    jwtExpiresInSeconds: Number(process.env.JWT_EXPIRES_IN_SECONDS ?? 86400),
    allowedEmails,
  },
  users,
  audit,
  tournaments,
  registrations,
  tables,
  blackjack,
  results,
  eliminations,
  corsAllowedOrigins,
});

server.listen(PORT, () => {
  console.log(`company-poker-club server listening on http://localhost:${PORT}`);
});
