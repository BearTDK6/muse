/**
 * QA XB-05 — independent edge checks for the blackjack table UI
 * helpers (`apps/web/src/lib/blackjack-table.ts`), written against
 * the dev commit `a81fc35` without re-reading the dev tests.
 *
 * Focus: edges the dev suite does not cover — clock offsets the
 * other way, bet clamping extremes, corrupt snapshot shapes, the
 * DEALER_PLAY phase, and the activity feed across two hands.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  blackjackDeadlineRemainingMs,
  blackjackOutcomeLabel,
  blackjackPhaseLabel,
  canBetBlackjack,
  canDealBlackjack,
  clampBlackjackBet,
  dealerSeat,
  hiddenCardCount,
  hiddenDealerCardCount,
  isMyBlackjackTurn,
  mergePublicHand,
  myBlackjackSeat,
  newBettors,
  type BlackjackDealerView,
  type BlackjackHandView,
  type BlackjackSnapshot,
  type BlackjackTableView,
} from '../src/lib/blackjack-table.ts';

function seat(userId: string, seatNumber: number, chips = 5000) {
  return {
    id: `seat-${seatNumber}`,
    tableId: 'table-1',
    userId,
    seatNumber,
    chipBalance: chips,
    isActive: true,
    dealer: seatNumber === 1,
    user: { id: userId, fullName: `Player ${seatNumber}`, nickname: null, avatarUrl: null, department: null, role: 'PLAYER', createdAt: '2026-12-07T00:00:00.000Z' },
  };
}

function table(seats: ReturnType<typeof seat>[], dealerSeatNumber: number | null = 1): BlackjackTableView {
  return {
    id: 'table-1',
    name: 'QA Table',
    status: 'OPEN',
    minBet: 100,
    maxBet: 1000,
    maxPlayers: 6,
    currentDealerSeatNumber: dealerSeatNumber,
    currentHandId: null,
    createdById: 'alice',
    seats,
    createdAt: '2026-12-07T00:00:00.000Z',
  };
}

function hand(overrides: Partial<BlackjackHandView> = {}): BlackjackHandView {
  return {
    tableId: 'table-1',
    handId: 'hand-1',
    handNumber: 1,
    dealerUserId: 'alice',
    phase: 'PLAYING',
    dealer: { userId: 'alice', cardCount: 2, upCard: { rank: 10, suit: 'hearts' }, value: 10 },
    players: [
      { userId: 'bob', bet: 200, cardCount: 2, status: 'PLAYING', value: 18, result: null, payout: null, cards: [{ rank: 10, suit: 'spades' }, { rank: 8, suit: 'clubs' }] },
      { userId: 'carol', bet: 100, cardCount: 2, status: 'STAND', value: 17, result: null, payout: null },
    ],
    currentPlayerUserId: 'bob',
    bettingDeadlineMs: null,
    turnDeadlineMs: null,
    results: null,
    settledAt: null,
    ...overrides,
  };
}

describe('QA XB-05 deadlines', () => {
  it('a server clock behind the client leaves more time, never less', () => {
    // Server 2s behind: deadline 10s after server now = 12s from client now.
    const now = Date.now();
    assert.equal(blackjackDeadlineRemainingMs(now + 10_000, -2_000, now), 12_000);
  });

  it('a huge positive offset still clamps at 0 instead of going negative', () => {
    const now = Date.now();
    assert.equal(blackjackDeadlineRemainingMs(now + 5_000, 60_000, now), 0);
  });

  it('exactly at the deadline is 0', () => {
    const now = Date.now();
    assert.equal(blackjackDeadlineRemainingMs(now, 0, now), 0);
  });
});

describe('QA XB-05 bet clamping extremes', () => {
  const t = table([seat('alice', 1), seat('bob', 2)]);

  it('Infinity and negative bets fall back to the minimum', () => {
    assert.equal(clampBlackjackBet(Number.POSITIVE_INFINITY, t, 5000), 100);
    assert.equal(clampBlackjackBet(-50, t, 5000), 100);
  });

  it('fractional bets are floored, not rounded up', () => {
    assert.equal(clampBlackjackBet(250.9, t, 5000), 250);
  });

  it('a seat holding exactly the minimum can still bet the minimum', () => {
    assert.equal(clampBlackjackBet(100, t, 100), 100);
  });

  it('an empty seat cannot bet at all', () => {
    assert.equal(clampBlackjackBet(100, t, 0), 0);
  });
});

describe('QA XB-05 hidden cards on corrupt snapshots', () => {
  it('never reports a negative number of hidden cards', () => {
    // Snapshot carries more cards than the count claims (server bug or
    // stale merge): the UI must render 0 backs, not -1.
    const over = hand().players[0]!;
    const corrupt = { ...over, cardCount: 1 };
    assert.equal(hiddenCardCount(corrupt), 0);
  });

  it('dealer with no up card and no cards hides the whole hand', () => {
    const dealer: BlackjackDealerView = { userId: 'alice', cardCount: 2, upCard: null, value: null };
    assert.equal(hiddenDealerCardCount(dealer), 2);
  });

  it('dealer cards plus an up card are not double-counted', () => {
    const dealer: BlackjackDealerView = {
      userId: 'alice',
      cardCount: 2,
      upCard: { rank: 10, suit: 'hearts' },
      value: 18,
      cards: [{ rank: 10, suit: 'hearts' }, { rank: 8, suit: 'diamonds' }],
    };
    assert.equal(hiddenDealerCardCount(dealer), 0);
  });
});

describe('QA XB-05 phases the dev suite did not exercise', () => {
  const t = table([seat('alice', 1), seat('bob', 2), seat('carol', 3)]);

  it('no betting and no dealing while the dealer plays', () => {
    const dealerPlay = hand({ phase: 'DEALER_PLAY', currentPlayerUserId: null });
    assert.equal(canBetBlackjack(t, dealerPlay, 'bob'), false);
    assert.equal(canDealBlackjack(t, dealerPlay, 'bob'), false);
    assert.equal(isMyBlackjackTurn(dealerPlay, 'bob'), false);
  });

  it('standing is not my turn even when the pointer still names me', () => {
    const stood = hand({ currentPlayerUserId: 'carol' });
    assert.equal(isMyBlackjackTurn(stood, 'carol'), false);
  });

  it('a null viewer id finds no seat and no turn', () => {
    assert.equal(myBlackjackSeat(t, null), null);
    assert.equal(isMyBlackjackTurn(hand(), null), false);
  });

  it('a dealer seat number with no matching seat is not a dealer', () => {
    assert.equal(dealerSeat(table([seat('bob', 2)], 99)), null);
  });

  it('unknown labels fall back to the raw value instead of crashing', () => {
    assert.equal(blackjackPhaseLabel('NOPE' as never), 'NOPE');
    assert.equal(blackjackOutcomeLabel('NOPE' as never), 'NOPE');
  });
});

describe('QA XB-05 mergePublicHand keeps private values', () => {
  // The dealer's private snapshot: full hand 4♥ 6♠, value 10.
  function snapshot(): BlackjackSnapshot {
    return {
      table: table([seat('alice', 1), seat('bob', 2), seat('carol', 3)]),
      hand: hand({
        dealer: { userId: 'alice', cardCount: 2, upCard: { rank: 4, suit: 'hearts' }, value: 10, cards: [{ rank: 4, suit: 'hearts' }, { rank: 6, suit: 'spades' }] },
      }),
      serverTime: '2026-12-08T00:00:00.000Z',
    };
  }

  it('the dealer keeps their full total when a public event carries only the up-card value', () => {
    // Live: dealer saw 4♥ 6♠ with total "4" after an action_updated
    // broadcast overwrote the private value 10 with the public 4.
    const prev = snapshot();
    const pub = hand({
      dealer: { userId: 'alice', cardCount: 2, upCard: { rank: 4, suit: 'hearts' }, value: 4 },
    });
    const merged = mergePublicHand(prev, pub);
    assert.equal(merged.dealer.value, 10);
    assert.deepEqual(merged.dealer.cards, [{ rank: 4, suit: 'hearts' }, { rank: 6, suit: 'spades' }]);
  });

  it('a non-dealer viewer keeps the up-card total from the public view', () => {
    const prev = snapshot();
    prev.hand!.dealer = { userId: 'alice', cardCount: 2, upCard: { rank: 4, suit: 'hearts' }, value: 4 };
    const pub = hand({
      dealer: { userId: 'alice', cardCount: 2, upCard: { rank: 4, suit: 'hearts' }, value: 4 },
    });
    assert.equal(mergePublicHand(prev, pub).dealer.value, 4);
  });

  it('after the reveal the public view carries full cards and its value is taken', () => {
    const prev = snapshot();
    const pub = hand({
      phase: 'SETTLED',
      dealer: { userId: 'alice', cardCount: 2, upCard: null, value: 18, cards: [{ rank: 10, suit: 'hearts' }, { rank: 8, suit: 'diamonds' }] },
    });
    const merged = mergePublicHand(prev, pub);
    assert.equal(merged.dealer.value, 18);
    assert.equal(merged.dealer.cards?.length, 2);
  });

  it('a player keeps their own displayed total across a public event', () => {
    const prev = snapshot();
    const pub = hand({
      players: [
        { userId: 'bob', bet: 200, cardCount: 2, status: 'PLAYING', value: null, result: null, payout: null },
        { userId: 'carol', bet: 100, cardCount: 2, status: 'STAND', value: null, result: null, payout: null },
      ],
    });
    const merged = mergePublicHand(prev, pub);
    assert.equal(merged.players[0]!.value, 18);
    assert.equal(merged.players[0]!.cards?.length, 2);
    assert.equal(merged.players[1]!.value, 17);
  });

  it('a new hand strips cards until the private snapshot arrives', () => {
    const prev = snapshot();
    const pub = hand({ handId: 'hand-2', handNumber: 2 });
    const merged = mergePublicHand(prev, pub);
    assert.equal(merged.players[0]!.cards, undefined);
    assert.equal(merged.handNumber, 2);
  });
});

describe('QA XB-05 feed across two hands', () => {
  it('bettors of a NEW hand are announced even if they played the last hand', () => {
    // Hand 1 settled with bob + carol. Hand 2 opens and bob bets
    // first: the feed must announce him — comparing player ids only
    // would silently swallow the announcement.
    const prev = hand({ phase: 'SETTLED', results: [] });
    const next = hand({
      handId: 'hand-2',
      handNumber: 2,
      phase: 'BETTING',
      currentPlayerUserId: null,
      players: [{ userId: 'bob', bet: 100, cardCount: 0, status: 'BETTING', value: null, result: null, payout: null }],
    });
    assert.deepEqual(
      newBettors(prev, next).map((p) => p.userId),
      ['bob'],
    );
  });

  it('same hand id still diffs by player, so no duplicate announcements', () => {
    const prev = hand({ phase: 'BETTING', currentPlayerUserId: null });
    const next = hand({
      phase: 'BETTING',
      currentPlayerUserId: null,
      players: [
        ...prev.players,
        { userId: 'dave', bet: 100, cardCount: 0, status: 'BETTING', value: null, result: null, payout: null },
      ],
    });
    assert.deepEqual(
      newBettors(prev, next).map((p) => p.userId),
      ['dave'],
    );
  });
});
