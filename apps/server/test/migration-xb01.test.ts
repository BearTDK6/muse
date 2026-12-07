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
  '20261207213000_xb01_blackjack_tables',
);
const migrationSql = readFileSync(join(migrationDir, 'migration.sql'), 'utf8');
const schema = readFileSync(join(prismaDir, 'schema.prisma'), 'utf8');

// XB-01 acceptance (static half — the live half runs against a real
// Postgres: `prisma migrate deploy` on a fresh DB + duplicate-seat /
// negative-balance rejection; see docs/task-breakdown.md XB-01): the
// migration must create exactly the XB-01 scope (five blackjack tables
// + their enums) and the constraints the DB has to enforce.

test('XB-01: migration creates the four enums', () => {
  for (const e of [
    'BlackjackTableStatus',
    'BlackjackHandStatus',
    'BlackjackActionType',
    'BlackjackPlayerStatus',
  ]) {
    assert.match(migrationSql, new RegExp(`CREATE TYPE "${e}" AS ENUM`));
  }
});

test('XB-01: migration creates the five blackjack tables', () => {
  for (const t of [
    'BlackjackTable',
    'BlackjackSeat',
    'BlackjackHand',
    'BlackjackHandPlayer',
    'BlackjackAction',
  ]) {
    assert.match(migrationSql, new RegExp(`CREATE TABLE "${t}"`));
  }
});

test('XB-01: enum values match the issue scope', () => {
  assert.match(
    migrationSql,
    /CREATE TYPE "BlackjackTableStatus" AS ENUM \('OPEN', 'PLAYING', 'CLOSED'\)/,
  );
  assert.match(
    migrationSql,
    /CREATE TYPE "BlackjackHandStatus" AS ENUM \('BETTING', 'PLAYING', 'DEALER_PLAY', 'SETTLED', 'CANCELLED'\)/,
  );
  assert.match(
    migrationSql,
    /CREATE TYPE "BlackjackActionType" AS ENUM \('BET', 'HIT', 'STAND', 'DEAL', 'SETTLE'\)/,
  );
  assert.match(
    migrationSql,
    /CREATE TYPE "BlackjackPlayerStatus" AS ENUM \('BETTING', 'PLAYING', 'STAND', 'BUST', 'BLACKJACK', 'FIVE_CARD', 'DONE'\)/,
  );
});

test('XB-01: duplicate seat per table is rejected by the DB', () => {
  assert.match(
    migrationSql,
    /CREATE UNIQUE INDEX "BlackjackSeat_tableId_seatNumber_key" ON "BlackjackSeat"\("tableId", "seatNumber"\)/,
  );
});

test('XB-01: one seat per user per table', () => {
  assert.match(
    migrationSql,
    /CREATE UNIQUE INDEX "BlackjackSeat_tableId_userId_key" ON "BlackjackSeat"\("tableId", "userId"\)/,
  );
});

test('XB-01: negative chip balance is rejected by a CHECK constraint', () => {
  assert.match(
    migrationSql,
    /ALTER TABLE "BlackjackSeat" ADD CONSTRAINT "BlackjackSeat_chipBalance_non_negative" CHECK \("chipBalance" >= 0\)/,
  );
});

test('XB-01: hand number unique per table, action sequence unique per hand', () => {
  assert.match(
    migrationSql,
    /CREATE UNIQUE INDEX "BlackjackHand_tableId_handNumber_key" ON "BlackjackHand"\("tableId", "handNumber"\)/,
  );
  assert.match(
    migrationSql,
    /CREATE UNIQUE INDEX "BlackjackAction_handId_sequence_key" ON "BlackjackAction"\("handId", "sequence"\)/,
  );
});

test('XB-01: foreign keys link tables, seats, hands, players and actions', () => {
  assert.match(
    migrationSql,
    /FOREIGN KEY \("createdById"\) REFERENCES "User"\("id"\)/,
  );
  assert.match(
    migrationSql,
    /FOREIGN KEY \("tableId"\) REFERENCES "BlackjackTable"\("id"\)/,
  );
  assert.match(
    migrationSql,
    /FOREIGN KEY \("handId"\) REFERENCES "BlackjackHand"\("id"\)/,
  );
  assert.match(
    migrationSql,
    /FOREIGN KEY \("dealerUserId"\) REFERENCES "User"\("id"\)/,
  );
});

test('XB-01: schema.prisma keeps the five models and documents the CHECK', () => {
  for (const token of [
    'model BlackjackTable {',
    'model BlackjackSeat {',
    'model BlackjackHand {',
    'model BlackjackHandPlayer {',
    'model BlackjackAction {',
    'enum BlackjackTableStatus {',
    'enum BlackjackHandStatus {',
    'enum BlackjackActionType {',
    'enum BlackjackPlayerStatus {',
    'currentDealerSeatNumber',
    'maxPlayers            Int                  @default(6)',
  ]) {
    assert.ok(schema.includes(token), `schema missing: ${token}`);
  }
  assert.match(
    schema,
    /CHECK `chipBalance >= 0` on BlackjackSeat/,
  );
});
