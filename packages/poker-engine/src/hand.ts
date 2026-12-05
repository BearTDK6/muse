/**
 * Hand state machine (ENG-03, PRD §Module 03, spec §2).
 *
 * Pure, server-authoritative Texas Hold'em hand flow, built on the
 * betting rounds (ENG-01) and the pot manager (ENG-02):
 *
 *   WAITING → PRE_FLOP → FLOP → TURN → RIVER → SHOWDOWN →
 *   HAND_COMPLETED → NEXT_HAND
 *
 * - `createHand` shuffles a fresh deck (CSPRNG), deals two hole cards
 *   to each player, posts the blinds and opens pre-flop betting.
 * - `applyHandAction` validates and applies one player action, then
 *   advances the machine: when a street's betting completes it deals
 *   the next street's board (burning one card first), runs the board
 *   out when everyone is all-in, ends the hand early when only one
 *   player remains unfolded (no further board is revealed), and runs
 *   the showdown after the river.
 * - Showdown evaluates every unfolded player's best hand with
 *   `bestHandFrom7` (hole cards + board) and awards the pots with
 *   `awardPots`; reveal order is the last river aggressor first, then
 *   clockwise from the button.
 * - `completeHand` moves SHOWDOWN → HAND_COMPLETED; `startNextHand`
 *   moves HAND_COMPLETED → NEXT_HAND (button advances to the next
 *   player with chips, players at 0 chips are eliminated) and
 *   `dealHand` deals the next hand.
 *
 * Conventions:
 * - Chips are integers and never created or lost: payouts always sum
 *   to total contributions (see `verifyConservation` in `pots.ts`).
 * - The deck and every player's hole cards live in the state and must
 *   never leave the server: use `publicHandView` / `privateHandView`
 *   for anything sent to a client.
 * - All functions are pure: inputs are never mutated; every transition
 *   returns a new state.
 */

import {
  advanceStreet,
  applyAction,
  createBettingRound,
  legalActions,
  type BettingAction,
  type BettingRoundState,
  type LegalAction,
  type Street,
} from './betting.ts';
import { createDeck, shuffleDeck, type Card } from './cards.ts';
import { bestHandFrom7, type EvaluatedHand } from './evaluator.ts';
import {
  awardPots,
  awardToWinner,
  potsFromBettingRound,
  verifyConservation,
  type Pot,
  type PotAward,
} from './pots.ts';

/** Phases of the hand state machine (spec §2). */
export type HandPhase =
  | 'waiting'
  | 'pre-flop'
  | 'flop'
  | 'turn'
  | 'river'
  | 'showdown'
  | 'hand-completed'
  | 'next-hand';

/** Phases in which betting is live. */
const BETTING_PHASES: readonly HandPhase[] = ['pre-flop', 'flop', 'turn', 'river'];

export interface HandPlayerInput {
  id: string;
  /** Chips behind at the start of the hand. Must be > 0 to play. */
  chips: number;
}

export interface HandPlayer {
  id: string;
  /** Chips behind (not yet committed this hand). Never negative. */
  chips: number;
  /** Hole cards — server-side only, never sent to clients. */
  holeCards: [Card, Card] | null;
  folded: boolean;
  allIn: boolean;
  /** Total chips committed this hand (all streets). */
  contributed: number;
}

export interface ShowdownPlayerResult {
  playerId: string;
  /** Best 5-card hand from hole cards + board. */
  hand: EvaluatedHand;
  holeCards: [Card, Card];
  /** Chips won across all pots. */
  payout: number;
}

export interface ShowdownResult {
  /** Board at showdown (5 cards). */
  board: Card[];
  /** Unfolded players in reveal order (last river aggressor first). */
  results: ShowdownPlayerResult[];
  awards: PotAward[];
}

export interface HandPayout {
  playerId: string;
  amount: number;
}

export interface HandState {
  phase: HandPhase;
  handNumber: number;
  dealerIndex: number;
  smallBlind: number;
  bigBlind: number;
  players: HandPlayer[];
  /** Community cards (0, 3, 4 or 5). */
  board: Card[];
  /** Remaining deck — server-side only, never sent to clients. */
  deck: Card[];
  /** Live betting round, or null when no betting is in progress. */
  betting: BettingRoundState | null;
  /**
   * Last player to bet / raise on the current street (showdown reveal
   * order). Reset when a new street is dealt.
   */
  lastAggressorId: string | null;
  /** Pots for the hand so far (from total contributions). */
  pots: Pot[];
  showdown: ShowdownResult | null;
  /** Early-win winner (everyone else folded), or null. */
  winnerId: string | null;
  payouts: HandPayout[];
  /** Players who hit 0 chips after this hand (eliminated). */
  eliminatedPlayerIds: string[];
}

export type HandErrorCode =
  | 'invalid_phase'
  | 'not_enough_players'
  | 'duplicate_player'
  | 'invalid_chips'
  | 'invalid_blinds'
  | 'invalid_dealer'
  | 'invalid_deck'
  | 'hand_not_started';

/** Error thrown by the hand machine for invalid transitions. Carries a stable `code`. */
export class HandError extends Error {
  readonly code: HandErrorCode;

  constructor(code: HandErrorCode, message: string) {
    super(message);
    this.name = 'HandError';
    this.code = code;
  }
}

export interface CreateHandInput {
  players: readonly HandPlayerInput[];
  dealerIndex: number;
  smallBlind: number;
  bigBlind: number;
  handNumber?: number;
  /**
   * Full 52-card deck to deal from, instead of a fresh shuffle — a
   * test seam for deterministic hands. Cards are popped from the end:
   * the last card is dealt first. Must hold 52 unique cards.
   */
  deck?: readonly Card[];
}

function validateHandInput(input: CreateHandInput): void {
  if (input.players.length < 2) {
    throw new HandError('not_enough_players', 'a hand needs at least 2 players');
  }
  const seen = new Set<string>();
  for (const p of input.players) {
    if (seen.has(p.id)) {
      throw new HandError('duplicate_player', `duplicate player id ${p.id}`);
    }
    seen.add(p.id);
    if (!Number.isInteger(p.chips) || p.chips <= 0) {
      throw new HandError('invalid_chips', `player ${p.id} has invalid chips ${p.chips}`);
    }
  }
  if (input.dealerIndex < 0 || input.dealerIndex >= input.players.length) {
    throw new HandError('invalid_dealer', `dealerIndex ${input.dealerIndex} out of range`);
  }
  if (
    !Number.isInteger(input.smallBlind) ||
    input.smallBlind <= 0 ||
    !Number.isInteger(input.bigBlind) ||
    input.bigBlind <= input.smallBlind
  ) {
    throw new HandError(
      'invalid_blinds',
      `blinds must be positive integers with bigBlind > smallBlind (got ${input.smallBlind}/${input.bigBlind})`,
    );
  }
  if (input.deck !== undefined) {
    const keys = input.deck.map((c) => `${c.rank}-${c.suit}`);
    if (input.deck.length !== 52 || new Set(keys).size !== 52) {
      throw new HandError('invalid_deck', 'a seeded deck must hold 52 unique cards');
    }
  }
}

/** A table with players seated and no hand in progress yet. */
export function createWaitingHand(input: CreateHandInput): HandState {
  validateHandInput(input);
  return {
    phase: 'waiting',
    handNumber: input.handNumber ?? 1,
    dealerIndex: input.dealerIndex,
    smallBlind: input.smallBlind,
    bigBlind: input.bigBlind,
    players: input.players.map((p) => ({
      id: p.id,
      chips: p.chips,
      holeCards: null,
      folded: false,
      allIn: false,
      contributed: 0,
    })),
    board: [],
    deck: [],
    betting: null,
    lastAggressorId: null,
    pots: [],
    showdown: null,
    winnerId: null,
    payouts: [],
    eliminatedPlayerIds: [],
  };
}

function clonePlayers(players: readonly HandPlayer[]): HandPlayer[] {
  return players.map((p) => ({ ...p, holeCards: p.holeCards ? [...p.holeCards] as [Card, Card] : null }));
}

function cloneState(state: HandState): HandState {
  return {
    ...state,
    players: clonePlayers(state.players),
    board: [...state.board],
    deck: [...state.deck],
    betting: state.betting
      ? { ...state.betting, players: state.betting.players.map((p) => ({ ...p })) }
      : null,    pots: state.pots.map((pot) => ({ ...pot, eligiblePlayerIds: [...pot.eligiblePlayerIds] })),
    showdown: state.showdown
      ? {
          ...state.showdown,
          board: [...state.showdown.board],
          results: state.showdown.results.map((r) => ({ ...r, holeCards: [...r.holeCards] as [Card, Card] })),
          awards: state.showdown.awards.map((a) => ({
            ...a,
            winnerIds: [...a.winnerIds],
            payouts: a.payouts.map((p) => ({ ...p })),
          })),
        }
      : null,
    payouts: state.payouts.map((p) => ({ ...p })),
    eliminatedPlayerIds: [...state.eliminatedPlayerIds],
  };
}

/** Players still in the hand (not folded). */
function unfoldedPlayers(state: HandState): HandPlayer[] {
  return state.players.filter((p) => !p.folded);
}

/**
 * Deal a hand: shuffle (or use the seeded deck), deal two hole cards
 * to each player — one card at a time, clockwise from after the
 * button — then open pre-flop betting. From `waiting` or `next-hand`.
 */
export function dealHand(state: HandState, deck?: readonly Card[]): HandState {
  if (state.phase !== 'waiting' && state.phase !== 'next-hand') {
    throw new HandError(
      'invalid_phase',
      `cannot deal a hand while phase is ${state.phase} (need waiting or next-hand)`,
    );
  }
  const next = cloneState(state);
  // A seeded deck is passed explicitly (tests / deterministic deals);
  // otherwise shuffle a fresh deck.
  const shuffled = deck !== undefined ? [...deck] : shuffleDeck(createDeck());
  if (shuffled.length !== 52 || new Set(shuffled.map((c) => `${c.rank}-${c.suit}`)).size !== 52) {
    throw new HandError('invalid_deck', 'deck must hold 52 unique cards');
  }
  next.deck = shuffled;
  // Deal one card at a time, clockwise from after the button, two rounds.
  const n = next.players.length;
  const order: number[] = [];
  for (let step = 1; step <= n; step++) order.push((next.dealerIndex + step) % n);
  const dealt: Array<[Card, Card]> = next.players.map(() => [null as unknown as Card, null as unknown as Card]);
  for (let round = 0; round < 2; round++) {
    for (const idx of order) {
      const card = next.deck.pop();
      if (!card) throw new HandError('invalid_deck', 'deck ran out while dealing');
      dealt[idx][round] = card;
    }
  }
  next.players.forEach((p, i) => {
    p.holeCards = dealt[i];
    p.folded = false;
    p.allIn = p.chips === 0;
    p.contributed = 0;
  });
  next.board = [];
  next.betting = createBettingRound({
    street: 'pre-flop',
    players: next.players.map((p) => ({ id: p.id, chips: p.chips })),
    dealerIndex: next.dealerIndex,
    smallBlind: next.smallBlind,
    bigBlind: next.bigBlind,
  });
  next.lastAggressorId = null;
  next.pots = [];
  next.showdown = null;
  next.winnerId = null;
  next.payouts = [];
  next.eliminatedPlayerIds = [];
  next.phase = 'pre-flop';
  syncFromBetting(next);
  // Both players all-in on the blinds (or similar): the round is
  // already complete with no action to take — run the board out.
  if (next.betting.complete) return advanceAfterStreet(next);
  return next;
}

/** Create a hand and deal it immediately (waiting → pre-flop). */
export function createHand(input: CreateHandInput): HandState {
  return dealHand(createWaitingHand(input), input.deck);
}

/** Sync chips / folded / all-in flags from the live betting round into the hand players. */
function syncFromBetting(state: HandState): void {
  if (!state.betting) return;
  for (const bp of state.betting.players) {
    const p = state.players.find((x) => x.id === bp.id);
    if (!p) continue;
    p.chips = bp.chips;
    p.folded = bp.folded;
    p.allIn = bp.allIn;
  }
}

/** Total contributions so far: prior streets + the current street's bets. */
function contributionsWithStreet(
  state: HandState,
  betting: BettingRoundState,
): { contributions: Map<string, number>; pots: Pot[] } {
  const prior = new Map(state.players.map((p) => [p.id, p.contributed]));
  return potsFromBettingRound(betting, prior);
}

/** Next street after `street`, or null after the river. */
function nextStreet(street: Street): Street | null {
  switch (street) {
    case 'pre-flop':
      return 'flop';
    case 'flop':
      return 'turn';
    case 'turn':
      return 'river';
    case 'river':
      return null;
  }
}

/** Deal the board for the next street: burn one card, then flop 3 / turn 1 / river 1. */
function dealBoard(state: HandState, street: Street): void {
  const burn = state.deck.pop();
  if (!burn) throw new HandError('invalid_deck', 'deck ran out while dealing the board');
  const count = street === 'flop' ? 3 : 1;
  for (let i = 0; i < count; i++) {
    const card = state.deck.pop();
    if (!card) throw new HandError('invalid_deck', 'deck ran out while dealing the board');
    state.board.push(card);
  }
}

/**
 * Reveal order at showdown: the last aggressor on the river first
 * (last bet / raise / all-in), otherwise the first unfolded player
 * clockwise from the button; then clockwise from there.
 */
function revealOrder(state: HandState): string[] {
  const unfolded = unfoldedPlayers(state).map((p) => p.id);
  if (unfolded.length === 0) return [];
  let first = unfolded[0];
  if (state.lastAggressorId !== null && unfolded.includes(state.lastAggressorId)) {
    first = state.lastAggressorId;
  } else {
    // First unfolded player clockwise from the button.
    const n = state.players.length;
    for (let step = 1; step <= n; step++) {
      const id = state.players[(state.dealerIndex + step) % n].id;
      if (unfolded.includes(id)) {
        first = id;
        break;
      }
    }
  }
  const start = unfolded.indexOf(first);
  return [...unfolded.slice(start), ...unfolded.slice(0, start)];
}

/** Apply payouts to the hand players' chip stacks. */
function applyPayouts(state: HandState, payouts: ReadonlyMap<string, number>): void {
  for (const [id, amount] of payouts) {
    const p = state.players.find((x) => x.id === id);
    if (p) p.chips += amount;
  }
  state.eliminatedPlayerIds = state.players.filter((p) => p.chips === 0).map((p) => p.id);
}

/** End the hand early: one player left, takes every pot. No more board is revealed. */
function endHandEarly(state: HandState, pots: Pot[]): HandState {
  const winner = unfoldedPlayers(state)[0];
  const payouts = awardToWinner(pots, winner.id);
  applyPayouts(state, payouts);
  state.pots = pots;
  state.winnerId = winner.id;
  state.payouts = [...payouts.entries()].map(([playerId, amount]) => ({ playerId, amount }));
  state.betting = null;
  state.phase = 'hand-completed';
  return state;
}

/** Run the showdown: evaluate hands, award pots, apply payouts. Phase becomes `showdown`. */
function runShowdown(state: HandState, pots: Pot[]): HandState {
  const order = revealOrder(state);
  const hands = new Map<string, EvaluatedHand>();
  for (const id of order) {
    const p = state.players.find((x) => x.id === id);
    if (!p?.holeCards) {
      throw new HandError('hand_not_started', `no hole cards for showdown player ${id}`);
    }
    hands.set(id, bestHandFrom7([...p.holeCards, ...state.board]));
  }
  const seatOrder = state.players.map((p) => p.id);
  const { payouts, awards } = awardPots(pots, hands, seatOrder, state.dealerIndex);
  applyPayouts(state, payouts);
  state.pots = pots;
  state.showdown = {
    board: [...state.board],
    results: order.map((id) => {
      const p = state.players.find((x) => x.id === id) as HandPlayer;
      return {
        playerId: id,
        hand: hands.get(id) as EvaluatedHand,
        holeCards: [...(p.holeCards as [Card, Card])] as [Card, Card],
        payout: payouts.get(id) ?? 0,
      };
    }),
    awards,
  };
  state.payouts = [...payouts.entries()].map(([playerId, amount]) => ({ playerId, amount }));
  state.betting = null;
  state.phase = 'showdown';
  return state;
}

/**
 * Advance the machine after a street's betting completes. Deals the
 * next street (running the board out when everyone is all-in), ends
 * the hand early when one player remains, or runs the showdown after
 * the river. Called in a loop until betting is live again or the hand
 * ends.
 */
function advanceAfterStreet(state: HandState): HandState {
  let betting = state.betting as BettingRoundState;
  for (;;) {
    const { contributions, pots } = contributionsWithStreet(state, betting);
    // Fold the street's bets into the running per-player totals.
    for (const p of state.players) {
      p.contributed = contributions.get(p.id) ?? 0;
    }
    state.pots = pots;
    if (unfoldedPlayers(state).length <= 1) {
      return endHandEarly(state, pots);
    }
    const following = nextStreet(betting.street);
    if (following === null) {
      return runShowdown(state, pots);
    }
    dealBoard(state, following);
    const nextBetting = advanceStreet(betting, following);
    state.betting = nextBetting;
    state.lastAggressorId = null;
    state.phase = following;
    syncFromBetting(state);
    if (!nextBetting.complete) return state;
    betting = nextBetting;
    // Betting is immediately complete (everyone all-in / one actor):
    // keep dealing streets until a live street or the showdown.
  }
}

/**
 * Legal actions for a player right now. Empty when it is not their
 * turn or no betting is live.
 */
export function legalHandActions(state: HandState, playerId: string): LegalAction[] {
  if (!state.betting || !BETTING_PHASES.includes(state.phase)) return [];
  return legalActions(state.betting, playerId);
}

/**
 * Apply one player action and advance the hand state machine. Throws
 * `BettingError` for an illegal action (state untouched) and
 * `HandError` when no betting is live.
 */
export function applyHandAction(
  state: HandState,
  playerId: string,
  action: BettingAction,
): HandState {
  if (!state.betting || !BETTING_PHASES.includes(state.phase)) {
    throw new HandError(
      'invalid_phase',
      `no betting is live while phase is ${state.phase}`,
    );
  }
  const nextBetting = applyAction(state.betting, playerId, action);
  const next = cloneState(state);
  next.betting = nextBetting;
  // A bet / raise is aggression; an all-in only counts when it raises
  // the current bet (an all-in call does not). Only the river
  // aggressor matters for the showdown reveal order.
  const bp = state.betting.players.find((p) => p.id === playerId);
  const isAggressive =
    action.type === 'bet' ||
    action.type === 'raise' ||
    (action.type === 'all-in' && bp !== undefined && bp.bet + bp.chips > state.betting.currentBet);
  if (isAggressive) next.lastAggressorId = playerId;
  syncFromBetting(next);
  if (!nextBetting.complete) return next;
  return advanceAfterStreet(next);
}

/** Move SHOWDOWN → HAND_COMPLETED (winners already paid at showdown). */
export function completeHand(state: HandState): HandState {
  if (state.phase !== 'showdown') {
    throw new HandError(
      'invalid_phase',
      `cannot complete a hand while phase is ${state.phase} (need showdown)`,
    );
  }
  const next = cloneState(state);
  next.phase = 'hand-completed';
  return next;
}

/**
 * Move HAND_COMPLETED → NEXT_HAND: the button advances to the next
 * player with chips, eliminated players (0 chips) leave the table.
 * Throws when fewer than 2 players remain — the tournament is over.
 */
export function startNextHand(state: HandState): HandState {
  if (state.phase !== 'hand-completed') {
    throw new HandError(
      'invalid_phase',
      `cannot start the next hand while phase is ${state.phase} (need hand-completed)`,
    );
  }
  const survivors = state.players.filter((p) => p.chips > 0);
  if (survivors.length < 2) {
    throw new HandError(
      'not_enough_players',
      `only ${survivors.length} player(s) with chips remain — the tournament is over`,
    );
  }
  const n = state.players.length;
  let nextDealer = state.dealerIndex;
  for (let step = 1; step <= n; step++) {
    const idx = (state.dealerIndex + step) % n;
    if (survivors.some((p) => p.id === state.players[idx].id)) {
      nextDealer = survivors.findIndex((p) => p.id === state.players[idx].id);
      break;
    }
  }
  return {
    phase: 'next-hand',
    handNumber: state.handNumber + 1,
    dealerIndex: nextDealer,
    smallBlind: state.smallBlind,
    bigBlind: state.bigBlind,
    players: survivors.map((p) => ({
      id: p.id,
      chips: p.chips,
      holeCards: null,
      folded: false,
      allIn: false,
      contributed: 0,
    })),
    board: [],
    deck: [],
    betting: null,
    lastAggressorId: null,
    pots: [],
    showdown: null,
    winnerId: null,
    payouts: [],
    eliminatedPlayerIds: [...state.eliminatedPlayerIds],
  };
}

/** Chips in play this hand (pot so far, all streets). */
export function handPot(state: HandState): number {
  if (state.betting) return state.betting.pot;
  return state.pots.reduce((sum, pot) => sum + pot.amount, 0);
}

/**
 * Conservation check for a finished hand: payouts sum to total
 * contributions. (Pots were built from the same contributions.)
 */
export function verifyHandConservation(state: HandState): boolean {
  if (state.phase !== 'showdown' && state.phase !== 'hand-completed') return false;
  const payoutMap = new Map(state.payouts.map((p) => [p.playerId, p.amount]));
  return verifyConservation(
    state.players.map((p) => ({ id: p.id, contributed: p.contributed, folded: p.folded })),
    state.pots,
    payoutMap,
  );
}

// ---------------------------------------------------------------------------
// Views: what leaves the server (spec §4). The deck never leaves the
// server; hole cards go only to their owner.
// ---------------------------------------------------------------------------

export interface PublicHandPlayerView {
  id: string;
  chips: number;
  folded: boolean;
  allIn: boolean;
  contributed: number;
  /** Chips committed this street (0 when no betting is live). */
  bet: number;
  hasHoleCards: boolean;
}

export interface PublicHandView {
  phase: HandPhase;
  handNumber: number;
  dealerIndex: number;
  smallBlind: number;
  bigBlind: number;
  players: PublicHandPlayerView[];
  board: Card[];
  pot: number;
  pots: Pot[];
  toActPlayerId: string | null;
  showdown: ShowdownResult | null;
  winnerId: string | null;
  payouts: HandPayout[];
  eliminatedPlayerIds: string[];
}

/** Public state: community cards, pots, balances — no deck, no hole cards. */
export function publicHandView(state: HandState): PublicHandView {
  return {
    phase: state.phase,
    handNumber: state.handNumber,
    dealerIndex: state.dealerIndex,
    smallBlind: state.smallBlind,
    bigBlind: state.bigBlind,
    players: state.players.map((p) => ({
      id: p.id,
      chips: p.chips,
      folded: p.folded,
      allIn: p.allIn,
      contributed: p.contributed,
      bet: state.betting?.players.find((bp) => bp.id === p.id)?.bet ?? 0,
      hasHoleCards: p.holeCards !== null,
    })),
    board: [...state.board],
    pot: handPot(state),
    pots: state.pots.map((pot) => ({ ...pot, eligiblePlayerIds: [...pot.eligiblePlayerIds] })),
    toActPlayerId:
      state.betting && state.betting.toActIndex !== null
        ? state.betting.players[state.betting.toActIndex].id
        : null,
    showdown: state.showdown,
    winnerId: state.winnerId,
    payouts: state.payouts.map((p) => ({ ...p })),
    eliminatedPlayerIds: [...state.eliminatedPlayerIds],
  };
}

export interface PrivateHandView extends PublicHandView {
  /** The requesting player's own hole cards (null before the deal). */
  holeCards: [Card, Card] | null;
}

/** Private state for one player: the public view plus their own hole cards. */
export function privateHandView(state: HandState, playerId: string): PrivateHandView {
  const p = state.players.find((x) => x.id === playerId);
  return {
    ...publicHandView(state),
    holeCards: p?.holeCards ? ([...(p.holeCards as [Card, Card])] as [Card, Card]) : null,
  };
}
