import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyTimeout,
  createTimerForTurn,
  createTurnTimer,
  extendTimer,
  fallbackActionForTurn,
  isTimedOut,
  timeRemainingMs,
  TimerError,
  TURN_EXTENSION_MS,
  TURN_TIMEOUT_MS,
  type TurnTimer,
} from '../src/timer.ts';
import {
  applyHandAction,
  completeHand,
  createHand,
  createWaitingHand,
  startNextHand,
  type HandState,
} from '../src/hand.ts';
import { cardEquals, createDeck, type Card } from '../src/cards.ts';

const SB = 50;
const BB = 100;
const T0 = 1_000_000;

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

function threePlayerHand(): HandState {
  return createHand({
    players: [
      { id: 'a', chips: 10000 },
      { id: 'b', chips: 10000 },
      { id: 'c', chips: 10000 },
    ],
    dealerIndex: 0,
    smallBlind: SB,
    bigBlind: BB,
  });
}

// ---------------------------------------------------------------------------
// Timer construction
// ---------------------------------------------------------------------------

test('TURN_TIMEOUT_MS is 20 seconds, extension is 10 seconds', () => {
  assert.equal(TURN_TIMEOUT_MS, 20_000);
  assert.equal(TURN_EXTENSION_MS, 10_000);
});

test('createTurnTimer sets the deadline now + timeout', () => {
  const timer = createTurnTimer('a', 1, 'pre-flop', T0);
  assert.equal(timer.playerId, 'a');
  assert.equal(timer.handNumber, 1);
  assert.equal(timer.street, 'pre-flop');
  assert.equal(timer.startedAtMs, T0);
  assert.equal(timer.deadlineMs, T0 + 20_000);
  assert.equal(timer.timeoutMs, 20_000);
  assert.equal(timeRemainingMs(timer, T0), 20_000);
  assert.equal(isTimedOut(timer, T0), false);
});

test('createTurnTimer accepts a custom timeout; rejects non-positive timeouts', () => {
  const timer = createTurnTimer('a', 1, 'flop', T0, { timeoutMs: 5000 });
  assert.equal(timer.timeoutMs, 5000);
  assert.equal(timer.deadlineMs, T0 + 5000);
  assert.throws(() => createTurnTimer('a', 1, 'flop', T0, { timeoutMs: 0 }), (e: unknown) => {
    assert.ok(e instanceof TimerError);
    assert.equal(e.code, 'invalid_timeout');
    return true;
  });
  assert.throws(() => createTurnTimer('a', 1, 'flop', T0, { timeoutMs: -100 }), TimerError);
});

test('timeRemainingMs clamps at 0 and isTimedOut fires at the deadline', () => {
  const timer = createTurnTimer('a', 1, 'pre-flop', T0);
  assert.equal(timeRemainingMs(timer, T0 + 19_999), 1);
  assert.equal(isTimedOut(timer, T0 + 19_999), false);
  assert.equal(timeRemainingMs(timer, T0 + 20_000), 0);
  assert.equal(isTimedOut(timer, T0 + 20_000), true);
  assert.equal(timeRemainingMs(timer, T0 + 60_000), 0);
  assert.equal(isTimedOut(timer, T0 + 60_000), true);
});

test('extendTimer moves the deadline later without mutating the original', () => {
  const timer = createTurnTimer('a', 1, 'pre-flop', T0);
  const extended = extendTimer(timer);
  assert.equal(extended.deadlineMs, T0 + 30_000);
  assert.equal(extended.timeoutMs, 30_000);
  assert.equal(timer.deadlineMs, T0 + 20_000);
  assert.equal(isTimedOut(extended, T0 + 20_000), false);
  assert.equal(isTimedOut(extended, T0 + 30_000), true);
  assert.equal(timeRemainingMs(extendTimer(timer, 5000), T0 + 20_000), 5000);
  assert.throws(() => extendTimer(timer, 0), TimerError);
});

// ---------------------------------------------------------------------------
// Timer for the current turn
// ---------------------------------------------------------------------------

test('createTimerForTurn follows the player to act; null when no betting is live', () => {
  const state = threePlayerHand();
  // Dealer 0, SB b, BB c — UTG a acts first pre-flop.
  const timer = createTimerForTurn(state, T0);
  assert.ok(timer !== null);
  assert.equal(timer.playerId, 'a');
  assert.equal(timer.handNumber, 1);
  assert.equal(timer.street, 'pre-flop');
  assert.equal(timer.deadlineMs, T0 + 20_000);

  const waiting = createWaitingHand({
    players: [
      { id: 'a', chips: 10000 },
      { id: 'b', chips: 10000 },
    ],
    dealerIndex: 0,
    smallBlind: SB,
    bigBlind: BB,
  });
  assert.equal(createTimerForTurn(waiting, T0), null);
});

test('fallbackActionForTurn is fold facing a bet, check when no bet is on the table', () => {
  const state = threePlayerHand();
  // UTG a faces the BB: check is not legal.
  assert.deepEqual(fallbackActionForTurn(state), { type: 'fold' });

  // a calls, b calls, c checks -> flop, no bet on the table.
  const flop = play(state, [
    ['a', 'call'],
    ['b', 'call'],
    ['c', 'check'],
  ]);
  assert.equal(flop.phase, 'flop');
  assert.equal(flop.board.length, 3);
  // First to act on the flop is b (seat after the button).
  assert.equal(flop.betting?.toActIndex, 1);
  assert.deepEqual(fallbackActionForTurn(flop), { type: 'check' });

  const waiting = createWaitingHand({
    players: [
      { id: 'a', chips: 10000 },
      { id: 'b', chips: 10000 },
    ],
    dealerIndex: 0,
    smallBlind: SB,
    bigBlind: BB,
  });
  assert.equal(fallbackActionForTurn(waiting), null);
});

// ---------------------------------------------------------------------------
// applyTimeout
// ---------------------------------------------------------------------------

test('applyTimeout before the deadline is a no-op and leaves the state untouched', () => {
  const state = threePlayerHand();
  const timer = createTimerForTurn(state, T0) as TurnTimer;
  const result = applyTimeout(state, timer, T0 + 19_999);
  assert.equal(result.timedOut, false);
  assert.equal(result.reason, 'not_timed_out');
  assert.equal(result.playerId, null);
  assert.equal(result.action, null);
  assert.equal(result.state, state);
});

test('applyTimeout at the deadline auto-folds UTG facing a bet', () => {
  const state = threePlayerHand();
  const timer = createTimerForTurn(state, T0) as TurnTimer;
  const result = applyTimeout(state, timer, T0 + 20_000);
  assert.equal(result.timedOut, true);
  assert.equal(result.playerId, 'a');
  assert.deepEqual(result.action, { type: 'fold' });
  assert.equal(result.reason, undefined);
  assert.notEqual(result.state, state);
  // a folded; b is now to act and a keeps the chips they had.
  assert.equal(result.state.players[0].folded, true);
  assert.equal(result.state.players[0].chips, 10000);
  assert.equal(result.state.betting?.toActIndex, 1);
  assert.equal(result.state.phase, 'pre-flop');
});

test('applyTimeout auto-checks on the flop when no bet is on the table', () => {
  const flop = play(threePlayerHand(), [
    ['a', 'call'],
    ['b', 'call'],
    ['c', 'check'],
  ]);
  const timer = createTimerForTurn(flop, T0) as TurnTimer;
  assert.equal(timer.playerId, 'b');
  const result = applyTimeout(flop, timer, T0 + 20_000);
  assert.equal(result.timedOut, true);
  assert.equal(result.playerId, 'b');
  assert.deepEqual(result.action, { type: 'check' });
  // Still the flop, now c is to act.
  assert.equal(result.state.phase, 'flop');
  assert.equal(result.state.betting?.toActIndex, 2);
  assert.equal(result.state.players[1].folded, false);
});

test('a stale timer never fires: wrong player, wrong street, wrong hand', () => {
  const state = threePlayerHand();
  // Timer for b while a is to act.
  const wrongPlayer = createTurnTimer('b', 1, 'pre-flop', T0);
  const r1 = applyTimeout(state, wrongPlayer, T0 + 20_000);
  assert.equal(r1.timedOut, false);
  assert.equal(r1.reason, 'stale_timer');
  assert.equal(r1.state, state);

  // Turn moves on: a calls, now b is to act — a's timer is stale.
  const afterCall = applyHandAction(state, 'a', { type: 'call' });
  const oldTimer = createTurnTimer('a', 1, 'pre-flop', T0);
  const r2 = applyTimeout(afterCall, oldTimer, T0 + 20_000);
  assert.equal(r2.timedOut, false);
  assert.equal(r2.reason, 'stale_timer');

  // Street moves on: a pre-flop timer applied on the flop is stale.
  const flop = play(state, [
    ['a', 'call'],
    ['b', 'call'],
    ['c', 'check'],
  ]);
  const preFlopTimer = createTurnTimer('b', 1, 'pre-flop', T0);
  const r3 = applyTimeout(flop, preFlopTimer, T0 + 20_000);
  assert.equal(r3.timedOut, false);
  assert.equal(r3.reason, 'stale_timer');

  // Hand moves on: a hand-1 timer applied to hand 2 is stale.
  const completed = play(threePlayerHand(), [
    ['a', 'fold'],
    ['b', 'fold'],
  ]);
  assert.equal(completed.phase, 'hand-completed');
  const next = startNextHand(completed);
  const hand2 = createHand({
    players: next.players.map((p) => ({ id: p.id, chips: p.chips })),
    dealerIndex: next.dealerIndex,
    smallBlind: SB,
    bigBlind: BB,
    handNumber: next.handNumber,
  });
  const hand1Timer = createTurnTimer('a', 1, 'pre-flop', T0);
  const r4 = applyTimeout(hand2, hand1Timer, T0 + 20_000);
  assert.equal(r4.timedOut, false);
  assert.equal(r4.reason, 'stale_timer');
});

test('applyTimeout after the hand ends is a no-op (no_turn)', () => {
  const completed = play(threePlayerHand(), [
    ['a', 'fold'],
    ['b', 'fold'],
  ]);
  assert.equal(completed.phase, 'hand-completed');
  assert.equal(completed.winnerId, 'c');
  const timer = createTurnTimer('c', 1, 'pre-flop', T0);
  const result = applyTimeout(completed, timer, T0 + 20_000);
  assert.equal(result.timedOut, false);
  assert.equal(result.reason, 'no_turn');
  assert.equal(result.state, completed);
});

test('timeouts can play a whole street: three auto-checks deal the turn', () => {
  let state = play(threePlayerHand(), [
    ['a', 'call'],
    ['b', 'call'],
    ['c', 'check'],
  ]);
  assert.equal(state.phase, 'flop');
  for (const expectedPlayer of ['b', 'c', 'a']) {
    const timer = createTimerForTurn(state, T0) as TurnTimer;
    assert.equal(timer.playerId, expectedPlayer);
    const result = applyTimeout(state, timer, T0 + 20_000);
    assert.equal(result.timedOut, true);
    assert.deepEqual(result.action, { type: 'check' });
    state = result.state;
  }
  // Betting completed on the flop: the turn is dealt, b acts first.
  assert.equal(state.phase, 'turn');
  assert.equal(state.board.length, 4);
  assert.equal(state.betting?.toActIndex, 1);
});

test('timeouts can end a hand early: two auto-folds leave the BB the pot', () => {
  let state = threePlayerHand();
  for (const expectedPlayer of ['a', 'b']) {
    const timer = createTimerForTurn(state, T0) as TurnTimer;
    assert.equal(timer.playerId, expectedPlayer);
    const result = applyTimeout(state, timer, T0 + 20_000);
    assert.equal(result.timedOut, true);
    assert.deepEqual(result.action, { type: 'fold' });
    state = result.state;
  }
  assert.equal(state.phase, 'hand-completed');
  assert.equal(state.winnerId, 'c');
  assert.equal(state.board.length, 0);
  // c posted the BB (100) and takes the 150 pot: 9900 + 150.
  assert.deepEqual(state.payouts, [{ playerId: 'c', amount: 150 }]);
  assert.equal(state.players[2].chips, 10050);
  assert.deepEqual(state.eliminatedPlayerIds, []);
});

// ---------------------------------------------------------------------------
// Elimination through timeouts
// ---------------------------------------------------------------------------

test('a short stack that loses at showdown is eliminated; timeouts drove the hand', () => {
  // Deal order (clockwise from after the button, two rounds, then
  // burn + flop + burn + turn + burn + river):
  // a gets AA, b gets KK, c (short stack, BB 100 = all-in) gets 23.
  // Board 4-8-9-J-Q: no straight/flush for anyone, aces win.
  const deck = rigDeck([
    C(13, 'spades'), C(2, 'clubs'), C(14, 'spades'), // b1, c1, a1
    C(13, 'hearts'), C(3, 'diamonds'), C(14, 'hearts'), // b2, c2, a2
    C(7, 'clubs'), // burn
    C(4, 'spades'), C(8, 'hearts'), C(9, 'diamonds'), // flop
    C(7, 'spades'), // burn
    C(11, 'clubs'), // turn
    C(7, 'hearts'), // burn
    C(12, 'spades'), // river
  ]);
  let state = createHand({
    players: [
      { id: 'a', chips: 10000 },
      { id: 'b', chips: 10000 },
      { id: 'c', chips: 100 },
    ],
    dealerIndex: 0,
    smallBlind: SB,
    bigBlind: BB,
    deck,
  });
  // c posted the BB (100) and is all-in; a and b call 100 each.
  state = play(state, [
    ['a', 'call'],
    ['b', 'call'],
  ]);
  assert.equal(state.phase, 'flop');
  // From here every live turn is a check: drive the whole hand with
  // timeouts only, street by street.
  let guard = 0;
  while (state.phase !== 'showdown' && state.phase !== 'hand-completed') {
    const timer = createTimerForTurn(state, T0);
    assert.ok(timer !== null, `expected a live turn in phase ${state.phase}`);
    const result = applyTimeout(state, timer, T0 + 20_000);
    assert.equal(result.timedOut, true, `timeout should fire in phase ${state.phase}`);
    assert.deepEqual(result.action, { type: 'check' });
    state = result.state;
    assert.ok(++guard < 20, 'hand did not finish');
  }
  assert.equal(state.phase, 'showdown');
  // No aggression on the river: reveal starts clockwise from the button.
  assert.deepEqual(
    state.showdown?.results.map((r) => r.playerId),
    ['b', 'c', 'a'],
  );
  const aResult = state.showdown?.results.find((r) => r.playerId === 'a');
  assert.equal(aResult?.payout, 300);
  // c lost their last 100 chips at showdown: eliminated.
  assert.deepEqual(state.eliminatedPlayerIds, ['c']);
  assert.equal(state.players[2].chips, 0);
  assert.equal(state.players[0].chips, 10200);
  assert.equal(state.players[1].chips, 9900);
  // Chips are conserved across the hand.
  assert.equal(
    state.players.reduce((sum, p) => sum + p.chips, 0),
    20100,
  );
  // The eliminated player leaves the table on the next hand.
  const next = startNextHand(completeHand(state));
  assert.equal(next.phase, 'next-hand');
  assert.equal(next.handNumber, 2);
  assert.deepEqual(next.players.map((p) => p.id), ['a', 'b']);
  assert.deepEqual(next.eliminatedPlayerIds, ['c']);
});
