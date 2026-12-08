import { PrismaClient } from '@prisma/client';
import type { Prisma } from '@prisma/client';
import type { Card } from '@company-poker-club/poker-engine';
import type { AuditLogEntry, AuditLogInput, AuditLogStore } from './audit.ts';
import type {
  BlackjackBetResult,
  BlackjackCloseTableResult,
  BlackjackDealInput,
  BlackjackDealResult,
  BlackjackJoinResult,
  BlackjackKickResult,
  BlackjackLeaveResult,
  BlackjackOpenHand,
  BlackjackSettleInput,
  BlackjackSettleResult,
  BlackjackTableRecord,
  BlackjackTableStatus,
  BlackjackTopUpResult,
} from './blackjack.ts';
import {
  betterBlackjackBestHand,
  isBlackjackWinOutcome,
  nextDealerSeatNumber,
  nextFreeSeatNumber,
  type BlackjackHandDetail,
  type BlackjackHandHistoryEntry,
  type BlackjackHandHistoryPage,
  type BlackjackHandSummary,
  type BlackjackPlayerStats,
  type BlackjackSeatRecord,
  type BlackjackTableCreateInput,
  type BlackjackTableStore,
  type UserBlackjackPointsRecord,
} from './blackjack.ts';
import { handValue, type BlackjackSettleOutcome } from './blackjack-engine.ts';
import type {
  CheckInResult,
  RegisterResult,
  RegistrationRecord,
  RegistrationStatus,
  RegistrationStore,
} from './registrations.ts';
import type {
  TournamentResultRecord,
  TournamentResultStore,
  TournamentStanding,
  UserPointsRecord,
} from './results.ts';
import type {
  MergeTablePlan,
  SeatChipUpdate,
  TableMergeResult,
  TableRecord,
  TableSeatRecord,
  TableStatus,
  TableStore,
} from './tables.ts';
import { pickDealerSeatNumber } from './tables.ts';
import type {
  BlindClockPatch,
  TournamentCreateInput,
  TournamentPatch,
  TournamentRecord,
  TournamentStatus,
  TournamentStore,
} from './tournaments.ts';
import type { ProfilePatch, UserRecord, UserRole, UserStatus, UserStore, WalletStore } from './users.ts';
import { normalizeEmail } from './auth.ts';

/**
 * AUTH-01 — Prisma-backed `UserStore` (production wiring).
 * The client is created lazily so importing this module never opens a DB
 * connection; queries fail loudly when DATABASE_URL is missing/invalid.
 */

let client: PrismaClient | null = null;

export function getPrismaClient(): PrismaClient {
  if (!client) client = new PrismaClient();
  return client;
}

export class PrismaUserStore implements UserStore, WalletStore {
  private db: PrismaClient;

  constructor(db: PrismaClient = getPrismaClient()) {
    this.db = db;
  }

  async findByEmail(email: string): Promise<UserRecord | null> {
    const row = await this.db.user.findUnique({ where: { email: normalizeEmail(email) } });
    return row ? toRecord(row) : null;
  }

  async findById(id: string): Promise<UserRecord | null> {
    const row = await this.db.user.findUnique({ where: { id } });
    return row ? toRecord(row) : null;
  }

  async create(input: { email: string; fullName: string; role?: UserRole }): Promise<UserRecord> {
    const row = await this.db.user.create({
      data: {
        email: normalizeEmail(input.email),
        fullName: input.fullName,
        ...(input.role ? { role: input.role } : {}),
      },
    });
    return toRecord(row);
  }

  async updateProfile(id: string, patch: ProfilePatch): Promise<UserRecord | null> {
    try {
      const row = await this.db.user.update({
        where: { id },
        data: {
          ...(patch.fullName !== undefined && patch.fullName !== null
            ? { fullName: patch.fullName }
            : {}),
          ...(patch.nickname !== undefined ? { nickname: patch.nickname } : {}),
          ...(patch.avatarUrl !== undefined ? { avatarUrl: patch.avatarUrl } : {}),
          ...(patch.department !== undefined ? { department: patch.department } : {}),
        },
      });
      return toRecord(row);
    } catch {
      return null;
    }
  }

  async updateStatus(id: string, status: UserStatus): Promise<UserRecord | null> {
    try {
      const row = await this.db.user.update({ where: { id }, data: { status } });
      return toRecord(row);
    } catch {
      return null;
    }
  }

  async listAll(): Promise<UserRecord[]> {
    const rows = await this.db.user.findMany({ orderBy: { createdAt: 'asc' } });
    return rows.map(toRecord);
  }

  /**
   * XB-03 — the shared chip wallet. A deduction is one atomic
   * `updateMany` guarded by `chipBalance >= -delta`, so two concurrent
   * buy-ins can never overdraw the wallet (the DB CHECK on
   * `User.chipBalance` is the backstop); a credit cannot fail for an
   * existing user. `count === 0` means missing user or insufficient
   * funds — both map to null.
   */
  async walletBalance(userId: string): Promise<number | null> {
    const row = await this.db.user.findUnique({ where: { id: userId } });
    return row ? Number(row.chipBalance) : null;
  }

  async adjustWallet(userId: string, delta: number): Promise<number | null> {
    if (delta === 0) return this.walletBalance(userId);
    const updated = await this.db.user.updateMany({
      where:
        delta < 0
          ? { id: userId, chipBalance: { gte: BigInt(-delta) } }
          : { id: userId },
      data:
        delta < 0
          ? { chipBalance: { decrement: BigInt(-delta) } }
          : { chipBalance: { increment: BigInt(delta) } },
    });
    if (updated.count === 0) return null;
    return this.walletBalance(userId);
  }
}

/**
 * AUTH-03 — Prisma-backed `AuditLogStore` (production wiring).
 * `detail` is stored as JSON; Prisma returns it as `unknown`, so it is
 * narrowed back to a plain object on read.
 */
export class PrismaAuditLogStore implements AuditLogStore {
  private db: PrismaClient;

  constructor(db: PrismaClient = getPrismaClient()) {
    this.db = db;
  }

  async write(input: AuditLogInput): Promise<AuditLogEntry> {
    const row = await this.db.auditLog.create({
      data: {
        actorId: input.actorId,
        action: input.action,
        entity: input.entity,
        entityId: input.entityId ?? null,
        // JSON round-trip: guarantees the detail is JSON-serializable
        // and yields `any`, which satisfies Prisma's Json input type
        // under both the generated client and the postinstall stub
        // client (`npm ci` alone leaves the stub in place).
        detail:
          input.detail == null
            ? undefined
            : JSON.parse(JSON.stringify(input.detail)),
      },
    });
    return toAuditEntry(row);
  }

  async list(limit = 100, offset = 0): Promise<AuditLogEntry[]> {
    const rows = await this.db.auditLog.findMany({
      orderBy: { createdAt: 'desc' },
      take: limit,
      skip: offset,
    });
    return rows.map(toAuditEntry);
  }

  async listByEntity(entity: string, entityId: string, limit = 100): Promise<AuditLogEntry[]> {
    const rows = await this.db.auditLog.findMany({
      where: { entity, entityId },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    return rows.map(toAuditEntry);
  }

  async count(): Promise<number> {
    return this.db.auditLog.count();
  }
}

/**
 * TRN-01 — Prisma-backed `TournamentStore` (production wiring).
 * The `Tournament` table already exists from DB-01, so no migration is
 * needed for this task; `status` starts at the Prisma default DRAFT.
 */
export class PrismaTournamentStore implements TournamentStore {
  private db: PrismaClient;

  constructor(db: PrismaClient = getPrismaClient()) {
    this.db = db;
  }

  async create(input: TournamentCreateInput): Promise<TournamentRecord> {
    const row = await this.db.tournament.create({
      data: {
        name: input.name,
        description: input.description,
        maxPlayers: input.maxPlayers,
        startingChips: input.startingChips,
        smallBlind: input.smallBlind,
        bigBlind: input.bigBlind,
        blindInterval: input.blindInterval,
        startsAt: input.startsAt,
        createdById: input.createdById,
      },
    });
    return toTournamentRecord(row);
  }

  async findById(id: string): Promise<TournamentRecord | null> {
    const row = await this.db.tournament.findUnique({ where: { id } });
    return row ? toTournamentRecord(row) : null;
  }

  async listAll(): Promise<TournamentRecord[]> {
    const rows = await this.db.tournament.findMany({ orderBy: { createdAt: 'asc' } });
    return rows.map(toTournamentRecord);
  }

  async update(id: string, patch: TournamentPatch): Promise<TournamentRecord | null> {
    try {
      const row = await this.db.tournament.update({
        where: { id },
        data: {
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.description !== undefined ? { description: patch.description } : {}),
          ...(patch.maxPlayers !== undefined ? { maxPlayers: patch.maxPlayers } : {}),
          ...(patch.startingChips !== undefined ? { startingChips: patch.startingChips } : {}),
          ...(patch.smallBlind !== undefined ? { smallBlind: patch.smallBlind } : {}),
          ...(patch.bigBlind !== undefined ? { bigBlind: patch.bigBlind } : {}),
          ...(patch.blindInterval !== undefined ? { blindInterval: patch.blindInterval } : {}),
          ...(patch.startsAt !== undefined ? { startsAt: patch.startsAt } : {}),
        },
      });
      return toTournamentRecord(row);
    } catch {
      return null;
    }
  }

  async updateStatus(id: string, status: TournamentStatus): Promise<TournamentRecord | null> {
    try {
      const row = await this.db.tournament.update({ where: { id }, data: { status } });
      return toTournamentRecord(row);
    } catch {
      return null;
    }
  }

  async updateBlindClock(id: string, patch: BlindClockPatch): Promise<TournamentRecord | null> {
    try {
      const row = await this.db.tournament.update({
        where: { id },
        data: {
          ...(patch.blindClockStartedAt !== undefined
            ? { blindClockStartedAt: patch.blindClockStartedAt }
            : {}),
          ...(patch.pausedAt !== undefined ? { pausedAt: patch.pausedAt } : {}),
          ...(patch.pausedDurationMs !== undefined
            ? { pausedDurationMs: patch.pausedDurationMs }
            : {}),
        },
      });
      return toTournamentRecord(row);
    } catch {
      return null;
    }
  }
}

/**
 * TRN-02 — Prisma-backed `RegistrationStore` (production wiring).
 * `register` runs inside a transaction: the capacity count and the
 * create/reactivate happen together, and the `@@unique([tournamentId,
 * userId])` constraint is the backstop — a P2002 maps to
 * `already_registered` instead of surfacing as a 500.
 */
export class PrismaRegistrationStore implements RegistrationStore {
  private db: PrismaClient;

  constructor(db: PrismaClient = getPrismaClient()) {
    this.db = db;
  }

  async register(
    tournamentId: string,
    userId: string,
    maxPlayers: number,
  ): Promise<RegisterResult> {
    try {
      // `tx` is annotated explicitly: under the postinstall stub client
      // (`npm ci` without `prisma generate`) the callback has no
      // contextual type and tsc reports TS7006 (implicit any).
      const registration = await this.db.$transaction(async (tx: Prisma.TransactionClient) => {
        const existing = await tx.tournamentRegistration.findUnique({
          where: { tournamentId_userId: { tournamentId, userId } },
        });
        if (existing && existing.status !== 'CANCELLED') {
          return null;
        }
        const active = await tx.tournamentRegistration.count({
          where: { tournamentId, status: { not: 'CANCELLED' } },
        });
        if (active >= maxPlayers) {
          return undefined;
        }
        if (existing) {
          return tx.tournamentRegistration.update({
            where: { id: existing.id },
            data: { status: 'REGISTERED', registeredAt: new Date() },
          });
        }
        return tx.tournamentRegistration.create({
          data: { tournamentId, userId, status: 'REGISTERED' },
        });
      });
      if (registration === null) return { ok: false, reason: 'already_registered' };
      if (registration === undefined) return { ok: false, reason: 'tournament_full' };
      return { ok: true, registration: toRegistrationRecord(registration) };
    } catch (err) {
      // Unique-constraint race: another request registered the same user
      // between the check and the create.
      if (
        typeof err === 'object' &&
        err !== null &&
        'code' in err &&
        (err as { code: unknown }).code === 'P2002'
      ) {
        return { ok: false, reason: 'already_registered' };
      }
      throw err;
    }
  }

  async checkIn(tournamentId: string, userId: string): Promise<CheckInResult> {
    const active = await this.findActive(tournamentId, userId);
    if (!active) return { ok: false, reason: 'not_registered' };
    if (active.status === 'CHECKED_IN') return { ok: false, reason: 'already_checked_in' };
    const row = await this.db.tournamentRegistration.update({
      where: { id: active.id },
      data: { status: 'CHECKED_IN' },
    });
    return { ok: true, registration: toRegistrationRecord(row) };
  }

  async findActive(tournamentId: string, userId: string): Promise<RegistrationRecord | null> {
    const row = await this.db.tournamentRegistration.findUnique({
      where: { tournamentId_userId: { tournamentId, userId } },
    });
    if (!row || row.status === 'CANCELLED') return null;
    return toRegistrationRecord(row);
  }

  async cancel(tournamentId: string, userId: string): Promise<RegistrationRecord | null> {
    const active = await this.findActive(tournamentId, userId);
    if (!active) return null;
    const row = await this.db.tournamentRegistration.update({
      where: { id: active.id },
      data: { status: 'CANCELLED' },
    });
    return toRegistrationRecord(row);
  }

  async listActive(tournamentId: string): Promise<RegistrationRecord[]> {
    const rows = await this.db.tournamentRegistration.findMany({
      where: { tournamentId, status: { not: 'CANCELLED' } },
      orderBy: { registeredAt: 'asc' },
    });
    return rows.map(toRegistrationRecord);
  }

  async countActive(tournamentId: string): Promise<number> {
    return this.db.tournamentRegistration.count({
      where: { tournamentId, status: { not: 'CANCELLED' } },
    });
  }
}

/**
 * TRN-04 — Prisma-backed `TableStore` (production wiring).
 * `createTables` runs inside one transaction: the existing-tables check
 * and all table + seat inserts happen together, and the
 * `@@unique([tournamentId, tableNumber])` constraint is the backstop —
 * a P2002 (a concurrent start racing us) adopts the tables that now
 * exist instead of surfacing as a 500.
 * `chipBalance` is a BigInt column; it is converted to a plain number
 * on read (starting chips are bounded to 1,000,000 by TRN-01).
 */
export class PrismaTableStore implements TableStore {
  private db: PrismaClient;

  constructor(db: PrismaClient = getPrismaClient()) {
    this.db = db;
  }

  async createTables(
    tournamentId: string,
    groups: readonly (readonly string[])[],
    startingChips: number,
  ): Promise<TableRecord[]> {
    try {
      const created = await this.db.$transaction(async (tx: Prisma.TransactionClient) => {
        const existing = await tx.pokerTable.findMany({
          where: { tournamentId },
          include: { seats: { orderBy: { seatNumber: 'asc' } } },
          orderBy: { tableNumber: 'asc' },
        });
        if (existing.length > 0) return existing.map(toTableRecord);
        const tables: TableRecord[] = [];
        for (let index = 0; index < groups.length; index++) {
          const group = groups[index]!;
          const row = await tx.pokerTable.create({
            data: {
              tournamentId,
              tableNumber: index + 1,
              status: 'WAITING',
              dealerSeatNumber: group.length > 0 ? pickDealerSeatNumber(group.length) : null,
              seats: {
                create: group.map((userId, seatIndex) => ({
                  userId,
                  seatNumber: seatIndex + 1,
                  chipBalance: startingChips,
                  isActive: true,
                })),
              },
            },
            include: { seats: { orderBy: { seatNumber: 'asc' } } },
          });
          tables.push(toTableRecord(row));
        }
        return tables;
      });
      return created;
    } catch (err) {
      // Unique-constraint race: another start created this tournament's
      // tables between our check and our insert. Adopt the tables that
      // now exist (same idempotent behaviour as the pre-check above)
      // instead of surfacing a 500.
      if (
        typeof err === 'object' &&
        err !== null &&
        'code' in err &&
        (err as { code: unknown }).code === 'P2002'
      ) {
        return this.listByTournament(tournamentId);
      }
      throw err;
    }
  }

  async listByTournament(tournamentId: string): Promise<TableRecord[]> {
    const rows = await this.db.pokerTable.findMany({
      where: { tournamentId },
      include: { seats: { orderBy: { seatNumber: 'asc' } } },
      orderBy: { tableNumber: 'asc' },
    });
    return rows.map(toTableRecord);
  }

  async findById(id: string): Promise<TableRecord | null> {
    const row = await this.db.pokerTable.findUnique({
      where: { id },
      include: { seats: { orderBy: { seatNumber: 'asc' } } },
    });
    return row ? toTableRecord(row) : null;
  }

  async updateSeats(tableId: string, updates: readonly SeatChipUpdate[]): Promise<TableRecord | null> {
    const table = await this.db.$transaction(async (tx: Prisma.TransactionClient) => {
      const existing = await tx.pokerTable.findUnique({
        where: { id: tableId },
        include: { seats: { orderBy: { seatNumber: 'asc' } } },
      });
      if (!existing) return null;
      for (const update of updates) {
        await tx.tableSeat.updateMany({
          where: { tableId, userId: update.userId },
          data: { chipBalance: BigInt(update.chipBalance), isActive: update.isActive },
        });
      }
      return tx.pokerTable.findUnique({
        where: { id: tableId },
        include: { seats: { orderBy: { seatNumber: 'asc' } } },
      });
    });
    return table ? toTableRecord(table) : null;
  }

  async applyMerge(
    tournamentId: string,
    surviving: readonly MergeTablePlan[],
    closedTableIds: readonly string[],
  ): Promise<TableMergeResult | null> {
    return this.db.$transaction(async (tx: Prisma.TransactionClient) => {
      const rows = await tx.pokerTable.findMany({
        where: { tournamentId },
        include: { seats: { orderBy: { seatNumber: 'asc' } } },
        orderBy: { tableNumber: 'asc' },
      });
      const byId = new Map(rows.map((row) => [row.id, row]));
      for (const plan of surviving) {
        if (!byId.get(plan.tableId)) return null;
      }
      for (const id of closedTableIds) {
        if (!byId.get(id)) return null;
      }
      const planUserIds = [...new Set(surviving.flatMap((plan) => plan.seats.map((seat) => seat.userId)))];
      // 1. Move the kept seats at surviving tables (eliminated players,
      //    not in any plan) out of the way first: their seat numbers
      //    would otherwise collide with the recreated 1..N plan seats
      //    under @@unique([tableId, seatNumber]).
      for (const plan of surviving) {
        const table = byId.get(plan.tableId)!;
        for (const seat of table.seats) {
          if (plan.seats.some((planned) => planned.userId === seat.userId)) continue;
          await tx.tableSeat.update({
            where: { id: seat.id },
            data: { seatNumber: 10000 + seat.seatNumber },
          });
        }
      }
      // 2. Delete every plan user's seat anywhere in the tournament,
      //    then recreate them at their surviving table in plan order.
      await tx.tableSeat.deleteMany({
        where: { table: { tournamentId }, userId: { in: planUserIds } },
      });
      for (const plan of surviving) {
        await tx.tableSeat.createMany({
          data: plan.seats.map((seat, index) => ({
            tableId: plan.tableId,
            userId: seat.userId,
            seatNumber: index + 1,
            chipBalance: BigInt(seat.chipBalance),
            isActive: true,
          })),
        });
      }
      // 3. Renumber the kept seats after the plan seats, in previous
      //    seat order, and store the plan's fresh dealer seat.
      for (const plan of surviving) {
        const table = byId.get(plan.tableId)!;
        const kept = table.seats.filter(
          (seat) => !plan.seats.some((planned) => planned.userId === seat.userId),
        );
        for (let index = 0; index < kept.length; index++) {
          await tx.tableSeat.update({
            where: { id: kept[index]!.id },
            data: { seatNumber: plan.seats.length + index + 1 },
          });
        }
        await tx.pokerTable.update({
          where: { id: plan.tableId },
          data: { dealerSeatNumber: plan.dealerSeatNumber },
        });
      }
      // 4. Close the dissolved tables. Their kept seats (eliminated
      //    players) stay put — the final standings need them.
      for (const id of closedTableIds) {
        await tx.pokerTable.update({ where: { id }, data: { status: 'CLOSED' } });
      }
      const updated = await tx.pokerTable.findMany({
        where: { id: { in: surviving.map((plan) => plan.tableId) } },
        include: { seats: { orderBy: { seatNumber: 'asc' } } },
        orderBy: { tableNumber: 'asc' },
      });
      return { tables: updated.map(toTableRecord), closedTableIds: [...closedTableIds] };
    });
  }
}

/**
 * XB-03 — Prisma-backed `BlackjackTableStore` (production wiring).
 * Every money move (join / leave / top-up / bet) runs inside one
 * transaction: the wallet update and the seat/hand writes land together,
 * and the `@@unique([tableId, userId])` / `@@unique([handId, userId])`
 * constraints are the backstops — a P2002 (a concurrent join/bet racing
 * us) maps to `already_seated` / `already_bet` instead of surfacing as
 * a 500, and the `User.chipBalance >= 0` CHECK backstops a wallet race.
 * `chipBalance` is a BigInt column; it is converted to a plain number
 * on read (bets are bounded to 1,000,000 by XB-03).
 */
export class PrismaBlackjackTableStore implements BlackjackTableStore {
  private db: PrismaClient;

  constructor(db: PrismaClient = getPrismaClient()) {
    this.db = db;
  }

  async createTable(
    input: BlackjackTableCreateInput & { createdById: string },
  ): Promise<BlackjackTableRecord> {
    const row = await this.db.blackjackTable.create({
      data: {
        name: input.name,
        minBet: input.minBet,
        maxBet: input.maxBet,
        maxPlayers: input.maxPlayers,
        createdById: input.createdById,
      },
      include: { seats: { orderBy: { seatNumber: 'asc' } } },
    });
    return toBlackjackTableRecord(row);
  }

  async listTables(): Promise<BlackjackTableRecord[]> {
    const rows = await this.db.blackjackTable.findMany({
      where: { status: { not: 'CLOSED' } },
      include: { seats: { orderBy: { seatNumber: 'asc' } } },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map(toBlackjackTableRecord);
  }

  async listAllTables(): Promise<BlackjackTableRecord[]> {
    const rows = await this.db.blackjackTable.findMany({
      include: { seats: { orderBy: { seatNumber: 'asc' } } },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map(toBlackjackTableRecord);
  }

  async findById(id: string): Promise<BlackjackTableRecord | null> {
    const row = await this.db.blackjackTable.findUnique({
      where: { id },
      include: { seats: { orderBy: { seatNumber: 'asc' } } },
    });
    return row ? toBlackjackTableRecord(row) : null;
  }

  async join(tableId: string, userId: string, buyIn: number): Promise<BlackjackJoinResult> {
    try {
      return await this.db.$transaction(async (tx: Prisma.TransactionClient) => {
        const table = await tx.blackjackTable.findUnique({
          where: { id: tableId },
          include: { seats: { orderBy: { seatNumber: 'asc' } } },
        });
        if (!table) return { ok: false, reason: 'table_not_found' } as const;
        if (table.status === 'CLOSED') return { ok: false, reason: 'table_closed' } as const;
        const seats = table.seats.map(toBlackjackSeatRecord);
        if (seats.some((s) => s.userId === userId && s.isActive)) {
          return { ok: false, reason: 'already_seated' } as const;
        }
        if (buyIn < table.minBet) return { ok: false, reason: 'buy_in_too_small' } as const;
        const seatNumber = nextFreeSeatNumber(seats, table.maxPlayers);
        if (seatNumber === null) return { ok: false, reason: 'table_full' } as const;
        const user = await tx.user.findUnique({ where: { id: userId } });
        if (!user || user.chipBalance < BigInt(buyIn)) {
          return { ok: false, reason: 'insufficient_wallet' } as const;
        }
        await tx.user.update({
          where: { id: userId },
          data: { chipBalance: { decrement: BigInt(buyIn) } },
        });
        const seatRow = await tx.blackjackSeat.create({
          data: {
            tableId,
            userId,
            seatNumber,
            chipBalance: BigInt(buyIn),
            isActive: true,
          },
        });
        const updated = await tx.blackjackTable.findUnique({
          where: { id: tableId },
          include: { seats: { orderBy: { seatNumber: 'asc' } } },
        });
        const wallet = await tx.user.findUnique({ where: { id: userId } });
        return {
          ok: true,
          table: toBlackjackTableRecord(updated!),
          seat: toBlackjackSeatRecord(seatRow),
          walletBalance: Number(wallet!.chipBalance),
        } as const;
      });
    } catch (err) {
      // Unique-constraint race: another join seated this user (or took
      // the free seat number) between our check and our insert. Re-read
      // to tell the two apart instead of surfacing a 500.
      if (isUniqueViolation(err)) {
        const table = await this.findById(tableId);
        if (table?.seats.some((s) => s.userId === userId && s.isActive)) {
          return { ok: false, reason: 'already_seated' };
        }
        return { ok: false, reason: 'table_full' };
      }
      // CHECK race: another join drained the wallet between our read and
      // our decrement. The buy-in is refused, not half-applied.
      if (isWalletCheckViolation(err)) return { ok: false, reason: 'insufficient_wallet' };
      throw err;
    }
  }

  async leave(tableId: string, userId: string): Promise<BlackjackLeaveResult> {
    const result = await this.db.$transaction(async (tx: Prisma.TransactionClient) => {
      const table = await tx.blackjackTable.findUnique({
        where: { id: tableId },
        include: { seats: { orderBy: { seatNumber: 'asc' } } },
      });
      if (!table) return { ok: false, reason: 'table_not_found' } as const;
      const seatRow = table.seats.find((s) => s.userId === userId && s.isActive);
      if (!seatRow) return { ok: false, reason: 'not_seated' } as const;
      if (table.currentHandId) {
        const hand = await tx.blackjackHand.findUnique({ where: { id: table.currentHandId } });
        if (hand && ['BETTING', 'PLAYING', 'DEALER_PLAY'].includes(hand.status)) {
          if (hand.dealerUserId === userId) {
            return { ok: false, reason: 'dealer_of_active_hand' } as const;
          }
          const player = await tx.blackjackHandPlayer.findUnique({
            where: { handId_userId: { handId: hand.id, userId } },
          });
          if (player) return { ok: false, reason: 'has_active_bet' } as const;
        }
      }
      const refundedChips = Number(seatRow.chipBalance);
      await tx.user.update({
        where: { id: userId },
        data: { chipBalance: { increment: seatRow.chipBalance } },
      });
      await tx.blackjackSeat.delete({ where: { id: seatRow.id } });
      const updated = await tx.blackjackTable.findUnique({
        where: { id: tableId },
        include: { seats: { orderBy: { seatNumber: 'asc' } } },
      });
      const wallet = await tx.user.findUnique({ where: { id: userId } });
      return {
        ok: true,
        table: toBlackjackTableRecord(updated!),
        refundedChips,
        walletBalance: Number(wallet!.chipBalance),
      } as const;
    });
    return result;
  }

  async kick(tableId: string, userId: string): Promise<BlackjackKickResult> {
    // XB-08 — a kick is a leave performed by an admin on another
    // user's seat: same refund, same mid-hand refusals. The caller
    // check (admin-only) lives in the REST route, not the store.
    return this.leave(tableId, userId);
  }

  async closeTable(tableId: string): Promise<BlackjackCloseTableResult> {
    return this.db.$transaction(async (tx: Prisma.TransactionClient) => {
      const table = await tx.blackjackTable.findUnique({
        where: { id: tableId },
        include: { seats: { orderBy: { seatNumber: 'asc' } } },
      });
      if (!table) return { ok: false, reason: 'table_not_found' } as const;
      if (table.status === 'CLOSED') return { ok: false, reason: 'table_closed' } as const;
      // Cancel the open hand first: every bet goes back to its seat.
      // The players read as a push (bet back, no win/loss), and the
      // hand never reaches history/stats — those only read SETTLED.
      let cancelledHandId: string | null = null;
      if (table.currentHandId) {
        const hand = await tx.blackjackHand.findUnique({
          where: { id: table.currentHandId },
          include: { players: true },
        });
        if (hand && ['BETTING', 'PLAYING', 'DEALER_PLAY'].includes(hand.status)) {
          for (const player of hand.players) {
            const seat = table.seats.find(
              (entry) => entry.userId === player.userId && entry.isActive,
            );
            if (seat && player.bet > 0n) {
              await tx.blackjackSeat.update({
                where: { id: seat.id },
                data: { chipBalance: { increment: player.bet } },
              });
            }
            await tx.blackjackHandPlayer.update({
              where: { id: player.id },
              data: { status: 'DONE', result: 'push', payout: player.bet },
            });
          }
          await tx.blackjackHand.update({
            where: { id: hand.id },
            data: { status: 'CANCELLED', completedAt: new Date() },
          });
          cancelledHandId = hand.id;
        }
      }
      // Then refund every seat to its owner's wallet and remove it.
      const refundedSeats: Array<{ userId: string; refundedChips: number }> = [];
      const seats = await tx.blackjackSeat.findMany({
        where: { tableId, isActive: true },
      });
      for (const seat of seats) {
        const refundedChips = Number(seat.chipBalance);
        await tx.user.update({
          where: { id: seat.userId },
          data: { chipBalance: { increment: seat.chipBalance } },
        });
        await tx.blackjackSeat.delete({ where: { id: seat.id } });
        refundedSeats.push({ userId: seat.userId, refundedChips });
      }
      const updated = await tx.blackjackTable.update({
        where: { id: tableId },
        data: { status: 'CLOSED', currentHandId: null },
        include: { seats: { orderBy: { seatNumber: 'asc' } } },
      });
      return {
        ok: true,
        table: toBlackjackTableRecord(updated),
        cancelledHandId,
        refundedSeats,
      } as const;
    });
  }

  async topUp(tableId: string, userId: string, amount: number): Promise<BlackjackTopUpResult> {
    try {
      return await this.db.$transaction(async (tx: Prisma.TransactionClient) => {
        const table = await tx.blackjackTable.findUnique({
          where: { id: tableId },
          include: { seats: { orderBy: { seatNumber: 'asc' } } },
        });
        if (!table) return { ok: false, reason: 'table_not_found' } as const;
        if (table.status === 'CLOSED') return { ok: false, reason: 'table_closed' } as const;
        const seatRow = table.seats.find((s) => s.userId === userId && s.isActive);
        if (!seatRow) return { ok: false, reason: 'not_seated' } as const;
        const user = await tx.user.findUnique({ where: { id: userId } });
        if (!user || user.chipBalance < BigInt(amount)) {
          return { ok: false, reason: 'insufficient_wallet' } as const;
        }
        await tx.user.update({
          where: { id: userId },
          data: { chipBalance: { decrement: BigInt(amount) } },
        });
        const updatedSeat = await tx.blackjackSeat.update({
          where: { id: seatRow.id },
          data: { chipBalance: { increment: BigInt(amount) } },
        });
        const updated = await tx.blackjackTable.findUnique({
          where: { id: tableId },
          include: { seats: { orderBy: { seatNumber: 'asc' } } },
        });
        const wallet = await tx.user.findUnique({ where: { id: userId } });
        return {
          ok: true,
          table: toBlackjackTableRecord(updated!),
          seat: toBlackjackSeatRecord(updatedSeat),
          walletBalance: Number(wallet!.chipBalance),
        } as const;
      });
    } catch (err) {
      if (isWalletCheckViolation(err)) return { ok: false, reason: 'insufficient_wallet' };
      throw err;
    }
  }

  async bet(tableId: string, userId: string, amount: number): Promise<BlackjackBetResult> {
    try {
      return await this.db.$transaction(async (tx: Prisma.TransactionClient) => {
        const table = await tx.blackjackTable.findUnique({
          where: { id: tableId },
          include: { seats: { orderBy: { seatNumber: 'asc' } } },
        });
        if (!table) return { ok: false, reason: 'table_not_found' } as const;
        if (table.status === 'CLOSED') return { ok: false, reason: 'table_closed' } as const;
        const seats = table.seats.map(toBlackjackSeatRecord);
        const seatRow = table.seats.find((s) => s.userId === userId && s.isActive);
        if (!seatRow) return { ok: false, reason: 'not_seated' } as const;
        if (amount < table.minBet || amount > table.maxBet) {
          return { ok: false, reason: 'bet_out_of_range' } as const;
        }
        let hand = table.currentHandId
          ? await tx.blackjackHand.findUnique({ where: { id: table.currentHandId } })
          : null;
        if (hand && (hand.status === 'SETTLED' || hand.status === 'CANCELLED')) {
          hand = null;
        }
        if (hand && hand.status !== 'BETTING') {
          return { ok: false, reason: 'betting_closed' } as const;
        }
        if (hand) {
          if (hand.dealerUserId === userId) {
            return { ok: false, reason: 'dealer_cannot_bet' } as const;
          }
          const existing = await tx.blackjackHandPlayer.findUnique({
            where: { handId_userId: { handId: hand.id, userId } },
          });
          if (existing) {
            if (Number(existing.bet) === amount) {
              return {
                ok: true,
                table: toBlackjackTableRecord(table),
                hand: toBlackjackHandSummary(hand),
                bet: {
                  handId: hand.id,
                  handNumber: hand.handNumber,
                  dealerUserId: hand.dealerUserId,
                  userId,
                  bet: Number(existing.bet),
                  seatChipBalance: Number(seatRow.chipBalance),
                },
                replayed: true,
              } as const;
            }
            return { ok: false, reason: 'already_bet' } as const;
          }
        }
        if (seatRow.chipBalance < BigInt(amount)) {
          return { ok: false, reason: 'insufficient_seat_chips' } as const;
        }
        if (!hand) {
          const dealerSeatNumber = nextDealerSeatNumber(
            seats,
            table.currentDealerSeatNumber,
            table.maxBet,
            [userId],
          );
          if (dealerSeatNumber === null) {
            return { ok: false, reason: 'no_eligible_dealer' } as const;
          }
          const dealerSeat = seats.find((s) => s.seatNumber === dealerSeatNumber)!;
          const lastHand = await tx.blackjackHand.findFirst({
            where: { tableId },
            orderBy: { handNumber: 'desc' },
            select: { handNumber: true },
          });
          hand = await tx.blackjackHand.create({
            data: {
              tableId,
              handNumber: (lastHand?.handNumber ?? 0) + 1,
              dealerUserId: dealerSeat.userId,
              dealerCards: [],
              status: 'BETTING',
              startedAt: new Date(),
            },
          });
          await tx.blackjackTable.update({
            where: { id: tableId },
            data: {
              currentHandId: hand.id,
              currentDealerSeatNumber: dealerSeatNumber,
              status: 'PLAYING',
            },
          });
        }
        const lastAction = await tx.blackjackAction.findFirst({
          where: { handId: hand.id },
          orderBy: { sequence: 'desc' },
          select: { sequence: true },
        });
        await tx.blackjackHandPlayer.create({
          data: {
            handId: hand.id,
            userId,
            cards: [],
            bet: BigInt(amount),
            status: 'BETTING',
          },
        });
        await tx.blackjackAction.create({
          data: {
            handId: hand.id,
            userId,
            actionType: 'BET',
            amount: BigInt(amount),
            sequence: (lastAction?.sequence ?? 0) + 1,
          },
        });
        const updatedSeat = await tx.blackjackSeat.update({
          where: { id: seatRow.id },
          data: { chipBalance: { decrement: BigInt(amount) } },
        });
        const updated = await tx.blackjackTable.findUnique({
          where: { id: tableId },
          include: { seats: { orderBy: { seatNumber: 'asc' } } },
        });
        return {
          ok: true,
          table: toBlackjackTableRecord(updated!),
          hand: toBlackjackHandSummary(hand),
          bet: {
            handId: hand.id,
            handNumber: hand.handNumber,
            dealerUserId: hand.dealerUserId,
            userId,
            bet: amount,
            seatChipBalance: Number(updatedSeat.chipBalance),
          },
          replayed: false,
        } as const;
      });
    } catch (err) {
      // Unique-constraint race: another bet for this user in this hand
      // landed between our check and our insert.
      if (isUniqueViolation(err)) return { ok: false, reason: 'already_bet' };
      throw err;
    }
  }

  async openHand(tableId: string): Promise<BlackjackOpenHand | null> {
    const table = await this.db.blackjackTable.findUnique({
      where: { id: tableId },
      include: { seats: { orderBy: { seatNumber: 'asc' } } },
    });
    if (!table || !table.currentHandId) return null;
    const hand = await this.db.blackjackHand.findUnique({
      where: { id: table.currentHandId },
    });
    if (!hand || hand.status !== 'BETTING') return null;
    const players = await this.db.blackjackHandPlayer.findMany({
      where: { handId: hand.id },
      orderBy: { userId: 'asc' },
    });
    const seats = table.seats.map(toBlackjackSeatRecord);
    return {
      hand: toBlackjackHandSummary(hand),
      bets: players.map((player) => ({
        handId: hand.id,
        handNumber: hand.handNumber,
        dealerUserId: hand.dealerUserId,
        userId: player.userId,
        bet: Number(player.bet),
        seatChipBalance:
          seats.find((seat) => seat.userId === player.userId)?.chipBalance ?? 0,
      })),
    };
  }

  async deal(
    tableId: string,
    handId: string,
    input: BlackjackDealInput,
  ): Promise<BlackjackDealResult> {
    return this.db.$transaction(async (tx: Prisma.TransactionClient) => {
      const hand = await tx.blackjackHand.findUnique({ where: { id: handId } });
      if (!hand || hand.tableId !== tableId) return { ok: false, reason: 'hand_not_found' } as const;
      if (hand.status !== 'BETTING') return { ok: false, reason: 'hand_not_betting' } as const;
      const lastAction = await tx.blackjackAction.findFirst({
        where: { handId },
        orderBy: { sequence: 'desc' },
        select: { sequence: true },
      });
      const sequence = lastAction?.sequence ?? 0;
      await tx.blackjackHand.update({
        where: { id: handId },
        data: { dealerCards: cardsToJson(input.dealerCards), status: 'PLAYING' },
      });
      for (const player of input.players) {
        await tx.blackjackHandPlayer.update({
          where: { handId_userId: { handId, userId: player.userId } },
          data: { cards: cardsToJson(player.cards), status: player.status },
        });
      }
      await tx.blackjackAction.create({
        data: {
          handId,
          userId: hand.dealerUserId,
          actionType: 'DEAL',
          amount: BigInt(0),
          sequence: sequence + 1,
        },
      });
      return { ok: true, hand: toBlackjackHandSummary({ ...hand, status: 'PLAYING' }) } as const;
    });
  }

  async recordAction(
    tableId: string,
    handId: string,
    userId: string,
    actionType: 'HIT' | 'STAND',
    amount = 0,
  ): Promise<boolean> {
    try {
      await this.db.$transaction(async (tx: Prisma.TransactionClient) => {
        const hand = await tx.blackjackHand.findUnique({ where: { id: handId } });
        if (!hand || hand.tableId !== tableId) throw new Error('hand_not_found');
        const lastAction = await tx.blackjackAction.findFirst({
          where: { handId },
          orderBy: { sequence: 'desc' },
          select: { sequence: true },
        });
        await tx.blackjackAction.create({
          data: {
            handId,
            userId,
            actionType,
            amount: BigInt(amount),
            sequence: (lastAction?.sequence ?? 0) + 1,
          },
        });
      });
      return true;
    } catch {
      return false;
    }
  }

  async settle(
    tableId: string,
    handId: string,
    input: BlackjackSettleInput,
  ): Promise<BlackjackSettleResult> {
    return this.db.$transaction(async (tx: Prisma.TransactionClient) => {
      const table = await tx.blackjackTable.findUnique({
        where: { id: tableId },
        include: { seats: { orderBy: { seatNumber: 'asc' } } },
      });
      if (!table) return { ok: false, reason: 'hand_not_found' } as const;
      const hand = await tx.blackjackHand.findUnique({ where: { id: handId } });
      if (!hand || hand.tableId !== tableId) {
        return { ok: false, reason: 'hand_not_found' } as const;
      }
      // Idempotent (XB-06): a second settle moves no chips.
      if (hand.status === 'SETTLED') {
        return { ok: true, table: toBlackjackTableRecord(table), alreadySettled: true } as const;
      }
      if (hand.status !== 'PLAYING' && hand.status !== 'DEALER_PLAY') {
        return { ok: false, reason: 'hand_not_playing' } as const;
      }
      const lastAction = await tx.blackjackAction.findFirst({
        where: { handId },
        orderBy: { sequence: 'desc' },
        select: { sequence: true },
      });
      let sequence = lastAction?.sequence ?? 0;
      const seats = table.seats.map(toBlackjackSeatRecord);
      for (const result of input.players) {
        await tx.blackjackHandPlayer.update({
          where: { handId_userId: { handId, userId: result.userId } },
          data: {
            cards: cardsToJson(result.cards),
            status: 'DONE',
            result: result.outcome,
            payout: BigInt(result.payout),
          },
        });
        const seat = seats.find((entry) => entry.userId === result.userId);
        if (seat) {
          await tx.blackjackSeat.update({
            where: { id: seat.id },
            data: { chipBalance: BigInt(seat.chipBalance + result.payout) },
          });
        }
        sequence += 1;
        await tx.blackjackAction.create({
          data: {
            handId,
            userId: result.userId,
            actionType: 'SETTLE',
            amount: BigInt(result.payout),
            sequence,
          },
        });
      }
      const dealerSeat = seats.find((entry) => entry.userId === hand.dealerUserId);
      if (dealerSeat) {
        // Dealer floor (see the `settle` doc on the store interface):
        // players are always paid in full; the dealer seat stops at 0.
        await tx.blackjackSeat.update({
          where: { id: dealerSeat.id },
          data: { chipBalance: BigInt(Math.max(0, dealerSeat.chipBalance + input.dealerNet)) },
        });
      }
      await tx.blackjackHand.update({
        where: { id: handId },
        data: { dealerCards: cardsToJson(input.dealerCards), status: 'SETTLED', completedAt: new Date() },
      });
      // XB-07 — fold the settled hand into `UserBlackjackPoints`, in
      // the same transaction as the settle: a crash can never leave a
      // settled hand without points, and the idempotent early return
      // above means a re-settle adds nothing twice. The bet is what
      // the player staked (`BlackjackHandPlayer.bet`); profit is
      // payout − bet, player role only — the dealer net never enters
      // `totalProfit` (same rule as XB-06 stats).
      const settledPlayers = await tx.blackjackHandPlayer.findMany({ where: { handId } });
      const betByUser = new Map(settledPlayers.map((row) => [row.userId, Number(row.bet)]));
      for (const result of input.players) {
        const bet = betByUser.get(result.userId) ?? 0;
        const win = isBlackjackWinOutcome(result.outcome);
        await tx.userBlackjackPoints.upsert({
          where: { userId: result.userId },
          create: {
            userId: result.userId,
            totalHands: 1,
            totalWins: win ? 1 : 0,
            totalLosses: result.outcome === 'lose' ? 1 : 0,
            totalPushes: result.outcome === 'push' ? 1 : 0,
            totalProfit: result.payout - bet,
            totalBet: bet,
            totalPayout: result.payout,
            blackjackCount: result.outcome === 'blackjack' ? 1 : 0,
            xiBanCount: result.outcome === 'xi-ban' ? 1 : 0,
            fiveCardCount: result.outcome === 'five-card' ? 1 : 0,
            bestHand: win ? result.outcome : null,
          },
          update: {
            totalHands: { increment: 1 },
            totalWins: { increment: win ? 1 : 0 },
            totalLosses: { increment: result.outcome === 'lose' ? 1 : 0 },
            totalPushes: { increment: result.outcome === 'push' ? 1 : 0 },
            totalProfit: { increment: result.payout - bet },
            totalBet: { increment: bet },
            totalPayout: { increment: result.payout },
            blackjackCount: { increment: result.outcome === 'blackjack' ? 1 : 0 },
            xiBanCount: { increment: result.outcome === 'xi-ban' ? 1 : 0 },
            fiveCardCount: { increment: result.outcome === 'five-card' ? 1 : 0 },
          },
        });
        // `bestHand` only moves up the ranking (xì dách > xì bàn >
        // ngũ linh > thắng thường); a plain `increment` cannot express
        // that, so read-then-write inside the same transaction.
        if (win) {
          const current = await tx.userBlackjackPoints.findUnique({
            where: { userId: result.userId },
            select: { bestHand: true },
          });
          const best = betterBlackjackBestHand(current?.bestHand ?? null, result.outcome);
          if (best !== current?.bestHand) {
            await tx.userBlackjackPoints.update({
              where: { userId: result.userId },
              data: { bestHand: best },
            });
          }
        }
      }
      // Dealing counts as `handsDealt` only — never as profit.
      await tx.userBlackjackPoints.upsert({
        where: { userId: hand.dealerUserId },
        create: { userId: hand.dealerUserId, handsDealt: 1 },
        update: { handsDealt: { increment: 1 } },
      });
      const updated = await tx.blackjackTable.update({
        where: { id: tableId },
        data: { status: 'OPEN' },
        include: { seats: { orderBy: { seatNumber: 'asc' } } },
      });
      return { ok: true, table: toBlackjackTableRecord(updated), alreadySettled: false } as const;
    });
  }

  async listHandHistory(
    tableId: string,
    limit: number,
    offset: number,
  ): Promise<BlackjackHandHistoryPage> {
    const [rows, total] = await Promise.all([
      this.db.blackjackHand.findMany({
        where: { tableId, status: 'SETTLED' },
        orderBy: { handNumber: 'desc' },
        take: limit,
        skip: offset,
        include: { players: { orderBy: { userId: 'asc' } } },
      }),
      this.db.blackjackHand.count({ where: { tableId, status: 'SETTLED' } }),
    ]);
    return {
      hands: rows.map((row) => toBlackjackHistoryEntry(row)),
      total,
      limit,
      offset,
    };
  }

  async getHandDetail(tableId: string, handId: string): Promise<BlackjackHandDetail | null> {
    const row = await this.db.blackjackHand.findUnique({
      where: { id: handId },
      include: {
        players: { orderBy: { userId: 'asc' } },
        actions: { orderBy: { sequence: 'asc' } },
      },
    });
    // Settled-only, like the in-memory store: an open hand's cards
    // never leak through the history endpoint.
    if (!row || row.tableId !== tableId || row.status !== 'SETTLED') return null;
    return {
      ...toBlackjackHistoryEntry(row),
      actions: row.actions.map((action) => ({
        userId: action.userId,
        actionType: action.actionType,
        amount: Number(action.amount),
        sequence: action.sequence,
        createdAt: action.createdAt,
      })),
    };
  }

  async playerStats(userId: string, tableId?: string): Promise<BlackjackPlayerStats> {
    const rows = await this.db.blackjackHandPlayer.findMany({
      where: {
        userId,
        hand: { status: 'SETTLED', ...(tableId ? { tableId } : {}) },
      },
      select: { bet: true, payout: true, result: true },
    });
    const handsDealt = await this.db.blackjackHand.count({
      where: { dealerUserId: userId, status: 'SETTLED', ...(tableId ? { tableId } : {}) },
    });
    const stats: BlackjackPlayerStats = {
      userId,
      tableId: tableId ?? null,
      handsPlayed: 0,
      wins: 0,
      losses: 0,
      pushes: 0,
      totalBet: 0,
      totalPayout: 0,
      totalProfit: 0,
      blackjackCount: 0,
      xiBanCount: 0,
      fiveCardCount: 0,
      handsDealt,
    };
    for (const row of rows) {
      const result = row.result;
      if (result === null) continue;
      const bet = Number(row.bet);
      const payout = Number(row.payout);
      stats.handsPlayed += 1;
      stats.totalBet += bet;
      stats.totalPayout += payout;
      stats.totalProfit += payout - bet;
      if (result === 'push') {
        stats.pushes += 1;
      } else if (isBlackjackWinOutcome(result)) {
        stats.wins += 1;
        if (result === 'blackjack') stats.blackjackCount += 1;
        if (result === 'xi-ban') stats.xiBanCount += 1;
        if (result === 'five-card') stats.fiveCardCount += 1;
      } else {
        stats.losses += 1;
      }
    }
    return stats;
  }

  async getUserBlackjackPoints(userId: string): Promise<UserBlackjackPointsRecord | null> {
    const row = await this.db.userBlackjackPoints.findUnique({ where: { userId } });
    return row ? toUserBlackjackPointsRecord(row) : null;
  }

  async listBlackjackLeaderboard(): Promise<UserBlackjackPointsRecord[]> {
    const rows = await this.db.userBlackjackPoints.findMany({
      orderBy: [{ totalProfit: 'desc' }, { totalWins: 'desc' }, { userId: 'asc' }],
    });
    return rows.map(toUserBlackjackPointsRecord);
  }
}

type UserBlackjackPointsRow = {
  userId: string;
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
};

function toUserBlackjackPointsRecord(row: UserBlackjackPointsRow): UserBlackjackPointsRecord {
  return {
    userId: row.userId,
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
}

type BlackjackTableRow = {
  id: string;
  name: string;
  status: BlackjackTableStatus;
  minBet: number;
  maxBet: number;
  maxPlayers: number;
  currentDealerSeatNumber: number | null;
  currentHandId: string | null;
  createdById: string;
  seats: Array<{
    id: string;
    tableId: string;
    userId: string;
    seatNumber: number;
    chipBalance: bigint;
    isActive: boolean;
  }>;
  createdAt: Date;
};

function toBlackjackSeatRecord(seat: {
  id: string;
  tableId: string;
  userId: string;
  seatNumber: number;
  chipBalance: bigint;
  isActive: boolean;
}): BlackjackSeatRecord {
  return {
    id: seat.id,
    tableId: seat.tableId,
    userId: seat.userId,
    seatNumber: seat.seatNumber,
    chipBalance: Number(seat.chipBalance),
    isActive: seat.isActive,
  };
}

function toBlackjackTableRecord(row: BlackjackTableRow): BlackjackTableRecord {
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    minBet: row.minBet,
    maxBet: row.maxBet,
    maxPlayers: row.maxPlayers,
    currentDealerSeatNumber: row.currentDealerSeatNumber,
    currentHandId: row.currentHandId,
    createdById: row.createdById,
    seats: row.seats.map(toBlackjackSeatRecord),
    createdAt: row.createdAt,
  };
}

type BlackjackHandRow = {
  id: string;
  tableId: string;
  handNumber: number;
  dealerUserId: string;
  status: 'BETTING' | 'PLAYING' | 'DEALER_PLAY' | 'SETTLED' | 'CANCELLED';
  startedAt: Date | null;
  completedAt: Date | null;
};

function toBlackjackHandSummary(row: BlackjackHandRow): BlackjackHandSummary {
  return {
    id: row.id,
    tableId: row.tableId,
    handNumber: row.handNumber,
    dealerUserId: row.dealerUserId,
    status: row.status,
    startedAt: row.startedAt,
    completedAt: row.completedAt,
  };
}

const BLACKJACK_CARD_SUITS = new Set(['clubs', 'diamonds', 'hearts', 'spades']);

/**
 * XB-06 — cards back out of a Prisma Json column. Defensive: a row
 * written before this task (or a hand that never dealt) yields an
 * empty list instead of crashing the history endpoint.
 */
function jsonToCards(value: unknown): Card[] {
  if (!Array.isArray(value)) return [];
  const cards: Card[] = [];
  for (const entry of value) {
    if (
      typeof entry === 'object' &&
      entry !== null &&
      'rank' in entry &&
      'suit' in entry &&
      typeof (entry as { rank: unknown }).rank === 'number' &&
      typeof (entry as { suit: unknown }).suit === 'string'
    ) {
      const rank = (entry as { rank: number }).rank;
      const suit = (entry as { suit: string }).suit;
      if (Number.isInteger(rank) && rank >= 2 && rank <= 14 && BLACKJACK_CARD_SUITS.has(suit)) {
        cards.push({ rank: rank as Card['rank'], suit: suit as Card['suit'] });
      }
    }
  }
  return cards;
}

type BlackjackHistoryRow = BlackjackHandRow & {
  dealerCards: unknown;
  players: Array<{
    userId: string;
    cards: unknown;
    bet: bigint;
    result: string | null;
    payout: bigint;
  }>;
};

/** XB-06 — a settled `BlackjackHand` row (+ its players) as a history entry. */
function toBlackjackHistoryEntry(row: BlackjackHistoryRow): BlackjackHandHistoryEntry {
  const dealerCards = jsonToCards(row.dealerCards);
  return {
    id: row.id,
    tableId: row.tableId,
    handNumber: row.handNumber,
    dealerUserId: row.dealerUserId,
    dealerCards,
    dealerValue: handValue(dealerCards),
    status: row.status,
    startedAt: row.startedAt,
    completedAt: row.completedAt,
    players: row.players.map((player) => {
      const bet = Number(player.bet);
      const payout = Number(player.payout);
      return {
        userId: player.userId,
        cards: jsonToCards(player.cards),
        bet,
        result: (player.result ?? null) as BlackjackSettleOutcome | null,
        payout,
        net: payout - bet,
      };
    }),
  };
}

/** Prisma unique-constraint violation (P2002). */
function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code: unknown }).code === 'P2002'
  );
}

/** Cards as a Prisma Json value (`Card[]` is not assignable to `InputJsonValue` directly). */
function cardsToJson(cards: readonly { rank: number; suit: string }[]): Prisma.InputJsonValue {
  return cards.map((card) => ({ rank: card.rank, suit: card.suit }));
}

/**
 * A `User.chipBalance >= 0` CHECK firing mid-transaction (a wallet race
 * the pre-check missed). Prisma surfaces the Postgres message, which
 * names the constraint.
 */
function isWalletCheckViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'message' in err &&
    typeof (err as { message: unknown }).message === 'string' &&
    (err as { message: string }).message.includes('User_chipBalance_non_negative')
  );
}

/**
 * LB-01 — Prisma-backed `TournamentResultStore` (production wiring).
 * `recordResults` runs inside one transaction: the existing-results
 * check, the result inserts and the `UserPoints` upserts happen
 * together, and the `@@unique([tournamentId, userId])` constraint is
 * the backstop — a P2002 (a concurrent completion racing us) adopts
 * the results that now exist instead of surfacing as a 500.
 */
export class PrismaTournamentResultStore implements TournamentResultStore {
  private db: PrismaClient;

  constructor(db: PrismaClient = getPrismaClient()) {
    this.db = db;
  }

  async listByTournament(tournamentId: string): Promise<TournamentResultRecord[]> {
    const rows = await this.db.tournamentResult.findMany({
      where: { tournamentId },
      orderBy: { finalRank: 'asc' },
    });
    return rows.map(toResultRecord);
  }

  async listAllResults(): Promise<TournamentResultRecord[]> {
    const rows = await this.db.tournamentResult.findMany({
      orderBy: [{ createdAt: 'asc' }, { tournamentId: 'asc' }, { finalRank: 'asc' }],
    });
    return rows.map(toResultRecord);
  }

  async recordResults(
    tournamentId: string,
    standings: readonly TournamentStanding[],
  ): Promise<{ created: boolean; results: TournamentResultRecord[] }> {
    try {
      const created = await this.db.$transaction(async (tx: Prisma.TransactionClient) => {
        const existing = await tx.tournamentResult.findMany({ where: { tournamentId } });
        if (existing.length > 0) return null;
        const rows = [];
        for (const standing of standings) {
          rows.push(
            await tx.tournamentResult.create({
              data: {
                tournamentId,
                userId: standing.userId,
                finalRank: standing.finalRank,
                finalChips: BigInt(standing.finalChips),
                pointsEarned: standing.pointsEarned,
              },
            }),
          );
        }
        for (const standing of standings) {
          await tx.userPoints.upsert({
            where: { userId: standing.userId },
            create: {
              userId: standing.userId,
              totalTournaments: 1,
              totalWins: standing.finalRank === 1 ? 1 : 0,
              totalPoints: standing.pointsEarned,
              top3Finishes: standing.finalRank <= 3 ? 1 : 0,
            },
            update: {
              totalTournaments: { increment: 1 },
              totalWins: { increment: standing.finalRank === 1 ? 1 : 0 },
              totalPoints: { increment: standing.pointsEarned },
              top3Finishes: { increment: standing.finalRank <= 3 ? 1 : 0 },
            },
          });
        }
        return rows;
      });
      if (created === null) {
        return { created: false, results: await this.listByTournament(tournamentId) };
      }
      return { created: true, results: created.map(toResultRecord) };
    } catch (err) {
      // Unique-constraint race: another completion recorded this
      // tournament's results between our check and our insert. Adopt
      // the results that now exist (same idempotent behaviour as the
      // pre-check above) instead of surfacing a 500.
      if (
        typeof err === 'object' &&
        err !== null &&
        'code' in err &&
        (err as { code: unknown }).code === 'P2002'
      ) {
        return { created: false, results: await this.listByTournament(tournamentId) };
      }
      throw err;
    }
  }

  async getUserPoints(userId: string): Promise<UserPointsRecord | null> {
    const row = await this.db.userPoints.findUnique({ where: { userId } });
    return row ? toUserPointsRecord(row) : null;
  }
}

type TournamentResultRow = {
  id: string;
  tournamentId: string;
  userId: string;
  finalRank: number;
  finalChips: bigint;
  pointsEarned: number;
  createdAt: Date;
};

function toResultRecord(row: TournamentResultRow): TournamentResultRecord {
  return {
    id: row.id,
    tournamentId: row.tournamentId,
    userId: row.userId,
    finalRank: row.finalRank,
    finalChips: Number(row.finalChips),
    pointsEarned: row.pointsEarned,
    createdAt: row.createdAt,
  };
}

type UserPointsRow = {
  userId: string;
  totalTournaments: number;
  totalWins: number;
  totalPoints: number;
  top3Finishes: number;
};

function toUserPointsRecord(row: UserPointsRow): UserPointsRecord {
  return {
    userId: row.userId,
    totalTournaments: row.totalTournaments,
    totalWins: row.totalWins,
    totalPoints: row.totalPoints,
    top3Finishes: row.top3Finishes,
  };
}

type TableRow = {
  id: string;
  tournamentId: string;
  tableNumber: number;
  status: TableStatus;
  dealerSeatNumber: number | null;
  seats: Array<{
    id: string;
    tableId: string;
    userId: string;
    seatNumber: number;
    chipBalance: bigint;
    isActive: boolean;
  }>;
  createdAt: Date;
};

function toTableRecord(row: TableRow): TableRecord {
  return {
    id: row.id,
    tournamentId: row.tournamentId,
    tableNumber: row.tableNumber,
    status: row.status,
    dealerSeatNumber: row.dealerSeatNumber,
    seats: row.seats.map((seat): TableSeatRecord => {
      return {
        id: seat.id,
        tableId: seat.tableId,
        userId: seat.userId,
        seatNumber: seat.seatNumber,
        chipBalance: Number(seat.chipBalance),
        isActive: seat.isActive,
      };
    }),
    createdAt: row.createdAt,
  };
}

type RegistrationRow = {
  id: string;
  tournamentId: string;
  userId: string;
  status: RegistrationStatus;
  registeredAt: Date;
};

function toRegistrationRecord(row: RegistrationRow): RegistrationRecord {
  return {
    id: row.id,
    tournamentId: row.tournamentId,
    userId: row.userId,
    status: row.status,
    registeredAt: row.registeredAt,
  };
}

type TournamentRow = {
  id: string;
  name: string;
  description: string | null;
  status: TournamentStatus;
  maxPlayers: number;
  startingChips: number;
  smallBlind: number;
  bigBlind: number;
  blindInterval: number;
  startsAt: Date | null;
  blindClockStartedAt: Date | null;
  pausedAt: Date | null;
  pausedDurationMs: number;
  createdById: string;
  createdAt: Date;
};

function toTournamentRecord(row: TournamentRow): TournamentRecord {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    status: row.status,
    maxPlayers: row.maxPlayers,
    startingChips: row.startingChips,
    smallBlind: row.smallBlind,
    bigBlind: row.bigBlind,
    blindInterval: row.blindInterval,
    startsAt: row.startsAt,
    blindClockStartedAt: row.blindClockStartedAt,
    pausedAt: row.pausedAt,
    pausedDurationMs: row.pausedDurationMs,
    createdById: row.createdById,
    createdAt: row.createdAt,
  };
}

type AuditLogRow = {
  id: string;
  actorId: string;
  action: string;
  entity: string;
  entityId: string | null;
  detail: unknown;
  createdAt: Date;
};

function toAuditEntry(row: AuditLogRow): AuditLogEntry {
  const detail = row.detail;
  return {
    id: row.id,
    actorId: row.actorId,
    action: row.action,
    entity: row.entity,
    entityId: row.entityId,
    detail:
      typeof detail === 'object' && detail !== null && !Array.isArray(detail)
        ? (detail as Record<string, unknown>)
        : null,
    createdAt: row.createdAt,
  };
}

type UserRow = {
  id: string;
  email: string;
  fullName: string;
  nickname: string | null;
  avatarUrl: string | null;
  department: string | null;
  role: 'PLAYER' | 'ADMIN';
  status: 'ACTIVE' | 'DISABLED';
  chipBalance: bigint;
  createdAt: Date;
};

function toRecord(row: UserRow): UserRecord {
  return {
    id: row.id,
    email: row.email,
    fullName: row.fullName,
    nickname: row.nickname,
    avatarUrl: row.avatarUrl,
    department: row.department,
    role: row.role,
    status: row.status,
    chipBalance: Number(row.chipBalance),
    createdAt: row.createdAt,
  };
}
