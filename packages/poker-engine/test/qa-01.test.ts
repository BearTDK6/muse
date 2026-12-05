/**
 * QA-01 — Game-engine test pack (PRD §13.2).
 *
 * PRD §13.2 lists 11 areas. This file closes the gaps the earlier
 * engine tasks left; the rest is covered by the suites named below
 * (all of them run under the same `npm test`).
 *
 *   1. Card order ............ this file (rank chain) + cards.test.ts
 *   2. 5-card hand rankings .. this file (full ladder + tiebreakers)
 *                              + evaluator.test.ts
 *   3. Best hand from 7 ...... this file + evaluator.test.ts
 *   4. Side pots ............. pots.test.ts (18 tests)
 *   5. Split pot ............. pots.test.ts + hand.test.ts + this file
 *   6. Dealer position ....... this file (rotation + wrap)
 *   7. Blind rotation ........ this file (SB/BB follow the button)
 *                              + blinds-points.test.ts (clock)
 *   8. Betting rounds ........ betting.test.ts (24 tests)
 *   9. All-in ................ betting.test.ts + pots.test.ts
 *                              + hand.test.ts
 *  10. Showdown .............. this file (kicker decides, board split)
 *                              + hand.test.ts
 *  11. Elimination ........... this file (two bust in one hand)
 *                              + hand.test.ts + timer.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Card, Rank, Suit } from '../src/cards.ts';
import { cardEquals, createDeck } from '../src/cards.ts';
import {
  bestHandFrom7,
  compareHands,
  evaluate5,
  type EvaluatedHand,
} from '../src/evaluator.ts';
import {
  applyHandAction,
  completeHand,
  createHand,
  dealHand,
  HandError,
  publicHandView,
  startNextHand,
  type HandState,
} from '../src/hand.ts';

const SB = 50;
const BB = 100;

function C(rank: Rank, suit: Suit): Card {
  return { rank, suit };
}

/** Build a 52-card deck that deals the given cards first, in order. */
function rigDeck(dealOrder: Card[]): Card[] {
  const rest = createDeck().filter((c) => !dealOrder.some((d) => cardEquals(d, c)));
  assert.equal(rest.length + dealOrder.length, 52);
  return [...rest, ...[...dealOrder].reverse()];
}

/* ------------------------------------------------------------------ */
/* 1. Card order (PRD §13.2: "Kiểm tra thứ tự bài")                   */
/* ------------------------------------------------------------------ */

test('card order: straights run 5-high (wheel) up to ace-high, in order', () => {
  // Straight with high card h: ranks h, h-1, h-2, h-3, h-4; the wheel
  // (h = 5) is A-2-3-4-5. Mixed suits so none of these is a flush.
  const straightHigh = (h: number): EvaluatedHand => {
    const ranks =
      h === 5 ? [14, 5, 4, 3, 2] : [h, h - 1, h - 2, h - 3, h - 4];
    const suits: Suit[] = ['spades', 'hearts', 'diamonds', 'clubs', 'spades'];
    return evaluate5(ranks.map((rank, i) => C(rank as Rank, suits[i])));
  };
  let prev = straightHigh(5);
  assert.equal(prev.category, 'straight');
  assert.deepEqual(prev.tiebreakers, [5]);
  for (let h = 6; h <= 14; h++) {
    const cur = straightHigh(h);
    assert.equal(cur.category, 'straight');
    assert.deepEqual(cur.tiebreakers, [h]);
    assert.ok(compareHands(cur, prev) > 0, `${h}-high straight beats ${h - 1}-high`);
    prev = cur;
  }
});

test('card order: pairs of 2s < 3s < 4s with the same ace-king-queen kickers', () => {
  const pairOf = (rank: Rank): EvaluatedHand =>
    evaluate5([
      C(rank, 'spades'),
      C(rank, 'hearts'),
      C(14, 'diamonds'),
      C(13, 'clubs'),
      C(12, 'spades'),
    ]);
  assert.ok(compareHands(pairOf(3), pairOf(2)) > 0, 'pair of 3s beats pair of 2s');
  assert.ok(compareHands(pairOf(4), pairOf(3)) > 0, 'pair of 4s beats pair of 3s');
  // The pair rank decides before any kicker is looked at.
  const pairTwosAceKicker = pairOf(2);
  const pairThreesLowKickers = evaluate5([
    C(3, 'spades'),
    C(3, 'hearts'),
    C(5, 'diamonds'),
    C(4, 'clubs'),
    C(2, 'spades'),
  ]);
  assert.ok(
    compareHands(pairThreesLowKickers, pairTwosAceKicker) > 0,
    'pair of 3s with low kickers still beats pair of 2s with an ace',
  );
});

/* ------------------------------------------------------------------ */
/* 2. 5-card hand rankings (PRD §13.2: "thứ hạng 5-card poker hands")  */
/* ------------------------------------------------------------------ */

test('hand rankings: all ten categories are detected, in ladder order', () => {
  const ladder: Array<[EvaluatedHand, string]> = [
    [
      evaluate5([C(10, 'spades'), C(11, 'spades'), C(12, 'spades'), C(13, 'spades'), C(14, 'spades')]),
      'royal-flush',
    ],
    [
      evaluate5([C(9, 'hearts'), C(8, 'hearts'), C(7, 'hearts'), C(6, 'hearts'), C(5, 'hearts')]),
      'straight-flush',
    ],
    [
      evaluate5([C(9, 'spades'), C(9, 'hearts'), C(9, 'diamonds'), C(9, 'clubs'), C(13, 'spades')]),
      'four-of-a-kind',
    ],
    [
      evaluate5([C(8, 'spades'), C(8, 'hearts'), C(8, 'diamonds'), C(5, 'clubs'), C(5, 'spades')]),
      'full-house',
    ],
    [
      evaluate5([C(14, 'hearts'), C(11, 'hearts'), C(9, 'hearts'), C(7, 'hearts'), C(3, 'hearts')]),
      'flush',
    ],
    [
      evaluate5([C(10, 'spades'), C(9, 'hearts'), C(8, 'diamonds'), C(7, 'clubs'), C(6, 'spades')]),
      'straight',
    ],
    [
      evaluate5([C(12, 'spades'), C(12, 'hearts'), C(12, 'diamonds'), C(9, 'clubs'), C(2, 'spades')]),
      'three-of-a-kind',
    ],
    [
      evaluate5([C(11, 'spades'), C(11, 'hearts'), C(4, 'diamonds'), C(4, 'clubs'), C(9, 'spades')]),
      'two-pair',
    ],
    [
      evaluate5([C(10, 'spades'), C(10, 'hearts'), C(14, 'diamonds'), C(7, 'clubs'), C(3, 'spades')]),
      'pair',
    ],
    [
      evaluate5([C(14, 'spades'), C(13, 'hearts'), C(12, 'diamonds'), C(8, 'clubs'), C(5, 'spades')]),
      'high-card',
    ],
  ];
  for (const [hand, category] of ladder) {
    assert.equal(hand.category, category);
  }
  for (let i = 0; i < ladder.length - 1; i++) {
    assert.ok(
      compareHands(ladder[i][0], ladder[i + 1][0]) > 0,
      `${ladder[i][1]} beats ${ladder[i + 1][1]}`,
    );
  }
  // Exact tiebreakers for the ladder hands.
  assert.deepEqual(ladder[2][0].tiebreakers, [9, 13]);
  assert.deepEqual(ladder[3][0].tiebreakers, [8, 5]);
  assert.deepEqual(ladder[4][0].tiebreakers, [14, 11, 9, 7, 3]);
  assert.deepEqual(ladder[5][0].tiebreakers, [10]);
  assert.deepEqual(ladder[6][0].tiebreakers, [12, 9, 2]);
  assert.deepEqual(ladder[7][0].tiebreakers, [11, 4, 9]);
  assert.deepEqual(ladder[8][0].tiebreakers, [10, 14, 7, 3]);
  assert.deepEqual(ladder[9][0].tiebreakers, [14, 13, 12, 8, 5]);
});

test('tiebreakers: four of a kind — higher quad wins, then the kicker', () => {
  const quad = (rank: Rank, kicker: Rank): EvaluatedHand =>
    evaluate5([
      C(rank, 'spades'),
      C(rank, 'hearts'),
      C(rank, 'diamonds'),
      C(rank, 'clubs'),
      C(kicker, 'spades'),
    ]);
  assert.ok(compareHands(quad(9, 13), quad(9, 12)) > 0, 'K kicker beats Q kicker');
  assert.ok(compareHands(quad(10, 2), quad(9, 14)) > 0, 'higher quad wins whatever the kicker');
});

test('tiebreakers: full house — same trips, the higher pair wins', () => {
  const boat = (trips: Rank, pair: Rank): EvaluatedHand =>
    evaluate5([
      C(trips, 'spades'),
      C(trips, 'hearts'),
      C(trips, 'diamonds'),
      C(pair, 'clubs'),
      C(pair, 'spades'),
    ]);
  assert.ok(compareHands(boat(8, 5), boat(8, 4)) > 0, '8s over 5s beats 8s over 4s');
  assert.ok(compareHands(boat(8, 14), boat(9, 2)) < 0, 'trips rank still decides first');
});

test('tiebreakers: three of a kind — kickers decide in order', () => {
  const trips = (k1: Rank, k2: Rank): EvaluatedHand =>
    evaluate5([C(12, 'spades'), C(12, 'hearts'), C(12, 'diamonds'), C(k1, 'clubs'), C(k2, 'spades')]);
  assert.ok(compareHands(trips(14, 13), trips(14, 11)) > 0, 'A-K beats A-J');
  assert.ok(compareHands(trips(14, 13), trips(13, 11)) > 0, 'first kicker decides first');
});

test('tiebreakers: two pair — top pair, then second pair, then kicker', () => {
  const twoPair = (hi: Rank, lo: Rank, kicker: Rank): EvaluatedHand =>
    evaluate5([
      C(hi, 'spades'),
      C(hi, 'hearts'),
      C(lo, 'diamonds'),
      C(lo, 'clubs'),
      C(kicker, 'spades'),
    ]);
  assert.ok(compareHands(twoPair(12, 11, 2), twoPair(11, 10, 14)) > 0, 'higher top pair wins');
  assert.ok(compareHands(twoPair(11, 4, 2), twoPair(11, 3, 14)) > 0, 'higher second pair wins');
  assert.ok(compareHands(twoPair(11, 4, 9), twoPair(11, 4, 8)) > 0, 'kicker decides a full tie');
});

test('tiebreakers: flush — kickers decide down the line', () => {
  const flush = (ranks: Rank[]): EvaluatedHand =>
    evaluate5(ranks.map((rank) => C(rank, 'hearts')));
  assert.ok(compareHands(flush([14, 11, 9, 7, 3]), flush([14, 11, 9, 7, 2])) > 0);
  assert.ok(compareHands(flush([14, 13, 9, 7, 3]), flush([14, 12, 9, 7, 3])) > 0, 'K beats Q as second card');
  assert.equal(compareHands(flush([14, 13, 12, 11, 9]), flush([14, 13, 12, 11, 9])), 0);
});

test('tiebreakers: straight — Broadway beats K-high; wheel straight flush loses to 6-high', () => {
  const straight = (high: number): EvaluatedHand => {
    const ranks = high === 5 ? [14, 5, 4, 3, 2] : [high, high - 1, high - 2, high - 3, high - 4];
    const suits: Suit[] = ['spades', 'hearts', 'diamonds', 'clubs', 'spades'];
    return evaluate5(ranks.map((rank, i) => C(rank as Rank, suits[i])));
  };
  assert.ok(compareHands(straight(14), straight(13)) > 0, 'Broadway beats K-high');
  assert.ok(compareHands(straight(6), straight(5)) > 0, '6-high beats the wheel');
  const wheelFlush = evaluate5([
    C(14, 'hearts'),
    C(5, 'hearts'),
    C(4, 'hearts'),
    C(3, 'hearts'),
    C(2, 'hearts'),
  ]);
  assert.equal(wheelFlush.category, 'straight-flush');
  assert.deepEqual(wheelFlush.tiebreakers, [5]);
  const sixHighFlush = evaluate5([
    C(6, 'hearts'),
    C(5, 'hearts'),
    C(4, 'hearts'),
    C(3, 'hearts'),
    C(2, 'hearts'),
  ]);
  assert.ok(compareHands(sixHighFlush, wheelFlush) > 0);
  const jackHighFlush = evaluate5([
    C(11, 'hearts'),
    C(10, 'hearts'),
    C(9, 'hearts'),
    C(8, 'hearts'),
    C(7, 'hearts'),
  ]);
  assert.ok(compareHands(jackHighFlush, sixHighFlush) > 0, 'J-high straight flush beats 6-high');
});

test('tiebreakers: high card — kickers decide down to the fifth card', () => {
  const high = (ranks: Rank[]): EvaluatedHand =>
    evaluate5([
      C(ranks[0], 'spades'),
      C(ranks[1], 'hearts'),
      C(ranks[2], 'diamonds'),
      C(ranks[3], 'clubs'),
      C(ranks[4], 'spades'),
    ]);
  assert.ok(compareHands(high([14, 13, 12, 8, 5]), high([14, 13, 12, 8, 4])) > 0);
  assert.ok(compareHands(high([14, 13, 12, 11, 2]), high([14, 13, 12, 10, 9])) > 0);
  assert.equal(compareHands(high([14, 13, 12, 8, 5]), high([14, 13, 12, 8, 5])), 0);
});

test('tiebreakers: the same ranks in different suits tie (suits have no rank)', () => {
  const flushHearts = evaluate5([
    C(14, 'hearts'),
    C(13, 'hearts'),
    C(12, 'hearts'),
    C(11, 'hearts'),
    C(9, 'hearts'),
  ]);
  const flushSpades = evaluate5([
    C(14, 'spades'),
    C(13, 'spades'),
    C(12, 'spades'),
    C(11, 'spades'),
    C(9, 'spades'),
  ]);
  assert.equal(compareHands(flushHearts, flushSpades), 0);
});

/* ------------------------------------------------------------------ */
/* 3. Best hand from 7 (PRD §13.2: "best hand từ 7 lá")               */
/* ------------------------------------------------------------------ */

test('bestHandFrom7: trips beat two pair from the same 7 cards', () => {
  const best = bestHandFrom7([
    C(7, 'spades'),
    C(7, 'hearts'),
    C(7, 'diamonds'),
    C(13, 'clubs'),
    C(12, 'hearts'),
    C(5, 'spades'),
    C(2, 'diamonds'),
  ]);
  assert.equal(best.category, 'three-of-a-kind');
  assert.deepEqual(best.tiebreakers, [7, 13, 12]);
});

test('bestHandFrom7: flush uses a single hole card', () => {
  const best = bestHandFrom7([
    C(14, 'hearts'),
    C(2, 'clubs'),
    C(13, 'hearts'),
    C(12, 'hearts'),
    C(9, 'hearts'),
    C(7, 'diamonds'),
    C(5, 'hearts'),
  ]);
  assert.equal(best.category, 'flush');
  assert.deepEqual(best.tiebreakers, [14, 13, 12, 9, 5]);
});

test('bestHandFrom7: the board can play — Broadway straight uses no hole card', () => {
  const best = bestHandFrom7([
    C(2, 'clubs'),
    C(3, 'diamonds'),
    C(14, 'spades'),
    C(13, 'hearts'),
    C(12, 'diamonds'),
    C(11, 'clubs'),
    C(10, 'spades'),
  ]);
  assert.equal(best.category, 'straight');
  assert.deepEqual(best.tiebreakers, [14]);
});

test('bestHandFrom7: the board can play — paired board, kickers from the board', () => {
  const best = bestHandFrom7([
    C(2, 'clubs'),
    C(3, 'diamonds'),
    C(14, 'spades'),
    C(14, 'hearts'),
    C(13, 'spades'),
    C(12, 'hearts'),
    C(11, 'diamonds'),
  ]);
  assert.equal(best.category, 'pair');
  assert.deepEqual(best.tiebreakers, [14, 13, 12, 11]);
});

test('bestHandFrom7: wheel from 7 cards', () => {
  const best = bestHandFrom7([
    C(14, 'spades'),
    C(2, 'hearts'),
    C(5, 'diamonds'),
    C(4, 'clubs'),
    C(3, 'hearts'),
    C(13, 'spades'),
    C(9, 'diamonds'),
  ]);
  assert.equal(best.category, 'straight');
  assert.deepEqual(best.tiebreakers, [5]);
});

test('bestHandFrom7: quads from 7 cards', () => {
  const best = bestHandFrom7([
    C(9, 'spades'),
    C(9, 'hearts'),
    C(9, 'diamonds'),
    C(9, 'clubs'),
    C(13, 'hearts'),
    C(2, 'diamonds'),
    C(5, 'spades'),
  ]);
  assert.equal(best.category, 'four-of-a-kind');
  assert.deepEqual(best.tiebreakers, [9, 13]);
});

test('bestHandFrom7: straight flush from 7 cards', () => {
  const best = bestHandFrom7([
    C(9, 'hearts'),
    C(8, 'hearts'),
    C(7, 'hearts'),
    C(6, 'hearts'),
    C(5, 'hearts'),
    C(13, 'spades'),
    C(2, 'diamonds'),
  ]);
  assert.equal(best.category, 'straight-flush');
  assert.deepEqual(best.tiebreakers, [9]);
});

test('bestHandFrom7: flush beats a straight from the same 7 cards', () => {
  // Hearts 9-8-7-4-3 make a flush; 9-8-7-6-5 make a straight.
  const best = bestHandFrom7([
    C(9, 'hearts'),
    C(8, 'hearts'),
    C(7, 'hearts'),
    C(6, 'diamonds'),
    C(5, 'clubs'),
    C(4, 'hearts'),
    C(3, 'hearts'),
  ]);
  assert.equal(best.category, 'flush');
  assert.deepEqual(best.tiebreakers, [9, 8, 7, 4, 3]);
});

test('bestHandFrom7: the best 5 ignore a useless hole card', () => {
  // Aces with K-Q-9 kickers; the 2 never makes the best 5.
  const best = bestHandFrom7([
    C(14, 'spades'),
    C(2, 'hearts'),
    C(14, 'hearts'),
    C(13, 'diamonds'),
    C(12, 'clubs'),
    C(9, 'spades'),
    C(7, 'hearts'),
  ]);
  assert.equal(best.category, 'pair');
  assert.deepEqual(best.tiebreakers, [14, 13, 12, 9]);
});

/* ------------------------------------------------------------------ */
/* 6 + 7. Dealer position & blind rotation                             */
/* ------------------------------------------------------------------ */

test('dealer and blinds rotate clockwise and wrap around the table', () => {
  const ids = ['a', 'b', 'c', 'd'];
  let state = createHand({
    players: ids.map((id) => ({ id, chips: 10000 })),
    dealerIndex: 0,
    smallBlind: SB,
    bigBlind: BB,
  });
  // Hand n: dealer ids[n-1]; SB is the next seat, BB the one after,
  // UTG the seat after that. Everyone folds to the big blind, who
  // takes the 150 pot; the button then moves one seat clockwise.
  for (let hand = 0; hand < 4; hand++) {
    const dealer = ids[hand];
    const sb = ids[(hand + 1) % 4];
    const bb = ids[(hand + 2) % 4];
    const utg = ids[(hand + 3) % 4];
    assert.equal(state.handNumber, hand + 1);
    assert.equal(state.players[state.dealerIndex].id, dealer);
    const betting = state.betting as NonNullable<HandState['betting']>;
    const betOf = (id: string) => betting.players.find((p) => p.id === id)?.bet;
    assert.equal(betOf(sb), SB, `hand ${hand + 1}: ${sb} posts the small blind`);
    assert.equal(betOf(bb), BB, `hand ${hand + 1}: ${bb} posts the big blind`);
    assert.equal(betOf(dealer), 0, `hand ${hand + 1}: the button posts nothing`);
    assert.equal(betOf(utg), 0, `hand ${hand + 1}: UTG posts nothing`);
    assert.equal(publicHandView(state).toActPlayerId, utg);
    // UTG, button and small blind fold in turn; the big blind wins.
    state = applyHandAction(state, utg, { type: 'fold' });
    state = applyHandAction(state, dealer, { type: 'fold' });
    state = applyHandAction(state, sb, { type: 'fold' });
    assert.equal(state.phase, 'hand-completed');
    assert.equal(state.winnerId, bb);
    assert.deepEqual(state.payouts, [{ playerId: bb, amount: SB + BB }]);
    state = dealHand(startNextHand(state));
  }
  // After 4 hands the button has wrapped all the way around to 'a'.
  assert.equal(state.handNumber, 5);
  assert.equal(state.players[state.dealerIndex].id, 'a');
  const betting = state.betting as NonNullable<HandState['betting']>;
  assert.equal(betting.players.find((p) => p.id === 'b')?.bet, SB);
  assert.equal(betting.players.find((p) => p.id === 'c')?.bet, BB);
  assert.equal(publicHandView(state).toActPlayerId, 'd');
});

test('heads-up: the button posts the big blind and the small blind acts first', () => {
  const state = createHand({
    players: [
      { id: 'a', chips: 10000 },
      { id: 'b', chips: 10000 },
    ],
    dealerIndex: 0,
    smallBlind: SB,
    bigBlind: BB,
  });
  const betting = state.betting as NonNullable<HandState['betting']>;
  const betOf = (id: string) => betting.players.find((p) => p.id === id)?.bet;
  assert.equal(betOf('a'), BB, 'button (a) posts the big blind heads-up');
  assert.equal(betOf('b'), SB, 'non-button (b) posts the small blind');
  assert.equal(publicHandView(state).toActPlayerId, 'b', 'small blind acts first heads-up');
});

/* ------------------------------------------------------------------ */
/* 10. Showdown (PRD §13.2: "Kiểm tra showdown")                      */
/* ------------------------------------------------------------------ */

test('showdown: the higher kicker wins the whole pot', () => {
  // Heads-up, both all-in pre-flop. a: A♥ K♠, b: A♦ Q♣,
  // board A♣ 9♥ 7♦ 5♠ 2♣ — both pair aces, a's king kicker wins.
  const deck = rigDeck([
    C(14, 'diamonds'), // b card 1
    C(14, 'hearts'), // a card 1
    C(12, 'clubs'), // b card 2
    C(13, 'spades'), // a card 2
    C(4, 'clubs'), // burn
    C(14, 'clubs'), C(9, 'hearts'), C(7, 'diamonds'), // flop
    C(6, 'diamonds'), // burn
    C(5, 'spades'), // turn
    C(8, 'hearts'), // burn
    C(2, 'clubs'), // river
  ]);
  let state = createHand({
    players: [
      { id: 'a', chips: 100 },
      { id: 'b', chips: 100 },
    ],
    dealerIndex: 0,
    smallBlind: SB,
    bigBlind: BB,
    deck,
  });
  // a (button) posted the BB 100 and is all-in; b calls the last 50.
  state = applyHandAction(state, 'b', { type: 'call' });
  assert.equal(state.phase, 'showdown');
  const showdown = state.showdown as NonNullable<HandState['showdown']>;
  assert.deepEqual(showdown.board.map((c) => `${c.rank}-${c.suit}`), [
    '14-clubs',
    '9-hearts',
    '7-diamonds',
    '5-spades',
    '2-clubs',
  ]);
  const byId = new Map(showdown.results.map((r) => [r.playerId, r]));
  assert.equal(byId.get('a')?.hand.category, 'pair');
  assert.deepEqual(byId.get('a')?.hand.tiebreakers, [14, 13, 9, 7]);
  assert.deepEqual(byId.get('b')?.hand.tiebreakers, [14, 12, 9, 7]);
  assert.equal(byId.get('a')?.payout, 200);
  assert.equal(byId.get('b')?.payout, 0);
  state = completeHand(state);
  assert.deepEqual(state.eliminatedPlayerIds, ['b']);
  assert.equal(state.players.find((p) => p.id === 'a')?.chips, 200);
});

test('showdown: identical best hands split the pot and nobody is eliminated', () => {
  // Both play the board: A♠ A♥ K♠ Q♥ J♦ — aces with K-Q-J kickers.
  const deck = rigDeck([
    C(2, 'clubs'), // b card 1
    C(7, 'hearts'), // a card 1
    C(3, 'diamonds'), // b card 2
    C(2, 'spades'), // a card 2
    C(4, 'clubs'), // burn
    C(14, 'spades'), C(14, 'hearts'), C(13, 'spades'), // flop
    C(6, 'diamonds'), // burn
    C(12, 'hearts'), // turn
    C(8, 'hearts'), // burn
    C(11, 'diamonds'), // river
  ]);
  let state = createHand({
    players: [
      { id: 'a', chips: 100 },
      { id: 'b', chips: 100 },
    ],
    dealerIndex: 0,
    smallBlind: SB,
    bigBlind: BB,
    deck,
  });
  state = applyHandAction(state, 'b', { type: 'call' });
  assert.equal(state.phase, 'showdown');
  const showdown = state.showdown as NonNullable<HandState['showdown']>;
  const byId = new Map(showdown.results.map((r) => [r.playerId, r]));
  assert.deepEqual(byId.get('a')?.hand.tiebreakers, [14, 13, 12, 11]);
  assert.deepEqual(byId.get('b')?.hand.tiebreakers, [14, 13, 12, 11]);
  assert.equal(byId.get('a')?.payout, 100);
  assert.equal(byId.get('b')?.payout, 100);
  state = completeHand(state);
  assert.deepEqual(state.eliminatedPlayerIds, []);
  assert.equal(state.players.find((p) => p.id === 'a')?.chips, 100);
  assert.equal(state.players.find((p) => p.id === 'b')?.chips, 100);
});

/* ------------------------------------------------------------------ */
/* 11. Elimination (PRD §13.2: "Kiểm tra elimination")                 */
/* ------------------------------------------------------------------ */

test('elimination: two players bust in the same hand', () => {
  // a (100) and b (100) are short; c (10000) holds AA.
  // Board K♦ Q♥ J♣ 9♠ 8♦ — no straight, no flush, c's aces win.
  const deck = rigDeck([
    C(2, 'clubs'), // b card 1
    C(14, 'spades'), // c card 1
    C(7, 'spades'), // a card 1
    C(3, 'diamonds'), // b card 2
    C(14, 'hearts'), // c card 2
    C(2, 'hearts'), // a card 2
    C(4, 'clubs'), // burn
    C(13, 'diamonds'), C(12, 'hearts'), C(11, 'clubs'), // flop
    C(6, 'diamonds'), // burn
    C(9, 'spades'), // turn
    C(8, 'hearts'), // burn
    C(8, 'diamonds'), // river
  ]);
  let state = createHand({
    players: [
      { id: 'a', chips: 100 },
      { id: 'b', chips: 100 },
      { id: 'c', chips: 10000 },
    ],
    dealerIndex: 0,
    smallBlind: SB,
    bigBlind: BB,
    deck,
  });
  // Blinds: b posts SB 50, c posts BB 100. a calls 100 (all-in),
  // b calls the last 50 (all-in), c checks — then the board runs out
  // on its own because only c can still act.
  state = applyHandAction(state, 'a', { type: 'call' });
  state = applyHandAction(state, 'b', { type: 'call' });
  state = applyHandAction(state, 'c', { type: 'check' });
  assert.equal(state.phase, 'showdown');
  const showdown = state.showdown as NonNullable<HandState['showdown']>;
  const byId = new Map(showdown.results.map((r) => [r.playerId, r]));
  assert.equal(byId.get('c')?.hand.category, 'pair');
  assert.deepEqual(byId.get('c')?.hand.tiebreakers, [14, 13, 12, 11]);
  assert.deepEqual(byId.get('a')?.hand.tiebreakers, [13, 12, 11, 9, 8]);
  assert.deepEqual(byId.get('b')?.hand.tiebreakers, [13, 12, 11, 9, 8]);
  assert.equal(byId.get('c')?.payout, 300);
  assert.equal(state.players.find((p) => p.id === 'c')?.chips, 10200);
  state = completeHand(state);
  assert.deepEqual(state.eliminatedPlayerIds, ['a', 'b']);
  assert.throws(
    () => startNextHand(state),
    (e: unknown) => e instanceof HandError && e.code === 'not_enough_players',
  );
});
