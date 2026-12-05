import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { io, type Socket } from 'socket.io-client';
import { InMemoryAuditLogStore } from '../src/audit.ts';
import { parseAllowedEmails } from '../src/auth.ts';
import { InMemoryGameStateStore } from '../src/game-state.ts';
import { InMemoryIdempotencyStore } from '../src/idempotency.ts';
import {
  graceRemainingMs,
  InMemoryReconnectStore,
  isWithinGrace,
  RECONNECT_GRACE_MS,
  type DisconnectRecord,
} from '../src/reconnect.ts';
import { InMemoryRegistrationStore } from '../src/registrations.ts';
import { createAppServer } from '../src/server.ts';
import { InMemoryTableStore } from '../src/tables.ts';
import { InMemoryTournamentStore } from '../src/tournaments.ts';
import { InMemoryUserStore } from '../src/users.ts';

// WS-03 acceptance (gateway half — the live half runs against the real
// server binary; see docs/task-breakdown.md WS-03):
// - a disconnect never costs a seat or chips; the table room hears
//   `game:player_disconnected` with the grace window, and a second tab
//   of the same player still connected means no disconnect is recorded;
// - `game:reconnect` returns the latest `game:state` snapshot (the
//   exact hand, same hole cards, same pot), chips unchanged, and no
//   action is replayed — the reconnected socket sees no missed
//   `game:action_updated`, and the room hears `game:player_reconnected`;
// - the turn timer does not auto-play before grace ends; after grace
//   it auto-plays the fallback (Check if legal, else Fold) and
//   broadcasts it with `timeout: true`;
// - a player who reconnects after their turn deadline slipped by gets
//   a fresh full turn instead of being auto-played on return.

const SECRET = 'ws-03-test-secret';
const EMAILS = 'admin@company.com,alice@company.com,bob@company.com,carol@company.com,dave@company.com';

interface LoginBody {
  token: string;
  user: Record<string, unknown> & { id: string };
}

interface GatewayTiming {
  turnTimeoutMs?: number;
  reconnectGraceMs?: number;
}

async function startTestServer(timing: GatewayTiming = {}) {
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
    turnTimeoutMs: timing.turnTimeoutMs,
    reconnectGraceMs: timing.reconnectGraceMs,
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
    body: JSON.stringify({ name: 'WS-03 Table' }),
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

function sleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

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

test('WS-03: reconnect mid-hand restores the exact state, chips unchanged, no replay', async () => {
  const { server, base, gameStates } = await startTestServer({
    turnTimeoutMs: 1000,
    reconnectGraceMs: 5000,
  });
  try {
    const { admin, alice, bob, carol, tableId } = await startTable(base);
    const byId = new Map<string, { login: LoginBody; socket: Socket }>();

    const adminSocket = connect(base, admin.token);
    const aliceSocket = connect(base, alice.token);
    const bobSocket = connect(base, bob.token);
    const carolSocket = connect(base, carol.token);
    for (const [login, socket] of [
      [alice, aliceSocket],
      [bob, bobSocket],
      [carol, carolSocket],
    ] as [LoginBody, Socket][]) {
      byId.set(login.user.id, { login, socket });
    }
    for (const s of [adminSocket, aliceSocket, bobSocket, carolSocket]) await awaitConnect(s);
    try {
      for (const s of [adminSocket, aliceSocket, bobSocket, carolSocket]) {
        await joinTable(s, tableId);
      }

      // Deal hand 1; every player learns their own hole cards. The
      // dealer seat is random (TRN-04), so read the turn from the hand
      // instead of assuming who acts first.
      const statesAfterDeal = [aliceSocket, bobSocket, carolSocket].map((s) =>
        awaitEvent(s, 'game:state'),
      );
      const startAck = await emitAck(adminSocket, 'game:start_hand', { tableId });
      assert.equal(startAck['ok'], true);
      const dealt = await Promise.all(statesAfterDeal);
      const handBefore = gameStates.getHand(tableId);
      assert.ok(handBefore);
      assert.equal(handBefore.phase, 'pre-flop');

      // The player to act calls; the next player is now to act.
      const firstToActId = handBefore.betting!.players[handBefore.betting!.toActIndex!].id;
      const firstToAct = byId.get(firstToActId)!;
      const firstState = dealt[
        [alice, bob, carol].findIndex((p) => p.user.id === firstToActId)
      ]!;
      const firstHole = asRecord(firstState['hand'])['holeCards'];
      // Observe the disconnect from a socket that stays connected:
      // the player who drops cannot be their own observer.
      const observer = [alice, bob, carol]
        .map((p) => byId.get(p.user.id)!)
        .find((entry) => entry.login.user.id !== firstToActId)!;
      const callAck = await emitAck(firstToAct.socket, 'game:action', {
        tableId,
        action: 'call',
        idempotencyKey: randomUUID(),
      });
      assert.equal(callAck['ok'], true);
      assert.equal(gameStates.getHand(tableId)?.betting?.pot, 250);

      // The player who just acted drops mid-hand. The room hears it,
      // with the 5s grace window.
      const observerDisconnects = collectEvents(observer.socket, 'game:player_disconnected');
      const observerReconnects = collectEvents(observer.socket, 'game:player_reconnected');
      const dropNotice = awaitEvent(observer.socket, 'game:player_disconnected');
      firstToAct.socket.disconnect();
      const dropped = await dropNotice;
      assert.equal(dropped['tableId'], tableId);
      assert.equal(dropped['userId'], firstToActId);
      assert.ok(Date.parse(dropped['graceEndsAt'] as string) > Date.parse(dropped['disconnectedAt'] as string));

      // While they are away the hand plays on to the flop: the next
      // player calls, the last checks. No action is replayed to the
      // dropped socket — it is not in the room any more.
      const handAfterCall = gameStates.getHand(tableId);
      const secondToActId =
        handAfterCall!.betting!.players[handAfterCall!.betting!.toActIndex!].id;
      const secondToAct = byId.get(secondToActId)!;
      await emitAck(secondToAct.socket, 'game:action', {
        tableId,
        action: 'call',
        idempotencyKey: randomUUID(),
      });
      const handAfterSecond = gameStates.getHand(tableId);
      const thirdToActId =
        handAfterSecond!.betting!.players[handAfterSecond!.betting!.toActIndex!].id;
      const thirdToAct = byId.get(thirdToActId)!;
      await emitAck(thirdToAct.socket, 'game:action', {
        tableId,
        action: 'check',
        idempotencyKey: randomUUID(),
      });
      const flopHand = gameStates.getHand(tableId);
      assert.equal(flopHand?.phase, 'flop');
      assert.equal(flopHand?.betting?.pot, 300);

      // Reconnect on a fresh socket: the ack says the session resumed
      // inside grace, and the snapshot is the exact live state.
      const freshSocket = connect(base, firstToAct.login.token);
      await awaitConnect(freshSocket);
      const missedUpdates = collectEvents(freshSocket, 'game:action_updated');
      const reconnectedState = awaitEvent(freshSocket, 'game:state');
      const reconnectAck = await emitAck(freshSocket, 'game:reconnect', { tableId });
      assert.equal(reconnectAck['ok'], true);
      assert.equal(reconnectAck['tableId'], tableId);
      assert.equal(reconnectAck['reconnected'], true);
      const graceLeft = reconnectAck['graceRemainingMs'] as number;
      assert.ok(graceLeft > 0 && graceLeft <= 5000, `graceRemainingMs ${graceLeft}`);
      const snapshot = await reconnectedState;
      const snapHand = asRecord(snapshot['hand']);
      assert.equal(snapHand['phase'], 'flop');
      assert.equal((snapHand['board'] as unknown[]).length, 3);
      assert.deepEqual(snapHand['holeCards'], firstHole);
      assert.equal(snapHand['pot'], 300);
      assert.equal(
        snapHand['toActPlayerId'],
        flopHand?.betting?.players[flopHand.betting.toActIndex!].id,
      );
      // Chips never moved: seats still hold the starting stacks, and
      // the snapshot carries no deck.
      const seats = (asRecord(snapshot['table'])['seats'] as Record<string, unknown>[]);
      assert.deepEqual(
        seats.map((s) => s['chipBalance']),
        [10000, 10000, 10000],
      );
      assert.ok(!JSON.stringify(snapshot).includes('"deck"'));
      // No missed action was replayed to the fresh socket.
      await sleep(150);
      assert.equal(missedUpdates.length, 0);
      // The room heard the return.
      await waitFor(() => observerReconnects.length === 1, 'the player_reconnected broadcast');
      assert.equal(observerReconnects[0]!['userId'], firstToActId);
      assert.equal(observerDisconnects.length, 1);

      // The reconnected session can play on: check around the flop
      // until it is the returner's turn, then they check too.
      const live = gameStates.getHand(tableId)!;
      let toActId = live.betting!.players[live.betting!.toActIndex!].id;
      for (let guard = 0; guard < 3 && toActId !== firstToActId; guard++) {
        const actor = byId.get(toActId)!;
        const ack = await emitAck(actor.socket, 'game:action', {
          tableId,
          action: 'check',
          idempotencyKey: randomUUID(),
        });
        assert.equal(ack['ok'], true);
        toActId = gameStates
          .getHand(tableId)!
          .betting!.players[gameStates.getHand(tableId)!.betting!.toActIndex!].id;
      }
      assert.equal(toActId, firstToActId);
      const returnCheck = await emitAck(freshSocket, 'game:action', {
        tableId,
        action: 'check',
        idempotencyKey: randomUUID(),
      });
      assert.equal(returnCheck['ok'], true);
      freshSocket.close();
    } finally {
      for (const s of [adminSocket, aliceSocket, bobSocket, carolSocket]) s.close();
    }
  } finally {
    server.close();
  }
});

test('WS-03: turn timer waits for grace, then auto-plays the fallback', async () => {
  const { server, base, gameStates } = await startTestServer({
    turnTimeoutMs: 300,
    reconnectGraceMs: 900,
  });
  try {
    const { admin, alice, bob, carol, tableId } = await startTable(base);
    const byId = new Map<string, Socket>();

    const adminSocket = connect(base, admin.token);
    const aliceSocket = connect(base, alice.token);
    const bobSocket = connect(base, bob.token);
    const carolSocket = connect(base, carol.token);
    byId.set(alice.user.id, aliceSocket);
    byId.set(bob.user.id, bobSocket);
    byId.set(carol.user.id, carolSocket);
    for (const s of [adminSocket, aliceSocket, bobSocket, carolSocket]) await awaitConnect(s);
    try {
      for (const s of [adminSocket, aliceSocket, bobSocket, carolSocket]) {
        await joinTable(s, tableId);
      }
      const startAck = await emitAck(adminSocket, 'game:start_hand', { tableId });
      assert.equal(startAck['ok'], true);
      const hand = gameStates.getHand(tableId)!;
      const utgId = hand.betting!.players[hand.betting!.toActIndex!].id;
      const utgSocket = byId.get(utgId)!;
      // Observe from a socket that stays connected: UTG cannot observe
      // their own disconnect (the dealer seat is random, so UTG may be
      // any of the three players).
      const observerSocket = [aliceSocket, bobSocket, carolSocket].find((s) => s !== utgSocket)!;
      const observerUpdates = collectEvents(observerSocket, 'game:action_updated');

      // UTG drops on their turn. The room hears the grace window.
      const dropNotice = awaitEvent(observerSocket, 'game:player_disconnected');
      const timeoutUpdate = awaitEvent(observerSocket, 'game:action_updated');
      utgSocket.disconnect();
      const dropped = await dropNotice;
      assert.equal(dropped['userId'], utgId);
      assert.equal(
        Date.parse(dropped['graceEndsAt'] as string) - Date.parse(dropped['disconnectedAt'] as string),
        900,
      );

      // Past the 300 ms turn deadline, still inside the 900 ms grace:
      // nothing auto-played, the hand is untouched.
      await sleep(500);
      assert.equal(observerUpdates.length, 0);
      const held = gameStates.getHand(tableId)!;
      assert.equal(held.phase, 'pre-flop');
      assert.equal(held.betting!.players[held.betting!.toActIndex!].id, utgId);
      assert.equal(held.betting!.pot, 150);

      // Grace ends: the fallback fires — UTG faces the big blind, so
      // Check is illegal and the auto-play is a Fold.
      const fired = await timeoutUpdate;
      assert.equal(fired['timeout'], true);
      assert.deepEqual(fired['action'], { playerId: utgId, type: 'fold' });
      assert.equal(asRecord(fired['hand'])['pot'], 150);
      assert.notEqual(asRecord(fired['hand'])['toActPlayerId'], utgId);
      const folded = (
        asRecord(fired['hand'])['players'] as Record<string, unknown>[]
      ).find((p) => p['id'] === utgId);
      assert.equal(folded?.['folded'], true);
      assert.equal(gameStates.getHand(tableId)?.phase, 'pre-flop');
    } finally {
      for (const s of [adminSocket, aliceSocket, bobSocket, carolSocket]) s.close();
    }
  } finally {
    server.close();
  }
});

test('WS-03: reconnect after the turn deadline grants a fresh turn', async () => {
  const { server, base, gameStates } = await startTestServer({
    turnTimeoutMs: 300,
    reconnectGraceMs: 1500,
  });
  try {
    const { admin, alice, bob, carol, tableId } = await startTable(base);
    const byId = new Map<string, { login: LoginBody; socket: Socket }>();

    const adminSocket = connect(base, admin.token);
    const aliceSocket = connect(base, alice.token);
    const bobSocket = connect(base, bob.token);
    const carolSocket = connect(base, carol.token);
    byId.set(alice.user.id, { login: alice, socket: aliceSocket });
    byId.set(bob.user.id, { login: bob, socket: bobSocket });
    byId.set(carol.user.id, { login: carol, socket: carolSocket });
    for (const s of [adminSocket, aliceSocket, bobSocket, carolSocket]) await awaitConnect(s);
    try {
      for (const s of [adminSocket, aliceSocket, bobSocket, carolSocket]) {
        await joinTable(s, tableId);
      }
      const startAck = await emitAck(adminSocket, 'game:start_hand', { tableId });
      assert.equal(startAck['ok'], true);
      const hand = gameStates.getHand(tableId)!;
      const utgId = hand.betting!.players[hand.betting!.toActIndex!].id;
      const utg = byId.get(utgId)!;
      // Observe from a socket that stays connected (UTG may be bob).
      const observerSocket = [aliceSocket, bobSocket, carolSocket].find(
        (s) => s !== utg.socket,
      )!;
      const observerUpdates = collectEvents(observerSocket, 'game:action_updated');

      // UTG drops; the 300 ms turn deadline slips by inside grace.
      utg.socket.disconnect();
      await sleep(500);
      assert.equal(observerUpdates.length, 0);
      assert.equal(
        gameStates.getHand(tableId)!.betting!.players[
          gameStates.getHand(tableId)!.betting!.toActIndex!
        ].id,
        utgId,
      );

      // Back inside grace: the session resumes and the turn is theirs
      // again — no auto-play fired while they were away.
      const freshSocket = connect(base, utg.login.token);
      await awaitConnect(freshSocket);
      const stateOnReturn = awaitEvent(freshSocket, 'game:state');
      const reconnectAck = await emitAck(freshSocket, 'game:reconnect', { tableId });
      assert.equal(reconnectAck['ok'], true);
      assert.equal(reconnectAck['reconnected'], true);
      const snapshot = await stateOnReturn;
      assert.equal(asRecord(snapshot['hand'])['toActPlayerId'], utgId);
      const callAck = await emitAck(freshSocket, 'game:action', {
        tableId,
        action: 'call',
        idempotencyKey: randomUUID(),
      });
      assert.equal(callAck['ok'], true);
      await waitFor(() => observerUpdates.length === 1, 'the call broadcast after reconnect');
      assert.deepEqual(observerUpdates[0]!['action'], { playerId: utgId, type: 'call' });
      assert.equal(observerUpdates[0]!['timeout'], undefined);
      freshSocket.close();
    } finally {
      for (const s of [adminSocket, aliceSocket, bobSocket, carolSocket]) s.close();
    }
  } finally {
    server.close();
  }
});

test('WS-03: a second tab still connected means no disconnect is recorded', async () => {
  const { server, base, gameStates } = await startTestServer({
    turnTimeoutMs: 1000,
    reconnectGraceMs: 5000,
  });
  try {
    const { admin, alice, bob, carol, tableId } = await startTable(base);

    const adminSocket = connect(base, admin.token);
    const aliceSocketA = connect(base, alice.token);
    const aliceSocketB = connect(base, alice.token);
    const bobSocket = connect(base, bob.token);
    const carolSocket = connect(base, carol.token);
    for (const s of [adminSocket, aliceSocketA, aliceSocketB, bobSocket, carolSocket]) {
      await awaitConnect(s);
    }
    try {
      for (const s of [adminSocket, aliceSocketA, aliceSocketB, bobSocket, carolSocket]) {
        await joinTable(s, tableId);
      }
      const bobDisconnects = collectEvents(bobSocket, 'game:player_disconnected');
      const startAck = await emitAck(adminSocket, 'game:start_hand', { tableId });
      assert.equal(startAck['ok'], true);
      assert.equal(gameStates.getHand(tableId)?.phase, 'pre-flop');

      // One tab drops while the other stays: the room hears nothing.
      aliceSocketA.disconnect();
      await sleep(300);
      assert.equal(bobDisconnects.length, 0);

      // The last tab drops: now the disconnect is recorded.
      const dropNotice = awaitEvent(bobSocket, 'game:player_disconnected');
      aliceSocketB.disconnect();
      const dropped = await dropNotice;
      assert.equal(dropped['userId'], alice.user.id);

      // And the session still resumes afterwards.
      const freshSocket = connect(base, alice.token);
      await awaitConnect(freshSocket);
      const reconnectAck = await emitAck(freshSocket, 'game:reconnect', { tableId });
      assert.equal(reconnectAck['ok'], true);
      assert.equal(reconnectAck['reconnected'], true);
      freshSocket.close();
    } finally {
      for (const s of [adminSocket, aliceSocketA, aliceSocketB, bobSocket, carolSocket]) s.close();
    }
  } finally {
    server.close();
  }
});

test('WS-03: reconnect validation and admin spectator reconnect', async () => {
  const { server, base } = await startTestServer({
    turnTimeoutMs: 1000,
    reconnectGraceMs: 5000,
  });
  try {
    const { admin, alice, dave, tableId } = await startTable(base);

    const adminSocket = connect(base, admin.token);
    const aliceSocket = connect(base, alice.token);
    const daveSocket = connect(base, dave.token);
    for (const s of [adminSocket, aliceSocket, daveSocket]) await awaitConnect(s);
    try {
      await joinTable(adminSocket, tableId);
      await joinTable(aliceSocket, tableId);

      const missing = await emitAck(aliceSocket, 'game:reconnect', {});
      assert.equal(missing['ok'], false);
      assert.equal(missing['error'], 'invalid_payload');
      const unknown = await emitAck(aliceSocket, 'game:reconnect', { tableId: 'no-such-table' });
      assert.equal(unknown['ok'], false);
      assert.equal(unknown['error'], 'table_not_found');
      // Dave is logged in but not seated at this table.
      const stranger = await emitAck(daveSocket, 'game:reconnect', { tableId });
      assert.equal(stranger['ok'], false);
      assert.equal(stranger['error'], 'not_seated');

      // An admin spectator may reconnect too — with no disconnect
      // record, `reconnected` is false and the snapshot has no hand.
      const adminState = awaitEvent(adminSocket, 'game:state');
      const adminAck = await emitAck(adminSocket, 'game:reconnect', { tableId });
      assert.equal(adminAck['ok'], true);
      assert.equal(adminAck['reconnected'], false);
      assert.equal(adminAck['graceRemainingMs'], 0);
      const snapshot = await adminState;
      assert.equal(snapshot['hand'], null);
    } finally {
      for (const s of [adminSocket, aliceSocket, daveSocket]) s.close();
    }
  } finally {
    server.close();
  }
});

test('WS-03: reconnect store — grace window and record lifecycle', () => {
  const store = new InMemoryReconnectStore();
  assert.equal(store.find('u1', 't1'), null);

  const record: DisconnectRecord = store.record('u1', 't1', 1_000, 60_000);
  assert.equal(record.disconnectedAtMs, 1_000);
  assert.equal(record.graceEndsAtMs, 61_000);
  assert.deepEqual(store.find('u1', 't1'), record);
  assert.equal(graceRemainingMs(record, 1_000), 60_000);
  assert.equal(graceRemainingMs(record, 31_000), 30_000);
  assert.equal(graceRemainingMs(record, 61_000), 0);
  assert.equal(graceRemainingMs(record, 99_000), 0);
  assert.equal(isWithinGrace(record, 60_999), true);
  assert.equal(isWithinGrace(record, 61_000), false);

  // The default grace is the PRD's 60 seconds.
  assert.equal(RECONNECT_GRACE_MS, 60_000);
  const defaulted = store.record('u2', 't1', 0);
  assert.equal(defaulted.graceEndsAtMs, 60_000);

  // Records are scoped per (table, player).
  assert.equal(store.find('u1', 't2'), null);
  store.clear('u1', 't1');
  assert.equal(store.find('u1', 't1'), null);
  assert.notEqual(store.find('u2', 't1'), null);
});
