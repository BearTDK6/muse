/**
 * Table merge (ENG-04, PRD §Module 02/03, spec §1).
 *
 * When players are eliminated, tables shrink and the tournament must
 * eventually merge down to a single final table. Two rules from the
 * spec govern that merge:
 *
 * - Merge only between hands. A merge re-seats players, so it must
 *   never happen while any table is mid-hand (a hand in progress
 *   keeps its seats, chips and cards exactly as they are).
 * - Merge only when a table can actually be dissolved: when the
 *   surviving players fit on fewer tables than are currently open.
 *   Otherwise the layout is returned unchanged — no pointless
 *   re-seating between hands.
 *
 * This module is pure: it works on small table snapshots (`id`,
 * `playerIds`, and the phase of the hand in progress, if any) and
 * returns a new layout. The server owns the real table + hand states
 * and calls `canMergeTables` / `mergeTables` between hands (e.g. when
 * a hand completes and a player was eliminated).
 */

import type { HandPhase } from './hand.ts';
import { balanceTables, tableCountForPlayers, MAX_PLAYERS_PER_TABLE } from './seating.ts';

/** Phases in which a hand is live at a table (betting or showdown). */
const MID_HAND_PHASES: readonly HandPhase[] = [
  'pre-flop',
  'flop',
  'turn',
  'river',
  'showdown',
];

/** Snapshot of one table for merge decisions. */
export interface TableSnapshot {
  id: string;
  playerIds: readonly string[];
  /**
   * Phase of the hand in progress at this table, or null when no hand
   * is running (between hands). `waiting` / `hand-completed` /
   * `next-hand` also count as between hands.
   */
  handPhase: HandPhase | null;
}

export type TableErrorCode = 'merge_mid_hand' | 'duplicate_player' | 'empty_table';

/** Error thrown by table merging for invalid merges. Carries a stable `code`. */
export class TableError extends Error {
  readonly code: TableErrorCode;

  constructor(code: TableErrorCode, message: string) {
    super(message);
    this.name = 'TableError';
    this.code = code;
  }
}

/**
 * True when every table is between hands, so a merge is allowed.
 * False as soon as any table is mid-hand (`pre-flop` … `showdown`).
 */
export function canMergeTables(tables: readonly TableSnapshot[]): boolean {
  return tables.every(
    (t) => t.handPhase === null || !MID_HAND_PHASES.includes(t.handPhase),
  );
}

/** Validate the snapshot: no duplicate players, no empty tables. */
function validateTables(tables: readonly TableSnapshot[]): void {
  const seen = new Set<string>();
  for (const t of tables) {
    if (t.playerIds.length === 0) {
      throw new TableError('empty_table', `table ${t.id} has no players`);
    }
    for (const id of t.playerIds) {
      if (seen.has(id)) {
        throw new TableError('duplicate_player', `player ${id} is seated at more than one table`);
      }
      seen.add(id);
    }
  }
}

/**
 * Merge tables down to the minimum count for the surviving players.
 *
 * - Throws `TableError('merge_mid_hand')` when any table is mid-hand
 *   — a merge never happens mid-hand.
 * - Returns the input layout unchanged (same ids, same seats) when no
 *   table can be dissolved yet.
 * - Otherwise rebalances all surviving players with `balanceTables`
 *   (balanced, ≤ 6 per table) and keeps the ids of the surviving
 *   tables in input order; dissolved tables lose their id.
 */
export function mergeTables(
  tables: readonly TableSnapshot[],
  maxPerTable: number = MAX_PLAYERS_PER_TABLE,
): TableSnapshot[] {
  validateTables(tables);
  if (!canMergeTables(tables)) {
    const midHand = tables.find(
      (t) => t.handPhase !== null && MID_HAND_PHASES.includes(t.handPhase),
    );
    throw new TableError(
      'merge_mid_hand',
      `cannot merge while table ${midHand?.id ?? '?'} is mid-hand (phase ${midHand?.handPhase})`,
    );
  }
  const totalPlayers = tables.reduce((sum, t) => sum + t.playerIds.length, 0);
  const needed = tableCountForPlayers(totalPlayers, maxPerTable);
  if (needed >= tables.length) {
    return tables.map((t) => ({ ...t, playerIds: [...t.playerIds] }));
  }
  const allPlayers = tables.flatMap((t) => [...t.playerIds]);
  const balanced = balanceTables(allPlayers, maxPerTable);
  return balanced.map((playerIds, i) => ({
    id: tables[i].id,
    playerIds,
    handPhase: null,
  }));
}

/**
 * Tables whose hand just completed and that lost a player to
 * elimination are the usual merge trigger; this helper answers
 * whether a merge would change anything (a table can be dissolved).
 * Returns false mid-hand — callers must check `canMergeTables`
 * first, or just call `mergeTables` and catch `TableError`.
 */
export function mergeWouldDissolveTable(
  tables: readonly TableSnapshot[],
  maxPerTable: number = MAX_PLAYERS_PER_TABLE,
): boolean {
  validateTables(tables);
  const totalPlayers = tables.reduce((sum, t) => sum + t.playerIds.length, 0);
  return tableCountForPlayers(totalPlayers, maxPerTable) < tables.length;
}
