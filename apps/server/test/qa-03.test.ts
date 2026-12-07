import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createDeck, shuffleDeck } from '@company-poker-club/poker-engine';
import { io, type Socket } from 'socket.io-client';
import { InMemoryAuditLogStore } from '../src/audit.ts';
import { parseAllowedEmails, signJwt } from '../src/auth.ts';
import { InMemoryGameStateStore } from '../src/game-state.ts';
import { InMemoryRegistrationStore } from '../src/registrations.ts';
import { createAppServer } from '../src/server.ts';
import { InMemoryTableStore } from '../src/tables.ts';
import { InMemoryTournamentStore } from '../src/tournaments.ts';
import { InMemoryUserStore } from '../src/users.ts';

// QA-03 — security review test pack (PRD §10 checklist, docs/task-breakdown.md).
//
// Every row of the PRD §10 table is covered by a test here, by an earlier
// suite (named in the mapping), or is a deployment property the test pack
// cannot observe (named at the end):
// - Authentication (JWT secure): token checks below (missing / malformed /
//   wrong secret / expired / tampered / unknown user / disabled account).
// - Authorization (RBAC): the admin-guard matrix below; REST role checks
//   read the role from the database (server.ts `authenticate`).
// - WebSocket (session + room permissions): connect + room tests below.
// - Game logic (server authoritative): injected-field action test below —
//   the client cannot set chips, the deck, or another player's identity;
//   the engine validates every action (betting/hand/pots suites).
// - Card randomness (CSPRNG): shuffle distribution test below; the
//   shuffle itself uses node:crypto `randomInt` (cards.ts).
// - Data (TLS in transit, encryption at rest): deployment property —
//   not observable from this test pack; see the QA-03 follow-up issue
//   for the production checklist (TLS termination, JWT_SECRET via
//   secret manager instead of the dev default).
// - Database (parameterized queries / ORM): Prisma is the only store
//   behind `db.ts`; no string-built SQL exists in the server. The
//   migration suites (migration-db0*.test.ts) cover the schema.
// - Chat (rate limiting + sanitization): chat tests below; the length
//   cap, mute and rate limit were implemented in CHAT-01/CHAT-02.
// - Admin (audit log): audit tests below; lifecycle audit rows
//   (start/begin/pause/resume/cancel, user disable/enable) are also
//   asserted in auth-03 / trn-04 / trn-05.
// - Anti-cheat (client cannot decide results): the action +
//   no-mutation tests below; idempotency/replay is covered by ws-02,
//   and the full-tournament completion audit row (`tournament.complete`,
//   actor `system`) is asserted in lb-01.test.ts.
// - No plain-text passwords: there is no password at all — login is
//   company-email whitelist only (auth-01.test.ts) and the User table
//   has no password column (migration-db01.test.ts).
// - CORS: intentionally NOT asserted here — the gateway currently runs
//   `cors: { origin: true }` (WS-01 follow-up); the finding is filed as
//   a GitHub issue from the QA-03 run instead of silently passing.
//
// Findings fixed during this dev run (see docs/task-breakdown.md QA-03):
// 1. A disabled account's pre-disable JWT stayed valid for its full
//    lifetime on every REST endpoint and on WS connect. Fixed: REST
//    `authenticate` and the WS middleware resolve the user from the
//    store and reject DISABLED accounts; the WS role now comes from the
//    database, not the token payload.
// 2. Admin game-state changes without an audit row: tournament create,
//    tournament edit, chat mute/unmute. Fixed: audit rows
//    `tournament.create` / `tournament.update` / `chat.mute` /
//    `chat.unmute` (best-effort in the gateway, like the completion row).

const SECRET = 'qa-03-test-secret';
const EMAILS =
  'admin@company.com,alice@company.com,bob@company.com,carol@company.com,dave@company.com,eve@company.com,frank@company.com,grace@company.com';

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
  return { server, users, audit, tournaments, registrations, tables, gameStates, base };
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

async function authed(
  base: string,
  token: string | null,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  return fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      'content-type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function postOk(base: string, token: string, path: string, body?: unknown) {
  const res = await authed(base, token, 'POST', path, body);
  assert.ok(res.status === 200 || res.status === 201, `${path} -> ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

/** A started tournament with one 3-seat table (alice, bob, carol). Dave is not registered. */
async function startTable(base: string) {
  const admin = await loginOk(base, 'admin@company.com');
  const alice = await loginOk(base, 'alice@company.com');
  const bob = await loginOk(base, 'bob@company.com');
  const carol = await loginOk(base, 'carol@company.com');
  const dave = await loginOk(base, 'dave@company.com');
  const created = await fetch(`${base}/api/tournaments`, {
    method: 'POST',
    headers: { authorization: `Bearer ${admin.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'QA-03 Table' }),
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

/** A second started tournament (eve, frank, grace) for cross-tournament room checks. */
async function startSecondTable(base: string, admin: LoginBody) {
  const eve = await loginOk(base, 'eve@company.com');
  const frank = await loginOk(base, 'frank@company.com');
  const grace = await loginOk(base, 'grace@company.com');
  const created = await fetch(`${base}/api/tournaments`, {
    method: 'POST',
    headers: { authorization: `Bearer ${admin.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'QA-03 Second Table' }),
  });
  assert.equal(created.status, 201);
  const tournament = (await created.json()) as { id: string };
  for (const p of [eve, frank, grace]) {
    await postOk(base, p.token, `/api/tournaments/${tournament.id}/register`);
  }
  await postOk(base, admin.token, `/api/admin/tournaments/${tournament.id}/start`);
  const listRes = await fetch(`${base}/api/tournaments/${tournament.id}/tables`, {
    headers: { authorization: `Bearer ${admin.token}` },
  });
  const tables = (await listRes.json()) as { tables: { id: string }[] };
  return { eve, frank, grace, tournamentId: tournament.id, tableId: tables.tables[0]!.id };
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
    const timer = setTimeout(() => reject(new Error('no connect_error received')), 5000);
    socket.once('connect_error', (err: Error) => {
      clearTimeout(timer);
      resolve(err);
    });
    socket.once('connect', () => {
      clearTimeout(timer);
      reject(new Error('connected, expected connect_error'));
    });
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

function awaitEvent(socket: Socket, event: string): Promise<Record<string, unknown>> {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no ${event} received`)), 5000);
    socket.once(event, (payload: Record<string, unknown>) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

function collectEvents(socket: Socket, event: string): Record<string, unknown>[] {
  const collected: Record<string, unknown>[] = [];
  socket.on(event, (payload: Record<string, unknown>) => {
    collected.push(payload);
  });
  return collected;
}

async function joinTable(socket: Socket, tableId: string): Promise<Record<string, unknown>> {
  const statePromise = awaitEvent(socket, 'game:state');
  const ack = await emitAck(socket, 'game:join_table', { tableId });
  assert.deepEqual(ack, { ok: true, tableId });
  return statePromise;
}

function asRecord(value: unknown): Record<string, unknown> {
  assert.equal(typeof value, 'object');
  assert.notEqual(value, null);
  return value as Record<string, unknown>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// --- Authentication ----------------------------------------------------------

test('QA-03: auth — missing/malformed/wrong-secret/expired/tampered tokens are 401', async () => {
  const { server, base } = await startTestServer();
  try {
    const noToken = await fetch(`${base}/api/users/me`);
    assert.equal(noToken.status, 401);

    const malformed = await authed(base, 'not-a-jwt', 'GET', '/api/users/me');
    assert.equal(malformed.status, 401);

    const alice = await loginOk(base, 'alice@company.com');
    const wrongSecret = signJwt(
      { sub: alice.user.id, email: 'alice@company.com', role: 'PLAYER' },
      'another-secret',
      3600,
    );
    assert.equal((await authed(base, wrongSecret, 'GET', '/api/users/me')).status, 401);

    const expired = signJwt(
      { sub: alice.user.id, email: 'alice@company.com', role: 'PLAYER' },
      SECRET,
      -10,
    );
    assert.equal((await authed(base, expired, 'GET', '/api/users/me')).status, 401);

    // Tamper with the payload segment of a valid token: the signature
    // no longer matches, so the token must be rejected.
    const parts = alice.token.split('.');
    const tamperedPayload = `${parts[0]}.${parts[1]!.slice(0, -1)}${parts[1]!.endsWith('A') ? 'B' : 'A'}.${parts[2]}`;
    assert.equal((await authed(base, tamperedPayload, 'GET', '/api/users/me')).status, 401);

    // A token with no Bearer scheme is not accepted either.
    const noScheme = await fetch(`${base}/api/users/me`, {
      headers: { authorization: alice.token },
    });
    assert.equal(noScheme.status, 401);

    // Non-whitelisted email cannot log in at all.
    const outsider = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'mallory@evil.com' }),
    });
    assert.equal(outsider.status, 403);
    assert.equal(((await outsider.json()) as Record<string, unknown>)['error'], 'not_whitelisted');
  } finally {
    server.close();
  }
});

test('QA-03: auth — a disabled account’s pre-disable token stops working (REST + WS)', async () => {
  const { server, users, base } = await startTestServer();
  try {
    const bob = await loginOk(base, 'bob@company.com');
    assert.equal((await authed(base, bob.token, 'GET', '/api/users/me')).status, 200);

    await users.updateStatus(bob.user.id, 'DISABLED');

    // The token issued before the disable no longer works anywhere.
    assert.equal((await authed(base, bob.token, 'GET', '/api/users/me')).status, 401);
    assert.equal((await authed(base, bob.token, 'GET', '/api/tournaments')).status, 401);
    const socket = connect(base, bob.token);
    assert.equal((await awaitConnectError(socket)).message, 'unauthorized');
    socket.close();

    // Re-enabling restores the same token: revocation is the status,
    // not a token blacklist.
    await users.updateStatus(bob.user.id, 'ACTIVE');
    assert.equal((await authed(base, bob.token, 'GET', '/api/users/me')).status, 200);
    const socket2 = connect(base, bob.token);
    await awaitConnect(socket2);
    socket2.close();
  } finally {
    server.close();
  }
});

test('QA-03: auth — a validly signed token for an unknown user id is rejected on WS connect', async () => {
  const { server, base } = await startTestServer();
  try {
    const ghost = signJwt(
      { sub: 'ghost-user-id', email: 'ghost@company.com', role: 'ADMIN' },
      SECRET,
      3600,
    );
    const socket = connect(base, ghost);
    assert.equal((await awaitConnectError(socket)).message, 'unauthorized');
    socket.close();
  } finally {
    server.close();
  }
});

// --- Authorization: admin-guard matrix ----------------------------------------

test('QA-03: admin guards — every admin endpoint refuses anonymous (401) and players (403)', async () => {
  const { server, base } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const alice = await loginOk(base, 'alice@company.com');
    const noSuch = '00000000-0000-0000-0000-000000000000';
    const endpoints: { method: string; path: string; body?: unknown }[] = [
      { method: 'GET', path: '/api/admin/users' },
      { method: 'PATCH', path: `/api/admin/users/${noSuch}/status`, body: { status: 'DISABLED' } },
      { method: 'POST', path: '/api/tournaments', body: { name: 'Guard' } },
      { method: 'PATCH', path: `/api/tournaments/${noSuch}`, body: { name: 'Guard' } },
      { method: 'GET', path: '/api/admin/overview' },
      { method: 'GET', path: '/api/admin/audit-log' },
      { method: 'GET', path: `/api/admin/tournaments/${noSuch}/history` },
      { method: 'POST', path: `/api/admin/tournaments/${noSuch}/start`, body: {} },
      { method: 'POST', path: `/api/admin/tournaments/${noSuch}/begin`, body: {} },
      { method: 'POST', path: `/api/admin/tournaments/${noSuch}/pause`, body: {} },
      { method: 'POST', path: `/api/admin/tournaments/${noSuch}/resume`, body: {} },
      { method: 'POST', path: `/api/admin/tournaments/${noSuch}/cancel`, body: {} },
    ];
    for (const endpoint of endpoints) {
      const anon = await authed(base, null, endpoint.method, endpoint.path, endpoint.body);
      assert.equal(anon.status, 401, `${endpoint.method} ${endpoint.path} anon -> ${anon.status}`);
      const player = await authed(base, alice.token, endpoint.method, endpoint.path, endpoint.body);
      assert.equal(player.status, 403, `${endpoint.method} ${endpoint.path} player -> ${player.status}`);
      assert.equal(
        ((await player.json()) as Record<string, unknown>)['error'],
        'forbidden',
        `${endpoint.method} ${endpoint.path} player error`,
      );
      // Admin control: the guard passes — the endpoint answers with its
      // own status (200/201 for real resources, 404 for the bogus id).
      const asAdmin = await authed(base, admin.token, endpoint.method, endpoint.path, endpoint.body);
      assert.ok(
        asAdmin.status !== 401 && asAdmin.status !== 403,
        `${endpoint.method} ${endpoint.path} admin -> ${asAdmin.status}`,
      );
    }
  } finally {
    server.close();
  }
});

// --- WebSocket: session + room permissions ------------------------------------

test('QA-03: WS rooms — strangers cannot join rooms; admin spectates without hole cards', async () => {
  const { server, base } = await startTestServer();
  try {
    const { admin, alice, bob, carol, dave, tournamentId, tableId } = await startTable(base);
    const other = await startSecondTable(base, admin);

    // No token / bad token never reach a room.
    const noToken = connect(base);
    assert.equal((await awaitConnectError(noToken)).message, 'unauthorized');
    noToken.close();
    const badToken = connect(base, 'not-a-jwt');
    assert.equal((await awaitConnectError(badToken)).message, 'unauthorized');
    badToken.close();

    const adminSocket = connect(base, admin.token);
    const aliceSocket = connect(base, alice.token);
    const bobSocket = connect(base, bob.token);
    const carolSocket = connect(base, carol.token);
    const daveSocket = connect(base, dave.token);
    for (const s of [adminSocket, aliceSocket, bobSocket, carolSocket, daveSocket]) {
      await awaitConnect(s);
    }
    try {
      // Dave registered for nothing: tournament room and table room both refuse.
      assert.equal(
        (await emitAck(daveSocket, 'tournament:join', { tournamentId }))['error'],
        'not_registered',
      );
      assert.equal(
        (await emitAck(daveSocket, 'game:join_table', { tableId }))['error'],
        'not_seated',
      );

      // Alice is seated at table 1, not at the second tournament's table.
      assert.equal(
        (await emitAck(aliceSocket, 'game:join_table', { tableId: other.tableId }))['error'],
        'not_seated',
      );
      assert.equal(
        (await emitAck(aliceSocket, 'tournament:join', { tournamentId: other.tournamentId }))[
          'error'
        ],
        'not_registered',
      );

      // Players join their own table; admin joins as a spectator.
      await joinTable(aliceSocket, tableId);
      await joinTable(bobSocket, tableId);
      await joinTable(carolSocket, tableId);
      const adminStatePromise = awaitEvent(adminSocket, 'game:state');
      assert.deepEqual(await emitAck(adminSocket, 'game:join_table', { tableId }), {
        ok: true,
        tableId,
      });
      const adminBefore = await adminStatePromise;
      assert.equal(adminBefore['hand'], null, 'no hand is in progress yet');

      // A player may not start a hand; an admin may.
      assert.equal((await emitAck(aliceSocket, 'game:start_hand', { tableId }))['error'], 'forbidden');
      const statePromises = [aliceSocket, bobSocket, carolSocket].map((s) =>
        awaitEvent(s, 'game:state'),
      );
      const adminStateAfterPromise = awaitEvent(adminSocket, 'game:state');
      const started = await emitAck(adminSocket, 'game:start_hand', { tableId });
      assert.equal(started['ok'], true);

      // Every player gets exactly their own two hole cards (6 distinct);
      // the admin spectator gets the hand with no hole cards at all, and
      // no snapshot anywhere contains the deck.
      const states = await Promise.all(statePromises);
      const seenCards: unknown[] = [];
      for (const snapshot of states) {
        const hand = asRecord(snapshot['hand']);
        assert.equal((hand['holeCards'] as unknown[]).length, 2);
        seenCards.push(...(hand['holeCards'] as unknown[]));
        assert.ok(!JSON.stringify(snapshot).includes('"deck"'), 'private snapshot must not contain the deck');
      }
      assert.equal(new Set(seenCards.map((c) => JSON.stringify(c))).size, 6);
      const adminAfter = await adminStateAfterPromise;
      const adminHand = asRecord(adminAfter['hand']);
      // privateHandView always carries the key, but null for a
      // non-player: the spectator learns no cards.
      assert.equal(adminHand['holeCards'], null, 'admin spectator gets no hole cards');
      assert.ok(!JSON.stringify(adminAfter).includes('"deck"'));
    } finally {
      for (const s of [adminSocket, aliceSocket, bobSocket, carolSocket, daveSocket]) s.close();
    }
  } finally {
    server.close();
  }
});

test('QA-03: WS actions — only the seated player to act may act; injected fields are ignored', async () => {
  const { server, base, gameStates } = await startTestServer();
  try {
    const { admin, alice, bob, carol, tableId } = await startTable(base);
    const byId = new Map([
      [alice.user.id, alice],
      [bob.user.id, bob],
      [carol.user.id, carol],
    ]);
    const adminSocket = connect(base, admin.token);
    const aliceSocket = connect(base, alice.token);
    const bobSocket = connect(base, bob.token);
    const carolSocket = connect(base, carol.token);
    const sockets = new Map([
      [alice.user.id, aliceSocket],
      [bob.user.id, bobSocket],
      [carol.user.id, carolSocket],
    ]);
    for (const s of [adminSocket, aliceSocket, bobSocket, carolSocket]) await awaitConnect(s);
    try {
      for (const s of [aliceSocket, bobSocket, carolSocket]) await joinTable(s, tableId);
      await joinTable(adminSocket, tableId);

      const statePromises = [aliceSocket, bobSocket, carolSocket].map((s) =>
        awaitEvent(s, 'game:state'),
      );
      assert.equal((await emitAck(adminSocket, 'game:start_hand', { tableId }))['ok'], true);
      const states = await Promise.all(statePromises);
      const hand = asRecord(states[0]!['hand']);
      const toActId = hand['toActPlayerId'] as string;
      assert.ok(toActId, 'a player is to act pre-flop');
      const toActSocket = sockets.get(toActId)!;
      const otherId = [...byId.keys()].find((id) => id !== toActId)!;
      const otherSocket = sockets.get(otherId)!;

      // Admin spectators cannot act at all.
      assert.equal(
        (await emitAck(adminSocket, 'game:action', {
          tableId,
          action: 'call',
          idempotencyKey: randomUUID(),
        }))['error'],
        'not_seated',
      );
      // A seated player who is not to act cannot act — even when the
      // payload forges another player's id.
      assert.equal(
        (
          await emitAck(otherSocket, 'game:action', {
            tableId,
            action: 'call',
            idempotencyKey: randomUUID(),
            userId: toActId,
          })
        )['error'],
        'not_your_turn',
      );

      // The player to act calls — with injected chip/deck/card fields in
      // the payload. The legal action applies; the injected fields do
      // not move chips, do not set the deck, and do not change who acted.
      // (Per-hand `contributed` is only folded in at street transitions
      // — see hand.ts `advanceAfterStreet` — so the live numbers are
      // checked on the betting round: pot and per-player street bets.)
      // The broadcast may land after the ack (WS-02 trap), so wait for
      // it instead of asserting synchronously after the ack.
      const updatePromise = awaitEvent(bobSocket, 'game:action_updated');
      const riggedDeck = createDeck();
      const before = gameStates.getHand(tableId)!;
      const beforePot = before.betting!.pot;
      assert.equal(beforePot, 150, 'pot is SB + BB before the action');
      const beforeBet = new Map(before.betting!.players.map((p) => [p.id, p.bet]));
      const ack = await emitAck(toActSocket, 'game:action', {
        tableId,
        action: 'call',
        idempotencyKey: randomUUID(),
        userId: otherId,
        chips: 99999,
        chipBalance: 99999,
        deck: riggedDeck,
        holeCards: [
          { rank: 14, suit: 'spades' },
          { rank: 14, suit: 'hearts' },
        ],
      });
      assert.equal(ack['ok'], true);
      const live = gameStates.getHand(tableId)!;
      const actor = live.players.find((p) => p.id === toActId)!;
      const actorBet = live.betting!.players.find((p) => p.id === toActId)!;
      assert.equal(actorBet.bet, 100, 'only the legal call amount was bet');
      assert.equal(actor.chips, 9900, 'chips moved only by the legal call');
      assert.equal(live.betting!.pot, 250, 'pot grew only by the legal call');
      for (const player of live.betting!.players) {
        if (player.id === toActId) continue;
        assert.equal(player.bet, beforeBet.get(player.id), 'other players untouched by the action');
      }
      const update = await updatePromise;
      assert.ok(!JSON.stringify(update).includes('"deck"'), 'broadcast must not contain the deck');
      // The dealt hand is a real server shuffle, not the client's
      // ordered deck: six distinct hole cards, and the first six cards
      // of the rigged deck are not the dealt cards in dealing order.
      const dealt = live.players.flatMap((p) => p.holeCards ?? []);
      assert.equal(dealt.length, 6);
      assert.equal(new Set(dealt.map((c) => JSON.stringify(c))).size, 6);
      assert.notDeepEqual(
        dealt.map((c) => JSON.stringify(c)).sort(),
        riggedDeck.slice(0, 6).map((c) => JSON.stringify(c)).sort(),
        'dealt cards are not the first six cards of the client-supplied deck',
      );
    } finally {
      for (const s of [adminSocket, aliceSocket, bobSocket, carolSocket]) s.close();
    }
  } finally {
    server.close();
  }
});

// --- No client chip/deck mutation (REST) --------------------------------------

test('QA-03: no client mutation — profile patch ignores role/status/chips; status is not patchable; unknown mutation routes 404', async () => {
  const { server, base } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const alice = await loginOk(base, 'alice@company.com');

    const patched = await authed(base, alice.token, 'PATCH', '/api/users/me', {
      nickname: 'Ace',
      role: 'ADMIN',
      status: 'DISABLED',
      chipBalance: 999999,
      chips: 999999,
    });
    assert.equal(patched.status, 200);
    const me = (await patched.json()) as Record<string, unknown>;
    assert.equal(me['nickname'], 'Ace');
    assert.equal(me['role'], 'PLAYER');
    assert.equal(me['status'], 'ACTIVE');
    // XB-03 — the wallet balance IS exposed (read-only) on the user's own
    // record so the blackjack lobby can show it, but a PATCH can never
    // set it: the bogus `chips` field is ignored and `chipBalance` still
    // holds the real wallet (10,000 starting balance), not 999,999.
    assert.equal(me['chipBalance'], 10000);
    assert.ok(!('chips' in me), 'no settable chips field is exposed');

    // A client cannot drive the tournament lifecycle through PATCH:
    // `status` is not an updatable field.
    const created = (await postOk(base, admin.token, '/api/tournaments', { name: 'QA-03 Patch' })) as {
      id: string;
    };
    const drive = await authed(base, admin.token, 'PATCH', `/api/tournaments/${created.id}`, {
      status: 'COMPLETED',
    });
    assert.equal(drive.status, 400);
    const after = (await (
      await fetch(`${base}/api/tournaments/${created.id}`, {
        headers: { authorization: `Bearer ${admin.token}` },
      })
    ).json()) as Record<string, unknown>;
    assert.equal(after['status'], 'DRAFT');

    // There is no seat/chip mutation route to hit at all.
    const probe = await authed(base, admin.token, 'POST', '/api/tables/no-such-table/seats', {
      userId: alice.user.id,
      chipBalance: 999999,
    });
    assert.equal(probe.status, 404);
    assert.equal(((await probe.json()) as Record<string, unknown>)['error'], 'not_found');

    // Another player's public profile exposes no email or account status.
    const profile = await authed(base, alice.token, 'GET', `/api/users/${admin.user.id}`);
    assert.equal(profile.status, 200);
    const pub = (await profile.json()) as Record<string, unknown>;
    assert.ok(!('email' in pub) && !('status' in pub));
  } finally {
    server.close();
  }
});

// --- Chat: rate limiting + sanitization + mute ---------------------------------

test('QA-03: chat — rate limit blocks the 11th message; control chars are stripped; over-long is refused', async () => {
  const { server, base } = await startTestServer();
  try {
    const { alice, bob, carol, tournamentId, tableId } = await startTable(base);
    const aliceSocket = connect(base, alice.token);
    const bobSocket = connect(base, bob.token);
    const carolSocket = connect(base, carol.token);
    for (const s of [aliceSocket, bobSocket, carolSocket]) await awaitConnect(s);
    try {
      await joinTable(aliceSocket, tableId);
      await joinTable(bobSocket, tableId);
      await joinTable(carolSocket, tableId);

      // Carol floods the tournament chat: 10 accepted, the 11th throttled.
      for (let i = 0; i < 10; i++) {
        const ack = await emitAck(carolSocket, 'chat:send', {
          scope: 'tournament',
          scopeId: tournamentId,
          text: `flood ${i}`,
        });
        assert.equal(ack['ok'], true, `message ${i} should be accepted`);
      }
      const throttled = await emitAck(carolSocket, 'chat:send', {
        scope: 'tournament',
        scopeId: tournamentId,
        text: 'flood 10',
      });
      assert.equal(throttled['ok'], false);
      assert.equal(throttled['error'], 'rate_limited');
      assert.equal(typeof throttled['retryAfterMs'], 'number');

      // Control characters are stripped; the message still arrives.
      const heard = collectEvents(bobSocket, 'chat:new_message');
      const ack = await emitAck(aliceSocket, 'chat:send', {
        scope: 'table',
        scopeId: tableId,
        text: 'hel\u0000lo\u0007world\u001b!',
      });
      assert.equal(ack['ok'], true);
      await sleep(200);
      const clean = heard.find((m) => (m['text'] as string).includes('hello'));
      assert.ok(clean, 'sanitized message was broadcast');
      assert.equal(clean!['text'], 'helloworld!');
      // Equality with the stripped string already proves no control
      // character survived; no regex needed (lint bans control regexes).

      // Markup is stored verbatim as text (the web client renders it as
      // text, never as HTML) — the server neither executes nor mangles it.
      const scriptAck = await emitAck(aliceSocket, 'chat:send', {
        scope: 'table',
        scopeId: tableId,
        text: '<script>alert(1)</script>',
      });
      assert.equal(scriptAck['ok'], true);
      await sleep(200);
      const scriptMsg = heard.find((m) => m['text'] === '<script>alert(1)</script>');
      assert.ok(scriptMsg, 'markup message stored verbatim as text');

      // Over the 500-char product limit is refused and never broadcast.
      const before = heard.length;
      const long = await emitAck(aliceSocket, 'chat:send', {
        scope: 'table',
        scopeId: tableId,
        text: 'x'.repeat(501),
      });
      assert.equal(long['ok'], false);
      assert.equal(long['error'], 'message_too_long');
      await sleep(200);
      assert.equal(heard.length, before);
    } finally {
      for (const s of [aliceSocket, bobSocket, carolSocket]) s.close();
    }
  } finally {
    server.close();
  }
});

test('QA-03: chat — only admins mute; a muted player cannot send until unmuted', async () => {
  const { server, base, audit } = await startTestServer();
  try {
    const { admin, alice, bob, tournamentId, tableId } = await startTable(base);
    const adminSocket = connect(base, admin.token);
    const aliceSocket = connect(base, alice.token);
    const bobSocket = connect(base, bob.token);
    for (const s of [adminSocket, aliceSocket, bobSocket]) await awaitConnect(s);
    try {
      await joinTable(aliceSocket, tableId);
      await joinTable(bobSocket, tableId);
      await joinTable(adminSocket, tableId);

      // A player may not mute anyone.
      assert.equal(
        (
          await emitAck(bobSocket, 'chat:mute', {
            scope: 'tournament',
            scopeId: tournamentId,
            userId: alice.user.id,
            muted: true,
          })
        )['error'],
        'forbidden',
      );

      const heard = collectEvents(aliceSocket, 'chat:new_message');
      const muted = await emitAck(adminSocket, 'chat:mute', {
        scope: 'tournament',
        scopeId: tournamentId,
        userId: bob.user.id,
        muted: true,
      });
      assert.equal(muted['ok'], true);
      const before = heard.length;
      assert.equal(
        (await emitAck(bobSocket, 'chat:send', { scope: 'tournament', scopeId: tournamentId, text: 'hi' }))[
          'error'
        ],
        'muted',
      );
      await sleep(200);
      assert.equal(heard.length, before, 'a muted message is never broadcast');

      const unmuted = await emitAck(adminSocket, 'chat:mute', {
        scope: 'tournament',
        scopeId: tournamentId,
        userId: bob.user.id,
        muted: false,
      });
      assert.equal(unmuted['ok'], true);
      assert.equal(
        (
          await emitAck(bobSocket, 'chat:send', {
            scope: 'tournament',
            scopeId: tournamentId,
            text: 'back',
          })
        )['ok'],
        true,
      );

      // Mute + unmute are admin moderation actions with audit rows.
      const entries = await audit.list(20);
      assert.ok(
        entries.some(
          (e) =>
            e.action === 'chat.mute' &&
            e.actorId === admin.user.id &&
            e.entityId === tournamentId &&
            (e.detail?.['userId'] as string) === bob.user.id,
        ),
        'chat.mute audit row exists',
      );
      assert.ok(
        entries.some((e) => e.action === 'chat.unmute' && e.entityId === tournamentId),
        'chat.unmute audit row exists',
      );
    } finally {
      for (const s of [adminSocket, aliceSocket, bobSocket]) s.close();
    }
  } finally {
    server.close();
  }
});

// --- Card randomness ------------------------------------------------------------

test('QA-03: RNG — shuffle is a uniform permutation from a CSPRNG, never Math.random', async () => {
  const source = await readFile(
    new URL('../../../packages/poker-engine/src/cards.ts', import.meta.url),
    'utf8',
  );
  assert.ok(source.includes("from 'node:crypto'"), 'shuffle imports node:crypto');
  assert.ok(source.includes('randomInt'), 'shuffle uses randomInt (CSPRNG)');
  assert.ok(!source.includes('Math.random'), 'no Math.random in the shuffle source');

  const fresh = createDeck();
  assert.equal(fresh.length, 52);
  assert.equal(new Set(fresh.map((c) => `${c.rank}${c.suit}`)).size, 52);

  // Distribution: 5200 shuffles, count how often each card lands first.
  // Uniform expectation is 100 per card; ±45 is ~4.5 sigma, so a correct
  // shuffle passes with overwhelming probability while a biased one fails.
  const firstCounts = new Map<string, number>();
  for (let i = 0; i < 5200; i++) {
    const shuffled = shuffleDeck(fresh);
    assert.equal(shuffled.length, 52);
    assert.equal(new Set(shuffled.map((c) => `${c.rank}${c.suit}`)).size, 52, 'every shuffle is a full permutation');
    const cardKey = (c: { rank: number; suit: string }): string => `${c.rank}${c.suit}`;
    assert.deepEqual(
      [...fresh].map(cardKey).sort(),
      [...shuffled].map(cardKey).sort(),
      'shuffle permutes, never adds or drops cards',
    );
    assert.deepEqual(fresh, createDeck(), 'shuffle never mutates its input');
    const first = shuffled[0]!;
    const key = `${first.rank}${first.suit}`;
    firstCounts.set(key, (firstCounts.get(key) ?? 0) + 1);
  }
  assert.equal(firstCounts.size, 52, 'every card lands first sometimes');
  for (const [card, count] of firstCounts) {
    assert.ok(count >= 55 && count <= 145, `${card} landed first ${count} times (expected ~100)`);
  }
  assert.notDeepEqual(shuffleDeck(fresh), fresh, 'a shuffle reorders the deck');
});

// --- Audit log coverage -----------------------------------------------------------

test('QA-03: audit — tournament create/edit, user disable/enable and start all write rows', async () => {
  const { server, base, audit } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const alice = await loginOk(base, 'alice@company.com');
    const bob = await loginOk(base, 'bob@company.com');

    const created = (await postOk(base, admin.token, '/api/tournaments', { name: 'QA-03 Audit' })) as {
      id: string;
    };
    let entries = await audit.list(20);
    const createRow = entries.find(
      (e) => e.action === 'tournament.create' && e.entityId === created.id,
    );
    assert.ok(createRow, 'tournament.create audit row exists');
    assert.equal(createRow!.actorId, admin.user.id);

    const patched = await authed(base, admin.token, 'PATCH', `/api/tournaments/${created.id}`, {
      name: 'QA-03 Audit Renamed',
    });
    assert.equal(patched.status, 200);
    entries = await audit.list(20);
    const updateRow = entries.find(
      (e) => e.action === 'tournament.update' && e.entityId === created.id,
    );
    assert.ok(updateRow, 'tournament.update audit row exists');
    assert.equal((updateRow!.detail?.['patch'] as Record<string, unknown>)['name'], 'QA-03 Audit Renamed');

    const disabled = await authed(base, admin.token, 'PATCH', `/api/admin/users/${bob.user.id}/status`, {
      status: 'DISABLED',
    });
    assert.equal(disabled.status, 200);
    const enabled = await authed(base, admin.token, 'PATCH', `/api/admin/users/${bob.user.id}/status`, {
      status: 'ACTIVE',
    });
    assert.equal(enabled.status, 200);
    entries = await audit.list(20);
    assert.ok(
      entries.some((e) => e.action === 'user.disable' && e.entityId === bob.user.id),
      'user.disable audit row exists',
    );
    assert.ok(
      entries.some((e) => e.action === 'user.enable' && e.entityId === bob.user.id),
      'user.enable audit row exists',
    );

    for (const p of [alice, bob]) {
      await postOk(base, p.token, `/api/tournaments/${created.id}/register`);
    }
    // A third player is needed to seat a table; carol registers too.
    const carol = await loginOk(base, 'carol@company.com');
    await postOk(base, carol.token, `/api/tournaments/${created.id}/register`);
    const started = await authed(base, admin.token, 'POST', `/api/admin/tournaments/${created.id}/start`, {});
    assert.equal(started.status, 200);
    entries = await audit.listByEntity('Tournament', created.id, 20);
    assert.ok(entries.some((e) => e.action === 'tournament.start'), 'tournament.start audit row exists');
    assert.ok(
      entries.some((e) => e.action === 'tournament.create'),
      'history for one tournament holds its create row too',
    );
  } finally {
    server.close();
  }
});
