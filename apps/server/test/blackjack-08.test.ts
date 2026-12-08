import assert from 'node:assert/strict';
import test from 'node:test';
import { io, type Socket } from 'socket.io-client';
import { parseAllowedEmails } from '../src/auth.ts';
import {
  InMemoryBlackjackTableStore,
  type BlackjackTableStore,
} from '../src/blackjack.ts';
import type { ChatMessage } from '../src/chat.ts';
import { InMemoryAuditLogStore } from '../src/audit.ts';
import { createAppServer } from '../src/server.ts';
import { InMemoryUserStore } from '../src/users.ts';

// XB-08 acceptance (docs/xi-rach-breakdown.md):
// - chat sends/receives realtime in a blackjack table (scope
//   `blackjack`), history on join, seated-only, admin mute/unmute
//   like poker (CHAT-02);
// - admin close settles the open hand (bets refunded) then closes
//   and pays every seat back to its wallet; admin kick refunds the
//   seat and is refused mid-hand; the admin list shows closed tables
//   too; the room hears `blackjack:table_closed` /
//   `blackjack:player_kicked`.

const SECRET = 'xb-08-test-secret';
const EMAILS =
  'admin@company.com,alice@company.com,bob@company.com,carol@company.com,dave@company.com';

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

async function createTableOk(base: string, token: string) {
  const res = await call(base, token, 'POST', '/api/blackjack/tables', {
    name: 'XB-08 Table',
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

// ---------------------------------------------------------- store level

test('XB-08: closeTable refunds the open hand bets, then every seat, and closes the table', async () => {
  const users = new InMemoryUserStore();
  const alice = await users.create({ email: 'alice@company.com', fullName: 'Alice' });
  const bob = await users.create({ email: 'bob@company.com', fullName: 'Bob' });
  const store: BlackjackTableStore = new InMemoryBlackjackTableStore(
    users as unknown as ConstructorParameters<typeof InMemoryBlackjackTableStore>[0],
  );
  const table = await store.createTable({
    name: 'Close Me',
    minBet: 100,
    maxBet: 1000,
    maxPlayers: 6,
    createdById: alice.id,
  });
  await store.join(table.id, alice.id, 5000);
  await store.join(table.id, bob.id, 5000);
  // Alice bets 100: the hand opens in BETTING (bob deals — the bettor
  // never deals their own hand), the 100 leaves her seat.
  const bet = await store.bet(table.id, alice.id, 100);
  assert.equal(bet.ok, true);
  assert.equal(bet.ok && bet.hand.status, 'BETTING');

  const closed = await store.closeTable(table.id);
  assert.equal(closed.ok, true);
  assert.ok(closed.ok && closed.cancelledHandId !== null);
  assert.equal(closed.ok && closed.table.status, 'CLOSED');
  assert.equal(closed.ok && closed.table.seats.length, 0);
  assert.equal(closed.ok && closed.table.currentHandId, null);
  // The 100 bet is back in Alice's seat refund, so both seats refund
  // their full 5,000 buy-in — the wallets are whole again.
  assert.deepEqual(
    closed.ok &&
      [...closed.refundedSeats].sort((a, b) => a.userId.localeCompare(b.userId)).map((s) => s.refundedChips),
    [5000, 5000],
  );
  assert.equal(await users.walletBalance(alice.id), 10000);
  assert.equal(await users.walletBalance(bob.id), 10000);

  // A closed table stays closed; an unknown table is a 404 reason.
  assert.deepEqual(await store.closeTable(table.id), { ok: false, reason: 'table_closed' });
  assert.deepEqual(await store.closeTable('nope'), { ok: false, reason: 'table_not_found' });
  // The admin list still shows it; the player list does not.
  assert.equal((await store.listAllTables()).some((t) => t.id === table.id), true);
  assert.equal((await store.listTables()).some((t) => t.id === table.id), false);
});

test('XB-08: closeTable with no open hand refunds seats and reports no cancelled hand', async () => {
  const users = new InMemoryUserStore();
  const alice = await users.create({ email: 'alice@company.com', fullName: 'Alice' });
  const store = new InMemoryBlackjackTableStore(
    users as unknown as ConstructorParameters<typeof InMemoryBlackjackTableStore>[0],
  );
  const table = await store.createTable({
    name: 'Quiet Table',
    minBet: 100,
    maxBet: 1000,
    maxPlayers: 6,
    createdById: alice.id,
  });
  await store.join(table.id, alice.id, 3000);
  const closed = await store.closeTable(table.id);
  assert.equal(closed.ok, true);
  assert.ok(closed.ok && closed.cancelledHandId === null);
  assert.deepEqual(closed.ok && closed.refundedSeats, [{ userId: alice.id, refundedChips: 3000 }]);
  assert.equal(await users.walletBalance(alice.id), 10000);
});

test('XB-08: kick refunds the seat and is refused mid-hand like leave', async () => {
  const users = new InMemoryUserStore();
  const alice = await users.create({ email: 'alice@company.com', fullName: 'Alice' });
  const bob = await users.create({ email: 'bob@company.com', fullName: 'Bob' });
  const carol = await users.create({ email: 'carol@company.com', fullName: 'Carol' });
  const store = new InMemoryBlackjackTableStore(
    users as unknown as ConstructorParameters<typeof InMemoryBlackjackTableStore>[0],
  );
  const table = await store.createTable({
    name: 'Kick Table',
    minBet: 100,
    maxBet: 1000,
    maxPlayers: 6,
    createdById: alice.id,
  });
  await store.join(table.id, alice.id, 5000);
  await store.join(table.id, bob.id, 5000);
  await store.join(table.id, carol.id, 4000);

  // Carol has no bet: the kick refunds her whole seat.
  const kicked = await store.kick(table.id, carol.id);
  assert.equal(kicked.ok, true);
  assert.ok(kicked.ok && kicked.refundedChips === 4000);
  assert.equal(await users.walletBalance(carol.id), 10000);
  assert.deepEqual(await store.kick(table.id, carol.id), { ok: false, reason: 'not_seated' });
  assert.deepEqual(await store.kick(table.id, 'nobody'), { ok: false, reason: 'not_seated' });

  // Open a hand: Alice bets (bob deals). Neither can be kicked now.
  assert.equal((await store.bet(table.id, alice.id, 100)).ok, true);
  assert.deepEqual(await store.kick(table.id, alice.id), { ok: false, reason: 'has_active_bet' });
  assert.deepEqual(await store.kick(table.id, bob.id), {
    ok: false,
    reason: 'dealer_of_active_hand',
  });
});

// ---------------------------------------------------------- REST admin

test('XB-08: admin REST — list/close/kick with roles, refunds and error codes', async (t) => {
  const { server, base } = await startTestServer();
  t.after(() => server.close());
  const admin = await loginOk(base, 'admin@company.com');
  const alice = await loginOk(base, 'alice@company.com');
  const bob = await loginOk(base, 'bob@company.com');
  const carol = await loginOk(base, 'carol@company.com');

  const table = await createTableOk(base, admin.token);
  await joinOk(base, alice.token, table.id, 5000);
  await joinOk(base, bob.token, table.id, 5000);
  await joinOk(base, carol.token, table.id, 4000);

  // The admin list is admin-only; the player list is not.
  assert.equal((await call(base, null, 'GET', '/api/admin/blackjack/tables')).status, 401);
  assert.equal((await call(base, alice.token, 'GET', '/api/admin/blackjack/tables')).status, 403);
  const listRes = await call(base, admin.token, 'GET', '/api/admin/blackjack/tables');
  assert.equal(listRes.status, 200);
  const listed = (await listRes.json()) as { tables: Array<{ id: string }> };
  assert.equal(listed.tables.some((row) => row.id === table.id), true);

  // Kick: players cannot, bad bodies are rejected, a seated player is
  // refunded in full.
  assert.equal(
    (await call(base, alice.token, 'POST', `/api/admin/blackjack/tables/${table.id}/kick`, { userId: carol.user.id }))
      .status,
    403,
  );
  assert.equal(
    (await call(base, admin.token, 'POST', `/api/admin/blackjack/tables/${table.id}/kick`, {})).status,
    400,
  );
  assert.equal(
    (await call(base, admin.token, 'POST', '/api/admin/blackjack/tables/nope/kick', { userId: carol.user.id }))
      .status,
    404,
  );
  const kickRes = await call(base, admin.token, 'POST', `/api/admin/blackjack/tables/${table.id}/kick`, {
    userId: carol.user.id,
  });
  assert.equal(kickRes.status, 200);
  const kicked = (await kickRes.json()) as { refundedChips: number; walletBalance: number };
  assert.equal(kicked.refundedChips, 4000);
  assert.equal(kicked.walletBalance, 10000);
  assert.equal(
    (await call(base, admin.token, 'POST', `/api/admin/blackjack/tables/${table.id}/kick`, { userId: carol.user.id }))
      .status,
    404,
  );

  // Close: players cannot, an unknown table is a 404, and the close
  // refunds both remaining seats in full (no hand is open).
  assert.equal(
    (await call(base, alice.token, 'POST', `/api/admin/blackjack/tables/${table.id}/close`)).status,
    403,
  );
  assert.equal(
    (await call(base, admin.token, 'POST', '/api/admin/blackjack/tables/nope/close')).status,
    404,
  );
  const closeRes = await call(base, admin.token, 'POST', `/api/admin/blackjack/tables/${table.id}/close`);
  assert.equal(closeRes.status, 200);
  const closed = (await closeRes.json()) as {
    table: { status: string; seats: unknown[] };
    cancelledHandId: string | null;
    refundedSeats: Array<{ userId: string; refundedChips: number }>;
  };
  assert.equal(closed.table.status, 'CLOSED');
  assert.equal(closed.cancelledHandId, null);
  assert.deepEqual(
    [...closed.refundedSeats].sort((a, b) => a.userId.localeCompare(b.userId)).map((s) => s.refundedChips),
    [5000, 5000],
  );
  assert.equal((await meOk(base, alice.token)).chipBalance, 10000);
  assert.equal((await meOk(base, bob.token)).chipBalance, 10000);
  // Second close is a 409; the closed table stays in the admin list.
  assert.equal(
    (await call(base, admin.token, 'POST', `/api/admin/blackjack/tables/${table.id}/close`)).status,
    409,
  );
  const listAfter = (await (
    await call(base, admin.token, 'GET', '/api/admin/blackjack/tables')
  ).json()) as { tables: Array<{ id: string; status: string }> };
  assert.equal(
    listAfter.tables.find((row) => row.id === table.id)?.status,
    'CLOSED',
  );
});

// ---------------------------------------------------------- gateway chat

test('XB-08: blackjack chat is realtime, seated-only, muted like poker, with history on join', async (t) => {
  const { server, base } = await startTestServer();
  t.after(() => server.close());
  const admin = await loginOk(base, 'admin@company.com');
  const alice = await loginOk(base, 'alice@company.com');
  const bob = await loginOk(base, 'bob@company.com');
  const carol = await loginOk(base, 'carol@company.com');
  const dave = await loginOk(base, 'dave@company.com');

  const table = await createTableOk(base, admin.token);
  await joinOk(base, alice.token, table.id, 5000);
  await joinOk(base, bob.token, table.id, 5000);

  const aliceSocket = await connectOk(base, alice);
  const bobSocket = await connectOk(base, bob);
  const carolSocket = await connectOk(base, carol);
  t.after(() => {
    aliceSocket.disconnect();
    bobSocket.disconnect();
    carolSocket.disconnect();
  });
  const bobMessages: ChatMessage[] = [];
  const bobMuted: Array<Record<string, unknown>> = [];
  const bobHistory: ChatMessage[][] = [];
  bobSocket.on('chat:new_message', (data: unknown) => bobMessages.push(data as ChatMessage));
  bobSocket.on('chat:muted', (data: unknown) => bobMuted.push(data as Record<string, unknown>));
  bobSocket.on('chat:history', (data: unknown) => {
    const payload = data as { scope: string; messages: ChatMessage[] };
    if (payload.scope === 'blackjack') bobHistory.push(payload.messages);
  });
  const carolMessages: ChatMessage[] = [];
  carolSocket.on('chat:new_message', (data: unknown) => carolMessages.push(data as ChatMessage));

  assert.deepEqual((await emitAck(aliceSocket, 'blackjack:join_table', { tableId: table.id })).ok, true);
  assert.deepEqual((await emitAck(bobSocket, 'blackjack:join_table', { tableId: table.id })).ok, true);

  // Alice speaks: bob hears it in the room, carol (unseated, never
  // joined the room) hears nothing.
  const sent = await emitAck(aliceSocket, 'chat:send', {
    scope: 'blackjack',
    scopeId: table.id,
    text: 'Hello table',
  });
  assert.equal(sent.ok, true);
  await waitFor(() => bobMessages.length === 1, 'bob hears the blackjack message');
  assert.equal(bobMessages[0]?.text, 'Hello table');
  assert.equal(bobMessages[0]?.scope, 'blackjack');
  assert.equal(bobMessages[0]?.scopeId, table.id);
  await sleep(150);
  assert.equal(carolMessages.length, 0);

  // Carol cannot speak in a table she never sat at; an unknown scope
  // is rejected the same way as the poker scopes.
  assert.equal(
    (await emitAck(carolSocket, 'chat:send', { scope: 'blackjack', scopeId: table.id, text: 'hi' })).error,
    'not_seated',
  );
  assert.equal(
    (await emitAck(aliceSocket, 'chat:send', { scope: 'bogus', scopeId: table.id, text: 'hi' })).error,
    'invalid_payload',
  );

  // Admin mutes Alice in this room only: she is refused, bob hears
  // the mute; unmute restores her.
  const adminSocket = await connectOk(base, admin);
  t.after(() => adminSocket.disconnect());
  const muted = await emitAck(adminSocket, 'chat:mute', {
    scope: 'blackjack',
    scopeId: table.id,
    userId: alice.user.id,
    muted: true,
  });
  assert.equal(muted.ok, true);
  await waitFor(() => bobMuted.length === 1, 'bob hears the mute');
  assert.equal(bobMuted[0]?.['muted'], true);
  assert.equal(
    (await emitAck(aliceSocket, 'chat:send', { scope: 'blackjack', scopeId: table.id, text: 'muted?' }))
      .error,
    'muted',
  );
  assert.equal(
    (await emitAck(adminSocket, 'chat:mute', {
      scope: 'blackjack',
      scopeId: table.id,
      userId: alice.user.id,
      muted: false,
    })).ok,
    true,
  );
  assert.equal(
    (await emitAck(aliceSocket, 'chat:send', { scope: 'blackjack', scopeId: table.id, text: 'back' }))
      .ok,
    true,
  );
  await waitFor(() => bobMessages.length === 2, 'bob hears the post-unmute message');

  // A late joiner gets the history: dave buys in, joins the room,
  // and receives both messages.
  await joinOk(base, dave.token, table.id, 5000);
  const daveSocket = await connectOk(base, dave);
  t.after(() => daveSocket.disconnect());
  const daveHistory: ChatMessage[][] = [];
  daveSocket.on('chat:history', (data: unknown) => {
    const payload = data as { scope: string; messages: ChatMessage[] };
    if (payload.scope === 'blackjack') daveHistory.push(payload.messages);
  });
  assert.deepEqual((await emitAck(daveSocket, 'blackjack:join_table', { tableId: table.id })).ok, true);
  await waitFor(() => daveHistory.length === 1, 'dave gets blackjack chat history');
  assert.deepEqual(
    daveHistory[0]?.map((m) => m.text),
    ['Hello table', 'back'],
  );
});

test('XB-08: the room hears table_closed and player_kicked from the admin REST calls', async (t) => {
  const { server, base } = await startTestServer();
  t.after(() => server.close());
  const admin = await loginOk(base, 'admin@company.com');
  const alice = await loginOk(base, 'alice@company.com');
  const bob = await loginOk(base, 'bob@company.com');

  const table = await createTableOk(base, admin.token);
  await joinOk(base, alice.token, table.id, 5000);
  await joinOk(base, bob.token, table.id, 5000);

  const aliceSocket = await connectOk(base, alice);
  const bobSocket = await connectOk(base, bob);
  t.after(() => {
    aliceSocket.disconnect();
    bobSocket.disconnect();
  });
  const aliceKicked: Array<Record<string, unknown>> = [];
  const aliceClosed: Array<Record<string, unknown>> = [];
  const bobKicked: Array<Record<string, unknown>> = [];
  aliceSocket.on('blackjack:player_kicked', (data: unknown) =>
    aliceKicked.push(data as Record<string, unknown>),
  );
  aliceSocket.on('blackjack:table_closed', (data: unknown) =>
    aliceClosed.push(data as Record<string, unknown>),
  );
  bobSocket.on('blackjack:player_kicked', (data: unknown) =>
    bobKicked.push(data as Record<string, unknown>),
  );
  await emitAck(aliceSocket, 'blackjack:join_table', { tableId: table.id });
  await emitAck(bobSocket, 'blackjack:join_table', { tableId: table.id });

  // Kick bob: bob hears it directly (his socket leaves the room) and
  // alice hears the room broadcast; bob's seat chips go home.
  const kickRes = await call(base, admin.token, 'POST', `/api/admin/blackjack/tables/${table.id}/kick`, {
    userId: bob.user.id,
  });
  assert.equal(kickRes.status, 200);
  await waitFor(() => bobKicked.length === 1, 'bob hears his kick');
  await waitFor(() => aliceKicked.length === 1, 'alice hears the kick');
  assert.equal(bobKicked[0]?.['userId'], bob.user.id);
  assert.equal((await meOk(base, bob.token)).chipBalance, 10000);

  // Close the table: alice hears it; her seat chips go home.
  const closeRes = await call(base, admin.token, 'POST', `/api/admin/blackjack/tables/${table.id}/close`);
  assert.equal(closeRes.status, 200);
  await waitFor(() => aliceClosed.length === 1, 'alice hears the close');
  assert.equal(aliceClosed[0]?.['tableId'], table.id);
  assert.equal((await meOk(base, alice.token)).chipBalance, 10000);
});
