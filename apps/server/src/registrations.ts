import { randomUUID } from 'node:crypto';

/**
 * TRN-02 — tournament registration store behind
 * `POST/DELETE /api/tournaments/:id/register` and
 * `GET /api/tournaments/:id/registrations`
 * (PRD §Module 02, docs/api-contract.md §1.5).
 *
 * The HTTP layer only depends on the `RegistrationStore` interface, so
 * tests run against `InMemoryRegistrationStore` while production wires
 * the Prisma store (`db.ts`). No migration is needed: the
 * `TournamentRegistration` table already exists from DB-01 with a
 * `@@unique([tournamentId, userId])` constraint and a
 * `RegistrationStatus` enum (`REGISTERED` / `CHECKED_IN` / `CANCELLED`).
 *
 * Rules (acceptance: a second registration is a conflict with no
 * duplicate row; the 21st registration is rejected when full):
 * - One active registration per (tournament, user). Registering twice
 *   while active → `already_registered`; the unique constraint is the
 *   backstop in the Prisma store.
 * - Capacity counts active registrations (`REGISTERED` + `CHECKED_IN`)
 *   against the tournament's `maxPlayers`; a full tournament →
 *   `tournament_full`.
 * - Cancelling sets status to `CANCELLED` (the row is kept, per the
 *   schema's status enum). A cancelled registration frees the seat and
 *   the same user may register again, which reactivates the row.
 * - Check-in (TRN-03) moves a registration to `CHECKED_IN`; that is
 *   still an active seat.
 */

export type RegistrationStatus = 'REGISTERED' | 'CHECKED_IN' | 'CANCELLED';

export interface RegistrationRecord {
  id: string;
  tournamentId: string;
  userId: string;
  status: RegistrationStatus;
  registeredAt: Date;
}

export interface PublicRegistration {
  id: string;
  tournamentId: string;
  userId: string;
  status: RegistrationStatus;
  registeredAt: string;
}

export function toPublicRegistration(r: RegistrationRecord): PublicRegistration {
  return {
    id: r.id,
    tournamentId: r.tournamentId,
    userId: r.userId,
    status: r.status,
    registeredAt: r.registeredAt.toISOString(),
  };
}

export type RegisterResult =
  | { ok: true; registration: RegistrationRecord }
  | { ok: false; reason: 'already_registered' | 'tournament_full' };

/**
 * TRN-03 — result of a check-in attempt. Only a player with an active
 * registration (`REGISTERED`) may check in; a cancelled (or never
 * created) registration is `not_registered`, and a second check-in is
 * `already_checked_in` — neither changes any row.
 */
export type CheckInResult =
  | { ok: true; registration: RegistrationRecord }
  | { ok: false; reason: 'not_registered' | 'already_checked_in' };

export interface RegistrationStore {
  /**
   * Register `userId` for `tournamentId`, enforcing one active
   * registration per user and the `maxPlayers` capacity. A previously
   * cancelled registration is reactivated instead of creating a second
   * row. The check and the write happen together inside the store so a
   * concurrent duplicate cannot slip between them (in-memory: no await
   * between check and insert; Prisma: a transaction + the unique
   * constraint as backstop).
   */
  register(
    tournamentId: string,
    userId: string,
    maxPlayers: number,
  ): Promise<RegisterResult>;
  /**
   * TRN-03 — check in `userId` for `tournamentId`: an active
   * `REGISTERED` registration becomes `CHECKED_IN` (the "ready" state
   * the waiting room shows). A player with no active registration
   * cannot check in (`not_registered`); checking in twice is a
   * conflict (`already_checked_in`) and changes nothing.
   */
  checkIn(tournamentId: string, userId: string): Promise<CheckInResult>;
  /** The caller's active registration, if any. */
  findActive(tournamentId: string, userId: string): Promise<RegistrationRecord | null>;
  /**
   * Cancel the caller's active registration (REGISTERED or CHECKED_IN).
   * Returns the cancelled row, or `null` when there is no active
   * registration to cancel.
   */
  cancel(tournamentId: string, userId: string): Promise<RegistrationRecord | null>;
  /** Active registrations (REGISTERED + CHECKED_IN), oldest first. */
  listActive(tournamentId: string): Promise<RegistrationRecord[]>;
  /** Number of active registrations (seats taken). */
  countActive(tournamentId: string): Promise<number>;
}

export class InMemoryRegistrationStore implements RegistrationStore {
  private byId = new Map<string, RegistrationRecord>();
  private byPair = new Map<string, RegistrationRecord>();

  private key(tournamentId: string, userId: string): string {
    return `${tournamentId}:${userId}`;
  }

  async register(
    tournamentId: string,
    userId: string,
    maxPlayers: number,
  ): Promise<RegisterResult> {
    const existing = this.byPair.get(this.key(tournamentId, userId));
    if (existing && existing.status !== 'CANCELLED') {
      return { ok: false, reason: 'already_registered' };
    }
    // No await between this count and the insert below, so the check
    // and the write are atomic within one synchronous turn.
    const active = [...this.byId.values()].filter(
      (r) => r.tournamentId === tournamentId && r.status !== 'CANCELLED',
    ).length;
    if (active >= maxPlayers) {
      return { ok: false, reason: 'tournament_full' };
    }
    if (existing) {
      // Re-register after a cancel: reactivate the same row instead of
      // creating a second one (the unique constraint forbids it anyway).
      existing.status = 'REGISTERED';
      existing.registeredAt = new Date();
      return { ok: true, registration: existing };
    }
    const registration: RegistrationRecord = {
      id: randomUUID(),
      tournamentId,
      userId,
      status: 'REGISTERED',
      registeredAt: new Date(),
    };
    this.byId.set(registration.id, registration);
    this.byPair.set(this.key(tournamentId, userId), registration);
    return { ok: true, registration };
  }

  async checkIn(tournamentId: string, userId: string): Promise<CheckInResult> {
    const record = await this.findActive(tournamentId, userId);
    if (!record) return { ok: false, reason: 'not_registered' };
    if (record.status === 'CHECKED_IN') return { ok: false, reason: 'already_checked_in' };
    record.status = 'CHECKED_IN';
    return { ok: true, registration: record };
  }

  async findActive(tournamentId: string, userId: string): Promise<RegistrationRecord | null> {
    const record = this.byPair.get(this.key(tournamentId, userId));
    if (!record || record.status === 'CANCELLED') return null;
    return record;
  }

  async cancel(tournamentId: string, userId: string): Promise<RegistrationRecord | null> {
    const record = await this.findActive(tournamentId, userId);
    if (!record) return null;
    record.status = 'CANCELLED';
    return record;
  }

  async listActive(tournamentId: string): Promise<RegistrationRecord[]> {
    return [...this.byId.values()]
      .filter((r) => r.tournamentId === tournamentId && r.status !== 'CANCELLED')
      .sort((a, b) => a.registeredAt.getTime() - b.registeredAt.getTime());
  }

  async countActive(tournamentId: string): Promise<number> {
    return (await this.listActive(tournamentId)).length;
  }
}
