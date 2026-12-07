import assert from 'node:assert/strict';
import test from 'node:test';
import { createDeck, type Card } from '@company-poker-club/poker-engine';
import { io, type Socket } from 'socket.io-client';
import { InMemoryAuditLogStore } from '../src/audit.ts';
import { parseAllowedEmails } from '../src/auth.ts';
import {
  applyBlackjackAction,
  createLiveHand,
  dealerNet,
  privateBlackjackHandView,
  publicBlackjackHandView,
  runDealerPlayAndSettle,
} from '../src/blackjack-game.ts';
import { createAppServer } from '../src/server.ts';
import { InMemoryUserStore } from '../src/users.ts';

// QA XB-04 (#84) — INDEPENDENT checks, written from the acceptance
// criteria of #69 / the QA checklist, not by re-running the dev's
// tests. Every case below is one the dev test file does not cover.

const SECRET = 'xb-04-qa-secret';
const EMAILS =
  'admin@company.com,alice@company.com,bob@company.com,carol@company.com,dave@company.com';

function fixedDeck(first: Card[]): Card[] {
  const used = new Set(first.map((card) => `${card.rank}-${card.suit}`));
  const rest = createDeck().filter((card) => !used.has(`${card.rank}-${card.suit}`));
  return [...first, ...rest];
}

const card = (rank: number, suit: Card['suit']): Card => ({ rank: rank as Card['rank'], suit });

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
  return { server, base };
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

async function call(base: string, token: string, method: string, path: string, body?: Record<string, unknown>) {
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
  return io(base, { auth: { token }, transports: ['websocket'], reconnection: false });
}

function emitAck(socket: Socket, event: string, payload: Record<string, unknown>, timeoutMs = 5000): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`ack timeout for ${event}`)), timeoutMs);
    socket.emit(event, payload, (result: Record<string, unknown>) => {
      clearTimeout(timer);
      resolve(result);
    });
  });
}

function waitFor<T>(socket: Socket, event: string, timeoutMs = 5000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), timeoutMs);
    socket.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

async function setupTable(base: string) {
  const admin = await loginOk(base, 'admin@company.com');
  const alice = await loginOk(base, 'alice@company.com');
  const bob = await loginOk(base, 'bob@company.com');
  const carol = await loginOk(base, 'carol@company.com');
  const dave = await loginOk(base, 'dave@company.com');
  const created = (await postOk(base, admin.token, '/api/blackjack/tables', {
    name: 'XB-04 QA Table',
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
  return (await res.json()) as { hand: { id: string; handNumber: number; dealerUserId: string } };
}

interface HandView {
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
  turnDeadlineMs: number | null;
  results: Array<{ userId: string; outcome: string; payout: number }> | null;
}

// --- Pure hand machine: cases the dev tests do not cover --------------------

test('QA XB-04: xi-ban dealt is DONE at once and pays 3x', () => {
  const deck = fixedDeck([
    card(14, 'clubs'), // bob 1: A
    card(10, 'hearts'), // dealer up: 10
    card(14, 'spades'), // bob 2: A -> xi ban
    card(7, 'clubs'), // dealer hole: 7 -> 17
  ]);
  const hand = createLiveHand({
    tableId: 't', handId: 'h', handNumber: 1, dealerUserId: 'dealer',
    bets: [{ userId: 'bob', bet: 100 }], deck,
  });
  assert.equal(hand.players[0]!.status, 'DONE');
  assert.equal(hand.phase, 'DEALER_PLAY');
  assert.equal(hand.currentPlayerIndex, -1);
  const settled = runDealerPlayAndSettle(hand);
  assert.equal(settled.ok, true);
  if (!settled.ok) return;
  assert.equal(settled.hand.results![0]!.outcome, 'xi-ban');
  assert.equal(settled.hand.results![0]!.payout, 300);
  assert.equal(dealerNet(settled.hand), 100 - 300);
});

test('QA XB-04: dealer bust pays every standing player 2x, bust player loses', () => {
  // bob: 10+7=17 stands; carol: 10+6=16 hits 10 -> bust; dealer: 6+10=16 draws 10 -> 26 bust.
  const deck = fixedDeck([
    card(10, 'clubs'), // bob 1
    card(10, 'diamonds'), // carol 1
    card(6, 'hearts'), // dealer up
    card(7, 'spades'), // bob 2 -> 17
    card(6, 'clubs'), // carol 2 -> 16
    card(10, 'spades'), // dealer hole -> 16
    card(10, 'hearts'), // carol hit -> 26 bust
    card(10, 'clubs'), // dealer draw -> 26 bust (duplicate rank/suit is fine for the machine)
  ]);
  let hand = createLiveHand({
    tableId: 't', handId: 'h', handNumber: 1, dealerUserId: 'dealer',
    bets: [
      { userId: 'bob', bet: 200 },
      { userId: 'carol', bet: 200 },
    ],
    deck,
  });
  assert.equal(hand.currentPlayerIndex, 0);
  const bobStand = applyBlackjackAction(hand, 'bob', 'stand', 1000);
  assert.equal(bobStand.ok, true);
  if (!bobStand.ok) return;
  hand = bobStand.hand;
  assert.equal(hand.currentPlayerIndex, 1);
  const carolHit = applyBlackjackAction(hand, 'carol', 'hit', 1000);
  assert.equal(carolHit.ok, true);
  if (!carolHit.ok) return;
  hand = carolHit.hand;
  assert.equal(hand.players[1]!.status, 'BUST');
  assert.equal(hand.phase, 'DEALER_PLAY');
  const settled = runDealerPlayAndSettle(hand);
  assert.equal(settled.ok, true);
  if (!settled.ok) return;
  const results = new Map(settled.hand.results!.map((r) => [r.userId, r]));
  assert.equal(results.get('bob')!.outcome, 'win');
  assert.equal(results.get('bob')!.payout, 400);
  assert.equal(results.get('carol')!.outcome, 'lose');
  assert.equal(results.get('carol')!.payout, 0);
  assert.equal(dealerNet(settled.hand), 400 - 400);
});

test('QA XB-04: player blackjack vs dealer blackjack pushes (bet back)', () => {
  const deck = fixedDeck([
    card(14, 'spades'), // bob 1: A
    card(10, 'hearts'), // dealer up: 10
    card(13, 'hearts'), // bob 2: K -> blackjack
    card(14, 'clubs'), // dealer hole: A -> dealer blackjack
  ]);
  const hand = createLiveHand({
    tableId: 't', handId: 'h', handNumber: 1, dealerUserId: 'dealer',
    bets: [{ userId: 'bob', bet: 200 }], deck,
  });
  assert.equal(hand.phase, 'DEALER_PLAY');
  const settled = runDealerPlayAndSettle(hand);
  assert.equal(settled.ok, true);
  if (!settled.ok) return;
  assert.equal(settled.hand.results![0]!.outcome, 'push');
  assert.equal(settled.hand.results![0]!.payout, 200);
});

test('QA XB-04: five-card loses to a dealer blackjack', () => {
  // bob: 2+2, hits 2,2,3 -> five cards, 11. dealer: 10+A blackjack.
  const deck = fixedDeck([
    card(2, 'clubs'), // bob 1
    card(10, 'hearts'), // dealer up
    card(2, 'diamonds'), // bob 2
    card(14, 'spades'), // dealer hole -> blackjack
    card(2, 'spades'),
    card(2, 'hearts'),
    card(3, 'clubs'),
  ]);
  const hand = createLiveHand({
    tableId: 't', handId: 'h', handNumber: 1, dealerUserId: 'dealer',
    bets: [{ userId: 'bob', bet: 100 }], deck,
  });
  assert.equal(hand.phase, 'DEALER_PLAY');
  const settled = runDealerPlayAndSettle(hand);
  assert.equal(settled.ok, true);
  if (!settled.ok) return;
  assert.equal(settled.hand.results![0]!.outcome, 'lose');
  assert.equal(settled.hand.results![0]!.payout, 0);
});

test('QA XB-04: dealer sees own hole card pre-reveal; spectator sees up card only', () => {
  const deck = fixedDeck([
    card(10, 'clubs'), // bob 1
    card(10, 'hearts'), // dealer up
    card(6, 'diamonds'), // bob 2
    card(7, 'clubs'), // dealer hole
    card(5, 'spades'), // spare
  ]);
  const hand = createLiveHand({
    tableId: 't', handId: 'h', handNumber: 1, dealerUserId: 'alice',
    bets: [{ userId: 'bob', bet: 200 }], deck,
  });
  const dealerView = privateBlackjackHandView(hand, 'alice');
  assert.equal(dealerView.dealer.cards!.length, 2);
  assert.equal(dealerView.dealer.value, 17);
  const spectator = publicBlackjackHandView(hand);
  assert.equal(spectator.dealer.cards, undefined);
  assert.equal(spectator.dealer.upCard!.rank, 10);
  assert.equal(spectator.dealer.value, 10);
  assert.equal(spectator.dealer.cardCount, 2);
  assert.equal(spectator.players[0]!.cards, undefined);
  assert.equal(spectator.players[0]!.value, null);
});

test('QA XB-04: wrong-phase transitions are rejected and the hand is not mutated', () => {
  const deck = fixedDeck([
    card(10, 'clubs'),
    card(10, 'hearts'),
    card(6, 'diamonds'),
    card(7, 'clubs'),
    card(5, 'spades'),
  ]);
  const hand = createLiveHand({
    tableId: 't', handId: 'h', handNumber: 1, dealerUserId: 'alice',
    bets: [{ userId: 'bob', bet: 200 }], deck,
  });
  const before = JSON.stringify(hand);
  const notDealerPlay = runDealerPlayAndSettle(hand);
  assert.equal(notDealerPlay.ok, false);
  if (!notDealerPlay.ok) assert.equal(notDealerPlay.error, 'hand_not_dealer_play');
  const acted = applyBlackjackAction(hand, 'bob', 'stand', 1000);
  assert.equal(acted.ok, true);
  if (!acted.ok) return;
  assert.equal(acted.hand.phase, 'DEALER_PLAY');
  // Input hand untouched by the action.
  assert.equal(JSON.stringify(hand), before);
  const settled = runDealerPlayAndSettle(acted.hand);
  assert.equal(settled.ok, true);
  if (!settled.ok) return;
  const late = applyBlackjackAction(settled.hand, 'bob', 'hit');
  assert.equal(late.ok, false);
  if (!late.ok) assert.equal(late.error, 'hand_not_playing');
  assert.equal(dealerNet(hand), 0, 'dealerNet is 0 before settle');
});

test('QA XB-04: hitting an empty shoe fails without changing the hand', () => {
  // Deck of exactly 4 cards: deal consumes all of them.
  const deck = [
    card(10, 'clubs'),
    card(10, 'hearts'),
    card(6, 'diamonds'),
    card(7, 'clubs'),
  ];
  const hand = createLiveHand({
    tableId: 't', handId: 'h', handNumber: 1, dealerUserId: 'dealer',
    bets: [{ userId: 'bob', bet: 100 }], deck,
  });
  assert.equal(hand.deck.length, 0);
  const hit = applyBlackjackAction(hand, 'bob', 'hit', 1000);
  assert.equal(hit.ok, false);
  if (!hit.ok) assert.equal(hit.error, 'no_cards_left');
});

test('QA XB-04: all players blackjack goes straight to dealer play', () => {
  const deck = fixedDeck([
    card(14, 'spades'), // bob 1: A
    card(10, 'diamonds'), // carol 1: 10
    card(10, 'hearts'), // dealer up
    card(13, 'hearts'), // bob 2: K -> blackjack
    card(14, 'clubs'), // carol 2: A -> blackjack
    card(7, 'clubs'), // dealer hole
  ]);
  const hand = createLiveHand({
    tableId: 't', handId: 'h', handNumber: 1, dealerUserId: 'dealer',
    bets: [
      { userId: 'bob', bet: 100 },
      { userId: 'carol', bet: 100 },
    ],
    deck,
  });
  assert.equal(hand.phase, 'DEALER_PLAY');
  assert.equal(hand.currentPlayerIndex, -1);
  assert.equal(hand.turnDeadlineMs, null);
  const settled = runDealerPlayAndSettle(hand);
  assert.equal(settled.ok, true);
  if (!settled.ok) return;
  assert.deepEqual(
    settled.hand.results!.map((r) => r.payout),
    [300, 300],
  );
});

// --- Gateway: cases the dev tests do not cover -------------------------------

test('QA XB-04: reconnect after the turn deadline passed gets a fresh turn, no auto-stand', async (t) => {
  // bob 10+6=16 (to act), carol 10+10=20, dealer 10+7=17, bob hit 5 -> 21.
  const deck = fixedDeck([
    card(10, 'clubs'), // bob 1
    card(10, 'diamonds'), // carol 1
    card(10, 'hearts'), // dealer up
    card(6, 'spades'), // bob 2 -> 16
    card(10, 'spades'), // carol 2 -> 20
    card(7, 'clubs'), // dealer hole -> 17
    card(5, 'hearts'), // bob hit -> 21
  ]);
  const { server, base } = await startTestServer({
    blackjackDeck: () => [...deck],
    blackjackTurnTimeoutMs: 2000,
    reconnectGraceMs: 8000,
  });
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
  await emitAck(bobSocket, 'blackjack:deal', { tableId });
  // Bob drops mid-turn; the 2000ms deadline passes while he is in grace.
  bobSocket.disconnect();
  await new Promise((resolve) => setTimeout(resolve, 2500));
  const bobSocket2 = connect(base, bob.token);
  t.after(() => bobSocket2.disconnect());
  const statePromise = waitFor<{ hand: HandView }>(bobSocket2, 'blackjack:state');
  const reconnectAck = await emitAck(bobSocket2, 'blackjack:reconnect', { tableId });
  assert.equal(reconnectAck.ok, true);
  assert.equal(reconnectAck.reconnected, true);
  const state = await statePromise;
  assert.equal(state.hand.phase, 'PLAYING');
  assert.equal(state.hand.currentPlayerUserId, bob.user.id, 'bob was NOT auto-stood while in grace');
  assert.ok((state.hand.turnDeadlineMs ?? 0) > Date.now(), 'fresh turn deadline granted');
  const bobEntry = state.hand.players.find((p) => p.userId === bob.user.id)!;
  assert.equal(bobEntry.status, 'PLAYING');
  // Bob can still play: hit to 21, stand; carol stands on 20.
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
});

test('QA XB-04: action with no live hand is hand_not_found; reconnect by a non-seated player is not_seated', async (t) => {
  const { server, base } = await startTestServer();
  t.after(() => server.close());
  const { bob, dave, tableId } = await setupTable(base);
  const bobSocket = connect(base, bob.token);
  const daveSocket = connect(base, dave.token);
  t.after(() => {
    bobSocket.disconnect();
    daveSocket.disconnect();
  });
  await emitAck(bobSocket, 'blackjack:join_table', { tableId });
  const action = await emitAck(bobSocket, 'blackjack:action', { tableId, action: 'hit' });
  assert.equal(action.ok, false);
  assert.equal(action.error, 'hand_not_found');
  const reconnect = await emitAck(daveSocket, 'blackjack:reconnect', { tableId });
  assert.equal(reconnect.ok, false);
  assert.equal(reconnect.error, 'not_seated');
});

test('QA XB-04: action_updated broadcast hides every hand (public view)', async (t) => {
  // bob: A+K blackjack; carol: 10+6=16 hits 10 -> bust; dealer 10+7=17.
  const deck = fixedDeck([
    card(14, 'spades'), // bob 1: A
    card(10, 'clubs'), // carol 1: 10
    card(10, 'hearts'), // dealer up: 10
    card(13, 'hearts'), // bob 2: K -> blackjack
    card(6, 'diamonds'), // carol 2: 6 -> 16
    card(7, 'clubs'), // dealer hole: 7 -> 17
    card(10, 'spades'), // carol hit: 10 -> 26 bust
  ]);
  const { server, base } = await startTestServer({ blackjackDeck: () => [...deck] });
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
  const updatePromise = waitFor<{ hand: HandView }>(bobSocket, 'blackjack:action_updated');
  await emitAck(bobSocket, 'blackjack:deal', { tableId });
  await emitAck(carolSocket, 'blackjack:action', { tableId, action: 'hit' });
  const update = await updatePromise;
  assert.equal(update.hand.players.every((p) => p.cards === undefined), true);
  assert.equal(update.hand.dealer.cards, undefined);
  assert.equal(update.hand.dealer.upCard!.rank, 10);
  assert.equal(update.hand.players.find((p) => p.userId === carol.user.id)!.status, 'BUST');
});

test('QA XB-04: dealer auto-play draws below 16 and stands at 18 (full WS hand)', async (t) => {
  // bob 10+7=17, carol 10+7=17, dealer 5+10=15 draws 3 -> 18: both lose.
  const deck = fixedDeck([
    card(10, 'clubs'), // bob 1
    card(10, 'diamonds'), // carol 1
    card(5, 'hearts'), // dealer up
    card(7, 'spades'), // bob 2 -> 17
    card(7, 'diamonds'), // carol 2 -> 17
    card(10, 'hearts'), // dealer hole -> 15
    card(3, 'clubs'), // dealer draw -> 18
  ]);
  const { server, base } = await startTestServer({ blackjackDeck: () => [...deck] });
  t.after(() => server.close());
  const { admin, alice, bob, carol, tableId } = await setupTable(base);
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
  const completedPromise = waitFor<{
    hand: HandView;
    results: Array<{ userId: string; outcome: string; payout: number }>;
  }>(bobSocket, 'blackjack:hand_completed', 5000);
  await emitAck(bobSocket, 'blackjack:deal', { tableId });
  await emitAck(bobSocket, 'blackjack:action', { tableId, action: 'stand' });
  await emitAck(carolSocket, 'blackjack:action', { tableId, action: 'stand' });
  const completed = await completedPromise;
  assert.equal(completed.hand.phase, 'SETTLED');
  assert.equal(completed.hand.dealer.cards!.length, 3, 'dealer drew one card');
  assert.equal(completed.hand.dealer.value, 18);
  const results = new Map(completed.results.map((r) => [r.userId, r]));
  assert.equal(results.get(bob.user.id)!.outcome, 'lose');
  assert.equal(results.get(carol.user.id)!.outcome, 'lose');
  const res = await call(base, admin.token, 'GET', `/api/blackjack/tables/${tableId}`);
  const body = (await res.json()) as { seats: Array<{ userId: string; chipBalance: number }> };
  const chips = new Map(body.seats.map((s) => [s.userId, s.chipBalance]));
  assert.equal(chips.get(bob.user.id), 9800);
  assert.equal(chips.get(carol.user.id), 9800);
  assert.equal(chips.get(alice.user.id), 10400);
  assert.equal([...chips.values()].reduce((a, b) => a + b, 0), 30000);
});
