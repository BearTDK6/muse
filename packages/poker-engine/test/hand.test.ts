import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyHandAction,
  completeHand,
  createHand,
  dealHand,
  HandError,
  legalHandActions,
  privateHandView,
  publicHandView,
  startNextHand,
  verifyHandConservation,
  type HandState,
} from '../src/hand.ts';
import { BettingError } from '../src/betting.ts';
import { cardEquals, createDeck, type Card } from '../src/cards.ts';

const SB = 50;
const BB = 100;

function C(rank: Card['rank'], suit: Card['suit']): Card {
  return { rank, suit };
}

/**
 * Build a 52-card deck that deals the given cards first, in order.
 * Cards are popped from the end of the array, so the deal order is
 * reversed onto the tail of a fresh deck.
 */
function rigDeck(dealOrder: Card[]): Card[] {
  const rest = createDeck().filter((c) => !dealOrder.some((d) => cardEquals(d, c)));
  assert.equal(rest.length + dealOrder.length, 52);
  return [...rest, ...[...dealOrder].reverse()];
}

/** Play actions in order; each entry is [playerId, type, amount?]. */
function play(
  state: HandState,
  actions: Array<[string, 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'all-in', number?]>,
): HandState {
  let next = state;
  for (const [playerId, type, amount] of actions) {
    next = applyHandAction(next, playerId, { type, ...(amount !== undefined ? { amount } : {}) });
  }
  return next;
}

function totalChips(state: HandState): number {
  return state.players.reduce((sum, p) => sum + p.chips, 0);
}

test('createHand deals hole cards, posts blinds, UTG acts first', () => {
  const state = createHand({
    players: [
      { id: 'a', chips: 10000 },
      { id: 'b', chips: 10000 },
      { id: 'c', chips: 10000 },
    ],
    dealerIndex: 0,
    smallBlind: SB,
    bigBlind: BB,
  });
  assert.equal(state.phase, 'pre-flop');
  assert.equal(state.handNumber, 1);
  assert.equal(state.board.length, 0);
  // 52 cards, none duplicated, none lost.
  const all = [
    ...state.players.flatMap((p) => p.holeCards as [Card, Card]),
    ...state.deck,
  ];
  assert.equal(all.length, 52);
  assert.equal(new Set(all.map((c) => `${c.rank}-${c.suit}`)).size, 52);
  assert.equal(state.deck.length, 46);
  // Blinds: b is SB (after button), c is BB; pot is 150.
  assert.equal(state.betting?.pot, 150);
  assert.equal(state.players[1].chips, 9950);
  assert.equal(state.players[2].chips, 9900);
  // UTG is a (first seat after the BB).
  assert.equal(state.betting?.toActIndex, 0);
  assert.deepEqual(
    legalHandActions(state, 'a').map((a) => a.type),
    ['fold', 'call', 'raise', 'all-in'],
  );
  assert.deepEqual(legalHandActions(state, 'b'), []);
});

test('createHand validates input', () => {
  assert.throws(
    () =>
      createHand({
        players: [{ id: 'a', chips: 10000 }],
        dealerIndex: 0,
        smallBlind: SB,
        bigBlind: BB,
      }),
    (e: unknown) => e instanceof HandError && e.code === 'not_enough_players',
  );
  assert.throws(
    () =>
      createHand({
        players: [
          { id: 'a', chips: 10000 },
          { id: 'a', chips: 10000 },
        ],
        dealerIndex: 0,
        smallBlind: SB,
        bigBlind: BB,
      }),
    (e: unknown) => e instanceof HandError && e.code === 'duplicate_player',
  );
  assert.throws(
    () =>
      createHand({
        players: [
          { id: 'a', chips: 0 },
          { id: 'b', chips: 10000 },
        ],
        dealerIndex: 0,
        smallBlind: SB,
        bigBlind: BB,
      }),
    (e: unknown) => e instanceof HandError && e.code === 'invalid_chips',
  );
  assert.throws(
    () =>
      createHand({
        players: [
          { id: 'a', chips: 10000 },
          { id: 'b', chips: 10000 },
        ],
        dealerIndex: 0,
        smallBlind: 100,
        bigBlind: 100,
      }),
    (e: unknown) => e instanceof HandError && e.code === 'invalid_blinds',
  );
  assert.throws(
    () =>
      dealHand(
        createHand({
          players: [
            { id: 'a', chips: 10000 },
            { id: 'b', chips: 10000 },
          ],
          dealerIndex: 0,
          smallBlind: SB,
          bigBlind: BB,
        }),
      ),
    (e: unknown) => e instanceof HandError && e.code === 'invalid_phase',
  );
});

test('full hand plays through every street to showdown and completes', () => {
  let state = createHand({
    players: [
      { id: 'a', chips: 10000 },
      { id: 'b', chips: 10000 },
      { id: 'c', chips: 10000 },
    ],
    dealerIndex: 0,
    smallBlind: SB,
    bigBlind: BB,
  });
  // Pre-flop: a calls, b calls, c checks.
  state = play(state, [
    ['a', 'call'],
    ['b', 'call'],
    ['c', 'check'],
  ]);
  assert.equal(state.phase, 'flop');
  assert.equal(state.board.length, 3);
  assert.equal(state.betting?.pot, 300);
  // Flop: b, c, a all check (first to act is b, after the button).
  state = play(state, [
    ['b', 'check'],
    ['c', 'check'],
    ['a', 'check'],
  ]);
  assert.equal(state.phase, 'turn');
  assert.equal(state.board.length, 4);
  // Turn: all check.
  state = play(state, [
    ['b', 'check'],
    ['c', 'check'],
    ['a', 'check'],
  ]);
  assert.equal(state.phase, 'river');
  assert.equal(state.board.length, 5);
  // River: all check -> showdown.
  state = play(state, [
    ['b', 'check'],
    ['c', 'check'],
    ['a', 'check'],
  ]);
  assert.equal(state.phase, 'showdown');
  assert.equal(state.board.length, 5);
  assert.ok(state.showdown);
  assert.equal(state.showdown?.results.length, 3);
  assert.equal(state.betting, null);
  // Payouts sum to the pot; no chips created or lost.
  const paid = state.payouts.reduce((sum, p) => sum + p.amount, 0);
  assert.equal(paid, 300);
  assert.equal(totalChips(state), 30000);
  assert.equal(verifyHandConservation(state), true);
  // completeHand moves SHOWDOWN -> HAND_COMPLETED.
  state = completeHand(state);
  assert.equal(state.phase, 'hand-completed');
  assert.equal(verifyHandConservation(state), true);
  assert.throws(
    () => completeHand(state),
    (e: unknown) => e instanceof HandError && e.code === 'invalid_phase',
  );
});

test('early win pre-flop: winner takes the pot, no board is revealed', () => {
  let state = createHand({
    players: [
      { id: 'a', chips: 10000 },
      { id: 'b', chips: 10000 },
      { id: 'c', chips: 10000 },
    ],
    dealerIndex: 0,
    smallBlind: SB,
    bigBlind: BB,
  });
  state = play(state, [
    ['a', 'fold'],
    ['b', 'fold'],
  ]);
  assert.equal(state.phase, 'hand-completed');
  assert.equal(state.board.length, 0);
  assert.equal(state.winnerId, 'c');
  assert.deepEqual(state.payouts, [{ playerId: 'c', amount: 150 }]);
  assert.equal(state.showdown, null);
  assert.equal(state.players[2].chips, 9900 + 150);
  assert.equal(totalChips(state), 30000);
  assert.equal(verifyHandConservation(state), true);
});

test('early win on the flop: board stops at 3 cards', () => {
  let state = createHand({
    players: [
      { id: 'a', chips: 10000 },
      { id: 'b', chips: 10000 },
      { id: 'c', chips: 10000 },
    ],
    dealerIndex: 0,
    smallBlind: SB,
    bigBlind: BB,
  });
  state = play(state, [
    ['a', 'call'],
    ['b', 'call'],
    ['c', 'check'],
  ]);
  assert.equal(state.phase, 'flop');
  state = play(state, [
    ['b', 'bet', 200],
    ['c', 'fold'],
    ['a', 'fold'],
  ]);
  assert.equal(state.phase, 'hand-completed');
  assert.equal(state.board.length, 3);
  assert.equal(state.winnerId, 'b');
  // Pot: 300 pre-flop + b's 200 bet = 500.
  assert.deepEqual(state.payouts, [{ playerId: 'b', amount: 500 }]);
  assert.equal(totalChips(state), 30000);
  assert.equal(verifyHandConservation(state), true);
});

test('showdown: pocket aces beat pocket kings, no aggression -> reveal from after button', () => {
  // Heads-up, dealer a (button/SB). Deal order: b, a, b, a.
  const deck = rigDeck([
    C(13, 'spades'), // b hole 1: K
    C(14, 'spades'), // a hole 1: A
    C(13, 'hearts'), // b hole 2: K
    C(14, 'hearts'), // a hole 2: A
    C(2, 'clubs'), // burn
    C(12, 'diamonds'), C(7, 'clubs'), C(5, 'hearts'), // flop
    C(3, 'spades'), // burn
    C(3, 'clubs'), // turn
    C(4, 'diamonds'), // burn
    C(2, 'diamonds'), // river
  ]);
  let state = createHand({
    players: [
      { id: 'a', chips: 10000 },
      { id: 'b', chips: 10000 },
    ],
    dealerIndex: 0,
    smallBlind: SB,
    bigBlind: BB,
    deck,
  });
  // Heads-up, dealer a posts the BB (ENG-01); b is SB and acts first.
  // a calls 50, b checks; every street checks (b first, then a).
  state = play(state, [
    ['b', 'call'],
    ['a', 'check'],
    ['b', 'check'],
    ['a', 'check'],
    ['b', 'check'],
    ['a', 'check'],
    ['b', 'check'],
    ['a', 'check'],
  ]);
  assert.equal(state.phase, 'showdown');
  assert.equal(state.showdown?.results[0].playerId, 'b'); // first after button
  const winner = state.showdown?.results.find((r) => r.playerId === 'a');
  assert.equal(winner?.hand.category, 'pair');
  assert.deepEqual(state.payouts, [{ playerId: 'a', amount: 200 }]);
  assert.equal(state.players[0].chips, 10100);
  assert.equal(state.players[1].chips, 9900);
});

test('showdown split pot: royal flush on the board ties everyone', () => {
  const deck = rigDeck([
    C(2, 'clubs'), // b hole 1
    C(3, 'clubs'), // a hole 1
    C(4, 'hearts'), // b hole 2
    C(5, 'hearts'), // a hole 2
    C(6, 'clubs'), // burn
    C(10, 'spades'), C(11, 'spades'), C(12, 'spades'), // flop
    C(7, 'diamonds'), // burn
    C(13, 'spades'), // turn
    C(8, 'diamonds'), // burn
    C(14, 'spades'), // river
  ]);
  let state = createHand({
    players: [
      { id: 'a', chips: 10000 },
      { id: 'b', chips: 10000 },
    ],
    dealerIndex: 0,
    smallBlind: SB,
    bigBlind: BB,
    deck,
  });
  // Heads-up: b (SB) calls, a (BB) checks; every street checks.
  state = play(state, [
    ['b', 'call'],
    ['a', 'check'],
    ['b', 'check'],
    ['a', 'check'],
    ['b', 'check'],
    ['a', 'check'],
    ['b', 'check'],
    ['a', 'check'],
  ]);
  assert.equal(state.phase, 'showdown');
  assert.equal(state.showdown?.results[0].hand.category, 'royal-flush');
  assert.equal(state.showdown?.results[1].hand.category, 'royal-flush');
  assert.deepEqual(
    [...state.payouts].sort((x, y) => x.playerId.localeCompare(y.playerId)),
    [
      { playerId: 'a', amount: 100 },
      { playerId: 'b', amount: 100 },
    ],
  );
  assert.equal(verifyHandConservation(state), true);
});

test('showdown with side pot: short stack wins main, next best wins side', () => {
  // Dealer a; deal order b, c, a, b, c, a. a is short (100).
  const deck = rigDeck([
    C(13, 'spades'), // b hole 1: K
    C(12, 'spades'), // c hole 1: Q
    C(14, 'spades'), // a hole 1: A
    C(13, 'hearts'), // b hole 2: K
    C(12, 'hearts'), // c hole 2: Q
    C(14, 'hearts'), // a hole 2: A
    C(2, 'clubs'), // burn
    C(2, 'diamonds'), C(5, 'clubs'), C(7, 'hearts'), // flop
    C(3, 'spades'), // burn
    C(9, 'spades'), // turn
    C(4, 'diamonds'), // burn
    C(11, 'diamonds'), // river
  ]);
  let state = createHand({
    players: [
      { id: 'a', chips: 100 },
      { id: 'b', chips: 10000 },
      { id: 'c', chips: 10000 },
    ],
    dealerIndex: 0,
    smallBlind: SB,
    bigBlind: BB,
    deck,
  });
  // Pre-flop: a (UTG) calls 100 all-in, b calls 100, c raises to 300,
  // b calls 300. a is short (100 total); b and c put in 300 each.
  state = play(state, [
    ['a', 'call'],
    ['b', 'call'],
    ['c', 'raise', 300],
    ['b', 'call'],
  ]);
  assert.equal(state.phase, 'flop');
  // b and c check every street; a is all-in.
  state = play(state, [
    ['b', 'check'],
    ['c', 'check'],
    ['b', 'check'],
    ['c', 'check'],
    ['b', 'check'],
    ['c', 'check'],
  ]);
  assert.equal(state.phase, 'showdown');
  // Main pot 300 -> a (aces); side pot 400 -> b (kings over queens).
  assert.deepEqual(
    [...state.payouts].sort((x, y) => x.playerId.localeCompare(y.playerId)),
    [
      { playerId: 'a', amount: 300 },
      { playerId: 'b', amount: 400 },
    ],
  );
  assert.equal(state.players[0].chips, 300);
  assert.equal(state.players[1].chips, 10000 - 300 + 400);
  assert.equal(state.players[2].chips, 10000 - 300);
  assert.equal(verifyHandConservation(state), true);
});

test('everyone all-in pre-flop runs the board out to showdown with no more actions', () => {
  let state = createHand({
    players: [
      { id: 'a', chips: 100 },
      { id: 'b', chips: 100 },
    ],
    dealerIndex: 0,
    smallBlind: SB,
    bigBlind: BB,
  });
  // a (BB, 100 posted, all-in), b (SB, 50 posted) calls all-in;
  // the board runs out with no more actions.
  state = applyHandAction(state, 'b', { type: 'call' });
  assert.equal(state.phase, 'showdown');
  assert.equal(state.board.length, 5);
  assert.equal(state.betting, null);
  const paid = state.payouts.reduce((sum, p) => sum + p.amount, 0);
  assert.equal(paid, 200);
  assert.equal(totalChips(state), 200);
  assert.equal(verifyHandConservation(state), true);
});

test('both players all-in on the blinds: the deal runs straight to showdown', () => {
  // a (BB) posts 50 all-in, b (SB) posts 50 all-in: nobody can act.
  const state = createHand({
    players: [
      { id: 'a', chips: 50 },
      { id: 'b', chips: 50 },
    ],
    dealerIndex: 0,
    smallBlind: SB,
    bigBlind: BB,
  });
  assert.equal(state.phase, 'showdown');
  assert.equal(state.board.length, 5);
  const paid = state.payouts.reduce((sum, p) => sum + p.amount, 0);
  assert.equal(paid, 100);
  assert.equal(verifyHandConservation(state), true);
});

test('illegal action throws BettingError and leaves the state untouched', () => {
  const state = createHand({
    players: [
      { id: 'a', chips: 10000 },
      { id: 'b', chips: 10000 },
      { id: 'c', chips: 10000 },
    ],
    dealerIndex: 0,
    smallBlind: SB,
    bigBlind: BB,
  });
  assert.throws(
    () => applyHandAction(state, 'b', { type: 'call' }),
    (e: unknown) => e instanceof BettingError && e.code === 'not_your_turn',
  );
  assert.equal(state.phase, 'pre-flop');
  assert.equal(state.betting?.pot, 150);
  assert.throws(
    () => applyHandAction(state, 'a', { type: 'check' }),
    (e: unknown) => e instanceof BettingError && e.code === 'illegal_check',
  );
  assert.equal(state.betting?.pot, 150);
});

test('actions after the hand ends throw HandError', () => {
  let state = createHand({
    players: [
      { id: 'a', chips: 10000 },
      { id: 'b', chips: 10000 },
    ],
    dealerIndex: 0,
    smallBlind: SB,
    bigBlind: BB,
  });
  state = play(state, [
    ['b', 'fold'],
  ]);
  assert.equal(state.phase, 'hand-completed');
  assert.throws(
    () => applyHandAction(state, 'b', { type: 'check' }),
    (e: unknown) => e instanceof HandError && e.code === 'invalid_phase',
  );
});

test('reveal order: last river aggressor shows first', () => {
  // Dealer b (index 1): SB c, BB a, UTG b. No-aggression order would be
  // c, a, b — the river bet by a must move a to the front.
  let state = createHand({
    players: [
      { id: 'a', chips: 10000 },
      { id: 'b', chips: 10000 },
      { id: 'c', chips: 10000 },
    ],
    dealerIndex: 1,
    smallBlind: SB,
    bigBlind: BB,
  });
  // Pre-flop: b calls, c calls, a checks. Flop/turn: c, a, b check.
  state = play(state, [
    ['b', 'call'],
    ['c', 'call'],
    ['a', 'check'],
    ['c', 'check'],
    ['a', 'check'],
    ['b', 'check'],
    ['c', 'check'],
    ['a', 'check'],
    ['b', 'check'],
  ]);
  // River: c checks, a bets 100, b calls, c calls.
  state = play(state, [
    ['c', 'check'],
    ['a', 'bet', 100],
    ['b', 'call'],
    ['c', 'call'],
  ]);
  assert.equal(state.phase, 'showdown');
  assert.deepEqual(
    state.showdown?.results.map((r) => r.playerId),
    ['a', 'b', 'c'],
  );
});

test('next hand: button advances, eliminated player leaves, hand numbers increment', () => {
  // a (100) loses everything to b heads-up; c sits out with chips.
  let state = createHand({
    players: [
      { id: 'a', chips: 100 },
      { id: 'b', chips: 10000 },
      { id: 'c', chips: 10000 },
    ],
    dealerIndex: 0,
    smallBlind: SB,
    bigBlind: BB,
  });
  // a (UTG) calls, b (SB) calls, c (BB) checks; then b, c check
  // every street while a is all-in.
  state = play(state, [
    ['a', 'call'],
    ['b', 'call'],
    ['c', 'check'],
    ['b', 'check'],
    ['c', 'check'],
    ['b', 'check'],
    ['c', 'check'],
    ['b', 'check'],
    ['c', 'check'],
  ]);
  assert.equal(state.phase, 'showdown');
  state = completeHand(state);
  const eliminated = state.eliminatedPlayerIds;
  // Whoever lost their 100 chips is out; the hand had exactly one
  // 100-chip player, so at most one elimination.
  assert.ok(eliminated.length <= 1);
  if (eliminated.length === 1) {
    assert.equal(eliminated[0], 'a');
  }
  const nextHandState = startNextHand(state);
  assert.equal(nextHandState.phase, 'next-hand');
  assert.equal(nextHandState.handNumber, 2);
  assert.equal(nextHandState.players.length, 3 - eliminated.length);
  assert.equal(nextHandState.players.some((p) => p.id === 'a'), !eliminated.includes('a'));
  // Button advances from a to the next surviving seat (b) either way.
  assert.equal(nextHandState.players[nextHandState.dealerIndex].id, 'b');
  const dealt = dealHand(nextHandState);
  assert.equal(dealt.phase, 'pre-flop');
  assert.equal(dealt.players.length, nextHandState.players.length);
  assert.equal(dealt.board.length, 0);
  assert.throws(
    () => startNextHand(dealt),
    (e: unknown) => e instanceof HandError && e.code === 'invalid_phase',
  );
});

test('startNextHand with fewer than 2 survivors throws', () => {
  // Seeded deck: a gets AA, b gets KK, neutral board — a wins outright.
  // (With a random deck the showdown can tie and split the pot 100/100,
  // leaving nobody eliminated; that made this test flaky.)
  const deck = rigDeck([
    C(13, 'spades'), C(14, 'spades'), // round 1: b=K, a=A
    C(13, 'hearts'), C(14, 'hearts'), // round 2: b=K, a=A
    C(3, 'clubs'), // burn
    C(2, 'spades'), C(7, 'hearts'), C(9, 'diamonds'), // flop
    C(5, 'diamonds'), // burn
    C(11, 'clubs'), // turn
    C(6, 'hearts'), // burn
    C(4, 'spades'), // river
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
  state = applyHandAction(state, 'b', { type: 'call' }); // both all-in -> showdown
  assert.equal(state.phase, 'showdown');
  state = completeHand(state);
  // One player now holds all 200 chips, the other 0: tournament over.
  assert.deepEqual(state.eliminatedPlayerIds, ['b']);
  assert.equal(state.players.find((p) => p.id === 'a')?.chips, 200);
  assert.throws(
    () => startNextHand(state),
    (e: unknown) => e instanceof HandError && e.code === 'not_enough_players',
  );
});

test('views: public view hides deck and hole cards, private view shows only your own', () => {
  const state = createHand({
    players: [
      { id: 'a', chips: 10000 },
      { id: 'b', chips: 10000 },
      { id: 'c', chips: 10000 },
    ],
    dealerIndex: 0,
    smallBlind: SB,
    bigBlind: BB,
  });
  const pub = publicHandView(state);
  assert.equal('deck' in pub, false);
  assert.equal(JSON.stringify(pub).includes('holeCards'), false);
  assert.equal(pub.players[0].hasHoleCards, true);
  assert.equal(pub.toActPlayerId, 'a');
  const privA = privateHandView(state, 'a');
  assert.deepEqual(privA.holeCards, state.players[0].holeCards);
  const privB = privateHandView(state, 'b');
  assert.deepEqual(privB.holeCards, state.players[1].holeCards);
  assert.notDeepEqual(privA.holeCards, privB.holeCards);
  // A's private view contains no trace of B's hole cards.
  assert.equal(JSON.stringify(privA).includes(JSON.stringify(privB.holeCards)), false);
});

test('applyHandAction never mutates its input', () => {
  const state = createHand({
    players: [
      { id: 'a', chips: 10000 },
      { id: 'b', chips: 10000 },
    ],
    dealerIndex: 0,
    smallBlind: SB,
    bigBlind: BB,
  });
  const potBefore = state.betting?.pot;
  const next = applyHandAction(state, 'b', { type: 'call' });
  assert.equal(state.betting?.pot, potBefore);
  assert.equal(state.phase, 'pre-flop');
  assert.notEqual(next.betting?.pot, potBefore);
  assert.equal(next.betting?.pot, 200);
});

test('verifyHandConservation is false while a hand is still in progress', () => {
  const state = createHand({
    players: [
      { id: 'a', chips: 10000 },
      { id: 'b', chips: 10000 },
    ],
    dealerIndex: 0,
    smallBlind: SB,
    bigBlind: BB,
  });
  assert.equal(verifyHandConservation(state), false);
});
