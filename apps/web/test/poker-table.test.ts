/**
 * WS-04 — unit tests for the poker table UI helpers
 * (`apps/web/src/lib/poker-table.ts`). Pure functions only: no React,
 * no Socket.IO, run with plain `node --test`.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  deriveActionPanel,
  displayName,
  formatCard,
  isBettingPhase,
  isRedSuit,
  phaseLabel,
  rankLabel,
  seatPosition,
  suitSymbol,
  turnRemainingMs,
  type PublicHandView,
} from '../src/lib/poker-table.ts';

function handView(overrides: Partial<PublicHandView> = {}): PublicHandView {
  return {
    phase: 'pre-flop',
    handNumber: 1,
    dealerIndex: 0,
    smallBlind: 100,
    bigBlind: 200,
    players: [
      { id: 'a', chips: 9800, folded: false, allIn: false, contributed: 200, bet: 200, hasHoleCards: true },
      { id: 'b', chips: 9800, folded: false, allIn: false, contributed: 200, bet: 200, hasHoleCards: true },
      { id: 'c', chips: 10000, folded: false, allIn: false, contributed: 0, bet: 0, hasHoleCards: true },
    ],
    board: [],
    pot: 400,
    pots: [{ amount: 400, eligiblePlayerIds: ['a', 'b', 'c'] }],
    toActPlayerId: 'c',
    showdown: null,
    winnerId: null,
    payouts: [],
    eliminatedPlayerIds: [],
    ...overrides,
  };
}

describe('formatCard / rankLabel / suitSymbol', () => {
  it('formats aces, faces and numbers with the right suit', () => {
    assert.equal(formatCard({ rank: 14, suit: 'spades' }), 'A♠');
    assert.equal(formatCard({ rank: 13, suit: 'hearts' }), 'K♥');
    assert.equal(formatCard({ rank: 12, suit: 'diamonds' }), 'Q♦');
    assert.equal(formatCard({ rank: 11, suit: 'clubs' }), 'J♣');
    assert.equal(formatCard({ rank: 10, suit: 'spades' }), '10♠');
    assert.equal(formatCard({ rank: 2, suit: 'clubs' }), '2♣');
  });

  it('marks red suits and labels ranks', () => {
    assert.equal(isRedSuit('hearts'), true);
    assert.equal(isRedSuit('diamonds'), true);
    assert.equal(isRedSuit('spades'), false);
    assert.equal(isRedSuit('clubs'), false);
    assert.equal(suitSymbol('diamonds'), '♦');
    assert.equal(rankLabel(14), 'A');
    assert.equal(rankLabel(9), '9');
  });
});

describe('phaseLabel / isBettingPhase', () => {
  it('labels every phase and flags the betting streets', () => {
    assert.equal(phaseLabel('pre-flop'), 'Pre-flop');
    assert.equal(phaseLabel('flop'), 'Flop');
    assert.equal(phaseLabel('turn'), 'Turn');
    assert.equal(phaseLabel('river'), 'River');
    assert.equal(phaseLabel('showdown'), 'Showdown');
    assert.equal(phaseLabel('hand-completed'), 'Hand completed');
    for (const phase of ['pre-flop', 'flop', 'turn', 'river'] as const) {
      assert.equal(isBettingPhase(phase), true);
    }
    for (const phase of ['waiting', 'showdown', 'hand-completed', 'next-hand'] as const) {
      assert.equal(isBettingPhase(phase), false);
    }
  });
});

describe('deriveActionPanel', () => {
  it('returns no actions without a hand or a viewer', () => {
    assert.equal(deriveActionPanel(null, 'c').isMyTurn, false);
    assert.equal(deriveActionPanel(handView(), null).isMyTurn, false);
  });

  it('offers call/fold/raise (no check) when facing a bet on my turn', () => {
    const panel = deriveActionPanel(handView(), 'c');
    assert.equal(panel.isMyTurn, true);
    assert.equal(panel.currentBet, 200);
    assert.equal(panel.toCall, 200);
    assert.equal(panel.canCheck, false);
    assert.equal(panel.canCall, true);
    assert.equal(panel.callAmount, 200);
    assert.equal(panel.canBet, false);
    assert.equal(panel.canRaise, true);
    assert.equal(panel.defaultRaiseTo, 400);
    assert.equal(panel.maxRaiseTo, 10000);
    assert.equal(panel.canAllIn, true);
    assert.equal(panel.allInRaiseTo, 10000);
  });

  it('offers check/bet (no call) when the street is unopened', () => {
    const view = handView({
      players: [
        { id: 'a', chips: 10000, folded: false, allIn: false, contributed: 0, bet: 0, hasHoleCards: true },
        { id: 'b', chips: 10000, folded: false, allIn: false, contributed: 0, bet: 0, hasHoleCards: true },
      ],
      toActPlayerId: 'a',
    });
    const panel = deriveActionPanel(view, 'a');
    assert.equal(panel.isMyTurn, true);
    assert.equal(panel.currentBet, 0);
    assert.equal(panel.toCall, 0);
    assert.equal(panel.canCheck, true);
    assert.equal(panel.canCall, false);
    assert.equal(panel.canBet, true);
    assert.equal(panel.minBet, 200);
    assert.equal(panel.canRaise, false);
  });

  it('caps a short call at the stack and blocks raising when all-in to call', () => {
    const view = handView({
      players: [
        { id: 'a', chips: 9800, folded: false, allIn: false, contributed: 200, bet: 200, hasHoleCards: true },
        { id: 'b', chips: 0, folded: false, allIn: false, contributed: 200, bet: 200, hasHoleCards: true },
        { id: 'c', chips: 150, folded: false, allIn: false, contributed: 0, bet: 0, hasHoleCards: true },
      ],
      toActPlayerId: 'c',
    });
    const panel = deriveActionPanel(view, 'c');
    assert.equal(panel.callAmount, 150);
    assert.equal(panel.canCall, true);
    assert.equal(panel.canRaise, false);
    assert.equal(panel.canAllIn, true);
  });

  it('offers nothing when it is not my turn, I folded, or I am all-in', () => {
    assert.equal(deriveActionPanel(handView(), 'a').isMyTurn, false);
    const folded = handView({
      players: [
        { id: 'a', chips: 9800, folded: false, allIn: false, contributed: 200, bet: 200, hasHoleCards: true },
        { id: 'b', chips: 9800, folded: true, allIn: false, contributed: 200, bet: 200, hasHoleCards: true },
        { id: 'c', chips: 10000, folded: false, allIn: false, contributed: 0, bet: 0, hasHoleCards: true },
      ],
      toActPlayerId: 'b',
    });
    assert.equal(deriveActionPanel(folded, 'b').isMyTurn, false);
    const allIn = handView({
      players: [
        { id: 'a', chips: 0, folded: false, allIn: true, contributed: 10000, bet: 200, hasHoleCards: true },
        { id: 'b', chips: 9800, folded: false, allIn: false, contributed: 200, bet: 200, hasHoleCards: true },
        { id: 'c', chips: 10000, folded: false, allIn: false, contributed: 0, bet: 0, hasHoleCards: true },
      ],
      toActPlayerId: 'a',
    });
    assert.equal(deriveActionPanel(allIn, 'a').isMyTurn, false);
  });

  it('offers nothing outside betting phases', () => {
    assert.equal(deriveActionPanel(handView({ phase: 'showdown' }), 'c').isMyTurn, false);
    assert.equal(deriveActionPanel(handView({ phase: 'hand-completed' }), 'c').isMyTurn, false);
    assert.equal(deriveActionPanel(handView({ phase: 'waiting' }), 'c').isMyTurn, false);
  });
});

describe('turnRemainingMs', () => {
  it('counts down from the anchor server time and clamps at zero', () => {
    const now = Date.now();
    // Anchor 5s ago on the server clock, no offset: 15s left of 20s.
    assert.ok(Math.abs(turnRemainingMs(now - 5000, 0) - 15000) < 250);
    // Anchor in the past beyond the timeout: 0, never negative.
    assert.equal(turnRemainingMs(now - 30000, 0), 0);
    // A server clock 10s ahead of the browser shifts the deadline.
    assert.ok(Math.abs(turnRemainingMs(now - 5000, 10000) - 5000) < 250);
  });
});

describe('seatPosition', () => {
  it('puts the first seat at the bottom centre and spreads the rest', () => {
    const first = seatPosition(0, 5);
    assert.equal(first.left, 50);
    assert.ok(first.top > 85, `bottom seat top=${first.top}`);
    const positions = [0, 1, 2, 3, 4].map((i) => seatPosition(i, 5));
    const xs = new Set(positions.map((p) => Math.round(p.left)));
    assert.ok(xs.size > 1, 'seats spread horizontally');
    for (const p of positions) {
      assert.ok(p.left >= 0 && p.left <= 100);
      assert.ok(p.top >= 0 && p.top <= 100);
    }
    assert.deepEqual(seatPosition(0, 1), { left: 50, top: 88 });
  });
});

describe('displayName', () => {
  it('shows nickname in parentheses and falls back for unknown players', () => {
    assert.equal(displayName({ fullName: 'Alice Nguyen', nickname: 'ali' }), 'Alice Nguyen (ali)');
    assert.equal(displayName({ fullName: 'Bob Tran', nickname: null }), 'Bob Tran');
    assert.equal(displayName(null), 'Unknown player');
  });
});
