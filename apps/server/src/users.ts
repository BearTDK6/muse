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

/**
 * AUTH-02 — public profile: what other players may see (PRD §Module 01,
 * screen 6 "Profile"). No email, no account status.
 */
export interface PublicProfile {
  id: string;
  fullName: string;
  nickname: string | null;
  avatarUrl: string | null;
  department: string | null;
  role: UserRole;
  createdAt: string;
}

export function toPublicProfile(user: UserRecord): PublicProfile {
  const { id, fullName, nickname, avatarUrl, department, role, createdAt } = user;
  return { id, fullName, nickname, avatarUrl, department, role, createdAt: createdAt.toISOString() };
}

/**
 * AUTH-02 — fields a player may change on their own profile. `undefined`
 * means "leave unchanged", `null` clears an optional field. Email, role,
 * status and id are never part of a patch: email is immutable.
 */
export interface ProfilePatch {
  fullName?: string | null;
  nickname?: string | null;
  avatarUrl?: string | null;
  department?: string | null;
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
  create(input: { email: string; fullName: string; role?: UserRole }): Promise<UserRecord>;
  /** AUTH-02 — update the caller's own profile; `null` clears an optional field. */
  updateProfile(id: string, patch: ProfilePatch): Promise<UserRecord | null>;
  /** AUTH-03 — admin disable/enable. */
  updateStatus(id: string, status: UserStatus): Promise<UserRecord | null>;
  /** AUTH-03 — admin user list (oldest first). */
  listAll(): Promise<UserRecord[]>;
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

  async create(input: { email: string; fullName: string; role?: UserRole }): Promise<UserRecord> {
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
      role: input.role ?? 'PLAYER',
      status: 'ACTIVE',
      createdAt: new Date(),
    };
    this.byId.set(user.id, user);
    this.byEmail.set(email, user);
    return user;
  }

  async updateProfile(id: string, patch: ProfilePatch): Promise<UserRecord | null> {
    const user = this.byId.get(id);
    if (!user) return null;
    if (patch.fullName !== undefined && patch.fullName !== null) user.fullName = patch.fullName;
    if (patch.nickname !== undefined) user.nickname = patch.nickname;
    if (patch.avatarUrl !== undefined) user.avatarUrl = patch.avatarUrl;
    if (patch.department !== undefined) user.department = patch.department;
    return user;
  }

  async updateStatus(id: string, status: UserStatus): Promise<UserRecord | null> {
    const user = this.byId.get(id);
    if (!user) return null;
    user.status = status;
    return user;
  }

  async listAll(): Promise<UserRecord[]> {
    return [...this.byId.values()].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }
}
