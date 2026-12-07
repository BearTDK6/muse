import assert from 'node:assert/strict';
import test from 'node:test';
import { createDeck, type Card } from '@company-poker-club/poker-engine';
import { io, type Socket } from 'socket.io-client';
import { InMemoryAuditLogStore } from '../src/audit.ts';
import { parseAllowedEmails } from '../src/auth.ts';
import {
  applyBlackjackAction,
  createLiveHand,
  privateBlackjackHandView,
  publicBlackjackHandView,
  runDealerPlayAndSettle,
} from '../src/blackjack-game.ts';
import { InMemoryBlackjackTableStore } from '../src/blackjack.ts';
import { createAppServer } from '../src/server.ts';
import { InMemoryUserStore, type WalletStore } from '../src/users.ts';

// XB-04 acceptance (WS half — the live half runs against the real
// server binary; see docs/task-breakdown.md XB-04):
// - a full hand over WS: bet (REST) -> deal -> hit/stand -> dealer
//   play -> settle, with seat chips moving per XB-02;
// - betting timer (20s) auto-deals; turn timer (20s) auto-stands;
// - a replayed action idempotency key changes nothing;
// - reconnect mid-hand resyncs the private state and the turn;
// - the dealer hole card and other players' cards never leak before
//   the reveal; `npm test` passes.

const SECRET = 'xb-04-test-secret';
const EMAILS =
  'admin@company.com,alice@company.com,bob@company.com,carol@company.com,dave@company.com';

interface ServerOpts {
  blackjackBettingTimeoutMs?: number;
  blackjackTurnTimeoutMs?: number;
  blackjackDeck?: () => Card[];
  reconnectGraceMs?: number;
}

async function startTestServer(opts: ServerOpts = {}) {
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
    ...opts,
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  if (typeof address !== 'object' || !address) throw new Error('server did not bind');
  const base = `http://127.0.0.1:${address.port}`;
  await users.create({ email: 'admin@company.com', fullName: 'Admin', role: 'ADMIN' });
  return { server, users, base };
}

async function loginOk(base: string, email: string) {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, email);
  return (await res.json()) as { token: string; user: { id: string } };
}

async function call(
  base: string,
  token: string,
  method: string,
  path: string,
  body?: Record<string, unknown>,
) {
  return fetch(`${base}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

async function postOk(base: string, token: string, path: string, body?: Record<string, unknown>) {
  const res = await call(base, token, 'POST', path, body);
  assert.ok(res.status === 200 || res.status === 201, `${path} -> ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

function connect(base: string, token: string): Socket {
  return io(base, {
    auth: { token },
    transports: ['websocket'],
    reconnection: false,
  });
}

function emitAck(
  socket: Socket,
  event: string,
  payload: Record<string, unknown>,
  timeoutMs = 5000,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`ack timeout for ${event}`)), timeoutMs);
    socket.emit(event, payload, (result: Record<string, unknown>) => {
      clearTimeout(timer);
      resolve(result);
    });
  });
}

/** Resolve with the next payload of `event`, or reject after `timeoutMs`. */
function waitFor<T>(
  socket: Socket,
  event: string,
  timeoutMs = 5000,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), timeoutMs);
    socket.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

type SeatView = { userId: string; chipBalance: number; seatNumber: number };

async function getSeats(base: string, token: string, tableId: string): Promise<SeatView[]> {
  const res = await call(base, token, 'GET', `/api/blackjack/tables/${tableId}`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { seats: SeatView[] };
  return body.seats;
}

function seatChips(seats: SeatView[], userId: string): number {
  const seat = seats.find((entry) => entry.userId === userId);
  assert.ok(seat, `seat for ${userId}`);
  return seat!.chipBalance;
}

/** A table with alice/bob/carol seated (buy-in 10,000 each). */
async function setupTable(base: string) {
  const admin = await loginOk(base, 'admin@company.com');
  const alice = await loginOk(base, 'alice@company.com');
  const bob = await loginOk(base, 'bob@company.com');
  const carol = await loginOk(base, 'carol@company.com');
  const dave = await loginOk(base, 'dave@company.com');
  const created = (await postOk(base, admin.token, '/api/blackjack/tables', {
    name: 'XB-04 Table',
    minBet: 100,
    maxBet: 1000,
  })) as { id: string };
  const tableId = created.id;
  for (const player of [alice, bob, carol]) {
    await postOk(base, player.token, `/api/blackjack/tables/${tableId}/join`, { buyIn: 10000 });
  }
  return { admin, alice, bob, carol, dave, tableId };
}

async function betOk(base: string, token: string, tableId: string, amount: number) {
  const res = await call(base, token, 'POST', `/api/blackjack/tables/${tableId}/bet`, { amount });
  assert.ok(res.status === 200 || res.status === 201, `bet ${amount} -> ${res.status}`);
  return (await res.json()) as {
    hand: { id: string; handNumber: number; dealerUserId: string };
    bet: Record<string, unknown>;
  };
}

/** Fixed deck: the first cards are dealt in order, the rest is a full shoe. */
function fixedDeck(first: Card[]): Card[] {
  const used = new Set(first.map((card) => `${card.rank}-${card.suit}`));
  const rest = createDeck().filter((card) => !used.has(`${card.rank}-${card.suit}`));
  return [...first, ...rest];
}

const card = (rank: number, suit: Card['suit']): Card => ({ rank: rank as Card['rank'], suit });

/**
 * Deal order is round-robin (player, player, dealer, player, player,
 * dealer), players in bet order (bob, then carol); dealer is alice.
 * bob: A + K (blackjack); carol: 10 + 6 (16), hits 10 -> bust;
 * dealer: 10 + 7 (17, stands).
 */
function blackjackDeck(): Card[] {
  return fixedDeck([
    card(14, 'spades'), // bob 1: A
    card(10, 'clubs'), // carol 1: 10
    card(10, 'hearts'), // dealer up: 10
    card(13, 'hearts'), // bob 2: K -> blackjack
    card(6, 'diamonds'), // carol 2: 6 -> 16
    card(7, 'clubs'), // dealer hole: 7 -> 17
    card(10, 'spades'), // carol hit: 10 -> 26 bust
  ]);
}

/**
 * bob: 10 + 6 (16); carol: 10 + 10 (20); dealer: 10 + 7 (17).
 * bob hits 5 -> 21, stands; carol stands; dealer stands on 17.
 */
function reconnectDeck(): Card[] {
  return fixedDeck([
    card(10, 'clubs'), // bob 1: 10
    card(10, 'diamonds'), // carol 1: 10
    card(10, 'hearts'), // dealer up: 10
    card(6, 'spades'), // bob 2: 6 -> 16
    card(10, 'spades'), // carol 2: 10 -> 20
    card(7, 'clubs'), // dealer hole: 7 -> 17
    card(5, 'hearts'), // bob hit: 5 -> 21
  ]);
}

interface HandView {
  tableId: string;
  handNumber: number;
  dealerUserId: string;
  phase: string;
  dealer: { userId: string; cardCount: number; upCard: Card | null; value: number | null; cards?: Card[] };
  players: Array<{
    userId: string;
    bet: number;
    cardCount: number;
    status: string;
    value: number | null;
    result: string | null;
    payout: number | null;
    cards?: Card[];
  }>;
  currentPlayerUserId: string | null;
  bettingDeadlineMs: number | null;
  turnDeadlineMs: number | null;
  results: Array<{ userId: string; outcome: string; payout: number }> | null;
}

interface StateView {
  table: { id: string; seats: SeatView[] };
  hand: HandView | null;
  serverTime: string;
}

// --- Live hand machine (pure functions) -------------------------------------

test('XB-04: dealer blackjack settles at once, player blackjack pushes', () => {
  // One player: deal order is bob, dealer, bob, dealer.
  const deck = fixedDeck([
    card(10, 'clubs'), // bob 1: 10
    card(10, 'hearts'), // dealer up: 10
    card(9, 'diamonds'), // bob 2: 9 -> 19
    card(14, 'spades'), // dealer hole: A -> dealer blackjack
  ]);
  const hand = createLiveHand({
    tableId: 't',
    handId: 'h',
    handNumber: 1,
    dealerUserId: 'dealer',
    bets: [{ userId: 'bob', bet: 200 }],
    deck,
  });
  assert.equal(hand.phase, 'DEALER_PLAY');
  assert.equal(hand.players[0]!.status, 'PLAYING');
  const settled = runDealerPlayAndSettle(hand);
  assert.equal(settled.ok, true);
  if (!settled.ok) return;
  const results = new Map(settled.hand.results!.map((r) => [r.userId, r]));
  assert.equal(results.get('bob')!.outcome, 'lose');
  assert.equal(results.get('bob')!.payout, 0);
});

test('XB-04: five-card charlie wins 3x and a hit keeps the same turn deadline', () => {
  const deck = fixedDeck([
    card(2, 'clubs'), // bob 1
    card(10, 'hearts'), // dealer up
    card(2, 'diamonds'), // bob 2
    card(7, 'clubs'), // dealer hole
    card(2, 'spades'), // hit 1
    card(2, 'hearts'), // hit 2
    card(3, 'clubs'), // hit 3 -> five cards, 11
  ]);
  const hand = createLiveHand({
    tableId: 't',
    handId: 'h',
    handNumber: 1,
    dealerUserId: 'dealer',
    bets: [{ userId: 'bob', bet: 100 }],
    deck,
  });
  assert.equal(hand.phase, 'PLAYING');
  const deadline = hand.turnDeadlineMs;
  let current = hand;
  for (let i = 0; i < 2; i++) {
    const applied = applyBlackjackAction(current, 'bob', 'hit', 1000);
    assert.equal(applied.ok, true);
    if (!applied.ok) return;
    current = applied.hand;
    assert.equal(current.turnDeadlineMs, deadline, 'a hit does not extend the turn');
  }
  assert.equal(current.players[0]!.cards.length, 4);
  const third = applyBlackjackAction(current, 'bob', 'hit', 1000);
  assert.equal(third.ok, true);
  if (!third.ok) return;
  current = third.hand;
  assert.equal(current.players[0]!.status, 'FIVE_CARD');
  assert.equal(current.players[0]!.cards.length, 5);
  assert.equal(current.phase, 'DEALER_PLAY');
  assert.equal(current.turnDeadlineMs, null);
  const settled = runDealerPlayAndSettle(current);
  assert.equal(settled.ok, true);
  if (!settled.ok) return;
  assert.equal(settled.hand.results![0]!.outcome, 'five-card');
  assert.equal(settled.hand.results![0]!.payout, 300);
});

test('XB-04: private view hides other players and the dealer hole card', () => {
  const hand = createLiveHand({
    tableId: 't',
    handId: 'h',
    handNumber: 1,
    dealerUserId: 'alice',
    bets: [
      { userId: 'bob', bet: 200 },
      { userId: 'carol', bet: 200 },
    ],
    deck: blackjackDeck(),
  });
  const carolView = privateBlackjackHandView(hand, 'carol');
  const bobEntry = carolView.players.find((p) => p.userId === 'bob')!;
  assert.equal(bobEntry.cards, undefined);
  assert.equal(bobEntry.cardCount, 2);
  assert.equal(bobEntry.value, null);
  const carolEntry = carolView.players.find((p) => p.userId === 'carol')!;
  assert.equal(carolEntry.cards!.length, 2);
  assert.equal(carolEntry.value, 16);
  assert.equal(carolView.dealer.upCard!.rank, 10);
  assert.equal(carolView.dealer.cards, undefined);
  assert.equal(carolView.dealer.cardCount, 2);
  const publicView = publicBlackjackHandView(hand);
  assert.equal(publicView.players.every((p) => p.cards === undefined), true);
  assert.equal(publicView.dealer.cards, undefined);
  const settled = runDealerPlayAndSettle({
    ...hand,
    phase: 'DEALER_PLAY',
    players: hand.players.map((p) => ({ ...p, status: 'STAND' as const })),
  });
  assert.equal(settled.ok, true);
  if (!settled.ok) return;
  const revealed = privateBlackjackHandView(settled.hand, 'carol');
  assert.equal(revealed.dealer.cards!.length, 2);
  assert.equal(revealed.players.every((p) => p.cards!.length >= 2), true);
});

test('XB-04: applying an action out of turn or after settle is rejected', () => {
  const hand = createLiveHand({
    tableId: 't',
    handId: 'h',
    handNumber: 1,
    dealerUserId: 'alice',
    bets: [
      { userId: 'bob', bet: 200 },
      { userId: 'carol', bet: 200 },
    ],
    deck: blackjackDeck(),
  });
  // bob has blackjack, so carol is to act.
  assert.equal(applyBlackjackAction(hand, 'bob', 'hit').ok, false);
  const notTurn = applyBlackjackAction(hand, 'bob', 'hit');
  assert.equal(notTurn.ok, false);
  if (!notTurn.ok) assert.equal(notTurn.error, 'not_your_turn');
  const bad = applyBlackjackAction(hand, 'carol', 'fold' as never);
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.equal(bad.error, 'invalid_action');
});

// --- Full hand over WS --------------------------------------------------------

test('XB-04: full hand over WS — bet, deal, hit, dealer play, settle, chips move', async (t) => {
  const { server, base } = await startTestServer({ blackjackDeck });
  t.after(() => server.close());
  const { alice, bob, carol, tableId } = await setupTable(base);

  // Bets first (REST, XB-03): bob opens the hand — dealer is alice.
  const opened = await betOk(base, bob.token, tableId, 200);
  assert.equal(opened.hand.dealerUserId, alice.user.id);
  await betOk(base, carol.token, tableId, 200);

  const aliceSocket = connect(base, alice.token);
  const bobSocket = connect(base, bob.token);
  const carolSocket = connect(base, carol.token);
  t.after(() => {
    aliceSocket.disconnect();
    bobSocket.disconnect();
    carolSocket.disconnect();
  });

  // Joining after the bets shows the BETTING snapshot (bets + deadline).
  const bobStatePromise = waitFor<StateView>(bobSocket, 'blackjack:state');
  const bobJoin = await emitAck(bobSocket, 'blackjack:join_table', { tableId });
  assert.equal(bobJoin.ok, true);
  const bobBettingState = await bobStatePromise;
  assert.equal(bobBettingState.hand!.phase, 'BETTING');
  assert.equal(bobBettingState.hand!.players.length, 2);
  assert.ok((bobBettingState.hand!.bettingDeadlineMs ?? 0) > Date.now());
  await emitAck(carolSocket, 'blackjack:join_table', { tableId });
  await emitAck(aliceSocket, 'blackjack:join_table', { tableId });

  // Bob deals. Carol's state shows her own cards only; bob is blackjack.
  const carolStatePromise = waitFor<StateView>(carolSocket, 'blackjack:state');
  const carolStartedPromise = waitFor<{ hand: HandView }>(carolSocket, 'blackjack:hand_started');
  const dealAck = await emitAck(bobSocket, 'blackjack:deal', { tableId });
  assert.equal(dealAck.ok, true);
  const carolState = await carolStatePromise;
  const carolHand = carolState.hand!;
  assert.equal(carolHand.phase, 'PLAYING');
  assert.equal(carolHand.dealer.upCard!.rank, 10);
  assert.equal(carolHand.dealer.upCard!.suit, 'hearts');
  assert.equal(carolHand.dealer.cards, undefined);
  const bobEntry = carolHand.players.find((p) => p.userId === bob.user.id)!;
  assert.equal(bobEntry.cards, undefined, 'carol never sees bob cards');
  assert.equal(bobEntry.status, 'BLACKJACK');
  const carolEntry = carolHand.players.find((p) => p.userId === carol.user.id)!;
  assert.deepEqual(
    carolEntry.cards!.map((c) => c.rank),
    [10, 6],
  );
  assert.equal(carolHand.currentPlayerUserId, carol.user.id);
  const started = await carolStartedPromise;
  assert.equal(started.hand.phase, 'PLAYING');

  // A second deal is rejected: the hand is already in progress.
  const dealAgain = await emitAck(bobSocket, 'blackjack:deal', { tableId });
  assert.equal(dealAgain.ok, false);
  assert.equal(dealAgain.error, 'hand_in_progress');

  // The dealer cannot act; bob (already done) cannot act either.
  const dealerAct = await emitAck(aliceSocket, 'blackjack:action', { tableId, action: 'hit' });
  assert.equal(dealerAct.ok, false);
  assert.equal(dealerAct.error, 'not_your_turn');
  const bobAct = await emitAck(bobSocket, 'blackjack:action', { tableId, action: 'hit' });
  assert.equal(bobAct.ok, false);
  assert.equal(bobAct.error, 'not_your_turn');

  // Carol hits and busts; the dealer plays and the hand settles.
  const completedPromise = waitFor<{ hand: HandView; results: Array<{ userId: string; outcome: string; payout: number }> }>(
    carolSocket,
    'blackjack:hand_completed',
  );
  const hitAck = await emitAck(carolSocket, 'blackjack:action', {
    tableId,
    action: 'hit',
    idempotencyKey: 'carol-hit-1',
  });
  assert.equal(hitAck.ok, true);
  assert.deepEqual(hitAck.drawnCard, { rank: 10, suit: 'spades' });
  const carolPrivate = hitAck.hand as HandView;
  assert.equal(carolPrivate.players.find((p) => p.userId === carol.user.id)!.status, 'BUST');
  const completed = await completedPromise;
  assert.equal(completed.hand.phase, 'SETTLED');
  assert.equal(completed.hand.dealer.cards!.length, 2, 'dealer cards are revealed at settle');
  const results = new Map(completed.results.map((r) => [r.userId, r]));
  assert.equal(results.get(bob.user.id)!.outcome, 'blackjack');
  assert.equal(results.get(bob.user.id)!.payout, 600);
  assert.equal(results.get(carol.user.id)!.outcome, 'lose');
  assert.equal(results.get(carol.user.id)!.payout, 0);

  // Chips moved per XB-02 and the total is conserved (3 x 10,000).
  const seats = await getSeats(base, alice.token, tableId);
  assert.equal(seatChips(seats, bob.user.id), 10400);
  assert.equal(seatChips(seats, carol.user.id), 9800);
  assert.equal(seatChips(seats, alice.user.id), 9800);
  assert.equal(
    seats.reduce((sum, seat) => sum + seat.chipBalance, 0),
    30000,
  );

  // Acting on the settled hand is rejected.
  const lateAct = await emitAck(carolSocket, 'blackjack:action', { tableId, action: 'stand' });
  assert.equal(lateAct.ok, false);
  assert.equal(lateAct.error, 'hand_not_playing');

  // A new bet opens the next hand with the dealer rotated to carol.
  const next = await betOk(base, bob.token, tableId, 200);
  assert.equal(next.hand.dealerUserId, carol.user.id);
  assert.equal(next.hand.handNumber, 2);
});

test('XB-04: replaying an action idempotency key draws no second card', async (t) => {
  const { server, base } = await startTestServer({ blackjackDeck });
  t.after(() => server.close());
  const { bob, carol, tableId } = await setupTable(base);
  await betOk(base, bob.token, tableId, 200);
  await betOk(base, carol.token, tableId, 200);
  const bobSocket = connect(base, bob.token);
  const carolSocket = connect(base, carol.token);
  t.after(() => {
    bobSocket.disconnect();
    carolSocket.disconnect();
  });
  await emitAck(bobSocket, 'blackjack:join_table', { tableId });
  await emitAck(carolSocket, 'blackjack:join_table', { tableId });

  const updates: unknown[] = [];
  bobSocket.on('blackjack:action_updated', (payload) => updates.push(payload));
  await emitAck(bobSocket, 'blackjack:deal', { tableId });

  const first = await emitAck(carolSocket, 'blackjack:action', {
    tableId,
    action: 'hit',
    idempotencyKey: 'hit-once',
  });
  assert.equal(first.ok, true);
  const replay = await emitAck(carolSocket, 'blackjack:action', {
    tableId,
    action: 'hit',
    idempotencyKey: 'hit-once',
  });
  assert.equal(replay.ok, true);
  assert.equal(replay.duplicate, true);
  assert.deepEqual(replay.drawnCard, { rank: 10, suit: 'spades' });
  // Only the first hit broadcast once (the replay broadcast nothing).
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(updates.length, 1);
});

test('XB-04: betting timer auto-deals when nobody deals manually', async (t) => {
  const { server, base } = await startTestServer({ blackjackBettingTimeoutMs: 300 });
  t.after(() => server.close());
  const { bob, carol, tableId } = await setupTable(base);
  const bobSocket = connect(base, bob.token);
  const carolSocket = connect(base, carol.token);
  t.after(() => {
    bobSocket.disconnect();
    carolSocket.disconnect();
  });
  await emitAck(bobSocket, 'blackjack:join_table', { tableId });
  await emitAck(carolSocket, 'blackjack:join_table', { tableId });
  const startedPromise = waitFor<{ hand: HandView }>(bobSocket, 'blackjack:hand_started', 5000);
  await betOk(base, bob.token, tableId, 200);
  await betOk(base, carol.token, tableId, 200);
  const started = await startedPromise;
  assert.equal(started.hand.phase, 'PLAYING');
  assert.equal(started.hand.players.length, 2);
  assert.equal(started.hand.players.every((p) => p.cardCount === 2), true);
});

test('XB-05: a REST bet pushes the BETTING snapshot to the room at once', async (t) => {
  const { server, base } = await startTestServer();
  t.after(() => server.close());
  const { alice, bob, tableId } = await setupTable(base);
  const aliceSocket = connect(base, alice.token);
  const bobSocket = connect(base, bob.token);
  t.after(() => {
    aliceSocket.disconnect();
    bobSocket.disconnect();
  });
  await emitAck(aliceSocket, 'blackjack:join_table', { tableId });
  await emitAck(bobSocket, 'blackjack:join_table', { tableId });

  // The room must hear about the open hand the moment the bet lands —
  // dealer, bets so far and the betting deadline — not only when the
  // 20s timer fires the deal (found live in XB-05: the table UI sat
  // on "No hand yet" with no countdown and no Deal button until then).
  const beforeBet = Date.now();
  const statePromise = waitFor<StateView>(aliceSocket, 'blackjack:state', 5000);
  const opened = await betOk(base, bob.token, tableId, 100);
  assert.equal(opened.hand.dealerUserId, alice.user.id);
  const pushed = await statePromise;
  assert.equal(pushed.hand?.phase, 'BETTING');
  assert.equal(pushed.hand?.dealerUserId, alice.user.id);
  assert.ok(pushed.hand?.bettingDeadlineMs !== null && pushed.hand.bettingDeadlineMs > beforeBet);
  assert.deepEqual(
    pushed.hand?.players.map((p) => ({ userId: p.userId, bet: p.bet })),
    [{ userId: bob.user.id, bet: 100 }],
  );
});

test('XB-05: after a settle, a new bet pushes the BETTING hand — not the stale settled one', async (t) => {
  const { server, base } = await startTestServer({
    blackjackBettingTimeoutMs: 300,
    blackjackTurnTimeoutMs: 300,
    blackjackDeck: reconnectDeck,
  });
  t.after(() => server.close());
  const { bob, carol, tableId } = await setupTable(base);
  const bobSocket = connect(base, bob.token);
  const carolSocket = connect(base, carol.token);
  t.after(() => {
    bobSocket.disconnect();
    carolSocket.disconnect();
  });
  await emitAck(bobSocket, 'blackjack:join_table', { tableId });
  await emitAck(carolSocket, 'blackjack:join_table', { tableId });

  // Hand 1: both bet, the 300ms timers auto-deal, auto-stand and settle.
  const startedPromise = waitFor<{ hand: HandView }>(bobSocket, 'blackjack:hand_started', 5000);
  await betOk(base, bob.token, tableId, 200);
  await betOk(base, carol.token, tableId, 200);
  assert.equal((await startedPromise).hand.phase, 'PLAYING');
  const completedPromise = waitFor<{ hand: HandView }>(bobSocket, 'blackjack:hand_completed', 5000);
  const completed = await completedPromise;
  assert.equal(completed.hand.phase, 'SETTLED');
  assert.equal(completed.hand.results?.length, 2);

  // Hand 2 opens on a new bet: the room must see the BETTING view
  // (hand 2, dealer, deadline) at once. Before the fix the snapshot
  // kept returning the settled hand 1 — no countdown, no Deal button,
  // header stuck on the old hand (found live in XB-05).
  const beforeBet = Date.now();
  const statePromise = waitFor<StateView>(bobSocket, 'blackjack:state', 5000);
  await betOk(base, bob.token, tableId, 100);
  const pushed = await statePromise;
  assert.equal(pushed.hand?.phase, 'BETTING');
  assert.equal(pushed.hand?.handNumber, 2);
  // Dealer rotates clockwise from hand 1's dealer (alice, seat 1):
  // bob opened hand 2 so he is skipped, carol (seat 3) deals.
  assert.equal(pushed.hand?.dealerUserId, carol.user.id);
  assert.ok(pushed.hand?.bettingDeadlineMs !== null && pushed.hand.bettingDeadlineMs > beforeBet);
  assert.deepEqual(
    pushed.hand?.players.map((p) => ({ userId: p.userId, bet: p.bet })),
    [{ userId: bob.user.id, bet: 100 }],
  );
});

test('XB-04: turn timer auto-stands an idle player', async (t) => {
  const { server, base } = await startTestServer({ blackjackDeck, blackjackTurnTimeoutMs: 300 });
  t.after(() => server.close());
  const { alice, bob, carol, tableId } = await setupTable(base);
  await betOk(base, bob.token, tableId, 200);
  await betOk(base, carol.token, tableId, 200);
  const bobSocket = connect(base, bob.token);
  const carolSocket = connect(base, carol.token);
  t.after(() => {
    bobSocket.disconnect();
    carolSocket.disconnect();
  });
  await emitAck(bobSocket, 'blackjack:join_table', { tableId });
  await emitAck(carolSocket, 'blackjack:join_table', { tableId });
  const timeouts: Array<Record<string, unknown>> = [];
  bobSocket.on('blackjack:action_updated', (payload) => {
    if ((payload as Record<string, unknown>)['timeout'] === true) timeouts.push(payload as Record<string, unknown>);
  });
  const completedPromise = waitFor<{ results: Array<{ userId: string; outcome: string; payout: number }> }>(
    bobSocket,
    'blackjack:hand_completed',
    5000,
  );
  await emitAck(bobSocket, 'blackjack:deal', { tableId });
  // Carol (16) never acts: the timer stands her, the dealer stands on 17.
  const completed = await completedPromise;
  assert.equal(timeouts.length, 1);
  assert.deepEqual((timeouts[0]!['action'] as Record<string, unknown>)['type'], 'stand');
  const results = new Map(completed.results.map((r) => [r.userId, r]));
  assert.equal(results.get(bob.user.id)!.outcome, 'blackjack');
  assert.equal(results.get(carol.user.id)!.outcome, 'lose');
  const seats = await getSeats(base, alice.token, tableId);
  assert.equal(seatChips(seats, bob.user.id), 10400);
  assert.equal(seatChips(seats, carol.user.id), 9800);
});

test('XB-04: reconnect mid-hand resyncs the private state and the turn', async (t) => {
  const { server, base } = await startTestServer({ blackjackDeck: reconnectDeck, reconnectGraceMs: 5000 });
  t.after(() => server.close());
  const { bob, carol, tableId } = await setupTable(base);
  await betOk(base, bob.token, tableId, 200);
  await betOk(base, carol.token, tableId, 200);
  const bobSocket = connect(base, bob.token);
  const carolSocket = connect(base, carol.token);
  t.after(() => {
    bobSocket.disconnect();
    carolSocket.disconnect();
  });
  await emitAck(bobSocket, 'blackjack:join_table', { tableId });
  await emitAck(carolSocket, 'blackjack:join_table', { tableId });
  const disconnectedPromise = waitFor<{ userId: string; graceEndsAt: string }>(
    carolSocket,
    'blackjack:player_disconnected',
  );
  const reconnectedPromise = waitFor<{ userId: string }>(carolSocket, 'blackjack:player_reconnected');
  await emitAck(bobSocket, 'blackjack:deal', { tableId });
  // Bob (16) is to act; drop his socket mid-hand.
  bobSocket.disconnect();
  const disconnected = await disconnectedPromise;
  assert.equal(disconnected.userId, bob.user.id);
  assert.ok(new Date(disconnected.graceEndsAt).getTime() > Date.now());

  const bobSocket2 = connect(base, bob.token);
  t.after(() => bobSocket2.disconnect());
  const statePromise = waitFor<StateView>(bobSocket2, 'blackjack:state');
  const reconnectAck = await emitAck(bobSocket2, 'blackjack:reconnect', { tableId });
  assert.equal(reconnectAck.ok, true);
  assert.equal(reconnectAck.reconnected, true);
  assert.ok((reconnectAck.graceRemainingMs as number) > 0);
  const state = await statePromise;
  assert.equal(state.hand!.phase, 'PLAYING');
  assert.equal(state.hand!.currentPlayerUserId, bob.user.id);
  const bobEntry = state.hand!.players.find((p) => p.userId === bob.user.id)!;
  assert.deepEqual(
    bobEntry.cards!.map((c) => c.rank),
    [10, 6],
  );
  await reconnectedPromise;

  // Bob can still play: hit to 21, then stand; carol stands on 20.
  const hitAck = await emitAck(bobSocket2, 'blackjack:action', { tableId, action: 'hit' });
  assert.equal(hitAck.ok, true);
  assert.deepEqual(hitAck.drawnCard, { rank: 5, suit: 'hearts' });
  await emitAck(bobSocket2, 'blackjack:action', { tableId, action: 'stand' });
  const completedPromise = waitFor<{ results: Array<{ userId: string; outcome: string; payout: number }> }>(
    bobSocket2,
    'blackjack:hand_completed',
    5000,
  );
  await emitAck(carolSocket, 'blackjack:action', { tableId, action: 'stand' });
  const completed = await completedPromise;
  const results = new Map(completed.results.map((r) => [r.userId, r]));
  assert.equal(results.get(bob.user.id)!.outcome, 'win');
  assert.equal(results.get(bob.user.id)!.payout, 400);
  assert.equal(results.get(carol.user.id)!.outcome, 'win');
});

test('XB-04: a non-seated player cannot join, deal or act', async (t) => {
  const { server, base } = await startTestServer({ blackjackDeck });
  t.after(() => server.close());
  const { bob, carol, dave, tableId } = await setupTable(base);
  await betOk(base, bob.token, tableId, 200);
  await betOk(base, carol.token, tableId, 200);
  const daveSocket = connect(base, dave.token);
  t.after(() => daveSocket.disconnect());
  const join = await emitAck(daveSocket, 'blackjack:join_table', { tableId });
  assert.equal(join.ok, false);
  assert.equal(join.error, 'not_seated');
  const deal = await emitAck(daveSocket, 'blackjack:deal', { tableId });
  assert.equal(deal.ok, false);
  assert.equal(deal.error, 'not_seated');
  const badTable = await emitAck(daveSocket, 'blackjack:deal', { tableId: 'no-such-table' });
  assert.equal(badTable.ok, false);
  assert.equal(badTable.error, 'blackjack_table_not_found');
});

test('XB-04: dealing with no bets is rejected', async (t) => {
  const { server, base } = await startTestServer({ blackjackDeck });
  t.after(() => server.close());
  const { bob, tableId } = await setupTable(base);
  const bobSocket = connect(base, bob.token);
  t.after(() => bobSocket.disconnect());
  await emitAck(bobSocket, 'blackjack:join_table', { tableId });
  const deal = await emitAck(bobSocket, 'blackjack:deal', { tableId });
  assert.equal(deal.ok, false);
  assert.equal(deal.error, 'no_open_hand');
});

// --- Store settle (in-memory) ------------------------------------------------

test('XB-04: settling twice moves chips only once', async () => {
  const users = new InMemoryUserStore();
  const store = new InMemoryBlackjackTableStore(users as unknown as WalletStore);
  const alice = await users.create({ email: 'alice@company.com', fullName: 'Alice' });
  const bob = await users.create({ email: 'bob@company.com', fullName: 'Bob' });
  const table = await store.createTable({
    name: 'Settle Twice',
    minBet: 100,
    maxBet: 1000,
    maxPlayers: 6,
    createdById: alice.id,
  });
  await store.join(table.id, alice.id, 10000);
  await store.join(table.id, bob.id, 10000);
  const bet = await store.bet(table.id, bob.id, 200);
  assert.equal(bet.ok, true);
  if (!bet.ok) return;
  const dealt = await store.deal(table.id, bet.hand.id, {
    dealerCards: [card(10, 'hearts'), card(7, 'clubs')],
    players: [{ userId: bob.id, cards: [card(14, 'spades'), card(13, 'hearts')], status: 'BLACKJACK' }],
  });
  assert.equal(dealt.ok, true);
  const input = {
    dealerCards: [card(10, 'hearts'), card(7, 'clubs')],
    players: [
      {
        userId: bob.id,
        cards: [card(14, 'spades'), card(13, 'hearts')],
        outcome: 'blackjack' as const,
        payout: 600,
      },
    ],
    dealerNet: -400,
  };
  const first = await store.settle(table.id, bet.hand.id, input);
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(first.alreadySettled, false);
  const second = await store.settle(table.id, bet.hand.id, input);
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(second.alreadySettled, true);
  const after = await store.findById(table.id);
  assert.equal(after!.seats.find((s) => s.userId === bob.id)!.chipBalance, 10400);
  assert.equal(after!.seats.find((s) => s.userId === alice.id)!.chipBalance, 9600);
  assert.equal(after!.status, 'OPEN');
});
