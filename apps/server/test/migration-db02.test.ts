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
  '20261205001712_db02_tables_seats_hands_actions',
);
const migrationSql = readFileSync(join(migrationDir, 'migration.sql'), 'utf8');
const schema = readFileSync(join(prismaDir, 'schema.prisma'), 'utf8');

// DB-02 acceptance (static half — the live half runs against a real
// Postgres: `prisma migrate deploy` + duplicate-seat / negative-balance
// rejection; see docs/task-breakdown.md DB-02): the migration must create
// exactly the DB-02 scope (tables, seats, hands, game actions + their
// enums) and the constraints the DB has to enforce.

test('DB-02: migration creates the three enums', () => {
  for (const e of ['TableStatus', 'HandStatus', 'ActionType']) {
    assert.match(migrationSql, new RegExp(`CREATE TYPE "${e}" AS ENUM`));
  }
});

test('DB-02: migration creates tables, seats, hands, game actions', () => {
  for (const t of ['PokerTable', 'TableSeat', 'Hand', 'GameAction']) {
    assert.match(migrationSql, new RegExp(`CREATE TABLE "${t}"`));
  }
});

test('DB-02: duplicate seat per table is rejected by the DB', () => {
  assert.match(
    migrationSql,
    /CREATE UNIQUE INDEX "TableSeat_tableId_seatNumber_key" ON "TableSeat"\("tableId", "seatNumber"\)/,
  );
});

test('DB-02: negative chip balance is rejected by a CHECK constraint', () => {
  assert.match(
    migrationSql,
    /ALTER TABLE "TableSeat" ADD CONSTRAINT "TableSeat_chipBalance_non_negative" CHECK \("chipBalance" >= 0\)/,
  );
});

test('DB-02: action sequence is unique per hand', () => {
  assert.match(
    migrationSql,
    /CREATE UNIQUE INDEX "GameAction_handId_sequence_key" ON "GameAction"\("handId", "sequence"\)/,
  );
});

test('DB-02: table number is unique per tournament, hand number unique per table', () => {
  assert.match(
    migrationSql,
    /CREATE UNIQUE INDEX "PokerTable_tournamentId_tableNumber_key" ON "PokerTable"\("tournamentId", "tableNumber"\)/,
  );
  assert.match(
    migrationSql,
    /CREATE UNIQUE INDEX "Hand_tableId_handNumber_key" ON "Hand"\("tableId", "handNumber"\)/,
  );
});

test('DB-02: foreign keys link tables, seats, hands and actions', () => {
  assert.match(migrationSql, /FOREIGN KEY \("tournamentId"\) REFERENCES "Tournament"\("id"\)/);
  assert.match(migrationSql, /FOREIGN KEY \("tableId"\) REFERENCES "PokerTable"\("id"\)/);
  assert.match(migrationSql, /FOREIGN KEY \("userId"\) REFERENCES "User"\("id"\)/);
  assert.match(migrationSql, /FOREIGN KEY \("tableId"\) REFERENCES "PokerTable"\("id"\)/);
  assert.match(migrationSql, /FOREIGN KEY \("handId"\) REFERENCES "Hand"\("id"\)/);
});

test('DB-02: schema.prisma keeps the four models and documents the CHECK', () => {
  for (const token of [
    'model PokerTable {',
    'model TableSeat {',
    'model Hand {',
    'model GameAction {',
    'enum TableStatus {',
    'enum HandStatus {',
    'enum ActionType {',
    '@@unique([tableId, seatNumber])',
    '@@unique([handId, sequence])',
    '@@unique([tournamentId, tableNumber])',
    '@@unique([tableId, handNumber])',
    'CHECK `chipBalance >= 0` on TableSeat',
  ]) {
    assert.ok(schema.includes(token), `schema.prisma is missing: ${token}`);
  }
});
