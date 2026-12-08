// QA XB-07 — independent edge checks (issue #92), kept as regression.
// Beyond the dev tests in blackjack-07.test.ts:
// - `blackjackLeaderboard` tie-breaks: equal profit ranks by wins desc,
//   then by userId asc; rows whose user has no profile are skipped;
// - `applyBlackjackPointsDelta` for lose / xi-ban / five-card, and a
//   later plain win never downgrades a better best hand;
// - a dealer who never bets gets a row with totalHands 0 / handsDealt 1
//   and still appears on the board (profit 0);
// - `?department=` filters case-insensitively and `departments` lists
//   the sorted departments present; an unknown department is empty.

import assert from 'node:assert/strict';
import test from 'node:test';
import type { Card } from '@company-poker-club/poker-engine';
import { InMemoryAuditLogStore } from '../src/audit.ts';
import { parseAllowedEmails } from '../src/auth.ts';
import {
  applyBlackjackPointsDelta,
  InMemoryBlackjackTableStore,
  zeroBlackjackPoints,
} from '../src/blackjack.ts';
import { settleHand } from '../src/blackjack-engine.ts';
import {
  blackjackLeaderboard,
  type LeaderboardProfile,
} from '../src/results.ts';
import { createAppServer } from '../src/server.ts';
import { InMemoryUserStore, type WalletStore } from '../src/users.ts';

const SECRET = 'qa-xb07-test-secret';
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

function profile(userId: string, fullName: string): LeaderboardProfile {
  return { userId, fullName, nickname: null, avatarUrl: null, department: null };
}

test('QA XB-07: leaderboard tie-breaks (profit, then wins, then userId) and skips rows without a profile', () => {
  const rows = [
    { ...zeroBlackjackPoints('u-b'), totalHands: 2, totalWins: 1, totalProfit: 100 },
    { ...zeroBlackjackPoints('u-a'), totalHands: 2, totalWins: 2, totalProfit: 100 },
    { ...zeroBlackjackPoints('u-c'), totalHands: 1, totalWins: 0, totalProfit: 100 },
    { ...zeroBlackjackPoints('u-ghost'), totalHands: 5, totalWins: 5, totalProfit: 999 },
    { ...zeroBlackjackPoints('u-d'), totalHands: 1, totalLosses: 1, totalProfit: -50 },
  ];
  const profiles = new Map<string, LeaderboardProfile>([
    ['u-a', profile('u-a', 'Ann')],
    ['u-b', profile('u-b', 'Ben')],
    ['u-c', profile('u-c', 'Cat')],
    ['u-d', profile('u-d', 'Dan')],
  ]);
  const entries = blackjackLeaderboard(rows, profiles);
  // Ghost row (no profile) is skipped even though it has the top profit.
  assert.deepEqual(
    entries.map((e) => [e.rank, e.userId, e.totalProfit, e.totalWins]),
    [
      [1, 'u-a', 100, 2],
      [2, 'u-b', 100, 1],
      [3, 'u-c', 100, 0],
      [4, 'u-d', -50, 0],
    ],
  );
  assert.deepEqual(blackjackLeaderboard([], profiles), []);
});

test('QA XB-07: points deltas for lose / xi-ban / five-card; best hand never downgrades', () => {
  const lost = applyBlackjackPointsDelta(zeroBlackjackPoints('u1'), {
    outcome: 'lose',
    bet: 200,
    payout: 0,
  });
  assert.equal(lost.totalLosses, 1);
  assert.equal(lost.totalWins, 0);
  assert.equal(lost.totalProfit, -200);
  assert.equal(lost.totalBet, 200);
  assert.equal(lost.totalPayout, 0);
  assert.equal(lost.bestHand, null);

  const xiBan = applyBlackjackPointsDelta(lost, {
    outcome: 'xi-ban',
    bet: 100,
    payout: 300,
  });
  assert.equal(xiBan.xiBanCount, 1);
  assert.equal(xiBan.totalProfit, 0);
  assert.equal(xiBan.bestHand, 'xi-ban');

  const fiveCard = applyBlackjackPointsDelta(xiBan, {
    outcome: 'five-card',
    bet: 100,
    payout: 300,
  });
  assert.equal(fiveCard.fiveCardCount, 1);
  assert.equal(fiveCard.totalProfit, 200);
  // A plain win after xi-ban must not downgrade the best hand.
  const afterWin = applyBlackjackPointsDelta(fiveCard, {
    outcome: 'win',
    bet: 100,
    payout: 200,
  });
  assert.equal(afterWin.bestHand, 'xi-ban');
  assert.equal(afterWin.totalHands, 4);
  assert.equal(afterWin.totalWins, 3);
});

test('QA XB-07: dealer-only row appears on the board; ?department= filters case-insensitively', async (t) => {
  const { server, users, blackjack, base } = await startTestServer();
  t.after(() => server.close());
  const admin = await loginOk(base, 'admin@company.com');
  const alice = await loginOk(base, 'alice@company.com');
  const bob = await loginOk(base, 'bob@company.com');

  await users.updateProfile(alice.user.id, { department: 'Engineering' });
  await users.updateProfile(bob.user.id, { department: 'Sales' });

  const table = await blackjack.createTable({
    name: 'QA XB-07 Table',
    minBet: 100,
    maxBet: 1000,
    maxPlayers: 6,
    createdById: admin.user.id,
  });
  // Alice joins first, so she deals hand 1 — and she never bets.
  for (const player of [alice, bob]) {
    assert.equal((await blackjack.join(table.id, player.user.id, 10000)).ok, true);
  }
  const opened = await blackjack.bet(table.id, bob.user.id, 200);
  assert.equal(opened.ok, true);
  if (!opened.ok) return;
  assert.equal(opened.hand.dealerUserId, alice.user.id);
  const dealerCards = [card(10, 'hearts'), card(7, 'clubs')];
  const bobCards = [card(10, 'clubs'), card(6, 'diamonds')];
  assert.equal(
    (
      await blackjack.deal(table.id, opened.hand.id, {
        dealerCards,
        players: [{ userId: bob.user.id, cards: bobCards, status: 'PLAYING' }],
      })
    ).ok,
    true,
  );
  const results = settleHand(dealerCards, [{ userId: bob.user.id, bet: 200, cards: bobCards }]);
  assert.deepEqual(
    results.map((r) => [r.outcome, r.payout]),
    [['lose', 0]],
  );
  const settled = await blackjack.settle(table.id, opened.hand.id, {
    dealerCards,
    players: results.map((r) => ({
      userId: r.userId,
      cards: bobCards,
      outcome: r.outcome,
      payout: r.payout,
    })),
    dealerNet: 200,
  });
  assert.equal(settled.ok, true);

  // Dealer-only row: no hands played, one dealt, profit untouched.
  const aliceRow = await blackjack.getUserBlackjackPoints(alice.user.id);
  assert.deepEqual(aliceRow, {
    ...zeroBlackjackPoints(alice.user.id),
    handsDealt: 1,
  });
  const bobRow = await blackjack.getUserBlackjackPoints(bob.user.id);
  assert.equal(bobRow?.totalProfit, -200);
  assert.equal(bobRow?.totalLosses, 1);

  // Board over HTTP: Alice (profit 0) ranks above Bob (profit -200).
  const boardRes = await fetch(`${base}/api/blackjack/leaderboard`, {
    headers: { authorization: `Bearer ${alice.token}` },
  });
  assert.equal(boardRes.status, 200);
  const board = (await boardRes.json()) as {
    department: string | null;
    departments: string[];
    entries: { userId: string; displayName: string; department: string | null; totalHands: number; handsDealt: number; totalProfit: number }[];
  };
  assert.deepEqual(board.departments, ['Engineering', 'Sales']);
  assert.deepEqual(
    board.entries.map((e) => [e.displayName, e.totalHands, e.handsDealt, e.totalProfit]),
    [
      ['Alice', 0, 1, 0],
      ['Bob', 1, 0, -200],
    ],
  );

  // Department filter is case-insensitive and keeps the departments list.
  const engRes = await fetch(`${base}/api/blackjack/leaderboard?department=engineering`, {
    headers: { authorization: `Bearer ${alice.token}` },
  });
  assert.equal(engRes.status, 200);
  const eng = (await engRes.json()) as typeof board;
  assert.equal(eng.department, 'engineering');
  assert.deepEqual(
    eng.entries.map((e) => e.displayName),
    ['Alice'],
  );
  const salesRes = await fetch(`${base}/api/blackjack/leaderboard?department=SALES`, {
    headers: { authorization: `Bearer ${bob.token}` },
  });
  assert.deepEqual(
    (await salesRes.json() as typeof board).entries.map((e) => e.displayName),
    ['Bob'],
  );
  const noneRes = await fetch(`${base}/api/blackjack/leaderboard?department=Legal`, {
    headers: { authorization: `Bearer ${alice.token}` },
  });
  assert.deepEqual(((await noneRes.json()) as typeof board).entries, []);
});
