import test from 'node:test';
import assert from 'node:assert/strict';
import {
  advanceStreet,
  applyAction,
  createBettingRound,
  type BettingRoundState,
} from '../src/betting.ts';
import { bestHandFrom7, type EvaluatedHand } from '../src/evaluator.ts';
import type { Card, Rank, Suit } from '../src/cards.ts';
import {
  accumulateStreetBets,
  awardPots,
  awardToWinner,
  computePots,
  distributePot,
  PotError,
  potsFromBettingRound,
  totalContributed,
  verifyConservation,
  type Pot,
  type PotPlayerInput,
} from '../src/pots.ts';

const SB = 50;
const BB = 100;

function players(input: Array<[string, number, boolean?]>): PotPlayerInput[] {
  return input.map(([id, contributed, folded = false]) => ({ id, contributed, folded }));
}

function card(rank: Rank, suit: Suit): Card {
  return { rank, suit };
}

/** Best hand from hole cards + board. */
function hand(hole: [Card, Card], board: Card[]): EvaluatedHand {
  return bestHandFrom7([...hole, ...board]);
}

test('computePots: equal contributions make a single main pot', () => {
  const pots = computePots(players([['a', 1000], ['b', 1000], ['c', 1000]]));
  assert.deepEqual(pots, [{ amount: 3000, eligiblePlayerIds: ['a', 'b', 'c'] }]);
});

test('computePots: uneven all-in makes a main pot plus one side pot', () => {
  // a is all-in short (300); b and c matched 1000 each.
  const pots = computePots(players([['a', 300], ['b', 1000], ['c', 1000]]));
  assert.deepEqual(pots, [
    { amount: 900, eligiblePlayerIds: ['a', 'b', 'c'] },
    { amount: 1400, eligiblePlayerIds: ['b', 'c'] },
  ]);
});

test('computePots: three contribution levels make two side pots', () => {
  const pots = computePots(players([['a', 200], ['b', 500], ['c', 1000], ['d', 1000]]));
  assert.deepEqual(pots, [
    { amount: 800, eligiblePlayerIds: ['a', 'b', 'c', 'd'] },
    { amount: 900, eligiblePlayerIds: ['b', 'c', 'd'] },
    { amount: 1000, eligiblePlayerIds: ['c', 'd'] },
  ]);
  assert.equal(
    pots.reduce((sum, p) => sum + p.amount, 0),
    2700,
  );
});

test('computePots: a folded player funds pots they cannot win', () => {
  // a bet 1000 then folded; b matched 1000; c only put in 500.
  const pots = computePots(players([['a', 1000, true], ['b', 1000], ['c', 500]]));
  assert.deepEqual(pots, [
    { amount: 1500, eligiblePlayerIds: ['b', 'c'] },
    { amount: 1000, eligiblePlayerIds: ['b'] },
  ]);
  assert.equal(
    pots.reduce((sum, p) => sum + p.amount, 0),
    2500,
  );
});

test('computePots: no contributions means no pots; zero-contribution players are in none', () => {
  assert.deepEqual(computePots([]), []);
  assert.deepEqual(computePots(players([['a', 0], ['b', 0]])), []);
  assert.deepEqual(computePots(players([['a', 0], ['b', 500]])), [
    { amount: 500, eligiblePlayerIds: ['b'] },
  ]);
});

test('computePots: uncalled bet is a pot only its bettor can win', () => {
  // a bet 2000 total; b and c are all-in for 1000 each and cannot match.
  const pots = computePots(players([['a', 2000], ['b', 1000], ['c', 1000]]));
  assert.deepEqual(pots, [
    { amount: 3000, eligiblePlayerIds: ['a', 'b', 'c'] },
    { amount: 1000, eligiblePlayerIds: ['a'] },
  ]);
});

test('computePots: rejects invalid input', () => {
  assert.throws(() => computePots(players([['a', -5]])), (e: unknown) => {
    assert.ok(e instanceof PotError);
    assert.equal(e.code, 'invalid_contribution');
    return true;
  });
  assert.throws(() => computePots(players([['a', 100.5]])), (e: unknown) => {
    assert.ok(e instanceof PotError);
    assert.equal(e.code, 'invalid_contribution');
    return true;
  });
  assert.throws(() => computePots(players([['a', 100], ['a', 200]])), (e: unknown) => {
    assert.ok(e instanceof PotError);
    assert.equal(e.code, 'duplicate_player');
    return true;
  });
  // Every contributor folded: no one can win the pot (impossible in a
  // legal hand — the last unfolded player always exists).
  assert.throws(
    () => computePots(players([['a', 1000, true], ['b', 500, true]])),
    (e: unknown) => {
      assert.ok(e instanceof PotError);
      assert.equal(e.code, 'no_eligible_players');
      return true;
    },
  );
});

test('computePots: does not mutate its input', () => {
  const input = players([['a', 300], ['b', 1000], ['c', 1000]]);
  const snapshot = JSON.parse(JSON.stringify(input)) as PotPlayerInput[];
  computePots(input);
  assert.deepEqual(input, snapshot);
});

test('distributePot: even split, and odd chips go clockwise from after the button', () => {
  const pot: Pot = { amount: 3000, eligiblePlayerIds: ['a', 'b', 'c'] };
  assert.deepEqual(
    [...distributePot(pot, ['a', 'b', 'c'], ['a', 'b', 'c'], 0).entries()],
    [['b', 1000], ['c', 1000], ['a', 1000]],
  );

  // 100 chips, 3 winners, dealer is a: payout order is b, c, a.
  const odd: Pot = { amount: 100, eligiblePlayerIds: ['a', 'b', 'c'] };
  assert.deepEqual(
    [...distributePot(odd, ['a', 'b', 'c'], ['a', 'b', 'c'], 0).entries()],
    [['b', 34], ['c', 33], ['a', 33]],
  );

  // Dealer is b: payout order is c, a, b — c gets the odd chip.
  assert.deepEqual(
    [...distributePot(odd, ['a', 'b', 'c'], ['a', 'b', 'c'], 1).entries()],
    [['c', 34], ['a', 33], ['b', 33]],
  );

  // 101 chips, 3 winners: two odd chips go to the first two in order.
  const twoOdd: Pot = { amount: 101, eligiblePlayerIds: ['a', 'b', 'c'] };
  assert.deepEqual(
    [...distributePot(twoOdd, ['a', 'b', 'c'], ['a', 'b', 'c'], 0).entries()],
    [['b', 34], ['c', 34], ['a', 33]],
  );
});

test('distributePot: rejects ineligible winners and empty winner lists', () => {
  const pot: Pot = { amount: 900, eligiblePlayerIds: ['a', 'b'] };
  assert.throws(() => distributePot(pot, [], ['a', 'b']), (e: unknown) => {
    assert.ok(e instanceof PotError);
    assert.equal(e.code, 'no_winners');
    return true;
  });
  assert.throws(() => distributePot(pot, ['c'], ['a', 'b', 'c']), (e: unknown) => {
    assert.ok(e instanceof PotError);
    assert.equal(e.code, 'unknown_winner');
    return true;
  });
  assert.throws(() => distributePot(pot, ['a', 'a'], ['a', 'b']), (e: unknown) => {
    assert.ok(e instanceof PotError);
    assert.equal(e.code, 'duplicate_winner');
    return true;
  });
});

test('awardToWinner: sole survivor takes every pot, including uncalled bets', () => {
  const pots = computePots(players([['a', 2000], ['b', 1000, true], ['c', 1000, true]]));
  assert.deepEqual([...awardToWinner(pots, 'a').entries()], [['a', 4000]]);
  assert.throws(() => awardToWinner(pots, 'b'), (e: unknown) => {
    assert.ok(e instanceof PotError);
    assert.equal(e.code, 'unknown_winner');
    return true;
  });
});

test('awardPots: board royal flush ties everyone, both pots split', () => {
  const board = [
    card(14, 'spades'),
    card(13, 'spades'),
    card(12, 'spades'),
    card(11, 'spades'),
    card(10, 'spades'),
  ];
  const hands = new Map<string, EvaluatedHand>([
    ['a', hand([card(2, 'clubs'), card(3, 'diamonds')], board)],
    ['b', hand([card(4, 'clubs'), card(5, 'diamonds')], board)],
    ['c', hand([card(6, 'clubs'), card(7, 'diamonds')], board)],
  ]);
  const pots = computePots(players([['a', 334], ['b', 334], ['c', 333]]));
  // Two layers: 333 x 3 = 999 for everyone, then 1 x 2 = 2 for a and b.
  assert.deepEqual(pots, [
    { amount: 999, eligiblePlayerIds: ['a', 'b', 'c'] },
    { amount: 2, eligiblePlayerIds: ['a', 'b'] },
  ]);
  const { payouts, awards } = awardPots(pots, hands, ['a', 'b', 'c'], 0);
  assert.deepEqual(awards[0].winnerIds, ['a', 'b', 'c']);
  assert.deepEqual(awards[0].payouts, [
    { playerId: 'b', amount: 333 },
    { playerId: 'c', amount: 333 },
    { playerId: 'a', amount: 333 },
  ]);
  assert.deepEqual(awards[1].winnerIds, ['a', 'b']);
  assert.deepEqual(
    [...payouts.entries()].sort(),
    [['a', 334], ['b', 334], ['c', 333]],
  );
});

test('awardPots: short all-in with the best hand wins the main pot; side pot splits on a tie', () => {
  // Board is unpaired with no straight/flush possible; hole cards decide.
  const board = [
    card(2, 'spades'),
    card(3, 'hearts'),
    card(5, 'diamonds'),
    card(7, 'clubs'),
    card(9, 'spades'),
  ];
  const hands = new Map<string, EvaluatedHand>([
    ['a', hand([card(14, 'hearts'), card(13, 'hearts')], board)], // A-high
    ['b', hand([card(12, 'hearts'), card(11, 'hearts')], board)], // Q-high
    ['c', hand([card(12, 'diamonds'), card(11, 'diamonds')], board)], // Q-high, tied with b
  ]);
  const pots = computePots(players([['a', 300], ['b', 1000], ['c', 1000]]));
  const { payouts, awards } = awardPots(pots, hands, ['a', 'b', 'c'], 0);
  assert.deepEqual(awards[0].winnerIds, ['a']);
  assert.deepEqual(awards[0].payouts, [{ playerId: 'a', amount: 900 }]);
  assert.deepEqual(awards[1].winnerIds, ['b', 'c']);
  assert.deepEqual(
    [...payouts.entries()].sort(),
    [['a', 900], ['b', 700], ['c', 700]],
  );
  assert.equal(verifyConservation(players([['a', 300], ['b', 1000], ['c', 1000]]), pots, payouts), true);
});

test('awardPots: uncalled bet returns to the bettor on top of the main pot', () => {
  const board = [
    card(2, 'spades'),
    card(3, 'hearts'),
    card(5, 'diamonds'),
    card(7, 'clubs'),
    card(9, 'spades'),
  ];
  const hands = new Map<string, EvaluatedHand>([
    // b has the best hand and wins the contested pot; a still gets the
    // 1000 nobody could call back.
    ['a', hand([card(8, 'hearts'), card(4, 'hearts')], board)],
    ['b', hand([card(14, 'hearts'), card(13, 'hearts')], board)],
    ['c', hand([card(12, 'hearts'), card(11, 'hearts')], board)],
  ]);
  const pots = computePots(players([['a', 2000], ['b', 1000], ['c', 1000]]));
  const { payouts } = awardPots(pots, hands, ['a', 'b', 'c'], 0);
  assert.deepEqual(
    [...payouts.entries()].sort(),
    [['a', 1000], ['b', 3000]],
  );
});

test('awardPots: needs a hand for every eligible player', () => {
  const pots = computePots(players([['a', 1000], ['b', 1000]]));
  assert.throws(
    () =>
      awardPots(pots, new Map([['a', { category: 'pair', tiebreakers: [14, 13, 12, 11] }]])),
    (e: unknown) => {
      assert.ok(e instanceof PotError);
      assert.equal(e.code, 'missing_hand');
      return true;
    },
  );
});

test('conservation: random legal hands never create or lose chips', () => {
  // Deterministic LCG so the test is stable.
  let seed = 20261205;
  const nextInt = (max: number): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % max;
  };
  for (let handNo = 0; handNo < 50; handNo++) {
    const n = 2 + nextInt(5); // 2..6 players
    const ids = Array.from({ length: n }, (_, i) => `p${i + 1}`);
    const input = ids.map((id) => {
      const contributed = nextInt(21) * 50; // multiples of 50
      return { id, contributed, folded: false };
    });
    // The biggest contributor stays unfolded, so every layer has an
    // eligible player (as in a legal hand).
    const maxIdx = input.reduce((best, p, i) => (p.contributed > input[best].contributed ? i : best), 0);
    input.forEach((p, i) => {
      p.folded = i !== maxIdx && nextInt(2) === 0;
    });
    const pots = computePots(input);
    assert.equal(
      pots.reduce((sum, p) => sum + p.amount, 0),
      totalContributed(input),
      `hand ${handNo}: pots must add up to contributions`,
    );
    // Random hands for the eligible players.
    const hands = new Map<string, EvaluatedHand>();
    const categories = ['high-card', 'pair', 'two-pair', 'straight', 'flush'] as const;
    for (const p of input) {
      if (p.folded) continue;
      hands.set(p.id, {
        category: categories[nextInt(categories.length)],
        tiebreakers: [2 + nextInt(13), 2 + nextInt(13)],
      });
    }
    // Eligible players are exactly the unfolded contributors.
    const { payouts } = awardPots(pots, hands, ids, nextInt(n));
    assert.equal(
      verifyConservation(input, pots, payouts),
      true,
      `hand ${handNo}: payouts must equal contributions`,
    );
    for (const amount of payouts.values()) assert.ok(amount >= 0);
  }
});

/** Play a pre-flop round: short stack all-in, then a raise and a call. */
function playedPreFlop(): BettingRoundState {
  let state = createBettingRound({
    street: 'pre-flop',
    players: [
      { id: 'p1', chips: 300 },
      { id: 'p2', chips: 10_000 },
      { id: 'p3', chips: 10_000 },
    ],
    dealerIndex: 0,
    smallBlind: SB,
    bigBlind: BB,
  });
  // Dealer p1, SB p2 (50), BB p3 (100), UTG is p1.
  state = applyAction(state, 'p1', { type: 'all-in' }); // p1 all-in for 300 total
  state = applyAction(state, 'p2', { type: 'raise', amount: 1000 });
  state = applyAction(state, 'p3', { type: 'call' });
  assert.equal(state.complete, true);
  return state;
}

test('potsFromBettingRound: builds side pots from a real betting round', () => {
  const preFlop = playedPreFlop();
  const { contributions, pots } = potsFromBettingRound(preFlop);
  assert.deepEqual(
    [...contributions.entries()],
    [['p1', 300], ['p2', 1000], ['p3', 1000]],
  );
  assert.deepEqual(pots, [
    { amount: 900, eligiblePlayerIds: ['p1', 'p2', 'p3'] },
    { amount: 1400, eligiblePlayerIds: ['p2', 'p3'] },
  ]);
  assert.equal(preFlop.pot, 2300);
});

test('accumulateStreetBets: contributions carry across streets', () => {
  const preFlop = playedPreFlop();
  const prior = accumulateStreetBets(new Map(), preFlop);
  let flop = advanceStreet(preFlop, 'flop');
  // p1 is all-in; p2 acts first after the button.
  flop = applyAction(flop, 'p2', { type: 'bet', amount: 500 });
  flop = applyAction(flop, 'p3', { type: 'call' });
  assert.equal(flop.complete, true);
  const { contributions, pots } = potsFromBettingRound(flop, prior);
  assert.deepEqual(
    [...contributions.entries()],
    [['p1', 300], ['p2', 1500], ['p3', 1500]],
  );
  assert.deepEqual(pots, [
    { amount: 900, eligiblePlayerIds: ['p1', 'p2', 'p3'] },
    { amount: 2400, eligiblePlayerIds: ['p2', 'p3'] },
  ]);
  assert.equal(
    verifyConservation(
      [...contributions.entries()].map(([id, contributed]) => ({
        id,
        contributed,
        folded: false,
      })),
      pots,
      new Map([['p1', 300], ['p2', 1500], ['p3', 1500]]),
    ),
    true,
  );
});
