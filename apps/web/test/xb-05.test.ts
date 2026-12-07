/**
 * XB-05 — unit tests for the blackjack table UI helpers
 * (`apps/web/src/lib/blackjack-table.ts`). Pure functions only: no
 * React, no browser APIs, run with plain `node --test`.
 *
 * The visibility rules matter most: the server only sends the
 * viewer's own cards, the dealer's up card, and everyone else's count
 * + status until the reveal — the UI must render backs for the rest
 * and never invent cards from a count.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BLACKJACK_BETTING_TIMEOUT_MS,
  BLACKJACK_TURN_TIMEOUT_MS,
  blackjackDeadlineRemainingMs,
  blackjackOutcomeLabel,
  blackjackPhaseLabel,
  blackjackSeatName,
  blackjackStatusLabel,
  canBetBlackjack,
  canDealBlackjack,
  clampBlackjackBet,
  dealerSeat,
  hiddenCardCount,
  hiddenDealerCardCount,
  isMyBlackjackTurn,
  myBlackjackPlayer,
  myBlackjackSeat,
  newBettors,
  type BlackjackDealerView,
  type BlackjackHandView,
  type BlackjackTableView,
} from '../src/lib/blackjack-table.ts';

function seat(userId: string, seatNumber: number, chips = 5000, dealer = false) {
  return {
    id: `seat-${seatNumber}`,
    tableId: 'table-1',
    userId,
    seatNumber,
    chipBalance: chips,
    isActive: true,
    dealer,
    user: { id: userId, fullName: `Player ${seatNumber}`, nickname: null, avatarUrl: null, department: null, role: 'PLAYER', createdAt: '2026-12-07T00:00:00.000Z' },
  };
}

function table(seats: ReturnType<typeof seat>[], dealerSeatNumber: number | null = null): BlackjackTableView {
  return {
    id: 'table-1',
    name: 'Friday Table',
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

describe('XB-05 timers', () => {
  it('keeps the 20s betting and turn windows from XB-04', () => {
    assert.equal(BLACKJACK_BETTING_TIMEOUT_MS, 20_000);
    assert.equal(BLACKJACK_TURN_TIMEOUT_MS, 20_000);
  });

  it('counts a deadline down from the server clock offset', () => {
    // Server is 500ms ahead of this client; deadline 10s after server now.
    const now = Date.now();
    assert.equal(blackjackDeadlineRemainingMs(now + 10_500, 500, now), 10_000);
  });

  it('clamps a passed deadline at 0 and treats null as no deadline', () => {
    const now = Date.now();
    assert.equal(blackjackDeadlineRemainingMs(now - 1000, 0, now), 0);
    assert.equal(blackjackDeadlineRemainingMs(null, 0, now), 0);
  });
});

describe('XB-05 labels', () => {
  it('labels every phase and settle outcome', () => {
    assert.equal(blackjackPhaseLabel('BETTING'), 'Betting');
    assert.equal(blackjackPhaseLabel('DEALER_PLAY'), 'Dealer plays');
    assert.equal(blackjackPhaseLabel('SETTLED'), 'Settled');
    assert.equal(blackjackOutcomeLabel('blackjack'), 'Blackjack! Pays 3×');
    assert.equal(blackjackOutcomeLabel('xi-ban'), 'Xì bàn! Pays 3×');
    assert.equal(blackjackOutcomeLabel('five-card'), 'Ngũ linh! Pays 3×');
    assert.equal(blackjackOutcomeLabel('win'), 'Win — pays 2×');
    assert.equal(blackjackOutcomeLabel('push'), 'Push — bet returned');
    assert.equal(blackjackOutcomeLabel('lose'), 'Lose');
    assert.equal(blackjackStatusLabel('BUST'), 'Bust');
    assert.equal(blackjackStatusLabel('FIVE_CARD'), 'Five-card!');
  });

  it('names a seat from its profile, falling back to the seat number', () => {
    assert.equal(blackjackSeatName(seat('bob', 2)), 'Player 2');
    assert.equal(blackjackSeatName({ ...seat('bob', 2), user: null }), 'Seat 2');
    const nicknamed = { ...seat('bob', 2), user: { id: 'bob', fullName: 'Bob', nickname: 'bobby', avatarUrl: null, department: null, role: 'PLAYER', createdAt: '2026-12-07T00:00:00.000Z' } };
    assert.equal(blackjackSeatName(nicknamed), 'Bob (bobby)');
  });
});

describe('XB-05 seating and turn', () => {
  const t = table([seat('alice', 1, 8000, true), seat('bob', 2), seat('carol', 3)], 1);

  it('finds my seat and the dealer seat', () => {
    assert.equal(myBlackjackSeat(t, 'bob')?.seatNumber, 2);
    assert.equal(myBlackjackSeat(t, 'dave'), null);
    assert.equal(myBlackjackSeat(null, 'bob'), null);
    assert.equal(dealerSeat(t)?.userId, 'alice');
    assert.equal(dealerSeat(table([seat('alice', 1)])), null);
  });

  it('finds my player in the hand and knows when it is my turn', () => {
    const h = hand();
    assert.equal(myBlackjackPlayer(h, 'bob')?.bet, 200);
    assert.equal(myBlackjackPlayer(h, 'dave'), null);
    assert.equal(isMyBlackjackTurn(h, 'bob'), true);
    assert.equal(isMyBlackjackTurn(h, 'carol'), false);
    assert.equal(isMyBlackjackTurn(hand({ phase: 'BETTING' }), 'bob'), false);
    assert.equal(isMyBlackjackTurn(hand({ currentPlayerUserId: null }), 'bob'), false);
  });

  it('lets me bet only while betting, not as the dealer or twice — and again after a settle opens the next hand', () => {
    const betting = hand({ phase: 'BETTING', currentPlayerUserId: null });
    assert.equal(canBetBlackjack(t, betting, 'bob'), false); // already bet
    assert.equal(canBetBlackjack(t, betting, 'alice'), false); // dealer cannot bet
    const freshBetting = hand({ phase: 'BETTING', currentPlayerUserId: null, players: [] });
    assert.equal(canBetBlackjack(t, freshBetting, 'bob'), true);
    assert.equal(canBetBlackjack(t, null, 'bob'), true);
    assert.equal(canBetBlackjack(t, hand(), 'bob'), false); // playing
    assert.equal(canBetBlackjack(t, hand(), 'dave'), false); // not seated
    // After a settle, a bet opens the next hand — without this the
    // table deadlocks (found live in XB-05: no bet form, Deal refused
    // with `no_open_hand`).
    assert.equal(canBetBlackjack(t, hand({ phase: 'SETTLED' }), 'bob'), true);
    assert.equal(canBetBlackjack(t, hand({ phase: 'SETTLED' }), 'dave'), false);
  });

  it('offers Deal only to a seated player with a betting hand — never after a settle, when nothing is open', () => {
    assert.equal(canDealBlackjack(t, hand({ phase: 'BETTING' }), 'bob'), true);
    assert.equal(canDealBlackjack(t, hand({ phase: 'SETTLED' }), 'bob'), false);
    assert.equal(canDealBlackjack(t, hand(), 'bob'), false);
    assert.equal(canDealBlackjack(t, null, 'bob'), false);
    assert.equal(canDealBlackjack(t, hand({ phase: 'BETTING' }), 'dave'), false);
  });
});

describe('XB-05 bet slider', () => {
  const t = table([seat('alice', 1), seat('bob', 2)]);

  it('clamps into [minBet, min(maxBet, seat chips)]', () => {
    assert.equal(clampBlackjackBet(50, t, 5000), 100);
    assert.equal(clampBlackjackBet(2000, t, 5000), 1000);
    assert.equal(clampBlackjackBet(500, t, 300), 300);
    assert.equal(clampBlackjackBet(250, t, 5000), 250);
  });

  it('returns 0 when the seat cannot afford the minimum bet', () => {
    assert.equal(clampBlackjackBet(100, t, 50), 0);
    assert.equal(clampBlackjackBet(Number.NaN, t, 5000), 100);
  });
});

describe('XB-05 activity feed', () => {
  it('announces only the bettors who joined since the last snapshot', () => {
    const betting = hand({ phase: 'BETTING', currentPlayerUserId: null });
    // No previous hand: both bettors so far are new.
    assert.deepEqual(
      newBettors(null, betting).map((p) => p.userId),
      ['bob', 'carol'],
    );
    // Bob already announced: only carol is new.
    const prev = hand({ phase: 'BETTING', currentPlayerUserId: null, players: [betting.players[0]!] });
    assert.deepEqual(
      newBettors(prev, betting).map((p) => p.userId),
      ['carol'],
    );
    // After the deal, no betting announcements.
    assert.deepEqual(newBettors(betting, hand()), []);
    assert.deepEqual(newBettors(betting, null), []);
  });
});

describe('XB-05 hidden cards', () => {
  it('renders backs for every card the snapshot does not carry', () => {
    // Carol stood: the server sends her count (2) but no cards.
    const carol = hand().players[1]!;
    assert.equal(hiddenCardCount(carol), 2);
    // Bob is the viewer: both his cards are in the snapshot.
    const bob = hand().players[0]!;
    assert.equal(hiddenCardCount(bob), 0);
  });

  it('shows the dealer up card plus one back before the reveal', () => {
    const h = hand();
    assert.equal(hiddenDealerCardCount(h.dealer), 1);
    // After the reveal the full dealer hand is in the snapshot.
    const revealed: BlackjackDealerView = { userId: 'alice', cardCount: 2, upCard: null, value: 18, cards: [{ rank: 10, suit: 'hearts' }, { rank: 8, suit: 'diamonds' }] };
    assert.equal(hiddenDealerCardCount(revealed), 0);
  });
});
