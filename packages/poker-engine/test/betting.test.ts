import test from 'node:test';
import assert from 'node:assert/strict';
import {
  advanceStreet,
  applyAction,
  BettingError,
  createBettingRound,
  isStreetComplete,
  legalActions,
  streetPot,
  validateAction,
  type BettingAction,
  type BettingRoundState,
} from '../src/betting.ts';

const SB = 50;
const BB = 100;

function round(
  street: Parameters<typeof createBettingRound>[0]['street'] = 'pre-flop',
  chips = [10_000, 10_000, 10_000],
  dealerIndex = 0,
) {
  return createBettingRound({
    street,
    players: chips.map((c, i) => ({ id: `p${i + 1}`, chips: c })),
    dealerIndex,
    smallBlind: SB,
    bigBlind: BB,
  });
}

/** Player currently to act. */
function toAct(state: BettingRoundState): string {
  assert.notEqual(state.toActIndex, null, 'expected someone to act');
  return state.players[state.toActIndex as number].id;
}

function act(state: BettingRoundState, playerId: string, action: BettingAction) {
  return applyAction(state, playerId, action);
}

function assertRejects(
  state: BettingRoundState,
  playerId: string,
  action: BettingAction,
  code: string,
) {
  const before = structuredClone(state);
  const error = validateAction(state, playerId, action);
  assert.ok(error instanceof BettingError, `expected a BettingError for ${action.type}`);
  assert.equal(error?.code, code, `wrong code for ${action.type}`);
  assert.throws(() => applyAction(state, playerId, action), (e: unknown) => {
    assert.ok(e instanceof BettingError && e.code === code);
    return true;
  });
  // Illegal action leaves the state untouched.
  assert.deepEqual(state, before, 'illegal action changed the state');
}

// --- Pre-flop -----------------------------------------------------------

test('pre-flop: blinds posted, UTG acts first', () => {
  const s = round();
  assert.equal(s.players[1].bet, SB); // SB: first seat after the button
  assert.equal(s.players[2].bet, BB); // BB: next seat
  assert.equal(s.players[0].bet, 0);
  assert.equal(s.currentBet, BB);
  assert.equal(s.minRaise, BB);
  assert.equal(s.pot, SB + BB);
  assert.equal(toAct(s), 'p1'); // dealer is UTG with 3 players
  assert.equal(isStreetComplete(s), false);
});

test('pre-flop: UTG cannot check facing the big blind', () => {
  const s = round();
  assertRejects(s, 'p1', { type: 'check' }, 'illegal_check');
  assert.deepEqual(
    legalActions(s, 'p1').map((a) => a.type),
    ['fold', 'call', 'raise', 'all-in'],
  );
  const called = act(s, 'p1', { type: 'call' });
  assert.equal(called.players[0].bet, BB);
  assert.equal(called.players[0].chips, 10_000 - BB);
  assert.equal(toAct(called), 'p2'); // SB to act
});

test('pre-flop: min-raise is to twice the big blind', () => {
  const s = round();
  assertRejects(s, 'p1', { type: 'raise', amount: 150 }, 'raise_too_small');
  assertRejects(s, 'p1', { type: 'raise', amount: 100 }, 'raise_too_small');
  assertRejects(s, 'p1', { type: 'raise', amount: 10_000 + 100 }, 'amount_exceeds_stack');
  const raised = act(s, 'p1', { type: 'raise', amount: 200 });
  assert.equal(raised.currentBet, 200);
  assert.equal(raised.minRaise, 100);
  // SB now faces 200: call is 150 more, next min-raise is to 300.
  const sbActions = legalActions(raised, 'p2');
  assert.equal(sbActions.find((a) => a.type === 'call')?.amount, 150);
  assert.equal(sbActions.find((a) => a.type === 'raise')?.amount, 300);
  assert.equal(sbActions.find((a) => a.type === 'raise')?.maxAmount, 10_000);
});

test('pre-flop: big blind gets the option after limps', () => {
  let s = round();
  s = act(s, 'p1', { type: 'call' });
  s = act(s, 'p2', { type: 'call' }); // SB completes
  assert.equal(toAct(s), 'p3'); // BB to act
  assert.deepEqual(
    legalActions(s, 'p3').map((a) => a.type),
    ['fold', 'check', 'raise', 'all-in'],
  );
  s = act(s, 'p3', { type: 'check' });
  assert.equal(s.complete, true);
  assert.equal(s.toActIndex, null);
  assert.equal(streetPot(s), 300);
});

test('pre-flop: raise reopens the betting for everyone', () => {
  let s = round();
  s = act(s, 'p1', { type: 'call' });
  s = act(s, 'p2', { type: 'call' });
  s = act(s, 'p3', { type: 'raise', amount: 300 }); // BB raises
  assert.equal(toAct(s), 'p1');
  // UTG may re-raise (min to 500) or call 200 more.
  assert.equal(legalActions(s, 'p1').find((a) => a.type === 'raise')?.amount, 500);
  s = act(s, 'p1', { type: 'call' });
  s = act(s, 'p2', { type: 'call' });
  assert.equal(s.complete, true);
  assert.equal(streetPot(s), 900);
});

test('pre-flop: everyone folds to the big blind', () => {
  let s = round();
  s = act(s, 'p1', { type: 'fold' });
  s = act(s, 'p2', { type: 'fold' });
  assert.equal(s.complete, true);
  assert.equal(s.players.filter((p) => !p.folded).length, 1);
  assert.equal(s.pot, SB + BB);
});

test('pre-flop: acting out of turn and unknown players are rejected', () => {
  const s = round();
  assertRejects(s, 'p2', { type: 'call' }, 'not_your_turn');
  assertRejects(s, 'p9', { type: 'call' }, 'player_not_found');
  assertRejects(s, 'p1', { type: 'bet', amount: 200 }, 'illegal_bet');
  assertRejects(s, 'p1', { type: 'call', amount: 100 }, 'invalid_amount');
  assertRejects(s, 'p1', { type: 'dance' as 'call' }, 'unknown_action');
});

test('pre-flop heads-up: dealer posts the big blind, small blind acts first', () => {
  const s = round('pre-flop', [10_000, 10_000], 0);
  assert.equal(s.players[1].bet, SB);
  assert.equal(s.players[0].bet, BB);
  assert.equal(toAct(s), 'p2');
  const raised = act(s, 'p2', { type: 'raise', amount: 300 });
  assert.equal(toAct(raised), 'p1'); // dealer/BB to respond
  const called = act(raised, 'p1', { type: 'call' });
  assert.equal(called.complete, true);
});

test('pre-flop: short-stacked blind posts all-in and is skipped', () => {
  const s = round('pre-flop', [10_000, 40, 10_000], 0);
  assert.equal(s.players[1].bet, 40);
  assert.equal(s.players[1].allIn, true);
  assert.equal(s.currentBet, BB);
  assert.equal(toAct(s), 'p1');
  const called = act(s, 'p1', { type: 'call' });
  assert.equal(toAct(called), 'p3'); // SB (all-in) is skipped, BB to act
});

test('applyAction never mutates its input', () => {
  const s = round();
  const snapshot = structuredClone(s);
  act(s, 'p1', { type: 'call' });
  assert.deepEqual(s, snapshot);
});

// --- Flop ---------------------------------------------------------------

function flopRound(): BettingRoundState {
  let s = round();
  s = act(s, 'p1', { type: 'call' });
  s = act(s, 'p2', { type: 'call' });
  s = act(s, 'p3', { type: 'check' });
  assert.equal(s.complete, true);
  return advanceStreet(s, 'flop');
}

test('flop: first to act is the first active seat after the button', () => {
  const s = flopRound();
  assert.equal(s.street, 'flop');
  assert.equal(s.currentBet, 0);
  assert.equal(s.pot, 300); // pot carries over from pre-flop
  assert.equal(streetPot(s), 0); // street bets reset
  assert.equal(toAct(s), 'p2'); // SB acts first post-flop
  assert.deepEqual(
    legalActions(s, 'p2').map((a) => a.type),
    ['fold', 'check', 'bet', 'all-in'],
  );
});

test('flop: opening bet must be at least the big blind', () => {
  const s = flopRound();
  assertRejects(s, 'p2', { type: 'bet', amount: 50 }, 'bet_too_small');
  assertRejects(s, 'p2', { type: 'raise', amount: 200 }, 'illegal_raise');
  assertRejects(s, 'p2', { type: 'call' }, 'illegal_call');
  const bet = act(s, 'p2', { type: 'bet', amount: 100 });
  assert.equal(bet.currentBet, 100);
  assert.equal(bet.minRaise, BB);
  assert.equal(toAct(bet), 'p3');
  assert.deepEqual(
    legalActions(bet, 'p3').map((a) => a.type),
    ['fold', 'call', 'raise', 'all-in'],
  );
});

test('flop: checks all round complete the street', () => {
  let s = flopRound();
  s = act(s, 'p2', { type: 'check' });
  s = act(s, 'p3', { type: 'check' });
  assert.equal(toAct(s), 'p1'); // dealer acts last post-flop
  s = act(s, 'p1', { type: 'check' });
  assert.equal(s.complete, true);
  assert.equal(streetPot(s), 0);
});

test('flop: folded players are skipped in the turn order', () => {
  let s = flopRound();
  s = act(s, 'p2', { type: 'bet', amount: 200 });
  s = act(s, 'p3', { type: 'fold' });
  assert.equal(toAct(s), 'p1');
  s = act(s, 'p1', { type: 'call' });
  assert.equal(s.complete, true);
  assert.equal(streetPot(s), 400);
});

// --- Turn ---------------------------------------------------------------

function turnRound(): BettingRoundState {
  let s = flopRound();
  s = act(s, 'p2', { type: 'check' });
  s = act(s, 'p3', { type: 'check' });
  s = act(s, 'p1', { type: 'check' });
  return advanceStreet(s, 'turn');
}

test('turn: min-raise grows with each raise', () => {
  let s = turnRound();
  s = act(s, 'p2', { type: 'bet', amount: 200 });
  // Raise to 200 + 100 (min) = 300; a raise to 400 sets the next min to 600.
  assertRejects(s, 'p3', { type: 'raise', amount: 250 }, 'raise_too_small');
  s = act(s, 'p3', { type: 'raise', amount: 400 });
  assert.equal(s.minRaise, 200);
  assert.equal(legalActions(s, 'p1').find((a) => a.type === 'raise')?.amount, 600);
  s = act(s, 'p1', { type: 'call' });
  s = act(s, 'p2', { type: 'call' });
  assert.equal(s.complete, true);
  assert.equal(streetPot(s), 1200);
});

test('turn: short all-in raise does not reopen betting for players who acted', () => {
  // p2 bets 100, p3 raises to 300, p1 calls, p2 calls — then p2 is the
  // short stack: use fresh stacks so p2 can only shove 350 total.
  let s = createBettingRound({
    street: 'turn',
    players: [
      { id: 'p1', chips: 10_000 },
      { id: 'p2', chips: 350 },
      { id: 'p3', chips: 10_000 },
    ],
    dealerIndex: 0,
    smallBlind: SB,
    bigBlind: BB,
  });
  s = act(s, 'p2', { type: 'bet', amount: 100 });
  s = act(s, 'p3', { type: 'raise', amount: 300 });
  s = act(s, 'p1', { type: 'call' });
  // p2's only move is all-in for 350 total: a short raise (50 < min 200).
  s = act(s, 'p2', { type: 'all-in' });
  assert.equal(s.currentBet, 350);
  assert.equal(s.minRaise, 200); // unchanged by the short all-in
  // p3 already acted: may call the extra 50 or fold, but NOT raise.
  assert.deepEqual(
    legalActions(s, 'p3').map((a) => a.type),
    ['fold', 'call'],
  );
  assertRejects(s, 'p3', { type: 'raise', amount: 550 }, 'illegal_raise');
  s = act(s, 'p3', { type: 'call' });
  assert.equal(toAct(s), 'p1');
  // p1 also already acted: call or fold only.
  assert.deepEqual(
    legalActions(s, 'p1').map((a) => a.type),
    ['fold', 'call'],
  );
  s = act(s, 'p1', { type: 'call' });
  assert.equal(s.complete, true);
  assert.equal(streetPot(s), 1050);
});

test('turn: a player who has not acted yet may still raise after a short all-in', () => {
  // Turn order (dealer p1): p2, p3, p4, then p1. p4 is the short stack:
  // after p2 bets and p3 raises, p4's all-in to 350 is short — and p1,
  // who has not acted at all this street, may still raise.
  let s = createBettingRound({
    street: 'turn',
    players: [
      { id: 'p1', chips: 10_000 },
      { id: 'p2', chips: 10_000 },
      { id: 'p3', chips: 10_000 },
      { id: 'p4', chips: 350 },
    ],
    dealerIndex: 0,
    smallBlind: SB,
    bigBlind: BB,
  });
  s = act(s, 'p2', { type: 'bet', amount: 100 });
  s = act(s, 'p3', { type: 'raise', amount: 300 });
  s = act(s, 'p4', { type: 'all-in' }); // short raise to 350
  assert.equal(s.currentBet, 350);
  assert.equal(s.minRaise, 200);
  assert.equal(toAct(s), 'p1');
  // p1 never acted: raise is open, min to 350 + 200 = 550.
  assert.equal(legalActions(s, 'p1').find((a) => a.type === 'raise')?.amount, 550);
  s = act(s, 'p1', { type: 'raise', amount: 600 }); // full raise reopens
  assert.equal(s.minRaise, 250);
  assert.equal(legalActions(s, 'p2').find((a) => a.type === 'raise')?.amount, 850);
  s = act(s, 'p2', { type: 'call' });
  s = act(s, 'p3', { type: 'call' });
  assert.equal(s.complete, true);
});

test('turn: all-in call for less than the bet is legal', () => {
  let s = createBettingRound({
    street: 'turn',
    players: [
      { id: 'p1', chips: 10_000 },
      { id: 'p2', chips: 150 },
      { id: 'p3', chips: 10_000 },
    ],
    dealerIndex: 0,
    smallBlind: SB,
    bigBlind: BB,
  });
  s = act(s, 'p2', { type: 'bet', amount: 100 });
  s = act(s, 'p3', { type: 'raise', amount: 300 });
  s = act(s, 'p1', { type: 'call' });
  // p2 has 50 left and faces 200 more: all-in call. The street is over:
  // p3 and p1 already matched 300, and p2 is now all-in.
  s = act(s, 'p2', { type: 'all-in' });
  assert.equal(s.players[1].bet, 150);
  assert.equal(s.players[1].allIn, true);
  assert.equal(s.currentBet, 300); // all-in call does not raise the bet
  assert.equal(s.complete, true);
});

// --- River --------------------------------------------------------------

function riverRound(): BettingRoundState {
  let s = turnRound();
  s = act(s, 'p2', { type: 'check' });
  s = act(s, 'p3', { type: 'check' });
  s = act(s, 'p1', { type: 'check' });
  return advanceStreet(s, 'river');
}

test('river: full betting sequence then showdown-ready completion', () => {
  let s = riverRound();
  s = act(s, 'p2', { type: 'bet', amount: 500 });
  s = act(s, 'p3', { type: 'raise', amount: 1000 });
  s = act(s, 'p1', { type: 'fold' });
  s = act(s, 'p2', { type: 'call' });
  assert.equal(s.complete, true);
  assert.equal(streetPot(s), 2000);
  assert.equal(s.pot, 300 + 2000); // pre-flop 300 + river 2000
  assert.deepEqual(
    s.players.map((p) => p.chips),
    [10_000 - 100, 10_000 - 100 - 1000, 10_000 - 100 - 1000],
  );
});

test('river: all-in bet, call, and street completion with one player all-in', () => {
  let s = createBettingRound({
    street: 'river',
    players: [
      { id: 'p1', chips: 10_000 },
      { id: 'p2', chips: 800 },
      { id: 'p3', chips: 10_000 },
    ],
    dealerIndex: 0,
    smallBlind: SB,
    bigBlind: BB,
  });
  s = act(s, 'p2', { type: 'all-in' }); // all-in bet of 800
  assert.equal(s.currentBet, 800);
  assert.equal(toAct(s), 'p3');
  s = act(s, 'p3', { type: 'call' });
  s = act(s, 'p1', { type: 'call' });
  assert.equal(s.complete, true);
});

test('river: actions after completion are rejected', () => {
  let s = riverRound();
  s = act(s, 'p2', { type: 'check' });
  s = act(s, 'p3', { type: 'check' });
  s = act(s, 'p1', { type: 'check' });
  assert.equal(s.complete, true);
  assertRejects(s, 'p2', { type: 'check' }, 'round_complete');
  assert.deepEqual(legalActions(s, 'p2'), []);
});

test('river: a round with one player able to act is immediately complete', () => {
  const s = createBettingRound({
    street: 'river',
    players: [
      { id: 'p1', chips: 10_000 },
      { id: 'p2', chips: 0 },
      { id: 'p3', chips: 0 },
    ],
    dealerIndex: 0,
    smallBlind: SB,
    bigBlind: BB,
  });
  // p2 and p3 start all-in (0 chips); p1 has nobody to bet against.
  assert.equal(s.complete, true);
  assert.equal(s.toActIndex, null);
  const next = advanceStreet(s, 'river');
  assert.equal(next.complete, true);
  assert.equal(next.toActIndex, null);
});

test('advanceStreet throws on an incomplete round', () => {
  const s = round();
  assert.throws(() => advanceStreet(s, 'flop'), /completed betting round/);
});

test('createBettingRound validates its inputs', () => {
  assert.throws(() => round('pre-flop', [10_000]), /at least 2 players/);
  assert.throws(
    () =>
      createBettingRound({
        street: 'flop',
        players: [
          { id: 'p1', chips: 100 },
          { id: 'p1', chips: 100 },
        ],
        dealerIndex: 0,
        smallBlind: SB,
        bigBlind: BB,
      }),
    /duplicate player id/,
  );
  assert.throws(
    () =>
      createBettingRound({
        street: 'flop',
        players: [
          { id: 'p1', chips: 100 },
          { id: 'p2', chips: -5 },
        ],
        dealerIndex: 0,
        smallBlind: SB,
        bigBlind: BB,
      }),
    /invalid chips/,
  );
});
