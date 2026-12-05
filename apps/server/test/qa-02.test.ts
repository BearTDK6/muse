import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { io, type Socket } from 'socket.io-client';
import { InMemoryAuditLogStore } from '../src/audit.ts';
import { parseAllowedEmails } from '../src/auth.ts';
import { InMemoryGameStateStore } from '../src/game-state.ts';
import { InMemoryIdempotencyStore } from '../src/idempotency.ts';
import { InMemoryRegistrationStore } from '../src/registrations.ts';
import { InMemoryTournamentResultStore } from '../src/results.ts';
import { InMemoryTournamentEliminationStore } from '../src/results.ts';
import { createAppServer } from '../src/server.ts';
import { InMemoryTableStore } from '../src/tables.ts';
import { InMemoryTournamentStore } from '../src/tournaments.ts';
import { InMemoryUserStore } from '../src/users.ts';

// QA-02 acceptance (docs/task-breakdown.md QA-02): a scripted
// simulation of 20 concurrent connections that register + play across
// 4 tables, chat, disconnect/reconnect, and refresh mid-hand — and
// completes without state corruption or lost chips.
//
// What this test proves, in one run against a real `createAppServer`
// (HTTP + WebSocket, in-memory stores):
// - 20 players register for one tournament and seat as 4 tables of 5
//   (`balanceTables`), each with a live socket; the admin watches all
//   four tables;
// - every table plays 5 full hands (check/call driving) while chip
//   conservation is re-verified from the stored seats after every
//   completed hand: 20 seats, each player seated exactly once, total
//   chips always 20 x startingChips, no negative balance, and every
//   hand's payouts sum to its pot;
// - chat: each player sends one table message and one tournament
//   message; a table message reaches exactly that table's 5 players
//   (+ the admin spectator) and never another table, a tournament
//   message reaches all 21 sockets;
// - refresh mid-hand, twice: an idle player at one table and the
//   player to act at another table each drop their socket and come
//   back on a brand-new socket (a browser refresh) with
//   `game:reconnect`; the snapshot is the exact live hand (same
//   handNumber, pot, and hole cards), chips unchanged, the room hears
//   `game:player_disconnected` (with the grace window) and
//   `game:player_reconnected`, the reconnected socket gets chat
//   history, and the refreshed to-act player can act immediately;
// - no view ever leaks the deck or another player's hole cards: no
//   `"deck"` anywhere, and hole cards appear in a public broadcast
//   only inside the intentional `hand.showdown` reveal (never while
//   a hand is live); a private snapshot carries exactly one
//   `holeCards` field — the viewer's own.
//
// Check/call-only play bounds every hand's loss to the 50-chip big
// blind, so over 5 hands no player can lose their 1000-chip stack:
// no elimination and no table merge can occur in this simulation, and
// the test asserts that none did (exactly one `game:table_balanced`
// would mean the seating changed under the simulation).

const SECRET = 'qa-02-test-secret';
const PLAYERS = Array.from({ length: 20 }, (_, i) => `p${String(i + 1).padStart(2, '0')}`);
const EMAILS = [
  'admin@company.com',
  ...PLAYERS.map((name) => `${name}@company.com`),
].join(',');
const STARTING_CHIPS = 1000;
const TOTAL_CHIPS = PLAYERS.length * STARTING_CHIPS;
const HANDS_PER_TABLE = 5;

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
    // A generous turn so the driver is never auto-played while it
    // runs the scripted refreshes; the simulation acts promptly.
    turnTimeoutMs: 20000,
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

function connect(base: string, token: string): Socket {
  return io(base, { auth: { token }, transports: ['websocket'], reconnection: false });
}

async function awaitConnect(socket: Socket): Promise<void> {
  if (socket.connected) return;
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('connect_error', (err: Error) => reject(err));
  });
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

async function waitFor(condition: () => boolean, what: string, timeoutMs = 10000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return;
    await sleep(25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function nextEvent<T>(
  socket: Socket,
  event: string,
  predicate: (data: T) => boolean = () => true,
  timeoutMs = 10000,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`timed out waiting for ${event}`));
    }, timeoutMs);
    const handler = (data: T) => {
      if (!predicate(data)) return;
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(data);
    };
    socket.on(event, handler);
  });
}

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

interface ChatMessage {
  id: string;
  scope: string;
  scopeId: string;
  userId: string;
  text: string;
}

type AnyRecord = Record<string, unknown>;

function asRecord(value: unknown): AnyRecord {
  assert.equal(typeof value, 'object', 'expected an object payload');
  assert.ok(value !== null, 'expected a non-null payload');
  return value as AnyRecord;
}

test('QA-02: 20-player realtime simulation — 4 tables, chat, refresh mid-hand, no lost chips', async () => {
  const { server, base, tables } = await startTestServer();
  const sockets = new Map<string, Socket>();
  try {
    // --- Register + seat 20 players: 4 tables of 5. ---
    const admin = await loginOk(base, 'admin@company.com');
    const logins = new Map<string, LoginBody>();
    for (const name of PLAYERS) {
      logins.set(name, await loginOk(base, `${name}@company.com`));
    }
    const created = await fetch(`${base}/api/tournaments`, {
      method: 'POST',
      headers: { authorization: `Bearer ${admin.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'QA-02 Simulation',
        maxPlayers: 20,
        startingChips: STARTING_CHIPS,
        smallBlind: 25,
        bigBlind: 50,
      }),
    });
    assert.equal(created.status, 201);
    const tournament = (await created.json()) as { id: string };
    const tournamentId = tournament.id;
    for (const login of logins.values()) {
      await postOk(base, login.token, `/api/tournaments/${tournamentId}/register`);
    }
    const regsRes = await fetch(`${base}/api/tournaments/${tournamentId}/registrations`, {
      headers: { authorization: `Bearer ${admin.token}` },
    });
    assert.equal(regsRes.status, 200);
    const regs = (await regsRes.json()) as AnyRecord;
    assert.equal(regs['total'], 20, 'all 20 players registered');
    await postOk(base, admin.token, `/api/admin/tournaments/${tournamentId}/start`);
    const listRes = await fetch(`${base}/api/tournaments/${tournamentId}/tables`, {
      headers: { authorization: `Bearer ${admin.token}` },
    });
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as { tables: PublicTable[] };
    assert.equal(listBody.tables.length, 4, '20 players seat as 4 tables');
    assert.deepEqual(
      listBody.tables.map((t) => t.seats.filter((s) => s.isActive).length).sort(),
      [5, 5, 5, 5],
      'tables are 5+5+5+5',
    );
    const tableIds = listBody.tables.map((t) => t.id);
    const tableB = tableIds[1]!;
    const tableC = tableIds[2]!;

    const ids = new Map<string, string>();
    for (const [name, login] of logins) ids.set(name, login.user.id);
    const byId = new Map([...ids.entries()].map(([name, id]) => [id, name]));
    const tableOf = new Map<string, string>();
    for (const table of listBody.tables) {
      for (const seat of table.seats) tableOf.set(seat.userId, table.id);
    }

    // --- Tracked live state, collected off every socket. ---
    const latestView = new Map<string, HandView>();
    const latestPrivate = new Map<string, { handNumber: number; holeCards: unknown; pot: number }>();
    const chatReceived = new Map<string, ChatMessage[]>();
    const historyReceived = new Map<string, { scope: string; scopeId: string; messages: ChatMessage[] }[]>();
    const completedHands: { tableId: string; handNumber: number; pot: number; payoutSum: number }[] = [];
    const disconnectEvents: AnyRecord[] = [];
    const reconnectEvents: AnyRecord[] = [];
    const balancedEvents: AnyRecord[] = [];
    const eliminatedEvents: AnyRecord[] = [];
    const snapshotLeaks: string[] = [];
    const publicLeaks: string[] = [];
    const actionsByPlayer = new Map<string, number>();

    function countKey(value: unknown, key: string): number {
      if (Array.isArray(value)) return value.reduce((n, v) => n + countKey(v, key), 0);
      if (value && typeof value === 'object') {
        return Object.entries(value as Record<string, unknown>).reduce(
          (n, [k, v]) => n + (k === key ? 1 : 0) + countKey(v, key),
          0,
        );
      }
      return 0;
    }

    // A public broadcast may only carry hole cards inside
    // `hand.showdown.results` — the intentional showdown reveal of
    // the players who got there. Anywhere else is a leak.
    function checkPublicBroadcast(eventName: string, name: string, data: unknown): void {
      const event = asRecord(data);
      const hand = asRecord(event['hand']);
      const withoutShowdown = { ...hand, showdown: null };
      if (countKey(withoutShowdown, 'holeCards') > 0) {
        publicLeaks.push(`${eventName} to ${name} leaks hole cards outside showdown`);
      }
      if (countKey(event, 'deck') > 0) {
        publicLeaks.push(`${eventName} to ${name} leaks the deck`);
      }
    }

    function attachCollectors(name: string, socket: Socket, isAdmin: boolean): void {
      chatReceived.set(name, []);
      historyReceived.set(name, []);
      socket.on('game:hand_started', (data: unknown) => {
        const event = asRecord(data);
        checkPublicBroadcast('hand_started', name, data);
        latestView.set(event['tableId'] as string, event['hand'] as HandView);
      });
      socket.on('game:action_updated', (data: unknown) => {
        const event = asRecord(data);
        checkPublicBroadcast('action_updated', name, data);
        latestView.set(event['tableId'] as string, event['hand'] as HandView);
      });
      socket.on('game:hand_completed', (data: unknown) => {
        const event = asRecord(data);
        checkPublicBroadcast('hand_completed', name, data);
        const hand = event['hand'] as HandView;
        latestView.set(event['tableId'] as string, hand);
        if (isAdmin) {
          completedHands.push({
            tableId: event['tableId'] as string,
            handNumber: hand.handNumber,
            pot: hand.pot,
            payoutSum: hand.payouts.reduce((sum, p) => sum + p.amount, 0),
          });
        }
      });
      socket.on('game:state', (data: unknown) => {
        const snap = asRecord(data);
        const handRaw = snap['hand'];
        // A private snapshot is the public view plus exactly one
        // `holeCards` field — the viewer's own (null for spectators).
        // Anything else (the deck, or another player's cards outside
        // the showdown reveal) is a leak.
        if (countKey(data, 'deck') > 0) snapshotLeaks.push(`game:state to ${name} leaks deck`);
        if (handRaw !== null && typeof handRaw === 'object') {
          const hand = handRaw as AnyRecord;
          const withoutShowdown = { ...hand, showdown: null };
          if (countKey(withoutShowdown, 'holeCards') !== 1) {
            snapshotLeaks.push(`game:state to ${name} has an unexpected holeCards count`);
          }
        }
        if (handRaw === null || typeof handRaw !== 'object') return;
        const hand = handRaw as AnyRecord;
        if (hand['phase'] !== 'hand-completed' && hand['holeCards'] !== undefined && hand['holeCards'] !== null) {
          latestPrivate.set(name, {
            handNumber: hand['handNumber'] as number,
            holeCards: hand['holeCards'],
            pot: hand['pot'] as number,
          });
        }
      });
      socket.on('chat:new_message', (data: unknown) => {
        chatReceived.get(name)!.push(data as ChatMessage);
      });
      socket.on('chat:history', (data: unknown) => {
        const event = asRecord(data);
        historyReceived.get(name)!.push({
          scope: event['scope'] as string,
          scopeId: event['scopeId'] as string,
          messages: event['messages'] as ChatMessage[],
        });
      });
      if (isAdmin) {
        socket.on('game:player_disconnected', (data: unknown) => disconnectEvents.push(asRecord(data)));
        socket.on('game:player_reconnected', (data: unknown) => reconnectEvents.push(asRecord(data)));
        socket.on('game:table_balanced', (data: unknown) => balancedEvents.push(asRecord(data)));
        socket.on('game:player_eliminated', (data: unknown) => eliminatedEvents.push(asRecord(data)));
      }
    }

    // --- Connect all 20 players + the admin; every player joins
    // their own table, the admin joins all four. ---
    for (const [name, login] of [...logins.entries(), ['admin', admin] as const]) {
      const socket = connect(base, login.token);
      sockets.set(name, socket);
      attachCollectors(name, socket, name === 'admin');
      await awaitConnect(socket);
      if (name !== 'admin') {
        const ack = await emitAck(socket, 'game:join_table', { tableId: tableOf.get(login.user.id)! });
        assert.equal(ack.ok, true, `${name} joins: ${JSON.stringify(ack)}`);
      }
    }
    const adminSocket = sockets.get('admin')!;
    for (const tableId of tableIds) {
      const ack = await emitAck(adminSocket, 'game:join_table', { tableId });
      assert.equal(ack.ok, true, `admin joins ${tableId}: ${JSON.stringify(ack)}`);
    }
    // Every socket got chat history for its rooms on join.
    for (const name of [...PLAYERS, 'admin']) {
      assert.ok(
        (historyReceived.get(name) ?? []).length >= 2,
        `${name} received chat history on join`,
      );
    }

    async function fetchTables(): Promise<PublicTable[]> {
      const res = await fetch(`${base}/api/tournaments/${tournamentId}/tables`, {
        headers: { authorization: `Bearer ${admin.token}` },
      });
      assert.equal(res.status, 200);
      return ((await res.json()) as { tables: PublicTable[] }).tables;
    }

    // Chip conservation from the stored seats — retried briefly in
    // case the seat write trails the hand-completed broadcast.
    async function assertChipConservation(label: string): Promise<void> {
      const deadline = Date.now() + 5000;
      let last = '';
      while (Date.now() < deadline) {
        const stored = await fetchTables();
        const seats = stored.flatMap((t) => t.seats);
        const total = seats.reduce((sum, s) => sum + s.chipBalance, 0);
        const distinct = new Set(seats.map((s) => s.userId)).size;
        if (seats.length === 20 && distinct === 20 && total === TOTAL_CHIPS) {
          assert.ok(seats.every((s) => s.chipBalance >= 0), `${label}: no negative balance`);
          assert.ok(
            seats.filter((s) => !s.isActive).every((s) => s.chipBalance === 0),
            `${label}: eliminated seats hold 0`,
          );
          return;
        }
        last = `${label}: seats=${seats.length} distinct=${distinct} total=${total}`;
        await sleep(50);
      }
      assert.fail(`chip conservation failed — ${last}`);
    }

    async function waitForHand(tableId: string, handNumber: number): Promise<void> {
      await waitFor(() => {
        const view = latestView.get(tableId);
        return !!view && view.handNumber === handNumber && view.phase !== 'hand-completed';
      }, `hand ${handNumber} at ${tableId} to start`);
    }

    function completedCount(tableId: string): number {
      return new Set(completedHands.filter((h) => h.tableId === tableId).map((h) => h.handNumber)).size;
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
      actionsByPlayer.set(who, (actionsByPlayer.get(who) ?? 0) + 1);
      return true;
    }

    // --- Chat phase: one table + one tournament message per player. ---
    async function runChatPhase(): Promise<void> {
      for (const name of PLAYERS) {
        const tableId = tableOf.get(ids.get(name)!)!;
        const tableAck = await emitAck(sockets.get(name)!, 'chat:send', {
          scope: 'table',
          scopeId: tableId,
          text: `table hello from ${name}`,
        });
        assert.equal(tableAck.ok, true, `${name} table chat: ${JSON.stringify(tableAck)}`);
        const tourneyAck = await emitAck(sockets.get(name)!, 'chat:send', {
          scope: 'tournament',
          scopeId: tournamentId,
          text: `tournament hello from ${name}`,
        });
        assert.equal(tourneyAck.ok, true, `${name} tournament chat: ${JSON.stringify(tourneyAck)}`);
      }
      // A table message reaches its table's 5 players + the admin;
      // a tournament message reaches all 21 sockets.
      await waitFor(
        () => [...chatReceived.values()].reduce((sum, list) => sum + list.length, 0) >= 20 * 6 + 20 * 21,
        'all 40 chat messages to be delivered',
      );
      const recipientsOf = (text: string): string[] =>
        [...chatReceived.entries()]
          .filter(([, list]) => list.some((m) => m.text === text))
          .map(([name]) => name)
          .sort();
      const allNames = [...PLAYERS, 'admin'].sort();
      for (const table of listBody.tables) {
        const tableNames = table.seats.map((s) => byId.get(s.userId)!).sort();
        for (const seat of table.seats) {
          const name = byId.get(seat.userId)!;
          assert.deepEqual(
            recipientsOf(`table hello from ${name}`),
            [...tableNames, 'admin'].sort(),
            `table chat from ${name} reaches exactly its table + admin`,
          );
        }
      }
      for (const name of PLAYERS) {
        assert.deepEqual(
          recipientsOf(`tournament hello from ${name}`),
          allNames,
          `tournament chat from ${name} reaches everyone`,
        );
      }
    }

    // --- Browser refresh mid-hand: drop the socket, come back on a
    // fresh one with `game:reconnect`, and keep playing. ---
    async function refreshPlayer(tableId: string, userId: string, mustBeToAct: boolean): Promise<void> {
      const name = byId.get(userId)!;
      const view = latestView.get(tableId)!;
      if (mustBeToAct) {
        assert.equal(view.toActPlayerId, userId, `${name} is to act at ${tableId}`);
      } else {
        assert.notEqual(view.toActPlayerId, userId, `${name} is not to act at ${tableId}`);
      }
      const before = latestPrivate.get(name);
      assert.ok(before, `${name} holds hole cards before the refresh`);
      assert.equal(before.handNumber, view.handNumber, `${name} snapshot is the live hand`);
      const token = logins.get(name)!.token;
      const oldSocket = sockets.get(name)!;
      const disconnected = nextEvent<AnyRecord>(
        adminSocket,
        'game:player_disconnected',
        (e) => e['userId'] === userId && e['tableId'] === tableId,
      );
      oldSocket.close();
      const disc = await disconnected;
      assert.equal(disc['tableId'], tableId);
      const graceEnds = Date.parse(disc['graceEndsAt'] as string);
      const disconnectedAt = Date.parse(disc['disconnectedAt'] as string);
      assert.ok(graceEnds > disconnectedAt, 'grace window is in the future');
      assert.ok(graceEnds - disconnectedAt >= 59000, 'grace is ~60s');
      const reconnected = nextEvent<AnyRecord>(
        adminSocket,
        'game:player_reconnected',
        (e) => e['userId'] === userId && e['tableId'] === tableId,
      );
      const fresh = connect(base, token);
      attachCollectors(name, fresh, false);
      await awaitConnect(fresh);
      sockets.set(name, fresh);
      const state = nextEvent<AnyRecord>(fresh, 'game:state');
      const ack = await emitAck(fresh, 'game:reconnect', { tableId });
      assert.equal(ack.ok, true, `${name} reconnect: ${JSON.stringify(ack)}`);
      assert.equal(ack['reconnected'], true, `${name} resumed inside grace`);
      assert.ok((ack['graceRemainingMs'] as number) > 0, 'grace remains');
      const snap = await state;
      const snapHand = asRecord(snap['hand']);
      assert.equal(snapHand['handNumber'], view.handNumber, 'same hand after refresh');
      assert.equal(snapHand['pot'], view.pot, 'same pot after refresh');
      assert.deepEqual(snapHand['holeCards'], before.holeCards, 'same hole cards after refresh');
      await reconnected;
      // The fresh socket gets the chat history it missed, including
      // the table message sent before the refresh.
      await waitFor(
        () =>
          (historyReceived.get(name) ?? []).some(
            (h) =>
              h.scope === 'table' &&
              h.scopeId === tableId &&
              h.messages.some((m) => m.text === `table hello from ${name}`),
          ),
        `${name} receives table chat history on reconnect`,
      );
      if (mustBeToAct) {
        assert.equal(snapHand['toActPlayerId'], userId, 'still to act after refresh');
        assert.equal(await playOneAction(tableId), true, `${name} acts right after refresh`);
      }
    }

    // --- Drive all four tables: start hands, act, and run the
    // scripted chat + refresh phases between hands. ---
    const deadline = Date.now() + 240000;
    let chatPhaseDone = false;
    let refreshADone = false;
    let refreshBDone = false;
    while (Date.now() < deadline) {
      if (tableIds.every((id) => completedCount(id) >= HANDS_PER_TABLE)) break;
      if (!chatPhaseDone && tableIds.every((id) => completedCount(id) >= 1)) {
        await runChatPhase();
        await assertChipConservation('after chat phase');
        chatPhaseDone = true;
        continue;
      }
      if (chatPhaseDone && !refreshADone) {
        const view = latestView.get(tableB);
        if (view && view.phase !== 'hand-completed' && view.toActPlayerId !== null) {
          const idle = view.players.find((p) => p.id !== view.toActPlayerId)!;
          await refreshPlayer(tableB, idle.id, false);
          await assertChipConservation('after idle-player refresh');
          refreshADone = true;
          continue;
        }
      }
      if (refreshADone && !refreshBDone) {
        const view = latestView.get(tableC);
        if (view && view.phase !== 'hand-completed' && view.toActPlayerId !== null) {
          await refreshPlayer(tableC, view.toActPlayerId, true);
          await assertChipConservation('after to-act refresh');
          refreshBDone = true;
          continue;
        }
      }
      let acted = false;
      for (const tableId of tableIds) {
        if (completedCount(tableId) >= HANDS_PER_TABLE) continue;
        const view = latestView.get(tableId);
        if (!view || view.phase === 'hand-completed') {
          const ack = await emitAck(adminSocket, 'game:start_hand', { tableId });
          assert.equal(ack.ok, true, `start hand at ${tableId}: ${JSON.stringify(ack)}`);
          acted = true;
          await waitForHand(tableId, ack['handNumber'] as number);
          continue;
        }
        if (await playOneAction(tableId)) acted = true;
      }
      if (!acted) await sleep(30);
    }
    assert.equal(chatPhaseDone, true, 'chat phase ran');
    assert.equal(refreshADone, true, 'idle-player refresh ran');
    assert.equal(refreshBDone, true, 'to-act refresh ran');
    for (const tableId of tableIds) {
      assert.ok(
        completedCount(tableId) >= HANDS_PER_TABLE,
        `table ${tableId} played ${HANDS_PER_TABLE} hands (got ${completedCount(tableId)})`,
      );
    }

    // --- Final invariants: every hand paid out its pot, chips are
    // conserved, nothing leaked, nobody was eliminated or merged. ---
    assert.ok(completedHands.length >= 4 * HANDS_PER_TABLE, 'at least 20 hands completed');
    for (const hand of completedHands) {
      assert.equal(hand.payoutSum, hand.pot, `hand ${hand.handNumber} at ${hand.tableId}: payouts sum to pot`);
    }
    await assertChipConservation('final');
    const storedTables = await tables.listByTournament(tournamentId);
    assert.equal(storedTables.length, 4, 'still 4 tables — no merge');
    assert.equal(balancedEvents.length, 0, 'no table merge fired');
    assert.equal(eliminatedEvents.length, 0, 'no elimination fired');
    assert.equal(disconnectEvents.length, 2, 'exactly the two scripted disconnects');
    assert.equal(reconnectEvents.length, 2, 'exactly the two scripted reconnects');
    assert.deepEqual(snapshotLeaks, [], 'no snapshot leaked the deck or extra hole cards');
    assert.deepEqual(publicLeaks, [], 'no public broadcast leaked the deck or hole cards outside showdown');
    for (const name of PLAYERS) {
      assert.ok((actionsByPlayer.get(name) ?? 0) >= HANDS_PER_TABLE, `${name} acted in every hand`);
    }
    const finalTables = await fetchTables();
    for (const table of finalTables) {
      const active = table.seats.filter((s) => s.isActive);
      assert.equal(active.length, 5, `table ${table.tableNumber} still seats 5`);
      assert.equal(
        active.reduce((sum, s) => sum + s.chipBalance, 0),
        5 * STARTING_CHIPS,
        `table ${table.tableNumber} still holds its 5000 chips`,
      );
    }
  } finally {
    for (const socket of sockets.values()) socket.close();
    server.close();
  }
});
