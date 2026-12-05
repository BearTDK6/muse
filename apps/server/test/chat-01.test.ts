import assert from 'node:assert/strict';
import test from 'node:test';
import { io, type Socket } from 'socket.io-client';
import { parseAllowedEmails } from '../src/auth.ts';
import {
  chatDisplayName,
  CHAT_HISTORY_LIMIT,
  cleanChatText,
  InMemoryChatStore,
  isChatScope,
  type ChatMessage,
} from '../src/chat.ts';
import { InMemoryAuditLogStore } from '../src/audit.ts';
import { InMemoryGameStateStore } from '../src/game-state.ts';
import { InMemoryIdempotencyStore } from '../src/idempotency.ts';
import { InMemoryRegistrationStore } from '../src/registrations.ts';
import { createAppServer } from '../src/server.ts';
import { InMemoryTableStore } from '../src/tables.ts';
import { InMemoryTournamentStore } from '../src/tournaments.ts';
import { InMemoryUserStore } from '../src/users.ts';

// CHAT-01 acceptance (docs/task-breakdown.md):
// - table chat is visible only at that table (a player at another
//   table — or only in the tournament room — never sees it);
// - tournament chat reaches all players (any table, or just the
//   tournament room);
// - history loads on join (late joiners receive `chat:history`);
// - messages carry the sender's display name + avatar and a server
//   timestamp; unseated / unregistered senders are rejected.

const SECRET = 'chat-01-test-secret';
const EMAILS =
  'admin@company.com,alice@company.com,bob@company.com,carol@company.com,dave@company.com,eve@company.com,frank@company.com';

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

async function patchOk(base: string, token: string, path: string, body: unknown) {
  const res = await fetch(`${base}${path}`, {
    method: 'PATCH',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, 200, `${path} -> ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

interface StartedTournament {
  tournamentId: string;
  tableId: string;
}

/** Create a tournament, register the players, start it → one table. */
async function startTournament(
  base: string,
  admin: LoginBody,
  name: string,
  players: LoginBody[],
): Promise<StartedTournament> {
  const created = await fetch(`${base}/api/tournaments`, {
    method: 'POST',
    headers: { authorization: `Bearer ${admin.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  assert.equal(created.status, 201);
  const tournament = (await created.json()) as { id: string };
  for (const p of players) {
    await postOk(base, p.token, `/api/tournaments/${tournament.id}/register`);
  }
  await postOk(base, admin.token, `/api/admin/tournaments/${tournament.id}/start`);
  const listRes = await fetch(`${base}/api/tournaments/${tournament.id}/tables`, {
    headers: { authorization: `Bearer ${admin.token}` },
  });
  assert.equal(listRes.status, 200);
  const tables = (await listRes.json()) as { tables: { id: string }[] };
  assert.equal(tables.tables.length, 1);
  return { tournamentId: tournament.id, tableId: tables.tables[0]!.id };
}

function connect(base: string, token: string): Socket {
  return io(base, {
    auth: { token },
    transports: ['websocket'],
    reconnection: false,
  });
}

async function connectOk(base: string, login: LoginBody): Promise<Socket> {
  const socket = connect(base, login.token);
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('connect_error', (err: Error) => reject(err));
  });
  return socket;
}

function emitAck(socket: Socket, event: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    socket.emit(event, payload, (res: unknown) => resolve(res as Record<string, unknown>));
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface HistoryEvent {
  scope: string;
  scopeId: string;
  messages: ChatMessage[];
  serverTime: string;
}

function collectChat(socket: Socket) {
  const messages: ChatMessage[] = [];
  const histories: HistoryEvent[] = [];
  socket.on('chat:new_message', (data: unknown) => {
    messages.push(data as ChatMessage);
  });
  socket.on('chat:history', (data: unknown) => {
    histories.push(data as HistoryEvent);
  });
  return { messages, histories };
}

/** Wait until `check()` is true (polling — broadcasts may lag the ack). */
async function waitFor(check: () => boolean, label: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await sleep(25);
  }
  assert.ok(check(), `timed out waiting for: ${label}`);
}

test('chat store: history is capped, oldest-first, and text is validated', () => {
  const store = new InMemoryChatStore();
  for (let i = 0; i < CHAT_HISTORY_LIMIT + 5; i++) {
    store.add({
      scope: 'table',
      scopeId: 't1',
      userId: 'u1',
      displayName: 'Alice',
      avatarUrl: null,
      text: `msg ${i}`,
    });
  }
  const history = store.history('table', 't1');
  assert.equal(history.length, CHAT_HISTORY_LIMIT);
  assert.equal(history[0]!.text, 'msg 5', 'oldest messages are evicted first');
  assert.equal(history[history.length - 1]!.text, `msg ${CHAT_HISTORY_LIMIT + 4}`);
  assert.deepEqual(store.history('table', 't1', 2).map((m) => m.text), [
    `msg ${CHAT_HISTORY_LIMIT + 3}`,
    `msg ${CHAT_HISTORY_LIMIT + 4}`,
  ]);
  assert.equal(store.history('table', 't1', 0).length, 0, 'limit 0 returns no messages (slice(-0) is slice(0))');
  assert.equal(store.history('tournament', 't1').length, 0, 'scopes are separate rooms');
  assert.equal(store.history('table', 'other').length, 0, 'tables are separate rooms');

  assert.equal(isChatScope('table'), true);
  assert.equal(isChatScope('tournament'), true);
  assert.equal(isChatScope('room'), false);
  assert.equal(isChatScope(undefined), false);
  // CHAT-02 — cleanChatText now returns a result object; the product
  // length limit is 500 (was the 2000-char transport bound in CHAT-01).
  assert.deepEqual(cleanChatText('  hello  '), { ok: true, text: 'hello' }, 'text is trimmed');
  assert.deepEqual(cleanChatText('   '), { ok: false, error: 'invalid_payload' }, 'blank text is invalid');
  assert.deepEqual(cleanChatText(''), { ok: false, error: 'invalid_payload' });
  assert.deepEqual(cleanChatText(42), { ok: false, error: 'invalid_payload' });
  assert.deepEqual(cleanChatText('x'.repeat(501)), { ok: false, error: 'message_too_long' });
  assert.equal((cleanChatText('x'.repeat(500)) as { ok: true; text: string }).text.length, 500);
  assert.equal(chatDisplayName({ fullName: 'Alice', nickname: 'ali' }), 'Alice (ali)');
  assert.equal(chatDisplayName({ fullName: 'Alice', nickname: null }), 'Alice');
});

test('table chat reaches only that table; tournament chat reaches the whole tournament', async () => {
  const { server, base } = await startTestServer();
  const sockets: Socket[] = [];
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const alice = await loginOk(base, 'alice@company.com');
    const bob = await loginOk(base, 'bob@company.com');
    const carol = await loginOk(base, 'carol@company.com');
    const dave = await loginOk(base, 'dave@company.com');
    const eve = await loginOk(base, 'eve@company.com');
    const frank = await loginOk(base, 'frank@company.com');

    // Tournament A (alice, bob, carol, dave — one table) and
    // tournament B (eve, frank — a different table).
    const a = await startTournament(base, admin, 'CHAT-01 A', [alice, bob, carol, dave]);
    const b = await startTournament(base, admin, 'CHAT-01 B', [eve, frank]);

    // Alice gives herself a nickname + avatar, so the message can
    // prove the sender fields are snapshotted from the profile.
    await patchOk(base, alice.token, '/api/users/me', {
      nickname: 'ali',
      avatarUrl: 'https://example.com/avatars/alice.png',
    });

    const aliceSocket = await connectOk(base, alice);
    const bobSocket = await connectOk(base, bob);
    const daveSocket = await connectOk(base, dave);
    const eveSocket = await connectOk(base, eve);
    sockets.push(aliceSocket, bobSocket, daveSocket, eveSocket);
    const aliceChat = collectChat(aliceSocket);
    const bobChat = collectChat(bobSocket);
    const daveChat = collectChat(daveSocket);
    const eveChat = collectChat(eveSocket);

    // Alice + bob join table A; eve joins table B; dave joins only the
    // tournament A room (registered, but not at a table).
    for (const [socket, tableId] of [
      [aliceSocket, a.tableId],
      [bobSocket, a.tableId],
      [eveSocket, b.tableId],
    ] as const) {
      const ack = await emitAck(socket, 'game:join_table', { tableId });
      assert.equal(ack.ok, true, JSON.stringify(ack));
    }
    const daveJoin = await emitAck(daveSocket, 'tournament:join', { tournamentId: a.tournamentId });
    assert.equal(daveJoin.ok, true, JSON.stringify(daveJoin));

    // Table chat at A: bob (same table) receives it; dave (tournament
    // room only) and eve (table B) never do.
    const tableAck = await emitAck(aliceSocket, 'chat:send', {
      scope: 'table',
      scopeId: a.tableId,
      text: '  good luck all  ',
    });
    assert.equal(tableAck.ok, true, JSON.stringify(tableAck));
    const sent = tableAck['message'] as ChatMessage;
    assert.equal(sent.scope, 'table');
    assert.equal(sent.scopeId, a.tableId);
    assert.equal(sent.userId, alice.user.id);
    assert.equal(sent.displayName, 'Alice (ali)');
    assert.equal(sent.avatarUrl, 'https://example.com/avatars/alice.png');
    assert.equal(sent.text, 'good luck all', 'text is trimmed server-side');
    assert.ok(!Number.isNaN(Date.parse(sent.createdAt)), 'createdAt is a server timestamp');
    assert.ok(typeof sent.id === 'string' && sent.id.length > 0);
    await waitFor(() => bobChat.messages.length === 1, 'bob receives the table message');
    assert.deepEqual(
      bobChat.messages[0],
      { ...sent, serverTime: sent.createdAt },
      'the broadcast carries the stored message plus serverTime',
    );
    await sleep(300);
    assert.equal(daveChat.messages.length, 0, 'tournament-room-only player sees no table chat');
    assert.equal(eveChat.messages.length, 0, 'player at another table sees no table chat');

    // Table chat at B does not leak to table A either.
    const bAck = await emitAck(eveSocket, 'chat:send', {
      scope: 'table',
      scopeId: b.tableId,
      text: 'hello from B',
    });
    assert.equal(bAck.ok, true, JSON.stringify(bAck));
    await waitFor(() => eveChat.messages.length === 1, 'eve receives her own table message');
    await sleep(300);
    assert.equal(aliceChat.messages.length, 1, 'table A sees no table B chat');
    assert.equal(bobChat.messages.length, 1);

    // Tournament chat at A reaches everyone in the tournament — the
    // table players and dave in the tournament room — but not eve.
    const tourneyAck = await emitAck(aliceSocket, 'chat:send', {
      scope: 'tournament',
      scopeId: a.tournamentId,
      text: 'break in 10',
    });
    assert.equal(tourneyAck.ok, true, JSON.stringify(tourneyAck));
    await waitFor(
      () => bobChat.messages.length === 2 && daveChat.messages.length === 1,
      'tournament chat reaches the table and the tournament room',
    );
    assert.equal(daveChat.messages[0]!.scope, 'tournament');
    assert.equal(daveChat.messages[0]!.text, 'break in 10');
    await sleep(300);
    assert.equal(eveChat.messages.length, 1, 'tournament B sees no tournament A chat');
    assert.equal(aliceChat.messages.length, 2, 'sender also receives the broadcast');
  } finally {
    for (const socket of sockets) socket.close();
    server.close();
  }
});

test('history loads on join, oldest first, for both scopes', async () => {
  const { server, base } = await startTestServer();
  const sockets: Socket[] = [];
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const alice = await loginOk(base, 'alice@company.com');
    const bob = await loginOk(base, 'bob@company.com');
    const carol = await loginOk(base, 'carol@company.com');
    const a = await startTournament(base, admin, 'CHAT-01 History', [alice, bob, carol]);

    const aliceSocket = await connectOk(base, alice);
    sockets.push(aliceSocket);
    const joinAck = await emitAck(aliceSocket, 'game:join_table', { tableId: a.tableId });
    assert.equal(joinAck.ok, true, JSON.stringify(joinAck));
    await emitAck(aliceSocket, 'chat:send', { scope: 'table', scopeId: a.tableId, text: 'table one' });
    await emitAck(aliceSocket, 'chat:send', { scope: 'table', scopeId: a.tableId, text: 'table two' });
    await emitAck(aliceSocket, 'chat:send', {
      scope: 'tournament',
      scopeId: a.tournamentId,
      text: 'tournament one',
    });
    await sleep(200);

    // Carol joins the table late: she gets both histories, in order.
    // (Listeners must be attached BEFORE the join — the server emits
    // history inside the join handler, same trap as WS-04 snapshots.)
    const carolSocket = await connectOk(base, carol);
    sockets.push(carolSocket);
    const carolChat = collectChat(carolSocket);
    const ack = await emitAck(carolSocket, 'game:join_table', { tableId: a.tableId });
    assert.equal(ack.ok, true, JSON.stringify(ack));
    await waitFor(() => carolChat.histories.length === 2, 'carol receives both histories');
    const tableHistory = carolChat.histories.find((h) => h.scope === 'table')!;
    const tourneyHistory = carolChat.histories.find((h) => h.scope === 'tournament')!;
    assert.equal(tableHistory.scopeId, a.tableId);
    assert.deepEqual(
      tableHistory.messages.map((m) => m.text),
      ['table one', 'table two'],
      'table history is oldest-first',
    );
    assert.deepEqual(
      tourneyHistory.messages.map((m) => m.text),
      ['tournament one'],
    );
    assert.ok(!Number.isNaN(Date.parse(tableHistory.serverTime)));

    // Bob joins only the tournament room late: tournament history only.
    const bobSocket = await connectOk(base, bob);
    sockets.push(bobSocket);
    const bobChat = collectChat(bobSocket);
    const bobAck = await emitAck(bobSocket, 'tournament:join', { tournamentId: a.tournamentId });
    assert.equal(bobAck.ok, true, JSON.stringify(bobAck));
    await waitFor(() => bobChat.histories.length === 1, 'bob receives the tournament history');
    assert.equal(bobChat.histories[0]!.scope, 'tournament');
    assert.deepEqual(
      bobChat.histories[0]!.messages.map((m) => m.text),
      ['tournament one'],
    );
  } finally {
    for (const socket of sockets) socket.close();
    server.close();
  }
});

test('chat:send rejects bad scopes, bad rooms, outsiders and blank text', async () => {
  const { server, base } = await startTestServer();
  const sockets: Socket[] = [];
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const alice = await loginOk(base, 'alice@company.com');
    const bob = await loginOk(base, 'bob@company.com');
    const carol = await loginOk(base, 'carol@company.com');
    const eve = await loginOk(base, 'eve@company.com');
    const frank = await loginOk(base, 'frank@company.com');
    const a = await startTournament(base, admin, 'CHAT-01 Errors', [alice, bob, carol]);
    const b = await startTournament(base, admin, 'CHAT-01 Errors B', [eve, frank]);

    const aliceSocket = await connectOk(base, alice);
    const eveSocket = await connectOk(base, eve);
    sockets.push(aliceSocket, eveSocket);
    const aliceChat = collectChat(aliceSocket);
    const ackA = await emitAck(aliceSocket, 'game:join_table', { tableId: a.tableId });
    assert.equal(ackA.ok, true, JSON.stringify(ackA));
    const ackB = await emitAck(eveSocket, 'game:join_table', { tableId: b.tableId });
    assert.equal(ackB.ok, true, JSON.stringify(ackB));

    const cases: { payload: Record<string, unknown>; error: string }[] = [
      { payload: { scope: 'room', scopeId: a.tableId, text: 'x' }, error: 'invalid_payload' },
      { payload: { scope: 'table', scopeId: a.tableId, text: '   ' }, error: 'invalid_payload' },
      { payload: { scope: 'table', scopeId: a.tableId, text: '' }, error: 'invalid_payload' },
      { payload: { scope: 'table', scopeId: a.tableId, text: 42 }, error: 'invalid_payload' },
      { payload: { scope: 'table', scopeId: a.tableId, text: 'x'.repeat(501) }, error: 'message_too_long' },
      { payload: { scope: 'table', scopeId: 'no-such-table', text: 'x' }, error: 'table_not_found' },
      { payload: { scope: 'tournament', scopeId: 'no-such-tournament', text: 'x' }, error: 'tournament_not_found' },
    ];
    for (const { payload, error } of cases) {
      const res = await emitAck(aliceSocket, 'chat:send', payload);
      assert.equal(res.ok, false, `${JSON.stringify(payload)} should fail`);
      assert.equal(res['error'], error, `${JSON.stringify(payload)} -> ${JSON.stringify(res)}`);
    }

    // Eve is seated at table B, not table A, and not registered in
    // tournament A: both scopes reject her.
    const notSeated = await emitAck(eveSocket, 'chat:send', {
      scope: 'table',
      scopeId: a.tableId,
      text: 'let me in',
    });
    assert.equal(notSeated['error'], 'not_seated');
    const notRegistered = await emitAck(eveSocket, 'chat:send', {
      scope: 'tournament',
      scopeId: a.tournamentId,
      text: 'let me in',
    });
    assert.equal(notRegistered['error'], 'not_registered');

    // An admin may speak in any room (spectator), even without a seat.
    const adminSocket = await connectOk(base, admin);
    sockets.push(adminSocket);
    const adminAck = await emitAck(adminSocket, 'chat:send', {
      scope: 'table',
      scopeId: a.tableId,
      text: 'admin here',
    });
    assert.equal(adminAck.ok, true, JSON.stringify(adminAck));

    // A rejection sends nothing to the table: the only message alice
    // ever receives is the admin's (sent after all the rejections).
    await waitFor(() => aliceChat.messages.length === 1, 'alice receives only the admin message');
    assert.equal(aliceChat.messages[0]!.text, 'admin here');
    assert.equal(
      aliceChat.messages.filter((m) => m.text === 'let me in').length,
      0,
      'rejected messages are never broadcast',
    );
  } finally {
    for (const socket of sockets) socket.close();
    server.close();
  }
});
