import assert from 'node:assert/strict';
import test from 'node:test';
import { InMemoryAuditLogStore } from '../src/audit.ts';
import { parseAllowedEmails } from '../src/auth.ts';
import { InMemoryRegistrationStore } from '../src/registrations.ts';
import { createAppServer } from '../src/server.ts';
import { InMemoryTableStore } from '../src/tables.ts';
import { InMemoryTournamentStore } from '../src/tournaments.ts';
import { InMemoryUserStore } from '../src/users.ts';

// TRN-04 acceptance (HTTP half — the live half runs against a real
// Postgres + the real server; see docs/task-breakdown.md TRN-04):
// starting with 20 registered players creates 4 tables of 5;
// registration closes at start.

const SECRET = 'trn-04-test-secret';
const PLAYER_COUNT = 20;

async function startTestServer() {
  const users = new InMemoryUserStore();
  const audit = new InMemoryAuditLogStore();
  const tournaments = new InMemoryTournamentStore();
  const registrations = new InMemoryRegistrationStore();
  const tables = new InMemoryTableStore();
  const playerEmails = Array.from({ length: PLAYER_COUNT }, (_, i) => `user${i + 1}@company.com`);
  const server = createAppServer({
    auth: {
      jwtSecret: SECRET,
      jwtExpiresInSeconds: 3600,
      allowedEmails: parseAllowedEmails(['admin@company.com', ...playerEmails].join(',')),
    },
    users,
    audit,
    tournaments,
    registrations,
    tables,
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  if (typeof address !== 'object' || !address) throw new Error('server did not bind');
  const base = `http://127.0.0.1:${address.port}`;
  // Seed the admin directly in the store: first login always creates a
  // PLAYER, and there is no bootstrap-admin endpoint yet.
  await users.create({ email: 'admin@company.com', fullName: 'Admin', role: 'ADMIN' });
  return { server, users, audit, tournaments, registrations, tables, base, playerEmails };
}

async function loginOk(base: string, email: string) {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, email);
  const body = (await res.json()) as { token: string; user: Record<string, unknown> };
  return body;
}

type TournamentBody = Record<string, unknown> & { id: string; status: string; maxPlayers: number };
type SeatBody = Record<string, unknown> & {
  userId: string;
  seatNumber: number;
  chipBalance: number;
  isActive: boolean;
  dealerButton: boolean;
  user: Record<string, unknown> | null;
};
type TableBody = Record<string, unknown> & {
  id: string;
  tableNumber: number;
  status: string;
  dealerSeatNumber: number | null;
  seats: SeatBody[];
};
type StartBody = Record<string, unknown> & { tournament: TournamentBody; tables: TableBody[] };

async function createOk(base: string, token: string, body: Record<string, unknown>) {
  const res = await fetch(`${base}/api/tournaments`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, 201, JSON.stringify(body));
  return (await res.json()) as TournamentBody;
}

async function registerOk(base: string, token: string, tournamentId: string) {
  const res = await fetch(`${base}/api/tournaments/${tournamentId}/register`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(res.status, 201);
  return (await res.json()) as Record<string, unknown> & { userId: string };
}

async function startTournament(base: string, token: string, tournamentId: string) {
  return fetch(`${base}/api/admin/tournaments/${tournamentId}/start`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
  });
}

async function tablesOk(base: string, token: string, tournamentId: string) {
  const res = await fetch(`${base}/api/tournaments/${tournamentId}/tables`, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(res.status, 200);
  return (await res.json()) as { tables: TableBody[]; total: number };
}

test('TRN-04: starting with 20 registered players creates 4 tables of 5', async () => {
  const { server, base, audit, tables, playerEmails } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const tournament = await createOk(base, admin.token, { name: 'Weekly' });

    const playerIds: string[] = [];
    for (const email of playerEmails) {
      const player = await loginOk(base, email);
      const reg = await registerOk(base, player.token, tournament.id);
      playerIds.push(reg.userId);
    }

    const res = await startTournament(base, admin.token, tournament.id);
    assert.equal(res.status, 200);
    const body = (await res.json()) as StartBody;
    assert.equal(body.tournament.id, tournament.id);
    assert.equal(body.tournament.status, 'STARTING');

    assert.equal(body.tables.length, 4, '20 players → 4 tables');
    assert.deepEqual(
      body.tables.map((t) => t.tableNumber),
      [1, 2, 3, 4],
    );
    const seated = new Set<string>();
    for (const table of body.tables) {
      assert.equal(table.status, 'WAITING');
      assert.equal(table.seats.length, 5, `table ${table.tableNumber} has 5 seats`);
      assert.deepEqual(
        table.seats.map((s) => s.seatNumber),
        [1, 2, 3, 4, 5],
      );
      assert.equal(
        table.seats.filter((s) => s.dealerButton).length,
        1,
        `table ${table.tableNumber} has exactly one dealer button`,
      );
      const dealer = table.seats.find((s) => s.dealerButton)!;
      assert.equal(table.dealerSeatNumber, dealer.seatNumber);
      for (const seat of table.seats) {
        assert.equal(seat.chipBalance, 10000, 'every seat starts with startingChips');
        assert.equal(seat.isActive, true);
        assert.equal(seat.user?.['id'], seat.userId, 'seat carries the public profile');
        assert.ok(!seated.has(seat.userId), 'no player is seated twice');
        seated.add(seat.userId);
      }
    }
    assert.equal(seated.size, 20);
    for (const id of playerIds) assert.ok(seated.has(id), 'every registered player is seated');

    // The same tables are visible through GET /tables.
    const listed = await tablesOk(base, admin.token, tournament.id);
    assert.equal(listed.total, 4);
    assert.equal((await tables.listByTournament(tournament.id)).length, 4);

    // The start is written to the audit log.
    const entries = await audit.list(10);
    const startEntry = entries.find((e) => e.action === 'tournament.start');
    assert.ok(startEntry, 'tournament.start audit row exists');
    assert.equal(startEntry.entity, 'Tournament');
    assert.equal(startEntry.entityId, tournament.id);
    assert.equal(startEntry.detail?.['previousStatus'], 'DRAFT');
    assert.equal(startEntry.detail?.['newStatus'], 'STARTING');
    assert.equal(startEntry.detail?.['playerCount'], 20);
    assert.equal(startEntry.detail?.['tableCount'], 4);
  } finally {
    server.close();
  }
});

test('TRN-04: unbalanced counts split into tables differing by at most 1', async () => {
  const { server, base, playerEmails } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const tournament = await createOk(base, admin.token, { name: 'Seven' });
    for (const email of playerEmails.slice(0, 7)) {
      const player = await loginOk(base, email);
      await registerOk(base, player.token, tournament.id);
    }
    const res = await startTournament(base, admin.token, tournament.id);
    assert.equal(res.status, 200);
    const body = (await res.json()) as StartBody;
    assert.equal(body.tables.length, 2, '7 players → 2 tables');
    assert.deepEqual(
      body.tables.map((t) => t.seats.length),
      [4, 3],
    );
  } finally {
    server.close();
  }
});

test('TRN-04: starting needs at least 2 registered players', async () => {
  const { server, base, tournaments, tables, playerEmails } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const empty = await createOk(base, admin.token, { name: 'Empty' });
    const deniedEmpty = await startTournament(base, admin.token, empty.id);
    assert.equal(deniedEmpty.status, 409);
    assert.equal(((await deniedEmpty.json()) as { error: string }).error, 'not_enough_players');
    assert.equal((await tournaments.findById(empty.id))?.status, 'DRAFT');
    assert.equal((await tables.listByTournament(empty.id)).length, 0, 'no tables created');

    const solo = await createOk(base, admin.token, { name: 'Solo' });
    const alice = await loginOk(base, playerEmails[0]!);
    await registerOk(base, alice.token, solo.id);
    const deniedSolo = await startTournament(base, admin.token, solo.id);
    assert.equal(deniedSolo.status, 409);
    assert.equal(((await deniedSolo.json()) as { error: string }).error, 'not_enough_players');
    assert.equal((await tables.listByTournament(solo.id)).length, 0);
  } finally {
    server.close();
  }
});

test('TRN-04: starting twice is a conflict; start works from CHECK_IN', async () => {
  const { server, base, tournaments, playerEmails } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const alice = await loginOk(base, playerEmails[0]!);
    const bob = await loginOk(base, playerEmails[1]!);
    const tournament = await createOk(base, admin.token, { name: 'Weekly' });
    await registerOk(base, alice.token, tournament.id);
    await registerOk(base, bob.token, tournament.id);

    await tournaments.updateStatus(tournament.id, 'CHECK_IN');
    const res = await startTournament(base, admin.token, tournament.id);
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as StartBody).tournament.status, 'STARTING');

    const second = await startTournament(base, admin.token, tournament.id);
    assert.equal(second.status, 409);
    assert.equal(((await second.json()) as { error: string }).error, 'tournament_not_startable');
    const listed = await tablesOk(base, admin.token, tournament.id);
    assert.equal(listed.total, 1, 'the second start created no extra table');

    // A completed/cancelled tournament cannot be started either.
    await tournaments.updateStatus(tournament.id, 'COMPLETED');
    const late = await startTournament(base, admin.token, tournament.id);
    assert.equal(late.status, 409);
    assert.equal(((await late.json()) as { error: string }).error, 'tournament_not_startable');
  } finally {
    server.close();
  }
});

test('TRN-04: registration and check-in lock at start', async () => {
  const { server, base, playerEmails } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const alice = await loginOk(base, playerEmails[0]!);
    const bob = await loginOk(base, playerEmails[1]!);
    const carol = await loginOk(base, playerEmails[2]!);
    const tournament = await createOk(base, admin.token, { name: 'Weekly' });
    await registerOk(base, alice.token, tournament.id);
    await registerOk(base, bob.token, tournament.id);

    assert.equal((await startTournament(base, admin.token, tournament.id)).status, 200);

    const lateRegister = await fetch(`${base}/api/tournaments/${tournament.id}/register`, {
      method: 'POST',
      headers: { authorization: `Bearer ${carol.token}` },
    });
    assert.equal(lateRegister.status, 409);
    assert.equal(((await lateRegister.json()) as { error: string }).error, 'registration_closed');

    const lateCheckin = await fetch(`${base}/api/tournaments/${tournament.id}/checkin`, {
      method: 'POST',
      headers: { authorization: `Bearer ${alice.token}` },
    });
    assert.equal(lateCheckin.status, 409);
    assert.equal(((await lateCheckin.json()) as { error: string }).error, 'checkin_closed');

    const lateCancel = await fetch(`${base}/api/tournaments/${tournament.id}/register`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${alice.token}` },
    });
    assert.equal(lateCancel.status, 409);
    assert.equal(((await lateCancel.json()) as { error: string }).error, 'registration_closed');
  } finally {
    server.close();
  }
});

test('TRN-04: only an admin can start; unknown tournament and anonymous callers', async () => {
  const { server, base, playerEmails } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const alice = await loginOk(base, playerEmails[0]!);
    const bob = await loginOk(base, playerEmails[1]!);
    const tournament = await createOk(base, admin.token, { name: 'Weekly' });
    await registerOk(base, alice.token, tournament.id);
    await registerOk(base, bob.token, tournament.id);

    const asPlayer = await startTournament(base, alice.token, tournament.id);
    assert.equal(asPlayer.status, 403);
    assert.equal(((await asPlayer.json()) as { error: string }).error, 'forbidden');

    const anon = await fetch(`${base}/api/admin/tournaments/${tournament.id}/start`, {
      method: 'POST',
    });
    assert.equal(anon.status, 401);

    const missing = await startTournament(base, admin.token, 'no-such-id');
    assert.equal(missing.status, 404);

    // GET /tables before start is empty; unknown/anonymous → 404/401.
    const before = await tablesOk(base, alice.token, tournament.id);
    assert.deepEqual(before, { tables: [], total: 0 });
    const missingTables = await fetch(`${base}/api/tournaments/no-such-id/tables`, {
      headers: { authorization: `Bearer ${alice.token}` },
    });
    assert.equal(missingTables.status, 404);
    const anonTables = await fetch(`${base}/api/tournaments/${tournament.id}/tables`);
    assert.equal(anonTables.status, 401);
  } finally {
    server.close();
  }
});
