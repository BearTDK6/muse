/**
 * WS-03 — disconnect / reconnect with a 60s grace period (PRD §9,
 * docs/api-contract.md §2).
 *
 * A seat is never lost because a socket drops: seats live in the table
 * store (and the DB) and the live hand lives in the game-state store,
 * so a disconnect changes neither. This module only tracks *when* a
 * seated player disconnected, so the gateway can:
 *
 * - tell the rest of the table the player dropped (`graceEndsAt`, so
 *   the UI can show a "reconnecting…" countdown),
 * - hold the player's turn timer until the grace period ends instead
 *   of auto-playing after the normal 20s turn timeout — the timer
 *   only auto-plays *after* grace,
 * - resume the session on `game:reconnect`: the player rejoins their
 *   table room and receives the latest `game:state` snapshot. No
 *   action is ever replayed to them — the snapshot *is* the current
 *   state — and their chips are exactly where the hand left them.
 *
 * A reconnect after grace still works: the seat and chips are kept
 * regardless, the player just may have been auto-played (fold/check)
 * in the meantime. The record is what distinguishes "resumed a live
 * disconnect" from "joined the table fresh".
 *
 * All times are epoch milliseconds (`Date.now()` on the server — never
 * the browser clock). The store is in-memory on purpose: a disconnect
 * record is only meaningful for the lifetime of this server process
 * (a restart drops every socket anyway, and every client reconnects
 * fresh and re-joins its table).
 */

/** Default grace period: 60 seconds (PRD §9). */
export const RECONNECT_GRACE_MS = 60_000;

/** One seated player's disconnect, awaiting a reconnect. */
export interface DisconnectRecord {
  userId: string;
  tableId: string;
  /** Epoch ms when the socket dropped. */
  disconnectedAtMs: number;
  /** Epoch ms when the grace period ends (disconnect + grace). */
  graceEndsAtMs: number;
}

export interface ReconnectStore {
  /** Record (or refresh) a disconnect for a seated player. */
  record(userId: string, tableId: string, nowMs: number, graceMs?: number): DisconnectRecord;
  /** The live disconnect record for a player at a table, if any. */
  find(userId: string, tableId: string): DisconnectRecord | null;
  /** Drop the record (the player reconnected, or the table closed). */
  clear(userId: string, tableId: string): void;
}

/** Milliseconds of grace left at `nowMs` (0 once expired). */
export function graceRemainingMs(record: DisconnectRecord, nowMs: number): number {
  return Math.max(0, record.graceEndsAtMs - nowMs);
}

/** True while `nowMs` is still inside the grace period. */
export function isWithinGrace(record: DisconnectRecord, nowMs: number): boolean {
  return nowMs < record.graceEndsAtMs;
}

export class InMemoryReconnectStore implements ReconnectStore {
  private records = new Map<string, DisconnectRecord>();

  private key(userId: string, tableId: string): string {
    return `${tableId}:${userId}`;
  }

  record(userId: string, tableId: string, nowMs: number, graceMs: number = RECONNECT_GRACE_MS): DisconnectRecord {
    const record: DisconnectRecord = {
      userId,
      tableId,
      disconnectedAtMs: nowMs,
      graceEndsAtMs: nowMs + graceMs,
    };
    this.records.set(this.key(userId, tableId), record);
    return record;
  }

  find(userId: string, tableId: string): DisconnectRecord | null {
    return this.records.get(this.key(userId, tableId)) ?? null;
  }

  clear(userId: string, tableId: string): void {
    this.records.delete(this.key(userId, tableId));
  }
}
