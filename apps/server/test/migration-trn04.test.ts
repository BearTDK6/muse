import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const prismaDir = join(here, '..', 'prisma');
const migrationDir = join(prismaDir, 'migrations', '20261205121701_trn04_table_dealer_seat');
const migrationSql = readFileSync(join(migrationDir, 'migration.sql'), 'utf8');
const schema = readFileSync(join(prismaDir, 'schema.prisma'), 'utf8');

// TRN-04 acceptance (static half — the live half runs against a real
// Postgres: `prisma migrate deploy` + starting a 20-player tournament;
// see docs/task-breakdown.md TRN-04): the migration must add the dealer
// button column to PokerTable and nothing else.

test('TRN-04: migration adds dealerSeatNumber to PokerTable', () => {
  assert.match(
    migrationSql,
    /ALTER TABLE "PokerTable" ADD COLUMN\s+"dealerSeatNumber" INTEGER;/,
  );
});

test('TRN-04: migration touches no other table', () => {
  assert.ok(!migrationSql.includes('CREATE TABLE'), 'no new tables in this migration');
  assert.equal(
    migrationSql.split('ALTER TABLE').length - 1,
    1,
    'exactly one ALTER TABLE statement',
  );
});

test('TRN-04: schema.prisma keeps the dealer button on PokerTable', () => {
  assert.ok(schema.includes('model PokerTable {'), 'schema.prisma is missing PokerTable');
  assert.ok(
    schema.includes('dealerSeatNumber Int?'),
    'schema.prisma is missing dealerSeatNumber on PokerTable',
  );
});
