import assert from 'node:assert/strict';
import test from 'node:test';
import { InMemoryAuditLogStore } from '../src/audit.ts';
import { parseAllowedEmails } from '../src/auth.ts';
import { InMemoryGameStateStore } from '../src/game-state.ts';
import { InMemoryIdempotencyStore } from '../src/idempotency.ts';
import { InMemoryRegistrationStore } from '../src/registrations.ts';
import {
  aggregateLeaderboard,
  InMemoryTournamentResultStore,
  isMonthKey,
  monthKeyOf,
  tournamentLeaderboard,
  type LeaderboardProfile,
  type TournamentResultRecord,
  type TournamentResultStore,
  type TournamentStanding,
} from '../src/results.ts';
import { createAppServer } from '../src/server.ts';
import { InMemoryTableStore } from '../src/tables.ts';
import { InMemoryTournamentStore } from '../src/tournaments.ts';
import { InMemoryUserStore } from '../src/users.ts';

// LB-02 acceptance (PRD §5.3 Screen 5, docs/api-contract.md §1):
// - the global board aggregates points across tournaments (all-time),
//   with a monthly variant (`?month=YYYY-MM`) and a department filter;
// - the tournament board shows one tournament's final standings;
// - filters change the list; an invalid month is rejected; everything
//   needs a valid Bearer <redacted>

const SECRET = 'lb-02-test-secret';
const EMAILS = 'admin@company.com,alice@company.com,bob@company.com,carol@company.com';

interface LoginBody {
  token: string;
  user: Record<string, unknown> & { id: string };
}

async function startTestServer(results?: TournamentResultStore) {
  const users = new InMemoryUserStore();
  const audit = new InMemoryAuditLogStore();
  const tournaments = new InMemoryTournamentStore();
  const registrations = new InMemoryRegistrationStore();
  const tables = new InMemoryTableStore();
  const gameStates = new InMemoryGameStateStore();
  const idempotency = new InMemoryIdempotencyStore();
  const resultStore = results ?? new InMemoryTournamentResultStore();
  const server = createAppServer({
    auth: {
      jwtSecret: SECRET,
      jwtExpiresInSeconds: 3600,
      allowedEmails: parseAllowedEmails(EMAILS),
    },
    users,
    audit,
    tournaments,
    registrations,
    tables,
    gameStates,
    idempotency,
    results: resultStore,
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  if (typeof address !== 'object' || !address) throw new Error('server did not bind');
  const base = `http://127.0.0.1:${address.port}`;
  const admin = await users.create({ email: 'admin@company.com', fullName: 'Admin', role: 'ADMIN' });
  const alice = await users.create({ email: 'alice@company.com', fullName: 'Alice' });
  const bob = await users.create({ email: 'bob@company.com', fullName: 'Bob' });
  const carol = await users.create({ email: 'carol@company.com', fullName: 'Carol' });
  await users.updateProfile(alice.id, { nickname: 'ali', department: 'Engineering' });
  await users.updateProfile(bob.id, { department: 'Engineering' });
  await users.updateProfile(carol.id, { department: 'Design' });
  return { server, users, tournaments, results: resultStore, base, admin, alice, bob, carol };
}

async function loginOk(base: string, email: string): Promise<LoginBody> {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, email);
  return (await res.json()) as LoginBody;
}

async function getOk(base: string, token: string, path: string) {
  const res = await fetch(`${base}${path}`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(res.status, 200, `${path} -> ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

function profile(userId: string, department: string | null): LeaderboardProfile {
  return { userId, fullName: userId, nickname: null, avatarUrl: null, department };
}

function row(
  overrides: Partial<TournamentResultRecord> & { userId: string },
): TournamentResultRecord {
  return {
    id: `row-${overrides.tournamentId}-${overrides.userId}`,
    tournamentId: 't1',
    finalRank: 1,
    finalChips: 600,
    pointsEarned: 100,
    createdAt: new Date('2026-12-03T10:00:00.000Z'),
    ...overrides,
  };
}

test('LB-02: aggregateLeaderboard sums points across tournaments, orders deterministically', () => {
  const profiles = new Map([
    ['alice', profile('alice', 'Engineering')],
    ['bob', profile('bob', 'Engineering')],
    ['carol', profile('carol', 'Design')],
  ]);
  const entries = aggregateLeaderboard(
    [
      row({ tournamentId: 't1', userId: 'alice', finalRank: 1, pointsEarned: 100 }),
      row({ tournamentId: 't1', userId: 'bob', finalRank: 2, pointsEarned: 80 }),
      row({ tournamentId: 't1', userId: 'carol', finalRank: 3, pointsEarned: 65 }),
      row({ tournamentId: 't2', userId: 'bob', finalRank: 1, pointsEarned: 100 }),
      row({ tournamentId: 't2', userId: 'alice', finalRank: 2, pointsEarned: 80 }),
      row({ tournamentId: 't2', userId: 'carol', finalRank: 3, pointsEarned: 65 }),
    ],
    profiles,
  );
  // bob 180 (1 win), alice 180 (1 win) — full tie on points/wins/top-3,
  // so user id breaks it: alice first. carol 130, no wins.
  assert.deepEqual(
    entries.map((e) => [e.rank, e.userId, e.totalPoints, e.tournaments, e.wins, e.top3Finishes, e.bestRank]),
    [
      [1, 'alice', 180, 2, 1, 2, 1],
      [2, 'bob', 180, 2, 1, 2, 1],
      [3, 'carol', 130, 2, 0, 2, 3],
    ],
  );
});

test('LB-02: aggregateLeaderboard breaks an equal-points tie by wins', () => {
  const profiles = new Map([
    ['alice', profile('alice', null)],
    ['bob', profile('bob', null)],
  ]);
  const entries = aggregateLeaderboard(
    [
      // Both total 145 points: alice won once (100 + 45), bob never won
      // (80 + 65) but has more top-3 finishes. Wins outrank top-3.
      row({ tournamentId: 't1', userId: 'alice', finalRank: 1, pointsEarned: 100 }),
      row({ tournamentId: 't1', userId: 'bob', finalRank: 2, pointsEarned: 80 }),
      row({ tournamentId: 't2', userId: 'alice', finalRank: 5, pointsEarned: 45 }),
      row({ tournamentId: 't2', userId: 'bob', finalRank: 3, pointsEarned: 65 }),
    ],
    profiles,
  );
  assert.deepEqual(
    entries.map((e) => [e.userId, e.totalPoints, e.wins, e.top3Finishes]),
    [
      ['alice', 145, 1, 1],
      ['bob', 145, 0, 2],
    ],
  );
});

test('LB-02: tournamentLeaderboard ranks by recorded finalRank, displayName uses nickname', () => {
  const profiles = new Map([
    ['alice', { userId: 'alice', fullName: 'Alice', nickname: 'ali', avatarUrl: null, department: 'Engineering' }],
    ['bob', profile('bob', null)],
  ]);
  const entries = tournamentLeaderboard(
    [
      row({ tournamentId: 't1', userId: 'bob', finalRank: 2, pointsEarned: 80 }),
      row({ tournamentId: 't1', userId: 'alice', finalRank: 1, pointsEarned: 100 }),
    ],
    profiles,
  );
  assert.deepEqual(
    entries.map((e) => [e.rank, e.userId, e.displayName, e.totalPoints, e.tournaments, e.wins, e.bestRank]),
    [
      [1, 'alice', 'Alice (ali)', 100, 1, 1, 1],
      [2, 'bob', 'bob', 80, 1, 0, 2],
    ],
  );
});

test('LB-02: results without a profile are skipped, not shown as unknown', () => {
  const entries = aggregateLeaderboard(
    [row({ userId: 'ghost', finalRank: 1, pointsEarned: 100 })],
    new Map(),
  );
  assert.deepEqual(entries, []);
});

test('LB-02: isMonthKey / monthKeyOf accept only real YYYY-MM months', () => {
  assert.equal(isMonthKey('2026-12'), true);
  assert.equal(isMonthKey('2026-01'), true);
  assert.equal(isMonthKey('2026-00'), false);
  assert.equal(isMonthKey('2026-13'), false);
  assert.equal(isMonthKey('2026-1'), false);
  assert.equal(isMonthKey('26-12'), false);
  assert.equal(isMonthKey(''), false);
  assert.equal(monthKeyOf(new Date('2026-12-31T23:59:59.000Z')), '2026-12');
  assert.equal(monthKeyOf(new Date('2027-01-01T00:00:00.000Z')), '2027-01');
});

test('LB-02: GET /api/leaderboard/global aggregates across tournaments', async () => {
  const ctx = await startTestServer();
  try {
    const admin = await loginOk(ctx.base, 'admin@company.com');
    const t1 = await ctx.tournaments.create({
      name: 'December Cup',
      description: null,
      maxPlayers: 20,
      startingChips: 10000,
      smallBlind: 50,
      bigBlind: 100,
      blindInterval: 10,
      startsAt: null,
      createdById: ctx.admin.id,
    });
    const t2 = await ctx.tournaments.create({
      name: 'December Classic',
      description: null,
      maxPlayers: 20,
      startingChips: 10000,
      smallBlind: 50,
      bigBlind: 100,
      blindInterval: 10,
      startsAt: null,
      createdById: ctx.admin.id,
    });
    const standings = (rows: [string, number, number][]): TournamentStanding[] =>
      rows.map(([userId, finalRank, pointsEarned]) => ({ userId, finalRank, finalChips: 0, pointsEarned }));
    await ctx.results.recordResults(
      t1.id,
      standings([
        [ctx.alice.id, 1, 100],
        [ctx.bob.id, 2, 80],
        [ctx.carol.id, 3, 65],
      ]),
    );
    await ctx.results.recordResults(
      t2.id,
      standings([
        [ctx.bob.id, 1, 100],
        [ctx.carol.id, 2, 80],
        [ctx.alice.id, 3, 65],
      ]),
    );
    const body = await getOk(ctx.base, admin.token, '/api/leaderboard/global');
    assert.equal(body.scope, 'all-time');
    assert.equal(body.month, null);
    assert.deepEqual(body.departments, ['Design', 'Engineering']);
    const entries = body.entries as Record<string, unknown>[];
    // bob 180 (1 win), alice 165 (1 win), carol 145 (0 wins).
    assert.deepEqual(
      entries.map((e) => [e.rank, e.displayName, e.totalPoints, e.tournaments, e.wins, e.top3Finishes, e.bestRank]),
      [
        [1, 'Bob', 180, 2, 1, 2, 1],
        [2, 'Alice (ali)', 165, 2, 1, 2, 1],
        [3, 'Carol', 145, 2, 0, 2, 2],
      ],
    );
    assert.deepEqual(
      entries.map((e) => e.department),
      ['Engineering', 'Engineering', 'Design'],
    );

    // Department filter (case-insensitive) changes the list, but the
    // departments offered stay complete.
    const filtered = await getOk(ctx.base, admin.token, '/api/leaderboard/global?department=engineering');
    assert.deepEqual(filtered.departments, ['Design', 'Engineering']);
    assert.deepEqual(
      (filtered.entries as Record<string, unknown>[]).map((e) => e.displayName),
      ['Bob', 'Alice (ali)'],
    );
    const empty = await getOk(ctx.base, admin.token, '/api/leaderboard/global?department=Sales');
    assert.deepEqual(empty.entries, []);
  } finally {
    ctx.server.close();
  }
});

test('LB-02: GET /api/leaderboard/global rejects an invalid month, filters by month', async () => {
  // Fixed rows spanning two months: the in-memory store always stamps
  // `createdAt` with the current time, so the month filter is driven
  // through a store with preset completion dates. The rows are filled
  // in after the server starts, because they need the real user ids —
  // `leaderboardProfiles` only shows results whose user exists.
  const fixedRows: TournamentResultRecord[] = [];
  const fixed: TournamentResultStore = {
    async listByTournament(tournamentId: string) {
      return fixedRows.filter((r) => r.tournamentId === tournamentId);
    },
    async listAllResults() {
      return [...fixedRows];
    },
    async recordResults() {
      throw new Error('fixed store is read-only in this test');
    },
    async getUserPoints() {
      return null;
    },
  };
  const ctx = await startTestServer(fixed);
  try {
    const admin = await loginOk(ctx.base, 'admin@company.com');
    fixedRows.push(
      row({ tournamentId: 'nov', userId: ctx.alice.id, finalRank: 1, pointsEarned: 100, createdAt: new Date('2026-11-15T10:00:00.000Z') }),
      row({ tournamentId: 'nov', userId: ctx.bob.id, finalRank: 2, pointsEarned: 80, createdAt: new Date('2026-11-15T10:00:00.000Z') }),
      row({ tournamentId: 'dec', userId: ctx.bob.id, finalRank: 1, pointsEarned: 100, createdAt: new Date('2026-12-03T10:00:00.000Z') }),
      row({ tournamentId: 'dec', userId: ctx.alice.id, finalRank: 2, pointsEarned: 80, createdAt: new Date('2026-12-03T10:00:00.000Z') }),
    );
    const december = await getOk(ctx.base, admin.token, '/api/leaderboard/global?month=2026-12');
    assert.equal(december.scope, 'monthly');
    assert.equal(december.month, '2026-12');
    assert.deepEqual(
      (december.entries as Record<string, unknown>[]).map((e) => [e.displayName, e.totalPoints]),
      [
        ['Bob', 100],
        ['Alice (ali)', 80],
      ],
    );
    const november = await getOk(ctx.base, admin.token, '/api/leaderboard/global?month=2026-11');
    assert.deepEqual(
      (november.entries as Record<string, unknown>[]).map((e) => [e.displayName, e.totalPoints]),
      [
        ['Alice (ali)', 100],
        ['Bob', 80],
      ],
    );
    const empty = await getOk(ctx.base, admin.token, '/api/leaderboard/global?month=2026-10');
    assert.deepEqual(empty.entries, []);
    for (const bad of ['2026-13', '2026-00', '2026-1', 'december']) {
      const res = await fetch(`${ctx.base}/api/leaderboard/global?month=${bad}`, {
        headers: { authorization: `Bearer ${admin.token}` },
      });
      assert.equal(res.status, 400, bad);
      assert.equal(((await res.json()) as { error: string }).error, 'validation_error');
    }
  } finally {
    ctx.server.close();
  }
});

test('LB-02: GET /api/tournaments/:id/leaderboard shows final standings, or an honest empty state', async () => {
  const ctx = await startTestServer();
  try {
    const admin = await loginOk(ctx.base, 'admin@company.com');
    const t1 = await ctx.tournaments.create({
      name: 'Finished Cup',
      description: null,
      maxPlayers: 20,
      startingChips: 10000,
      smallBlind: 50,
      bigBlind: 100,
      blindInterval: 10,
      startsAt: null,
      createdById: ctx.admin.id,
    });
    const t2 = await ctx.tournaments.create({
      name: 'Running Cup',
      description: null,
      maxPlayers: 20,
      startingChips: 10000,
      smallBlind: 50,
      bigBlind: 100,
      blindInterval: 10,
      startsAt: null,
      createdById: ctx.admin.id,
    });
    // Not completed yet: empty entries, completed false.
    const pending = await getOk(ctx.base, admin.token, `/api/tournaments/${t1.id}/leaderboard`);
    assert.equal(pending.completed, false);
    assert.deepEqual(pending.entries, []);
    assert.equal((pending.tournament as Record<string, unknown>).name, 'Finished Cup');

    await ctx.results.recordResults(t1.id, [
      { userId: ctx.alice.id, finalRank: 1, finalChips: 600, pointsEarned: 100 },
      { userId: ctx.bob.id, finalRank: 2, finalChips: 0, pointsEarned: 80 },
      { userId: ctx.carol.id, finalRank: 3, finalChips: 0, pointsEarned: 65 },
    ]);
    await ctx.tournaments.updateStatus(t1.id, 'COMPLETED');
    const done = await getOk(ctx.base, admin.token, `/api/tournaments/${t1.id}/leaderboard`);
    assert.equal(done.completed, true);
    assert.deepEqual(
      (done.entries as Record<string, unknown>[]).map((e) => [e.rank, e.displayName, e.totalPoints, e.department]),
      [
        [1, 'Alice (ali)', 100, 'Engineering'],
        [2, 'Bob', 80, 'Engineering'],
        [3, 'Carol', 65, 'Design'],
      ],
    );

    // Unknown tournament → 404; the other (running) tournament is untouched.
    const missing = await fetch(`${ctx.base}/api/tournaments/nope/leaderboard`, {
      headers: { authorization: `Bearer ${admin.token}` },
    });
    assert.equal(missing.status, 404);
    assert.equal(((await missing.json()) as { error: string }).error, 'not_found');
    const running = await getOk(ctx.base, admin.token, `/api/tournaments/${t2.id}/leaderboard`);
    assert.equal(running.completed, false);
    assert.deepEqual(running.entries, []);
  } finally {
    ctx.server.close();
  }
});

test('LB-02: leaderboard endpoints require a valid Bearer <redacted>', async () => {
  const ctx = await startTestServer();
  try {
    for (const path of ['/api/leaderboard/global', '/api/tournaments/some-id/leaderboard']) {
      const res = await fetch(`${ctx.base}${path}`);
      assert.equal(res.status, 401, path);
      assert.equal(((await res.json()) as { error: string }).error, 'unauthorized');
    }
  } finally {
    ctx.server.close();
  }
});

test('LB-02: InMemoryTournamentResultStore.listAllResults is oldest-completion first', async () => {
  const store = new InMemoryTournamentResultStore();
  await store.recordResults('t1', [{ userId: 'alice', finalRank: 1, finalChips: 600, pointsEarned: 100 }]);
  await store.recordResults('t2', [{ userId: 'bob', finalRank: 1, finalChips: 600, pointsEarned: 100 }]);
  const all = await store.listAllResults();
  assert.deepEqual(
    all.map((r) => r.tournamentId),
    ['t1', 't2'],
  );
});
