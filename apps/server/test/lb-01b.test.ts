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

// LB-01b acceptance (gateway half — the live half runs against the real
// server binary; see docs/task-breakdown.md LB-01b):
// - after a hand completes, when every table is between hands and the
//   survivors fit on fewer tables, the tables merge: survivors are
//   re-seated onto the surviving tables, the dissolved tables close,
//   moved players' sockets move to the new table room with a fresh
//   `game:state`, and the tournament room hears `game:table_balanced`
//   exactly once;
// - no merge while any table is mid-hand, and no merge when no table
//   can be dissolved; a merge blocked mid-hand is retried at the next
//   hand completion;
// - the merged table plays on to a champion (its next hand is dealt
//   fresh from the new seats, including the moved players) and the
//   tournament closes with the LB-01 results + points;
// - `game:start_hand` on a dissolved table is rejected with
//   `table_closed`.

const SECRET = 'lb-01b-test-secret';
const EMAILS =
  'admin@company.com,alice@company.com,bob@company.com,carol@company.com,dave@company.com,erin@company.com,frank@company.com,grace@company.com';
const PLAYERS = ['alice', 'bob', 'carol', 'dave', 'erin', 'frank', 'grace'];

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
    // A long turn so a hand left open on purpose is never auto-played
    // while the other table plays on.
    turnTimeoutMs: 120000,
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

interface PublicSeat {
  userId: string;
  seatNumber: number;
  chipBalance: number;
  isActive: boolean;
}

interface PublicTable {
  id: string;
  tableNumber: number;
  status: string;
  dealerSeatNumber: number | null;
  seats: PublicSeat[];
}

/**
 * A started 7-player tournament with 100-chip stacks and 25/50
 * blinds: 2 tables (4+3), short enough that check/call-only play
 * eliminates a player within a few hands per table.
 */
async function startTournament(base: string) {
  const admin = await loginOk(base, 'admin@company.com');
  const logins = new Map<string, LoginBody>();
  for (const name of PLAYERS) {
    logins.set(name, await loginOk(base, `${name}@company.com`));
  }
  const created = await fetch(`${base}/api/tournaments`, {
    method: 'POST',
    headers: { authorization: `Bearer ${admin.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'LB-01b Tables',
      maxPlayers: 7,
      startingChips: 100,
      smallBlind: 25,
      bigBlind: 50,
    }),
  });
  assert.equal(created.status, 201);
  const tournament = (await created.json()) as { id: string };
  for (const login of logins.values()) {
    await postOk(base, login.token, `/api/tournaments/${tournament.id}/register`);
  }
  await postOk(base, admin.token, `/api/admin/tournaments/${tournament.id}/start`);
  const listRes = await fetch(`${base}/api/tournaments/${tournament.id}/tables`, {
    headers: { authorization: `Bearer ${admin.token}` },
  });
  assert.equal(listRes.status, 200);
  const body = (await listRes.json()) as { tables: PublicTable[] };
  assert.equal(body.tables.length, 2, '7 players seat as 2 tables');
  assert.deepEqual(
    body.tables.map((t) => t.seats.filter((s) => s.isActive).length).sort(),
    [3, 4],
    'tables are 4+3',
  );
  return { admin, logins, tournamentId: tournament.id, tables: body.tables };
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

test('LB-01b: buildTournamentStandings orders eliminations by record order across tables, not handNumber', () => {
  // Hand numbers are per-table: table A can be on hand 5 while table B
  // is on hand 2, so sorting by handNumber would rank a later
  // elimination (B hand 2) as earlier than an earlier one (A hand 5)
  // and contradict the `game:player_eliminated` events. The record
  // order is the chronological order; within one hand the tie-break
  // stays chips at hand start (more chips = eliminated later).
  const standings = buildTournamentStandings({
    playerIds: ['alice', 'bob', 'carol', 'dave'],
    eliminations: [
      { userId: 'bob', tournamentId: 't', tableId: 't1', handNumber: 5, chipsAtHandStart: 100, eliminatedAt: new Date('2026-12-05T10:00:00Z') },
      { userId: 'dave', tournamentId: 't', tableId: 't1', handNumber: 5, chipsAtHandStart: 300, eliminatedAt: new Date('2026-12-05T10:00:00Z') },
      { userId: 'carol', tournamentId: 't', tableId: 't2', handNumber: 2, chipsAtHandStart: 100, eliminatedAt: new Date('2026-12-05T10:01:00Z') },
    ],
    championId: 'alice',
    championChips: 400,
  });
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

test('LB-01b: applyMerge re-seats survivors, keeps eliminated seats, closes dissolved tables', async () => {
  const store = new InMemoryTableStore();
  const created = await store.createTables(
    'tourn',
    [
      ['a', 'b', 'c', 'd'],
      ['e', 'f', 'g'],
    ],
    100,
  );
  assert.equal(created.length, 2);
  const [t1, t2] = created as [typeof created[0], typeof created[0]];
  // Simulate a hand that eliminated b at table 1.
  await store.updateSeats(t1!.id, [{ userId: 'b', chipBalance: 0, isActive: false }]);
  const merged = await store.applyMerge(
    'tourn',
    [
      {
        tableId: t1!.id,
        seats: [
          { userId: 'a', chipBalance: 100 },
          { userId: 'c', chipBalance: 150 },
          { userId: 'd', chipBalance: 50 },
          { userId: 'e', chipBalance: 100 },
          { userId: 'f', chipBalance: 100 },
          { userId: 'g', chipBalance: 200 },
        ],
        dealerSeatNumber: 2,
      },
    ],
    [t2!.id],
  );
  assert.ok(merged);
  assert.deepEqual(merged.closedTableIds, [t2!.id]);
  assert.equal(merged.tables.length, 1);
  const table = merged.tables[0]!;
  assert.equal(table.id, t1!.id);
  assert.equal(table.dealerSeatNumber, 2);
  // Survivors in plan order, seats 1..6.
  assert.deepEqual(
    table.seats.filter((s) => s.isActive).map((s) => [s.userId, s.seatNumber, s.chipBalance]),
    [
      ['a', 1, 100],
      ['c', 2, 150],
      ['d', 3, 50],
      ['e', 4, 100],
      ['f', 5, 100],
      ['g', 6, 200],
    ],
  );
  // The eliminated player's seat is kept (renumbered after the plan
  // seats) — the final standings need every seat ever dealt in.
  const kept = table.seats.find((s) => s.userId === 'b');
  assert.ok(kept, 'eliminated seat survives the merge');
  assert.equal(kept.isActive, false);
  assert.equal(kept.chipBalance, 0);
  assert.equal(kept.seatNumber, 7);
  // The dissolved table is closed and holds no live seats.
  const closed = await store.findById(t2!.id);
  assert.equal(closed?.status, 'CLOSED');
  assert.equal(closed?.seats.length, 0);

  // Unknown tables refuse the merge and write nothing.
  const refused = await store.applyMerge(
    'tourn',
    [{ tableId: 'no-such-table', seats: [{ userId: 'a', chipBalance: 100 }], dealerSeatNumber: 1 }],
    [],
  );
  assert.equal(refused, null);
  assert.equal((await store.findById(t1!.id))?.seats.length, 7);
});

test('LB-01b: no merge while a table is mid-hand, then one merge when it finishes', async () => {
  const { server, base, tables } = await startTestServer();
  const sockets = new Map<string, Socket>();
  try {
    const ctx = await startTournament(base);
    const ids = new Map<string, string>();
    for (const [name, login] of ctx.logins) ids.set(name, login.user.id);
    const byId = new Map([...ids.entries()].map(([name, id]) => [id, name]));
    const tableOf = new Map<string, string>();
    for (const table of ctx.tables) {
      for (const seat of table.seats) tableOf.set(seat.userId, table.id);
    }
    const [tableA, tableB] = ctx.tables as [PublicTable, PublicTable];

    const balanced: Record<string, unknown>[] = [];
    const eliminated: Record<string, unknown>[] = [];
    const latestView = new Map<string, HandView>();
    const lastSnapshotTable = new Map<string, string>();
    for (const [name, login] of [...ctx.logins.entries(), ['admin', ctx.admin] as const]) {
      const socket = connect(base, login.token);
      sockets.set(name, socket);
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', () => resolve());
        socket.once('connect_error', (err: Error) => reject(err));
      });
      if (name !== 'admin') {
        const ack = await emitAck(socket, 'game:join_table', { tableId: tableOf.get(login.user.id)! });
        assert.equal(ack.ok, true, `${name} joins: ${JSON.stringify(ack)}`);
      }
      socket.on('game:state', (data: unknown) => {
        const snap = data as { table: { id: string } };
        if (snap?.table?.id) lastSnapshotTable.set(name, snap.table.id);
      });
    }
    // The admin watches both tables.
    for (const table of ctx.tables) {
      const ack = await emitAck(sockets.get('admin')!, 'game:join_table', { tableId: table.id });
      assert.equal(ack.ok, true, `admin joins ${table.id}: ${JSON.stringify(ack)}`);
    }
    const admin = sockets.get('admin')!;
    admin.on('game:table_balanced', (data: unknown) => balanced.push(data as Record<string, unknown>));
    admin.on('game:player_eliminated', (data: unknown) => eliminated.push(data as Record<string, unknown>));
    for (const socket of sockets.values()) {
      socket.on('game:hand_started', (data: unknown) => {
        const event = data as { tableId: string; hand: HandView };
        latestView.set(event.tableId, event.hand);
      });
      socket.on('game:action_updated', (data: unknown) => {
        const event = data as { tableId: string; hand: HandView };
        latestView.set(event.tableId, event.hand);
      });
      socket.on('game:hand_completed', (data: unknown) => {
        const event = data as { tableId: string; hand: HandView };
        latestView.set(event.tableId, event.hand);
      });
    }

    async function waitForHand(tableId: string, handNumber: number): Promise<void> {
      // A start_hand ack arrives before the hand_started broadcast
      // updates the view: without this wait the driver would see the
      // previous completed hand and try to start the same hand again
      // (`hand_in_progress`).
      const waitDeadline = Date.now() + 5000;
      while (Date.now() < waitDeadline) {
        const view = latestView.get(tableId);
        if (view && view.handNumber === handNumber && view.phase !== 'hand-completed') return;
        await sleep(20);
      }
      throw new Error(`hand ${handNumber} at ${tableId} did not start`);
    }

    async function playOneAction(tableId: string): Promise<boolean> {
      const view = latestView.get(tableId);
      if (!view || view.phase === 'hand-completed' || view.toActPlayerId === null) return false;
      const who = byId.get(view.toActPlayerId);
      assert.ok(who, `toAct ${view.toActPlayerId} is a known player`);
      const me = view.players.find((p) => p.id === view.toActPlayerId)!;
      const currentBet = Math.max(...view.players.map((p) => p.bet));
      const action = currentBet - me.bet === 0 ? 'check' : 'call';
      const ack = await emitAck(sockets.get(who)!, 'game:action', {
        tableId,
        action,
        idempotencyKey: randomUUID(),
        handId: String(view.handNumber),
      });
      assert.equal(ack.ok, true, `${who} ${action} at ${tableId}: ${JSON.stringify(ack)}`);
      return true;
    }

    // Open a hand at both tables.
    for (const table of [tableA, tableB]) {
      const ack = await emitAck(admin, 'game:start_hand', { tableId: table.id });
      assert.equal(ack.ok, true, `start hand at ${table.id}: ${JSON.stringify(ack)}`);
      await waitForHand(table.id, ack['handNumber'] as number);
    }

    // Play table A down to its first elimination while table B's hand
    // stays open (nobody acts there). The merge must wait. Loop
    // control reads the hand view, not the admin socket's
    // `game:player_eliminated` events: the view arrives on the acting
    // player's socket ahead of its ack, while the admin's events may
    // still be in flight when the ack resolves.
    const deadline = Date.now() + 120000;
    let firstEliminationHand: HandView | null = null;
    while (Date.now() < deadline) {
      const view = latestView.get(tableA.id);
      if (view?.phase === 'hand-completed' && view.eliminatedPlayerIds.length > 0) {
        firstEliminationHand = view;
        break;
      }
      if (!view || view.phase === 'hand-completed') {
        const ack = await emitAck(admin, 'game:start_hand', { tableId: tableA.id });
        assert.equal(ack.ok, true, `start next hand at A: ${JSON.stringify(ack)}`);
        await waitForHand(tableA.id, ack['handNumber'] as number);
      }
      if (!(await playOneAction(tableA.id))) await sleep(50);
    }
    assert.ok(firstEliminationHand, 'table A eliminated a player');
    // A short-stacked table can eliminate several players in one hand
    // (all-in for their last chips and lose) — the merge only needs
    // at least one elimination to become possible.
    assert.ok(firstEliminationHand.eliminatedPlayerIds.length >= 1);
    // The elimination events trail the hand view (they arrive on the
    // admin socket, the view on the acting player's): wait for them.
    const elimDeadline = Date.now() + 5000;
    while (
      eliminated.length < firstEliminationHand.eliminatedPlayerIds.length &&
      Date.now() < elimDeadline
    ) {
      await sleep(20);
    }
    assert.deepEqual(
      eliminated.map((e) => e['userId']).sort(),
      [...firstEliminationHand.eliminatedPlayerIds].sort(),
      'every elimination in the hand is announced',
    );
    // Give the deferred merge attempt time to run — it must find
    // table B mid-hand and do nothing.
    await sleep(300);
    assert.equal(balanced.length, 0, 'no merge while table B is mid-hand');

    // Now finish table B's open hand: the next completion retries the
    // merge, and the survivors fit on one table.
    const handDeadline = Date.now() + 60000;
    let bCompleted = false;
    while (!bCompleted && Date.now() < handDeadline) {
      if (!(await playOneAction(tableB.id))) {
        const view = latestView.get(tableB.id);
        if (view?.phase === 'hand-completed') bCompleted = true;
        else await sleep(50);
      }
    }
    assert.ok(bCompleted, "table B's hand finished");
    // The merge runs after the completing hand's table lock releases,
    // so it trails the hand-completed view by a moment.
    const mergeDeadline = Date.now() + 5000;
    while (balanced.length === 0 && Date.now() < mergeDeadline) await sleep(20);
    assert.equal(balanced.length, 1, 'exactly one game:table_balanced');
    const merge = balanced[0]!;
    assert.equal(merge['tournamentId'], ctx.tournamentId);
    const mergedTables = merge['tables'] as PublicTable[];
    assert.equal(mergedTables.length, 1, 'one table survives');
    const survivor = mergedTables[0]!;
    // With 100-chip stacks and 25/50 blinds a single hand can
    // eliminate two players at once, so the merge may fire with 5 or
    // 4 survivors, not always 6: the survivor count is 7 minus every
    // elimination announced before the merge (all on the admin socket
    // ahead of the balance event), and the chips always sum to 700.
    assert.equal(
      survivor.seats.filter((s) => s.isActive).length,
      7 - eliminated.length,
      'survivors on one table',
    );
    assert.equal(
      survivor.seats.filter((s) => s.isActive).reduce((sum, s) => sum + s.chipBalance, 0),
      700,
      'survivors hold every chip',
    );
    assert.deepEqual(
      (merge['closedTableIds'] as string[]).length,
      1,
      'one table dissolved',
    );
    const dissolvedId = (merge['closedTableIds'] as string[])[0]!;
    const stored = await tables.listByTournament(ctx.tournamentId);
    assert.equal(stored.find((t) => t.id === dissolvedId)?.status, 'CLOSED');
    assert.equal(stored.find((t) => t.id === survivor.id)?.status, 'WAITING');

    // A player from the dissolved table got a fresh snapshot for the
    // surviving table (their socket moved rooms).
    const dissolvedPlayers = ctx.tables
      .find((t) => t.id === dissolvedId)!
      .seats.filter((s) => s.isActive)
      .map((s) => byId.get(s.userId)!);
    assert.ok(dissolvedPlayers.length > 0, 'someone sat at the dissolved table');
    for (const name of dissolvedPlayers) {
      // The eliminated player (if they sat here) has no live seat and
      // is not expected to move; the survivors must have moved.
      const userId = ids.get(name)!;
      const storedTable = stored.find((t) => t.id === survivor.id)!;
      if (!storedTable.seats.some((s) => s.userId === userId && s.isActive)) continue;
      assert.equal(
        lastSnapshotTable.get(name),
        survivor.id,
        `${name} moved to the surviving table`,
      );
    }

    // The dissolved table deals no more hands.
    const closedAck = await emitAck(admin, 'game:start_hand', { tableId: dissolvedId });
    assert.equal(closedAck['ok'], false);
    assert.equal(closedAck['error'], 'table_closed');
  } finally {
    for (const socket of sockets.values()) socket.close();
    server.close();
  }
});

test('LB-01b: a merged tournament plays on to a champion', async () => {
  const { server, base, audit, tables, results } = await startTestServer();
  const sockets = new Map<string, Socket>();
  try {
    const ctx = await startTournament(base);
    const ids = new Map<string, string>();
    for (const [name, login] of ctx.logins) ids.set(name, login.user.id);
    const byId = new Map([...ids.entries()].map(([name, id]) => [id, name]));
    const tableOf = new Map<string, string>();
    for (const table of ctx.tables) {
      for (const seat of table.seats) tableOf.set(seat.userId, table.id);
    }

    const balanced: Record<string, unknown>[] = [];
    const eliminated: Record<string, unknown>[] = [];
    const completedTournaments: Record<string, unknown>[] = [];
    const leaderboardUpdates: Record<string, unknown>[] = [];
    const latestView = new Map<string, HandView>();
    const startedHands: { tableId: string; hand: HandView }[] = [];
    for (const [name, login] of [...ctx.logins.entries(), ['admin', ctx.admin] as const]) {
      const socket = connect(base, login.token);
      sockets.set(name, socket);
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', () => resolve());
        socket.once('connect_error', (err: Error) => reject(err));
      });
      if (name !== 'admin') {
        const ack = await emitAck(socket, 'game:join_table', { tableId: tableOf.get(login.user.id)! });
        assert.equal(ack.ok, true, `${name} joins: ${JSON.stringify(ack)}`);
      }
      socket.on('game:hand_started', (data: unknown) => {
        const event = data as { tableId: string; hand: HandView };
        latestView.set(event.tableId, event.hand);
        startedHands.push({ tableId: event.tableId, hand: event.hand });
      });
      socket.on('game:action_updated', (data: unknown) => {
        const event = data as { tableId: string; hand: HandView };
        latestView.set(event.tableId, event.hand);
      });
      socket.on('game:hand_completed', (data: unknown) => {
        const event = data as { tableId: string; hand: HandView };
        latestView.set(event.tableId, event.hand);
      });
    }
    const admin = sockets.get('admin')!;
    for (const table of ctx.tables) {
      const ack = await emitAck(admin, 'game:join_table', { tableId: table.id });
      assert.equal(ack.ok, true, `admin joins ${table.id}: ${JSON.stringify(ack)}`);
    }
    admin.on('game:table_balanced', (data: unknown) => balanced.push(data as Record<string, unknown>));
    admin.on('game:player_eliminated', (data: unknown) => eliminated.push(data as Record<string, unknown>));
    admin.on('tournament:completed', (data: unknown) => completedTournaments.push(data as Record<string, unknown>));
    admin.on('leaderboard:updated', (data: unknown) => leaderboardUpdates.push(data as Record<string, unknown>));

    // Drive every live table until the tournament closes: start hands
    // between hands, check/call the player to act. The live set
    // follows `game:table_balanced`.
    const liveTables = new Set(ctx.tables.map((t) => t.id));
    async function waitForHand(tableId: string, handNumber: number): Promise<void> {
      // A start_hand ack arrives before the hand_started broadcast
      // updates the view: without this wait the driver would see the
      // previous completed hand and try to start the same hand again
      // (`hand_in_progress`).
      const waitDeadline = Date.now() + 5000;
      while (Date.now() < waitDeadline) {
        const view = latestView.get(tableId);
        if (view && view.handNumber === handNumber && view.phase !== 'hand-completed') return;
        await sleep(20);
      }
      throw new Error(`hand ${handNumber} at ${tableId} did not start`);
    }
    const deadline = Date.now() + 300000;
    let handsStarted = 0;
    while (completedTournaments.length === 0 && Date.now() < deadline) {
      let acted = false;
      for (const tableId of [...liveTables]) {
        if (completedTournaments.length > 0) break;
        const view = latestView.get(tableId);
        if (!view || view.phase === 'hand-completed') {
          const ack = await emitAck(admin, 'game:start_hand', { tableId });
          if (ack['ok'] === false && ack['error'] === 'table_closed') {
            liveTables.delete(tableId);
            latestView.delete(tableId);
            continue;
          }
          if (ack['ok'] === false && ack['error'] === 'tournament_completed') break;
          if (ack['ok'] === false && ack['error'] === 'not_enough_players') {
            // The other table may still be playing; wait for it.
            await sleep(100);
            continue;
          }
          assert.equal(ack.ok, true, `start hand at ${tableId}: ${JSON.stringify(ack)}`);
          handsStarted++;
          acted = true;
          await waitForHand(tableId, ack['handNumber'] as number);
          continue;
        }
        if (view.toActPlayerId === null) continue;
        const who = byId.get(view.toActPlayerId);
        assert.ok(who, `toAct ${view.toActPlayerId} is a known player`);
        const me = view.players.find((p) => p.id === view.toActPlayerId)!;
        const currentBet = Math.max(...view.players.map((p) => p.bet));
        const action = currentBet - me.bet === 0 ? 'check' : 'call';
        const ack = await emitAck(sockets.get(who)!, 'game:action', {
          tableId,
          action,
          idempotencyKey: randomUUID(),
          handId: String(view.handNumber),
        });
        assert.equal(ack.ok, true, `${who} ${action} at ${tableId}: ${JSON.stringify(ack)}`);
        acted = true;
      }
      // A merge moves players between tables: refresh the live set.
      for (const event of balanced) {
        const mergedTables = event['tables'] as PublicTable[];
        liveTables.clear();
        for (const table of mergedTables) liveTables.add(table.id);
      }
      if (!acted) await sleep(50);
    }
    assert.equal(completedTournaments.length, 1, 'the tournament closed');
    assert.ok(handsStarted > 0);
    assert.equal(balanced.length, 1, 'exactly one table merge');
    assert.equal(liveTables.size, 1, 'one table left at the end');

    const merge = balanced[0]!;
    const survivorId = (merge['tables'] as PublicTable[])[0]!.id;
    const dissolvedId = (merge['closedTableIds'] as string[])[0]!;
    const survivorSeatCount = (merge['tables'] as PublicTable[])[0]!.seats.filter(
      (s) => s.isActive,
    ).length;
    const dissolvedUsers = new Set(
      ctx.tables
        .find((t) => t.id === dissolvedId)!
        .seats.map((s) => s.userId),
    );

    // The first hand dealt at the surviving table after the merge
    // seats all the survivors — including players moved in from the
    // dissolved table — so the stored hand was not dealt stale. The
    // survivor count is whatever the merge left (a short-stacked hand
    // can eliminate two players at once, so it is not always 6). A
    // pre-merge hand at this table can seat the same number of
    // players, so the moved-in player is what proves it is post-merge.
    const mergedTableStarted = startedHands.filter((entry) => entry.tableId === survivorId);
    assert.ok(mergedTableStarted.length > 0, 'hands were dealt at the merged table');
    const afterMerge = startedHands.find(
      (entry) =>
        entry.tableId === survivorId &&
        entry.hand.players.length === survivorSeatCount &&
        entry.hand.players.some((p) => dissolvedUsers.has(p.id)) &&
        // The merge only fires once the field shrank, so the first
        // full hand at this table is the first post-merge hand.
        entry.hand.handNumber > 1,
    );
    assert.ok(afterMerge, 'a full hand was dealt at the merged table');

    // Final standings: 7 players, ranks 1..7, PRD points.
    const done = completedTournaments[0]!;
    const resultsPayload = done['results'] as {
      userId: string;
      finalRank: number;
      finalChips: number;
      pointsEarned: number;
    }[];
    assert.equal(resultsPayload.length, 7);
    assert.deepEqual(
      resultsPayload.map((r) => r.finalRank).sort(),
      [1, 2, 3, 4, 5, 6, 7],
    );
    assert.deepEqual(
      resultsPayload.map((r) => r.pointsEarned).sort((a, b) => b - a),
      [100, 80, 65, 55, 45, 45, 30],
    );
    const champion = resultsPayload.find((r) => r.finalRank === 1)!;
    assert.equal(champion.finalChips, 700, 'champion holds every chip');
    assert.equal(leaderboardUpdates.length, 1, 'exactly one leaderboard:updated');
    assert.equal(eliminated.length, 6, 'six eliminations announced');
    for (const e of eliminated) {
      const row = resultsPayload.find((r) => r.userId === e['userId']);
      assert.ok(row, `eliminated ${e['userId']} is in the final results`);
      assert.equal(e['finalRank'], row!.finalRank, `elimination rank for ${e['userId']}`);
      assert.equal(e['pointsEarned'], row!.pointsEarned, `elimination points for ${e['userId']}`);
    }

    // Stored state matches the broadcast.
    const stored = await results.listByTournament(ctx.tournamentId);
    assert.equal(stored.length, 7);
    assert.deepEqual(
      stored.map((r) => [r.userId, r.finalRank, r.pointsEarned]),
      resultsPayload.map((r) => [r.userId, r.finalRank, r.pointsEarned]),
    );
    const championPoints = await results.getUserPoints(champion.userId);
    assert.equal(championPoints?.totalTournaments, 1);
    assert.equal(championPoints?.totalWins, 1);
    assert.equal(championPoints?.totalPoints, 100);
    const storedTables = await tables.listByTournament(ctx.tournamentId);
    const surviving = storedTables.find((t) => t.id === survivorId)!;
    const championSeat = surviving.seats.find((s) => s.userId === champion.userId);
    assert.equal(championSeat?.chipBalance, 700);
    assert.equal(championSeat?.isActive, true);
    assert.equal(
      surviving.seats.filter((s) => s.isActive).length,
      1,
      'only the champion still holds chips',
    );
    assert.equal(storedTables.find((t) => t.id === dissolvedId)?.status, 'CLOSED');
    const entries = await audit.list();
    assert.equal(
      entries.some((e) => e.action === 'tournament.complete' && e.entityId === ctx.tournamentId),
      true,
      'tournament.complete audit row exists',
    );

    // Dealing again is refused, on both tables.
    const again = await emitAck(admin, 'game:start_hand', { tableId: survivorId });
    assert.equal(again['ok'], false);
    assert.equal(again['error'], 'tournament_completed');
    const closedAgain = await emitAck(admin, 'game:start_hand', { tableId: dissolvedId });
    assert.equal(closedAgain['ok'], false);
    assert.equal(closedAgain['error'], 'table_closed');
    assert.equal(completedTournaments.length, 1, 'no second tournament:completed');
  } finally {
    for (const socket of sockets.values()) socket.close();
    server.close();
  }
});
