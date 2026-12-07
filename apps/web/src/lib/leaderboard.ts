/**
 * LB-02 — leaderboard client helpers (PRD §5.3 Screen 5).
 *
 * Pure functions, covered by `apps/web/test/leaderboard.test.ts`. The
 * server (`GET /api/leaderboard/global`, `GET
 * /api/tournaments/:id/leaderboard`) does the aggregation; these helpers
 * only shape what it returns for the page: the department filter
 * options, the client-side department filter used on the tournament tab
 * (its list is already fetched in full), and the month key for the
 * monthly tab.
 */

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  displayName: string;
  avatarUrl: string | null;
  department: string | null;
  totalPoints: number;
  tournaments: number;
  wins: number;
  top3Finishes: number;
  bestRank: number | null;
}

/**
 * XB-07 — one row of the separate blackjack board
 * (`GET /api/blackjack/leaderboard`): settled hands only, ranked by
 * total profit desc then total wins desc. Poker points never appear
 * here, and blackjack profit never appears on the poker board.
 */
export interface BlackjackLeaderboardEntry {
  rank: number;
  userId: string;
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

/** Human label for a `bestHand` value (`'blackjack'` → "Blackjack"). */
export function formatBlackjackBestHand(bestHand: string | null): string {
  switch (bestHand) {
    case 'blackjack':
      return 'Blackjack';
    case 'xi-ban':
      return 'Xì bàn';
    case 'five-card':
      return 'Ngũ linh';
    case 'win':
      return 'Win';
    default:
      return '—';
  }
}

export type LeaderboardTab = 'tournament' | 'monthly' | 'all-time' | 'blackjack';

/**
 * Display name, same rule as the server's `chatDisplayName`:
 * "Alice (ali)" when a nickname is set, otherwise the full name.
 */
export function formatLeaderboardName(fullName: string, nickname: string | null): string {
  return nickname ? `${fullName} (${nickname})` : fullName;
}

/** `YYYY-MM` with a real month (01–12), nothing else. */
export function isMonthKey(value: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

/** Current month as `YYYY-MM` in the browser's local time. */
export function currentMonthKey(now: Date = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

/** Distinct non-null departments on a board, alphabetical. */
export function departmentsOf(
  entries: readonly { department: string | null }[],
): string[] {
  return [...new Set(entries.map((entry) => entry.department).filter((d) => d !== null))].sort(
    (a, b) => a!.localeCompare(b!),
  );
}

/**
 * Department filter for a board already in hand. `null` (or blank)
 * means no filter. Case-insensitive exact match, like the server's
 * `?department=` filter on `GET /api/leaderboard/global`.
 */
export function filterByDepartment<T extends { department: string | null }>(
  entries: readonly T[],
  department: string | null,
): T[] {
  if (department === null || department.trim() === '') return [...entries];
  const wanted = department.trim().toLowerCase();
  return entries.filter(
    (entry) => entry.department !== null && entry.department.toLowerCase() === wanted,
  );
}
