/**
 * Betting rounds (ENG-01, PRD §Module 03).
 *
 * Pure, server-authoritative Texas Hold'em No-Limit betting logic: turn
 * order, legal actions per street (Fold / Check / Call / Bet / Raise /
 * All-in), min-raise rules, and server-side validation of every action.
 *
 * Conventions:
 * - `amount` on Bet / Raise is the player's TOTAL bet this street after the
 *   action ("raise-to" semantics), not the extra chips added. This is the
 *   only unambiguous convention when the player already posted a blind.
 * - `applyAction` never mutates its input: it validates first and returns a
 *   new state, so a rejected (illegal) action leaves the state untouched.
 * - A street is complete when at most one player remains unfolded, or when
 *   every player who can still act has acted and matched the current bet.
 * - Min-raise: a raise must add at least the size of the previous bet /
 *   raise (`minRaise`, which starts at the big blind). An all-in for less
 *   than a full raise ("short all-in") is legal but does NOT reopen the
 *   betting for players who already acted — they may only Call / Fold
 *   afterwards, while players who have not acted yet may still Raise.
 * - Street transitions (dealing the board, showdown) belong to ENG-03;
 *   this module only exposes `advanceStreet` to reset a round for the
 *   next street once the caller has dealt.
 */

export type Street = 'pre-flop' | 'flop' | 'turn' | 'river';

export type BettingActionType = 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'all-in';

export interface BettingAction {
  type: BettingActionType;
  /** Total bet this street after the action. Only meaningful for Bet / Raise. */
  amount?: number;
}

export interface BettingPlayer {
  id: string;
  /** Chips behind (not yet committed this hand). Never negative. */
  chips: number;
  /** Chips committed this street (blinds included). */
  bet: number;
  folded: boolean;
  allIn: boolean;
  /** Acted since the last bet/raise (or since the street started). */
  hasActed: boolean;
  /**
   * May still raise. A short all-in raise clears this for players who
   * already acted (betting is not reopened for them); everyone else
   * keeps it.
   */
  canRaise: boolean;
}

export interface BettingRoundState {
  street: Street;
  smallBlind: number;
  bigBlind: number;
  /** Index of the dealer button in `players`. */
  dealerIndex: number;
  players: BettingPlayer[];
  /** Highest bet this street. */
  currentBet: number;
  /** Size of the last bet / full raise; the minimum extra a raise must add. */
  minRaise: number;
  /** Index of the player to act, or null when the street is complete. */
  toActIndex: number | null;
  /** Total chips committed this hand (all streets). ENG-02 builds side pots on top. */
  pot: number;
  complete: boolean;
  lastAction: { playerId: string; type: BettingActionType; amount: number } | null;
}

export type BettingErrorCode =
  | 'not_your_turn'
  | 'player_not_found'
  | 'player_folded'
  | 'player_all_in'
  | 'round_complete'
  | 'illegal_check'
  | 'illegal_call'
  | 'illegal_bet'
  | 'bet_too_small'
  | 'illegal_raise'
  | 'raise_too_small'
  | 'amount_exceeds_stack'
  | 'invalid_amount'
  | 'unknown_action';

/** Error thrown by `applyAction` for an illegal action. Carries a stable `code`. */
export class BettingError extends Error {
  readonly code: BettingErrorCode;

  constructor(code: BettingErrorCode, message: string) {
    super(message);
    this.name = 'BettingError';
    this.code = code;
  }
}

export interface BettingPlayerInput {
  id: string;
  chips: number;
}

function clonePlayers(players: readonly BettingPlayer[]): BettingPlayer[] {
  return players.map((p) => ({ ...p }));
}

/** Players who can still act: not folded and not all-in. */
function canAct(player: BettingPlayer): boolean {
  return !player.folded && !player.allIn;
}

function activePlayers(state: BettingRoundState): BettingPlayer[] {
  return state.players.filter((p) => !p.folded);
}

/**
 * Street is complete when at most one player remains unfolded, or when
 * every player who can still act has acted and matched the current bet.
 */
export function isStreetComplete(state: BettingRoundState): boolean {
  if (activePlayers(state).length <= 1) return true;
  // One player able to act and nothing to call: there is nobody to bet
  // against, so the street is over (ENG-03 then deals or shows down).
  // With a bet on the table this never applies — the player must still
  // respond to it (e.g. a short big blind pre-flop).
  if (state.currentBet === 0 && state.players.filter(canAct).length <= 1) return true;
  return state.players.every((p) => !canAct(p) || (p.hasActed && p.bet === state.currentBet));
}

/** First player clockwise from `fromIndex` who still needs to act, or null. */
function nextToActIndex(state: BettingRoundState, fromIndex: number): number | null {
  const n = state.players.length;
  for (let step = 1; step <= n; step++) {
    const idx = (fromIndex + step) % n;
    const p = state.players[idx];
    if (canAct(p) && (!p.hasActed || p.bet < state.currentBet)) return idx;
  }
  return null;
}

/**
 * Create a betting round for a street.
 *
 * Pre-flop posts the blinds (small blind = first active seat after the
 * button, big blind = next seat after that); a player who cannot cover a
 * blind posts what they have and is all-in. Action starts UTG (first
 * active seat after the big blind). On later streets no blinds are
 * posted and action starts with the first active seat after the button.
 * A player with 0 chips starts all-in and is skipped in the turn order.
 */
export function createBettingRound(input: {
  street: Street;
  players: readonly BettingPlayerInput[];
  dealerIndex: number;
  smallBlind: number;
  bigBlind: number;
  /** Chips already in the pot from previous streets (default 0). */
  pot?: number;
}): BettingRoundState {
  const { street, dealerIndex, smallBlind, bigBlind } = input;
  if (input.players.length < 2) {
    throw new Error('createBettingRound needs at least 2 players');
  }
  if (dealerIndex < 0 || dealerIndex >= input.players.length) {
    throw new Error(`dealerIndex ${dealerIndex} out of range`);
  }
  if (!Number.isInteger(smallBlind) || smallBlind <= 0) {
    throw new Error('smallBlind must be a positive integer');
  }
  if (!Number.isInteger(bigBlind) || bigBlind <= smallBlind) {
    throw new Error('bigBlind must be an integer greater than smallBlind');
  }

  const players: BettingPlayer[] = input.players.map((p) => {
    if (!Number.isInteger(p.chips) || p.chips < 0) {
      throw new Error(`player ${p.id} has invalid chips ${p.chips}`);
    }
    return {
      id: p.id,
      chips: p.chips,
      bet: 0,
      folded: false,
      allIn: p.chips === 0,
      hasActed: false,
      canRaise: true,
    };
  });
  if (new Set(players.map((p) => p.id)).size !== players.length) {
    throw new Error('duplicate player id in createBettingRound');
  }

  const state: BettingRoundState = {
    street,
    smallBlind,
    bigBlind,
    dealerIndex,
    players,
    currentBet: 0,
    minRaise: bigBlind,
    toActIndex: null,
    pot: input.pot ?? 0,
    complete: false,
    lastAction: null,
  };

  if (street === 'pre-flop') {
    // Post blinds clockwise from the button.
    const sbIndex = nextSeatIndex(players, dealerIndex);
    const bbIndex = nextSeatIndex(players, sbIndex);
    postBlind(state, sbIndex, smallBlind);
    postBlind(state, bbIndex, bigBlind);
    state.currentBet = Math.max(...players.map((p) => p.bet));
    state.toActIndex = nextToActIndex(state, bbIndex);
  } else {
    state.toActIndex = nextToActIndex(state, dealerIndex);
  }
  // Heads-up / short-handed edge: only one player can act and nobody
  // has bet yet on a later street — there is nothing to act on.
  if (state.street !== 'pre-flop' && state.currentBet === 0) {
    const actors = players.filter(canAct);
    if (actors.length <= 1) {
      state.toActIndex = null;
      state.complete = true;
    }
  }
  if (!state.complete && state.toActIndex === null) state.complete = isStreetComplete(state);
  return state;
}

/** Next seat index clockwise (any player, folded or not — seating order). */
function nextSeatIndex(players: readonly BettingPlayer[], fromIndex: number): number {
  return (fromIndex + 1) % players.length;
}

function postBlind(state: BettingRoundState, index: number, blind: number): void {
  const p = state.players[index];
  const posted = Math.min(blind, p.chips);
  p.chips -= posted;
  p.bet += posted;
  state.pot += posted;
  if (p.chips === 0) p.allIn = true;
}

/** Chips the player must add to match the current bet. */
export function amountToCall(state: BettingRoundState, playerId: string): number {
  const p = state.players.find((x) => x.id === playerId);
  if (!p) throw new Error(`player ${playerId} not found`);
  return Math.max(0, state.currentBet - p.bet);
}

export interface LegalAction {
  type: BettingActionType;
  /** Chips this action would commit (call / all-in) or the minimum total bet (bet / raise). */
  amount?: number;
  /** Maximum total bet this street (bet / raise only). */
  maxAmount?: number;
}

/**
 * Legal actions for a player right now. Empty when it is not their turn,
 * they folded, are all-in, or the street is complete.
 */
export function legalActions(state: BettingRoundState, playerId: string): LegalAction[] {
  const idx = state.players.findIndex((p) => p.id === playerId);
  if (idx === -1 || state.complete || state.toActIndex !== idx) return [];
  const p = state.players[idx];
  if (!canAct(p)) return [];

  const toCall = state.currentBet - p.bet;
  const actions: LegalAction[] = [{ type: 'fold' }];

  if (toCall === 0) {
    actions.push({ type: 'check' });
  } else {
    actions.push({ type: 'call', amount: Math.min(toCall, p.chips) });
  }

  if (p.chips > 0) {
    if (toCall === 0 && state.currentBet === 0) {
      // Opening bet: at least the big blind (or all chips when shorter).
      actions.push({
        type: 'bet',
        amount: Math.min(state.bigBlind, p.chips),
        maxAmount: p.bet + p.chips,
      });
    }
    if (state.currentBet > 0 && p.canRaise && p.chips > toCall) {
      // Raise: at least currentBet + minRaise, or all chips when shorter
      // (short all-in raise). Total bet this street after the action.
      actions.push({
        type: 'raise',
        amount: Math.min(state.currentBet + state.minRaise, p.bet + p.chips),
        maxAmount: p.bet + p.chips,
      });
    }
    // All-in is available with chips behind — as a bet (nothing to call),
    // as a call (chips cover at most the bet), or as a raise, but only
    // when raising is still allowed for this player (a short all-in
    // raise does not reopen the betting for players who already acted).
    // An all-in is a raise whenever a bet is on the table and the
    // all-in total exceeds it (including the big blind's option).
    const allInIsRaise = state.currentBet > 0 && p.bet + p.chips > state.currentBet;
    if (!allInIsRaise || p.canRaise) {
      actions.push({ type: 'all-in', amount: p.chips });
    }
  }
  return actions;
}

/**
 * Validate an action without changing any state. Returns the error, or
 * null when the action is legal. This is the server-side gate: the
 * server must call this (or `applyAction`, which validates first) for
 * every action a client sends, and never trust the client.
 */
export function validateAction(
  state: BettingRoundState,
  playerId: string,
  action: BettingAction,
): BettingError | null {
  const idx = state.players.findIndex((p) => p.id === playerId);
  if (idx === -1) {
    return new BettingError('player_not_found', `player ${playerId} is not at this table`);
  }
  if (state.complete || state.toActIndex === null) {
    return new BettingError('round_complete', 'betting round is already complete');
  }
  if (state.toActIndex !== idx) {
    return new BettingError('not_your_turn', `it is not ${playerId}'s turn to act`);
  }
  const p = state.players[idx];
  if (p.folded) return new BettingError('player_folded', `${playerId} has folded`);
  if (p.allIn) return new BettingError('player_all_in', `${playerId} is all-in`);

  const hasAmount = action.amount !== undefined;
  const toCall = state.currentBet - p.bet;

  switch (action.type) {
    case 'fold':
    case 'check':
    case 'call':
    case 'all-in':
      if (hasAmount) {
        return new BettingError(
          'invalid_amount',
          `${action.type} takes no amount (got ${action.amount})`,
        );
      }
      break;
    case 'bet':
    case 'raise':
      if (!hasAmount || !Number.isInteger(action.amount) || (action.amount as number) <= 0) {
        return new BettingError('invalid_amount', `${action.type} needs a positive integer amount`);
      }
      break;
    default:
      return new BettingError('unknown_action', `unknown action type ${(action as BettingAction).type}`);
  }

  switch (action.type) {
    case 'fold':
      return null;
    case 'check':
      return toCall === 0
        ? null
        : new BettingError('illegal_check', `${playerId} faces a bet of ${toCall} and cannot check`);
    case 'call':
      return toCall > 0
        ? null
        : new BettingError('illegal_call', 'there is no bet to call');
    case 'bet': {
      const amount = action.amount as number;
      if (toCall !== 0 || state.currentBet !== 0) {
        return new BettingError('illegal_bet', 'a bet is already on the table — raise instead');
      }
      if (p.chips === 0) {
        return new BettingError('illegal_bet', `${playerId} has no chips to bet`);
      }
      if (amount < Math.min(state.bigBlind, p.chips)) {
        return new BettingError(
          'bet_too_small',
          `minimum opening bet is ${Math.min(state.bigBlind, p.chips)} (got ${amount})`,
        );
      }
      if (amount > p.bet + p.chips) {
        return new BettingError(
          'amount_exceeds_stack',
          `bet ${amount} exceeds ${playerId}'s stack (${p.bet + p.chips} total)`,
        );
      }
      return null;
    }
    case 'raise': {
      const amount = action.amount as number;
      if (state.currentBet === 0) {
        return new BettingError('illegal_raise', 'there is no bet to raise — bet instead');
      }
      if (!p.canRaise) {
        return new BettingError(
          'illegal_raise',
          'betting was not reopened for this player (short all-in raise)',
        );
      }
      if (p.chips <= toCall) {
        return new BettingError(
          'illegal_raise',
          `${playerId} cannot raise with only ${p.chips} chips behind (must call ${toCall})`,
        );
      }
      if (amount <= state.currentBet) {
        return new BettingError(
          'raise_too_small',
          `raise must be above the current bet ${state.currentBet} (got ${amount})`,
        );
      }
      if (amount > p.bet + p.chips) {
        return new BettingError(
          'amount_exceeds_stack',
          `raise ${amount} exceeds ${playerId}'s stack (${p.bet + p.chips} total)`,
        );
      }
      if (amount < state.currentBet + state.minRaise && amount < p.bet + p.chips) {
        return new BettingError(
          'raise_too_small',
          `minimum raise is to ${state.currentBet + state.minRaise} (got ${amount}); ` +
            'only an all-in for less is allowed',
        );
      }
      return null;
    }
    case 'all-in': {
      if (p.chips === 0) {
        return new BettingError('illegal_bet', `${playerId} has no chips to go all-in`);
      }
      // An all-in above the current bet is a raise: it needs the betting
      // to be open for this player (a short all-in raise does not reopen
      // it for players who already acted).
      if (state.currentBet > 0 && p.bet + p.chips > state.currentBet && !p.canRaise) {
        return new BettingError(
          'illegal_raise',
          'betting was not reopened for this player (short all-in raise)',
        );
      }
      return null;
    }
  }
}

/**
 * Apply a legal action and return the new round state (the input state
 * is never mutated). Throws `BettingError` for an illegal action, with
 * the input state untouched.
 */
export function applyAction(
  state: BettingRoundState,
  playerId: string,
  action: BettingAction,
): BettingRoundState {
  const error = validateAction(state, playerId, action);
  if (error) throw error;

  const next: BettingRoundState = {
    ...state,
    players: clonePlayers(state.players),
    lastAction: null,
  };
  const idx = next.players.findIndex((p) => p.id === playerId);
  const p = next.players[idx];
  const toCall = next.currentBet - p.bet;

  const commit = (chips: number): void => {
    p.chips -= chips;
    p.bet += chips;
    next.pot += chips;
    if (p.chips === 0) p.allIn = true;
  };

  let committed = 0;
  switch (action.type) {
    case 'fold':
      p.folded = true;
      break;
    case 'check':
      break;
    case 'call':
      committed = Math.min(toCall, p.chips);
      commit(committed);
      break;
    case 'bet':
      committed = (action.amount as number) - p.bet;
      commit(committed);
      next.currentBet = action.amount as number;
      next.minRaise = next.bigBlind;
      resetOthers(next, idx);
      break;
    case 'raise': {
      const raiseTo = action.amount as number;
      const raiseSize = raiseTo - next.currentBet;
      committed = raiseTo - p.bet;
      commit(committed);
      if (raiseSize >= next.minRaise) {
        // Full raise: reopens the betting, new minimum raise size.
        next.minRaise = raiseSize;
        next.currentBet = raiseTo;
        resetOthers(next, idx);
      } else {
        // Short all-in raise: current bet rises, but the minimum raise
        // is unchanged and players who already acted cannot raise again.
        next.currentBet = raiseTo;
        for (const other of next.players) {
          if (other === p || !canAct(other)) continue;
          if (other.hasActed) {
            other.hasActed = false;
            other.canRaise = false;
          }
        }
      }
      break;
    }
    case 'all-in': {
      committed = p.chips;
      const totalBet = p.bet + committed;
      commit(committed);
      if (toCall === 0 && next.currentBet === 0) {
        // All-in as an opening bet.
        next.currentBet = totalBet;
        next.minRaise = next.bigBlind;
        resetOthers(next, idx);
      } else if (totalBet > next.currentBet) {
        const raiseSize = totalBet - next.currentBet;
        if (raiseSize >= next.minRaise) {
          next.minRaise = raiseSize;
          next.currentBet = totalBet;
          resetOthers(next, idx);
        } else {
          next.currentBet = totalBet;
          for (const other of next.players) {
            if (other === p || !canAct(other)) continue;
            if (other.hasActed) {
              other.hasActed = false;
              other.canRaise = false;
            }
          }
        }
      }
      break;
    }
  }

  p.hasActed = true;
  next.lastAction = { playerId, type: action.type, amount: committed };
  next.complete = isStreetComplete(next);
  next.toActIndex = next.complete ? null : nextToActIndex(next, idx);
  if (next.toActIndex === null) next.complete = true;
  return next;
}

/** After a bet / full raise, everyone else must act again and may raise. */
function resetOthers(state: BettingRoundState, actorIndex: number): void {
  for (let i = 0; i < state.players.length; i++) {
    if (i === actorIndex) continue;
    const other = state.players[i];
    if (!canAct(other)) continue;
    other.hasActed = false;
    other.canRaise = true;
  }
}

/**
 * Start the next street from a completed round: bets reset, blinds stay
 * for the min-bet / min-raise rules, the pot carries over. When at most
 * one player can still act there is nothing to bet on, so the new
 * street is immediately complete (ENG-03 then deals or goes to showdown).
 */
export function advanceStreet(state: BettingRoundState, nextStreet: Street): BettingRoundState {
  if (!state.complete) {
    throw new Error('advanceStreet needs a completed betting round');
  }
  const players = state.players.map((p) => ({
    ...p,
    bet: 0,
    hasActed: false,
    canRaise: true,
  }));
  const next: BettingRoundState = {
    street: nextStreet,
    smallBlind: state.smallBlind,
    bigBlind: state.bigBlind,
    dealerIndex: state.dealerIndex,
    players,
    currentBet: 0,
    minRaise: state.bigBlind,
    toActIndex: null,
    pot: state.pot,
    complete: false,
    lastAction: null,
  };
  const actors = players.filter(canAct);
  if (actors.length <= 1) {
    next.complete = true;
  } else {
    next.toActIndex = nextToActIndex(next, state.dealerIndex);
    if (next.toActIndex === null) next.complete = true;
  }
  return next;
}

/** Chips committed this street (sum of all players' street bets). */
export function streetPot(state: BettingRoundState): number {
  return state.players.reduce((sum, p) => sum + p.bet, 0);
}
