import assert from 'node:assert/strict';
import test from 'node:test';
import { io, type Socket } from 'socket.io-client';
import { InMemoryAuditLogStore } from '../src/audit.ts';
import { parseAllowedEmails } from '../src/auth.ts';
import { InMemoryGameStateStore } from '../src/game-state.ts';
import { InMemoryIdempotencyStore } from '../src/idempotency.ts';
import { InMemoryRegistrationStore } from '../src/registrations.ts';
import { InMemoryTournamentResultStore } from '../src/results.ts';
import { createAppServer } from '../src/server.ts';
import { InMemoryTableStore } from '../src/tables.ts';
import { InMemoryTournamentStore } from '../src/tournaments.ts';
import { InMemoryUserStore } from '../src/users.ts';

// ADMIN-01 acceptance (docs/api-contract.md §1.10):
// - `GET /api/admin/overview` (admin-only) reports employee totals,
//   who is online right now, tournament counts by status, the live
//   tables of tournaments in play (seats + a hand summary with no hole
//   cards), and the latest audit rows;
// - `GET /api/admin/audit-log` (admin-only) is the paginated game log,
//   newest first, with each actor's public profile;
// - `GET /api/admin/tournaments/:id/history` (admin-only) opens one
//   tournament's history: final standings, tables, and its audit rows.

const SECRET = 'admin-01-test-secret';
const EMAILS =
  'admin@company.com,alice@company.com,bob@company.com,carol@company.com,dave@company.com,erin@company.com';

interface LoginBody {
  token: string;
  user: Record<string, unknown> & { id: string };
}

async function startTestServer() {
  const users = new InMemoryUserStore();
  const audit = new InMemoryAuditLogStore();
  const tournaments = new InMemoryTournamentStore();
  const registrations = new InMemoryRegistrationStore();
  const tables = new InMemoryTableStore();
  const gameStates = new InMemoryGameStateStore();
  const idempotency = new InMemoryIdempotencyStore();
  const results = new InMemoryTournamentResultStore();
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
    results,
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  if (typeof address !== 'object' || !address) throw new Error('server did not bind');
  const base = `http://127.0.0.1:${address.port}`;
  const admin = await users.create({ email: 'admin@company.com', fullName: 'Admin', role: 'ADMIN' });
  const alice = await users.create({ email: 'alice@company.com', fullName: 'Alice' });
  const bob = await users.create({ email: 'bob@company.com', fullName: 'Bob' });
  const carol = await users.create({ email: 'carol@company.com', fullName: 'Carol' });
  const dave = await users.create({ email: 'dave@company.com', fullName: 'Dave' });
  const erin = await users.create({ email: 'erin@company.com', fullName: 'Erin' });
  await users.updateStatus(erin.id, 'DISABLED');
  return { server, users, audit, tournaments, registrations, tables, results, base, admin, alice, bob, carol, dave, erin };
}

type Started = Awaited<ReturnType<typeof startTestServer>>;

async function loginOk(base: string, email: string): Promise<LoginBody> {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, email);
  return (await res.json()) as LoginBody;
}

async function getStatus(base: string, path: string, token?: string): Promise<number> {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`${base}${path}`, { headers });
  await res.text();
  return res.status;
}

async function getOk(base: string, token: string, path: string) {
  const res = await fetch(`${base}${path}`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(res.status, 200, `${path} -> ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

async function postOk(base: string, token: string, path: string, body: unknown = {}, expected = 200) {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, expected, `${path} -> ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

async function postStatus(base: string, token: string, path: string, body: unknown = {}): Promise<number> {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  await res.text();
  return res.status;
}

function connect(base: string, token: string): Socket {
  return io(base, { auth: { token }, transports: ['websocket'], reconnection: false });
}

async function awaitConnect(socket: Socket): Promise<void> {
  if (socket.connected) return;
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', (err: Error) => reject(new Error(`connect_error: ${err.message}`)));
  });
}

function emitAck(socket: Socket, event: string, payload: unknown): Promise<Record<string, unknown>> {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no ack for ${event}`)), 5000);
    socket.emit(event, payload, (result: unknown) => {
      clearTimeout(timer);
      resolve(result as Record<string, unknown>);
    });
  });
}

/** Poll until `check` returns true (server-side disconnects land async). */
async function waitFor(check: () => Promise<boolean>, label: string): Promise<void> {
  const deadline = Date.now() + 5000;
  for (;;) {
    if (await check()) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** A 3-player tournament in play (STARTING → IN_PROGRESS), one table. */
async function startLiveTournament(ctx: Started, adminToken: string, tokens: string[]) {
  const created = await postOk(ctx.base, adminToken, '/api/tournaments', {
    name: 'Live Tables',
    maxPlayers: 3,
    startingChips: 10000,
    smallBlind: 50,
    bigBlind: 100,
  }, 201);
  const tournamentId = created.id as string;
  for (const token of tokens) {
    assert.equal(await postStatus(ctx.base, token, `/api/tournaments/${tournamentId}/register`), 201);
  }
  await postOk(ctx.base, adminToken, `/api/admin/tournaments/${tournamentId}/start`);
  await postOk(ctx.base, adminToken, `/api/admin/tournaments/${tournamentId}/begin`);
  const list = await getOk(ctx.base, adminToken, `/api/tournaments/${tournamentId}/tables`);
  assert.equal((list.tables as unknown[]).length, 1);
  return { tournamentId, tableId: (list.tables as { id: string }[])[0]!.id };
}

test('ADMIN-01: overview requires an admin (401 anonymous, 403 player)', async (t) => {
  const ctx = await startTestServer();
  t.after(() => ctx.server.close());
  const admin = await loginOk(ctx.base, 'admin@company.com');
  const alice = await loginOk(ctx.base, 'alice@company.com');
  assert.equal(await getStatus(ctx.base, '/api/admin/overview'), 401);
  assert.equal(await getStatus(ctx.base, '/api/admin/overview', 'junk-token'), 401);
  assert.equal(await getStatus(ctx.base, '/api/admin/overview', alice.token), 403);
  const body = await getOk(ctx.base, admin.token, '/api/admin/overview');
  assert.equal(typeof body.employees, 'object');
  assert.equal(typeof body.online, 'object');
  assert.equal(typeof body.tournaments, 'object');
  assert.ok(Array.isArray(body.liveTables));
  assert.ok(Array.isArray(body.recentAudit));
});

test('ADMIN-01: overview totals count employees, tournaments and audit rows', async (t) => {
  const ctx = await startTestServer();
  t.after(() => ctx.server.close());
  const admin = await loginOk(ctx.base, 'admin@company.com');
  // One audit row exists already: erin was disabled at setup via the
  // store directly, so write one through the HTTP admin action instead.
  const dave = await loginOk(ctx.base, 'dave@company.com');
  const disableRes = await fetch(`${ctx.base}/api/admin/users/${dave.user.id}/status`, {
    method: 'PATCH',
    headers: { authorization: `Bearer ${admin.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ status: 'DISABLED' }),
  });
  assert.equal(disableRes.status, 200);
  const overview = await getOk(ctx.base, admin.token, '/api/admin/overview');
  assert.deepEqual(overview.employees, { total: 6, active: 4, disabled: 2 });
  assert.deepEqual(overview.online, { count: 0, users: [] });
  assert.deepEqual(overview.tournaments, { total: 0, active: 0, completed: 0, byStatus: {} });
  assert.deepEqual(overview.recentTournaments, []);
  assert.deepEqual(overview.liveTables, []);
  assert.equal((overview.recentAudit as unknown[]).length, 1);
  const row = (overview.recentAudit as Record<string, unknown>[])[0]!;
  assert.equal(row.action, 'user.disable');
  assert.equal(row.entity, 'User');
  assert.equal(row.entityId, dave.user.id);
  assert.equal((row.actor as Record<string, unknown>).id, ctx.admin.id);
  assert.equal(typeof row.createdAt, 'string');

  // A DRAFT tournament shows up in the totals but has no live table.
  const created = await postOk(ctx.base, admin.token, '/api/tournaments', { name: 'Draft One' }, 201);
  const overview2 = await getOk(ctx.base, admin.token, '/api/admin/overview');
  assert.deepEqual(overview2.tournaments, {
    total: 1,
    active: 0,
    completed: 0,
    byStatus: { DRAFT: 1 },
  });
  assert.equal((overview2.recentTournaments as { id: string }[])[0]!.id, created.id);
  assert.deepEqual(overview2.liveTables, []);
});

test('ADMIN-01: overview online counts distinct connected users', async (t) => {
  const ctx = await startTestServer();
  t.after(() => ctx.server.close());
  const admin = await loginOk(ctx.base, 'admin@company.com');
  const alice = await loginOk(ctx.base, 'alice@company.com');
  const bob = await loginOk(ctx.base, 'bob@company.com');
  const aliceSocket1 = connect(ctx.base, alice.token);
  const aliceSocket2 = connect(ctx.base, alice.token);
  const bobSocket = connect(ctx.base, bob.token);
  t.after(() => {
    aliceSocket1.close();
    aliceSocket2.close();
    bobSocket.close();
  });
  await Promise.all([awaitConnect(aliceSocket1), awaitConnect(aliceSocket2), awaitConnect(bobSocket)]);
  await waitFor(async () => {
    const body = await getOk(ctx.base, admin.token, '/api/admin/overview');
    return (body.online as { count: number }).count === 2;
  }, 'online count to reach 2');
  const overview = await getOk(ctx.base, admin.token, '/api/admin/overview');
  // Two sockets for alice count as one online user; bob is the second.
  assert.equal((overview.online as { count: number }).count, 2);
  assert.deepEqual(
    ((overview.online as { users: { id: string }[] }).users).map((u) => u.id).sort(),
    [ctx.alice.id, ctx.bob.id].sort(),
  );
  aliceSocket1.close();
  aliceSocket2.close();
  await waitFor(async () => {
    const body = await getOk(ctx.base, admin.token, '/api/admin/overview');
    return (body.online as { count: number }).count === 1;
  }, 'online count to drop to 1 after alice disconnects');
  const after = await getOk(ctx.base, admin.token, '/api/admin/overview');
  assert.deepEqual(
    ((after.online as { users: { id: string }[] }).users).map((u) => u.id),
    [ctx.bob.id],
  );
});

test('ADMIN-01: overview live tables show seats and a hand summary, never hole cards', async (t) => {
  const ctx = await startTestServer();
  t.after(() => ctx.server.close());
  const admin = await loginOk(ctx.base, 'admin@company.com');
  const alice = await loginOk(ctx.base, 'alice@company.com');
  const bob = await loginOk(ctx.base, 'bob@company.com');
  const carol = await loginOk(ctx.base, 'carol@company.com');
  const { tournamentId, tableId } = await startLiveTournament(ctx, admin.token, [
    alice.token,
    bob.token,
    carol.token,
  ]);
  const before = await getOk(ctx.base, admin.token, '/api/admin/overview');
  assert.equal((before.tournaments as { active: number }).active, 1);
  assert.equal((before.liveTables as unknown[]).length, 1);
  const live = (before.liveTables as Record<string, unknown>[])[0]!;
  assert.equal((live.tournament as { id: string }).id, tournamentId);
  assert.equal((live.table as { id: string }).id, tableId);
  assert.equal(((live.table as { seats: unknown[] }).seats).length, 3);
  assert.equal(live.hand, null);

  // Start a hand as admin: the summary appears, with the pot and the
  // turn — but no hole cards and no deck anywhere in the payload.
  const adminSocket = connect(ctx.base, admin.token);
  t.after(() => adminSocket.close());
  await awaitConnect(adminSocket);
  assert.deepEqual(await emitAck(adminSocket, 'game:join_table', { tableId }), {
    ok: true,
    tableId,
  });
  const started = await emitAck(adminSocket, 'game:start_hand', { tableId });
  assert.equal(started.ok, true);
  const after = await getOk(ctx.base, admin.token, '/api/admin/overview');
  const liveAfter = (after.liveTables as Record<string, unknown>[])[0]!;
  assert.deepEqual(liveAfter.hand, {
    phase: 'pre-flop',
    handNumber: 1,
    pot: 150,
    boardCards: 0,
    playersActive: 3,
    playersAllIn: 0,
    toActPlayerId: (liveAfter.hand as { toActPlayerId: string }).toActPlayerId,
  });
  assert.equal(typeof (liveAfter.hand as { toActPlayerId: string }).toActPlayerId, 'string');
  assert.equal(JSON.stringify(after).includes('holeCards'), false);
  assert.equal(JSON.stringify(after).includes('"deck"'), false);

  // QA ADMIN-01 regression: the finished hand stays in the game state
  // store until the next hand is dealt (the table UI needs it for the
  // results banner), but the overview must report `hand: null` between
  // hands — a stale `hand-completed` summary is not a live hand.
  const playerSockets = new Map<string, Socket>();
  for (const [token, id] of [
    [alice.token, ctx.alice.id],
    [bob.token, ctx.bob.id],
    [carol.token, ctx.carol.id],
  ] as const) {
    const socket = connect(ctx.base, token);
    t.after(() => socket.close());
    await awaitConnect(socket);
    assert.deepEqual(await emitAck(socket, 'game:join_table', { tableId }), {
      ok: true,
      tableId,
    });
    playerSockets.set(id, socket);
  }
  let foldKey = 0;
  for (let i = 0; i < 10; i++) {
    const current = await getOk(ctx.base, admin.token, '/api/admin/overview');
    const liveCurrent = (current.liveTables as Record<string, unknown>[])[0]!;
    if (liveCurrent.hand === null) break;
    const toAct = (liveCurrent.hand as { toActPlayerId: string | null }).toActPlayerId;
    if (toAct === null) break;
    const ack = await emitAck(playerSockets.get(toAct)!, 'game:action', {
      tableId,
      action: 'fold',
      idempotencyKey: `qa-admin01-fold-${foldKey++}`,
    });
    assert.equal(ack.ok, true, JSON.stringify(ack));
  }
  const finished = await getOk(ctx.base, admin.token, '/api/admin/overview');
  assert.equal((finished.liveTables as Record<string, unknown>[])[0]!.hand, null);
  assert.equal(JSON.stringify(finished).includes('holeCards'), false);
  assert.equal(JSON.stringify(finished).includes('"deck"'), false);
});

test('ADMIN-01: audit-log requires admin, is newest-first and paginates', async (t) => {
  const ctx = await startTestServer();
  t.after(() => ctx.server.close());
  const admin = await loginOk(ctx.base, 'admin@company.com');
  const alice = await loginOk(ctx.base, 'alice@company.com');
  assert.equal(await getStatus(ctx.base, '/api/admin/audit-log'), 401);
  assert.equal(await getStatus(ctx.base, '/api/admin/audit-log', alice.token), 403);
  await ctx.audit.write({ actorId: ctx.admin.id, action: 'tournament.create', entity: 'Tournament', entityId: 't-1' });
  await ctx.audit.write({ actorId: ctx.alice.id, action: 'user.login', entity: 'User', entityId: ctx.alice.id });
  await ctx.audit.write({ actorId: 'system', action: 'tournament.complete', entity: 'Tournament', entityId: 't-1' });
  const page1 = await getOk(ctx.base, admin.token, '/api/admin/audit-log?limit=2');
  assert.equal(page1.total, 3);
  assert.equal(page1.limit, 2);
  assert.equal(page1.offset, 0);
  assert.deepEqual(
    (page1.entries as { action: string }[]).map((e) => e.action),
    ['tournament.complete', 'user.login'],
  );
  // The system actor has no profile; the admin actor does.
  assert.equal((page1.entries as Record<string, unknown>[])[0]!.actor, null);
  assert.equal(((page1.entries as Record<string, unknown>[])[1]!.actor as { id: string }).id, ctx.alice.id);
  const page2 = await getOk(ctx.base, admin.token, '/api/admin/audit-log?limit=2&offset=2');
  assert.equal(page2.total, 3);
  assert.deepEqual(
    (page2.entries as { action: string }[]).map((e) => e.action),
    ['tournament.create'],
  );
  assert.equal(await getStatus(ctx.base, '/api/admin/audit-log?limit=0', admin.token), 400);
  assert.equal(await getStatus(ctx.base, '/api/admin/audit-log?limit=101', admin.token), 400);
  assert.equal(await getStatus(ctx.base, '/api/admin/audit-log?offset=-1', admin.token), 400);
  assert.equal(await getStatus(ctx.base, '/api/admin/audit-log?limit=abc', admin.token), 400);
});

test('ADMIN-01: history opens a finished tournament, empty while it runs', async (t) => {
  const ctx = await startTestServer();
  t.after(() => ctx.server.close());
  const admin = await loginOk(ctx.base, 'admin@company.com');
  const alice = await loginOk(ctx.base, 'alice@company.com');
  const bob = await loginOk(ctx.base, 'bob@company.com');
  const carol = await loginOk(ctx.base, 'carol@company.com');
  assert.equal(await getStatus(ctx.base, '/api/admin/tournaments/nope/history'), 401);
  assert.equal(await getStatus(ctx.base, '/api/admin/tournaments/nope/history', alice.token), 403);
  assert.equal(await getStatus(ctx.base, '/api/admin/tournaments/nope/history', admin.token), 404);

  const { tournamentId, tableId } = await startLiveTournament(ctx, admin.token, [
    alice.token,
    bob.token,
    carol.token,
  ]);
  const running = await getOk(ctx.base, admin.token, `/api/admin/tournaments/${tournamentId}/history`);
  assert.equal(running.completed, false);
  assert.deepEqual(running.entries, []);
  assert.equal((running.tables as unknown[]).length, 1);
  assert.equal(((running.tables as { id: string }[])[0]!).id, tableId);
  // The start/begin audit rows are about this tournament.
  assert.ok((running.audit as { action: string }[]).some((e) => e.action === 'tournament.start'));
  assert.ok((running.audit as { action: string }[]).some((e) => e.action === 'tournament.begin'));

  // Finish it: record the results, flip the status, and write an audit
  // row about a *different* tournament — history must not include it.
  await ctx.results.recordResults(tournamentId, [
    { userId: ctx.alice.id, finalRank: 1, finalChips: 30000, pointsEarned: 100 },
    { userId: ctx.bob.id, finalRank: 2, finalChips: 0, pointsEarned: 80 },
    { userId: ctx.carol.id, finalRank: 3, finalChips: 0, pointsEarned: 65 },
  ]);
  await ctx.tournaments.updateStatus(tournamentId, 'COMPLETED');
  await ctx.audit.write({
    actorId: 'system',
    action: 'tournament.complete',
    entity: 'Tournament',
    entityId: tournamentId,
  });
  await ctx.audit.write({
    actorId: ctx.admin.id,
    action: 'tournament.create',
    entity: 'Tournament',
    entityId: 'some-other-tournament',
  });
  const done = await getOk(ctx.base, admin.token, `/api/admin/tournaments/${tournamentId}/history`);
  assert.equal(done.completed, true);
  assert.equal((done.tournament as { status: string }).status, 'COMPLETED');
  assert.deepEqual(
    (done.entries as { userId: string; rank: number; totalPoints: number }[]).map((e) => ({
      userId: e.userId,
      rank: e.rank,
      totalPoints: e.totalPoints,
    })),
    [
      { userId: ctx.alice.id, rank: 1, totalPoints: 100 },
      { userId: ctx.bob.id, rank: 2, totalPoints: 80 },
      { userId: ctx.carol.id, rank: 3, totalPoints: 65 },
    ],
  );
  assert.deepEqual(
    (done.audit as { action: string }[]).map((e) => e.action),
    // QA-03 — creating the tournament now writes its own audit row, so
    // the history holds it (oldest) alongside start/begin/complete.
    ['tournament.complete', 'tournament.begin', 'tournament.start', 'tournament.create'],
  );
  assert.equal(
    (done.audit as { entityId: string }[]).every((e) => e.entityId === tournamentId),
    true,
  );
});

test('ADMIN-01: InMemoryAuditLogStore listByEntity filters and count totals', async () => {
  const store = new InMemoryAuditLogStore();
  assert.equal(await store.count(), 0);
  await store.write({ actorId: 'a', action: 'one', entity: 'Tournament', entityId: 't-1' });
  await store.write({ actorId: 'a', action: 'two', entity: 'User', entityId: 'u-1' });
  await store.write({ actorId: 'a', action: 'three', entity: 'Tournament', entityId: 't-1' });
  assert.equal(await store.count(), 3);
  assert.deepEqual(
    (await store.listByEntity('Tournament', 't-1')).map((e) => e.action),
    ['three', 'one'],
  );
  assert.deepEqual(
    (await store.listByEntity('Tournament', 't-1', 1)).map((e) => e.action),
    ['three'],
  );
  assert.deepEqual(await store.listByEntity('Tournament', 't-2'), []);
  assert.deepEqual(
    (await store.list(2, 1)).map((e) => e.action),
    ['two', 'one'],
  );
});
