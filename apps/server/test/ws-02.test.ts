import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createDeck, createHand } from '@company-poker-club/poker-engine';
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

// WS-02 acceptance (gateway half — the live half runs against the real
// server binary; see docs/task-breakdown.md WS-02):
// - `game:start_hand` (admin only) deals a hand: the room gets
//   `game:hand_started` and every player gets a private `game:state`
//   with their own hole cards, never the deck;
// - `game:action` validates through the engine, stores the hand and
//   broadcasts `game:action_updated` (public view) to the whole table
//   room within the 200 ms target;
// - an illegal action is rejected with the engine's error code and
//   changes nothing;
// - replaying an idempotency key changes nothing (same ack + duplicate,
//   no second broadcast, no state change) — sequentially and when the
//   two submissions race each other;
// - an action that ends the hand early broadcasts `game:hand_completed`.

const SECRET = 'ws-02-test-secret';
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
  const dave = await loginOk(base, 'dave@company.com');
  const created = await fetch(`${base}/api/tournaments`, {
    method: 'POST',
    headers: { authorization: `Bearer ${admin.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'WS-02 Table' }),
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

/** Wait for the next occurrence of `event` on this socket. */
function awaitEvent(socket: Socket, event: string): Promise<Record<string, unknown>> {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no ${event} received`)), 5000);
    socket.once(event, (payload: Record<string, unknown>) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

/** Collect every occurrence of `event` on this socket into an array. */
function collectEvents(socket: Socket, event: string): Record<string, unknown>[] {
  const collected: Record<string, unknown>[] = [];
  socket.on(event, (payload: Record<string, unknown>) => {
    collected.push(payload);
  });
  return collected;
}

/** Join the table room on an already-connected socket. */
async function joinTable(socket: Socket, tableId: string): Promise<void> {
  const ack = await emitAck(socket, 'game:join_table', { tableId });
  assert.deepEqual(ack, { ok: true, tableId });
}

/** Narrow an unknown JSON value to a record (throws the test if it is not one). */
function asRecord(value: unknown): Record<string, unknown> {
  assert.equal(typeof value, 'object');
  assert.notEqual(value, null);
  return value as Record<string, unknown>;
}

/**
 * Seed a live hand with a fixed deck: alice is the dealer, bob posts the
 * SB (50), carol the BB (100), alice (UTG) acts first pre-flop.
 */
function seedHand(
  gameStates: InMemoryGameStateStore,
  tableId: string,
  players: { alice: LoginBody; bob: LoginBody; carol: LoginBody },
): void {
  const hand = createHand({
    players: [
      { id: players.alice.user.id, chips: 10000 },
      { id: players.bob.user.id, chips: 10000 },
      { id: players.carol.user.id, chips: 10000 },
    ],
    dealerIndex: 0,
    smallBlind: 50,
    bigBlind: 100,
    deck: createDeck(),
  });
  gameStates.setHand(tableId, hand);
}

test('WS-02: start_hand is admin-only and deals a hand to the whole room', async () => {
  const { server, base, gameStates } = await startTestServer();
  try {
    const { admin, alice, bob, carol, tableId } = await startTable(base);

    const adminSocket = connect(base, admin.token);
    const aliceSocket = connect(base, alice.token);
    const bobSocket = connect(base, bob.token);
    const carolSocket = connect(base, carol.token);
    for (const s of [adminSocket, aliceSocket, bobSocket, carolSocket]) await awaitConnect(s);
    try {
      for (const s of [adminSocket, aliceSocket, bobSocket, carolSocket]) {
        await joinTable(s, tableId);
      }

      // A player may not start a hand; an unknown table does not exist.
      const playerStart = await emitAck(aliceSocket, 'game:start_hand', { tableId });
      assert.equal(playerStart['ok'], false);
      assert.equal(playerStart['error'], 'forbidden');
      const unknownStart = await emitAck(adminSocket, 'game:start_hand', {
        tableId: 'no-such-table',
      });
      assert.equal(unknownStart['ok'], false);
      assert.equal(unknownStart['error'], 'table_not_found');

      // Admin starts: the room gets game:hand_started, each player gets
      // a private game:state with their own two hole cards.
      const startedPromises = [aliceSocket, bobSocket, carolSocket, adminSocket].map((s) =>
        awaitEvent(s, 'game:hand_started'),
      );
      const statePromises = [aliceSocket, bobSocket, carolSocket].map((s) =>
        awaitEvent(s, 'game:state'),
      );
      const ack = await emitAck(adminSocket, 'game:start_hand', { tableId });
      assert.equal(ack['ok'], true);
      assert.equal(ack['handNumber'], 1);
      const started = await Promise.all(startedPromises);
      for (const event of started) {
        assert.equal(event['tableId'], tableId);
        assert.equal(event['handNumber'], 1);
        assert.equal(asRecord(event['hand'])['phase'], 'pre-flop');
        assert.ok(!JSON.stringify(event).includes('"deck"'), 'hand_started must never contain the deck');
        assert.ok(!JSON.stringify(event).includes('"holeCards"'), 'public view has no hole cards');
      }
      const states = await Promise.all(statePromises);
      const seenCards: unknown[] = [];
      for (const snapshot of states) {
        const hand = asRecord(snapshot['hand']);
        assert.equal((hand['holeCards'] as unknown[]).length, 2);
        seenCards.push(...(hand['holeCards'] as unknown[]));
        assert.ok(!JSON.stringify(snapshot).includes('"deck"'));
      }
      // Three players, six distinct cards.
      assert.equal(new Set(seenCards.map((c) => JSON.stringify(c))).size, 6);
      assert.equal(gameStates.getHand(tableId)?.phase, 'pre-flop');

      // A second start while the hand is live is rejected.
      const again = await emitAck(adminSocket, 'game:start_hand', { tableId });
      assert.equal(again['ok'], false);
      assert.equal(again['error'], 'hand_in_progress');
    } finally {
      for (const s of [adminSocket, aliceSocket, bobSocket, carolSocket]) s.close();
    }
  } finally {
    server.close();
  }
});

test('WS-02: action broadcasts the public state to the whole room within 200 ms', async () => {
  const { server, base, gameStates } = await startTestServer();
  try {
    const { admin, alice, bob, carol, tableId } = await startTable(base);
    seedHand(gameStates, tableId, { alice, bob, carol });

    const adminSocket = connect(base, admin.token);
    const aliceSocket = connect(base, alice.token);
    const bobSocket = connect(base, bob.token);
    const carolSocket = connect(base, carol.token);
    for (const s of [adminSocket, aliceSocket, bobSocket, carolSocket]) await awaitConnect(s);
    try {
      for (const s of [adminSocket, aliceSocket, bobSocket, carolSocket]) {
        await joinTable(s, tableId);
      }

      // Everyone — including the actor's opponents and the admin
      // spectator — must see the update.
      const bobUpdate = awaitEvent(bobSocket, 'game:action_updated');
      const carolUpdate = awaitEvent(carolSocket, 'game:action_updated');
      const adminUpdate = awaitEvent(adminSocket, 'game:action_updated');
      const aliceUpdate = awaitEvent(aliceSocket, 'game:action_updated');
      const startedAt = Date.now();
      const ack = await emitAck(aliceSocket, 'game:action', {
        tableId,
        action: 'call',
        idempotencyKey: randomUUID(),
      });
      assert.deepEqual(ack, {
        ok: true,
        tableId,
        handNumber: 1,
        action: { playerId: alice.user.id, type: 'call' },
      });
      const updates = await Promise.all([bobUpdate, carolUpdate, adminUpdate, aliceUpdate]);
      const latencyMs = Date.now() - startedAt;
      assert.ok(latencyMs < 200, `broadcast took ${latencyMs} ms (target < 200 ms)`);
      for (const update of updates) {
        assert.equal(update['tableId'], tableId);
        assert.equal(update['handNumber'], 1);
        assert.deepEqual(update['action'], { playerId: alice.user.id, type: 'call' });
        const hand = asRecord(update['hand']);
        assert.equal(hand['phase'], 'pre-flop');
        assert.equal(hand['pot'], 250); // blinds 50 + 100, alice called 100
        assert.equal(hand['toActPlayerId'], bob.user.id);
        assert.ok(!JSON.stringify(update).includes('"deck"'), 'broadcast must never contain the deck');
        assert.ok(
          !JSON.stringify(update).includes('"holeCards"'),
          'broadcast must never contain hole cards',
        );
      }

      // The hand plays on: bob calls, carol checks, the flop is dealt.
      await emitAck(bobSocket, 'game:action', {
        tableId,
        action: 'call',
        idempotencyKey: randomUUID(),
      });
      const flopUpdate = awaitEvent(bobSocket, 'game:action_updated');
      await emitAck(carolSocket, 'game:action', {
        tableId,
        action: 'check',
        idempotencyKey: randomUUID(),
      });
      const flop = await flopUpdate;
      const flopHand = asRecord(flop['hand']);
      assert.equal(flopHand['phase'], 'flop');
      assert.equal((flopHand['board'] as unknown[]).length, 3);
      assert.equal(flopHand['toActPlayerId'], bob.user.id);
    } finally {
      for (const s of [adminSocket, aliceSocket, bobSocket, carolSocket]) s.close();
    }
  } finally {
    server.close();
  }
});

/** Wait until `check()` is true (polling), for asserting on broadcasts that arrive after an ack. */
function waitFor(check: () => boolean, what: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const startedAt = Date.now();
    const timer = setInterval(() => {
      if (check()) {
        clearInterval(timer);
        resolve();
        return;
      }
      if (Date.now() - startedAt > 5000) {
        clearInterval(timer);
        reject(new Error(`timed out waiting for ${what}`));
      }
    }, 5);
  });
}

test('WS-02: illegal actions are rejected with the engine code and change nothing', async () => {
  const { server, base, gameStates } = await startTestServer();
  try {
    const { alice, bob, carol, tableId } = await startTable(base);
    seedHand(gameStates, tableId, { alice, bob, carol });

    const aliceSocket = connect(base, alice.token);
    const bobSocket = connect(base, bob.token);
    const carolSocket = connect(base, carol.token);
    for (const s of [aliceSocket, bobSocket, carolSocket]) await awaitConnect(s);
    try {
      for (const s of [aliceSocket, bobSocket, carolSocket]) await joinTable(s, tableId);
      const bobUpdates = collectEvents(bobSocket, 'game:action_updated');

      // UTG cannot check into a bet, carol cannot act out of turn, a
      // bet needs an amount, a bet cannot open when a bet is already on
      // the table, and a raise must clear the minimum (and the stack).
      const check = await emitAck(aliceSocket, 'game:action', {
        tableId,
        action: 'check',
        idempotencyKey: randomUUID(),
      });
      assert.equal(check['ok'], false);
      assert.equal(check['error'], 'illegal_check');
      const outOfTurn = await emitAck(carolSocket, 'game:action', {
        tableId,
        action: 'call',
        idempotencyKey: randomUUID(),
      });
      assert.equal(outOfTurn['ok'], false);
      assert.equal(outOfTurn['error'], 'not_your_turn');
      const noAmount = await emitAck(aliceSocket, 'game:action', {
        tableId,
        action: 'bet',
        idempotencyKey: randomUUID(),
      });
      assert.equal(noAmount['ok'], false);
      assert.equal(noAmount['error'], 'invalid_amount');
      const betFacingBet = await emitAck(aliceSocket, 'game:action', {
        tableId,
        action: 'bet',
        amount: 50,
        idempotencyKey: randomUUID(),
      });
      assert.equal(betFacingBet['ok'], false);
      assert.equal(betFacingBet['error'], 'illegal_bet');
      const tooBig = await emitAck(aliceSocket, 'game:action', {
        tableId,
        action: 'raise',
        amount: 100000,
        idempotencyKey: randomUUID(),
      });
      assert.equal(tooBig['ok'], false);
      assert.equal(tooBig['error'], 'amount_exceeds_stack');
      const smallRaise = await emitAck(aliceSocket, 'game:action', {
        tableId,
        action: 'raise',
        amount: 150,
        idempotencyKey: randomUUID(),
      });
      assert.equal(smallRaise['ok'], false);
      assert.equal(smallRaise['error'], 'raise_too_small');
      assert.equal(bobUpdates.length, 0);

      // None of the failures changed the hand: the first legal action
      // still sees the blinds-only pot of 150.
      const ack = await emitAck(aliceSocket, 'game:action', {
        tableId,
        action: 'call',
        idempotencyKey: randomUUID(),
      });
      assert.equal(ack['ok'], true);
      await waitFor(() => bobUpdates.length === 1, 'the call broadcast');
      assert.equal(asRecord(bobUpdates[0]!['hand'])['pot'], 250);

      // Play to the flop: bob calls, carol checks.
      await emitAck(bobSocket, 'game:action', {
        tableId,
        action: 'call',
        idempotencyKey: randomUUID(),
      });
      await emitAck(carolSocket, 'game:action', {
        tableId,
        action: 'check',
        idempotencyKey: randomUUID(),
      });
      await waitFor(() => bobUpdates.length === 3, 'the flop broadcasts');
      assert.equal(asRecord(bobUpdates[2]!['hand'])['phase'], 'flop');

      // On the flop there is no bet: a bet below the big blind is too small.
      const smallBet = await emitAck(bobSocket, 'game:action', {
        tableId,
        action: 'bet',
        amount: 50,
        idempotencyKey: randomUUID(),
      });
      assert.equal(smallBet['ok'], false);
      assert.equal(smallBet['error'], 'bet_too_small');
      assert.equal(bobUpdates.length, 3);

      // Bob's legal opening bet sees the unchanged 300 pot.
      const betAck = await emitAck(bobSocket, 'game:action', {
        tableId,
        action: 'bet',
        amount: 100,
        idempotencyKey: randomUUID(),
      });
      assert.equal(betAck['ok'], true);
      await waitFor(() => bobUpdates.length === 4, 'the bet broadcast');
      assert.equal(asRecord(bobUpdates[3]!['hand'])['pot'], 400);
    } finally {
      for (const s of [aliceSocket, bobSocket, carolSocket]) s.close();
    }
  } finally {
    server.close();
  }
});

test('WS-02: replaying an idempotency key changes nothing, sequentially and concurrently', async () => {
  const { server, base, gameStates } = await startTestServer();
  try {
    const { alice, bob, carol, tableId } = await startTable(base);
    seedHand(gameStates, tableId, { alice, bob, carol });

    const aliceSocket = connect(base, alice.token);
    const bobSocket = connect(base, bob.token);
    const carolSocket = connect(base, carol.token);
    for (const s of [aliceSocket, bobSocket, carolSocket]) await awaitConnect(s);
    try {
      for (const s of [aliceSocket, bobSocket, carolSocket]) await joinTable(s, tableId);
      const bobUpdates = collectEvents(bobSocket, 'game:action_updated');

      // Sequential replay: same key, same action.
      const key = randomUUID();
      const first = await emitAck(aliceSocket, 'game:action', {
        tableId,
        action: 'call',
        idempotencyKey: key,
      });
      assert.equal(first['ok'], true);
      await waitFor(() => bobUpdates.length === 1, 'the first call broadcast');
      const replay = await emitAck(aliceSocket, 'game:action', {
        tableId,
        action: 'call',
        idempotencyKey: key,
      });
      assert.equal(replay['ok'], true);
      assert.equal(replay['duplicate'], true);
      assert.deepEqual(replay['action'], { playerId: alice.user.id, type: 'call' });
      assert.equal(bobUpdates.length, 1);

      // Same key with a *different* action is still the same submission:
      // it must not apply the raise.
      const replayOther = await emitAck(aliceSocket, 'game:action', {
        tableId,
        action: 'raise',
        amount: 500,
        idempotencyKey: key,
      });
      assert.equal(replayOther['ok'], true);
      assert.equal(replayOther['duplicate'], true);
      assert.equal(bobUpdates.length, 1);
      assert.equal(gameStates.getHand(tableId)?.betting?.pot, 250);

      // Concurrent replay: two submissions with the same key race each
      // other. Exactly one applies; the other is a duplicate.
      const raceKey = randomUUID();
      const [one, two] = await Promise.all([
        emitAck(bobSocket, 'game:action', {
          tableId,
          action: 'call',
          idempotencyKey: raceKey,
        }),
        emitAck(bobSocket, 'game:action', {
          tableId,
          action: 'call',
          idempotencyKey: raceKey,
        }),
      ]);
      const applied = [one, two].filter((r) => r['duplicate'] !== true);
      const duplicates = [one, two].filter((r) => r['duplicate'] === true);
      assert.equal(applied.length, 1);
      assert.equal(duplicates.length, 1);
      assert.equal(applied[0]!['ok'], true);
      // Bob called 50 once: pot 300, exactly one more broadcast.
      await waitFor(() => bobUpdates.length === 2, 'the race broadcast');
      assert.equal(gameStates.getHand(tableId)?.betting?.pot, 300);

      // A fresh key is evaluated fresh: bob has already acted, so a
      // second call from him is out of turn.
      const fresh = await emitAck(bobSocket, 'game:action', {
        tableId,
        action: 'call',
        idempotencyKey: randomUUID(),
      });
      assert.equal(fresh['ok'], false);
      assert.equal(fresh['error'], 'not_your_turn');
      assert.equal(bobUpdates.length, 2);
    } finally {
      for (const s of [aliceSocket, bobSocket, carolSocket]) s.close();
    }
  } finally {
    server.close();
  }
});

test('WS-02: action payload validation and permission errors', async () => {
  const { server, base, gameStates } = await startTestServer();
  try {
    const { admin, alice, bob, carol, dave, tableId } = await startTable(base);
    seedHand(gameStates, tableId, { alice, bob, carol });

    const adminSocket = connect(base, admin.token);
    const aliceSocket = connect(base, alice.token);
    const daveSocket = connect(base, dave.token);
    for (const s of [adminSocket, aliceSocket, daveSocket]) await awaitConnect(s);
    try {
      await joinTable(adminSocket, tableId);
      await joinTable(aliceSocket, tableId);
      // Dave never joins: he is not seated at this table.

      const missingKey = await emitAck(aliceSocket, 'game:action', {
        tableId,
        action: 'call',
      });
      assert.equal(missingKey['ok'], false);
      assert.equal(missingKey['error'], 'invalid_payload');
      const badAction = await emitAck(aliceSocket, 'game:action', {
        tableId,
        action: 'shove',
        idempotencyKey: randomUUID(),
      });
      assert.equal(badAction['ok'], false);
      assert.equal(badAction['error'], 'invalid_payload');
      const stringAmount = await emitAck(aliceSocket, 'game:action', {
        tableId,
        action: 'bet',
        amount: '200',
        idempotencyKey: randomUUID(),
      });
      assert.equal(stringAmount['ok'], false);
      assert.equal(stringAmount['error'], 'invalid_payload');
      const unknownTable = await emitAck(aliceSocket, 'game:action', {
        tableId: 'no-such-table',
        action: 'call',
        idempotencyKey: randomUUID(),
      });
      assert.equal(unknownTable['ok'], false);
      assert.equal(unknownTable['error'], 'table_not_found');
      const stranger = await emitAck(daveSocket, 'game:action', {
        tableId,
        action: 'call',
        idempotencyKey: randomUUID(),
      });
      assert.equal(stranger['ok'], false);
      assert.equal(stranger['error'], 'not_seated');
      const spectator = await emitAck(adminSocket, 'game:action', {
        tableId,
        action: 'call',
        idempotencyKey: randomUUID(),
      });
      assert.equal(spectator['ok'], false);
      assert.equal(spectator['error'], 'not_seated');
      const wrongHand = await emitAck(aliceSocket, 'game:action', {
        tableId,
        action: 'call',
        handId: '2',
        idempotencyKey: randomUUID(),
      });
      assert.equal(wrongHand['ok'], false);
      assert.equal(wrongHand['error'], 'hand_mismatch');
      // The matching handId is accepted.
      const matchingHand = await emitAck(aliceSocket, 'game:action', {
        tableId,
        action: 'call',
        handId: '1',
        idempotencyKey: randomUUID(),
      });
      assert.equal(matchingHand['ok'], true);
    } finally {
      for (const s of [adminSocket, aliceSocket, daveSocket]) s.close();
    }
  } finally {
    server.close();
  }
});

test('WS-02: action with no live hand is rejected', async () => {
  const { server, base } = await startTestServer();
  try {
    const { alice, tableId } = await startTable(base);
    const aliceSocket = connect(base, alice.token);
    await awaitConnect(aliceSocket);
    try {
      await joinTable(aliceSocket, tableId);
      const noHand = await emitAck(aliceSocket, 'game:action', {
        tableId,
        action: 'call',
        idempotencyKey: randomUUID(),
      });
      assert.equal(noHand['ok'], false);
      assert.equal(noHand['error'], 'no_hand');
    } finally {
      aliceSocket.close();
    }
  } finally {
    server.close();
  }
});

test('WS-02: folds ending the hand broadcast hand_completed; next hand reuses keys freely', async () => {
  const { server, base, gameStates } = await startTestServer();
  try {
    const { admin, alice, bob, carol, tableId } = await startTable(base);
    seedHand(gameStates, tableId, { alice, bob, carol });

    const adminSocket = connect(base, admin.token);
    const aliceSocket = connect(base, alice.token);
    const bobSocket = connect(base, bob.token);
    const carolSocket = connect(base, carol.token);
    for (const s of [adminSocket, aliceSocket, bobSocket, carolSocket]) await awaitConnect(s);
    try {
      for (const s of [adminSocket, aliceSocket, bobSocket, carolSocket]) {
        await joinTable(s, tableId);
      }
      const carolCompleted = awaitEvent(carolSocket, 'game:hand_completed');
      const bobCompleted = awaitEvent(bobSocket, 'game:hand_completed');

      const aliceKey = randomUUID();
      await emitAck(aliceSocket, 'game:action', {
        tableId,
        action: 'fold',
        idempotencyKey: aliceKey,
      });
      const bobAck = await emitAck(bobSocket, 'game:action', {
        tableId,
        action: 'fold',
        idempotencyKey: randomUUID(),
      });
      assert.equal(bobAck['ok'], true);
      // Carol (BB) takes the blinds: 50 + 100.
      const completed = await Promise.all([carolCompleted, bobCompleted]);
      for (const event of completed) {
        assert.equal(event['tableId'], tableId);
        assert.equal(event['handNumber'], 1);
        assert.equal(event['winnerId'], carol.user.id);
        assert.deepEqual(event['payouts'], [{ playerId: carol.user.id, amount: 150 }]);
        assert.equal(asRecord(event['hand'])['phase'], 'hand-completed');
      }
      assert.equal(gameStates.getHand(tableId)?.phase, 'hand-completed');

      // The next hand: button advances to bob, carol is SB, alice is BB.
      const started = awaitEvent(carolSocket, 'game:hand_started');
      const nextAck = await emitAck(adminSocket, 'game:start_hand', { tableId });
      assert.equal(nextAck['ok'], true);
      assert.equal(nextAck['handNumber'], 2);
      const startedEvent = await started;
      assert.equal(asRecord(startedEvent['hand'])['dealerIndex'], 1);
      assert.equal(asRecord(startedEvent['hand'])['toActPlayerId'], bob.user.id);

      // Alice's key from hand 1 is scoped to hand 1: replaying it in
      // hand 2 is evaluated fresh (and fails — UTG is bob, not alice),
      // not answered as a duplicate.
      const replay = await emitAck(aliceSocket, 'game:action', {
        tableId,
        action: 'fold',
        idempotencyKey: aliceKey,
      });
      assert.equal(replay['ok'], false);
      assert.equal(replay['error'], 'not_your_turn');
      assert.equal(replay['duplicate'], undefined);
    } finally {
      for (const s of [adminSocket, aliceSocket, bobSocket, carolSocket]) s.close();
    }
  } finally {
    server.close();
  }
});
