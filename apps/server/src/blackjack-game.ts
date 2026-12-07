import type { Card } from '@company-poker-club/poker-engine';
import {
  dealBlackjack,
  dealerPlay,
  handValue,
  isBlackjack,
  isFiveCard,
  isXiBan,
  newShuffledDeck,
  settleHand,
  type BlackjackSettleOutcome,
  type BlackjackSettleResult,
} from './blackjack-engine.ts';
import type { PublicBlackjackTable } from './blackjack.ts';

/**
 * XB-04 — live xì rách hand state machine behind the Socket.IO
 * gateway (issue #69, docs/xi-rach-breakdown.md).
 *
 * This module is the blackjack equivalent of the poker engine +
 * `game-state.ts` split: the pure hand transitions live here (deal,
 * hit/stand, dealer play, settle, per-viewer views) while the gateway
 * owns timers, rooms and persistence. The live hand lives only in
 * memory — like a poker `HandState` — and the DB rows (XB-01) are
 * updated through the `BlackjackTableStore` (`deal` / `settle`) so a
 * later `bet` / `leave` sees the hand's real status.
 *
 * Flow: a REST bet (XB-03) opens the hand in status BETTING. The
 * gateway deals it — on `blackjack:deal` or when the 20s betting
 * timer fires — then each player in bet order hits or stands (20s
 * per turn, auto-stand on timeout), the dealer plays automatically
 * (draws < 16, stands >= 16), and the hand settles with the XB-02
 * payouts. The dealer is a player at the table, never a bot.
 *
 * Visibility: a player only ever sees their own cards. The dealer's
 * hole card stays hidden until the dealer plays; other players' cards
 * stay hidden until the hand settles (only their card count and
 * status are public). At settle everything is revealed, so the
 * `blackjack:hand_completed` broadcast can carry the full view.
 */

/** Betting window after the first bet opens a hand (XB-04). */
export const BLACKJACK_BETTING_TIMEOUT_MS = 20_000;
/** One hit/stand turn (XB-04, same 20s as the poker turn timer). */
export const BLACKJACK_TURN_TIMEOUT_MS = 20_000;

export type BlackjackLivePhase = 'BETTING' | 'PLAYING' | 'DEALER_PLAY' | 'SETTLED';

export type BlackjackLivePlayerStatus =
  | 'BETTING'
  | 'PLAYING'
  | 'STAND'
  | 'BUST'
  | 'BLACKJACK'
  | 'FIVE_CARD'
  | 'DONE';

export interface BlackjackLivePlayer {
  userId: string;
  bet: number;
  cards: Card[];
  status: BlackjackLivePlayerStatus;
  result: BlackjackSettleOutcome | null;
  payout: number | null;
}

export interface BlackjackLiveHand {
  tableId: string;
  handId: string;
  handNumber: number;
  dealerUserId: string;
  /** Full dealer cards — server-side only, never sent unrevealed. */
  dealerCards: Card[];
  /** Cards left in the shoe — server-side only. */
  deck: Card[];
  players: BlackjackLivePlayer[];
  phase: BlackjackLivePhase;
  /** Index into `players` of the player to act, or -1 when nobody acts. */
  currentPlayerIndex: number;
  bettingDeadlineMs: number | null;
  turnDeadlineMs: number | null;
  results: BlackjackSettleResult[] | null;
  settledAt: string | null;
}

export interface BlackjackGameStateStore {
  getHand(tableId: string): BlackjackLiveHand | null;
  setHand(tableId: string, hand: BlackjackLiveHand): void;
  clearHand(tableId: string): void;
}

export class InMemoryBlackjackGameStore implements BlackjackGameStateStore {
  private hands = new Map<string, BlackjackLiveHand>();

  getHand(tableId: string): BlackjackLiveHand | null {
    return this.hands.get(tableId) ?? null;
  }

  setHand(tableId: string, hand: BlackjackLiveHand): void {
    this.hands.set(tableId, hand);
  }

  clearHand(tableId: string): void {
    this.hands.delete(tableId);
  }
}

export interface BlackjackLiveBet {
  userId: string;
  bet: number;
}

/**
 * Deal a hand from the table's bets (bet order = play order). A player
 * dealt blackjack is done at once; a player dealt xì bàn (two aces)
 * is done too (status DONE — the settle outcome still reports
 * `xi-ban`). When the dealer has blackjack, or nobody is left to act,
 * the hand goes straight to DEALER_PLAY — the gateway settles it
 * without a player turn.
 */
export function createLiveHand(input: {
  tableId: string;
  handId: string;
  handNumber: number;
  dealerUserId: string;
  bets: readonly BlackjackLiveBet[];
  deck?: Card[];
  nowMs?: number;
  /** Turn length (ms) for the first player; defaults to `BLACKJACK_TURN_TIMEOUT_MS`. */
  turnTimeoutMs?: number;
}): BlackjackLiveHand {
  const nowMs = input.nowMs ?? Date.now();
  const deck = input.deck ? [...input.deck] : newShuffledDeck();
  const dealt = dealBlackjack(deck, input.bets.length);
  const players: BlackjackLivePlayer[] = input.bets.map((bet, index) => {
    const cards = dealt.players[index]!;
    let status: BlackjackLivePlayerStatus = 'PLAYING';
    if (isBlackjack(cards)) status = 'BLACKJACK';
    else if (isXiBan(cards)) status = 'DONE';
    return { userId: bet.userId, bet: bet.bet, cards, status, result: null, payout: null };
  });
  const dealerBlackjack = isBlackjack(dealt.dealer);
  const firstToAct = players.findIndex((player) => player.status === 'PLAYING');
  const phase: BlackjackLivePhase =
    dealerBlackjack || firstToAct === -1 ? 'DEALER_PLAY' : 'PLAYING';
  return {
    tableId: input.tableId,
    handId: input.handId,
    handNumber: input.handNumber,
    dealerUserId: input.dealerUserId,
    dealerCards: dealt.dealer,
    deck: dealt.remainingDeck,
    players,
    phase,
    currentPlayerIndex: phase === 'PLAYING' ? firstToAct : -1,
    bettingDeadlineMs: null,
    turnDeadlineMs:
      phase === 'PLAYING'
        ? nowMs + (input.turnTimeoutMs ?? BLACKJACK_TURN_TIMEOUT_MS)
        : null,
    results: null,
    settledAt: null,
  };
}

/** The player to act, or null when nobody acts (betting / dealer play / settled). */
export function currentPlayer(hand: BlackjackLiveHand): BlackjackLivePlayer | null {
  if (hand.phase !== 'PLAYING' || hand.currentPlayerIndex < 0) return null;
  return hand.players[hand.currentPlayerIndex] ?? null;
}

export type BlackjackPlayerAction = 'hit' | 'stand';

export type BlackjackActionResult =
  | {
      ok: true;
      hand: BlackjackLiveHand;
      /** The card drawn by a hit, or null for a stand. */
      drawnCard: Card | null;
      /** True when the hand moved on to dealer play. */
      dealerPlayNext: boolean;
    }
  | { ok: false; error: string; message: string };

/**
 * Apply one hit/stand. The hand is copied (the acting player's cards
 * and the deck are fresh arrays); the input hand is untouched.
 * A hit keeps the same turn deadline — drawing a card does not grant
 * a fresh turn — while the next player gets a full new turn.
 */
export function applyBlackjackAction(
  hand: BlackjackLiveHand,
  userId: string,
  action: BlackjackPlayerAction,
  nowMs: number = Date.now(),
  turnTimeoutMs: number = BLACKJACK_TURN_TIMEOUT_MS,
): BlackjackActionResult {
  if (hand.phase !== 'PLAYING') {
    return { ok: false, error: 'hand_not_playing', message: 'this hand is not waiting for a player action' };
  }
  if (action !== 'hit' && action !== 'stand') {
    return { ok: false, error: 'invalid_action', message: 'action must be "hit" or "stand"' };
  }
  const player = currentPlayer(hand);
  if (!player || player.userId !== userId) {
    return { ok: false, error: 'not_your_turn', message: 'it is not your turn to act' };
  }
  const next: BlackjackLiveHand = {
    ...hand,
    deck: [...hand.deck],
    players: hand.players.map((entry) => ({ ...entry, cards: [...entry.cards] })),
  };
  const acting = next.players[next.currentPlayerIndex]!;
  let drawnCard: Card | null = null;
  if (action === 'hit') {
    const card = next.deck.shift();
    if (!card) {
      return { ok: false, error: 'no_cards_left', message: 'the shoe is empty' };
    }
    drawnCard = card;
    acting.cards.push(card);
    if (handValue(acting.cards) > 21) acting.status = 'BUST';
    else if (isFiveCard(acting.cards)) acting.status = 'FIVE_CARD';
    // Otherwise the player stays PLAYING and acts again on the same turn.
  } else {
    acting.status = 'STAND';
  }
  let dealerPlayNext = false;
  if (acting.status === 'PLAYING') {
    // Same player acts again: the turn deadline does not move.
  } else {
    const nextIndex = next.players.findIndex(
      (entry, index) => index > next.currentPlayerIndex && entry.status === 'PLAYING',
    );
    if (nextIndex === -1) {
      next.phase = 'DEALER_PLAY';
      next.currentPlayerIndex = -1;
      next.turnDeadlineMs = null;
      dealerPlayNext = true;
    } else {
      next.currentPlayerIndex = nextIndex;
      next.turnDeadlineMs = nowMs + turnTimeoutMs;
    }
  }
  return { ok: true, hand: next, drawnCard, dealerPlayNext };
}

export type BlackjackSettleStepResult =
  | { ok: true; hand: BlackjackLiveHand }
  | { ok: false; error: string; message: string };

/**
 * Run the dealer play + settle (XB-02) for a hand in DEALER_PLAY.
 * The dealer draws to >= 16, every player is settled against the
 * dealer's final cards, and the hand is SETTLED with the results
 * attached. The input hand is untouched.
 */
export function runDealerPlayAndSettle(hand: BlackjackLiveHand): BlackjackSettleStepResult {
  if (hand.phase !== 'DEALER_PLAY') {
    return { ok: false, error: 'hand_not_dealer_play', message: 'the dealer does not play yet' };
  }
  const played = dealerPlay(hand.deck, hand.dealerCards);
  const results = settleHand(
    played.dealer,
    hand.players.map((player) => ({ userId: player.userId, bet: player.bet, cards: player.cards })),
  );
  const byUser = new Map(results.map((result) => [result.userId, result]));
  const next: BlackjackLiveHand = {
    ...hand,
    dealerCards: played.dealer,
    deck: played.remainingDeck,
    players: hand.players.map((player) => {
      const result = byUser.get(player.userId)!;
      return { ...player, cards: [...player.cards], result: result.outcome, payout: result.payout };
    }),
    phase: 'SETTLED',
    currentPlayerIndex: -1,
    turnDeadlineMs: null,
    results,
    settledAt: new Date().toISOString(),
  };
  return { ok: true, hand: next };
}

/**
 * Net chips for the dealer seat at settle: the bets held in the hand
 * minus the payouts returned to the players. Negative when the dealer
 * pays out more than the hand held — the store floors the dealer seat
 * at 0 (see `BlackjackTableStore.settle`).
 */
export function dealerNet(hand: BlackjackLiveHand): number {
  if (!hand.results) return 0;
  const bets = hand.players.reduce((sum, player) => sum + player.bet, 0);
  const payouts = hand.results.reduce((sum, result) => sum + result.payout, 0);
  return bets - payouts;
}

// ---------------------------------------------------------------- views

export interface PublicBlackjackPlayerView {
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

export interface PublicBlackjackDealerView {
  userId: string;
  cardCount: number;
  /** The face-up card before the reveal; null once the dealer plays. */
  upCard: Card | null;
  /** Value of the visible cards (up card only before the reveal). */
  value: number | null;
  /** Full dealer cards — only for the dealer themself, or after the reveal. */
  cards?: Card[];
}

export interface PublicBlackjackHandView {
  tableId: string;
  handId: string;
  handNumber: number;
  dealerUserId: string;
  phase: BlackjackLivePhase;
  dealer: PublicBlackjackDealerView;
  players: PublicBlackjackPlayerView[];
  currentPlayerUserId: string | null;
  bettingDeadlineMs: number | null;
  turnDeadlineMs: number | null;
  results: BlackjackSettleResult[] | null;
  settledAt: string | null;
}

/**
 * The hand as one viewer sees it: their own cards, the dealer's up
 * card, everyone else's count + status — and everything revealed once
 * the hand settles. The deck never appears in any view.
 */
export function privateBlackjackHandView(
  hand: BlackjackLiveHand,
  viewerUserId: string,
): PublicBlackjackHandView {
  const dealerRevealed = hand.phase === 'DEALER_PLAY' || hand.phase === 'SETTLED';
  const playersRevealed = hand.phase === 'SETTLED';
  const dealer: PublicBlackjackDealerView = {
    userId: hand.dealerUserId,
    cardCount: hand.dealerCards.length,
    upCard: dealerRevealed ? null : (hand.dealerCards[0] ?? null),
    value: dealerRevealed
      ? handValue(hand.dealerCards)
      : hand.dealerCards.length > 0
        ? handValue([hand.dealerCards[0]!])
        : null,
    ...(dealerRevealed || viewerUserId === hand.dealerUserId
      ? { cards: [...hand.dealerCards] }
      : {}),
  };
  const players: PublicBlackjackPlayerView[] = hand.players.map((player) => {
    const visible = playersRevealed || viewerUserId === player.userId;
    return {
      userId: player.userId,
      bet: player.bet,
      cardCount: player.cards.length,
      status: player.status,
      value: visible ? handValue(player.cards) : null,
      result: player.result,
      payout: player.payout,
      ...(visible ? { cards: [...player.cards] } : {}),
    };
  });
  const current = currentPlayer(hand);
  return {
    tableId: hand.tableId,
    handId: hand.handId,
    handNumber: hand.handNumber,
    dealerUserId: hand.dealerUserId,
    phase: hand.phase,
    dealer,
    players,
    currentPlayerUserId: current ? current.userId : null,
    bettingDeadlineMs: hand.bettingDeadlineMs,
    turnDeadlineMs: hand.turnDeadlineMs,
    results: hand.results,
    settledAt: hand.settledAt,
  };
}

/** The public view: nobody's cards (a stranger / spectator view). */
export function publicBlackjackHandView(hand: BlackjackLiveHand): PublicBlackjackHandView {
  return privateBlackjackHandView(hand, '');
}

/**
 * The view of a hand still in BETTING (opened by a REST bet, not yet
 * dealt): no live hand exists yet, so the gateway builds this from the
 * store's open hand + the armed betting deadline. No cards, just the
 * dealer, the bets so far and the time left to bet.
 */
export function bettingBlackjackHandView(input: {
  tableId: string;
  handId: string;
  handNumber: number;
  dealerUserId: string;
  bets: readonly BlackjackLiveBet[];
  bettingDeadlineMs: number | null;
}): PublicBlackjackHandView {
  return {
    tableId: input.tableId,
    handId: input.handId,
    handNumber: input.handNumber,
    dealerUserId: input.dealerUserId,
    phase: 'BETTING',
    dealer: { userId: input.dealerUserId, cardCount: 0, upCard: null, value: null },
    players: input.bets.map((bet) => ({
      userId: bet.userId,
      bet: bet.bet,
      cardCount: 0,
      status: 'BETTING' as BlackjackLivePlayerStatus,
      value: null,
      result: null,
      payout: null,
    })),
    currentPlayerUserId: null,
    bettingDeadlineMs: input.bettingDeadlineMs,
    turnDeadlineMs: null,
    results: null,
    settledAt: null,
  };
}

export interface BlackjackSnapshot {
  table: PublicBlackjackTable;
  hand: PublicBlackjackHandView | null;
  serverTime: string;
}

/**
 * The snapshot one socket receives after `blackjack:join_table` /
 * `blackjack:reconnect`: the table plus the hand as a private view
 * for the requester (their own cards only, never the deck).
 */
export function buildBlackjackSnapshot(
  table: PublicBlackjackTable,
  hand: BlackjackLiveHand | null,
  viewerUserId: string,
): BlackjackSnapshot {
  return {
    table,
    hand: hand ? privateBlackjackHandView(hand, viewerUserId) : null,
    serverTime: new Date().toISOString(),
  };
}
