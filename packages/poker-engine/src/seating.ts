import { randomInt } from 'node:crypto';

export const MAX_PLAYERS_PER_TABLE = 6;

/**
 * Split players into balanced tables (PRD §Module 02).
 * - At most `maxPerTable` players per table.
 * - Table sizes differ by at most 1 (e.g. 20 players -> 4 tables of 5).
 * - Seats are assigned in random order (CSPRNG shuffle, PRD §10).
 * - Never moves a player mid-hand: callers must only re-balance between hands.
 */
export function balanceTables(
  playerIds: readonly string[],
  maxPerTable: number = MAX_PLAYERS_PER_TABLE,
): string[][] {
  if (playerIds.length === 0) return [];
  if (maxPerTable < 1) throw new Error('maxPerTable must be >= 1');
  const ids = [...playerIds];
  for (let i = ids.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  const tableCount = Math.ceil(ids.length / maxPerTable);
  const baseSize = Math.floor(ids.length / tableCount);
  const largerTables = ids.length % tableCount; // first N tables get one extra player
  const tables: string[][] = [];
  let cursor = 0;
  for (let t = 0; t < tableCount; t++) {
    const size = baseSize + (t < largerTables ? 1 : 0);
    tables.push(ids.slice(cursor, cursor + size));
    cursor += size;
  }
  return tables;
}

/** Number of tables needed for a given player count (PRD table: 20 -> 4, 16 -> 3, 12 -> 2 ...). */
export function tableCountForPlayers(playerCount: number, maxPerTable: number = MAX_PLAYERS_PER_TABLE): number {
  if (playerCount <= 0) return 0;
  return Math.ceil(playerCount / maxPerTable);
}
