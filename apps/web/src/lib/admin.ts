/**
 * ADMIN-01 — admin dashboard client helpers (docs/api-contract.md §1.10).
 *
 * Pure functions, covered by `apps/web/test/admin.test.ts`. The server
 * (`GET /api/admin/overview`, `GET /api/admin/audit-log`, `GET
 * /api/admin/tournaments/:id/history`) does the aggregation; these
 * helpers only shape what it returns for the page: the status labels,
 * the human-readable audit action labels, and the shared response
 * types.
 */

export interface AdminProfile {
  id: string;
  fullName: string;
  nickname: string | null;
  avatarUrl: string | null;
  department: string | null;
}

export interface AdminTournament {
  id: string;
  name: string;
  status: string;
  createdAt: string;
}

export interface HandSummary {
  phase: string;
  handNumber: number;
  pot: number;
  boardCards: number;
  playersActive: number;
  playersAllIn: number;
  toActPlayerId: string | null;
}

export interface LiveTableSeat {
  id: string;
  tableId: string;
  userId: string;
  seatNumber: number;
  chipBalance: number;
  isActive: boolean;
  dealerButton: boolean;
  user: AdminProfile | null;
}

export interface LiveTable {
  tournament: AdminTournament;
  table: {
    id: string;
    tournamentId: string;
    tableNumber: number;
    status: string;
    dealerSeatNumber: number | null;
    seats: LiveTableSeat[];
    createdAt: string;
  };
  hand: HandSummary | null;
}

export interface AuditLogEntry {
  id: string;
  actorId: string;
  actor: AdminProfile | null;
  action: string;
  entity: string;
  entityId: string | null;
  detail: Record<string, unknown> | null;
  createdAt: string;
}

export interface AdminOverview {
  employees: { total: number; active: number; disabled: number };
  online: { count: number; users: AdminProfile[] };
  tournaments: { total: number; active: number; completed: number; byStatus: Record<string, number> };
  recentTournaments: AdminTournament[];
  liveTables: LiveTable[];
  recentAudit: AuditLogEntry[];
}

export interface TournamentHistoryEntry {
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

export interface TournamentHistory {
  tournament: AdminTournament;
  completed: boolean;
  entries: TournamentHistoryEntry[];
  tables: LiveTable['table'][];
  audit: AuditLogEntry[];
}

/**
 * Tournament statuses with tables in play (live tables exist from
 * start on). Mirrors the server's `LIVE_TOURNAMENT_STATUSES` in
 * `apps/server/src/server.ts`.
 */
export const ACTIVE_TOURNAMENT_STATUSES: readonly string[] = ['STARTING', 'IN_PROGRESS', 'PAUSED'];

export function isActiveTournamentStatus(status: string): boolean {
  return (ACTIVE_TOURNAMENT_STATUSES as readonly string[]).includes(status);
}

/** Human-readable label for a tournament status; unknown values pass through. */
export function tournamentStatusLabel(status: string): string {
  switch (status) {
    case 'DRAFT':
      return 'Draft';
    case 'REGISTRATION':
      return 'Registration open';
    case 'CHECK_IN':
      return 'Check-in open';
    case 'STARTING':
      return 'Starting';
    case 'IN_PROGRESS':
      return 'In progress';
    case 'PAUSED':
      return 'Paused';
    case 'COMPLETED':
      return 'Completed';
    case 'CANCELLED':
      return 'Cancelled';
    default:
      return status;
  }
}

/** Human-readable label for an audit action; unknown actions pass through. */
export function auditActionLabel(action: string): string {
  switch (action) {
    case 'user.disable':
      return 'User disabled';
    case 'user.enable':
      return 'User enabled';
    case 'tournament.create':
      return 'Tournament created';
    case 'tournament.start':
      return 'Tournament started';
    case 'tournament.begin':
      return 'Play began';
    case 'tournament.pause':
      return 'Tournament paused';
    case 'tournament.resume':
      return 'Tournament resumed';
    case 'tournament.cancel':
      return 'Tournament cancelled';
    case 'tournament.complete':
      return 'Tournament completed';
    default:
      return action;
  }
}

/** Display name, same rule as the server's `chatDisplayName`. */
export function formatAdminName(fullName: string, nickname: string | null): string {
  return nickname ? `${fullName} (${nickname})` : fullName;
}
