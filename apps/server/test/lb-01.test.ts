import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { io, type Socket } from 'socket.io-client';
import { InMemoryAuditLogStore } from '../src/audit.ts';
import { parseAllowedEmails } from '../src/auth.ts';
import { InMemoryGameStateStore } from '../src/game-state.ts';
import { InMemoryIdempotencyStore } from '../src/idempotency.ts';
import { InMemoryRegistrationStore } from '../src/registrations.ts';
import {
  buildTournamentStandings,
  InMemoryTournamentEliminationStore,
  InMemoryTournamentResultStore,
} from '../src/results.ts';
import { createAppServer } from '../src/server.ts';
import { InMemoryTableStore } from '../src/tables.ts';
import { InMemoryTournamentStore } from '../src/tournaments.ts';
import { InMemoryUserStore } from '../src/users.ts';

// LB-01 acceptance (gateway half — the live half runs against the real
// server binary; see docs/task-breakdown.md LB-01):
// - when a hand completes, its result is persisted to the table's
//   seats (chips after the hand; 0-chip players go inactive) and the
//   eliminations are announced with final rank + points;
// - when one player is left standing, the tournament closes
//   (COMPLETED), one result row per player is recorded with the PRD
//   fixed points, the global aggregates move, and the room hears
//   `tournament:completed` + `leaderboard:updated`;
// - re-running completion changes nothing (idempotent): a second
//   `game:start_hand` is rejected with `tournament_completed` and the
//   stored results/points are untouched.

const SECRET = 'lb-01-test-secret';
const EMAILS = 'admin@company.com,alice@company.com,bob@company.com,carol@company.com';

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
  const eliminations = new InMemoryTournamentEliminationStore();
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
    eliminations,
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  if (typeof address !== 'object' || !address) throw new Error('server did not bind');
  const base = `http://127.0.0.1:${address.port}`;
  await users.create({ email: 'admin@company.com', fullName: 'Admin', role: 'ADMIN' });
  return { server, users, audit, tournaments, registrations, tables, gameStates, results, eliminations, base };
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

async function postOk(base: string, token: string, path: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.ok(res.status === 200 || res.status === 201, `${path} -> ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

/**
 * A started 3-player tournament with 200-chip stacks and 50/100
 * blinds — short enough that a check/call-only table plays down to one
 * player within a few hands, so the whole completion path runs.
 */
async function startTable(base: string) {
  const admin = await loginOk(base, 'admin@company.com');
  const alice = await loginOk(base, 'alice@company.com');
  const bob = await loginOk(base, 'bob@company.com');
  const carol = await loginOk(base, 'carol@company.com');
  const created = await fetch(`${base}/api/tournaments`, {
    method: 'POST',
    headers: { authorization: `Bearer ${admin.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'LB-01 Table',
      maxPlayers: 3,
      startingChips: 200,
      smallBlind: 50,
      bigBlind: 100,
    }),
  });
  assert.equal(created.status, 201);
  const tournament = (await created.json()) as { id: string };
  for (const p of [alice, bob, carol]) {
    await postOk(base, p.token, `/api/tournaments/${tournament.id}/register`);
  }
  await postOk(base, admin.token, `/api/admin/tournaments/${tournament.id}/start`);
  const listRes = await fetch(`${base}/api/tournaments/${tournament.id}/tables`, {
    headers: { authorization: `Bearer ${admin.token}` },
  });
  assert.equal(listRes.status, 200);
  const tables = (await listRes.json()) as { tables: { id: string }[] };
  assert.equal(tables.tables.length, 1);
  return { admin, alice, bob, carol, tournamentId: tournament.id, tableId: tables.tables[0]!.id };
}

function connect(base: string, token: string): Socket {
  return io(base, { auth: { token }, transports: ['websocket'], reconnection: false });
}

function emitAck(socket: Socket, event: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no ack for ${event}`)), 5000);
    socket.emit(event, payload, (res: unknown) => {
      clearTimeout(timer);
      resolve(res as Record<string, unknown>);
    });
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('LB-01: buildTournamentStandings ranks by elimination order and PRD points', () => {
  const standings = buildTournamentStandings({
    playerIds: ['alice', 'bob', 'carol'],
    eliminations: [
      { userId: 'bob', tournamentId: 't', tableId: 't1', handNumber: 1, chipsAtHandStart: 200, eliminatedAt: new Date() },
      { userId: 'carol', tournamentId: 't', tableId: 't1', handNumber: 2, chipsAtHandStart: 200, eliminatedAt: new Date() },
    ],
    championId: 'alice',
    championChips: 600,
  });
  assert.deepEqual(standings, [
    { userId: 'alice', finalRank: 1, finalChips: 600, pointsEarned: 100 },
    { userId: 'carol', finalRank: 2, finalChips: 0, pointsEarned: 80 },
    { userId: 'bob', finalRank: 3, finalChips: 0, pointsEarned: 65 },
  ]);
});

test('LB-01: same-hand eliminations tie-break by chips at hand start', () => {
  const standings = buildTournamentStandings({
    playerIds: ['alice', 'bob', 'carol', 'dave'],
    eliminations: [
      { userId: 'bob', tournamentId: 't', tableId: 't1', handNumber: 1, chipsAtHandStart: 200, eliminatedAt: new Date() },
      // Same hand 3: carol started with more chips, so she was
      // eliminated later and takes the better rank.
      { userId: 'dave', tournamentId: 't', tableId: 't1', handNumber: 3, chipsAtHandStart: 200, eliminatedAt: new Date() },
      { userId: 'carol', tournamentId: 't', tableId: 't1', handNumber: 3, chipsAtHandStart: 500, eliminatedAt: new Date() },
    ],
    championId: 'alice',
    championChips: 1200,
  });
  assert.deepEqual(
    standings.map((s) => [s.userId, s.finalRank, s.pointsEarned]),
    [
      ['alice', 1, 100],
      ['carol', 2, 80],
      ['dave', 3, 65],
      ['bob', 4, 55],
    ],
  );
});

test('LB-01: unrecorded eliminations take the worst ranks', () => {
  const standings = buildTournamentStandings({
    playerIds: ['alice', 'bob', 'carol', 'dave'],
    eliminations: [
      { userId: 'carol', tournamentId: 't', tableId: 't1', handNumber: 2, chipsAtHandStart: 200, eliminatedAt: new Date() },
    ],
    championId: 'alice',
    championChips: 800,
  });
  // bob + dave have no record (e.g. the server restarted): they take
  // the worst ranks in user-id order, carol keeps rank 2.
  assert.deepEqual(
    standings.map((s) => [s.userId, s.finalRank]),
    [
      ['alice', 1],
      ['carol', 2],
      ['dave', 3],
      ['bob', 4],
    ],
  );
});

test('LB-01: buildTournamentStandings rejects an inconsistent field', () => {
  assert.throws(
    () =>
      buildTournamentStandings({
        playerIds: ['alice', 'bob'],
        eliminations: [],
        championId: 'carol',
        championChips: 400,
      }),
    /not a player/,
  );
  assert.throws(
    () =>
      buildTournamentStandings({
        playerIds: ['alice', 'bob'],
        eliminations: [
          { userId: 'alice', tournamentId: 't', tableId: 't1', handNumber: 1, chipsAtHandStart: 200, eliminatedAt: new Date() },
        ],
        championId: 'alice',
        championChips: 400,
      }),
    /cannot also be eliminated/,
  );
});

test('LB-01: recordResults is idempotent and moves points exactly once', async () => {
  const store = new InMemoryTournamentResultStore();
  const standings = [
    { userId: 'alice', finalRank: 1, finalChips: 600, pointsEarned: 100 },
    { userId: 'bob', finalRank: 2, finalChips: 0, pointsEarned: 80 },
    { userId: 'carol', finalRank: 3, finalChips: 0, pointsEarned: 65 },
  ];
  const first = await store.recordResults('t1', standings);
  assert.equal(first.created, true);
  assert.equal(first.results.length, 3);
  const second = await store.recordResults('t1', standings);
  assert.equal(second.created, false);
  assert.deepEqual(
    second.results.map((r) => r.userId),
    first.results.map((r) => r.userId),
  );
  const alicePoints = await store.getUserPoints('alice');
  assert.deepEqual(alicePoints, {
    userId: 'alice',
    totalTournaments: 1,
    totalWins: 1,
    totalPoints: 100,
    top3Finishes: 1,
  });
  const bobPoints = await store.getUserPoints('bob');
  assert.equal(bobPoints?.totalWins, 0);
  assert.equal(bobPoints?.totalPoints, 80);
  assert.equal(bobPoints?.top3Finishes, 1);
  const carolPoints = await store.getUserPoints('carol');
  assert.equal(carolPoints?.totalPoints, 65);
  // A second tournament moves the aggregates again, independently.
  await store.recordResults('t2', [
    { userId: 'bob', finalRank: 1, finalChips: 600, pointsEarned: 100 },
    { userId: 'alice', finalRank: 2, finalChips: 0, pointsEarned: 80 },
  ]);
  assert.equal((await store.getUserPoints('bob'))?.totalPoints, 180);
  assert.equal((await store.getUserPoints('bob'))?.totalWins, 1);
  assert.equal((await store.getUserPoints('alice'))?.totalPoints, 180);
});

test('LB-01: elimination records are first-write-wins', () => {
  const store = new InMemoryTournamentEliminationStore();
  const elim = {
    userId: 'bob',
    tournamentId: 't',
    tableId: 't1',
    handNumber: 1,
    chipsAtHandStart: 200,
    eliminatedAt: new Date(),
  };
  assert.equal(store.record('t', elim), true);
  assert.equal(store.record('t', { ...elim, handNumber: 2 }), false);
  assert.equal(store.listByTournament('t').length, 1);
  assert.equal(store.listByTournament('t')[0]!.handNumber, 1);
});

interface HandView {
  phase: string;
  handNumber: number;
  players: { id: string; bet: number }[];
  pot: number;
  board: unknown[];
  toActPlayerId: string | null;
  winnerId: string | null;
  payouts: { playerId: string; amount: number }[];
  eliminatedPlayerIds: string[];
}

test('LB-01: playing a table down closes the tournament with PRD points', async () => {
  const { server, base, audit, tables, results } = await startTestServer();
  const sockets = new Map<string, Socket>();
  try {
    const ctx = await startTable(base);
    const ids = { alice: ctx.alice.user.id, bob: ctx.bob.user.id, carol: ctx.carol.user.id };
    const byId = new Map(Object.entries(ids).map(([name, id]) => [id, name]));
    for (const [name, login] of Object.entries({ admin: ctx.admin, alice: ctx.alice, bob: ctx.bob, carol: ctx.carol })) {
      const socket = connect(base, login.token);
      sockets.set(name, socket);
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', () => resolve());
        socket.once('connect_error', (err: Error) => reject(err));
      });
      const ack = await emitAck(socket, 'game:join_table', { tableId: ctx.tableId });
      assert.equal(ack.ok, true, `${name} joins: ${JSON.stringify(ack)}`);
    }

    const views: HandView[] = [];
    const eliminated: Record<string, unknown>[] = [];
    const completedTournaments: Record<string, unknown>[] = [];
    const leaderboardUpdates: Record<string, unknown>[] = [];
    for (const socket of sockets.values()) {
      socket.on('game:hand_started', (data: unknown) => views.push((data as { hand: HandView }).hand));
      socket.on('game:action_updated', (data: unknown) => views.push((data as { hand: HandView }).hand));
      socket.on('game:hand_completed', (data: unknown) => views.push((data as { hand: HandView }).hand));
    }
    // Tournament-level events are counted on one socket only: every
    // socket in the room receives the same broadcast, so collecting on
    // all four would count each event four times.
    const adminListener = sockets.get('admin')!;
    adminListener.on('game:player_eliminated', (data: unknown) => eliminated.push(data as Record<string, unknown>));
    adminListener.on('tournament:completed', (data: unknown) => completedTournaments.push(data as Record<string, unknown>));
    adminListener.on('leaderboard:updated', (data: unknown) => leaderboardUpdates.push(data as Record<string, unknown>));

    const admin = sockets.get('admin')!;
    // Play hands until the tournament closes. The bot only checks/calls,
    // so every hand runs to a showdown and the winner takes the pot.
    // How many hands that takes varies with the cards (check/call-only
    // play is a random walk), so the bound is generous — 40 hands is
    // far above the usual handful, and the 120 s deadline bounds the
    // wall-clock time instead.
    const deadline = Date.now() + 120000;
    let handNumber = 0;
    while (completedTournaments.length === 0 && Date.now() < deadline) {
      const startAck = await emitAck(admin, 'game:start_hand', { tableId: ctx.tableId });
      if (startAck['ok'] === false && startAck['error'] === 'tournament_completed') break;
      assert.equal(startAck.ok, true, `start hand: ${JSON.stringify(startAck)}`);
      handNumber = startAck['handNumber'] as number;
      const handDeadline = Date.now() + 30000;
      let actions = 0;
      while (Date.now() < handDeadline) {
        const view = [...views].reverse().find((v) => v.handNumber === handNumber);
        if (view && view.phase === 'hand-completed') break;
        if (!view || view.toActPlayerId === null) {
          await sleep(50);
          continue;
        }
        const who = byId.get(view.toActPlayerId);
        assert.ok(who, `toAct ${view.toActPlayerId} is a known player`);
        const me = view.players.find((p) => p.id === view.toActPlayerId)!;
        const currentBet = Math.max(...view.players.map((p) => p.bet));
        const action = currentBet - me.bet === 0 ? 'check' : 'call';
        const ack = await emitAck(sockets.get(who)!, 'game:action', {
          tableId: ctx.tableId,
          action,
          idempotencyKey: randomUUID(),
          handId: String(view.handNumber),
        });
        assert.equal(ack.ok, true, `${who} ${action}: ${JSON.stringify(ack)}`);
        actions++;
        assert.ok(actions < 200, 'hand finishes within 200 actions');
        await sleep(10);
      }
      const finalView = [...views].reverse().find((v) => v.handNumber === handNumber);
      assert.equal(finalView?.phase, 'hand-completed', `hand ${handNumber} completes`);
      assert.ok(handNumber <= 40, 'tournament closes within 40 hands at 200-chip stacks');
    }
    assert.equal(completedTournaments.length, 1, 'exactly one tournament:completed');
    const done = completedTournaments[0]!;
    assert.equal(done['tournamentId'], ctx.tournamentId);
    const resultsPayload = done['results'] as { userId: string; finalRank: number; finalChips: number; pointsEarned: number }[];
    assert.equal(resultsPayload.length, 3);
    assert.deepEqual(
      resultsPayload.map((r) => r.finalRank).sort(),
      [1, 2, 3],
    );
    assert.deepEqual(
      resultsPayload.map((r) => r.pointsEarned).sort((a, b) => b - a),
      [100, 80, 65],
    );
    const champion = resultsPayload.find((r) => r.finalRank === 1)!;
    assert.equal(champion.finalChips, 600, 'champion holds every chip');
    assert.equal(
      resultsPayload.filter((r) => r.finalRank > 1).every((r) => r.finalChips === 0),
      true,
    );
    assert.equal(leaderboardUpdates.length, 1, 'exactly one leaderboard:updated');

    // Two eliminations, ranks 2 and 3 with the PRD points.
    assert.equal(eliminated.length, 2, 'both eliminated players are announced');
    assert.deepEqual(
      eliminated.map((e) => e['finalRank']).sort(),
      [2, 3],
    );
    assert.deepEqual(
      eliminated.map((e) => e['pointsEarned']).sort((a, b) => (b as number) - (a as number)),
      [80, 65],
    );
    // Each elimination event must announce the rank + points that
    // player actually ends up with in the final standings — the
    // event-time tie-break (same hand, same chips at hand start) has
    // to match buildTournamentStandings, or the room hears a rank the
    // player does not get.
    for (const e of eliminated) {
      const row = resultsPayload.find((r) => r.userId === e['userId']);
      assert.ok(row, `eliminated ${e['userId']} is in the final results`);
      assert.equal(e['finalRank'], row!.finalRank, `elimination rank for ${e['userId']}`);
      assert.equal(e['pointsEarned'], row!.pointsEarned, `elimination points for ${e['userId']}`);
    }

    // Seats in the store carry the final chips; the eliminated seats
    // are inactive.
    const table = await tables.findById(ctx.tableId);
    assert.ok(table);
    for (const seat of table.seats) {
      if (seat.userId === champion.userId) {
        assert.equal(seat.chipBalance, 600);
        assert.equal(seat.isActive, true);
      } else {
        assert.equal(seat.chipBalance, 0);
        assert.equal(seat.isActive, false);
      }
    }

    // Stored results + points match the broadcast, and the tournament
    // is COMPLETED over HTTP.
    const stored = await results.listByTournament(ctx.tournamentId);
    assert.equal(stored.length, 3);
    assert.deepEqual(
      stored.map((r) => [r.userId, r.finalRank, r.pointsEarned]),
      resultsPayload.map((r) => [r.userId, r.finalRank, r.pointsEarned]),
    );
    const championPoints = await results.getUserPoints(champion.userId);
    assert.equal(championPoints?.totalTournaments, 1);
    assert.equal(championPoints?.totalWins, 1);
    assert.equal(championPoints?.totalPoints, 100);
    assert.equal(championPoints?.top3Finishes, 1);
    const detailRes = await fetch(`${base}/api/tournaments/${ctx.tournamentId}`, {
      headers: { authorization: `Bearer ${ctx.admin.token}` },
    });
    assert.equal(detailRes.status, 200);
    const detail = (await detailRes.json()) as { status: string };
    assert.equal(detail.status, 'COMPLETED');

    // The completion is audited.
    const entries = await audit.list();
    assert.equal(
      entries.some((e) => e.action === 'tournament.complete' && e.entityId === ctx.tournamentId),
      true,
      'tournament.complete audit row exists',
    );

    // Re-running completion changes nothing: dealing again is refused
    // and the stored results + points are untouched.
    const again = await emitAck(admin, 'game:start_hand', { tableId: ctx.tableId });
    assert.equal(again['ok'], false);
    assert.equal(again['error'], 'tournament_completed');
    assert.equal(completedTournaments.length, 1, 'no second tournament:completed');
    assert.equal((await results.listByTournament(ctx.tournamentId)).length, 3);
    assert.equal((await results.getUserPoints(champion.userId))?.totalPoints, 100);
  } finally {
    for (const socket of sockets.values()) socket.close();
    server.close();
  }
});
