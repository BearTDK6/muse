import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const prismaDir = join(here, '..', 'prisma');
const migrationDir = join(prismaDir, 'migrations', '20261205123100_trn05_blind_clock');
const migrationSql = readFileSync(join(migrationDir, 'migration.sql'), 'utf8');
const schema = readFileSync(join(prismaDir, 'schema.prisma'), 'utf8');

// TRN-05 acceptance (static half — the live half runs against a real
// Postgres: `prisma migrate deploy` + begin/pause/resume/cancel on a
// live tournament; see docs/task-breakdown.md TRN-05): the migration
// must add the blind-clock columns to Tournament and nothing else.

test('TRN-05: migration adds the blind-clock columns to Tournament', () => {
  assert.match(
    migrationSql,
    /ALTER TABLE "Tournament" ADD COLUMN\s+"blindClockStartedAt" TIMESTAMP\(3\);/,
  );
  assert.match(migrationSql, /ALTER TABLE "Tournament" ADD COLUMN\s+"pausedAt" TIMESTAMP\(3\);/);
  assert.match(
    migrationSql,
    /ALTER TABLE "Tournament" ADD COLUMN\s+"pausedDurationMs" INTEGER NOT NULL DEFAULT 0;/,
  );
});

test('TRN-05: migration touches no other table', () => {
  assert.ok(!migrationSql.includes('CREATE TABLE'), 'no new tables in this migration');
  assert.equal(
    migrationSql.split('ALTER TABLE').length - 1,
    3,
    'exactly three ALTER TABLE statements',
  );
});

test('TRN-05: schema.prisma keeps the blind-clock fields on Tournament', () => {
  assert.ok(schema.includes('model Tournament {'), 'schema.prisma is missing Tournament');
  assert.ok(
    schema.includes('blindClockStartedAt DateTime?'),
    'schema.prisma is missing blindClockStartedAt on Tournament',
  );
  assert.ok(schema.includes('pausedAt            DateTime?'), 'schema.prisma is missing pausedAt');
  assert.ok(
    schema.includes('pausedDurationMs    Int'),
    'schema.prisma is missing pausedDurationMs on Tournament',
  );
});
