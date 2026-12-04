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
  '20261204235000_db01_users_tournaments_registrations',
);
const migrationSql = readFileSync(join(migrationDir, 'migration.sql'), 'utf8');
const schema = readFileSync(join(prismaDir, 'schema.prisma'), 'utf8');
const lock = readFileSync(join(prismaDir, 'migrations', 'migration_lock.toml'), 'utf8');

// DB-01 acceptance (static half — the live half runs against a real
// Postgres: `prisma migrate deploy` + duplicate insert rejection; see
// docs/task-breakdown.md DB-01): the migration must create exactly the
// DB-01 scope (users, tournaments, registrations + their enums) and the
// uniqueness constraints the DB has to enforce.

test('DB-01: migration creates the four enums', () => {
  for (const e of ['Role', 'UserStatus', 'TournamentStatus', 'RegistrationStatus']) {
    assert.match(migrationSql, new RegExp(`CREATE TYPE "${e}" AS ENUM`));
  }
});

test('DB-01: migration creates users, tournaments, registrations tables', () => {
  for (const t of ['User', 'Tournament', 'TournamentRegistration']) {
    assert.match(migrationSql, new RegExp(`CREATE TABLE "${t}"`));
  }
});

test('DB-01: unique email is enforced by the DB', () => {
  assert.match(migrationSql, /CREATE UNIQUE INDEX "User_email_key" ON "User"\("email"\)/);
});

test('DB-01: unique (tournament_id, user_id) registration is enforced by the DB', () => {
  assert.match(
    migrationSql,
    /CREATE UNIQUE INDEX "TournamentRegistration_tournamentId_userId_key" ON "TournamentRegistration"\("tournamentId", "userId"\)/,
  );
});

test('DB-01: foreign keys link tournaments and registrations', () => {
  assert.match(migrationSql, /FOREIGN KEY \("createdById"\) REFERENCES "User"\("id"\)/);
  assert.match(migrationSql, /FOREIGN KEY \("tournamentId"\) REFERENCES "Tournament"\("id"\)/);
  assert.match(migrationSql, /FOREIGN KEY \("userId"\) REFERENCES "User"\("id"\)/);
});

test('DB-01: migration lock targets postgresql', () => {
  assert.match(lock, /provider = "postgresql"/);
});

test('DB-01: schema.prisma keeps the three models and their enums', () => {
  for (const token of [
    'model User {',
    'model Tournament {',
    'model TournamentRegistration {',
    'enum Role {',
    'enum UserStatus {',
    'enum TournamentStatus {',
    'enum RegistrationStatus {',
    'email        String    @unique',
    '@@unique([tournamentId, userId])',
  ]) {
    assert.ok(schema.includes(token), `schema.prisma is missing: ${token}`);
  }
});
