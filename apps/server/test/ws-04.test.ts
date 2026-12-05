import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { io, type Socket } from 'socket.io-client';
import { InMemoryAuditLogStore } from '../src/audit.ts';
import { parseAllowedEmails } from '../src/auth.ts';
import { InMemoryGameStateStore } from '../src/game-state.ts';
import { InMemoryIdempotencyStore } from '../src/idempotency.ts';
import { InMemoryRegistrationStore } from '../src/registrations.ts';
import { createAppServer } from '../src/server.ts';
import { InMemoryTableStore } from '../src/tables.ts';
import { InMemoryTournamentStore } from '../src/tournaments.ts';
import { InMemoryUserStore } from '../src/users.ts';

// WS-04 acceptance (gateway half — the live half runs against the real
// server binary; see docs/task-breakdown.md WS-04):
// - a hand played to a showdown through the UI's exact event flow
//   (join_table, admin start_hand, check/call actions derived from the
//   public view) reaches phase `hand-completed` and broadcasts
//   `game:hand_completed` — the gateway completes the hand after the
//   engine runs the showdown, instead of leaving it at `showdown`;
// - the next hand can then be dealt (the table is not stuck);
// - private snapshots carry exactly 2 hole cards and no view ever
//   carries a deck.

const SECRET = 'ws-04-test-secret';
const EMAILS = 'admin@company.com,alice@company.com,bob@company.com,carol@company.com,dave@company.com';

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
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  if (typeof address !== 'object' || !address) throw new Error('server did not bind');
  const base = `http://127.0.0.1:${address.port}`;
  await users.create({ email: 'admin@company.com', fullName: 'Admin', role: 'ADMIN' });
  return { server, users, tournaments, registrations, tables, gameStates, idempotency, base };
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

/** A started tournament with one 3-seat table (alice, bob, carol). */
async function startTable(base: string) {
  const admin = await loginOk(base, 'admin@company.com');
  const alice = await loginOk(base, 'alice@company.com');
  const bob = await loginOk(base, 'bob@company.com');
  const carol = await loginOk(base, 'carol@company.com');
  const created = await fetch(`${base}/api/tournaments`, {
    method: 'POST',
    headers: { authorization: `Bearer ${admin.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'WS-04 Table' }),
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
  return io(base, {
    auth: { token },
    transports: ['websocket'],
    reconnection: false,
  });
}

interface HandView {
  phase: string;
  handNumber: number;
  players: { id: string; bet: number }[];
  pot: number;
  board: unknown[];
  toActPlayerId: string | null;
  showdown: { results: { playerId: string; payout: number }[] } | null;
  winnerId: string | null;
  payouts: { playerId: string; amount: number }[];
}

interface Snapshot {
  table: { id: string };
  hand: (HandView & { holeCards: unknown[] | null }) | null;
  serverTime: string;
}

function emitAck(socket: Socket, event: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    socket.emit(event, payload, (res: unknown) => resolve(res as Record<string, unknown>));
  });
}

function hasDeckDeep(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(hasDeckDeep);
  return Object.entries(value as Record<string, unknown>).some(([k, v]) => k === 'deck' || hasDeckDeep(v));
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('a hand played to showdown completes and broadcasts game:hand_completed', async () => {
  const { server, base } = await startTestServer();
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
    const completed: Record<string, unknown>[] = [];
    for (const socket of sockets.values()) {
      socket.on('game:hand_started', (data: unknown) => {
        views.push((data as { hand: HandView }).hand);
      });
      socket.on('game:action_updated', (data: unknown) => {
        const d = data as { hand: HandView };
        views.push(d.hand);
      });
      socket.on('game:hand_completed', (data: unknown) => {
        completed.push(data as Record<string, unknown>);
      });
    }

    // Attach the snapshot listeners BEFORE starting the hand: the
    // server emits `game:hand_started` + a private `game:state` per
    // socket in the same handler, so a listener attached after the ack
    // would miss the snapshot and hang.
    const snapshotPromises = ['alice', 'bob', 'carol'].map(
      (name) =>
        new Promise<Snapshot>((resolve) => {
          sockets.get(name)!.once('game:state', (s: unknown) => resolve(s as Snapshot));
        }),
    );

    const admin = sockets.get('admin')!;
    const startAck = await emitAck(admin, 'game:start_hand', { tableId: ctx.tableId });
    assert.equal(startAck.ok, true, JSON.stringify(startAck));

    // Every player gets a private snapshot with exactly 2 hole cards.
    const snaps = await Promise.all(snapshotPromises);
    for (const [i, name] of ['alice', 'bob', 'carol'].entries()) {
      const snap = snaps[i]!;
      assert.equal(snap.table.id, ctx.tableId);
      assert.ok(Array.isArray(snap.hand?.holeCards) && snap.hand.holeCards.length === 2, `${name} hole cards`);
      assert.equal(hasDeckDeep(snap), false, `${name} snapshot has no deck`);
    }

    // Play the hand with the UI's derived actions (check when nothing to
    // call, else call) until it completes.
    let actions = 0;
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      const view = views[views.length - 1];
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
    assert.ok(actions > 0, 'at least one action was played');
    const finalView = views[views.length - 1]!;
    assert.equal(finalView.phase, 'hand-completed', `final phase (views=${views.length})`);
    assert.ok(finalView.showdown !== null, 'showdown results are in the final view');
    assert.ok(finalView.payouts.length > 0, 'payouts are in the final view');
    const payoutSum = finalView.payouts.reduce((sum, p) => sum + p.amount, 0);
    assert.equal(payoutSum, finalView.pot, 'payouts sum to the pot');
    assert.equal(hasDeckDeep(views), false, 'no public view ever carried a deck');
    assert.equal(completed.length >= 1, true, 'game:hand_completed was broadcast');
    const done = completed[completed.length - 1]!;
    assert.equal(done['handNumber'], 1);
    assert.equal(done['winnerId'], null, 'no single winner at a showdown');
    assert.ok(Array.isArray(done['payouts']) && (done['payouts'] as unknown[]).length > 0);

    // The stored hand is completed too: a fresh snapshot says so, and
    // the admin can deal the next hand (the table is not stuck).
    const alice = sockets.get('alice')!;
    const snap = await new Promise<Snapshot>((resolve) => {
      alice.once('game:state', (s: unknown) => resolve(s as Snapshot));
      void emitAck(alice, 'game:reconnect', { tableId: ctx.tableId });
    });
    assert.equal(snap.hand?.phase, 'hand-completed');
    const nextAck = await emitAck(admin, 'game:start_hand', { tableId: ctx.tableId });
    assert.equal(nextAck.ok, true, JSON.stringify(nextAck));
    assert.equal(nextAck['handNumber'], 2);
  } finally {
    for (const socket of sockets.values()) socket.close();
    server.close();
  }
});
