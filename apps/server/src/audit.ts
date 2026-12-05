import { randomUUID } from 'node:crypto';

/**
 * AUTH-03 — audit log behind the admin user-management endpoints.
 *
 * The HTTP layer only depends on the `AuditLogStore` interface, so tests
 * run against `InMemoryAuditLogStore` while production wires the Prisma
 * store (`db.ts`, table `AuditLog` from the DB-03 migration). `detail` is
 * free-form JSON (e.g. `{ "previousStatus": "ACTIVE", "newStatus": "DISABLED" }`).
 * `AuditLog.actorId` is a plain string on purpose (schema source of
 * truth): the actor may be a system account or a deleted user.
 */

export interface AuditLogEntry {
  id: string;
  actorId: string;
  action: string;
  entity: string;
  entityId: string | null;
  detail: Record<string, unknown> | null;
  createdAt: Date;
}

export interface AuditLogInput {
  actorId: string;
  action: string;
  entity: string;
  entityId?: string | null;
  detail?: Record<string, unknown> | null;
}

export interface AuditLogStore {
  write(input: AuditLogInput): Promise<AuditLogEntry>;
  /** Newest first. Used by tests and (later) the admin dashboard (ADMIN-01). */
  list(limit?: number, offset?: number): Promise<AuditLogEntry[]>;
  /**
   * ADMIN-01 — newest-first entries about one entity (e.g. every
   * lifecycle event of one tournament, for its history page).
   */
  listByEntity(entity: string, entityId: string, limit?: number): Promise<AuditLogEntry[]>;
  /** ADMIN-01 — total rows, for paginating the admin game log. */
  count(): Promise<number>;
}

export class InMemoryAuditLogStore implements AuditLogStore {
  private entries: AuditLogEntry[] = [];

  async write(input: AuditLogInput): Promise<AuditLogEntry> {
    const entry: AuditLogEntry = {
      id: randomUUID(),
      actorId: input.actorId,
      action: input.action,
      entity: input.entity,
      entityId: input.entityId ?? null,
      detail: input.detail ?? null,
      createdAt: new Date(),
    };
    this.entries.push(entry);
    return entry;
  }

  async list(limit = 100, offset = 0): Promise<AuditLogEntry[]> {
    return [...this.entries].reverse().slice(offset, offset + limit);
  }

  async listByEntity(entity: string, entityId: string, limit = 100): Promise<AuditLogEntry[]> {
    return this.entries
      .filter((entry) => entry.entity === entity && entry.entityId === entityId)
      .reverse()
      .slice(0, limit);
  }

  async count(): Promise<number> {
    return this.entries.length;
  }
}
