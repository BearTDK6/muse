import test from 'node:test';
import assert from 'node:assert/strict';
import { cardToString, createDeck, shuffleDeck } from '../src/cards.ts';

test('createDeck returns 52 unique cards', () => {
  const deck = createDeck();
  assert.equal(deck.length, 52);
  const keys = new Set(deck.map((c) => `${c.rank}-${c.suit}`));
  assert.equal(keys.size, 52);
});

test('shuffleDeck preserves the card set and does not mutate the input', () => {
  const deck = createDeck();
  const snapshot = deck.map((c) => ({ ...c }));
  const shuffled = shuffleDeck(deck);
  assert.equal(shuffled.length, 52);
  assert.deepEqual(deck, snapshot, 'input deck must not be mutated');
  assert.notEqual(shuffled, deck);
  const sorted = (cards: readonly { rank: number; suit: string }[]) =>
    [...cards].map((c) => `${c.rank}-${c.suit}`).sort();
  assert.deepEqual(sorted(shuffled), sorted(deck));
});

test('shuffleDeck actually reorders (statistically overwhelming)', () => {
  const deck = createDeck();
  const shuffled = shuffleDeck(deck);
  const samePosition = deck.filter((c, i) => c.rank === shuffled[i].rank && c.suit === shuffled[i].suit).length;
  assert.ok(samePosition < 52, 'shuffled deck must differ from the ordered deck');
});

test('cardToString renders rank and suit', () => {
  assert.equal(cardToString({ rank: 14, suit: 'spades' }), 'A♠');
  assert.equal(cardToString({ rank: 10, suit: 'hearts' }), 'T♥');
  assert.equal(cardToString({ rank: 2, suit: 'clubs' }), '2♣');
});
