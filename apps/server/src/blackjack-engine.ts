// Blackjack (xì rách) engine — XB-02.
//
// Pure functions only: no DB, no WS, no I/O, so the rules can be tested in
// isolation. The server (XB-03/XB-04) drives the game flow and persists
// state; this module only knows cards, points and payouts.
//
// Rules (Nguyen, 2026-12-07):
// - Dealer draws while < 16, stands on 16+.
// - Normal win pays 1:1 (player gets back 2x the bet), push returns the bet.
// - Blackjack (A + 10/J/Q/K), xì bàn (two aces) and ngũ linh (five cards
//   totalling <= 21) pay 2:1 (player gets back 3x the bet).
// - A bust player loses even if the dealer also busts; a bust dealer loses
//   to every player who did not bust. Dealer blackjack beats every hand
//   except a player blackjack (push).

import { createDeck, shuffleDeck, type Card } from '@company-poker-club/poker-engine';

/** Dealer draws while the hand value is below this; stands on it or above. */
export const DEALER_HIT_BELOW = 16;

/** A hand of five cards totalling at most 21 is ngũ linh. */
export const FIVE_CARD_CHARLIE_COUNT = 5;

/** Payout multipliers, expressed as chips returned per 1 chip bet. */
export const PAYOUT_NORMAL_WIN = 2;
export const PAYOUT_SPECIAL_WIN = 3;
export const PAYOUT_PUSH = 1;
export const PAYOUT_LOSS = 0;

export type BlackjackHandKind = 'blackjack' | 'xi-ban' | 'five-card' | 'normal' | 'bust';

export type BlackjackSettleOutcome =
  | 'blackjack'
  | 'xi-ban'
  | 'five-card'
  | 'win'
  | 'push'
  | 'lose';

export interface BlackjackPlayerInput {
  userId: string;
  /** Chips staked on this hand. Must be a positive integer. */
  bet: number;
  cards: readonly Card[];
}

export interface BlackjackSettleResult {
  userId: string;
  bet: number;
  outcome: BlackjackSettleOutcome;
  /** Chips returned to the player's seat, stake included. */
  payout: number;
  /** Net change for the player: payout - bet. */
  net: number;
}

export interface BlackjackDeal {
  dealer: Card[];
  players: Card[][];
  /** Cards left in the shoe after dealing. */
  remainingDeck: Card[];
}

export interface BlackjackDealerPlay {
  dealer: Card[];
  remainingDeck: Card[];
}

function cardValue(card: Card): number {
  if (card.rank === 14) return 11; // Ace, counted as 11 first; lowered below.
  if (card.rank >= 11) return 10; // J, Q, K
  return card.rank;
}

function isAce(card: Card): boolean {
  return card.rank === 14;
}

function isTenValue(card: Card): boolean {
  return card.rank >= 10 && card.rank <= 13;
}

/**
 * Best hand value: aces count as 11 when that keeps the total <= 21,
 * otherwise as 1. The result can exceed 21 (bust).
 */
export function handValue(cards: readonly Card[]): number {
  let total = 0;
  let aces = 0;
  for (const card of cards) {
    total += cardValue(card);
    if (isAce(card)) aces += 1;
  }
  while (total > 21 && aces > 0) {
    total -= 10;
    aces -= 1;
  }
  return total;
}

export function isBust(cards: readonly Card[]): boolean {
  return handValue(cards) > 21;
}

/** Exactly two cards: an ace plus a ten-value card (10/J/Q/K). */
export function isBlackjack(cards: readonly Card[]): boolean {
  return (
    cards.length === 2 &&
    ((isAce(cards[0]) && isTenValue(cards[1])) || (isTenValue(cards[0]) && isAce(cards[1])))
  );
}

/** Exactly two aces. */
export function isXiBan(cards: readonly Card[]): boolean {
  return cards.length === 2 && isAce(cards[0]) && isAce(cards[1]);
}

/** Exactly five cards totalling at most 21. */
export function isFiveCard(cards: readonly Card[]): boolean {
  return cards.length === FIVE_CARD_CHARLIE_COUNT && handValue(cards) <= 21;
}

/** Classify a hand for settle purposes. Bust beats every special kind. */
export function handKind(cards: readonly Card[]): BlackjackHandKind {
  if (isBust(cards)) return 'bust';
  if (isBlackjack(cards)) return 'blackjack';
  if (isXiBan(cards)) return 'xi-ban';
  if (isFiveCard(cards)) return 'five-card';
  return 'normal';
}

/** Dealer draws while the hand value is below 16, stands on 16+. */
export function dealerShouldHit(cards: readonly Card[]): boolean {
  return handValue(cards) < DEALER_HIT_BELOW;
}

/**
 * Deal two cards to the dealer and to each player from the front of the
 * given deck (round-robin: one card to each player, one to the dealer,
 * then a second round). Returns fresh arrays; the input deck is untouched.
 */
export function dealBlackjack(deck: readonly Card[], playerCount: number): BlackjackDeal {
  if (!Number.isInteger(playerCount) || playerCount < 1) {
    throw new RangeError('playerCount must be a positive integer');
  }
  const needed = 2 * (playerCount + 1);
  if (deck.length < needed) {
    throw new RangeError(`deck has ${deck.length} cards, need ${needed} to deal`);
  }
  const remainingDeck = [...deck];
  const players: Card[][] = Array.from({ length: playerCount }, () => []);
  const dealer: Card[] = [];
  for (let round = 0; round < 2; round++) {
    for (let p = 0; p < playerCount; p++) {
      players[p].push(remainingDeck.shift()!);
    }
    dealer.push(remainingDeck.shift()!);
  }
  return { dealer, players, remainingDeck };
}

/** A fresh, shuffled 52-card shoe. */
export function newShuffledDeck(): Card[] {
  return shuffleDeck(createDeck());
}

/**
 * Dealer draws from the front of the deck until standing (>= 16) or bust.
 * Returns fresh arrays; the input deck and hand are untouched.
 */
export function dealerPlay(
  deck: readonly Card[],
  dealerCards: readonly Card[],
): BlackjackDealerPlay {
  const remainingDeck = [...deck];
  const dealer = [...dealerCards];
  while (dealerShouldHit(dealer)) {
    const card = remainingDeck.shift();
    if (!card) break; // Shoe exhausted; stand on what the dealer has.
    dealer.push(card);
  }
  return { dealer, remainingDeck };
}

/**
 * Settle one finished hand against the dealer's final cards.
 *
 * Payout is the chips returned to the player's seat, stake included:
 * normal win 2x bet, special win (blackjack / xì bàn / ngũ linh) 3x bet,
 * push 1x bet, loss 0.
 *
 * - A bust player loses, even if the dealer also busts.
 * - Dealer bust: every non-bust player wins (special hands still pay 3x).
 * - Dealer blackjack beats every non-blackjack hand; player blackjack
 *   against dealer blackjack is a push.
 * - Otherwise the higher non-bust value wins; equal values push.
 */
export function settleHand(
  dealerCards: readonly Card[],
  players: readonly BlackjackPlayerInput[],
): BlackjackSettleResult[] {
  const dealerKind = handKind(dealerCards);
  const dealerValue = handValue(dealerCards);
  return players.map((player) => {
    if (!Number.isInteger(player.bet) || player.bet <= 0) {
      throw new RangeError(`bet for ${player.userId} must be a positive integer`);
    }
    const kind = handKind(player.cards);
    let outcome: BlackjackSettleOutcome;
    let payout: number;
    if (kind === 'bust') {
      outcome = 'lose';
      payout = PAYOUT_LOSS;
    } else if (dealerKind === 'blackjack') {
      if (kind === 'blackjack') {
        outcome = 'push';
        payout = player.bet * PAYOUT_PUSH;
      } else {
        outcome = 'lose';
        payout = PAYOUT_LOSS;
      }
    } else if (kind === 'blackjack' || kind === 'xi-ban' || kind === 'five-card') {
      outcome = kind;
      payout = player.bet * PAYOUT_SPECIAL_WIN;
    } else if (dealerKind === 'bust') {
      outcome = 'win';
      payout = player.bet * PAYOUT_NORMAL_WIN;
    } else if (handValue(player.cards) > dealerValue) {
      outcome = 'win';
      payout = player.bet * PAYOUT_NORMAL_WIN;
    } else if (handValue(player.cards) === dealerValue) {
      outcome = 'push';
      payout = player.bet * PAYOUT_PUSH;
    } else {
      outcome = 'lose';
      payout = PAYOUT_LOSS;
    }
    return { userId: player.userId, bet: player.bet, outcome, payout, net: payout - player.bet };
  });
}
