import { PrismaClient } from '@prisma/client';
import type { AuditLogEntry, AuditLogInput, AuditLogStore } from './audit.ts';
import type {
  TournamentCreateInput,
  TournamentPatch,
  TournamentRecord,
  TournamentStatus,
  TournamentStore,
} from './tournaments.ts';
import type { ProfilePatch, UserRecord, UserRole, UserStatus, UserStore } from './users.ts';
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

export class PrismaUserStore implements UserStore {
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
        detail: input.detail ?? undefined,
      },
    });
    return toAuditEntry(row);
  }

  async list(limit = 100): Promise<AuditLogEntry[]> {
    const rows = await this.db.auditLog.findMany({
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    return rows.map(toAuditEntry);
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
    createdAt: row.createdAt,
  };
}
