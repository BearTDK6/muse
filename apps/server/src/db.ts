import { PrismaClient } from '@prisma/client';
import type { ProfilePatch, UserRecord, UserStatus, UserStore } from './users.ts';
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

  async create(input: { email: string; fullName: string }): Promise<UserRecord> {
    const row = await this.db.user.create({
      data: { email: normalizeEmail(input.email), fullName: input.fullName },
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
