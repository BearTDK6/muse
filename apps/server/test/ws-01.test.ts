import assert from 'node:assert/strict';
import test from 'node:test';
import { createDeck, createHand, privateHandView } from '@company-poker-club/poker-engine';
import { io, type Socket } from 'socket.io-client';
import { InMemoryAuditLogStore } from '../src/audit.ts';
import { parseAllowedEmails, signJwt } from '../src/auth.ts';
import { InMemoryGameStateStore } from '../src/game-state.ts';
import { InMemoryRegistrationStore } from '../src/registrations.ts';
import { createAppServer } from '../src/server.ts';
import { InMemoryTableStore } from '../src/tables.ts';
import { InMemoryTournamentStore } from '../src/tournaments.ts';
import { InMemoryUserStore } from '../src/users.ts';

// WS-01 acceptance (gateway half — the live half runs against the real
// server binary; see docs/task-breakdown.md WS-01):
// - a socket with no/invalid/expired JWT is rejected on connect;
// - a registered player joins the tournament room and their table room
//   and receives a `game:state` snapshot;
// - the snapshot shows only the joining player's own hole cards —
//   never another player's, never the deck.

const SECRET = 'ws-01-test-secret';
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
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  if (typeof address !== 'object' || !address) throw new Error('server did not bind');
  const base = `http://127.0.0.1:${address.port}`;
  await users.create({ email: 'admin@company.com', fullName: 'Admin', role: 'ADMIN' });
  return { server, users, tournaments, registrations, tables, gameStates, base };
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
  const dave = await loginOk(base, 'dave@company.com');
  const created = await fetch(`${base}/api/tournaments`, {
    method: 'POST',
    headers: { authorization: `Bearer ${admin.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'WS-01 Table' }),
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
  return { admin, alice, bob, carol, dave, tournamentId: tournament.id, tableId: tables.tables[0]!.id };
}

function connect(base: string, token?: string): Socket {
  return io(base, {
    auth: token === undefined ? {} : { token },
    transports: ['websocket'],
    reconnection: false,
  });
}

function awaitConnect(socket: Socket): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', (err: Error) => reject(new Error(`connect_error: ${err.message}`)));
  });
}

function awaitConnectError(socket: Socket): Promise<Error> {
  return new Promise<Error>((resolve, reject) => {
    socket.once('connect', () => reject(new Error('connected, expected rejection')));
    socket.once('connect_error', (err: Error) => resolve(err));
  });
}

/** Emit with an ack; resolves with whatever the server answers. */
function emitAck(socket: Socket, event: string, payload: unknown): Promise<Record<string, unknown>> {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no ack for ${event}`)), 5000);
    socket.emit(event, payload, (result: unknown) => {
      clearTimeout(timer);
      resolve(result as Record<string, unknown>);
    });
  });
}

/** Wait for the next `game:state` on this socket. */
function awaitGameState(socket: Socket): Promise<Record<string, unknown>> {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no game:state received')), 5000);
    socket.once('game:state', (snapshot: Record<string, unknown>) => {
      clearTimeout(timer);
      resolve(snapshot);
    });
  });
}

/** Narrow an unknown JSON value to a record (throws the test if it is not one). */
function asRecord(value: unknown): Record<string, unknown> {
  assert.equal(typeof value, 'object');
  assert.notEqual(value, null);
  return value as Record<string, unknown>;
}

test('WS-01: socket without a token is rejected on connect', async () => {
  const { server, base } = await startTestServer();
  try {
    const socket = connect(base);
    const err = await awaitConnectError(socket);
    assert.equal(err.message, 'unauthorized');
    socket.close();
  } finally {
    server.close();
  }
});

test('WS-01: socket with a bad or expired token is rejected on connect', async () => {
  const { server, base } = await startTestServer();
  try {
    const bad = connect(base, 'not-a-jwt');
    assert.equal((await awaitConnectError(bad)).message, 'unauthorized');
    bad.close();

    const expired = signJwt(
      { sub: 'x', email: 'alice@company.com', role: 'PLAYER' },
      SECRET,
      -10,
    );
    const expiredSocket = connect(base, expired);
    assert.equal((await awaitConnectError(expiredSocket)).message, 'unauthorized');
    expiredSocket.close();

    const wrongSecret = signJwt(
      { sub: 'x', email: 'alice@company.com', role: 'PLAYER' },
      'another-secret',
      3600,
    );
    const wrongSocket = connect(base, wrongSecret);
    assert.equal((await awaitConnectError(wrongSocket)).message, 'unauthorized');
    wrongSocket.close();
  } finally {
    server.close();
  }
});

test('WS-01: registered player joins tournament room; stranger and unknown id are refused', async () => {
  const { server, base } = await startTestServer();
  try {
    const { alice, dave, tournamentId } = await startTable(base);

    const aliceSocket = connect(base, alice.token);
    await awaitConnect(aliceSocket);
    try {
      assert.deepEqual(await emitAck(aliceSocket, 'tournament:join', { tournamentId }), {
        ok: true,
        tournamentId,
      });
    } finally {
      aliceSocket.close();
    }

    const daveSocket = connect(base, dave.token);
    await awaitConnect(daveSocket);
    try {
      const refused = await emitAck(daveSocket, 'tournament:join', { tournamentId });
      assert.equal(refused['ok'], false);
      assert.equal(refused['error'], 'not_registered');
    } finally {
      daveSocket.close();
    }

    const unknownSocket = connect(base, alice.token);
    await awaitConnect(unknownSocket);
    try {
      const refused = await emitAck(unknownSocket, 'tournament:join', {
        tournamentId: 'no-such-tournament',
      });
      assert.equal(refused['ok'], false);
      assert.equal(refused['error'], 'tournament_not_found');
    } finally {
      unknownSocket.close();
    }
  } finally {
    server.close();
  }
});

test('WS-01: join_table validates the table and the seat, then sends a snapshot', async () => {
  const { server, base } = await startTestServer();
  try {
    const { alice, dave, tableId } = await startTable(base);

    const daveSocket = connect(base, dave.token);
    await awaitConnect(daveSocket);
    try {
      const refused = await emitAck(daveSocket, 'game:join_table', { tableId });
      assert.equal(refused['ok'], false);
      assert.equal(refused['error'], 'not_seated');
    } finally {
      daveSocket.close();
    }

    const aliceSocket = connect(base, alice.token);
    await awaitConnect(aliceSocket);
    try {
      const statePromise = awaitGameState(aliceSocket);
      const ack = await emitAck(aliceSocket, 'game:join_table', { tableId });
      assert.deepEqual(ack, { ok: true, tableId });
      const snapshot = await statePromise;
      assert.equal(asRecord(snapshot['table'])['id'], tableId);
      assert.equal(snapshot['hand'], null);
      assert.equal((asRecord(snapshot['table'])['seats'] as unknown[]).length, 3);
      assert.equal(typeof snapshot['serverTime'], 'string');

      const unknown = await emitAck(aliceSocket, 'game:join_table', { tableId: 'no-such-table' });
      assert.equal(unknown['ok'], false);
      assert.equal(unknown['error'], 'table_not_found');

      const left = await emitAck(aliceSocket, 'game:leave_table', { tableId });
      assert.deepEqual(left, { ok: true, tableId });
    } finally {
      aliceSocket.close();
    }
  } finally {
    server.close();
  }
});

test('WS-01: snapshot shows only the joining player’s own hole cards, never the deck', async () => {
  const { server, base, gameStates } = await startTestServer();
  try {
    const { alice, bob, carol, tableId } = await startTable(base);

    // Seed a live hand with a fixed deck so the hole cards are known.
    const hand = createHand({
      players: [
        { id: alice.user.id, chips: 10000 },
        { id: bob.user.id, chips: 10000 },
        { id: carol.user.id, chips: 10000 },
      ],
      dealerIndex: 0,
      smallBlind: 50,
      bigBlind: 100,
      deck: createDeck(),
    });
    gameStates.setHand(tableId, hand);
    const aliceCards = privateHandView(hand, alice.user.id).holeCards;
    const bobCards = privateHandView(hand, bob.user.id).holeCards;
    assert.ok(aliceCards && bobCards);
    assert.notDeepEqual(aliceCards, bobCards);

    const aliceSocket = connect(base, alice.token);
    await awaitConnect(aliceSocket);
    try {
      const statePromise = awaitGameState(aliceSocket);
      await emitAck(aliceSocket, 'game:join_table', { tableId });
      const snapshot = await statePromise;
      // Own cards present, exactly.
      const aliceHand = asRecord(snapshot['hand']);
      assert.deepEqual(aliceHand['holeCards'], JSON.parse(JSON.stringify(aliceCards)));
      // No other player's cards anywhere in the snapshot.
      const flat = JSON.stringify(snapshot);
      assert.ok(!flat.includes('"deck"'), 'snapshot must never contain the deck');
      for (const card of bobCards) {
        assert.ok(
          !flat.includes(JSON.stringify(card)),
          `snapshot leaked bob's card ${JSON.stringify(card)}`,
        );
      }
      // Public player rows carry no hole cards at all — only a flag.
      for (const row of aliceHand['players'] as Record<string, unknown>[]) {
        assert.equal('holeCards' in row, false);
        assert.equal(row['hasHoleCards'], true);
      }
      // The board and pot are public.
      assert.ok(Array.isArray(aliceHand['board']));
      assert.equal(typeof aliceHand['pot'], 'number');
    } finally {
      aliceSocket.close();
    }

    // Bob's socket sees bob's cards — and not alice's.
    const bobSocket = connect(base, bob.token);
    await awaitConnect(bobSocket);
    try {
      const statePromise = awaitGameState(bobSocket);
      await emitAck(bobSocket, 'game:join_table', { tableId });
      const snapshot = await statePromise;
      assert.deepEqual(asRecord(snapshot['hand'])['holeCards'], JSON.parse(JSON.stringify(bobCards)));
      const flat = JSON.stringify(snapshot);
      for (const card of aliceCards) {
        assert.ok(!flat.includes(JSON.stringify(card)), `snapshot leaked alice's card`);
      }
    } finally {
      bobSocket.close();
    }
  } finally {
    server.close();
  }
});

test('WS-01: admin may join a table as spectator and sees no hole cards', async () => {
  const { server, base, gameStates } = await startTestServer();
  try {
    const { admin, alice, bob, carol, tableId } = await startTable(base);
    const hand = createHand({
      players: [
        { id: alice.user.id, chips: 10000 },
        { id: bob.user.id, chips: 10000 },
        { id: carol.user.id, chips: 10000 },
      ],
      dealerIndex: 0,
      smallBlind: 50,
      bigBlind: 100,
      deck: createDeck(),
    });
    gameStates.setHand(tableId, hand);

    const adminSocket = connect(base, admin.token);
    await awaitConnect(adminSocket);
    try {
      const statePromise = awaitGameState(adminSocket);
      const ack = await emitAck(adminSocket, 'game:join_table', { tableId });
      assert.deepEqual(ack, { ok: true, tableId });
      const snapshot = await statePromise;
      assert.equal(asRecord(snapshot['hand'])['holeCards'], null);
      assert.ok(!JSON.stringify(snapshot).includes('"deck"'));
    } finally {
      adminSocket.close();
    }
  } finally {
    server.close();
  }
});
