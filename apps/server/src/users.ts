import { randomUUID } from 'node:crypto';
import { normalizeEmail } from './auth.ts';

/**
 * AUTH-01 — user store behind `POST /api/auth/login` and `GET /api/users/me`.
 *
 * The HTTP layer only depends on the `UserStore` interface, so tests run
 * against `InMemoryUserStore` while production wires the Prisma store
 * (`db.ts`). `createdAt` is serialized as ISO-8601 in API responses.
 */

export type UserRole = 'PLAYER' | 'ADMIN';
export type UserStatus = 'ACTIVE' | 'DISABLED';

export interface PublicUser {
  id: string;
  email: string;
  fullName: string;
  nickname: string | null;
  avatarUrl: string | null;
  department: string | null;
  role: UserRole;
  status: UserStatus;
  createdAt: string;
}

export interface UserRecord extends Omit<PublicUser, 'createdAt'> {
  createdAt: Date;
}

export function toPublicUser(user: UserRecord): PublicUser {
  return { ...user, createdAt: user.createdAt.toISOString() };
}

export interface UserStore {
  findByEmail(email: string): Promise<UserRecord | null>;
  findById(id: string): Promise<UserRecord | null>;
  create(input: { email: string; fullName: string }): Promise<UserRecord>;
  /** Needed by AUTH-03 (admin disable/enable); no-op target for now. */
  updateStatus(id: string, status: UserStatus): Promise<UserRecord | null>;
}

/**
 * Derive a display name from the email local part when the login request
 * carries no fullName, e.g. `nguyen.van.a@company.com` → `Nguyen Van A`.
 */
export function deriveFullName(email: string, provided?: string): string {
  if (provided && provided.trim().length > 0) return provided.trim();
  const local = normalizeEmail(email).split('@')[0] ?? '';
  const parts = local.split(/[._-]+/).filter((p) => p.length > 0);
  if (parts.length === 0) return local;
  return parts.map((p) => p[0]!.toUpperCase() + p.slice(1)).join(' ');
}

export class InMemoryUserStore implements UserStore {
  private byId = new Map<string, UserRecord>();
  private byEmail = new Map<string, UserRecord>();

  async findByEmail(email: string): Promise<UserRecord | null> {
    return this.byEmail.get(normalizeEmail(email)) ?? null;
  }

  async findById(id: string): Promise<UserRecord | null> {
    return this.byId.get(id) ?? null;
  }

  async create(input: { email: string; fullName: string }): Promise<UserRecord> {
    const email = normalizeEmail(input.email);
    const existing = await this.findByEmail(email);
    if (existing) return existing;
    const user: UserRecord = {
      id: randomUUID(),
      email,
      fullName: input.fullName,
      nickname: null,
      avatarUrl: null,
      department: null,
      role: 'PLAYER',
      status: 'ACTIVE',
      createdAt: new Date(),
    };
    this.byId.set(user.id, user);
    this.byEmail.set(email, user);
    return user;
  }

  async updateStatus(id: string, status: UserStatus): Promise<UserRecord | null> {
    const user = this.byId.get(id);
    if (!user) return null;
    user.status = status;
    return user;
  }
}
