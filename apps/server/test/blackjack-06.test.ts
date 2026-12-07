import assert from 'node:assert/strict';
import test from 'node:test';
import { createDeck, type Card } from '@company-poker-club/poker-engine';
import { io, type Socket } from 'socket.io-client';
import { InMemoryAuditLogStore } from '../src/audit.ts';
import { parseAllowedEmails } from '../src/auth.ts';
import { InMemoryBlackjackTableStore } from '../src/blackjack.ts';
import { settleHand } from '../src/blackjack-engine.ts';
import { createAppServer } from '../src/server.ts';
import { InMemoryUserStore, type WalletStore } from '../src/users.ts';

// XB-06 acceptance (chip ledger + hand history + personal stats):
// - every chip move (join / leave / topup / bet / settle) has an audit
//   row, and the system total (wallets + seats + held bets) stays
//   30,000 through joins, bets, settles and leaves;
// - settling the same hand twice moves no chips and adds no second
//   history entry;
// - GET /api/blackjack/tables/:id/history lists settled hands newest
//   first (paginated) with cards, bets, results and payouts, and
//   GET .../history/:handId replays one hand with its action log;
// - GET /api/blackjack/me/stats counts settled hands only (hands,
//   wins/losses/pushes, profit, blackjack / xì bàn / ngũ linh);
// - `npm test` passes.

const SECRET = 'xb-06-test-secret';
const EMAILS =
  'admin@company.com,alice@company.com,bob@company.com,carol@company.com,dave@company.com';

async function startTestServer() {
  const users = new InMemoryUserStore();
  const audit = new InMemoryAuditLogStore();
  const blackjack = new InMemoryBlackjackTableStore(users as unknown as WalletStore);
  const server = createAppServer({
    auth: {
      jwtSecret: SECRET,
      jwtExpiresInSeconds: 3600,
      allowedEmails: parseAllowedEmails(EMAILS),
    },
    users,
    audit,
    blackjack,
    blackjackDeck,
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  if (typeof address !== 'object' || !address) throw new Error('server did not bind');
  const base = `http://127.0.0.1:${address.port}`;
  await users.create({ email: 'admin@company.com', fullName: 'Admin', role: 'ADMIN' });
  return { server, users, audit, blackjack, base };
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
function waitFor<T>(socket: Socket, event: string, timeoutMs = 5000): Promise<T> {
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

/** A table with alice/bob/carol seated (buy-in 10,000 each). */
async function setupTable(base: string) {
  const admin = await loginOk(base, 'admin@company.com');
  const alice = await loginOk(base, 'alice@company.com');
  const bob = await loginOk(base, 'bob@company.com');
  const carol = await loginOk(base, 'carol@company.com');
  const dave = await loginOk(base, 'dave@company.com');
  const created = (await postOk(base, admin.token, '/api/blackjack/tables', {
    name: 'XB-06 Table',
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

interface HistoryPlayer {
  userId: string;
  cards: Card[];
  bet: number;
  result: string | null;
  payout: number;
  net: number;
  user: { fullName: string } | null;
}

interface HistoryEntry {
  id: string;
  tableId: string;
  handNumber: number;
  dealerUserId: string;
  dealerCards: Card[];
  dealerValue: number;
  status: string;
  startedAt: string | null;
  completedAt: string | null;
  players: HistoryPlayer[];
}

interface PlayerStats {
  userId: string;
  tableId: string | null;
  handsPlayed: number;
  wins: number;
  losses: number;
  pushes: number;
  totalBet: number;
  totalPayout: number;
  totalProfit: number;
  blackjackCount: number;
  xiBanCount: number;
  fiveCardCount: number;
  handsDealt: number;
}

test('XB-06: history, stats, settle audit and chip conservation over two hands', async (t) => {
  const { server, users, audit, blackjack, base } = await startTestServer();
  t.after(() => server.close());
  const { admin, alice, bob, carol, dave, tableId } = await setupTable(base);

  /** Wallets + seats + bets held in the open hand: always 40,000 (4 x 10,000). */
  async function assertConserved(step: string) {
    let total = 0;
    for (const player of [alice, bob, carol, dave]) {
      total += (await users.walletBalance(player.user.id)) ?? -1;
    }
    const seats = await getSeats(base, admin.token, tableId);
    total += seats.reduce((sum, seat) => sum + seat.chipBalance, 0);
    const open = await blackjack.openHand(tableId);
    if (open) total += open.bets.reduce((sum, bet) => sum + bet.bet, 0);
    assert.equal(total, 40000, `chip conservation after ${step}: got ${total}`);
  }

  await assertConserved('join');

  // --- Hand 1 over WS (XB-04 flow): bob blackjack wins 3x, carol busts.
  const opened = await betOk(base, bob.token, tableId, 200);
  assert.equal(opened.hand.dealerUserId, alice.user.id);
  const hand1Id = opened.hand.id;
  await betOk(base, carol.token, tableId, 200);
  await assertConserved('hand 1 bets');

  // An open hand is not history yet: its cards must not leak.
  const openDetail = await call(base, alice.token, 'GET', `/api/blackjack/tables/${tableId}/history/${hand1Id}`);
  assert.equal(openDetail.status, 404);

  const aliceSocket = connect(base, alice.token);
  const bobSocket = connect(base, bob.token);
  const carolSocket = connect(base, carol.token);
  t.after(() => {
    aliceSocket.disconnect();
    bobSocket.disconnect();
    carolSocket.disconnect();
  });
  await emitAck(bobSocket, 'blackjack:join_table', { tableId });
  await emitAck(carolSocket, 'blackjack:join_table', { tableId });
  await emitAck(aliceSocket, 'blackjack:join_table', { tableId });

  const completedPromise = waitFor<{ hand: { phase: string } }>(carolSocket, 'blackjack:hand_completed');
  const dealAck = await emitAck(bobSocket, 'blackjack:deal', { tableId });
  assert.equal(dealAck.ok, true);
  const hitAck = await emitAck(carolSocket, 'blackjack:action', {
    tableId,
    action: 'hit',
    idempotencyKey: 'xb06-carol-hit-1',
  });
  assert.equal(hitAck.ok, true);
  const completed = await completedPromise;
  assert.equal(completed.hand.phase, 'SETTLED');
  await assertConserved('hand 1 settle');

  // --- Hand 2 through the store: alice 20 and carol 18 both beat the
  // dealer's 17; the dealer rotates to bob (clockwise from alice).
  const opened2 = await blackjack.bet(tableId, alice.user.id, 200);
  assert.equal(opened2.ok, true);
  if (!opened2.ok) return;
  assert.equal(opened2.hand.dealerUserId, bob.user.id);
  assert.equal(opened2.hand.handNumber, 2);
  const hand2Id = opened2.hand.id;
  const bet2 = await blackjack.bet(tableId, carol.user.id, 200);
  assert.equal(bet2.ok, true);
  await assertConserved('hand 2 bets');

  const dealerCards = [card(10, 'hearts'), card(7, 'clubs')];
  const aliceCards = [card(10, 'clubs'), card(10, 'diamonds')];
  const carolCards = [card(9, 'spades'), card(9, 'hearts')];
  const dealt = await blackjack.deal(tableId, hand2Id, {
    dealerCards,
    players: [
      { userId: alice.user.id, cards: aliceCards, status: 'PLAYING' },
      { userId: carol.user.id, cards: carolCards, status: 'PLAYING' },
    ],
  });
  assert.equal(dealt.ok, true);
  const results = settleHand(dealerCards, [
    { userId: alice.user.id, bet: 200, cards: aliceCards },
    { userId: carol.user.id, bet: 200, cards: carolCards },
  ]);
  assert.deepEqual(
    results.map((r) => [r.outcome, r.payout]),
    [
      ['win', 400],
      ['win', 400],
    ],
  );
  const dealerNet = 400 - 800;
  const settled = await blackjack.settle(tableId, hand2Id, {
    dealerCards,
    players: results.map((r, i) => ({
      userId: r.userId,
      cards: [aliceCards, carolCards][i]!,
      outcome: r.outcome,
      payout: r.payout,
    })),
    dealerNet,
  });
  assert.equal(settled.ok, true);
  if (!settled.ok) return;
  assert.equal(settled.alreadySettled, false);
  await assertConserved('hand 2 settle');

  // Settling hand 2 again moves no chips and adds no history.
  const seatsBefore = await getSeats(base, admin.token, tableId);
  const settledAgain = await blackjack.settle(tableId, hand2Id, {
    dealerCards,
    players: results.map((r, i) => ({
      userId: r.userId,
      cards: [aliceCards, carolCards][i]!,
      outcome: r.outcome,
      payout: r.payout,
    })),
    dealerNet,
  });
  assert.equal(settledAgain.ok, true);
  if (!settledAgain.ok) return;
  assert.equal(settledAgain.alreadySettled, true);
  const seatsAfter = await getSeats(base, admin.token, tableId);
  assert.deepEqual(seatsAfter, seatsBefore, 'a replayed settle moves no chips');

  // --- History: two settled hands, newest first, with cards + nets.
  const historyRes = await call(base, alice.token, 'GET', `/api/blackjack/tables/${tableId}/history`);
  assert.equal(historyRes.status, 200);
  const history = (await historyRes.json()) as { hands: HistoryEntry[]; total: number; limit: number; offset: number };
  assert.equal(history.total, 2);
  assert.equal(history.hands.length, 2);
  assert.equal(history.hands[0]!.handNumber, 2, 'newest hand first');
  assert.equal(history.hands[1]!.handNumber, 1);
  const hand1 = history.hands[1]!;
  assert.equal(hand1.dealerUserId, alice.user.id);
  assert.deepEqual(
    hand1.dealerCards.map((c) => c.rank),
    [10, 7],
  );
  assert.equal(hand1.dealerValue, 17);
  assert.equal(hand1.status, 'SETTLED');
  assert.ok(hand1.completedAt !== null);
  const bobEntry = hand1.players.find((p) => p.userId === bob.user.id)!;
  assert.deepEqual(
    bobEntry.cards.map((c) => c.rank),
    [14, 13],
  );
  assert.equal(bobEntry.bet, 200);
  assert.equal(bobEntry.result, 'blackjack');
  assert.equal(bobEntry.payout, 600);
  assert.equal(bobEntry.net, 400);
  assert.equal(bobEntry.user?.fullName, 'Bob');
  const carolEntry = hand1.players.find((p) => p.userId === carol.user.id)!;
  assert.equal(carolEntry.result, 'lose');
  assert.equal(carolEntry.payout, 0);
  assert.equal(carolEntry.net, -200);

  // Pagination: limit 1 returns only hand 2; offset 1 returns hand 1.
  const page1Res = await call(base, alice.token, 'GET', `/api/blackjack/tables/${tableId}/history?limit=1`);
  assert.equal(page1Res.status, 200);
  const page1 = (await page1Res.json()) as { hands: HistoryEntry[]; total: number };
  assert.equal(page1.hands.length, 1);
  assert.equal(page1.hands[0]!.handNumber, 2);
  assert.equal(page1.total, 2);
  const page2Res = await call(base, alice.token, 'GET', `/api/blackjack/tables/${tableId}/history?limit=1&offset=1`);
  const page2 = (await page2Res.json()) as { hands: HistoryEntry[] };
  assert.equal(page2.hands[0]!.handNumber, 1);
  const badPage = await call(base, alice.token, 'GET', `/api/blackjack/tables/${tableId}/history?limit=0`);
  assert.equal(badPage.status, 400);

  // --- Hand detail: full replay with the action log in order.
  const detailRes = await call(base, alice.token, 'GET', `/api/blackjack/tables/${tableId}/history/${hand1Id}`);
  assert.equal(detailRes.status, 200);
  const detail = (await detailRes.json()) as HistoryEntry & {
    actions: Array<{ userId: string; actionType: string; amount: number; sequence: number }>;
  };
  assert.equal(detail.handNumber, 1);
  assert.deepEqual(
    detail.actions.map((a) => `${a.actionType}:${a.amount}`),
    ['BET:200', 'BET:200', 'DEAL:0', 'HIT:0', 'SETTLE:600', 'SETTLE:0'],
  );
  assert.deepEqual(
    detail.actions.map((a) => a.sequence),
    [1, 2, 3, 4, 5, 6],
  );

  // --- Personal stats: settled hands only, per player.
  async function statsFor(token: string, tableIdParam?: string): Promise<PlayerStats> {
    const path = `/api/blackjack/me/stats${tableIdParam ? `?tableId=${tableIdParam}` : ''}`;
    const res = await call(base, token, 'GET', path);
    assert.equal(res.status, 200, path);
    return (await res.json()) as PlayerStats;
  }
  const bobStats = await statsFor(bob.token);
  assert.equal(bobStats.handsPlayed, 1);
  assert.equal(bobStats.wins, 1);
  assert.equal(bobStats.losses, 0);
  assert.equal(bobStats.pushes, 0);
  assert.equal(bobStats.totalBet, 200);
  assert.equal(bobStats.totalPayout, 600);
  assert.equal(bobStats.totalProfit, 400);
  assert.equal(bobStats.blackjackCount, 1);
  assert.equal(bobStats.xiBanCount, 0);
  assert.equal(bobStats.fiveCardCount, 0);
  assert.equal(bobStats.handsDealt, 1, 'bob dealt hand 2');
  const aliceStats = await statsFor(alice.token, tableId);
  assert.equal(aliceStats.tableId, tableId);
  assert.equal(aliceStats.handsPlayed, 1, 'alice only bet in hand 2 (she dealt hand 1)');
  assert.equal(aliceStats.wins, 1);
  assert.equal(aliceStats.totalProfit, 200);
  assert.equal(aliceStats.handsDealt, 1, 'alice dealt hand 1');
  const carolStats = await statsFor(carol.token);
  assert.equal(carolStats.handsPlayed, 2);
  assert.equal(carolStats.wins, 1);
  assert.equal(carolStats.losses, 1);
  assert.equal(carolStats.totalProfit, 0, '-200 then +200');
  const daveStats = await statsFor(dave.token);
  assert.equal(daveStats.handsPlayed, 0);
  assert.equal(daveStats.totalProfit, 0);

  // --- The settle closed the ledger: a `blackjack.hand.settle` audit
  // row exists for hand 1, next to the join / bet rows.
  const settleRows = await audit.listByEntity('BlackjackHand', hand1Id);
  const settleRow = settleRows.find((entry) => entry.action === 'blackjack.hand.settle');
  assert.ok(settleRow, 'settle audit row exists');
  const settleDetail = settleRow!.detail as {
    handNumber: number;
    dealerUserId: string;
    players: Array<{ userId: string; outcome: string; payout: number }>;
  };
  assert.equal(settleDetail.handNumber, 1);
  assert.equal(settleDetail.dealerUserId, alice.user.id);
  assert.equal(
    settleDetail.players.find((p) => p.userId === bob.user.id)?.payout,
    600,
  );
  const tableRows = await audit.listByEntity('BlackjackTable', tableId);
  assert.ok(tableRows.some((entry) => entry.action === 'blackjack.table.bet'));

  // --- Errors: unknown table / hand / stats table, and no token.
  const unknownTable = await call(base, alice.token, 'GET', '/api/blackjack/tables/nope/history');
  assert.equal(unknownTable.status, 404);
  const unknownHand = await call(base, alice.token, 'GET', `/api/blackjack/tables/${tableId}/history/nope`);
  assert.equal(unknownHand.status, 404);
  const unknownStatsTable = await call(base, alice.token, 'GET', '/api/blackjack/me/stats?tableId=nope');
  assert.equal(unknownStatsTable.status, 404);
  const noToken = await call(base, null, 'GET', `/api/blackjack/tables/${tableId}/history`);
  assert.equal(noToken.status, 401);

  // --- Leaving returns every seat to the wallet: still 40,000.
  for (const player of [alice, bob, carol]) {
    await postOk(base, player.token, `/api/blackjack/tables/${tableId}/leave`);
  }
  await assertConserved('leave');
});

test('XB-06: history and stats are empty before any hand settles', async (t) => {
  const { server, base } = await startTestServer();
  t.after(() => server.close());
  const { alice, tableId } = await setupTable(base);
  const historyRes = await call(base, alice.token, 'GET', `/api/blackjack/tables/${tableId}/history`);
  assert.equal(historyRes.status, 200);
  const history = (await historyRes.json()) as { hands: unknown[]; total: number };
  assert.deepEqual(history.hands, []);
  assert.equal(history.total, 0);
  const statsRes = await call(base, alice.token, 'GET', '/api/blackjack/me/stats');
  assert.equal(statsRes.status, 200);
  const stats = (await statsRes.json()) as PlayerStats;
  assert.equal(stats.handsPlayed, 0);
  assert.equal(stats.tableId, null);
});
