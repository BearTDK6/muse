import assert from 'node:assert/strict';
import test from 'node:test';
import { io, type Socket } from 'socket.io-client';
import { parseAllowedEmails } from '../src/auth.ts';
import {
  CHAT_MESSAGE_MAX_LENGTH,
  CHAT_RATE_LIMIT_MAX_MESSAGES,
  CHAT_RATE_LIMIT_WINDOW_MS,
  chatDisplayName,
  cleanChatText,
  InMemoryChatMuteStore,
  InMemoryChatRateLimiter,
  sanitizeChatText,
  type ChatMessage,
  type ChatStore,
} from '../src/chat.ts';
import { InMemoryAuditLogStore } from '../src/audit.ts';
import { InMemoryGameStateStore } from '../src/game-state.ts';
import { InMemoryIdempotencyStore } from '../src/idempotency.ts';
import { InMemoryRegistrationStore } from '../src/registrations.ts';
import { createAppServer } from '../src/server.ts';
import { InMemoryTableStore } from '../src/tables.ts';
import { InMemoryTournamentStore } from '../src/tournaments.ts';
import { InMemoryUserStore } from '../src/users.ts';

// CHAT-02 acceptance (docs/task-breakdown.md):
// - a muted user cannot send (per room; unmute / expiry restores it);
// - a spam burst is throttled (per-user rate limit, rejected sends
//   never consume budget, other users are unaffected);
// - message length limit (500) + input sanitization (control chars
//   stripped before storage/broadcast);
// - killing the chat path leaves the game running (a chat store that
//   throws answers `chat_unavailable`; joins and game actions still
//   work).

const SECRET = 'chat-02-test-secret';
const EMAILS =
  'admin@company.com,alice@company.com,bob@company.com,carol@company.com,dave@company.com,eve@company.com,frank@company.com';

interface LoginBody {
  token: string;
  user: Record<string, unknown> & { id: string };
}

async function startTestServer(extra: Record<string, unknown> = {}) {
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
    ...extra,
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

interface MutedEvent {
  scope: string;
  scopeId: string;
  userId: string;
  muted: boolean;
  mutedUntil: string | null;
}

function collectChat(socket: Socket) {
  const messages: ChatMessage[] = [];
  const mutedEvents: MutedEvent[] = [];
  socket.on('chat:new_message', (data: unknown) => {
    messages.push(data as ChatMessage);
  });
  socket.on('chat:muted', (data: unknown) => {
    mutedEvents.push(data as MutedEvent);
  });
  return { messages, mutedEvents };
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

test('sanitize + length limit: control chars are stripped, 500 is the cap', () => {
  assert.equal(CHAT_MESSAGE_MAX_LENGTH, 500);
  assert.equal(sanitizeChatText('a\u0000b\u0007c\u007Fd\u0085e'), 'abcde');
  assert.equal(sanitizeChatText('a\r\nb'), 'a\nb', 'carriage returns are stripped');
  assert.equal(sanitizeChatText('a\tb\nc 😀'), 'a\tb\nc 😀', 'tab, newline and emoji survive');
  assert.deepEqual(cleanChatText('a\u0000b'), { ok: true, text: 'ab' });
  assert.deepEqual(cleanChatText('\u0000\u0007  '), { ok: false, error: 'invalid_payload' });
  assert.deepEqual(cleanChatText('x'.repeat(500)), { ok: true, text: 'x'.repeat(500) });
  assert.deepEqual(cleanChatText('x'.repeat(501)), { ok: false, error: 'message_too_long' });
  // Control chars do not count towards the limit once stripped.
  assert.deepEqual(cleanChatText('x'.repeat(500) + '\u0000'.repeat(10)), {
    ok: true,
    text: 'x'.repeat(500),
  });
  assert.equal(chatDisplayName({ fullName: 'Alice', nickname: 'ali' }), 'Alice (ali)');
});

test('rate limiter: 10 per 10s sliding window, per user, rejected sends cost nothing', () => {
  assert.equal(CHAT_RATE_LIMIT_MAX_MESSAGES, 10);
  assert.equal(CHAT_RATE_LIMIT_WINDOW_MS, 10_000);
  const limiter = new InMemoryChatRateLimiter();
  const t0 = 1_000_000;
  for (let i = 0; i < CHAT_RATE_LIMIT_MAX_MESSAGES; i++) {
    assert.equal(limiter.check('u1', t0 + i).allowed, true);
    limiter.record('u1', t0 + i);
  }
  const denied = limiter.check('u1', t0 + 10);
  assert.equal(denied.allowed, false);
  assert.equal(denied.retryAfterMs, CHAT_RATE_LIMIT_WINDOW_MS - 10);
  // A denied check records nothing: the retry time does not move.
  assert.deepEqual(limiter.check('u1', t0 + 10), denied);
  // Another user is unaffected.
  assert.equal(limiter.check('u2', t0 + 10).allowed, true);
  // The window slides: once the oldest message ages out, sending works.
  assert.equal(limiter.check('u1', t0 + 9999).allowed, false, '1ms before the window slides it is still full');
  assert.equal(limiter.check('u1', t0 + CHAT_RATE_LIMIT_WINDOW_MS).allowed, true, 'exactly at the boundary the oldest message has aged out');
});

test('mute store: per-room, indefinite or timed, expired mutes do not count', () => {
  const mutes = new InMemoryChatMuteStore();
  const t0 = 2_000_000;
  assert.equal(mutes.isMuted('table', 't1', 'u1', t0), false);
  const indefinite = mutes.mute('table', 't1', 'u1', null, t0);
  assert.equal(indefinite.mutedUntil, null);
  assert.equal(mutes.isMuted('table', 't1', 'u1', t0), true);
  // A table mute never silences tournament chat (or another table).
  assert.equal(mutes.isMuted('tournament', 't1', 'u1', t0), false);
  assert.equal(mutes.isMuted('table', 't2', 'u1', t0), false);
  assert.equal(mutes.unmute('table', 't1', 'u1'), true);
  assert.equal(mutes.unmute('table', 't1', 'u1'), false, 'second unmute finds nothing');
  assert.equal(mutes.isMuted('table', 't1', 'u1', t0), false);

  const timed = mutes.mute('tournament', 'tr1', 'u1', 1000, t0);
  assert.ok(timed.mutedUntil !== null && Date.parse(timed.mutedUntil) === t0 + 1000);
  assert.equal(mutes.isMuted('tournament', 'tr1', 'u1', t0 + 999), true);
  assert.equal(mutes.isMuted('tournament', 'tr1', 'u1', t0 + 1000), false, 'expired at the deadline');
  assert.equal(mutes.find('tournament', 'tr1', 'u1', t0 + 1000), null, 'expired mutes are pruned on read');
});

test('muted user cannot send in that room; unmute and expiry restore it', async () => {
  const { server, base } = await startTestServer();
  const sockets: Socket[] = [];
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const alice = await loginOk(base, 'alice@company.com');
    const bob = await loginOk(base, 'bob@company.com');
    const carol = await loginOk(base, 'carol@company.com');
    const a = await startTournament(base, admin, 'CHAT-02 Mute', [alice, bob, carol]);

    const adminSocket = await connectOk(base, admin);
    const aliceSocket = await connectOk(base, alice);
    const bobSocket = await connectOk(base, bob);
    sockets.push(adminSocket, aliceSocket, bobSocket);
    const bobChat = collectChat(bobSocket);
    const aliceChat = collectChat(aliceSocket);
    for (const socket of [aliceSocket, bobSocket]) {
      const ack = await emitAck(socket, 'game:join_table', { tableId: a.tableId });
      assert.equal(ack.ok, true, JSON.stringify(ack));
    }

    // Admin mutes alice at the table: the room hears `chat:muted`,
    // alice's table sends are rejected, nothing is broadcast.
    const muteAck = await emitAck(adminSocket, 'chat:mute', {
      scope: 'table',
      scopeId: a.tableId,
      userId: alice.user.id,
      muted: true,
    });
    assert.equal(muteAck.ok, true, JSON.stringify(muteAck));
    assert.equal(muteAck['muted'], true);
    assert.equal(muteAck['mutedUntil'], null, 'no duration = indefinite');
    await waitFor(() => bobChat.mutedEvents.length === 1, 'bob hears chat:muted');
    assert.equal(bobChat.mutedEvents[0]!.scope, 'table');
    assert.equal(bobChat.mutedEvents[0]!.scopeId, a.tableId);
    assert.equal(bobChat.mutedEvents[0]!.userId, alice.user.id);
    assert.equal(bobChat.mutedEvents[0]!.muted, true);
    assert.equal(bobChat.mutedEvents[0]!.mutedUntil, null);
    const mutedSend = await emitAck(aliceSocket, 'chat:send', {
      scope: 'table',
      scopeId: a.tableId,
      text: 'can you hear me',
    });
    assert.equal(mutedSend.ok, false);
    assert.equal(mutedSend['error'], 'muted');
    await sleep(300);
    assert.equal(bobChat.messages.length, 0, 'muted message is never broadcast');
    assert.equal(aliceChat.messages.length, 0);

    // The mute is per-room: alice can still speak in tournament chat.
    const tourneyOk = await emitAck(aliceSocket, 'chat:send', {
      scope: 'tournament',
      scopeId: a.tournamentId,
      text: 'tournament still works',
    });
    assert.equal(tourneyOk.ok, true, JSON.stringify(tourneyOk));
    await waitFor(() => bobChat.messages.length === 1, 'tournament chat still works while table-muted');

    // Unmute restores table chat.
    const unmuteAck = await emitAck(adminSocket, 'chat:mute', {
      scope: 'table',
      scopeId: a.tableId,
      userId: alice.user.id,
      muted: false,
    });
    assert.equal(unmuteAck.ok, true, JSON.stringify(unmuteAck));
    await waitFor(() => bobChat.mutedEvents.length === 2, 'bob hears the unmute');
    assert.equal(bobChat.mutedEvents[1]!.muted, false);
    const afterUnmute = await emitAck(aliceSocket, 'chat:send', {
      scope: 'table',
      scopeId: a.tableId,
      text: 'i am back',
    });
    assert.equal(afterUnmute.ok, true, JSON.stringify(afterUnmute));
    await waitFor(() => bobChat.messages.length === 2, 'table chat works after unmute');

    // A timed mute expires on its own.
    const timedMute = await emitAck(adminSocket, 'chat:mute', {
      scope: 'table',
      scopeId: a.tableId,
      userId: alice.user.id,
      muted: true,
      durationMs: 200,
    });
    assert.equal(timedMute.ok, true, JSON.stringify(timedMute));
    assert.ok(typeof timedMute['mutedUntil'] === 'string');
    const stillMuted = await emitAck(aliceSocket, 'chat:send', {
      scope: 'table',
      scopeId: a.tableId,
      text: 'too soon',
    });
    assert.equal(stillMuted['error'], 'muted');
    await sleep(300);
    const afterExpiry = await emitAck(aliceSocket, 'chat:send', {
      scope: 'table',
      scopeId: a.tableId,
      text: 'mute expired',
    });
    assert.equal(afterExpiry.ok, true, JSON.stringify(afterExpiry));
  } finally {
    for (const socket of sockets) socket.close();
    server.close();
  }
});

test('chat:mute validation: only admins, real users and rooms, sane durations', async () => {
  const { server, base } = await startTestServer();
  const sockets: Socket[] = [];
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const alice = await loginOk(base, 'alice@company.com');
    const bob = await loginOk(base, 'bob@company.com');
    const carol = await loginOk(base, 'carol@company.com');
    const a = await startTournament(base, admin, 'CHAT-02 Mute validation', [alice, bob, carol]);

    const adminSocket = await connectOk(base, admin);
    const aliceSocket = await connectOk(base, alice);
    sockets.push(adminSocket, aliceSocket);

    const cases: { payload: Record<string, unknown>; error: string }[] = [
      { payload: { scope: 'room', scopeId: a.tableId, userId: alice.user.id, muted: true }, error: 'invalid_payload' },
      { payload: { scope: 'table', scopeId: a.tableId, userId: alice.user.id }, error: 'invalid_payload' },
      { payload: { scope: 'table', scopeId: a.tableId, userId: alice.user.id, muted: 'yes' }, error: 'invalid_payload' },
      { payload: { scope: 'table', scopeId: a.tableId, userId: alice.user.id, muted: true, durationMs: 0 }, error: 'invalid_payload' },
      { payload: { scope: 'table', scopeId: a.tableId, userId: alice.user.id, muted: true, durationMs: -5 }, error: 'invalid_payload' },
      { payload: { scope: 'table', scopeId: a.tableId, userId: alice.user.id, muted: true, durationMs: 1.5 }, error: 'invalid_payload' },
      { payload: { scope: 'table', scopeId: a.tableId, userId: alice.user.id, muted: true, durationMs: 25 * 60 * 60 * 1000 }, error: 'invalid_payload' },
      { payload: { scope: 'table', scopeId: 'no-such-table', userId: alice.user.id, muted: true }, error: 'table_not_found' },
      { payload: { scope: 'tournament', scopeId: 'no-such-tournament', userId: alice.user.id, muted: true }, error: 'tournament_not_found' },
      { payload: { scope: 'table', scopeId: a.tableId, userId: 'no-such-user', muted: true }, error: 'user_not_found' },
    ];
    for (const { payload, error } of cases) {
      const res = await emitAck(adminSocket, 'chat:mute', payload);
      assert.equal(res.ok, false, `${JSON.stringify(payload)} should fail`);
      assert.equal(res['error'], error, `${JSON.stringify(payload)} -> ${JSON.stringify(res)}`);
    }

    // A non-admin cannot mute anyone.
    const forbidden = await emitAck(aliceSocket, 'chat:mute', {
      scope: 'table',
      scopeId: a.tableId,
      userId: bob.user.id,
      muted: true,
    });
    assert.equal(forbidden.ok, false);
    assert.equal(forbidden['error'], 'forbidden');
  } finally {
    for (const socket of sockets) socket.close();
    server.close();
  }
});

test('spam burst is throttled per user; other users are unaffected', async () => {
  const { server, base } = await startTestServer();
  const sockets: Socket[] = [];
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const alice = await loginOk(base, 'alice@company.com');
    const bob = await loginOk(base, 'bob@company.com');
    const carol = await loginOk(base, 'carol@company.com');
    const a = await startTournament(base, admin, 'CHAT-02 Rate limit', [alice, bob, carol]);

    const aliceSocket = await connectOk(base, alice);
    const bobSocket = await connectOk(base, bob);
    sockets.push(aliceSocket, bobSocket);
    const bobChat = collectChat(bobSocket);
    for (const socket of [aliceSocket, bobSocket]) {
      const ack = await emitAck(socket, 'game:join_table', { tableId: a.tableId });
      assert.equal(ack.ok, true, JSON.stringify(ack));
    }

    for (let i = 0; i < CHAT_RATE_LIMIT_MAX_MESSAGES; i++) {
      const res = await emitAck(aliceSocket, 'chat:send', {
        scope: 'table',
        scopeId: a.tableId,
        text: `burst ${i}`,
      });
      assert.equal(res.ok, true, `message ${i}: ${JSON.stringify(res)}`);
    }
    await waitFor(() => bobChat.messages.length === CHAT_RATE_LIMIT_MAX_MESSAGES, 'bob receives the burst');
    const throttled = await emitAck(aliceSocket, 'chat:send', {
      scope: 'table',
      scopeId: a.tableId,
      text: 'one too many',
    });
    assert.equal(throttled.ok, false);
    assert.equal(throttled['error'], 'rate_limited');
    assert.ok(
      typeof throttled['retryAfterMs'] === 'number' && throttled['retryAfterMs'] > 0 && throttled['retryAfterMs'] <= CHAT_RATE_LIMIT_WINDOW_MS,
      `retryAfterMs: ${JSON.stringify(throttled)}`,
    );
    await sleep(300);
    assert.equal(bobChat.messages.length, CHAT_RATE_LIMIT_MAX_MESSAGES, 'throttled message is never broadcast');

    // Bob has his own budget: his burst still goes through.
    const bobOk = await emitAck(bobSocket, 'chat:send', {
      scope: 'table',
      scopeId: a.tableId,
      text: 'bob is fine',
    });
    assert.equal(bobOk.ok, true, JSON.stringify(bobOk));
  } finally {
    for (const socket of sockets) socket.close();
    server.close();
  }
});

test('length limit and sanitization apply at chat:send', async () => {
  const { server, base } = await startTestServer();
  const sockets: Socket[] = [];
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const alice = await loginOk(base, 'alice@company.com');
    const bob = await loginOk(base, 'bob@company.com');
    const carol = await loginOk(base, 'carol@company.com');
    const a = await startTournament(base, admin, 'CHAT-02 Length', [alice, bob, carol]);

    const aliceSocket = await connectOk(base, alice);
    const bobSocket = await connectOk(base, bob);
    sockets.push(aliceSocket, bobSocket);
    const bobChat = collectChat(bobSocket);
    for (const socket of [aliceSocket, bobSocket]) {
      const ack = await emitAck(socket, 'game:join_table', { tableId: a.tableId });
      assert.equal(ack.ok, true, JSON.stringify(ack));
    }

    const tooLong = await emitAck(aliceSocket, 'chat:send', {
      scope: 'table',
      scopeId: a.tableId,
      text: 'x'.repeat(501),
    });
    assert.equal(tooLong.ok, false);
    assert.equal(tooLong['error'], 'message_too_long');
    const atLimit = await emitAck(aliceSocket, 'chat:send', {
      scope: 'table',
      scopeId: a.tableId,
      text: 'y'.repeat(500),
    });
    assert.equal(atLimit.ok, true, JSON.stringify(atLimit));

    const dirty = await emitAck(aliceSocket, 'chat:send', {
      scope: 'table',
      scopeId: a.tableId,
      text: 'a\u0000b\u0007c',
    });
    assert.equal(dirty.ok, true, JSON.stringify(dirty));
    assert.equal((dirty['message'] as ChatMessage).text, 'abc', 'control chars are stripped before storage');
    await waitFor(() => bobChat.messages.length === 2, 'bob receives both accepted messages');
    assert.equal(bobChat.messages[1]!.text, 'abc', 'broadcast carries the sanitized text');
  } finally {
    for (const socket of sockets) socket.close();
    server.close();
  }
});

/** A chat store that is completely dead: every operation throws. */
class FailingChatStore implements ChatStore {
  add(): ChatMessage {
    throw new Error('chat store is down');
  }

  history(): ChatMessage[] {
    throw new Error('chat store is down');
  }
}

test('a dead chat path never blocks the game', async () => {
  const { server, base } = await startTestServer({ chat: new FailingChatStore() });
  const sockets: Socket[] = [];
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const alice = await loginOk(base, 'alice@company.com');
    const bob = await loginOk(base, 'bob@company.com');
    const carol = await loginOk(base, 'carol@company.com');
    const a = await startTournament(base, admin, 'CHAT-02 Isolation', [alice, bob, carol]);

    const adminSocket = await connectOk(base, admin);
    const aliceSocket = await connectOk(base, alice);
    sockets.push(adminSocket, aliceSocket);

    // Join still succeeds even though history throws.
    const joinAck = await emitAck(aliceSocket, 'game:join_table', { tableId: a.tableId });
    assert.equal(joinAck.ok, true, JSON.stringify(joinAck));

    // chat:send answers `chat_unavailable` instead of hanging or dying.
    const chatRes = await emitAck(aliceSocket, 'chat:send', {
      scope: 'table',
      scopeId: a.tableId,
      text: 'hello?',
    });
    assert.equal(chatRes.ok, false);
    assert.equal(chatRes['error'], 'chat_unavailable');

    // chat:mute does NOT touch the dead message store (mutes live in
    // their own store), so moderation keeps working too.
    const muteRes = await emitAck(adminSocket, 'chat:mute', {
      scope: 'table',
      scopeId: a.tableId,
      userId: alice.user.id,
      muted: true,
    });
    assert.equal(muteRes.ok, true, JSON.stringify(muteRes));
    // The mute itself took effect: alice now gets `muted`, not a chat
    // error, when she tries to send.
    const afterMute = await emitAck(aliceSocket, 'chat:send', {
      scope: 'table',
      scopeId: a.tableId,
      text: 'muted?',
    });
    assert.equal(afterMute['error'], 'muted');

    // The game path is untouched: the admin can still deal a hand,
    // and a player action gets a normal game answer (not a chat error).
    const startAck = await emitAck(adminSocket, 'game:start_hand', { tableId: a.tableId });
    assert.equal(startAck.ok, true, JSON.stringify(startAck));
    const actionRes = await emitAck(aliceSocket, 'game:action', {
      tableId: a.tableId,
      action: 'call',
      idempotencyKey: 'chat-02-isolation-action-1',
    });
    assert.ok(
      actionRes.ok === true || (typeof actionRes['error'] === 'string' && actionRes['error'] !== 'chat_unavailable' && actionRes['error'] !== 'internal_error'),
      `game action still answered normally: ${JSON.stringify(actionRes)}`,
    );
    // The socket is still alive: a second chat attempt is answered, not dropped.
    // (It now hits the mute first — `muted`, not `chat_unavailable` —
    // because the mute above took effect.)
    const chatAgain = await emitAck(aliceSocket, 'chat:send', {
      scope: 'table',
      scopeId: a.tableId,
      text: 'still here?',
    });
    assert.equal(chatAgain['error'], 'muted');
  } finally {
    for (const socket of sockets) socket.close();
    server.close();
  }
});
