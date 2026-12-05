/**
 * Action timer (ENG-04, PRD §Module 03, spec §1/§2).
 *
 * Pure, server-authoritative turn timing for Texas Hold'em:
 *
 * - Every turn gets 20 seconds (`TURN_TIMEOUT_MS`). The server owns
 *   one `TurnTimer` per turn: it creates it when a player becomes the
 *   player to act (after a deal, an action, or a street advance) and
 *   checks it on every tick / incoming action.
 * - On timeout the server calls `applyTimeout`, which auto-plays the
 *   correct fallback: Check when it is legal, otherwise Fold. The
 *   fallback is applied through the hand state machine
 *   (`applyHandAction`), so a timeout can end a street, run the board
 *   out, end the hand early, or reach a showdown exactly like a real
 *   action — and a player who loses their last chips that way is
 *   recorded in `eliminatedPlayerIds` like any other elimination.
 * - A timer is bound to one player, one hand and one street. A timer
 *   from an earlier turn / street / hand is stale and never fires:
 *   `applyTimeout` is a no-op for it, so a late tick cannot act for
 *   the wrong player.
 * - The PRD also proposes an optional 10-second extension: a timer
 *   can be extended with `extendTimer` (the server decides when an
 *   extension is granted; the engine only moves the deadline).
 *
 * Conventions (same as the rest of the engine):
 * - All functions are pure: inputs are never mutated; every
 *   transition returns a new state. Times are epoch milliseconds
 *   (`Date.now()` on the server — never the browser clock).
 * - The timer value itself is small and serialisable, so the server
 *   can keep it next to the hand state (in memory, or in the WS
 *   gateway in WS-01/WS-03) without any new storage.
 */

import { type BettingAction } from './betting.ts';
import {
  applyHandAction,
  legalHandActions,
  type HandState,
} from './hand.ts';

/** Default turn length: 20 seconds (PRD §Module 03, spec §1). */
export const TURN_TIMEOUT_MS = 20_000;

/** Optional extension the PRD proposes (granted by the server, if enabled). */
export const TURN_EXTENSION_MS = 10_000;

/**
 * One player's turn clock. Bound to a single hand + street so a
 * stale timer can never fire for the wrong turn.
 */
export interface TurnTimer {
  playerId: string;
  handNumber: number;
  /** Street the timer was created for (`pre-flop` / `flop` / `turn` / `river`). */
  street: string;
  /** Epoch ms when the turn started. */
  startedAtMs: number;
  /** Epoch ms when the turn times out. */
  deadlineMs: number;
  /** Turn length in ms (default `TURN_TIMEOUT_MS`). */
  timeoutMs: number;
}

export type TimerErrorCode = 'no_turn' | 'invalid_timeout';

/** Error thrown by timer construction for invalid input. Carries a stable `code`. */
export class TimerError extends Error {
  readonly code: TimerErrorCode;

  constructor(code: TimerErrorCode, message: string) {
    super(message);
    this.name = 'TimerError';
    this.code = code;
  }
}

export interface CreateTurnTimerOptions {
  /** Turn length in ms. Defaults to `TURN_TIMEOUT_MS` (20s). */
  timeoutMs?: number;
}

/**
 * Start a turn clock for `playerId` at `nowMs`. The deadline is
 * `nowMs + timeoutMs`.
 */
export function createTurnTimer(
  playerId: string,
  handNumber: number,
  street: string,
  nowMs: number,
  options: CreateTurnTimerOptions = {},
): TurnTimer {
  const timeoutMs = options.timeoutMs ?? TURN_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new TimerError('invalid_timeout', `timeoutMs must be a positive number (got ${timeoutMs})`);
  }
  if (!Number.isFinite(nowMs) || nowMs < 0) {
    throw new TimerError('invalid_timeout', `nowMs must be a non-negative epoch ms (got ${nowMs})`);
  }
  return { playerId, handNumber, street, startedAtMs: nowMs, deadlineMs: nowMs + timeoutMs, timeoutMs };
}

/**
 * Build the timer for the player to act right now, or null when no
 * betting is live (no one to act). The server calls this after every
 * deal / action / street advance and keeps the returned timer next to
 * the hand state.
 */
export function createTimerForTurn(
  state: HandState,
  nowMs: number,
  options: CreateTurnTimerOptions = {},
): TurnTimer | null {
  if (!state.betting || state.betting.toActIndex === null) return null;
  const playerId = state.betting.players[state.betting.toActIndex].id;
  return createTurnTimer(playerId, state.handNumber, state.betting.street, nowMs, options);
}

/** Milliseconds left on the timer at `nowMs` (clamped at 0 once expired). */
export function timeRemainingMs(timer: TurnTimer, nowMs: number): number {
  return Math.max(0, timer.deadlineMs - nowMs);
}

/** True once `nowMs` has reached the deadline. */
export function isTimedOut(timer: TurnTimer, nowMs: number): boolean {
  return nowMs >= timer.deadlineMs;
}

/**
 * Move the deadline later by `extraMs` (PRD's optional 10s
 * extension). Returns a new timer; the original is untouched.
 */
export function extendTimer(timer: TurnTimer, extraMs: number = TURN_EXTENSION_MS): TurnTimer {
  if (!Number.isFinite(extraMs) || extraMs <= 0) {
    throw new TimerError('invalid_timeout', `extraMs must be a positive number (got ${extraMs})`);
  }
  return { ...timer, deadlineMs: timer.deadlineMs + extraMs, timeoutMs: timer.timeoutMs + extraMs };
}

/**
 * The auto-played fallback for the player to act right now: Check
 * when it is legal, otherwise Fold. Null when no betting is live
 * (nobody to act).
 */
export function fallbackActionForTurn(state: HandState): BettingAction | null {
  if (!state.betting || state.betting.toActIndex === null) return null;
  const playerId = state.betting.players[state.betting.toActIndex].id;
  const legal = legalHandActions(state, playerId);
  if (legal.length === 0) return null;
  return legal.some((a) => a.type === 'check') ? { type: 'check' } : { type: 'fold' };
}

export type TimeoutSkipReason = 'not_timed_out' | 'stale_timer' | 'no_turn';

export interface TimeoutResult {
  /** The hand state after the timeout (unchanged when nothing fired). */
  state: HandState;
  /** True when the fallback action was actually applied. */
  timedOut: boolean;
  /** Player whose turn timed out (null when nothing fired). */
  playerId: string | null;
  /** The auto-played action (null when nothing fired). */
  action: BettingAction | null;
  /** Players at 0 chips after the timeout (usually empty). */
  eliminatedPlayerIds: string[];
  /** Why nothing fired (absent when the fallback was applied). */
  reason?: TimeoutSkipReason;
}

/**
 * Apply a turn timeout to a hand. The fallback (Check if legal,
 * else Fold) is applied through the hand state machine, so the hand
 * advances exactly as if the player had acted.
 *
 * Nothing happens (state returned unchanged, `timedOut: false`) when:
 * - the timer has not expired yet (`not_timed_out`),
 * - the timer belongs to another player / hand / street
 *   (`stale_timer` — e.g. a late tick after the turn moved on),
 * - no betting is live / nobody is to act (`no_turn`).
 *
 * A timeout is therefore safe to check on every server tick: it can
 * only ever fire once, for the right player, on the right turn.
 */
export function applyTimeout(state: HandState, timer: TurnTimer, nowMs: number): TimeoutResult {
  const unchanged = (reason: TimeoutSkipReason): TimeoutResult => ({
    state,
    timedOut: false,
    playerId: null,
    action: null,
    eliminatedPlayerIds: [...state.eliminatedPlayerIds],
    reason,
  });
  if (!state.betting || state.betting.toActIndex === null) return unchanged('no_turn');
  const toActId = state.betting.players[state.betting.toActIndex].id;
  if (
    timer.playerId !== toActId ||
    timer.handNumber !== state.handNumber ||
    timer.street !== state.betting.street
  ) {
    return unchanged('stale_timer');
  }
  if (!isTimedOut(timer, nowMs)) return unchanged('not_timed_out');
  const action = fallbackActionForTurn(state);
  if (action === null) return unchanged('no_turn');
  const next = applyHandAction(state, timer.playerId, action);
  return {
    state: next,
    timedOut: true,
    playerId: timer.playerId,
    action,
    eliminatedPlayerIds: [...next.eliminatedPlayerIds],
  };
}
