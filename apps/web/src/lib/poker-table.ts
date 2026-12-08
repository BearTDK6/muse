/**
 * WS-04 — pure helpers for the poker table UI (PRD §5.3 Screen 4,
 * docs/api-contract.md §2).
 *
 * This module is deliberately free of React and Socket.IO: everything in
 * here is a pure function over the `game:state` snapshot shape, so it is
 * unit-tested with plain `node --test` (see `apps/web/test/`).
 *
 * The server is authoritative: the client derives what the action panel
 * may offer from the public hand view, and the gateway still validates
 * every action through the engine — a rejected action surfaces the
 * server's stable error code in the UI. Two values the public view does
 * not carry are approximated here and enforced server-side:
 * - the minimum raise: the view has no last-raise size, so the UI
 *   defaults a raise to `currentBet + bigBlind` and lets the server
 *   reject a too-small raise (`raise_too_small`) with its message.
 * - the turn deadline: the gateway arms a 20s timer per turn but does
 *   not send its deadline, so the UI counts 20s down from the
 *   `serverTime` of the last state update (broadcasts land within
 *   ~200 ms on LAN) and resets on every new state.
 */

export interface Card {
  rank: number;
  suit: 'spades' | 'hearts' | 'diamonds' | 'clubs';
}

export type HandPhase =
  | 'waiting'
  | 'pre-flop'
  | 'flop'
  | 'turn'
  | 'river'
  | 'showdown'
  | 'hand-completed'
  | 'next-hand';

export interface TableSeatView {
  id: string;
  tableId: string;
  userId: string;
  seatNumber: number;
  chipBalance: number;
  isActive: boolean;
  dealerButton: boolean;
}

export interface PublicTableView {
  id: string;
  tournamentId: string;
  tableNumber: number;
  status: string;
  dealerSeatNumber: number | null;
  seats: TableSeatView[];
  createdAt: string;
}

export interface HandPlayerView {
  id: string;
  chips: number;
  folded: boolean;
  allIn: boolean;
  contributed: number;
  bet: number;
  hasHoleCards: boolean;
}

export interface ShowdownPlayerResultView {
  playerId: string;
  hand: { name: string; rank: number };
  holeCards: [Card, Card];
  payout: number;
}

export interface PublicHandView {
  phase: HandPhase;
  handNumber: number;
  dealerIndex: number;
  smallBlind: number;
  bigBlind: number;
  players: HandPlayerView[];
  board: Card[];
  pot: number;
  pots: Array<{ amount: number; eligiblePlayerIds: string[] }>;
  toActPlayerId: string | null;
  showdown: {
    board: Card[];
    results: ShowdownPlayerResultView[];
    awards: Array<{ playerId: string; amount: number }>;
  } | null;
  winnerId: string | null;
  payouts: Array<{ playerId: string; amount: number }>;
  eliminatedPlayerIds: string[];
}

export interface PrivateHandView extends PublicHandView {
  holeCards: [Card, Card] | null;
}

export interface GameStateSnapshot {
  table: PublicTableView;
  hand: PrivateHandView | null;
  serverTime: string;
}

/** Turn timer the gateway arms per turn (ENG-04, `TURN_TIMEOUT_MS`). */
export const TURN_TIMEOUT_MS = 20000;

export const BETTING_PHASES: readonly HandPhase[] = ['pre-flop', 'flop', 'turn', 'river'];

export function isBettingPhase(phase: HandPhase): boolean {
  return (BETTING_PHASES as readonly HandPhase[]).includes(phase);
}

const SUIT_SYMBOLS: Record<Card['suit'], string> = {
  spades: '♠',
  hearts: '♥',
  diamonds: '♦',
  clubs: '♣',
};

export function suitSymbol(suit: Card['suit']): string {
  return SUIT_SYMBOLS[suit] ?? '?';
}

export function isRedSuit(suit: Card['suit']): boolean {
  return suit === 'hearts' || suit === 'diamonds';
}

export function rankLabel(rank: number): string {
  if (rank === 14) return 'A';
  if (rank === 13) return 'K';
  if (rank === 12) return 'Q';
  if (rank === 11) return 'J';
  return String(rank);
}

/** "A♠", "10♥", "2♣" — the label the table renders on a card. */
export function formatCard(card: Card): string {
  return `${rankLabel(card.rank)}${suitSymbol(card.suit)}`;
}

const PHASE_LABELS: Record<HandPhase, string> = {
  waiting: 'Waiting',
  'pre-flop': 'Pre-flop',
  flop: 'Flop',
  turn: 'Turn',
  river: 'River',
  showdown: 'Showdown',
  'hand-completed': 'Hand completed',
  'next-hand': 'Next hand',
};

export function phaseLabel(phase: HandPhase): string {
  return PHASE_LABELS[phase] ?? phase;
}

export interface ActionPanelState {
  /** The viewer holds a live seat and it is their turn to act. */
  isMyTurn: boolean;
  /** The viewer's hand player, or null when not seated in this hand. */
  myPlayer: HandPlayerView | null;
  /** Largest bet on the current street (0 when the street is unopened). */
  currentBet: number;
  /** Chips needed to call (0 when a check is free). */
  toCall: number;
  canCheck: boolean;
  canCall: boolean;
  /** Amount a call costs (capped at the viewer's stack: a short call). */
  callAmount: number;
  /** No bet yet this street: the viewer may open with a bet. */
  canBet: boolean;
  /** A bet is live: the viewer may raise. */
  canRaise: boolean;
  /** Smallest legal open (the big blind). */
  minBet: number;
  /** Default raise-to the UI offers (current bet + one big blind). */
  defaultRaiseTo: number;
  /** Largest raise-to the viewer can afford (bet + stack). */
  maxRaiseTo: number;
  canAllIn: boolean;
  /** Raise-to total of an all-in (bet already in + whole stack). */
  allInRaiseTo: number;
}

/**
 * What the action panel may offer, derived from the public hand view.
 * Everything here is a UI affordance — the gateway re-validates the
 * submitted action through the engine.
 */
export function deriveActionPanel(hand: PublicHandView | null, myId: string | null): ActionPanelState {
  const none: ActionPanelState = {
    isMyTurn: false,
    myPlayer: null,
    currentBet: 0,
    toCall: 0,
    canCheck: false,
    canCall: false,
    callAmount: 0,
    canBet: false,
    canRaise: false,
    minBet: 0,
    defaultRaiseTo: 0,
    maxRaiseTo: 0,
    canAllIn: false,
    allInRaiseTo: 0,
  };
  if (hand === null || myId === null) return none;
  if (!isBettingPhase(hand.phase)) return none;
  const myPlayer = hand.players.find((p) => p.id === myId) ?? null;
  if (myPlayer === null || myPlayer.folded || myPlayer.allIn) return { ...none, myPlayer };
  const isMyTurn = hand.toActPlayerId === myId;
  const currentBet = hand.players.reduce((max, p) => Math.max(max, p.bet), 0);
  const toCall = Math.max(0, currentBet - myPlayer.bet);
  const callAmount = Math.min(toCall, myPlayer.chips);
  const canCheck = toCall === 0;
  const canCall = toCall > 0 && myPlayer.chips > 0;
  const canBet = currentBet === 0 && myPlayer.chips > 0;
  const canRaise = currentBet > 0 && myPlayer.chips > toCall;
  const minBet = hand.bigBlind;
  const defaultRaiseTo = currentBet + hand.bigBlind;
  const maxRaiseTo = myPlayer.bet + myPlayer.chips;
  const canAllIn = myPlayer.chips > 0;
  return {
    isMyTurn,
    myPlayer,
    currentBet,
    toCall,
    canCheck,
    canCall,
    callAmount,
    canBet,
    canRaise,
    minBet,
    defaultRaiseTo,
    maxRaiseTo,
    canAllIn,
    allInRaiseTo: maxRaiseTo,
  };
}

/**
 * Milliseconds left on the 20s turn timer, from the `serverTime` of the
 * last state update and the measured server-clock offset
 * (`serverTime - Date.now()` at that update). Clamped at 0 — the server
 * auto-plays when its own timer fires, and the next broadcast resets
 * the countdown.
 */
export function turnRemainingMs(
  anchorServerTimeMs: number,
  clockOffsetMs: number,
  timeoutMs: number = TURN_TIMEOUT_MS,
): number {
  const serverNowMs = Date.now() + clockOffsetMs;
  return Math.max(0, anchorServerTimeMs + timeoutMs - serverNowMs);
}

export interface SeatPosition {
  /** Percent from the left edge of the table area. */
  left: number;
  /** Percent from the top edge of the table area. */
  top: number;
}

/**
 * Seat positions around an ellipse. Index 0 sits at the bottom centre
 * (the viewer's seat — callers order seats so the viewer is first) and
 * the rest run clockwise around the table.
 */
export function seatPosition(index: number, total: number): SeatPosition {
  if (total <= 0) return { left: 50, top: 50 };
  if (total === 1) return { left: 50, top: 88 };
  const angle = Math.PI / 2 + (index / total) * 2 * Math.PI;
  return {
    left: 50 + 44 * Math.cos(angle),
    top: 50 + 40 * Math.sin(angle),
  };
}

/** "Alice (ali)" / "Alice" — same display rule as the waiting room. */
export function displayName(user: { fullName: string; nickname: string | null } | null): string {
  if (!user) return 'Unknown player';
  return user.nickname ? `${user.fullName} (${user.nickname})` : user.fullName;
}

/**
 * CHAT-01 — one chat message, as received on `chat:new_message` /
 * `chat:history`. The display name + avatar are snapshotted server-side
 * at send time; `createdAt` is the server timestamp (ISO-8601).
 * XB-08 — `blackjack` is the free-play table room
 * (`blackjack-table:<id>`): same shape, same helpers as poker chat.
 */
export interface ChatMessage {
  id: string;
  scope: 'table' | 'tournament' | 'blackjack';
  scopeId: string;
  userId: string;
  displayName: string;
  avatarUrl: string | null;
  text: string;
  createdAt: string;
}

/** How many chat messages the UI keeps per room. */
export const CHAT_UI_LIMIT = 100;

/** Oldest first (ties broken by id, so the order is stable). */
export function sortChatMessages(messages: ChatMessage[]): ChatMessage[] {
  return [...messages].sort(
    (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id),
  );
}

/**
 * Apply a `chat:history` payload: replace the list with the history,
 * oldest first, deduped by id, capped at `limit`.
 */
export function replaceChatHistory(incoming: ChatMessage[], limit: number = CHAT_UI_LIMIT): ChatMessage[] {
  const seen = new Set<string>();
  const deduped = sortChatMessages(incoming).filter((message) => {
    if (seen.has(message.id)) return false;
    seen.add(message.id);
    return true;
  });
  return deduped.slice(-limit);
}

/**
 * Apply one `chat:new_message`: append it unless its id is already in
 * the list (the sender gets both the ack and the broadcast), capped at
 * `limit`.
 */
export function appendChatMessage(
  prev: ChatMessage[],
  incoming: ChatMessage,
  limit: number = CHAT_UI_LIMIT,
): ChatMessage[] {
  if (prev.some((message) => message.id === incoming.id)) return prev;
  return [...prev, incoming].slice(-limit);
}
