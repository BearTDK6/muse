import { randomUUID } from 'node:crypto';
import { pointsForRank } from '@company-poker-club/poker-engine';
import type { UserBlackjackPointsRecord } from './blackjack.ts';
import { chatDisplayName } from './chat.ts';

/**
 * LB-01 — tournament completion: champion + fixed points (PRD §Module 05,
 * Flow C, docs/api-contract.md §2).
 *
 * When the last player standing is found, the tournament closes and its
 * results are recorded exactly once:
 * - every player gets a final rank and fixed points from `pointsForRank`
 *   (PRD table: 1st 100, 2nd 80, 3rd 65, 4th 55, 5–6th 45, 7–10th 30,
 *   11–15th 20, 16–20th 10);
 * - points are only awarded after the tournament is Completed, and a
 *   tournament's results are never written twice (PRD §8.3 "Không cập
 *   nhật kết quả tournament nhiều lần");
 * - `UserPoints` aggregates move in the same transaction as the result
 *   rows (Prisma) or the same synchronous block (in-memory), so a
 *   crash can never leave results without points or points without
 *   results.
 *
 * Ranking (tie-break, PRD §Module 05 "ưu tiên vị trí bị loại muộn hơn"):
 * the champion is rank 1; every other player is ranked by elimination
 * order — the first player eliminated is last, the last eliminated is
 * rank 2. Players eliminated in the same hand tie-break by chips at
 * the start of that hand: more chips means eliminated later, so the
 * better rank. For an eliminated player, chips at hand start equal
 * their total contribution this hand (they committed everything and
 * won nothing back), so the record carries `chipsAtHandStart` straight
 * from the completed hand's `contributed` field.
 *
 * Eliminations are tracked in memory by the gateway (`eliminated` list
 * per tournament) because the live hand itself is in-memory: a server
 * restart mid-tournament already loses the live hands, so it loses the
 * elimination order too. Completion stays correct after a restart
 * anyway — any player whose seat is inactive (0 chips) but has no
 * elimination record is ranked at the bottom, below the recorded
 * eliminations (they may have been eliminated before the restart, so
 * the proven eliminations keep the better ranks), in deterministic
 * (user-id) order.
 */

export interface EliminationRecord {
  userId: string;
  tournamentId: string;
  tableId: string;
  handNumber: number;
  /** Chips the player started this hand with (= contributed, see above). */
  chipsAtHandStart: number;
  eliminatedAt: Date;
}

export interface TournamentStanding {
  userId: string;
  finalRank: number;
  finalChips: number;
  pointsEarned: number;
}

export interface TournamentResultRecord extends TournamentStanding {
  id: string;
  tournamentId: string;
  createdAt: Date;
}

export interface UserPointsRecord {
  userId: string;
  totalTournaments: number;
  totalWins: number;
  totalPoints: number;
  top3Finishes: number;
}

/**
 * Rank every player of a finished tournament. `playerIds` is the full
 * field (every seat ever dealt in); `eliminations` are the recorded
 * eliminations, earliest first; `championId` is the last player
 * standing with `championChips`. Players in `playerIds` that were
 * eliminated but have no record (e.g. the server restarted) take the
 * worst ranks, below the recorded eliminations.
 *
 * LB-01b — the record order is the chronological elimination order:
 * hand numbers are per-table (each table numbers its own hands from
 * 1), so they can group players eliminated in the same hand but can
 * never order hands across tables. Within one hand the tie-break is
 * chips at hand start (more chips = eliminated later = better rank).
 */
export function buildTournamentStandings(input: {
  playerIds: readonly string[];
  eliminations: readonly EliminationRecord[];
  championId: string;
  championChips: number;
}): TournamentStanding[] {
  const { playerIds, eliminations, championId, championChips } = input;
  if (!playerIds.includes(championId)) {
    throw new Error(`champion ${championId} is not a player of this tournament`);
  }
  const unique = new Set(playerIds);
  if (unique.size !== playerIds.length) {
    throw new Error('playerIds must not contain duplicates');
  }
  const recorded = new Map<string, EliminationRecord>();
  for (const elim of eliminations) {
    if (!unique.has(elim.userId)) {
      throw new Error(`eliminated player ${elim.userId} is not a player of this tournament`);
    }
    if (elim.userId === championId) {
      throw new Error(`champion ${championId} cannot also be eliminated`);
    }
    // First record wins: the same player is eliminated exactly once.
    if (!recorded.has(elim.userId)) recorded.set(elim.userId, elim);
  }
  // Later elimination = better rank: sort earliest first. The record
  // order IS the chronological order — eliminations are recorded as
  // hands complete, earliest first — so groups of players eliminated
  // in the same hand (same table + hand number) stay in record order
  // relative to other hands. Hand numbers alone cannot order hands
  // across tables (each table numbers its own hands from 1), so they
  // are only used to group, never to compare hands. Within one hand,
  // fewer chips at hand start means eliminated earlier in the hand,
  // so the player with more chips sorts later (better rank) — then by
  // user id so the order is fully deterministic.
  const groupFirst = new Map<string, number>();
  let recordIndex = 0;
  for (const elim of recorded.values()) {
    const key = `${elim.tableId}\n${elim.handNumber}`;
    if (!groupFirst.has(key)) groupFirst.set(key, recordIndex);
    recordIndex++;
  }
  const ordered = [...recorded.values()].sort((a, b) => {
    const groupA = groupFirst.get(`${a.tableId}\n${a.handNumber}`)!;
    const groupB = groupFirst.get(`${b.tableId}\n${b.handNumber}`)!;
    if (groupA !== groupB) return groupA - groupB;
    if (a.chipsAtHandStart !== b.chipsAtHandStart) {
      return a.chipsAtHandStart - b.chipsAtHandStart;
    }
    return a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0;
  });
  const total = playerIds.length;
  const standings: TournamentStanding[] = [
    { userId: championId, finalRank: 1, finalChips: championChips, pointsEarned: pointsForRank(1) },
  ];
  // Unrecorded eliminations (restart fallback) take the worst ranks:
  // they may have been eliminated before any recorded one, so the
  // proven eliminations keep the better ranks. Deterministic order by
  // user id — the true order is lost with the restart.
  const unrecorded = playerIds
    .filter((id) => id !== championId && !recorded.has(id))
    .sort();
  unrecorded.forEach((userId, index) => {
    const finalRank = total - index;
    standings.push({
      userId,
      finalRank,
      finalChips: 0,
      pointsEarned: pointsForRank(finalRank),
    });
  });
  // Recorded eliminations, earliest first: the earliest takes the worst
  // rank still free, the last recorded elimination is rank 2.
  ordered.forEach((elim, index) => {
    const finalRank = total - unrecorded.length - index;
    standings.push({
      userId: elim.userId,
      finalRank,
      finalChips: 0,
      pointsEarned: pointsForRank(finalRank),
    });
  });
  return standings.sort((a, b) => a.finalRank - b.finalRank);
}

export interface TournamentEliminationStore {
  /**
   * Record one elimination. The first record for a player wins — a
   * player is eliminated exactly once, so a replay (e.g. the same hand
   * completion retried) is a no-op. Returns true when this call
   * recorded a new elimination.
   */
  record(tournamentId: string, elimination: EliminationRecord): boolean;
  /** Recorded eliminations, in record order (earliest first). */
  listByTournament(tournamentId: string): EliminationRecord[];
}

export class InMemoryTournamentEliminationStore implements TournamentEliminationStore {
  private byTournament = new Map<string, EliminationRecord[]>();

  record(tournamentId: string, elimination: EliminationRecord): boolean {
    const list = this.byTournament.get(tournamentId) ?? [];
    if (list.some((entry) => entry.userId === elimination.userId)) return false;
    list.push(elimination);
    this.byTournament.set(tournamentId, list);
    return true;
  }

  listByTournament(tournamentId: string): EliminationRecord[] {
    return [...(this.byTournament.get(tournamentId) ?? [])];
  }
}

export interface TournamentResultStore {
  /** Results of a tournament, best rank first. Empty when not completed. */
  listByTournament(tournamentId: string): Promise<TournamentResultRecord[]>;
  /**
   * LB-02 — every result row, oldest completion first. The global /
   * monthly boards aggregate from these rows (the `UserPoints`
   * aggregates cannot answer a monthly board — they carry no dates).
   */
  listAllResults(): Promise<TournamentResultRecord[]>;
  /**
   * Record a tournament's results exactly once, and move the matching
   * `UserPoints` aggregates in the same atomic step (one Prisma
   * transaction, or one synchronous block in memory). When results
   * already exist, nothing is written and `created` is false — so
   * re-running completion changes nothing.
   */
  recordResults(
    tournamentId: string,
    standings: readonly TournamentStanding[],
  ): Promise<{ created: boolean; results: TournamentResultRecord[] }>;
  /** Global leaderboard aggregate for one user, or null. */
  getUserPoints(userId: string): Promise<UserPointsRecord | null>;
}

function pointsUpdate(standing: TournamentStanding): {
  totalTournaments: number;
  totalWins: number;
  totalPoints: number;
  top3Finishes: number;
} {
  return {
    totalTournaments: 1,
    totalWins: standing.finalRank === 1 ? 1 : 0,
    totalPoints: standing.pointsEarned,
    top3Finishes: standing.finalRank <= 3 ? 1 : 0,
  };
}

export class InMemoryTournamentResultStore implements TournamentResultStore {
  private results = new Map<string, TournamentResultRecord[]>();
  private points = new Map<string, UserPointsRecord>();

  async listByTournament(tournamentId: string): Promise<TournamentResultRecord[]> {
    return [...(this.results.get(tournamentId) ?? [])];
  }

  async listAllResults(): Promise<TournamentResultRecord[]> {
    const all = [...this.results.values()].flat();
    all.sort(
      (a, b) =>
        a.createdAt.getTime() - b.createdAt.getTime() ||
        a.tournamentId.localeCompare(b.tournamentId) ||
        a.finalRank - b.finalRank,
    );
    return all;
  }

  async recordResults(
    tournamentId: string,
    standings: readonly TournamentStanding[],
  ): Promise<{ created: boolean; results: TournamentResultRecord[] }> {
    const existing = this.results.get(tournamentId) ?? [];
    if (existing.length > 0) return { created: false, results: [...existing] };
    // No await between this check and the writes below, so the check
    // and the writes are atomic within one synchronous turn.
    const now = new Date();
    const created: TournamentResultRecord[] = standings.map((standing) => ({
      id: randomUUID(),
      tournamentId,
      userId: standing.userId,
      finalRank: standing.finalRank,
      finalChips: standing.finalChips,
      pointsEarned: standing.pointsEarned,
      createdAt: now,
    }));
    this.results.set(tournamentId, created);
    for (const standing of standings) {
      const previous = this.points.get(standing.userId) ?? {
        userId: standing.userId,
        totalTournaments: 0,
        totalWins: 0,
        totalPoints: 0,
        top3Finishes: 0,
      };
      const delta = pointsUpdate(standing);
      this.points.set(standing.userId, {
        userId: standing.userId,
        totalTournaments: previous.totalTournaments + delta.totalTournaments,
        totalWins: previous.totalWins + delta.totalWins,
        totalPoints: previous.totalPoints + delta.totalPoints,
        top3Finishes: previous.top3Finishes + delta.top3Finishes,
      });
    }
    return { created: true, results: [...created] };
  }

  async getUserPoints(userId: string): Promise<UserPointsRecord | null> {
    return this.points.get(userId) ?? null;
  }
}

/**
 * LB-02 — leaderboard aggregation (PRD §5.3 Screen 5, docs/api-contract.md
 * §1: `GET /api/tournaments/:id/leaderboard` + `GET /api/leaderboard/global`).
 *
 * One row per player. The global board aggregates `pointsEarned` across
 * every completed tournament (LB-01 records exactly one result row per
 * player per tournament, so summing the rows is the same as summing the
 * `UserPoints` aggregates — but the rows also carry `finalRank` and
 * `createdAt`, which the aggregates do not, so the monthly filter and
 * the best-rank column can only be computed from the rows).
 *
 * Ordering is deterministic: total points desc, then wins desc, then
 * top-3 finishes desc, then user id asc. Rank is the position in that
 * order (1, 2, 3, … — no shared ranks, so the rank a player sees is
 * always the row they are on).
 *
 * Monthly scope: a result counts for the month its tournament completed,
 * i.e. the month of the result row's `createdAt` (results are recorded
 * at completion time, LB-01). Month keys are `YYYY-MM`.
 */

export interface LeaderboardProfile {
  userId: string;
  fullName: string;
  nickname: string | null;
  avatarUrl: string | null;
  department: string | null;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  /** Same display rule as chat (`chatDisplayName`): "Alice (ali)". */
  displayName: string;
  avatarUrl: string | null;
  department: string | null;
  totalPoints: number;
  /** Tournaments counted in this board (1 for a single-tournament board). */
  tournaments: number;
  wins: number;
  top3Finishes: number;
  /** Best final rank across the counted tournaments, null when none. */
  bestRank: number | null;
}

/** `YYYY-MM` with a real month (01–12), nothing else. */
export function isMonthKey(value: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

/** Month key of a completion timestamp, in UTC (results store UTC dates). */
export function monthKeyOf(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

function compareEntries(a: LeaderboardEntry, b: LeaderboardEntry): number {
  if (a.totalPoints !== b.totalPoints) return b.totalPoints - a.totalPoints;
  if (a.wins !== b.wins) return b.wins - a.wins;
  if (a.top3Finishes !== b.top3Finishes) return b.top3Finishes - a.top3Finishes;
  return a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0;
}

function toEntry(
  userId: string,
  profile: LeaderboardProfile,
  rows: readonly TournamentResultRecord[],
): LeaderboardEntry {
  let totalPoints = 0;
  let wins = 0;
  let top3Finishes = 0;
  let bestRank: number | null = null;
  for (const row of rows) {
    totalPoints += row.pointsEarned;
    if (row.finalRank === 1) wins += 1;
    if (row.finalRank <= 3) top3Finishes += 1;
    if (bestRank === null || row.finalRank < bestRank) bestRank = row.finalRank;
  }
  return {
    rank: 0, // assigned by the caller after sorting
    userId,
    displayName: chatDisplayName(profile),
    avatarUrl: profile.avatarUrl,
    department: profile.department,
    totalPoints,
    tournaments: rows.length,
    wins,
    top3Finishes,
    bestRank,
  };
}

/**
 * Global board: aggregate `results` (already filtered by month when the
 * caller wants the monthly scope) across tournaments. Results whose
 * user has no profile in `profiles` are skipped — they cannot be shown
 * without a name, and a missing profile means the user row is gone,
 * which the FK on `TournamentResult.userId` already prevents.
 */
export function aggregateLeaderboard(
  results: readonly TournamentResultRecord[],
  profiles: ReadonlyMap<string, LeaderboardProfile>,
): LeaderboardEntry[] {
  const byUser = new Map<string, TournamentResultRecord[]>();
  for (const row of results) {
    if (!profiles.has(row.userId)) continue;
    const list = byUser.get(row.userId) ?? [];
    list.push(row);
    byUser.set(row.userId, list);
  }
  const entries = [...byUser.entries()].map(([userId, rows]) =>
    toEntry(userId, profiles.get(userId)!, rows),
  );
  entries.sort(compareEntries);
  entries.forEach((entry, index) => {
    entry.rank = index + 1;
  });
  return entries;
}

/**
 * Single-tournament board: one entry per result row, ranked by the
 * recorded `finalRank` (LB-01 standings), so the rank here always
 * matches the rank the player was given at completion time.
 */
export function tournamentLeaderboard(
  results: readonly TournamentResultRecord[],
  profiles: ReadonlyMap<string, LeaderboardProfile>,
): LeaderboardEntry[] {
  const entries = results
    .filter((row) => profiles.has(row.userId))
    .map((row) => {
      const entry = toEntry(row.userId, profiles.get(row.userId)!, [row]);
      entry.rank = row.finalRank;
      return entry;
    });
  entries.sort((a, b) => a.rank - b.rank);
  return entries;
}

/**
 * XB-07 — the separate blackjack leaderboard: one entry per
 * `UserBlackjackPoints` row (settled hands only, player role for
 * profit — see `UserBlackjackPointsRecord`). Ranked by total profit
 * desc, then total wins desc (ties break by user id, deterministic).
 * Rows whose user has no profile are skipped — they cannot be shown
 * without a name.
 */
export interface BlackjackLeaderboardEntry {
  rank: number;
  userId: string;
  /** Same display rule as chat (`chatDisplayName`): "Alice (ali)". */
  displayName: string;
  avatarUrl: string | null;
  department: string | null;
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

export function blackjackLeaderboard(
  rows: readonly UserBlackjackPointsRecord[],
  profiles: ReadonlyMap<string, LeaderboardProfile>,
): BlackjackLeaderboardEntry[] {
  const entries = rows
    .filter((row) => profiles.has(row.userId))
    .map((row) => {
      const profile = profiles.get(row.userId)!;
      return {
        rank: 0, // assigned below after sorting
        userId: row.userId,
        displayName: chatDisplayName(profile),
        avatarUrl: profile.avatarUrl,
        department: profile.department,
        totalHands: row.totalHands,
        totalWins: row.totalWins,
        totalLosses: row.totalLosses,
        totalPushes: row.totalPushes,
        totalProfit: row.totalProfit,
        totalBet: row.totalBet,
        totalPayout: row.totalPayout,
        blackjackCount: row.blackjackCount,
        xiBanCount: row.xiBanCount,
        fiveCardCount: row.fiveCardCount,
        handsDealt: row.handsDealt,
        bestHand: row.bestHand,
      };
    });
  entries.sort(
    (a, b) =>
      b.totalProfit - a.totalProfit ||
      b.totalWins - a.totalWins ||
      (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0),
  );
  entries.forEach((entry, index) => {
    entry.rank = index + 1;
  });
  return entries;
}
