import { privateHandView, type HandState } from '@company-poker-club/poker-engine';
import { toPublicTable, type TableRecord } from './tables.ts';

/**
 * WS-01 — live game state behind the Socket.IO gateway (PRD §9.3,
 * docs/api-contract.md §2/§3).
 *
 * The poker engine is pure: a `HandState` only exists while a hand is in
 * progress, and the server is the single source of truth for it. This
 * store is the seam between the gateway and the engine — one live hand
 * per table, keyed by table id. WS-02 stores the hand here after each
 * action; WS-03 reads it back on reconnect. Until a hand starts, a
 * table simply has no hand and the snapshot reports `hand: null`.
 *
 * The snapshot is the only game state that ever leaves the server:
 * - the table (seats, chip balances, dealer button — public),
 * - the hand as a *private* view for the requesting player: their own
 *   hole cards, everyone else's hidden (`hasHoleCards` only),
 * - never the deck: `privateHandView` does not contain it, and this
 *   module builds nothing from `state.deck`.
 */

export interface GameStateStore {
  /** The live hand at a table, or null when no hand is in progress. */
  getHand(tableId: string): HandState | null;
  /** Store (or replace) the live hand at a table. */
  setHand(tableId: string, hand: HandState): void;
  /** Drop the live hand at a table (hand completed / table closed). */
  clearHand(tableId: string): void;
}

export class InMemoryGameStateStore implements GameStateStore {
  private hands = new Map<string, HandState>();

  getHand(tableId: string): HandState | null {
    return this.hands.get(tableId) ?? null;
  }

  setHand(tableId: string, hand: HandState): void {
    this.hands.set(tableId, hand);
  }

  clearHand(tableId: string): void {
    this.hands.delete(tableId);
  }
}

export interface GameStateSnapshot {
  /** The table: seats, chip balances, dealer button. Public. */
  table: ReturnType<typeof toPublicTable>;
  /**
   * The live hand as a private view for the requesting player — their
   * own hole cards, everyone else's hidden, no deck. Null when no hand
   * is in progress at this table.
   */
  hand: ReturnType<typeof privateHandView> | null;
  /** Wall-clock time the snapshot was built (ISO string). */
  serverTime: string;
}

/**
 * Build the snapshot one socket receives after `game:join_table`.
 * `viewerUserId` decides whose hole cards are included: only the
 * viewer's own, never another player's, never the deck.
 */
export function buildGameStateSnapshot(
  table: TableRecord,
  hand: HandState | null,
  viewerUserId: string,
): GameStateSnapshot {
  return {
    table: toPublicTable(table),
    hand: hand ? privateHandView(hand, viewerUserId) : null,
    serverTime: new Date().toISOString(),
  };
}
