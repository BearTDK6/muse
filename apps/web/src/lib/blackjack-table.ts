import type { Card } from './poker-table';

/**
 * XB-05 — pure helpers for the blackjack table UI (docs/api-contract.md
 * §1.11 + §2 XB-04).
 *
 * This module is deliberately free of React and Socket.IO: everything
 * in here is a pure function over the `blackjack:state` snapshot shape,
 * so it is unit-tested with plain `node --test` (see
 * `apps/web/test/xb-05.test.ts`).
 *
 * The shapes mirror the server exactly (`apps/server/src/blackjack.ts`
 * `PublicBlackjackTable` / `PublicBlackjackSeat`, and
 * `apps/server/src/blackjack-game.ts` `PublicBlackjackHandView` /
 * `BlackjackSnapshot`). The server stays authoritative: the client
 * derives what the panels may offer from the snapshot, and the gateway
 * still validates every bet / deal / action — a rejection surfaces
 * the server's error code in the UI.
 *
 * Card visibility is decided server-side (the snapshot only carries
 * the viewer's own cards, the dealer's up card, and everyone else's
 * count + status until the reveal). The UI renders `cards` when
 * present and a card back for each remaining `cardCount`, so a hidden
 * card can never leak through the client.
 */

export type BlackjackTableStatus = 'OPEN' | 'PLAYING' | 'CLOSED';

export interface BlackjackProfile {
  id: string;
  fullName: string;
  nickname: string | null;
  avatarUrl: string | null;
  department: string | null;
  role: string;
  createdAt: string;
}

export interface BlackjackSeatView {
  id: string;
  tableId: string;
  userId: string;
  seatNumber: number;
  chipBalance: number;
  isActive: boolean;
  /** True for the one seat holding this table's dealer seat. */
  dealer: boolean;
  /** Public profile, attached by the REST lobby routes (XB-03). */
  user: BlackjackProfile | null;
}

export interface BlackjackTableView {
  id: string;
  name: string;
  status: BlackjackTableStatus;
  minBet: number;
  maxBet: number;
  maxPlayers: number;
  currentDealerSeatNumber: number | null;
  currentHandId: string | null;
  createdById: string;
  seats: BlackjackSeatView[];
  createdAt: string;
}

export type BlackjackLivePhase = 'BETTING' | 'PLAYING' | 'DEALER_PLAY' | 'SETTLED';

export type BlackjackLivePlayerStatus =
  | 'BETTING'
  | 'PLAYING'
  | 'STAND'
  | 'BUST'
  | 'BLACKJACK'
  | 'FIVE_CARD'
  | 'DONE';

export type BlackjackSettleOutcome =
  | 'blackjack'
  | 'xi-ban'
  | 'five-card'
  | 'win'
  | 'push'
  | 'lose';

export interface BlackjackSettleResult {
  userId: string;
  bet: number;
  outcome: BlackjackSettleOutcome;
  /** Chips returned to the player's seat, stake included. */
  payout: number;
  /** Net change for the player: payout - bet. */
  net: number;
}

export interface BlackjackPlayerView {
  userId: string;
  bet: number;
  cardCount: number;
  status: BlackjackLivePlayerStatus;
  /** Hand value when the viewer can see these cards, else null. */
  value: number | null;
  result: BlackjackSettleOutcome | null;
  payout: number | null;
  /** The cards themselves — only for the viewer's own hand, or after the reveal. */
  cards?: Card[];
}

export interface BlackjackDealerView {
  userId: string;
  cardCount: number;
  /** The face-up card before the reveal; null once the dealer plays. */
  upCard: Card | null;
  /** Value of the visible cards (up card only before the reveal). */
  value: number | null;
  /** Full dealer cards — only for the dealer themself, or after the reveal. */
  cards?: Card[];
}

export interface BlackjackHandView {
  tableId: string;
  handId: string;
  handNumber: number;
  dealerUserId: string;
  phase: BlackjackLivePhase;
  dealer: BlackjackDealerView;
  players: BlackjackPlayerView[];
  currentPlayerUserId: string | null;
  bettingDeadlineMs: number | null;
  turnDeadlineMs: number | null;
  results: BlackjackSettleResult[] | null;
  settledAt: string | null;
}

export interface BlackjackSnapshot {
  table: BlackjackTableView;
  hand: BlackjackHandView | null;
  serverTime: string;
}

/** Betting window the gateway arms per hand (XB-04). */
export const BLACKJACK_BETTING_TIMEOUT_MS = 20_000;
/** One hit/stand turn (XB-04, same 20s as the poker turn timer). */
export const BLACKJACK_TURN_TIMEOUT_MS = 20_000;

const PHASE_LABELS: Record<BlackjackLivePhase, string> = {
  BETTING: 'Betting',
  PLAYING: 'Playing',
  DEALER_PLAY: 'Dealer plays',
  SETTLED: 'Settled',
};

export function blackjackPhaseLabel(phase: BlackjackLivePhase): string {
  return PHASE_LABELS[phase] ?? phase;
}

const STATUS_LABELS: Record<BlackjackLivePlayerStatus, string> = {
  BETTING: 'Betting',
  PLAYING: 'Playing',
  STAND: 'Stood',
  BUST: 'Bust',
  BLACKJACK: 'Blackjack!',
  FIVE_CARD: 'Five-card!',
  DONE: 'Done',
};

export function blackjackStatusLabel(status: BlackjackLivePlayerStatus): string {
  return STATUS_LABELS[status] ?? status;
}

const OUTCOME_LABELS: Record<BlackjackSettleOutcome, string> = {
  blackjack: 'Blackjack! Pays 3×',
  'xi-ban': 'Xì bàn! Pays 3×',
  'five-card': 'Ngũ linh! Pays 3×',
  win: 'Win — pays 2×',
  push: 'Push — bet returned',
  lose: 'Lose',
};

export function blackjackOutcomeLabel(outcome: BlackjackSettleOutcome): string {
  return OUTCOME_LABELS[outcome] ?? outcome;
}

/**
 * XB-06 (QA) — the amount suffix shown after one row of a hand replay's
 * action log. SETTLE always carries an amount (the payout): a loss pays
 * out 0, and `SETTLE 0` says the player was paid nothing, while hiding
 * it looks like the amount is missing (live QA: a lost hand showed bare
 * `SETTLE` next to `SETTLE 100` / `SETTLE 200`). Other actions only show
 * an amount when money moved (BET); DEAL / HIT / STAND carry none.
 */
export function blackjackActionAmountText(actionType: string, amount: number): string {
  if (actionType === 'SETTLE' || amount > 0) return ` ${amount.toLocaleString()}`;
  return '';
}

/**
 * Milliseconds left on a server-armed deadline (`bettingDeadlineMs` /
 * `turnDeadlineMs` are absolute server timestamps), from the measured
 * server-clock offset (`serverTime - Date.now()` at the last snapshot).
 * Clamped at 0 — the server auto-deals / auto-stands when its own
 * timer fires, and the next broadcast resets the countdown.
 */
export function blackjackDeadlineRemainingMs(
  deadlineMs: number | null,
  clockOffsetMs: number,
  nowMs: number = Date.now(),
): number {
  if (deadlineMs === null) return 0;
  return Math.max(0, deadlineMs - (nowMs + clockOffsetMs));
}

/** My seat at this table, or null when I am not seated (spectator). */
export function myBlackjackSeat(
  table: BlackjackTableView | null,
  myId: string | null,
): BlackjackSeatView | null {
  if (table === null || myId === null) return null;
  return table.seats.find((seat) => seat.userId === myId) ?? null;
}

/** The seat currently dealing (the table's `currentDealerSeatNumber`). */
export function dealerSeat(table: BlackjackTableView | null): BlackjackSeatView | null {
  if (table === null || table.currentDealerSeatNumber === null) return null;
  return table.seats.find((seat) => seat.seatNumber === table.currentDealerSeatNumber) ?? null;
}

/** My hand player in the live hand, or null when I have no bet in it. */
export function myBlackjackPlayer(
  hand: BlackjackHandView | null,
  myId: string | null,
): BlackjackPlayerView | null {
  if (hand === null || myId === null) return null;
  return hand.players.find((player) => player.userId === myId) ?? null;
}

/** True when it is my turn to hit or stand. */
export function isMyBlackjackTurn(hand: BlackjackHandView | null, myId: string | null): boolean {
  if (hand === null || myId === null) return false;
  if (hand.phase !== 'PLAYING') return false;
  const me = hand.players.find((player) => player.userId === myId);
  return me !== undefined && me.status === 'PLAYING' && hand.currentPlayerUserId === myId;
}

/**
 * True when I may place a bet: I hold a seat, I am not the dealer of
 * the hand being opened, and no live hand is past betting. A bet in a
 * SETTLED hand opens the *next* hand (the store picks its dealer when
 * the hand is created, skipping whoever opened it), so betting is
 * offered there too — otherwise the table deadlocks after a settle:
 * the panel says "place a bet" but no bet form exists, and Deal
 * refuses with `no_open_hand` (found live in XB-05). The server
 * re-checks the range, the seat balance and `dealer_cannot_bet` /
 * `already_bet` / `betting_closed` (XB-03).
 */
export function canBetBlackjack(
  table: BlackjackTableView | null,
  hand: BlackjackHandView | null,
  myId: string | null,
): boolean {
  const seat = myBlackjackSeat(table, myId);
  if (seat === null) return false;
  if (hand === null) return true;
  if (hand.phase === 'BETTING') {
    if (hand.dealerUserId === myId) return false;
    return hand.players.every((player) => player.userId !== myId);
  }
  if (hand.phase === 'SETTLED') return true;
  return false;
}

/**
 * True when the Deal button may be offered: a hand is open for
 * betting and I hold a seat. Only a BETTING hand can be dealt — after
 * a settle there is no open hand, and offering Deal there deadlocks
 * the table (the gateway answers `no_open_hand`). Dealing is any
 * seated player (or an admin), never a bot (XB-04).
 */
export function canDealBlackjack(
  table: BlackjackTableView | null,
  hand: BlackjackHandView | null,
  myId: string | null,
): boolean {
  if (myBlackjackSeat(table, myId) === null) return false;
  if (hand === null) return false;
  return hand.phase === 'BETTING';
}

/**
 * A bet amount clamped into what the table and my seat allow: at
 * least `minBet`, at most `maxBet` and at most what my seat holds.
 * Returns 0 when I cannot afford the minimum bet at all.
 */
export function clampBlackjackBet(
  value: number,
  table: BlackjackTableView,
  seatChips: number,
): number {
  if (!Number.isFinite(value)) return table.minBet;
  const maxAffordable = Math.min(table.maxBet, seatChips);
  if (maxAffordable < table.minBet) return 0;
  return Math.min(Math.max(Math.floor(value), table.minBet), maxAffordable);
}

/**
 * How many face-down cards to render for a player: the server sends
 * `cardCount` for everyone, and `cards` only where the viewer may see
 * them — the difference is always backs, never a leak.
 */
export function hiddenCardCount(player: BlackjackPlayerView): number {
  return Math.max(0, player.cardCount - (player.cards?.length ?? 0));
}

/** Face-down cards for the dealer: total minus the revealed/up cards. */
export function hiddenDealerCardCount(dealer: BlackjackDealerView): number {
  const shown = (dealer.cards?.length ?? 0) + (dealer.upCard !== null && !dealer.cards ? 1 : 0);
  return Math.max(0, dealer.cardCount - shown);
}

/**
 * Players who joined the betting since the previous snapshot: the
 * gateway pushes a fresh state on every bet (XB-05), so the UI can
 * announce each bettor in the activity feed. Only for BETTING hands;
 * a new hand (or no previous hand) reports every bettor so far.
 */
export function newBettors(
  prev: BlackjackHandView | null,
  next: BlackjackHandView | null,
): BlackjackPlayerView[] {
  if (next === null || next.phase !== 'BETTING') return [];
  // A new hand starts fresh: everyone betting in it is new to the
  // feed, even if they also played the previous hand (comparing
  // player ids only would swallow their first bet of the new hand —
  // found by QA XB-05).
  if (prev === null || prev.handId !== next.handId) return [...next.players];
  const prevIds = new Set(prev.players.map((player) => player.userId));
  return next.players.filter((player) => !prevIds.has(player.userId));
}

/** Display name for a seat: profile name, else the seat number. */
export function blackjackSeatName(seat: BlackjackSeatView): string {
  const profile = seat.user;
  if (!profile) return `Seat ${seat.seatNumber}`;
  return profile.nickname ? `${profile.fullName} (${profile.nickname})` : profile.fullName;
}

/** XB-06 — one player in a settled hand, as the history API returns it. */
export interface BlackjackHistoryPlayer {
  userId: string;
  cards: Card[];
  bet: number;
  result: BlackjackSettleOutcome | null;
  payout: number;
  /** Chips won/lost in the hand: payout - bet. */
  net: number;
  user: BlackjackProfile | null;
}

/** XB-06 — one settled hand in the table history (newest first). */
export interface BlackjackHandHistoryEntry {
  id: string;
  tableId: string;
  handNumber: number;
  dealerUserId: string;
  dealerCards: Card[];
  dealerValue: number;
  status: string;
  startedAt: string | null;
  completedAt: string | null;
  players: BlackjackHistoryPlayer[];
  dealer: BlackjackProfile | null;
}

export interface BlackjackHandHistoryPage {
  hands: BlackjackHandHistoryEntry[];
  total: number;
  limit: number;
  offset: number;
}

/** XB-06 — one row of a hand's action log (BET / DEAL / HIT / STAND / SETTLE). */
export interface BlackjackHandActionEntry {
  userId: string;
  actionType: string;
  amount: number;
  sequence: number;
  createdAt: string | null;
  user: BlackjackProfile | null;
}

/** XB-06 — a settled hand replayed in full: cards + the action log. */
export interface BlackjackHandDetail extends BlackjackHandHistoryEntry {
  actions: BlackjackHandActionEntry[];
}

/** XB-06 — personal blackjack stats, counted from settled hands only. */
export interface BlackjackPlayerStats {
  userId: string;
  tableId: string | null;
  handsPlayed: number;
  wins: number;
  losses: number;
  pushes: number;
  totalBet: number;
  totalPayout: number;
  totalProfit: number;
  blackjackCount: number;
  xiBanCount: number;
  fiveCardCount: number;
  handsDealt: number;
}

/**
 * Merge a public hand view (from `blackjack:hand_started` /
 * `blackjack:action_updated` / `blackjack:hand_completed`, broadcast
 * to the whole room) into the snapshot, keeping our own cards.
 *
 * A public view never carries the viewer's own cards or the dealer's
 * full hand, and its `value` fields are the public ones (dealer: up
 * card only; players: null). Taking those values verbatim would
 * downgrade what the viewer already knows: the dealer would see both
 * their cards with a total counting only the up card, and a player
 * would briefly lose their own displayed total until the next private
 * snapshot arrives. So when the incoming view carries no cards for a
 * hand, the previous (private) value is kept — after the reveal the
 * public view carries the full cards, and then its value is taken.
 * Found live by QA XB-05 (dealer showed 4♥ 6♠ with total "4").
 */
export function mergePublicHand(
  prev: BlackjackSnapshot | null,
  hand: BlackjackHandView,
): BlackjackHandView {
  if (prev?.hand?.handNumber !== hand.handNumber) {
    // A new hand: the public view is all we have until the next
    // private snapshot arrives (the gateway sends one right after).
    return { ...hand, players: hand.players.map((p) => ({ ...p, cards: undefined })) };
  }
  const prevPlayers = new Map(prev.hand.players.map((p) => [p.userId, p]));
  return {
    ...hand,
    dealer: {
      ...hand.dealer,
      cards: hand.dealer.cards ?? prev.hand.dealer.cards,
      upCard: hand.dealer.upCard ?? prev.hand.dealer.upCard,
      value:
        hand.dealer.cards !== undefined
          ? hand.dealer.value
          : (prev.hand.dealer.value ?? hand.dealer.value),
    },
    players: hand.players.map((p) => {
      const prevPlayer = prevPlayers.get(p.userId);
      return {
        ...p,
        cards: p.cards ?? prevPlayer?.cards,
        value:
          p.cards !== undefined || p.value !== null
            ? p.value
            : (prevPlayer?.value ?? p.value),
      };
    }),
  };
}
