import type { LeaderboardEntry } from './leaderboard';

/**
 * WEB-02 — session helpers shared by the sign-in form, the dashboard,
 * the tournament list and the profile view.
 *
 * The server side of sign-in landed with AUTH-01 (`POST
 * /api/auth/login`, JWT in `localStorage` under `cpc_token`), but no web
 * UI ever called it — every other component only reads the token. This
 * module holds the pure pieces (validation, error wording, picking the
 * "next" tournament, finding my leaderboard row) so they can be unit
 * tested without a browser; the components own the fetching.
 */

export const TOKEN_KEY = 'cpc_token';

export interface CurrentUser {
  id: string;
  email: string;
  fullName: string;
  nickname: string | null;
  avatarUrl: string | null;
  department: string | null;
  role: string;
  status?: string;
  createdAt: string;
}

export interface TournamentSummary {
  id: string;
  name: string;
  description: string | null;
  status: string;
  maxPlayers: number;
  startingChips: number;
  smallBlind: number;
  bigBlind: number;
  blindInterval: number;
  startsAt: string | null;
  createdAt: string;
}

/** Same shape as the server's EMAIL_RE (apps/server/src/server.ts). */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(email: string): boolean {
  return EMAIL_RE.test(email.trim());
}

/** Friendly sign-in error for a server `error` code (docs/api-contract.md §1.1). */
export function loginErrorMessage(errorCode: string | undefined): string {
  switch (errorCode) {
    case 'not_whitelisted':
      return 'This email is not on the company whitelist. Ask an admin to add it, then try again.';
    case 'account_disabled':
      return 'This account has been disabled. Please contact an admin.';
    case 'validation_error':
      return 'Please enter a valid company email address.';
    default:
      return 'Sign-in failed. Please try again.';
  }
}

const UPCOMING_STATUSES: ReadonlySet<string> = new Set([
  'DRAFT',
  'REGISTRATION',
  'CHECK_IN',
  'STARTING',
  'IN_PROGRESS',
  'PAUSED',
]);

export function isUpcomingTournament(tournament: Pick<TournamentSummary, 'status'>): boolean {
  return UPCOMING_STATUSES.has(tournament.status);
}

function tournamentTime(tournament: TournamentSummary): number {
  const parsed = Date.parse(tournament.startsAt ?? tournament.createdAt);
  return Number.isNaN(parsed) ? Number.MAX_SAFE_INTEGER : parsed;
}

/**
 * The next tournament to point the player at: live games first
 * (in progress / starting / paused), then the soonest upcoming one by
 * start time (falling back to creation time). `null` when nothing is
 * scheduled or running.
 */
export function nextTournament(
  tournaments: readonly TournamentSummary[],
): TournamentSummary | null {
  const upcoming = tournaments.filter(isUpcomingTournament);
  if (upcoming.length === 0) return null;
  const liveRank = (t: TournamentSummary): number =>
    t.status === 'IN_PROGRESS' || t.status === 'STARTING' || t.status === 'PAUSED' ? 0 : 1;
  return [...upcoming].sort((a, b) => {
    const byLive = liveRank(a) - liveRank(b);
    if (byLive !== 0) return byLive;
    return tournamentTime(a) - tournamentTime(b);
  })[0] ?? null;
}

/** Finished tournaments, newest first (for the dashboard's recent list). */
export function recentTournaments(
  tournaments: readonly TournamentSummary[],
  limit: number,
): TournamentSummary[] {
  return tournaments
    .filter((t) => t.status === 'COMPLETED')
    .sort((a, b) => tournamentTime(b) - tournamentTime(a))
    .slice(0, limit);
}

/** My row on a leaderboard board, or `null` when I have no points yet. */
export function myLeaderboardEntry(
  entries: readonly LeaderboardEntry[],
  userId: string,
): LeaderboardEntry | null {
  return entries.find((entry) => entry.userId === userId) ?? null;
}

/** Display name for greetings: nickname when set, else the full name. */
export function displayNameOf(user: Pick<CurrentUser, 'fullName' | 'nickname'>): string {
  return user.nickname?.trim() ? user.nickname : user.fullName;
}
