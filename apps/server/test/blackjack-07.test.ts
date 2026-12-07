import assert from 'node:assert/strict';
import test from 'node:test';
import type { Card } from '@company-poker-club/poker-engine';
import { InMemoryAuditLogStore } from '../src/audit.ts';
import { parseAllowedEmails } from '../src/auth.ts';
import {
  applyBlackjackPointsDelta,
  betterBlackjackBestHand,
  InMemoryBlackjackTableStore,
  zeroBlackjackPoints,
} from '../src/blackjack.ts';
import { settleHand } from '../src/blackjack-engine.ts';
import { createAppServer } from '../src/server.ts';
import { InMemoryUserStore, type WalletStore } from '../src/users.ts';

// XB-07 acceptance (separate blackjack leaderboard):
// - `UserBlackjackPoints` rows accumulate from settled hands only
//   (hands, wins/losses/pushes, profit, specials, hands dealt,
//   best hand) — never mixed with poker `UserPoints`;
// - re-settling a hand adds nothing twice; an open hand adds nothing;
// - GET /api/blackjack/leaderboard ranks by total profit desc, then
//   total wins desc, with display names; GET /api/blackjack/me/points
//   returns the caller's row (zeros before their first settled hand);
// - both routes need a token (401 without one);
// - `npm test` passes.

const SECRET = 'xb-07-test-secret';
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
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  if (typeof address !== 'object' || !address) throw new Error('server did not bind');
  const base = `http://127.0.0.1:${address.port}`;
  await users.create({ email: 'admin@company.com', fullName: 'Admin', role: 'ADMIN' });
  return { server, users, blackjack, base };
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

const card = (rank: number, suit: Card['suit']): Card => ({ rank: rank as Card['rank'], suit });

interface PointsRow {
  userId: string;
  totalHands: number;
  totalWins: number;
  totalLosses: number;
  totalPushes: number;
  totalProfit: number;
  totalBet: number;
  totalPayout: number;
  blackjackCount: number;
  xiBanCount: number;
  fiveCardCount: number;
  handsDealt: number;
  bestHand: string | null;
}

interface LeaderboardEntry extends PointsRow {
  rank: number;
  displayName: string;
  avatarUrl: string | null;
  department: string | null;
}

test('XB-07: points accumulate from settled hands only; leaderboard ranks by profit then wins', async (t) => {
  const { server, blackjack, base } = await startTestServer();
  t.after(() => server.close());
  const admin = await loginOk(base, 'admin@company.com');
  const alice = await loginOk(base, 'alice@company.com');
  const bob = await loginOk(base, 'bob@company.com');
  const carol = await loginOk(base, 'carol@company.com');
  const dave = await loginOk(base, 'dave@company.com');

  // No settled hand yet: empty board, zero row for the caller.
  const emptyBoard = await fetch(`${base}/api/blackjack/leaderboard`, {
    headers: { authorization: `Bearer ${alice.token}` },
  });
  assert.equal(emptyBoard.status, 200);
  assert.deepEqual((await emptyBoard.json()) as { entries: unknown[] }, {
    department: null,
    departments: [],
    entries: [],
  });
  const davePoints = await fetch(`${base}/api/blackjack/me/points`, {
    headers: { authorization: `Bearer ${dave.token}` },
  });
  assert.equal(davePoints.status, 200);
  assert.deepEqual(await davePoints.json(), zeroBlackjackPoints(dave.user.id));
  const noToken = await fetch(`${base}/api/blackjack/leaderboard`);
  assert.equal(noToken.status, 401);
  const noTokenMe = await fetch(`${base}/api/blackjack/me/points`);
  assert.equal(noTokenMe.status, 401);

  const table = await blackjack.createTable({
    name: 'XB-07 Table',
    minBet: 100,
    maxBet: 1000,
    maxPlayers: 6,
    createdById: admin.user.id,
  });
  for (const player of [alice, bob, carol, dave]) {
    const joined = await blackjack.join(table.id, player.user.id, 10000);
    assert.equal(joined.ok, true);
  }

  // --- Hand 1: dealer alice; bob blackjack (+400), carol loses (−200).
  const opened1 = await blackjack.bet(table.id, bob.user.id, 200);
  assert.equal(opened1.ok, true);
  if (!opened1.ok) return;
  assert.equal(opened1.hand.dealerUserId, alice.user.id);
  const bet1b = await blackjack.bet(table.id, carol.user.id, 200);
  assert.equal(bet1b.ok, true);
  const dealerCards1 = [card(10, 'hearts'), card(7, 'clubs')];
  const bobCards = [card(14, 'spades'), card(13, 'hearts')];
  const carolCards1 = [card(10, 'clubs'), card(6, 'diamonds')];
  const dealt1 = await blackjack.deal(table.id, opened1.hand.id, {
    dealerCards: dealerCards1,
    players: [
      { userId: bob.user.id, cards: bobCards, status: 'BLACKJACK' },
      { userId: carol.user.id, cards: carolCards1, status: 'PLAYING' },
    ],
  });
  assert.equal(dealt1.ok, true);
  const results1 = settleHand(dealerCards1, [
    { userId: bob.user.id, bet: 200, cards: bobCards },
    { userId: carol.user.id, bet: 200, cards: carolCards1 },
  ]);
  assert.deepEqual(
    results1.map((r) => [r.outcome, r.payout]),
    [
      ['blackjack', 600],
      ['lose', 0],
    ],
  );
  const settled1 = await blackjack.settle(table.id, opened1.hand.id, {
    dealerCards: dealerCards1,
    players: results1.map((r, i) => ({
      userId: r.userId,
      cards: [bobCards, carolCards1][i]!,
      outcome: r.outcome,
      payout: r.payout,
    })),
    dealerNet: 400 - 600,
  });
  assert.equal(settled1.ok, true);
  if (!settled1.ok) return;
  assert.equal(settled1.alreadySettled, false);

  // --- Hand 2: dealer rotates to bob; alice 20 and carol 18 beat 17.
  const opened2 = await blackjack.bet(table.id, alice.user.id, 200);
  assert.equal(opened2.ok, true);
  if (!opened2.ok) return;
  assert.equal(opened2.hand.dealerUserId, bob.user.id);
  const bet2b = await blackjack.bet(table.id, carol.user.id, 200);
  assert.equal(bet2b.ok, true);
  const dealerCards2 = [card(10, 'hearts'), card(7, 'clubs')];
  const aliceCards = [card(10, 'clubs'), card(10, 'diamonds')];
  const carolCards2 = [card(9, 'spades'), card(9, 'hearts')];
  const dealt2 = await blackjack.deal(table.id, opened2.hand.id, {
    dealerCards: dealerCards2,
    players: [
      { userId: alice.user.id, cards: aliceCards, status: 'PLAYING' },
      { userId: carol.user.id, cards: carolCards2, status: 'PLAYING' },
    ],
  });
  assert.equal(dealt2.ok, true);
  const results2 = settleHand(dealerCards2, [
    { userId: alice.user.id, bet: 200, cards: aliceCards },
    { userId: carol.user.id, bet: 200, cards: carolCards2 },
  ]);
  assert.deepEqual(
    results2.map((r) => [r.outcome, r.payout]),
    [
      ['win', 400],
      ['win', 400],
    ],
  );
  const settled2 = await blackjack.settle(table.id, opened2.hand.id, {
    dealerCards: dealerCards2,
    players: results2.map((r, i) => ({
      userId: r.userId,
      cards: [aliceCards, carolCards2][i]!,
      outcome: r.outcome,
      payout: r.payout,
    })),
    dealerNet: 400 - 800,
  });
  assert.equal(settled2.ok, true);
  if (!settled2.ok) return;

  // --- Re-settling hand 2 adds nothing twice.
  const settledAgain = await blackjack.settle(table.id, opened2.hand.id, {
    dealerCards: dealerCards2,
    players: results2.map((r, i) => ({
      userId: r.userId,
      cards: [aliceCards, carolCards2][i]!,
      outcome: r.outcome,
      payout: r.payout,
    })),
    dealerNet: 400 - 800,
  });
  assert.equal(settledAgain.ok, true);
  if (!settledAgain.ok) return;
  assert.equal(settledAgain.alreadySettled, true);

  // --- Hand 3 opens (dealer carol) but never settles: it counts for nobody.
  const opened3 = await blackjack.bet(table.id, alice.user.id, 100);
  assert.equal(opened3.ok, true);
  if (!opened3.ok) return;
  assert.equal(opened3.hand.dealerUserId, carol.user.id);

  // --- Points rows, straight from the store.
  const bobRow = (await blackjack.getUserBlackjackPoints(bob.user.id)) as PointsRow;
  assert.deepEqual(bobRow, {
    userId: bob.user.id,
    totalHands: 1,
    totalWins: 1,
    totalLosses: 0,
    totalPushes: 0,
    totalProfit: 400,
    totalBet: 200,
    totalPayout: 600,
    blackjackCount: 1,
    xiBanCount: 0,
    fiveCardCount: 0,
    handsDealt: 1,
    bestHand: 'blackjack',
  });
  const carolRow = (await blackjack.getUserBlackjackPoints(carol.user.id)) as PointsRow;
  assert.deepEqual(carolRow, {
    userId: carol.user.id,
    totalHands: 2,
    totalWins: 1,
    totalLosses: 1,
    totalPushes: 0,
    totalProfit: 0,
    totalBet: 400,
    totalPayout: 400,
    blackjackCount: 0,
    xiBanCount: 0,
    fiveCardCount: 0,
    handsDealt: 0,
    bestHand: 'win',
  });
  const aliceRow = (await blackjack.getUserBlackjackPoints(alice.user.id)) as PointsRow;
  assert.deepEqual(aliceRow, {
    userId: alice.user.id,
    totalHands: 1,
    totalWins: 1,
    totalLosses: 0,
    totalPushes: 0,
    totalProfit: 200,
    totalBet: 200,
    totalPayout: 400,
    blackjackCount: 0,
    xiBanCount: 0,
    fiveCardCount: 0,
    handsDealt: 1,
    bestHand: 'win',
  });
  // Dave never played a settled hand: no row at all.
  assert.equal(await blackjack.getUserBlackjackPoints(dave.user.id), null);

  // --- Leaderboard over HTTP: profit desc (bob +400, alice +200,
  // carol 0), then wins desc. The open hand 3 changed nothing.
  const boardRes = await fetch(`${base}/api/blackjack/leaderboard`, {
    headers: { authorization: `Bearer ${alice.token}` },
  });
  assert.equal(boardRes.status, 200);
  const board = (await boardRes.json()) as { entries: LeaderboardEntry[] };
  assert.deepEqual(
    board.entries.map((entry) => [entry.rank, entry.displayName, entry.totalProfit, entry.totalWins]),
    [
      [1, 'Bob', 400, 1],
      [2, 'Alice', 200, 1],
      [3, 'Carol', 0, 1],
    ],
  );
  assert.equal(board.entries[0]!.bestHand, 'blackjack');
  assert.equal(board.entries[0]!.handsDealt, 1);
  assert.equal(board.entries[2]!.totalHands, 2);

  // --- Own row over HTTP matches the store row.
  const bobMe = await fetch(`${base}/api/blackjack/me/points`, {
    headers: { authorization: `Bearer ${bob.token}` },
  });
  assert.equal(bobMe.status, 200);
  assert.deepEqual(await bobMe.json(), bobRow);
});

test('XB-07: best hand only moves up the ranking', () => {
  assert.equal(betterBlackjackBestHand(null, 'win'), 'win');
  assert.equal(betterBlackjackBestHand('win', 'blackjack'), 'blackjack');
  assert.equal(betterBlackjackBestHand('blackjack', 'win'), 'blackjack');
  assert.equal(betterBlackjackBestHand('five-card', 'xi-ban'), 'xi-ban');
  assert.equal(betterBlackjackBestHand('xi-ban', null), 'xi-ban');

  const afterWin = applyBlackjackPointsDelta(zeroBlackjackPoints('u1'), {
    outcome: 'win',
    bet: 100,
    payout: 200,
  });
  assert.equal(afterWin.bestHand, 'win');
  assert.equal(afterWin.totalProfit, 100);
  const afterBlackjack = applyBlackjackPointsDelta(afterWin, {
    outcome: 'blackjack',
    bet: 100,
    payout: 300,
  });
  assert.equal(afterBlackjack.bestHand, 'blackjack');
  assert.equal(afterBlackjack.totalHands, 2);
  const afterPush = applyBlackjackPointsDelta(afterBlackjack, {
    outcome: 'push',
    bet: 100,
    payout: 100,
  });
  assert.equal(afterPush.bestHand, 'blackjack');
  assert.equal(afterPush.totalPushes, 1);
  assert.equal(afterPush.totalProfit, 300);
});
