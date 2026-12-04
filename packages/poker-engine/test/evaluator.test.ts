import test from 'node:test';
import assert from 'node:assert/strict';
import type { Card, Rank, Suit } from '../src/cards.ts';
import { bestHandFrom7, compareHands, evaluate5 } from '../src/evaluator.ts';

function card(rank: Rank, suit: Suit): Card {
  return { rank, suit };
}

test('royal flush beats straight flush', () => {
  const royal = evaluate5([
    card(14, 'spades'),
    card(13, 'spades'),
    card(12, 'spades'),
    card(11, 'spades'),
    card(10, 'spades'),
  ]);
  const straightFlush = evaluate5([
    card(9, 'hearts'),
    card(8, 'hearts'),
    card(7, 'hearts'),
    card(6, 'hearts'),
    card(5, 'hearts'),
  ]);
  assert.equal(royal.category, 'royal-flush');
  assert.equal(straightFlush.category, 'straight-flush');
  assert.ok(compareHands(royal, straightFlush) > 0);
});

test('wheel straight (A-2-3-4-5) is a straight with high card 5', () => {
  const wheel = evaluate5([
    card(14, 'spades'),
    card(2, 'hearts'),
    card(3, 'diamonds'),
    card(4, 'clubs'),
    card(5, 'spades'),
  ]);
  assert.equal(wheel.category, 'straight');
  assert.deepEqual(wheel.tiebreakers, [5]);
  const sixHigh = evaluate5([
    card(6, 'spades'),
    card(2, 'hearts'),
    card(3, 'diamonds'),
    card(4, 'clubs'),
    card(5, 'spades'),
  ]);
  assert.ok(compareHands(sixHigh, wheel) > 0, '6-high straight beats the wheel');
});

test('full house beats flush; higher trips win a full-house tie', () => {
  const fullHouse = evaluate5([
    card(8, 'spades'),
    card(8, 'hearts'),
    card(8, 'diamonds'),
    card(5, 'clubs'),
    card(5, 'spades'),
  ]);
  const flush = evaluate5([
    card(14, 'hearts'),
    card(11, 'hearts'),
    card(9, 'hearts'),
    card(7, 'hearts'),
    card(3, 'hearts'),
  ]);
  assert.equal(fullHouse.category, 'full-house');
  assert.ok(compareHands(fullHouse, flush) > 0);
  const biggerFullHouse = evaluate5([
    card(9, 'spades'),
    card(9, 'hearts'),
    card(9, 'diamonds'),
    card(2, 'clubs'),
    card(2, 'spades'),
  ]);
  assert.ok(compareHands(biggerFullHouse, fullHouse) > 0);
});

test('pair tiebreak falls through to kickers', () => {
  const pairAcesKq = evaluate5([
    card(14, 'spades'),
    card(14, 'hearts'),
    card(13, 'diamonds'),
    card(12, 'clubs'),
    card(9, 'spades'),
  ]);
  const pairAcesKj = evaluate5([
    card(14, 'diamonds'),
    card(14, 'clubs'),
    card(13, 'hearts'),
    card(11, 'spades'),
    card(9, 'hearts'),
  ]);
  assert.ok(compareHands(pairAcesKq, pairAcesKj) > 0, 'Q kicker beats J kicker');
});

test('identical hands tie', () => {
  const a = evaluate5([
    card(14, 'spades'),
    card(13, 'hearts'),
    card(12, 'diamonds'),
    card(11, 'clubs'),
    card(9, 'spades'),
  ]);
  const b = evaluate5([
    card(14, 'hearts'),
    card(13, 'diamonds'),
    card(12, 'clubs'),
    card(11, 'spades'),
    card(9, 'hearts'),
  ]);
  assert.equal(compareHands(a, b), 0);
});

test('bestHandFrom7 picks the best 5 of 7', () => {
  // Hole: A♠ K♠, board: Q♠ J♠ T♠ 2♥ 3♦ -> royal flush on the board.
  const best = bestHandFrom7([
    card(14, 'spades'),
    card(13, 'spades'),
    card(12, 'spades'),
    card(11, 'spades'),
    card(10, 'spades'),
    card(2, 'hearts'),
    card(3, 'diamonds'),
  ]);
  assert.equal(best.category, 'royal-flush');

  // Hole: 8♠ 8♥, board: 8♦ 5♣ 5♠ K♥ 2♦ -> full house 8s over 5s.
  const fullHouse = bestHandFrom7([
    card(8, 'spades'),
    card(8, 'hearts'),
    card(8, 'diamonds'),
    card(5, 'clubs'),
    card(5, 'spades'),
    card(13, 'hearts'),
    card(2, 'diamonds'),
  ]);
  assert.equal(fullHouse.category, 'full-house');
  assert.deepEqual(fullHouse.tiebreakers, [8, 5]);
});

test('evaluate5 rejects wrong card counts', () => {
  assert.throws(() => evaluate5([card(14, 'spades')]), /exactly 5 cards/);
  assert.throws(() => bestHandFrom7([card(14, 'spades')]), /exactly 7 cards/);
});
