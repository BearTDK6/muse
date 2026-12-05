import { parseAllowedEmails } from './auth.ts';
import { InMemoryAuditLogStore } from './audit.ts';
import {
  PrismaAuditLogStore,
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

const jwtSecret = process.env.JWT_SECRET ?? 'dev-only-secret-change-me';
if (!process.env.JWT_SECRET) {
  console.warn('[auth] JWT_SECRET is not set — using an insecure dev default. Set JWT_SECRET in production.');
}

const allowedEmails = parseAllowedEmails(process.env.AUTH_ALLOWED_EMAILS);
if (allowedEmails.size === 0) {
  console.warn('[auth] AUTH_ALLOWED_EMAILS is empty — no email can log in until the whitelist is configured.');
}

const users = process.env.DATABASE_URL ? new PrismaUserStore() : new InMemoryUserStore();
const audit = process.env.DATABASE_URL ? new PrismaAuditLogStore() : new InMemoryAuditLogStore();
const tournaments = process.env.DATABASE_URL ? new PrismaTournamentStore() : new InMemoryTournamentStore();
const registrations = process.env.DATABASE_URL
  ? new PrismaRegistrationStore()
  : new InMemoryRegistrationStore();
const tables = process.env.DATABASE_URL ? new PrismaTableStore() : new InMemoryTableStore();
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
  results,
  eliminations,
});

server.listen(PORT, () => {
  console.log(`company-poker-club server listening on http://localhost:${PORT}`);
});
