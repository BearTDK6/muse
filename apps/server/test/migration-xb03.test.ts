import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const prismaDir = join(here, '..', 'prisma');
const migrationDir = join(prismaDir, 'migrations', '20261207220500_xb03_blackjack_wallet');
const migrationSql = readFileSync(join(migrationDir, 'migration.sql'), 'utf8');
const schema = readFileSync(join(prismaDir, 'schema.prisma'), 'utf8');

// XB-03 acceptance (static half — the live half runs against a real
// Postgres: `prisma migrate deploy` on a fresh DB + buy-in/leave/bet
// through the real server; see docs/task-breakdown.md XB-03): the
// migration adds the shared chip wallet to User with a non-negative
// CHECK, and the schema documents it.

test('XB-03: migration adds the chip wallet to User with a 10,000 default', () => {
  assert.match(
    migrationSql,
    /ALTER TABLE "User" ADD COLUMN\s+"chipBalance" BIGINT NOT NULL DEFAULT 10000;/,
  );
});

test('XB-03: wallet can never go negative (CHECK constraint)', () => {
  assert.match(
    migrationSql,
    /ALTER TABLE "User" ADD CONSTRAINT "User_chipBalance_non_negative" CHECK \("chipBalance" >= 0\);/,
  );
});

test('XB-03: schema.prisma keeps the wallet field and documents the CHECK', () => {
  assert.match(schema, /chipBalance\s+BigInt\s+@default\(10000\)/);
  assert.match(schema, /CHECK `chipBalance >= 0` trong migration 20261207220500/);
});
