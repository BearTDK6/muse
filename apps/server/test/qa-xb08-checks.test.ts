import assert from 'node:assert/strict';
import test from 'node:test';
import { io, type Socket } from 'socket.io-client';
import { parseAllowedEmails } from '../src/auth.ts';
import type { ChatMessage } from '../src/chat.ts';
import { InMemoryAuditLogStore } from '../src/audit.ts';
import { createAppServer } from '../src/server.ts';
import { InMemoryUserStore } from '../src/users.ts';

// QA XB-08 — independent boundary checks for dev commit 5c3ea24
// (issue #93). The dev tests (blackjack-08.test.ts) cover close in
// BETTING / no-hand, kick at the store level, and the happy-path
// chat flow. These checks probe what they did NOT cover:
//  - close while the hand is PLAYING (bets refunded, no history /
//    leaderboard trace of the cancelled hand);
//  - kick 409s mapped through the REST layer (`has_active_bet`,
//    `dealer_of_active_hand`);
//  - the 500-char limit + the 10-msg/10s rate limit in the
//    blackjack scope;
//  - no leak between two blackjack tables, and an admin who never
//    sat down can still speak in the room;
//  - a mute in one blackjack room does not silence the same user in
//    another blackjack room.

const SECRET = 'qa-xb08-test-secret';
const EMAILS =
  'admin@company.com,alice@company.com,bob@company.com,carol@company.com,dave@company.com,erin@company.com';

interface LoginBody {
  token: string;
  user: Record<string, unknown> & { id: string };
}

async function startTestServer() {
  const users = new InMemoryUserStore();
  const audit = new InMemoryAuditLogStore();
  const server = createAppServer({
    auth: {
      jwtSecret: SECRET,
      jwtExpiresInSeconds: 3600,
      allowedEmails: parseAllowedEmails(EMAILS),
    },
    users,
    audit,
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  if (typeof address !== 'object' || !address) throw new Error('server did not bind');
  const base = `http://127.0.0.1:${address.port}`;
  await users.create({ email: 'admin@company.com', fullName: 'Admin', role: 'ADMIN' });
  return { server, users, audit, base };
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

async function call(
  base: string,
  token: string | null,
  method: string,
  path: string,
  body?: Record<string, unknown>,
) {
  return fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      'content-type': 'application/json',
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

async function createTableOk(base: string, token: string, name = 'QA XB-08 Table') {
  const res = await call(base, token, 'POST', '/api/blackjack/tables', {
    name,
    minBet: 100,
    maxBet: 1000,
  });
  assert.equal(res.status, 201);
  return (await res.json()) as { id: string };
}

async function joinOk(base: string, token: string, tableId: string, buyIn: number) {
  const res = await call(base, token, 'POST', `/api/blackjack/tables/${tableId}/join`, { buyIn });
  assert.ok(res.status === 200 || res.status === 201, `join ${tableId} -> ${res.status}`);
}

async function meOk(base: string, token: string) {
  const res = await call(base, token, 'GET', '/api/users/me');
  assert.equal(res.status, 200);
  return (await res.json()) as { id: string; chipBalance: number };
}

function connect(base: string, token: string): Socket {
  return io(base, { auth: { token }, transports: ['websocket'], reconnection: false });
}

async function connectOk(base: string, login: LoginBody): Promise<Socket> {
  const socket = connect(base, login.token);
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('connect_error', (err: Error) => reject(err));
  });
  return socket;
}

function emitAck(
  socket: Socket,
  event: string,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    socket.emit(event, payload, (res: unknown) => resolve(res as Record<string, unknown>));
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check: () => boolean, label: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await sleep(25);
  }
}

// ---------------------------------------------------------- close in PLAYING

test('QA XB-08: admin close during PLAYING refunds bets and leaves no history/leaderboard trace', async (t) => {
  const { server, base } = await startTestServer();
  t.after(() => server.close());
  const admin = await loginOk(base, 'admin@company.com');
  const alice = await loginOk(base, 'alice@company.com');
  const bob = await loginOk(base, 'bob@company.com');

  const table = await createTableOk(base, admin.token);
  await joinOk(base, alice.token, table.id, 5000);
  await joinOk(base, bob.token, table.id, 5000);

  // Alice bets 200 (bob deals — the bettor never deals their own
  // hand), then a seated player deals early: the hand is PLAYING.
  const betRes = await call(base, alice.token, 'POST', `/api/blackjack/tables/${table.id}/bet`, {
    amount: 200,
  });
  assert.ok(betRes.status === 200 || betRes.status === 201, `bet -> ${betRes.status}`);
  const aliceSocket = await connectOk(base, alice);
  t.after(() => aliceSocket.disconnect());
  assert.deepEqual((await emitAck(aliceSocket, 'blackjack:join_table', { tableId: table.id })).ok, true);
  const dealt = await emitAck(aliceSocket, 'blackjack:deal', { tableId: table.id });
  assert.equal(dealt.ok, true, `deal -> ${JSON.stringify(dealt)}`);

  const closedEvents: Array<Record<string, unknown>> = [];
  aliceSocket.on('blackjack:table_closed', (data: unknown) =>
    closedEvents.push(data as Record<string, unknown>),
  );

  const closeRes = await call(base, admin.token, 'POST', `/api/admin/blackjack/tables/${table.id}/close`);
  assert.equal(closeRes.status, 200);
  const closed = (await closeRes.json()) as {
    table: { status: string; seats: unknown[] };
    cancelledHandId: string | null;
    refundedSeats: Array<{ userId: string; refundedChips: number }>;
  };
  assert.equal(closed.table.status, 'CLOSED');
  assert.equal(closed.table.seats.length, 0);
  // The cancelled hand is the PLAYING hand we just dealt.
  assert.ok(typeof closed.cancelledHandId === 'string' && closed.cancelledHandId.length > 0);
  // The 200 bet is back in Alice's seat refund: both seats whole.
  assert.deepEqual(
    [...closed.refundedSeats].sort((a, b) => a.userId.localeCompare(b.userId)).map((s) => s.refundedChips),
    [5000, 5000],
  );
  assert.equal((await meOk(base, alice.token)).chipBalance, 10000);
  assert.equal((await meOk(base, bob.token)).chipBalance, 10000);
  await waitFor(() => closedEvents.length === 1, 'alice hears table_closed');
  assert.equal(closedEvents[0]?.['tableId'], table.id);

  // The cancelled hand must not leak: no history entry, no replay,
  // no stats, no leaderboard row.
  const history = (await (
    await call(base, alice.token, 'GET', `/api/blackjack/tables/${table.id}/history`)
  ).json()) as { hands: unknown[]; total: number };
  assert.deepEqual(history.hands, []);
  assert.equal(history.total, 0);
  assert.equal(
    (
      await call(
        base,
        alice.token,
        'GET',
        `/api/blackjack/tables/${table.id}/history/${closed.cancelledHandId}`,
      )
    ).status,
    404,
  );
  const stats = (await (await call(base, alice.token, 'GET', '/api/blackjack/me/stats')).json()) as {
    handsPlayed: number;
    totalProfit: number;
  };
  assert.equal(stats.handsPlayed, 0);
  assert.equal(stats.totalProfit, 0);
  const board = (await (
    await call(base, alice.token, 'GET', '/api/blackjack/leaderboard')
  ).json()) as { rows?: unknown[]; leaderboard?: unknown[] };
  const rows = (board.rows ?? board.leaderboard ?? []) as unknown[];
  assert.deepEqual(rows, []);
});

// ---------------------------------------------------------- kick 409s via REST

test('QA XB-08: admin kick through REST is refused 409 while the hand is open', async (t) => {
  const { server, base } = await startTestServer();
  t.after(() => server.close());
  const admin = await loginOk(base, 'admin@company.com');
  const alice = await loginOk(base, 'alice@company.com');
  const bob = await loginOk(base, 'bob@company.com');

  const table = await createTableOk(base, admin.token);
  await joinOk(base, alice.token, table.id, 5000);
  await joinOk(base, bob.token, table.id, 5000);

  // Alice bets 100: bob is the dealer of the open (BETTING) hand.
  const betRes2 = await call(base, alice.token, 'POST', `/api/blackjack/tables/${table.id}/bet`, {
    amount: 100,
  });
  assert.ok(betRes2.status === 200 || betRes2.status === 201, `bet -> ${betRes2.status}`);
  const kickBettor = await call(base, admin.token, 'POST', `/api/admin/blackjack/tables/${table.id}/kick`, {
    userId: alice.user.id,
  });
  assert.equal(kickBettor.status, 409);
  assert.equal(((await kickBettor.json()) as { error: string }).error, 'has_active_bet');
  const kickDealer = await call(base, admin.token, 'POST', `/api/admin/blackjack/tables/${table.id}/kick`, {
    userId: bob.user.id,
  });
  assert.equal(kickDealer.status, 409);
  assert.equal(((await kickDealer.json()) as { error: string }).error, 'dealer_of_active_hand');
  // Neither seat moved; both wallets still hold the buy-in minus the bet.
  assert.equal((await meOk(base, alice.token)).chipBalance, 5000);
  assert.equal((await meOk(base, bob.token)).chipBalance, 5000);
});

// ---------------------------------------------------------- chat limits + isolation

test('QA XB-08: blackjack chat enforces the 500-char limit, the rate limit, and never leaks across tables', async (t) => {
  const { server, base } = await startTestServer();
  t.after(() => server.close());
  const admin = await loginOk(base, 'admin@company.com');
  const alice = await loginOk(base, 'alice@company.com');
  const bob = await loginOk(base, 'bob@company.com');
  const erin = await loginOk(base, 'erin@company.com');

  const tableA = await createTableOk(base, admin.token, 'QA XB-08 Table A');
  const tableB = await createTableOk(base, admin.token, 'QA XB-08 Table B');
  await joinOk(base, alice.token, tableA.id, 5000);
  await joinOk(base, bob.token, tableB.id, 5000);
  await joinOk(base, erin.token, tableA.id, 5000);

  const aliceSocket = await connectOk(base, alice);
  const bobSocket = await connectOk(base, bob);
  const erinSocket = await connectOk(base, erin);
  const adminSocket = await connectOk(base, admin);
  t.after(() => {
    aliceSocket.disconnect();
    bobSocket.disconnect();
    erinSocket.disconnect();
    adminSocket.disconnect();
  });
  const bobMessages: ChatMessage[] = [];
  const erinMessages: ChatMessage[] = [];
  bobSocket.on('chat:new_message', (data: unknown) => bobMessages.push(data as ChatMessage));
  erinSocket.on('chat:new_message', (data: unknown) => erinMessages.push(data as ChatMessage));
  assert.deepEqual((await emitAck(aliceSocket, 'blackjack:join_table', { tableId: tableA.id })).ok, true);
  assert.deepEqual((await emitAck(bobSocket, 'blackjack:join_table', { tableId: tableB.id })).ok, true);
  assert.deepEqual((await emitAck(erinSocket, 'blackjack:join_table', { tableId: tableA.id })).ok, true);
  // Admin spectates table A without ever sitting down.
  assert.deepEqual((await emitAck(adminSocket, 'blackjack:join_table', { tableId: tableA.id })).ok, true);

  // A 501-char message is refused and never stored/broadcast.
  const tooLong = await emitAck(aliceSocket, 'chat:send', {
    scope: 'blackjack',
    scopeId: tableA.id,
    text: 'x'.repeat(501),
  });
  assert.equal(tooLong.error, 'message_too_long');
  await sleep(150);
  assert.equal(erinMessages.length, 0);

  // A message in table A reaches erin (same table) but never bob
  // (table B), and the admin — seated nowhere — can speak in the
  // room and be heard by the seated players.
  assert.equal(
    (await emitAck(aliceSocket, 'chat:send', { scope: 'blackjack', scopeId: tableA.id, text: 'table A only' }))
      .ok,
    true,
  );
  await waitFor(() => erinMessages.length === 1, 'erin hears the table-A message');
  assert.equal(erinMessages[0]?.text, 'table A only');
  await sleep(150);
  assert.equal(bobMessages.length, 0);
  assert.equal(
    (
      await emitAck(adminSocket, 'chat:send', {
        scope: 'blackjack',
        scopeId: tableA.id,
        text: 'admin spectating',
      })
    ).ok,
    true,
  );
  await waitFor(() => erinMessages.length === 2, 'erin hears the admin');
  assert.equal(erinMessages[1]?.text, 'admin spectating');
  await sleep(150);
  assert.equal(bobMessages.length, 0);

  // Rate limit: erin fires 10 messages, the 11th inside the same
  // 10s window is refused (a fresh user, so no budget was spent).
  for (let i = 0; i < 10; i++) {
    const sent = await emitAck(erinSocket, 'chat:send', {
      scope: 'blackjack',
      scopeId: tableA.id,
      text: `spam ${i}`,
    });
    assert.equal(sent.ok, true, `spam ${i} should pass`);
  }
  const throttled = await emitAck(erinSocket, 'chat:send', {
    scope: 'blackjack',
    scopeId: tableA.id,
    text: 'spam 10',
  });
  assert.equal(throttled.error, 'rate_limited');
  assert.ok(typeof throttled.retryAfterMs === 'number' && throttled.retryAfterMs > 0);
});

// ---------------------------------------------------------- mute is per-room

test('QA XB-08: a mute in one blackjack room does not silence the same user in another', async (t) => {
  const { server, base } = await startTestServer();
  t.after(() => server.close());
  const admin = await loginOk(base, 'admin@company.com');
  const alice = await loginOk(base, 'alice@company.com');
  const bob = await loginOk(base, 'bob@company.com');

  const tableA = await createTableOk(base, admin.token, 'QA XB-08 Mute A');
  const tableB = await createTableOk(base, admin.token, 'QA XB-08 Mute B');
  await joinOk(base, alice.token, tableA.id, 5000);
  await joinOk(base, alice.token, tableB.id, 5000);
  await joinOk(base, bob.token, tableA.id, 5000);
  await joinOk(base, bob.token, tableB.id, 5000);

  const aliceSocket = await connectOk(base, alice);
  const bobSocket = await connectOk(base, bob);
  const adminSocket = await connectOk(base, admin);
  t.after(() => {
    aliceSocket.disconnect();
    bobSocket.disconnect();
    adminSocket.disconnect();
  });
  const bobMessages: ChatMessage[] = [];
  bobSocket.on('chat:new_message', (data: unknown) => bobMessages.push(data as ChatMessage));
  assert.deepEqual((await emitAck(aliceSocket, 'blackjack:join_table', { tableId: tableA.id })).ok, true);
  assert.deepEqual((await emitAck(aliceSocket, 'blackjack:join_table', { tableId: tableB.id })).ok, true);
  assert.deepEqual((await emitAck(bobSocket, 'blackjack:join_table', { tableId: tableA.id })).ok, true);
  assert.deepEqual((await emitAck(bobSocket, 'blackjack:join_table', { tableId: tableB.id })).ok, true);

  // Admin mutes Alice in table A only.
  assert.equal(
    (
      await emitAck(adminSocket, 'chat:mute', {
        scope: 'blackjack',
        scopeId: tableA.id,
        userId: alice.user.id,
        muted: true,
      })
    ).ok,
    true,
  );
  assert.equal(
    (await emitAck(aliceSocket, 'chat:send', { scope: 'blackjack', scopeId: tableA.id, text: 'muted in A' }))
      .error,
    'muted',
  );
  // Same user, same server, other room: she still speaks.
  assert.equal(
    (
      await emitAck(aliceSocket, 'chat:send', {
        scope: 'blackjack',
        scopeId: tableB.id,
        text: 'free in B',
      })
    ).ok,
    true,
  );
  await waitFor(
    () => bobMessages.some((m) => m.text === 'free in B' && m.scopeId === tableB.id),
    'bob hears Alice in table B',
  );
  assert.equal(bobMessages.filter((m) => m.text === 'muted in A').length, 0);
});
