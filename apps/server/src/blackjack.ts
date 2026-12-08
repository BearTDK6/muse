import { randomUUID } from 'node:crypto';
import type { Card } from '@company-poker-club/poker-engine';
import { handValue, type BlackjackSettleOutcome } from './blackjack-engine.ts';

/**
 * XB-03 — REST API for free-play blackjack (xì rách) tables + betting +
 * rotating dealer (issue #68, docs/xi-rach-breakdown.md).
 *
 * The HTTP layer only depends on the `BlackjackTableStore` interface, so
 * tests run against `InMemoryBlackjackTableStore` while production wires
 * the Prisma store (`db.ts`). Tables live in `BlackjackTable` from XB-01;
 * the shared chip wallet is `User.chipBalance` (this task's migration).
 *
 * Money flow (chip conservation — XB-06 audits the same ledger):
 * - join: wallet -> seat (buy-in). leave: seat -> wallet (full refund).
 *   topup: wallet -> seat. bet: seat -> the hand (held in
 *   `BlackjackHandPlayer.bet` until XB-04 settles it back to the seat).
 * - A wallet never goes negative: the Prisma store checks the balance
 *   inside its transaction and `User.chipBalance` has a DB CHECK
 *   backstop; the in-memory store checks before deducting.
 * - One bet per player per hand (`@@unique([handId, userId])` is the
 *   backstop). Replaying the same bet (same amount, same hand) returns
 *   the stored bet instead of deducting twice — that is the REST
 *   idempotency for this endpoint; a different amount in the same hand
 *   is a second bet and is rejected. Join/leave are naturally
 *   idempotent too: a second join finds the seat (`already_seated`),
 *   a second leave finds no seat (`not_seated`), so no chips move
 *   twice.
 *
 * Dealer rotation (Nguyen, 2026-12-07): the dealer seat moves clockwise
 * (increasing seat number, wrapping) to the next *eligible* seat at the
 * start of each hand. Eligible = active seat with at least
 * 5x maxBet chips at the table. A player who already bet in the hand
 * being opened cannot be its dealer (the dealer never bets in their
 * own hand), so the opener is skipped for that hand. When nobody is
 * eligible the hand cannot open (`no_eligible_dealer`); when the only
 * eligible seat is the current dealer, they stay dealer. There is
 * never more than one dealer per hand: the dealer is picked once, when
 * the hand is created, and stored on the hand + the table.
 *
 * A hand is created by the first bet on a table with no open hand
 * (status BETTING, dealer picked by the rotation above, table flips to
 * PLAYING). Later bets join that hand. XB-04 (WS gameplay) deals and
 * settles it; this task only opens betting.
 */

export const DEFAULT_STARTING_WALLET = 10000;
export const DEALER_MIN_CHIPS_MULTIPLIER = 5;
export const MAX_BLACKJACK_PLAYERS = 6;
export const MIN_BLACKJACK_PLAYERS = 2;
export const MAX_TABLE_NAME_LENGTH = 100;
/** Bets are bounded like TRN-01's starting chips (1,000,000). */
export const MAX_BET = 1_000_000;

export type BlackjackTableStatus = 'OPEN' | 'PLAYING' | 'CLOSED';
export type BlackjackHandStatus = 'BETTING' | 'PLAYING' | 'DEALER_PLAY' | 'SETTLED' | 'CANCELLED';

export interface BlackjackSeatRecord {
  id: string;
  tableId: string;
  userId: string;
  seatNumber: number;
  chipBalance: number;
  isActive: boolean;
}

export interface BlackjackTableRecord {
  id: string;
  name: string;
  status: BlackjackTableStatus;
  minBet: number;
  maxBet: number;
  maxPlayers: number;
  currentDealerSeatNumber: number | null;
  currentHandId: string | null;
  createdById: string;
  seats: BlackjackSeatRecord[];
  createdAt: Date;
}

export interface BlackjackHandSummary {
  id: string;
  tableId: string;
  handNumber: number;
  dealerUserId: string;
  status: BlackjackHandStatus;
  startedAt: Date | null;
  completedAt: Date | null;
}

/**
 * XB-06 — one settled hand as history shows it: the dealer's final
 * cards (revealed only at settle), every player's cards, bet, outcome
 * and payout. `net` is the player's chip change for the hand
 * (payout - bet: +400 on a 200 blackjack win, -200 on a bust).
 */
export interface BlackjackHistoryPlayer {
  userId: string;
  cards: Card[];
  bet: number;
  result: BlackjackSettleOutcome | null;
  payout: number;
  net: number;
}

export interface BlackjackHandHistoryEntry {
  id: string;
  tableId: string;
  handNumber: number;
  dealerUserId: string;
  dealerCards: Card[];
  /** Best value of the dealer's final cards (XB-02 `handValue`). */
  dealerValue: number;
  status: BlackjackHandStatus;
  startedAt: Date | null;
  completedAt: Date | null;
  players: BlackjackHistoryPlayer[];
}

/** One row of a hand's action log (BET / DEAL / HIT / STAND / SETTLE). */
export interface BlackjackHandActionEntry {
  userId: string;
  actionType: string;
  amount: number;
  sequence: number;
  createdAt: Date | null;
}

/** XB-06 — a settled hand replayed in full: cards + the action log. */
export interface BlackjackHandDetail extends BlackjackHandHistoryEntry {
  actions: BlackjackHandActionEntry[];
}

export interface BlackjackHandHistoryPage {
  hands: BlackjackHandHistoryEntry[];
  total: number;
  limit: number;
  offset: number;
}

/**
 * XB-06 — personal blackjack stats, counted from SETTLED hands only
 * (a hand still in play contributes nothing). `tableId` is null for
 * the all-tables view. Wins count blackjack / xì bàn / ngũ linh /
 * normal wins together; `blackjackCount` / `xiBanCount` /
 * `fiveCardCount` break the specials out. `handsDealt` counts hands
 * the player dealt (the dealer never bets, so those hands are not in
 * `handsPlayed`).
 */
export interface BlackjackPlayerStats {
  userId: string;
  tableId: string | null;
  handsPlayed: number;
  wins: number;
  losses: number;
  pushes: number;
  totalBet: number;
  totalPayout: number;
  /** Sum of (payout - bet) over settled hands. */
  totalProfit: number;
  blackjackCount: number;
  xiBanCount: number;
  fiveCardCount: number;
  handsDealt: number;
}

/** Outcomes that count as a win for the stats (XB-06). */
export const BLACKJACK_WIN_OUTCOMES: readonly BlackjackSettleOutcome[] = [
  'blackjack',
  'xi-ban',
  'five-card',
  'win',
];

export function isBlackjackWinOutcome(outcome: string): boolean {
  return (BLACKJACK_WIN_OUTCOMES as readonly string[]).includes(outcome);
}

/**
 * XB-07 — one row of the separate blackjack leaderboard
 * (`UserBlackjackPoints`, not poker `UserPoints`). Counts settled
 * hands only, in the player role — the dealer's net never lands in
 * `totalProfit` (same rule as XB-06 `BlackjackPlayerStats`); dealing
 * is tracked separately in `handsDealt`. `bestHand` is the best
 * outcome the player ever reached ('blackjack' | 'xi-ban' |
 * 'five-card' | 'win'), null before their first win.
 */
export interface UserBlackjackPointsRecord {
  userId: string;
  totalHands: number;
  totalWins: number;
  totalLosses: number;
  totalPushes: number;
  totalProfit: number;
  totalBet: number;
  totalPayout: number;
  blackjackCount: number;
  xiBanCount: number;
  fiveCardCount: number;
  handsDealt: number;
  bestHand: string | null;
}

export function zeroBlackjackPoints(userId: string): UserBlackjackPointsRecord {
  return {
    userId,
    totalHands: 0,
    totalWins: 0,
    totalLosses: 0,
    totalPushes: 0,
    totalProfit: 0,
    totalBet: 0,
    totalPayout: 0,
    blackjackCount: 0,
    xiBanCount: 0,
    fiveCardCount: 0,
    handsDealt: 0,
    bestHand: null,
  };
}

/** Best-hand ranking for XB-07 `bestHand` (xì dách > xì bàn > ngũ linh > thắng thường). */
const BLACKJACK_BEST_HAND_RANK: Record<string, number> = {
  blackjack: 4,
  'xi-ban': 3,
  'five-card': 2,
  win: 1,
};

export function betterBlackjackBestHand(
  current: string | null,
  candidate: string | null,
): string | null {
  if (candidate === null) return current;
  if (current === null) return candidate;
  return (BLACKJACK_BEST_HAND_RANK[candidate] ?? 0) > (BLACKJACK_BEST_HAND_RANK[current] ?? 0)
    ? candidate
    : current;
}

/**
 * XB-07 — fold one settled hand (player role) into a points row.
 * Pure, shared by the in-memory store; the Prisma store applies the
 * same deltas with `increment` in its settle transaction.
 */
export function applyBlackjackPointsDelta(
  previous: UserBlackjackPointsRecord,
  input: { outcome: BlackjackSettleOutcome; bet: number; payout: number },
): UserBlackjackPointsRecord {
  const win = isBlackjackWinOutcome(input.outcome);
  return {
    ...previous,
    totalHands: previous.totalHands + 1,
    totalWins: previous.totalWins + (win ? 1 : 0),
    totalLosses: previous.totalLosses + (input.outcome === 'lose' ? 1 : 0),
    totalPushes: previous.totalPushes + (input.outcome === 'push' ? 1 : 0),
    totalProfit: previous.totalProfit + (input.payout - input.bet),
    totalBet: previous.totalBet + input.bet,
    totalPayout: previous.totalPayout + input.payout,
    blackjackCount: previous.blackjackCount + (input.outcome === 'blackjack' ? 1 : 0),
    xiBanCount: previous.xiBanCount + (input.outcome === 'xi-ban' ? 1 : 0),
    fiveCardCount: previous.fiveCardCount + (input.outcome === 'five-card' ? 1 : 0),
    bestHand: win
      ? betterBlackjackBestHand(previous.bestHand, input.outcome)
      : previous.bestHand,
  };
}

export interface BlackjackBetRecord {
  handId: string;
  handNumber: number;
  dealerUserId: string;
  userId: string;
  bet: number;
  /** Seat chips left after the bet was deducted. */
  seatChipBalance: number;
}

export interface PublicBlackjackSeat {
  id: string;
  tableId: string;
  userId: string;
  seatNumber: number;
  chipBalance: number;
  isActive: boolean;
  /** True for the one seat holding this table's dealer seat. */
  dealer: boolean;
}

export interface PublicBlackjackTable {
  id: string;
  name: string;
  status: BlackjackTableStatus;
  minBet: number;
  maxBet: number;
  maxPlayers: number;
  currentDealerSeatNumber: number | null;
  currentHandId: string | null;
  createdById: string;
  seats: PublicBlackjackSeat[];
  createdAt: string;
}

export function toPublicBlackjackTable(t: BlackjackTableRecord): PublicBlackjackTable {
  return {
    id: t.id,
    name: t.name,
    status: t.status,
    minBet: t.minBet,
    maxBet: t.maxBet,
    maxPlayers: t.maxPlayers,
    currentDealerSeatNumber: t.currentDealerSeatNumber,
    currentHandId: t.currentHandId,
    createdById: t.createdById,
    seats: t.seats.map((s) => ({
      id: s.id,
      tableId: s.tableId,
      userId: s.userId,
      seatNumber: s.seatNumber,
      chipBalance: s.chipBalance,
      isActive: s.isActive,
      dealer: t.currentDealerSeatNumber !== null && s.seatNumber === t.currentDealerSeatNumber,
    })),
    createdAt: t.createdAt.toISOString(),
  };
}

export function toPublicBlackjackHand(h: BlackjackHandSummary): Record<string, unknown> {
  return {
    id: h.id,
    tableId: h.tableId,
    handNumber: h.handNumber,
    dealerUserId: h.dealerUserId,
    status: h.status,
    startedAt: h.startedAt ? h.startedAt.toISOString() : null,
    completedAt: h.completedAt ? h.completedAt.toISOString() : null,
  };
}

/** XB-06 — a history entry as the API returns it (dates as ISO strings). */
export function toPublicBlackjackHistoryEntry(
  entry: BlackjackHandHistoryEntry,
): Record<string, unknown> {
  return {
    id: entry.id,
    tableId: entry.tableId,
    handNumber: entry.handNumber,
    dealerUserId: entry.dealerUserId,
    dealerCards: entry.dealerCards,
    dealerValue: entry.dealerValue,
    status: entry.status,
    startedAt: entry.startedAt ? entry.startedAt.toISOString() : null,
    completedAt: entry.completedAt ? entry.completedAt.toISOString() : null,
    players: entry.players,
  };
}

/** XB-06 — a hand detail as the API returns it (dates as ISO strings). */
export function toPublicBlackjackHandDetail(entry: BlackjackHandDetail): Record<string, unknown> {
  return {
    ...toPublicBlackjackHistoryEntry(entry),
    actions: entry.actions.map((action) => ({
      ...action,
      createdAt: action.createdAt ? action.createdAt.toISOString() : null,
    })),
  };
}

export interface DealerCandidate {
  userId: string;
  seatNumber: number;
  chipBalance: number;
  isActive: boolean;
}

/**
 * Next dealer seat, clockwise from `currentDealerSeatNumber` (the seat
 * holding the dealer role in the previous hand, or null before the
 * first hand). Eligible seats are active and hold at least
 * `DEALER_MIN_CHIPS_MULTIPLIER * maxBet` chips; `excludeUserIds`
 * (players who already bet in the hand being opened) can never be its
 * dealer. Returns null when nobody at the table can deal.
 */
export function nextDealerSeatNumber(
  seats: readonly DealerCandidate[],
  currentDealerSeatNumber: number | null,
  maxBet: number,
  excludeUserIds: readonly string[] = [],
): number | null {
  const minChips = DEALER_MIN_CHIPS_MULTIPLIER * maxBet;
  const eligible = seats
    .filter(
      (s) => s.isActive && s.chipBalance >= minChips && !excludeUserIds.includes(s.userId),
    )
    .map((s) => s.seatNumber)
    .sort((a, b) => a - b);
  if (eligible.length === 0) return null;
  if (currentDealerSeatNumber === null) return eligible[0]!;
  const after = eligible.find((n) => n > currentDealerSeatNumber);
  if (after !== undefined) return after;
  // Wrap around to the lowest eligible seat; when the current dealer is
  // the only eligible seat, they stay dealer.
  return eligible[0]!;
}

/** Lowest free seat number (1..maxPlayers) among the active seats. */
export function nextFreeSeatNumber(
  seats: readonly { seatNumber: number; isActive: boolean }[],
  maxPlayers: number,
): number | null {
  const taken = new Set(seats.filter((s) => s.isActive).map((s) => s.seatNumber));
  for (let n = 1; n <= maxPlayers; n++) {
    if (!taken.has(n)) return n;
  }
  return null;
}

export interface BlackjackTableCreateInput {
  name: string;
  minBet: number;
  maxBet: number;
  maxPlayers: number;
}

type CreateValidation =
  | { ok: true; input: BlackjackTableCreateInput }
  | { ok: false; message: string };

/** Validate a create-table body. `maxPlayers` defaults to 6. */
export function validateBlackjackTableCreate(body: Record<string, unknown>): CreateValidation {
  const name = typeof body['name'] === 'string' ? body['name'].trim() : '';
  if (name.length === 0 || name.length > MAX_TABLE_NAME_LENGTH) {
    return {
      ok: false,
      message: `name must be a non-empty string of at most ${MAX_TABLE_NAME_LENGTH} characters`,
    };
  }
  const minBet = body['minBet'];
  if (typeof minBet !== 'number' || !Number.isInteger(minBet) || minBet < 1 || minBet > MAX_BET) {
    return { ok: false, message: `minBet must be an integer between 1 and ${MAX_BET}` };
  }
  const maxBet = body['maxBet'];
  if (typeof maxBet !== 'number' || !Number.isInteger(maxBet) || maxBet < minBet || maxBet > MAX_BET) {
    return {
      ok: false,
      message: `maxBet must be an integer between minBet and ${MAX_BET}`,
    };
  }
  const maxPlayersRaw = body['maxPlayers'];
  let maxPlayers = MAX_BLACKJACK_PLAYERS;
  if (maxPlayersRaw !== undefined) {
    if (
      typeof maxPlayersRaw !== 'number' ||
      !Number.isInteger(maxPlayersRaw) ||
      maxPlayersRaw < MIN_BLACKJACK_PLAYERS ||
      maxPlayersRaw > MAX_BLACKJACK_PLAYERS
    ) {
      return {
        ok: false,
        message: `maxPlayers must be an integer between ${MIN_BLACKJACK_PLAYERS} and ${MAX_BLACKJACK_PLAYERS}`,
      };
    }
    maxPlayers = maxPlayersRaw;
  }
  return { ok: true, input: { name, minBet, maxBet, maxPlayers } };
}

/** Validate a chip amount body field (`buyIn` / `amount` / `bet`). */
export function validateChipAmount(
  body: Record<string, unknown>,
  field: string,
): { ok: true; amount: number } | { ok: false; message: string } {
  const amount = body[field];
  if (typeof amount !== 'number' || !Number.isInteger(amount) || amount < 1 || amount > MAX_BET) {
    return { ok: false, message: `${field} must be an integer between 1 and ${MAX_BET}` };
  }
  return { ok: true, amount };
}

export type BlackjackJoinResult =
  | {
      ok: true;
      table: BlackjackTableRecord;
      seat: BlackjackSeatRecord;
      walletBalance: number;
    }
  | {
      ok: false;
      reason:
        | 'table_not_found'
        | 'table_closed'
        | 'table_full'
        | 'already_seated'
        | 'insufficient_wallet'
        | 'buy_in_too_small';
    };

export type BlackjackLeaveResult =
  | {
      ok: true;
      table: BlackjackTableRecord;
      /** Chips returned from the seat to the wallet. */
      refundedChips: number;
      walletBalance: number;
    }
  | {
      ok: false;
      reason: 'table_not_found' | 'not_seated' | 'has_active_bet' | 'dealer_of_active_hand';
    };

/**
 * XB-08 — admin closes a table: the open hand (if any) is cancelled
 * with every bet refunded to its seat — a cancelled hand is a push
 * for everyone, no cards were ever settled — then every seat's chips
 * go back to its owner's wallet and the table becomes CLOSED.
 */
export type BlackjackCloseTableResult =
  | {
      ok: true;
      table: BlackjackTableRecord;
      /** The open hand that was cancelled, or null when there was none. */
      cancelledHandId: string | null;
      /** Chips returned from each seat to its owner's wallet. */
      refundedSeats: Array<{ userId: string; refundedChips: number }>;
    }
  | { ok: false; reason: 'table_not_found' | 'table_closed' };

/**
 * XB-08 — admin kicks a player off a table: same chips as `leave`
 * (the seat's full balance back to the wallet), same refusals — a
 * player with a bet in the open hand, or dealing it, cannot be
 * kicked mid-hand; the admin closes the table instead.
 */
export type BlackjackKickResult = BlackjackLeaveResult;

export type BlackjackTopUpResult =
  | {
      ok: true;
      table: BlackjackTableRecord;
      seat: BlackjackSeatRecord;
      walletBalance: number;
    }
  | {
      ok: false;
      reason: 'table_not_found' | 'table_closed' | 'not_seated' | 'insufficient_wallet';
    };

export type BlackjackBetResult =
  | {
      ok: true;
      table: BlackjackTableRecord;
      hand: BlackjackHandSummary;
      bet: BlackjackBetRecord;
      /** True when this request replayed an identical earlier bet. */
      replayed: boolean;
    }
  | {
      ok: false;
      reason:
        | 'table_not_found'
        | 'table_closed'
        | 'not_seated'
        | 'betting_closed'
        | 'bet_out_of_range'
        | 'insufficient_seat_chips'
        | 'dealer_cannot_bet'
        | 'no_eligible_dealer'
        | 'already_bet';
    };

export interface BlackjackTableStore {
  createTable(
    input: BlackjackTableCreateInput & { createdById: string },
  ): Promise<BlackjackTableRecord>;
  /** Open + in-play tables, oldest first. Closed tables are not listed. */
  listTables(): Promise<BlackjackTableRecord[]>;
  /**
   * XB-08 — every table including CLOSED ones, oldest first. The
   * admin overview reads this; players only ever see `listTables`.
   */
  listAllTables(): Promise<BlackjackTableRecord[]>;
  findById(id: string): Promise<BlackjackTableRecord | null>;
  /**
   * Buy in: move `buyIn` chips wallet -> a new seat (lowest free seat
   * number). `buyIn` must be at least the table's minBet. Fails when
   * the table is closed/full, the user already has a seat, or the
   * wallet is short.
   */
  join(tableId: string, userId: string, buyIn: number): Promise<BlackjackJoinResult>;
  /**
   * Leave: refund the seat's full chip balance to the wallet and remove
   * the seat. Refused while the user has a bet in the table's open hand
   * or is dealing it — those chips are at stake until XB-04 settles.
   */
  leave(tableId: string, userId: string): Promise<BlackjackLeaveResult>;
  /**
   * XB-08 — admin kick: exactly `leave`, but for another user (the
   * admin is the caller, the kicked player owns the seat). Same
   * refunds, same mid-hand refusals.
   */
  kick(tableId: string, userId: string): Promise<BlackjackKickResult>;
  /**
   * XB-08 — admin close: cancel the open hand (bets refunded to
   * seats), refund every seat to its wallet, mark the table CLOSED.
   * The gateway clears the table's live hand + timers when the REST
   * route reports the close through `BlackjackGatewayEvents`.
   */
  closeTable(tableId: string): Promise<BlackjackCloseTableResult>;
  /** Top up a seat from the wallet (the "nạp thêm" half of XB-03). */
  topUp(tableId: string, userId: string, amount: number): Promise<BlackjackTopUpResult>;
  /**
   * Bet `amount` in the table's open hand: creates the hand (BETTING,
   * dealer picked by rotation) when there is none, or joins the open
   * one. The bet is deducted from the seat at once and held in the
   * hand until XB-04 settles it.
   */
  bet(tableId: string, userId: string, amount: number): Promise<BlackjackBetResult>;
  /**
   * XB-04 — the table's open hand still in BETTING, with its bets, or
   * null when there is none (no hand, or the hand already moved past
   * betting). The gateway deals from this.
   */
  openHand(tableId: string): Promise<BlackjackOpenHand | null>;
  /**
   * XB-04 — record the deal: the hand moves BETTING -> PLAYING with
   * the dealer cards and each player's dealt cards. A DEAL action row
   * is written for the hand.
   */
  deal(
    tableId: string,
    handId: string,
    input: BlackjackDealInput,
  ): Promise<BlackjackDealResult>;
  /**
   * XB-04 — record one HIT / STAND action for the hand (best-effort
   * history for XB-06). Returns false when the hand does not exist.
   */
  recordAction(
    tableId: string,
    handId: string,
    userId: string,
    actionType: 'HIT' | 'STAND',
    amount?: number,
  ): Promise<boolean>;
  /**
   * XB-04 — settle the hand: the hand moves to SETTLED (completedAt
   * set), each player's result + payout is recorded, payouts are
   * credited to the players' seats, the dealer seat takes the net
   * (`dealerNet` = bets held - payouts, floored at 0 — see below),
   * SETTLE action rows are written, and the table flips back to OPEN.
   * Idempotent: settling an already-SETTLED hand returns ok with
   * `alreadySettled: true` and moves no chips (XB-06).
   *
   * Dealer floor: the dealer only has to hold 5x maxBet to deal
   * (XB-03), but a table of special wins can owe more than that — the
   * players are always paid in full, and the dealer seat stops at 0.
   * The shortfall is the house covering the dealer, and it can only
   * happen when several players hit specials at big bets in one hand.
   */
  settle(
    tableId: string,
    handId: string,
    input: BlackjackSettleInput,
  ): Promise<BlackjackSettleResult>;
  /**
   * XB-06 — settled hands at one table, newest first (by hand number),
   * paginated. Only SETTLED hands appear: cards are revealed only at
   * settle, so a hand still in play is never history.
   */
  listHandHistory(
    tableId: string,
    limit: number,
    offset: number,
  ): Promise<BlackjackHandHistoryPage>;
  /**
   * XB-06 — one settled hand replayed in full (cards, bets, results,
   * action log). Returns null for an unknown hand — or a hand that has
   * not settled yet, so its cards never leak through this endpoint.
   */
  getHandDetail(tableId: string, handId: string): Promise<BlackjackHandDetail | null>;
  /**
   * XB-06 — one player's stats from settled hands. With `tableId` the
   * stats cover that table only; without it, every table.
   */
  playerStats(userId: string, tableId?: string): Promise<BlackjackPlayerStats>;
  /**
   * XB-07 — one player's persisted leaderboard row
   * (`UserBlackjackPoints`), or null when they never played a settled
   * hand. Updated by `settle` only — a hand still in play contributes
   * nothing, and a re-settle adds nothing (idempotent).
   */
  getUserBlackjackPoints(userId: string): Promise<UserBlackjackPointsRecord | null>;
  /**
   * XB-07 — the whole blackjack leaderboard, best first: total profit
   * desc, then total wins desc (ties break by user id, deterministic).
   * Only players with a points row appear.
   */
  listBlackjackLeaderboard(): Promise<UserBlackjackPointsRecord[]>;
}

export interface BlackjackOpenHand {
  hand: BlackjackHandSummary;
  bets: BlackjackBetRecord[];
}

export interface BlackjackDealPlayerInput {
  userId: string;
  cards: Card[];
  /** 'BLACKJACK' when dealt blackjack, 'DONE' when dealt xì bàn (two aces). */
  status: 'PLAYING' | 'BLACKJACK' | 'DONE';
}

export interface BlackjackDealInput {
  dealerCards: Card[];
  players: BlackjackDealPlayerInput[];
}

export type BlackjackDealResult =
  | { ok: true; hand: BlackjackHandSummary }
  | { ok: false; reason: 'hand_not_found' | 'hand_not_betting' };

export interface BlackjackSettlePlayerInput {
  userId: string;
  cards: Card[];
  outcome: BlackjackSettleOutcome;
  payout: number;
}

export interface BlackjackSettleInput {
  dealerCards: Card[];
  players: BlackjackSettlePlayerInput[];
  /**
   * Net chips for the dealer seat: sum(bets) - sum(payouts). May be
   * negative; the store floors the dealer seat at 0 (see `settle`).
   */
  dealerNet: number;
}

export type BlackjackSettleResult =
  | { ok: true; table: BlackjackTableRecord; alreadySettled: boolean }
  | { ok: false; reason: 'hand_not_found' | 'hand_not_playing' };

/** Hands that are still in play: a bet or a leave is blocked by them. */
const UNSETTLED_HAND_STATUSES: readonly BlackjackHandStatus[] = [
  'BETTING',
  'PLAYING',
  'DEALER_PLAY',
];

export class InMemoryBlackjackTableStore implements BlackjackTableStore {
  private byId = new Map<string, BlackjackTableRecord>();
  /**
   * Hands, by table id: the in-memory store owns hand state the same
   * way the Prisma store owns `BlackjackHand` rows (dealer, status,
   * bets). `cards` are empty until XB-04 deals.
   */
  private hands = new Map<string, BlackjackHandSummary>();
  private handBets = new Map<string, Map<string, BlackjackBetRecord>>();
  private handNumbers = new Map<string, number>();
  /**
   * XB-04 — dealt cards + settle results per hand, mirroring the
   * `BlackjackHand` / `BlackjackHandPlayer` rows the Prisma store
   * keeps (XB-06 history reads them there; the live game itself reads
   * the gateway's live hand, not this map).
   */
  private handCards = new Map<
    string,
    {
      dealerCards: Card[];
      players: Map<string, { cards: Card[]; status: string; result: string | null; payout: number }>;
    }
  >();
  /** XB-04 — next `BlackjackAction.sequence` per hand. */
  private actionSequences = new Map<string, number>();
  /** XB-04 — recorded HIT / STAND / DEAL / SETTLE actions per hand (parity with the Prisma rows). */
  private handActions = new Map<
    string,
    Array<{ userId: string; actionType: string; amount: number; sequence: number; createdAt: Date }>
  >();
  /**
   * XB-07 — persisted leaderboard rows, mirroring `UserBlackjackPoints`.
   * Updated only by `settle` (settled hands only; a re-settle returns
   * early, so nothing is counted twice).
   */
  private blackjackPoints = new Map<string, UserBlackjackPointsRecord>();
  private wallets: {
    walletBalance(userId: string): Promise<number | null>;
    adjustWallet(userId: string, delta: number): Promise<number | null>;
  };

  constructor(wallets: {
    walletBalance(userId: string): Promise<number | null>;
    adjustWallet(userId: string, delta: number): Promise<number | null>;
  }) {
    this.wallets = wallets;
  }

  async createTable(
    input: BlackjackTableCreateInput & { createdById: string },
  ): Promise<BlackjackTableRecord> {
    const table: BlackjackTableRecord = {
      id: randomUUID(),
      name: input.name,
      status: 'OPEN',
      minBet: input.minBet,
      maxBet: input.maxBet,
      maxPlayers: input.maxPlayers,
      currentDealerSeatNumber: null,
      currentHandId: null,
      seats: [],
      createdById: input.createdById,
      createdAt: new Date(),
    };
    this.byId.set(table.id, table);
    return table;
  }

  async listTables(): Promise<BlackjackTableRecord[]> {
    return [...this.byId.values()]
      .filter((t) => t.status !== 'CLOSED')
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }

  async listAllTables(): Promise<BlackjackTableRecord[]> {
    return [...this.byId.values()].sort(
      (a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
    );
  }

  async findById(id: string): Promise<BlackjackTableRecord | null> {
    return this.byId.get(id) ?? null;
  }

  private activeSeat(table: BlackjackTableRecord, userId: string): BlackjackSeatRecord | null {
    return table.seats.find((s) => s.userId === userId && s.isActive) ?? null;
  }

  private currentHand(table: BlackjackTableRecord): BlackjackHandSummary | null {
    if (!table.currentHandId) return null;
    return this.hands.get(table.currentHandId) ?? null;
  }

  async join(tableId: string, userId: string, buyIn: number): Promise<BlackjackJoinResult> {
    const table = this.byId.get(tableId);
    if (!table) return { ok: false, reason: 'table_not_found' };
    if (table.status === 'CLOSED') return { ok: false, reason: 'table_closed' };
    if (this.activeSeat(table, userId)) return { ok: false, reason: 'already_seated' };
    if (buyIn < table.minBet) return { ok: false, reason: 'buy_in_too_small' };
    const seatNumber = nextFreeSeatNumber(table.seats, table.maxPlayers);
    if (seatNumber === null) return { ok: false, reason: 'table_full' };
    const walletBalance = await this.wallets.adjustWallet(userId, -buyIn);
    if (walletBalance === null) return { ok: false, reason: 'insufficient_wallet' };
    // No await between this check and the insert: a concurrent join for
    // the same user that slipped in while the wallet was adjusted gets
    // its buy-in refunded instead of a second seat.
    if (this.activeSeat(table, userId)) {
      await this.wallets.adjustWallet(userId, buyIn);
      return { ok: false, reason: 'already_seated' };
    }
    const seat: BlackjackSeatRecord = {
      id: randomUUID(),
      tableId: table.id,
      userId,
      seatNumber,
      chipBalance: buyIn,
      isActive: true,
    };
    table.seats.push(seat);
    table.seats.sort((a, b) => a.seatNumber - b.seatNumber);
    return { ok: true, table, seat, walletBalance };
  }

  async leave(tableId: string, userId: string): Promise<BlackjackLeaveResult> {
    const table = this.byId.get(tableId);
    if (!table) return { ok: false, reason: 'table_not_found' };
    const seat = this.activeSeat(table, userId);
    if (!seat) return { ok: false, reason: 'not_seated' };
    const hand = this.currentHand(table);
    if (hand && UNSETTLED_HAND_STATUSES.includes(hand.status)) {
      if (hand.dealerUserId === userId) return { ok: false, reason: 'dealer_of_active_hand' };
      if (this.handBets.get(hand.id)?.has(userId)) {
        return { ok: false, reason: 'has_active_bet' };
      }
    }
    const refundedChips = seat.chipBalance;
    // Mark inactive before the wallet credit awaits, so a concurrent
    // leave sees no seat and cannot refund twice.
    seat.isActive = false;
    const walletBalance = await this.wallets.adjustWallet(userId, refundedChips);
    if (walletBalance === null) {
      seat.isActive = true;
      throw new Error('blackjack leave: wallet credit failed for an existing user');
    }
    table.seats = table.seats.filter((s) => s.id !== seat.id);
    return { ok: true, table, refundedChips, walletBalance };
  }

  async kick(tableId: string, userId: string): Promise<BlackjackKickResult> {
    // XB-08 — a kick is a leave performed by an admin on another
    // user's seat: same refund, same mid-hand refusals. The caller
    // check (admin-only) lives in the REST route, not the store.
    return this.leave(tableId, userId);
  }

  async closeTable(tableId: string): Promise<BlackjackCloseTableResult> {
    const table = this.byId.get(tableId);
    if (!table) return { ok: false, reason: 'table_not_found' };
    if (table.status === 'CLOSED') return { ok: false, reason: 'table_closed' };
    // Cancel the open hand first: every bet goes back to its seat, so
    // a cancelled hand is a push for everyone — nobody loses chips
    // to a table that no longer exists.
    let cancelledHandId: string | null = null;
    const hand = this.currentHand(table);
    if (hand && UNSETTLED_HAND_STATUSES.includes(hand.status)) {
      const bets = this.handBets.get(hand.id);
      if (bets) {
        for (const bet of bets.values()) {
          const seat = this.activeSeat(table, bet.userId);
          if (seat) seat.chipBalance += bet.bet;
        }
      }
      hand.status = 'CANCELLED';
      hand.completedAt = new Date();
      cancelledHandId = hand.id;
    }
    // Then refund every seat to its owner's wallet. The seat is
    // deactivated before the wallet credit awaits (same as `leave`),
    // so a concurrent leave cannot refund twice.
    const refundedSeats: Array<{ userId: string; refundedChips: number }> = [];
    for (const seat of [...table.seats]) {
      if (!seat.isActive) continue;
      const refundedChips = seat.chipBalance;
      seat.isActive = false;
      const walletBalance = await this.wallets.adjustWallet(seat.userId, refundedChips);
      if (walletBalance === null) {
        seat.isActive = true;
        throw new Error('blackjack closeTable: wallet credit failed for an existing user');
      }
      refundedSeats.push({ userId: seat.userId, refundedChips });
    }
    table.seats = [];
    table.status = 'CLOSED';
    table.currentHandId = null;
    return { ok: true, table, cancelledHandId, refundedSeats };
  }

  async topUp(tableId: string, userId: string, amount: number): Promise<BlackjackTopUpResult> {
    const table = this.byId.get(tableId);
    if (!table) return { ok: false, reason: 'table_not_found' };
    if (table.status === 'CLOSED') return { ok: false, reason: 'table_closed' };
    const seat = this.activeSeat(table, userId);
    if (!seat) return { ok: false, reason: 'not_seated' };
    const walletBalance = await this.wallets.adjustWallet(userId, -amount);
    if (walletBalance === null) return { ok: false, reason: 'insufficient_wallet' };
    seat.chipBalance += amount;
    return { ok: true, table, seat, walletBalance };
  }

  async bet(tableId: string, userId: string, amount: number): Promise<BlackjackBetResult> {
    const table = this.byId.get(tableId);
    if (!table) return { ok: false, reason: 'table_not_found' };
    if (table.status === 'CLOSED') return { ok: false, reason: 'table_closed' };
    const seat = this.activeSeat(table, userId);
    if (!seat) return { ok: false, reason: 'not_seated' };
    if (amount < table.minBet || amount > table.maxBet) {
      return { ok: false, reason: 'bet_out_of_range' };
    }
    let hand = this.currentHand(table);
    if (hand && !UNSETTLED_HAND_STATUSES.includes(hand.status)) {
      // The previous hand settled (or was cancelled): the next bet
      // opens a fresh one.
      hand = null;
    }
    if (hand && hand.status !== 'BETTING') {
      return { ok: false, reason: 'betting_closed' };
    }
    if (hand) {
      if (hand.dealerUserId === userId) return { ok: false, reason: 'dealer_cannot_bet' };
      const existing = this.handBets.get(hand.id)?.get(userId);
      if (existing) {
        if (existing.bet === amount) {
          return { ok: true, table, hand, bet: existing, replayed: true };
        }
        return { ok: false, reason: 'already_bet' };
      }
    }
    if (seat.chipBalance < amount) return { ok: false, reason: 'insufficient_seat_chips' };
    // No await from here on: the hand open + seat deduct land together.
    if (!hand) {
      const dealerSeatNumber = nextDealerSeatNumber(
        table.seats,
        table.currentDealerSeatNumber,
        table.maxBet,
        [userId],
      );
      if (dealerSeatNumber === null) return { ok: false, reason: 'no_eligible_dealer' };
      const dealerSeat = table.seats.find((s) => s.seatNumber === dealerSeatNumber)!;
      const handNumber = (this.handNumbers.get(table.id) ?? 0) + 1;
      this.handNumbers.set(table.id, handNumber);
      hand = {
        id: randomUUID(),
        tableId: table.id,
        handNumber,
        dealerUserId: dealerSeat.userId,
        status: 'BETTING',
        startedAt: new Date(),
        completedAt: null,
      };
      this.hands.set(hand.id, hand);
      this.handBets.set(hand.id, new Map());
      table.currentHandId = hand.id;
      table.currentDealerSeatNumber = dealerSeatNumber;
      table.status = 'PLAYING';
    }
    seat.chipBalance -= amount;
    const bet: BlackjackBetRecord = {
      handId: hand.id,
      handNumber: hand.handNumber,
      dealerUserId: hand.dealerUserId,
      userId,
      bet: amount,
      seatChipBalance: seat.chipBalance,
    };
    this.handBets.get(hand.id)!.set(userId, bet);
    // XB-06 — the BET row the Prisma store writes too, so the hand
    // replay shows the bet in the action log.
    const sequence = (this.actionSequences.get(hand.id) ?? 0) + 1;
    this.actionSequences.set(hand.id, sequence);
    const actions = this.handActions.get(hand.id) ?? [];
    actions.push({ userId, actionType: 'BET', amount, sequence, createdAt: new Date() });
    this.handActions.set(hand.id, actions);
    return { ok: true, table, hand, bet, replayed: false };
  }

  async openHand(tableId: string): Promise<BlackjackOpenHand | null> {
    const table = this.byId.get(tableId);
    if (!table) return null;
    const hand = this.currentHand(table);
    if (!hand || hand.status !== 'BETTING') return null;
    const bets = [...(this.handBets.get(hand.id)?.values() ?? [])];
    return { hand, bets };
  }

  async deal(
    tableId: string,
    handId: string,
    input: BlackjackDealInput,
  ): Promise<BlackjackDealResult> {
    const table = this.byId.get(tableId);
    if (!table) return { ok: false, reason: 'hand_not_found' };
    const hand = this.hands.get(handId);
    if (!hand || hand.tableId !== tableId) return { ok: false, reason: 'hand_not_found' };
    if (hand.status !== 'BETTING') return { ok: false, reason: 'hand_not_betting' };
    hand.status = 'PLAYING';
    const players = new Map<
      string,
      { cards: Card[]; status: string; result: string | null; payout: number }
    >();
    for (const player of input.players) {
      players.set(player.userId, {
        cards: [...player.cards],
        status: player.status === 'DONE' ? 'DONE' : player.status,
        result: null,
        payout: 0,
      });
    }
    this.handCards.set(handId, { dealerCards: [...input.dealerCards], players });
    const sequence = (this.actionSequences.get(handId) ?? 0) + 1;
    this.actionSequences.set(handId, sequence);
    const actions = this.handActions.get(handId) ?? [];
    actions.push({ userId: hand.dealerUserId, actionType: 'DEAL', amount: 0, sequence, createdAt: new Date() });
    this.handActions.set(handId, actions);
    return { ok: true, hand };
  }

  async recordAction(
    tableId: string,
    handId: string,
    userId: string,
    actionType: 'HIT' | 'STAND',
    amount = 0,
  ): Promise<boolean> {
    const hand = this.hands.get(handId);
    if (!hand || hand.tableId !== tableId) return false;
    const sequence = (this.actionSequences.get(handId) ?? 0) + 1;
    this.actionSequences.set(handId, sequence);
    const actions = this.handActions.get(handId) ?? [];
    actions.push({ userId, actionType, amount, sequence, createdAt: new Date() });
    this.handActions.set(handId, actions);
    return true;
  }

  async settle(
    tableId: string,
    handId: string,
    input: BlackjackSettleInput,
  ): Promise<BlackjackSettleResult> {
    const table = this.byId.get(tableId);
    if (!table) return { ok: false, reason: 'hand_not_found' };
    const hand = this.hands.get(handId);
    if (!hand || hand.tableId !== tableId) return { ok: false, reason: 'hand_not_found' };
    if (hand.status === 'SETTLED') return { ok: true, table, alreadySettled: true };
    if (hand.status !== 'PLAYING' && hand.status !== 'DEALER_PLAY') {
      return { ok: false, reason: 'hand_not_playing' };
    }
    hand.status = 'SETTLED';
    hand.completedAt = new Date();
    const stored = this.handCards.get(handId);
    if (stored) {
      stored.dealerCards = [...input.dealerCards];
      for (const result of input.players) {
        const entry = stored.players.get(result.userId);
        if (entry) {
          entry.cards = [...result.cards];
          entry.status = 'DONE';
          entry.result = result.outcome;
          entry.payout = result.payout;
        }
      }
    }
    for (const result of input.players) {
      const seat = this.activeSeat(table, result.userId);
      if (seat) seat.chipBalance += result.payout;
      const sequence = (this.actionSequences.get(handId) ?? 0) + 1;
      this.actionSequences.set(handId, sequence);
      const actions = this.handActions.get(handId) ?? [];
      actions.push({ userId: result.userId, actionType: 'SETTLE', amount: result.payout, sequence, createdAt: new Date() });
      this.handActions.set(handId, actions);
      // XB-07 — fold the settled hand into the leaderboard row. The
      // bet is what the player staked (held in `handBets` since XB-03),
      // so profit is payout − bet, in the player role only.
      const betRecord = this.handBets.get(handId)?.get(result.userId);
      const previous =
        this.blackjackPoints.get(result.userId) ?? zeroBlackjackPoints(result.userId);
      this.blackjackPoints.set(
        result.userId,
        applyBlackjackPointsDelta(previous, {
          outcome: result.outcome,
          bet: betRecord?.bet ?? 0,
          payout: result.payout,
        }),
      );
    }
    // XB-07 — dealing counts too, but only as `handsDealt`: the
    // dealer's net never enters `totalProfit` (see the record doc).
    const dealerPoints =
      this.blackjackPoints.get(hand.dealerUserId) ?? zeroBlackjackPoints(hand.dealerUserId);
    this.blackjackPoints.set(hand.dealerUserId, {
      ...dealerPoints,
      handsDealt: dealerPoints.handsDealt + 1,
    });
    const dealerSeat = this.activeSeat(table, hand.dealerUserId);
    if (dealerSeat) {
      // Dealer floor: players are always paid in full; the dealer
      // seat stops at 0 (see the `settle` doc on the interface).
      dealerSeat.chipBalance = Math.max(0, dealerSeat.chipBalance + input.dealerNet);
    }
    table.status = 'OPEN';
    return { ok: true, table, alreadySettled: false };
  }

  /**
   * XB-06 — one settled hand as a history entry, from the in-memory
   * maps (the Prisma store reads the same rows). A hand with no dealt
   * cards (settled before a deal — impossible through the gateway,
   * but defensive) still lists with empty cards.
   */
  private historyEntry(hand: BlackjackHandSummary): BlackjackHandHistoryEntry {
    const stored = this.handCards.get(hand.id);
    const bets = this.handBets.get(hand.id) ?? new Map<string, BlackjackBetRecord>();
    const players: BlackjackHistoryPlayer[] = [...bets.values()]
      .sort((a, b) => a.userId.localeCompare(b.userId))
      .map((betRecord) => {
        const entry = stored?.players.get(betRecord.userId);
        const payout = entry?.payout ?? 0;
        return {
          userId: betRecord.userId,
          cards: entry ? [...entry.cards] : [],
          bet: betRecord.bet,
          result: (entry?.result ?? null) as BlackjackSettleOutcome | null,
          payout,
          net: payout - betRecord.bet,
        };
      });
    const dealerCards = stored ? [...stored.dealerCards] : [];
    return {
      id: hand.id,
      tableId: hand.tableId,
      handNumber: hand.handNumber,
      dealerUserId: hand.dealerUserId,
      dealerCards,
      dealerValue: handValue(dealerCards),
      status: hand.status,
      startedAt: hand.startedAt,
      completedAt: hand.completedAt,
      players,
    };
  }

  async listHandHistory(
    tableId: string,
    limit: number,
    offset: number,
  ): Promise<BlackjackHandHistoryPage> {
    const settled = [...this.hands.values()]
      .filter((hand) => hand.tableId === tableId && hand.status === 'SETTLED')
      .sort((a, b) => b.handNumber - a.handNumber);
    return {
      hands: settled.slice(offset, offset + limit).map((hand) => this.historyEntry(hand)),
      total: settled.length,
      limit,
      offset,
    };
  }

  async getHandDetail(tableId: string, handId: string): Promise<BlackjackHandDetail | null> {
    const hand = this.hands.get(handId);
    if (!hand || hand.tableId !== tableId || hand.status !== 'SETTLED') return null;
    const actions = [...(this.handActions.get(handId) ?? [])]
      .sort((a, b) => a.sequence - b.sequence)
      .map((action) => ({ ...action }));
    return { ...this.historyEntry(hand), actions };
  }

  async playerStats(userId: string, tableId?: string): Promise<BlackjackPlayerStats> {
    const stats: BlackjackPlayerStats = {
      userId,
      tableId: tableId ?? null,
      handsPlayed: 0,
      wins: 0,
      losses: 0,
      pushes: 0,
      totalBet: 0,
      totalPayout: 0,
      totalProfit: 0,
      blackjackCount: 0,
      xiBanCount: 0,
      fiveCardCount: 0,
      handsDealt: 0,
    };
    for (const hand of this.hands.values()) {
      if (hand.status !== 'SETTLED') continue;
      if (tableId !== undefined && hand.tableId !== tableId) continue;
      if (hand.dealerUserId === userId) stats.handsDealt += 1;
      const entry = this.historyEntry(hand).players.find((p) => p.userId === userId);
      if (!entry || entry.result === null) continue;
      stats.handsPlayed += 1;
      stats.totalBet += entry.bet;
      stats.totalPayout += entry.payout;
      stats.totalProfit += entry.net;
      if (entry.result === 'push') {
        stats.pushes += 1;
      } else if (isBlackjackWinOutcome(entry.result)) {
        stats.wins += 1;
        if (entry.result === 'blackjack') stats.blackjackCount += 1;
        if (entry.result === 'xi-ban') stats.xiBanCount += 1;
        if (entry.result === 'five-card') stats.fiveCardCount += 1;
      } else {
        stats.losses += 1;
      }
    }
    return stats;
  }

  async getUserBlackjackPoints(userId: string): Promise<UserBlackjackPointsRecord | null> {
    const row = this.blackjackPoints.get(userId);
    return row ? { ...row } : null;
  }

  async listBlackjackLeaderboard(): Promise<UserBlackjackPointsRecord[]> {
    return [...this.blackjackPoints.values()]
      .map((row) => ({ ...row }))
      .sort(
        (a, b) =>
          b.totalProfit - a.totalProfit ||
          b.totalWins - a.totalWins ||
          a.userId.localeCompare(b.userId),
      );
  }
}
