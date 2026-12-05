import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const prismaDir = join(here, '..', 'prisma');
const migrationDir = join(
  prismaDir,
  'migrations',
  '20261205102911_db03_results_points_chat_audit',
);
const migrationSql = readFileSync(join(migrationDir, 'migration.sql'), 'utf8');
const schema = readFileSync(join(prismaDir, 'schema.prisma'), 'utf8');

// DB-03 acceptance (static half — the live half runs against a real
// Postgres: `prisma migrate deploy` + duplicate-result rejection;
// see docs/task-breakdown.md DB-03): the migration must create exactly
// the DB-03 scope (results, points, blind levels, chat, audit logs) and
// the constraints the DB has to enforce.

test('DB-03: migration creates results, points, blind levels, chat, audit logs', () => {
  for (const t of [
    'TournamentResult',
    'UserPoints',
    'BlindLevel',
    'ChatMessage',
    'AuditLog',
  ]) {
    assert.match(migrationSql, new RegExp(`CREATE TABLE "${t}"`));
  }
});

test('DB-03: the same tournament result cannot be recorded twice', () => {
  assert.match(
    migrationSql,
    /CREATE UNIQUE INDEX "TournamentResult_tournamentId_userId_key" ON "TournamentResult"\("tournamentId", "userId"\)/,
  );
});

test('DB-03: one points row per user, one blind level per tournament level', () => {
  assert.match(
    migrationSql,
    /CREATE UNIQUE INDEX "UserPoints_userId_key" ON "UserPoints"\("userId"\)/,
  );
  assert.match(
    migrationSql,
    /CREATE UNIQUE INDEX "BlindLevel_tournamentId_level_key" ON "BlindLevel"\("tournamentId", "level"\)/,
  );
});

test('DB-03: foreign keys link results, points, blind levels and chat', () => {
  assert.match(
    migrationSql,
    /FOREIGN KEY \("tournamentId"\) REFERENCES "Tournament"\("id"\)/,
  );
  assert.match(migrationSql, /FOREIGN KEY \("userId"\) REFERENCES "User"\("id"\)/);
  assert.match(
    migrationSql,
    /FOREIGN KEY \("tableId"\) REFERENCES "PokerTable"\("id"\)/,
  );
});

test('DB-03: blind levels and table chat point at their parent tables', () => {
  assert.match(
    migrationSql,
    /ALTER TABLE "BlindLevel" ADD CONSTRAINT "BlindLevel_tournamentId_fkey" FOREIGN KEY \("tournamentId"\) REFERENCES "Tournament"\("id"\)/,
  );
  assert.match(
    migrationSql,
    /ALTER TABLE "ChatMessage" ADD CONSTRAINT "ChatMessage_tableId_fkey" FOREIGN KEY \("tableId"\) REFERENCES "PokerTable"\("id"\) ON DELETE SET NULL/,
  );
});

test('DB-03: schema.prisma keeps the five models and the new relations', () => {
  for (const token of [
    'model TournamentResult {',
    'model UserPoints {',
    'model BlindLevel {',
    'model ChatMessage {',
    'model AuditLog {',
    '@@unique([tournamentId, userId])',
    'blindLevels    BlindLevel[]',
    'messages      ChatMessage[]',
    'tournament   Tournament @relation(fields: [tournamentId], references: [id])',
    'table        PokerTable? @relation(fields: [tableId], references: [id])',
  ]) {
    assert.ok(schema.includes(token), `schema.prisma is missing: ${token}`);
  }
});
