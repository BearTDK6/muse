import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEALER_HIT_BELOW,
  dealBlackjack,
  dealerPlay,
  dealerShouldHit,
  handKind,
  handValue,
  isBlackjack,
  isBust,
  isFiveCard,
  isXiBan,
  newShuffledDeck,
  settleHand,
  type Card,
} from '../src/blackjack-engine.ts';

// XB-02 acceptance: unit tests cover point counting (flexible ace),
// blackjack, xì bàn, ngũ linh, bust, dealer draw rule, and the full
// settle table (win/lose/push/blackjack/five-card/dealer bust).

const c = (rank: Card['rank'], suit: Card['suit'] = 'spades'): Card => ({ rank, suit });
const A = 14;
const K = 13;
const Q = 12;
const J = 11;

test('XB-02: handValue counts aces flexibly (11 when safe, else 1)', () => {
  assert.equal(handValue([c(A), c(9)]), 20);
  assert.equal(handValue([c(A), c(K)]), 21);
  assert.equal(handValue([c(A), c(A), c(9)]), 21);
  assert.equal(handValue([c(A), c(A), c(K)]), 12);
  assert.equal(handValue([c(A), c(5), c(5)]), 21);
  assert.equal(handValue([c(A), c(A), c(A), c(8)]), 21);
  assert.equal(handValue([c(10), c(9), c(3)]), 22);
  assert.equal(handValue([c(J), c(Q)]), 20);
  assert.equal(handValue([]), 0);
});

test('XB-02: isBlackjack is exactly two cards, ace + ten-value', () => {
  assert.equal(isBlackjack([c(A), c(K)]), true);
  assert.equal(isBlackjack([c(A), c(10)]), true);
  assert.equal(isBlackjack([c(Q), c(A, 'hearts')]), true);
  assert.equal(isBlackjack([c(K), c(Q)]), false);
  assert.equal(isBlackjack([c(A), c(9)]), false);
  assert.equal(isBlackjack([c(A), c(A)]), false);
  assert.equal(isBlackjack([c(A), c(K), c(2)]), false);
});

test('XB-02: isXiBan is exactly two aces', () => {
  assert.equal(isXiBan([c(A), c(A, 'hearts')]), true);
  assert.equal(isXiBan([c(A), c(K)]), false);
  assert.equal(isXiBan([c(A), c(A), c(2)]), false);
});

test('XB-02: isFiveCard needs five cards totalling at most 21', () => {
  assert.equal(isFiveCard([c(2), c(3), c(4), c(5), c(6)]), true); // 20
  assert.equal(isFiveCard([c(A), c(2), c(3), c(4), c(5)]), true); // 15
  assert.equal(isFiveCard([c(2), c(3), c(4), c(5)]), false); // only 4 cards
  assert.equal(isFiveCard([c(10), c(9), c(8), c(7), c(6)]), false); // 40, bust
  assert.equal(isFiveCard([c(2), c(3), c(4), c(5), c(6), c(A)]), false); // 6 cards, not ngũ linh
});

test('XB-02: isBust and handKind classification', () => {
  assert.equal(isBust([c(10), c(9), c(3)]), true);
  assert.equal(isBust([c(A), c(K)]), false);
  assert.equal(handKind([c(10), c(9), c(3)]), 'bust');
  assert.equal(handKind([c(A), c(K)]), 'blackjack');
  assert.equal(handKind([c(A), c(A, 'hearts')]), 'xi-ban');
  assert.equal(handKind([c(2), c(3), c(4), c(5), c(6)]), 'five-card');
  assert.equal(handKind([c(10), c(8)]), 'normal');
});

test('XB-02: dealer draws below 16, stands on 16+', () => {
  assert.equal(dealerShouldHit([c(10), c(5)]), true); // 15
  assert.equal(dealerShouldHit([c(10), c(6)]), false); // 16
  assert.equal(dealerShouldHit([c(A), c(5)]), false); // soft 16
  assert.equal(dealerShouldHit([c(A), c(4)]), true); // soft 15
  assert.equal(dealerShouldHit([c(A), c(K)]), false); // 21
  assert.equal(DEALER_HIT_BELOW, 16);
});

test('XB-02: newShuffledDeck is a full 52-card shoe', () => {
  const deck = newShuffledDeck();
  assert.equal(deck.length, 52);
  const keys = new Set(deck.map((card) => `${card.rank}-${card.suit}`));
  assert.equal(keys.size, 52);
});

test('XB-02: dealBlackjack deals 2 cards each, no duplicates, deck shrinks', () => {
  const deck = newShuffledDeck();
  const { dealer, players, remainingDeck } = dealBlackjack(deck, 3);
  assert.equal(dealer.length, 2);
  assert.equal(players.length, 3);
  for (const hand of players) assert.equal(hand.length, 2);
  assert.equal(remainingDeck.length, 52 - 8);
  const dealt = [...dealer, ...players.flat()];
  const keys = new Set(dealt.map((card) => `${card.rank}-${card.suit}`));
  assert.equal(keys.size, 8);
  assert.deepEqual(deck.length, 52, 'input deck must not be mutated');
});

test('XB-02: dealBlackjack validates player count and deck size', () => {
  assert.throws(() => dealBlackjack(newShuffledDeck(), 0), RangeError);
  assert.throws(() => dealBlackjack([c(2), c(3)], 1), RangeError);
});

test('XB-02: dealerPlay draws until 16+ from a fixed deck', () => {
  // Dealer 10+5 = 15, draws a 2 -> 17 and stands.
  const deck = [c(2, 'hearts'), c(K, 'clubs')];
  const { dealer, remainingDeck } = dealerPlay(deck, [c(10), c(5)]);
  assert.deepEqual(
    dealer.map((card) => card.rank),
    [10, 5, 2],
  );
  assert.equal(remainingDeck.length, 1);
  // Dealer already at 16 stands without drawing.
  const stood = dealerPlay([c(9, 'hearts')], [c(10), c(6)]);
  assert.equal(stood.dealer.length, 2);
  assert.equal(stood.remainingDeck.length, 1);
  // Dealer busts: 10+5 draws 9 -> 24.
  const bust = dealerPlay([c(9, 'hearts')], [c(10), c(5)]);
  assert.equal(handValue(bust.dealer), 24);
  assert.equal(isBust(bust.dealer), true);
});

test('XB-02: settle — normal win 1:1, loss, push', () => {
  const dealer = [c(10), c(8)]; // 18
  const [win, lose, push] = settleHand(dealer, [
    { userId: 'u1', bet: 100, cards: [c(10), c(K)] }, // 20
    { userId: 'u2', bet: 100, cards: [c(10), c(7)] }, // 17
    { userId: 'u3', bet: 100, cards: [c(9), c(9)] }, // 18
  ]);
  assert.deepEqual([win.outcome, win.payout, win.net], ['win', 200, 100]);
  assert.deepEqual([lose.outcome, lose.payout, lose.net], ['lose', 0, -100]);
  assert.deepEqual([push.outcome, push.payout, push.net], ['push', 100, 0]);
});

test('XB-02: settle — blackjack pays 2:1, loses to dealer blackjack, pushes it', () => {
  const [win] = settleHand([c(10), c(K)], [
    { userId: 'u1', bet: 100, cards: [c(A), c(Q)] }, // blackjack vs 20
  ]);
  assert.deepEqual([win.outcome, win.payout, win.net], ['blackjack', 300, 200]);
  const dealerBlackjack = [c(A), c(K)];
  const [lose, push] = settleHand(dealerBlackjack, [
    { userId: 'u2', bet: 100, cards: [c(10), c(K)] }, // 20 vs dealer blackjack
    { userId: 'u3', bet: 100, cards: [c(A), c(J)] }, // blackjack vs blackjack
  ]);
  assert.deepEqual([lose.outcome, lose.payout, lose.net], ['lose', 0, -100]);
  assert.deepEqual([push.outcome, push.payout, push.net], ['push', 100, 0]);
  assert.deepEqual([win.outcome, win.payout, win.net], ['blackjack', 300, 200]);
  assert.deepEqual([lose.outcome, lose.payout, lose.net], ['lose', 0, -100]);
  assert.deepEqual([push.outcome, push.payout, push.net], ['push', 100, 0]);
  // Blackjack beats a dealer 21 made with three cards.
  const [beats21] = settleHand([c(7), c(7), c(7)], [
    { userId: 'u1', bet: 50, cards: [c(A), c(K)] },
  ]);
  assert.deepEqual([beats21.outcome, beats21.payout], ['blackjack', 150]);
});

test('XB-02: settle — xì bàn and ngũ linh pay 2:1', () => {
  const dealer = [c(10), c(7)]; // 17
  const [xiBan, fiveCard] = settleHand(dealer, [
    { userId: 'u1', bet: 100, cards: [c(A), c(A, 'hearts')] },
    { userId: 'u2', bet: 100, cards: [c(2), c(3), c(4), c(5), c(6)] }, // 20, 5 cards
  ]);
  assert.deepEqual([xiBan.outcome, xiBan.payout, xiBan.net], ['xi-ban', 300, 200]);
  assert.deepEqual([fiveCard.outcome, fiveCard.payout, fiveCard.net], ['five-card', 300, 200]);
  // Special hands still lose to a dealer blackjack.
  const [loseToBj] = settleHand([c(A), c(K)], [
    { userId: 'u1', bet: 100, cards: [c(2), c(3), c(4), c(5), c(6)] },
  ]);
  assert.deepEqual([loseToBj.outcome, loseToBj.payout], ['lose', 0]);
});

test('XB-02: settle — dealer bust: every non-bust player wins', () => {
  const dealer = [c(10), c(9), c(5)]; // 24
  const [win, special, bust] = settleHand(dealer, [
    { userId: 'u1', bet: 100, cards: [c(10), c(8)] }, // 18
    { userId: 'u2', bet: 100, cards: [c(A), c(K)] }, // blackjack still pays 3x
    { userId: 'u3', bet: 100, cards: [c(10), c(9), c(3)] }, // bust loses anyway
  ]);
  assert.deepEqual([win.outcome, win.payout], ['win', 200]);
  assert.deepEqual([special.outcome, special.payout], ['blackjack', 300]);
  assert.deepEqual([bust.outcome, bust.payout], ['lose', 0]);
});

test('XB-02: settle — bust player loses even when dealer busts', () => {
  const [result] = settleHand([c(10), c(9), c(5)], [
    { userId: 'u1', bet: 100, cards: [c(10), c(10), c(5)] },
  ]);
  assert.equal(result.outcome, 'lose');
  assert.equal(result.payout, 0);
});

test('XB-02: settle — each player settles independently in one call', () => {
  const results = settleHand([c(9), c(8)], [
    { userId: 'u1', bet: 10, cards: [c(10), c(9)] }, // 19 wins
    { userId: 'u2', bet: 20, cards: [c(10), c(6)] }, // 16 loses
  ]);
  assert.equal(results.length, 2);
  assert.deepEqual(
    results.map((r) => r.userId),
    ['u1', 'u2'],
  );
  assert.equal(results[0].net, 10);
  assert.equal(results[1].net, -20);
});

test('XB-02: settle rejects a non-positive bet', () => {
  assert.throws(
    () =>
      settleHand([c(10), c(8)], [{ userId: 'u1', bet: 0, cards: [c(10), c(9)] }]),
    RangeError,
  );
});
