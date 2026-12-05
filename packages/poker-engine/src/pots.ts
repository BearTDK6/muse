/**
 * Pot manager (ENG-02, PRD §13.2).
 *
 * Pure, server-authoritative pot logic for Texas Hold'em No-Limit:
 * pot accumulation, side pots for uneven all-ins, and split-pot
 * distribution at showdown.
 *
 * How it fits with `betting.ts`: a betting round tracks each player's
 * bet for the *current* street only (`bet` resets on `advanceStreet`),
 * while side pots are built from each player's TOTAL contribution this
 * hand (all streets). The hand manager (ENG-03) carries that running
 * total — `potsFromBettingRound` merges one street's bets into it and
 * returns the pots for the hand so far.
 *
 * Conventions:
 * - Chips are integers; a pot is never created or lost: the sum of all
 *   pots always equals the sum of all contributions (see the
 *   conservation test in `pots.test.ts`).
 * - Side pots use the standard layer algorithm: sort the distinct
 *   contribution levels ascending; each layer is
 *   `(level - previousLevel) x (players who contributed at least that
 *   level)`. A player is eligible for a layer only if they contributed
 *   to it and have not folded.
 * - An uncalled bet needs no special case: the top layer of a bet
 *   nobody matched has exactly one eligible player — the bettor — so
 *   it is returned to them by the same distribution code.
 * - Split pots divide evenly; leftover odd chips go one at a time to
 *   the winners in clockwise seat order starting after the dealer
 *   button (the standard "earliest position" rule).
 * - Every function is pure: inputs are never mutated.
 */

import type { BettingRoundState } from './betting.ts';
import { compareHands, type EvaluatedHand } from './evaluator.ts';

/** One player's standing in the hand, for pot purposes. */
export interface PotPlayerInput {
  id: string;
  /** Total chips committed this hand (all streets). */
  contributed: number;
  folded: boolean;
}

export interface Pot {
  /** Chips in this pot. */
  amount: number;
  /**
   * Players who can win this pot (contributed to this layer and have
   * not folded), in seat order.
   */
  eligiblePlayerIds: string[];
}

export type PotErrorCode =
  | 'invalid_contribution'
  | 'duplicate_player'
  | 'no_eligible_players'
  | 'invalid_pot'
  | 'no_winners'
  | 'unknown_winner'
  | 'duplicate_winner'
  | 'missing_hand';

/** Error thrown by the pot manager for invalid input. Carries a stable `code`. */
export class PotError extends Error {
  readonly code: PotErrorCode;

  constructor(code: PotErrorCode, message: string) {
    super(message);
    this.name = 'PotError';
    this.code = code;
  }
}

/** Total chips committed this hand by all players. */
export function totalContributed(players: readonly PotPlayerInput[]): number {
  return players.reduce((sum, p) => sum + p.contributed, 0);
}

function validateContributions(players: readonly PotPlayerInput[]): void {
  const seen = new Set<string>();
  for (const p of players) {
    if (seen.has(p.id)) {
      throw new PotError('duplicate_player', `duplicate player id ${p.id}`);
    }
    seen.add(p.id);
    if (!Number.isInteger(p.contributed) || p.contributed < 0) {
      throw new PotError(
        'invalid_contribution',
        `player ${p.id} has invalid contribution ${p.contributed}`,
      );
    }
  }
}

/**
 * Build the main pot + side pots from total per-player contributions.
 *
 * Layers are built from the distinct contribution levels, lowest first.
 * A layer's amount is `(level - previousLevel)` times the number of
 * players who contributed at least `level`; its eligible players are
 * those contributors who have not folded. Players who contributed 0
 * appear in no pot.
 *
 * Throws `PotError` (`no_eligible_players`) if a layer ends up with no
 * eligible player — impossible in a legal hand (see module docs), so
 * it always indicates corrupt input rather than a game situation.
 */
export function computePots(players: readonly PotPlayerInput[]): Pot[] {
  validateContributions(players);
  const levels = [...new Set(players.map((p) => p.contributed))]
    .filter((level) => level > 0)
    .sort((a, b) => a - b);
  const pots: Pot[] = [];
  let previousLevel = 0;
  for (const level of levels) {
    const contributors = players.filter((p) => p.contributed >= level);
    const eligible = contributors.filter((p) => !p.folded);
    if (eligible.length === 0) {
      throw new PotError(
        'no_eligible_players',
        `no player can win the ${level - previousLevel} x ${contributors.length} layer at ${level} (all contributors folded)`,
      );
    }
    pots.push({
      amount: (level - previousLevel) * contributors.length,
      eligiblePlayerIds: eligible.map((p) => p.id),
    });
    previousLevel = level;
  }
  return pots;
}

/**
 * Winners in clockwise seat order starting after the dealer button —
 * the order odd chips are handed out in. Winners missing from
 * `seatOrder` keep their relative order at the end.
 */
function winnersInPayoutOrder(
  winnerIds: readonly string[],
  seatOrder: readonly string[],
  dealerIndex: number,
): string[] {
  if (seatOrder.length === 0) return [...winnerIds];
  const n = seatOrder.length;
  const start = ((dealerIndex + 1) % n + n) % n;
  const rotated = [...seatOrder.slice(start), ...seatOrder.slice(0, start)];
  const rank = new Map(rotated.map((id, i) => [id, i]));
  return [...winnerIds].sort(
    (a, b) => (rank.get(a) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b) ?? Number.MAX_SAFE_INTEGER),
  );
}

/**
 * Split one pot among its winners: even shares, then leftover odd
 * chips one at a time in payout order (clockwise from after the
 * button). Returns a map of player id → chips won from this pot.
 */
export function distributePot(
  pot: Pot,
  winnerIds: readonly string[],
  seatOrder: readonly string[] = [],
  dealerIndex = 0,
): Map<string, number> {
  if (!Number.isInteger(pot.amount) || pot.amount < 0) {
    throw new PotError('invalid_pot', `invalid pot amount ${pot.amount}`);
  }
  if (winnerIds.length === 0) {
    throw new PotError('no_winners', 'cannot distribute a pot with no winners');
  }
  const seen = new Set<string>();
  for (const id of winnerIds) {
    if (seen.has(id)) {
      throw new PotError('duplicate_winner', `duplicate winner ${id}`);
    }
    seen.add(id);
    if (!pot.eligiblePlayerIds.includes(id)) {
      throw new PotError('unknown_winner', `player ${id} is not eligible for this pot`);
    }
  }
  const ordered = winnersInPayoutOrder(winnerIds, seatOrder, dealerIndex);
  const payouts = new Map<string, number>();
  const base = Math.floor(pot.amount / ordered.length);
  let remainder = pot.amount % ordered.length;
  for (const id of ordered) {
    payouts.set(id, base + (remainder > 0 ? 1 : 0));
    if (remainder > 0) remainder -= 1;
  }
  return payouts;
}

export interface PotAward {
  /** Index of the pot in the `pots` array passed to `awardPots`. */
  potIndex: number;
  amount: number;
  winnerIds: string[];
  payouts: Array<{ playerId: string; amount: number }>;
}

export interface AwardResult {
  /** Total chips each player won across all pots. */
  payouts: Map<string, number>;
  awards: PotAward[];
}

/**
 * Award every pot at showdown from the players' best hands
 * (`bestHandFrom7` of hole cards + board, ENG-03 supplies them).
 * Each pot goes to its best eligible hand; ties split the pot
 * (`distributePot`). Every eligible player needs a hand in `hands`,
 * otherwise `PotError` (`missing_hand`).
 *
 * The caller guarantees the hand is at showdown (at least two players
 * still unfolded). For a hand that ends early — everyone else folded —
 * use `awardToWinner` instead.
 */
export function awardPots(
  pots: readonly Pot[],
  hands: ReadonlyMap<string, EvaluatedHand>,
  seatOrder: readonly string[] = [],
  dealerIndex = 0,
): AwardResult {
  const payouts = new Map<string, number>();
  const awards: PotAward[] = [];
  pots.forEach((pot, potIndex) => {
    let best: EvaluatedHand | null = null;
    const winnerIds: string[] = [];
    for (const id of pot.eligiblePlayerIds) {
      const hand = hands.get(id);
      if (!hand) {
        throw new PotError('missing_hand', `no hand supplied for eligible player ${id}`);
      }
      const cmp = best === null ? 1 : compareHands(hand, best);
      if (cmp > 0) {
        best = hand;
        winnerIds.length = 0;
        winnerIds.push(id);
      } else if (cmp === 0) {
        winnerIds.push(id);
      }
    }
    const potPayouts = distributePot(pot, winnerIds, seatOrder, dealerIndex);
    for (const [id, amount] of potPayouts) {
      payouts.set(id, (payouts.get(id) ?? 0) + amount);
    }
    awards.push({
      potIndex,
      amount: pot.amount,
      winnerIds,
      payouts: [...potPayouts.entries()].map(([playerId, amount]) => ({ playerId, amount })),
    });
  });
  return { payouts, awards };
}

/**
 * Award every pot to a single player — the hand ended early because
 * everyone else folded (spec §2). Uncalled bets are included: they
 * are pots whose only eligible player is the winner.
 */
export function awardToWinner(pots: readonly Pot[], winnerId: string): Map<string, number> {
  const payouts = new Map<string, number>();
  for (const pot of pots) {
    if (!pot.eligiblePlayerIds.includes(winnerId)) {
      throw new PotError('unknown_winner', `player ${winnerId} is not eligible for a pot`);
    }
    payouts.set(winnerId, (payouts.get(winnerId) ?? 0) + pot.amount);
  }
  return payouts;
}

/**
 * Conservation check (acceptance criterion): no chips created or lost.
 * The chips paid out must equal the chips contributed this hand, and
 * the pots must add up to the same total.
 */
export function verifyConservation(
  players: readonly PotPlayerInput[],
  pots: readonly Pot[],
  payouts: ReadonlyMap<string, number>,
): boolean {
  const contributed = totalContributed(players);
  const inPots = pots.reduce((sum, pot) => sum + pot.amount, 0);
  const paidOut = [...payouts.values()].reduce((sum, amount) => sum + amount, 0);
  return contributed === inPots && inPots === paidOut;
}

/**
 * Merge one street's bets into the running per-player contribution
 * totals for the hand. Returns a new map; the input is untouched.
 */
export function accumulateStreetBets(
  prior: ReadonlyMap<string, number>,
  state: BettingRoundState,
): Map<string, number> {
  const next = new Map(prior);
  for (const p of state.players) {
    next.set(p.id, (next.get(p.id) ?? 0) + p.bet);
  }
  return next;
}

/**
 * Pots for the hand so far: merge the current street's bets from a
 * betting round into the running totals (from previous streets, empty
 * on the first street) and build the pots. The returned
 * `contributions` map is what the next street passes back in.
 */
export function potsFromBettingRound(
  state: BettingRoundState,
  priorContributions: ReadonlyMap<string, number> = new Map(),
): { contributions: Map<string, number>; pots: Pot[] } {
  const contributions = accumulateStreetBets(priorContributions, state);
  const players: PotPlayerInput[] = state.players.map((p) => ({
    id: p.id,
    contributed: contributions.get(p.id) ?? 0,
    folded: p.folded,
  }));
  return { contributions, pots: computePots(players) };
}
