/**
 * WS-02 — idempotency for `game:action` (PRD §9, docs/api-contract.md §2/§4).
 *
 * A client submits every action with a client-generated `idempotencyKey`
 * (a UUID). The key identifies *that player's* submission of *that
 * action in that hand at that table*: replaying the same key returns the
 * stored ack result without touching the hand or broadcasting again, so
 * a retry after a lost ack (or a double-submit) can never double-apply
 * an action. A key is only recorded for an action that was actually
 * applied — a rejected action (not your turn, illegal bet, …) records
 * nothing, so the client can retry the same key later when the action
 * has become legal and it will be evaluated fresh.
 *
 * Scope: the key is bound to (table, player, hand number). When a new
 * hand starts, keys from the old hand no longer match, so the same key
 * may legitimately be reused in a later hand. Entries from older hands
 * are pruned when a newer hand is recorded, and the store is capped so
 * a long tournament cannot grow it without bound (oldest entries go
 * first).
 */

export interface IdempotencyStore {
  /** Stored ack result for a processed key, or null when never applied. */
  find(
    tableId: string,
    userId: string,
    handNumber: number,
    key: string,
  ): Record<string, unknown> | null;
  /** Record a successfully applied action under its key. */
  record(
    tableId: string,
    userId: string,
    handNumber: number,
    key: string,
    result: Record<string, unknown>,
  ): void;
}

interface Entry {
  tableId: string;
  handNumber: number;
  result: Record<string, unknown>;
}

/** Upper bound on stored keys; oldest entries are evicted first. */
export const MAX_IDEMPOTENCY_KEYS = 10_000;

export class InMemoryIdempotencyStore implements IdempotencyStore {
  private entries = new Map<string, Entry>();

  private mapKey(tableId: string, userId: string, handNumber: number, key: string): string {
    return `${tableId}\n${userId}\n${handNumber}\n${key}`;
  }

  find(
    tableId: string,
    userId: string,
    handNumber: number,
    key: string,
  ): Record<string, unknown> | null {
    return this.entries.get(this.mapKey(tableId, userId, handNumber, key))?.result ?? null;
  }

  record(
    tableId: string,
    userId: string,
    handNumber: number,
    key: string,
    result: Record<string, unknown>,
  ): void {
    // A new hand at a table retires that table's keys from older hands.
    for (const [mapKey, entry] of this.entries) {
      if (entry.tableId === tableId && entry.handNumber < handNumber) {
        this.entries.delete(mapKey);
      }
    }
    this.entries.set(this.mapKey(tableId, userId, handNumber, key), {
      tableId,
      handNumber,
      result,
    });
    // Cap: evict the oldest keys first (Map iterates in insertion order).
    while (this.entries.size > MAX_IDEMPOTENCY_KEYS) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }
}
