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

// QA XB-06 — independent boundary checks (not covered by the dev test
// in blackjack-06.test.ts):
// - push / five-card / xì bàn stats (dev only covered blackjack + win/loss);
// - stats scoped across TWO tables (?tableId= aggregates only that table;
//   handsDealt counts dealing without counting as handsPlayed);
// - an open hand never appears in history (total stays put while a hand
//   is open) and its detail 404s; a hand from another table 404s too;
// - route validation: limit=101 / limit=abc / offset=-1 -> 400,
//   limit=100 -> 200, offset past the end -> empty page, correct total;
// - no token -> 401 on the detail and stats routes (dev only checked
//   the history list);
// - the WS-settled hand writes EXACTLY ONE `blackjack.hand.settle`
//   audit row, with dealerNet and every player's bet/outcome/payout;
// - chip conservation (50,000) across two tables, bets, settles, leaves.

const SECRET = 'xb-06-qa-test-secret';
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
  timeoutMs = 8000,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`ack timeout for ${event}`)), timeoutMs);
    socket.emit(event, payload, (result: Record<string, unknown>) => {
      clearTimeout(timer);
      resolve(result);
    });
  });
}

function waitFor<T>(socket: Socket, event: string, timeoutMs = 8000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), timeoutMs);
    socket.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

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
}

interface HistoryEntry {
  id: string;
  tableId: string;
  handNumber: number;
  dealerUserId: string;
  dealerCards: Card[];
  dealerValue: number;
  status: string;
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

test('QA XB-06: push / five-card / xi-ban stats, two-table scoping, audit row, route validation', async (t) => {
  const { server, users, audit, blackjack, base } = await startTestServer();
  t.after(() => server.close());
  const admin = await loginOk(base, 'admin@company.com');
  const alice = await loginOk(base, 'alice@company.com');
  const bob = await loginOk(base, 'bob@company.com');
  const carol = await loginOk(base, 'carol@company.com');
  const dave = await loginOk(base, 'dave@company.com');

  const created = (await postOk(base, admin.token, '/api/blackjack/tables', {
    name: 'QA XB-06 Table 1',
    minBet: 100,
    maxBet: 1000,
  })) as { id: string };
  const tableId = created.id;
  for (const player of [alice, bob, carol]) {
    await postOk(base, player.token, `/api/blackjack/tables/${tableId}/join`, { buyIn: 5000 });
  }

  async function statsFor(token: string, tableIdParam?: string): Promise<PlayerStats> {
    const path = `/api/blackjack/me/stats${tableIdParam ? `?tableId=${tableIdParam}` : ''}`;
    const res = await call(base, token, 'GET', path);
    assert.equal(res.status, 200, path);
    return (await res.json()) as PlayerStats;
  }

  async function historyPage(
    token: string,
    table: string,
    query = '',
  ): Promise<{ hands: HistoryEntry[]; total: number; limit: number; offset: number }> {
    const res = await call(base, token, 'GET', `/api/blackjack/tables/${table}/history${query}`);
    assert.equal(res.status, 200, query);
    return (await res.json()) as {
      hands: HistoryEntry[];
      total: number;
      limit: number;
      offset: number;
    };
  }

  // --- Hand 1 over WS: bob blackjack wins 3x, carol busts, dealer alice.
  const bet1 = await call(base, bob.token, 'POST', `/api/blackjack/tables/${tableId}/bet`, {
    amount: 200,
  });
  assert.ok(bet1.status === 200 || bet1.status === 201, `bet -> ${bet1.status}`);
  const opened1 = (await bet1.json()) as { hand: { id: string } };
  const hand1Id = opened1.hand.id;
  await postOk(base, carol.token, `/api/blackjack/tables/${tableId}/bet`, { amount: 200 });

  const aliceSocket = connect(base, alice.token);
  const bobSocket = connect(base, bob.token);
  const carolSocket = connect(base, carol.token);
  t.after(() => {
    aliceSocket.disconnect();
    bobSocket.disconnect();
    carolSocket.disconnect();
  });
  await emitAck(aliceSocket, 'blackjack:join_table', { tableId });
  await emitAck(bobSocket, 'blackjack:join_table', { tableId });
  await emitAck(carolSocket, 'blackjack:join_table', { tableId });
  const completedPromise = waitFor<{ hand: { phase: string } }>(
    carolSocket,
    'blackjack:hand_completed',
  );
  const dealAck = await emitAck(bobSocket, 'blackjack:deal', { tableId });
  assert.equal(dealAck.ok, true);
  const hitAck = await emitAck(carolSocket, 'blackjack:action', {
    tableId,
    action: 'hit',
    idempotencyKey: 'qa-xb06-carol-hit-1',
  });
  assert.equal(hitAck.ok, true);
  const completed = await completedPromise;
  assert.equal(completed.hand.phase, 'SETTLED');

  // Exactly ONE settle audit row for hand 1, with dealerNet + per-player detail.
  const hand1Rows = (await audit.listByEntity('BlackjackHand', hand1Id)).filter(
    (entry) => entry.action === 'blackjack.hand.settle',
  );
  assert.equal(hand1Rows.length, 1, 'one settle audit row, not zero or two');
  const settleDetail = hand1Rows[0]!.detail as {
    handNumber: number;
    dealerUserId: string;
    dealerNet: number;
    players: Array<{ userId: string; bet: number; outcome: string; payout: number }>;
  };
  assert.equal(settleDetail.handNumber, 1);
  assert.equal(settleDetail.dealerUserId, alice.user.id);
  assert.equal(settleDetail.dealerNet, -200, 'bob +400, carol -200 -> dealer -200');
  assert.equal(
    settleDetail.players.find((p) => p.userId === bob.user.id)?.payout,
    600,
  );
  assert.equal(
    settleDetail.players.find((p) => p.userId === bob.user.id)?.outcome,
    'blackjack',
  );
  assert.equal(
    settleDetail.players.find((p) => p.userId === carol.user.id)?.payout,
    0,
  );
  assert.equal(
    settleDetail.players.find((p) => p.userId === carol.user.id)?.outcome,
    'lose',
  );

  // --- Hand 2 through the store: dealer rotates to bob; alice xì bàn,
  // carol pushes 17-17 against dealer 17.
  const opened2 = await blackjack.bet(tableId, alice.user.id, 200);
  assert.equal(opened2.ok, true);
  if (!opened2.ok) return;
  assert.equal(opened2.hand.dealerUserId, bob.user.id);
  assert.equal(opened2.hand.handNumber, 2);
  const hand2Id = opened2.hand.id;
  const bet2 = await blackjack.bet(tableId, carol.user.id, 200);
  assert.equal(bet2.ok, true);

  // An open hand is not history yet: total stays 1, detail 404s.
  const midHistory = await historyPage(alice.token, tableId);
  assert.equal(midHistory.total, 1, 'open hand 2 is not history');
  const openDetail = await call(
    base,
    alice.token,
    'GET',
    `/api/blackjack/tables/${tableId}/history/${hand2Id}`,
  );
  assert.equal(openDetail.status, 404);

  const dealerCards2 = [card(10, 'hearts'), card(7, 'clubs')];
  const aliceCards = [card(14, 'spades'), card(14, 'hearts')]; // xì bàn: A + A
  const carolCards = [card(10, 'spades'), card(7, 'diamonds')]; // 17, pushes dealer 17
  const dealt2 = await blackjack.deal(tableId, hand2Id, {
    dealerCards: dealerCards2,
    players: [
      { userId: alice.user.id, cards: aliceCards, status: 'PLAYING' },
      { userId: carol.user.id, cards: carolCards, status: 'PLAYING' },
    ],
  });
  assert.equal(dealt2.ok, true);
  const results2 = settleHand(dealerCards2, [
    { userId: alice.user.id, bet: 200, cards: aliceCards },
    { userId: carol.user.id, bet: 200, cards: carolCards },
  ]);
  assert.deepEqual(
    results2.map((r) => [r.outcome, r.payout]),
    [
      ['xi-ban', 600],
      ['push', 200],
    ],
  );
  const settled2 = await blackjack.settle(tableId, hand2Id, {
    dealerCards: dealerCards2,
    players: results2.map((r, i) => ({
      userId: r.userId,
      cards: [aliceCards, carolCards][i]!,
      outcome: r.outcome,
      payout: r.payout,
    })),
    dealerNet: -400,
  });
  assert.equal(settled2.ok, true);
  if (!settled2.ok) return;
  assert.equal(settled2.alreadySettled, false);

  // --- Hand 3 through the store: dealer rotates clockwise from bob
  // (seat 2) — but carol (seat 3, 4,800 chips) is NOT eligible to deal
  // (needs >= 5x maxBet = 5,000), so it wraps around to alice (seat 1).
  // Bob ngũ linh (2+3+4+5+6 = 20 in five cards) and carol 18 both beat
  // dealer alice's 17.
  const opened3 = await blackjack.bet(tableId, bob.user.id, 200);
  assert.equal(opened3.ok, true);
  if (!opened3.ok) return;
  assert.equal(opened3.hand.dealerUserId, alice.user.id);
  assert.equal(opened3.hand.handNumber, 3);
  const hand3Id = opened3.hand.id;
  const bet3 = await blackjack.bet(tableId, carol.user.id, 200);
  assert.equal(bet3.ok, true);
  const dealerCards3 = [card(10, 'diamonds'), card(7, 'spades')];
  const bobCards = [
    card(2, 'clubs'),
    card(3, 'hearts'),
    card(4, 'diamonds'),
    card(5, 'spades'),
    card(6, 'clubs'),
  ]; // ngũ linh, 20
  const carolCards3 = [card(9, 'hearts'), card(9, 'clubs')]; // 18 beats 17
  const dealt3 = await blackjack.deal(tableId, hand3Id, {
    dealerCards: dealerCards3,
    players: [
      { userId: bob.user.id, cards: bobCards, status: 'PLAYING' },
      { userId: carol.user.id, cards: carolCards3, status: 'PLAYING' },
    ],
  });
  assert.equal(dealt3.ok, true);
  const results3 = settleHand(dealerCards3, [
    { userId: bob.user.id, bet: 200, cards: bobCards },
    { userId: carol.user.id, bet: 200, cards: carolCards3 },
  ]);
  assert.deepEqual(
    results3.map((r) => [r.outcome, r.payout]),
    [
      ['five-card', 600],
      ['win', 400],
    ],
  );
  const settled3 = await blackjack.settle(tableId, hand3Id, {
    dealerCards: dealerCards3,
    players: results3.map((r, i) => ({
      userId: r.userId,
      cards: [bobCards, carolCards3][i]!,
      outcome: r.outcome,
      payout: r.payout,
    })),
    dealerNet: -600,
  });
  assert.equal(settled3.ok, true);
  if (!settled3.ok) return;

  // --- History: 3 settled hands, newest first; pagination boundaries.
  const full = await historyPage(alice.token, tableId);
  assert.equal(full.total, 3);
  assert.deepEqual(
    full.hands.map((h) => h.handNumber),
    [3, 2, 1],
  );
  const hand2Entry = full.hands.find((h) => h.handNumber === 2)!;
  assert.equal(hand2Entry.dealerUserId, bob.user.id);
  assert.deepEqual(
    hand2Entry.players.find((p) => p.userId === alice.user.id)?.result,
    'xi-ban',
  );
  assert.equal(hand2Entry.players.find((p) => p.userId === alice.user.id)?.net, 400);
  assert.equal(hand2Entry.players.find((p) => p.userId === carol.user.id)?.result, 'push');
  assert.equal(hand2Entry.players.find((p) => p.userId === carol.user.id)?.net, 0);
  const hand3Entry = full.hands.find((h) => h.handNumber === 3)!;
  assert.equal(
    hand3Entry.players.find((p) => p.userId === bob.user.id)?.result,
    'five-card',
  );
  const pagePastEnd = await historyPage(alice.token, tableId, '?limit=2&offset=99');
  assert.equal(pagePastEnd.hands.length, 0);
  assert.equal(pagePastEnd.total, 3);
  const pageMax = await historyPage(alice.token, tableId, '?limit=100');
  assert.equal(pageMax.hands.length, 3);

  // --- Route validation: bad limits / offsets -> 400.
  for (const bad of ['?limit=101', '?limit=abc', '?limit=1.5', '?offset=-1', '?offset=1.5']) {
    const res = await call(base, alice.token, 'GET', `/api/blackjack/tables/${tableId}/history${bad}`);
    assert.equal(res.status, 400, bad);
  }
  // No token -> 401 on detail + stats too (dev only checked the list).
  const noTokenDetail = await call(
    base,
    null,
    'GET',
    `/api/blackjack/tables/${tableId}/history/${hand1Id}`,
  );
  assert.equal(noTokenDetail.status, 401);
  const noTokenStats = await call(base, null, 'GET', '/api/blackjack/me/stats');
  assert.equal(noTokenStats.status, 401);

  // --- Detail of a settled hand: full replay + action log in order.
  const detailRes = await call(
    base,
    alice.token,
    'GET',
    `/api/blackjack/tables/${tableId}/history/${hand2Id}`,
  );
  assert.equal(detailRes.status, 200);
  const detail = (await detailRes.json()) as HistoryEntry & {
    actions: Array<{ actionType: string; sequence: number }>;
  };
  assert.equal(detail.handNumber, 2);
  assert.equal(detail.dealerValue, 17);
  const sequences = detail.actions.map((a) => a.sequence);
  assert.deepEqual(sequences, [...sequences].sort((a, b) => a - b), 'actions in sequence order');
  assert.equal(detail.actions[0]!.actionType, 'BET');
  assert.equal(detail.actions[detail.actions.length - 1]!.actionType, 'SETTLE');
  assert.ok(detail.actions.some((a) => a.actionType === 'DEAL'));

  // --- Stats after hands 1-3 (table 1 only so far).
  const aliceStats = await statsFor(alice.token, tableId);
  assert.equal(aliceStats.handsPlayed, 1, 'alice bet only in hand 2 (dealt 1 and 3)');
  assert.equal(aliceStats.wins, 1);
  assert.equal(aliceStats.xiBanCount, 1);
  assert.equal(aliceStats.fiveCardCount, 0);
  assert.equal(aliceStats.totalBet, 200);
  assert.equal(aliceStats.totalPayout, 600);
  assert.equal(aliceStats.totalProfit, 400);
  assert.equal(aliceStats.handsDealt, 2, 'alice dealt hands 1 and 3');
  const bobStats = await statsFor(bob.token);
  assert.equal(bobStats.handsPlayed, 2, 'bob bet in hands 1 and 3');
  assert.equal(bobStats.wins, 2);
  assert.equal(bobStats.blackjackCount, 1);
  assert.equal(bobStats.fiveCardCount, 1);
  assert.equal(bobStats.totalProfit, 800);
  assert.equal(bobStats.handsDealt, 1, 'bob dealt hand 2 only');
  const carolStats = await statsFor(carol.token);
  assert.equal(carolStats.handsPlayed, 3);
  assert.equal(carolStats.wins, 1);
  assert.equal(carolStats.losses, 1);
  assert.equal(carolStats.pushes, 1);
  assert.equal(carolStats.totalProfit, 0, '-200 + 0 + 200');
  assert.equal(carolStats.handsDealt, 0, 'carol never dealt (too few chips at hand 3)');

  // --- Second table: bob deals, dave loses; stats must scope per table.
  const created2 = (await postOk(base, admin.token, '/api/blackjack/tables', {
    name: 'QA XB-06 Table 2',
    minBet: 100,
    maxBet: 1000,
  })) as { id: string };
  const table2Id = created2.id;
  await postOk(base, bob.token, `/api/blackjack/tables/${table2Id}/join`, { buyIn: 5000 });
  await postOk(base, dave.token, `/api/blackjack/tables/${table2Id}/join`, { buyIn: 5000 });
  const opened4 = await blackjack.bet(table2Id, dave.user.id, 200);
  assert.equal(opened4.ok, true);
  if (!opened4.ok) return;
  assert.equal(opened4.hand.dealerUserId, bob.user.id, 'bob is seat 1 on table 2, so he deals');
  assert.equal(opened4.hand.handNumber, 1, 'hand numbers are per table');
  const hand4Id = opened4.hand.id;
  const dealerCards4 = [card(10, 'clubs'), card(10, 'hearts')]; // 20
  const daveCards = [card(10, 'spades'), card(8, 'diamonds')]; // 18, loses
  const dealt4 = await blackjack.deal(table2Id, hand4Id, {
    dealerCards: dealerCards4,
    players: [{ userId: dave.user.id, cards: daveCards, status: 'PLAYING' }],
  });
  assert.equal(dealt4.ok, true);
  const results4 = settleHand(dealerCards4, [
    { userId: dave.user.id, bet: 200, cards: daveCards },
  ]);
  assert.deepEqual(
    results4.map((r) => [r.outcome, r.payout]),
    [['lose', 0]],
  );
  const settled4 = await blackjack.settle(table2Id, hand4Id, {
    dealerCards: dealerCards4,
    players: results4.map((r) => ({
      userId: r.userId,
      cards: daveCards,
      outcome: r.outcome,
      payout: r.payout,
    })),
    dealerNet: 200,
  });
  assert.equal(settled4.ok, true);

  // A hand from table 1 requested under table 2 -> 404.
  const crossTable = await call(
    base,
    alice.token,
    'GET',
    `/api/blackjack/tables/${table2Id}/history/${hand1Id}`,
  );
  assert.equal(crossTable.status, 404);

  // Scoped stats: bob dealt on both tables, played only on table 1.
  const bobAll = await statsFor(bob.token);
  assert.equal(bobAll.handsPlayed, 2);
  assert.equal(bobAll.handsDealt, 2);
  assert.equal(bobAll.totalProfit, 800);
  const bobT1 = await statsFor(bob.token, tableId);
  assert.equal(bobT1.handsPlayed, 2);
  assert.equal(bobT1.handsDealt, 1);
  const bobT2 = await statsFor(bob.token, table2Id);
  assert.equal(bobT2.handsPlayed, 0, 'bob only dealt on table 2, never bet there');
  assert.equal(bobT2.handsDealt, 1);
  assert.equal(bobT2.totalProfit, 0);
  const daveAll = await statsFor(dave.token);
  assert.equal(daveAll.handsPlayed, 1);
  assert.equal(daveAll.losses, 1);
  assert.equal(daveAll.totalProfit, -200);
  const daveT1 = await statsFor(dave.token, tableId);
  assert.equal(daveT1.handsPlayed, 0);
  const table2History = await historyPage(alice.token, table2Id);
  assert.equal(table2History.total, 1);
  assert.equal(table2History.hands[0]!.handNumber, 1);

  // --- Chip conservation: 5 x 10,000 = 50,000 after everyone leaves.
  for (const player of [alice, bob, carol]) {
    await postOk(base, player.token, `/api/blackjack/tables/${tableId}/leave`);
  }
  for (const player of [bob, dave]) {
    await postOk(base, player.token, `/api/blackjack/tables/${table2Id}/leave`);
  }
  let total = 0;
  for (const player of [admin, alice, bob, carol, dave]) {
    total += (await users.walletBalance(player.user.id)) ?? -1;
  }
  assert.equal(total, 50000, `chip conservation after leave: got ${total}`);
});
