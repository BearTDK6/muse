import { randomUUID } from 'node:crypto';

/**
 * TRN-01 — tournament store behind `POST/GET/PATCH /api/tournaments`
 * (PRD §Module 02, docs/api-contract.md §1.4).
 *
 * The HTTP layer only depends on the `TournamentStore` interface, so tests
 * run against `InMemoryTournamentStore` while production wires the Prisma
 * store (`db.ts`). No migration is needed: the `Tournament` table already
 * exists from DB-01 with exactly these columns and defaults.
 *
 * Defaults follow PRD §Module 02 "Tournament configuration": max 20
 * players, 10,000 starting chips, blinds 50/100, blind interval 10 min.
 * A tournament is created in status DRAFT; only DRAFT tournaments can be
 * edited (status transitions belong to TRN-04 start / TRN-05 pause-cancel).
 */

export type TournamentStatus =
  | 'DRAFT'
  | 'REGISTRATION'
  | 'CHECK_IN'
  | 'STARTING'
  | 'IN_PROGRESS'
  | 'PAUSED'
  | 'COMPLETED'
  | 'CANCELLED';

export interface PublicTournament {
  id: string;
  name: string;
  description: string | null;
  status: TournamentStatus;
  maxPlayers: number;
  startingChips: number;
  smallBlind: number;
  bigBlind: number;
  blindInterval: number;
  startsAt: string | null;
  /** TRN-05 — blind-clock anchor (null until `begin`), pause state. */
  blindClockStartedAt: string | null;
  pausedAt: string | null;
  pausedDurationMs: number;
  createdById: string;
  createdAt: string;
}

export interface TournamentRecord extends Omit<PublicTournament, 'startsAt' | 'createdAt' | 'blindClockStartedAt' | 'pausedAt'> {
  startsAt: Date | null;
  blindClockStartedAt: Date | null;
  pausedAt: Date | null;
  createdAt: Date;
}

export function toPublicTournament(t: TournamentRecord): PublicTournament {
  return {
    ...t,
    startsAt: t.startsAt ? t.startsAt.toISOString() : null,
    blindClockStartedAt: t.blindClockStartedAt ? t.blindClockStartedAt.toISOString() : null,
    pausedAt: t.pausedAt ? t.pausedAt.toISOString() : null,
    createdAt: t.createdAt.toISOString(),
  };
}

export interface TournamentCreateInput {
  name: string;
  description: string | null;
  maxPlayers: number;
  startingChips: number;
  smallBlind: number;
  bigBlind: number;
  blindInterval: number;
  startsAt: Date | null;
  createdById: string;
}

/**
 * TRN-01 — fields an admin may change on a tournament. `undefined` means
 * "leave unchanged", `null` clears an optional field (`description`,
 * `startsAt`). `status` and `createdById` are never part of a patch.
 */
export interface TournamentPatch {
  name?: string;
  description?: string | null;
  maxPlayers?: number;
  startingChips?: number;
  smallBlind?: number;
  bigBlind?: number;
  blindInterval?: number;
  startsAt?: Date | null;
}

export interface TournamentStore {
  create(input: TournamentCreateInput): Promise<TournamentRecord>;
  findById(id: string): Promise<TournamentRecord | null>;
  /** Oldest first (same order as the admin user list). */
  listAll(): Promise<TournamentRecord[]>;
  update(id: string, patch: TournamentPatch): Promise<TournamentRecord | null>;
  /** TRN-04/TRN-05 will drive status transitions through this. */
  updateStatus(id: string, status: TournamentStatus): Promise<TournamentRecord | null>;
  /**
   * TRN-05 — blind-clock fields. Only the keys present in `patch` move:
   * `begin` sets `blindClockStartedAt` + clears the pause fields,
   * `pause` sets `pausedAt`, `resume` clears `pausedAt` and adds the
   * finished pause to `pausedDurationMs`.
   */
  updateBlindClock(id: string, patch: BlindClockPatch): Promise<TournamentRecord | null>;
}

/**
 * TRN-05 — patch for the blind-clock columns. `undefined` means "leave
 * unchanged", `null` clears a timestamp (`blindClockStartedAt`,
 * `pausedAt`).
 */
export interface BlindClockPatch {
  blindClockStartedAt?: Date | null;
  pausedAt?: Date | null;
  pausedDurationMs?: number;
}

export const DEFAULT_MAX_PLAYERS = 20;
export const DEFAULT_STARTING_CHIPS = 10000;
export const DEFAULT_SMALL_BLIND = 50;
export const DEFAULT_BIG_BLIND = 100;
export const DEFAULT_BLIND_INTERVAL = 10;

const MAX_NAME_LENGTH = 100;
const MAX_DESCRIPTION_LENGTH = 1000;
const MIN_PLAYERS = 2;
const MAX_PLAYERS = 20;
const MAX_STARTING_CHIPS = 1000000;
const MAX_BLIND = 100000;
const MIN_BLIND_INTERVAL = 1;
const MAX_BLIND_INTERVAL = 120;

function isIntegerInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

type ConfigValidation = { ok: true } | { ok: false; message: string };

/**
 * Validate a full tournament config (create input or a PATCH merged over
 * the current record, so cross-field rules such as `bigBlind >= smallBlind`
 * are checked against the effective values, not just the patched ones).
 */
function validateConfig(config: {
  name: unknown;
  description: unknown;
  maxPlayers: unknown;
  startingChips: unknown;
  smallBlind: unknown;
  bigBlind: unknown;
  blindInterval: unknown;
  startsAt: unknown;
}): ConfigValidation {
  if (typeof config.name !== 'string' || config.name.trim().length === 0 || config.name.trim().length > MAX_NAME_LENGTH) {
    return { ok: false, message: 'name must be a non-empty string of at most 100 characters' };
  }
  if (
    config.description !== null &&
    (typeof config.description !== 'string' || config.description.trim().length > MAX_DESCRIPTION_LENGTH)
  ) {
    return { ok: false, message: 'description must be null or a string of at most 1000 characters' };
  }
  if (!isIntegerInRange(config.maxPlayers, MIN_PLAYERS, MAX_PLAYERS)) {
    return { ok: false, message: 'maxPlayers must be an integer between 2 and 20' };
  }
  if (!isIntegerInRange(config.startingChips, 1, MAX_STARTING_CHIPS)) {
    return { ok: false, message: 'startingChips must be an integer between 1 and 1000000' };
  }
  if (!isIntegerInRange(config.smallBlind, 1, MAX_BLIND)) {
    return { ok: false, message: 'smallBlind must be an integer between 1 and 100000' };
  }
  if (!isIntegerInRange(config.bigBlind, 1, MAX_BLIND)) {
    return { ok: false, message: 'bigBlind must be an integer between 1 and 100000' };
  }
  if ((config.bigBlind as number) < (config.smallBlind as number)) {
    return { ok: false, message: 'bigBlind must be at least smallBlind' };
  }
  if (!isIntegerInRange(config.blindInterval, MIN_BLIND_INTERVAL, MAX_BLIND_INTERVAL)) {
    return { ok: false, message: 'blindInterval must be an integer between 1 and 120 minutes' };
  }
  if (config.startsAt !== null && !(config.startsAt instanceof Date)) {
    return { ok: false, message: 'startsAt must be null or a valid ISO-8601 date string' };
  }
  return { ok: true };
}

type CreateValidation =
  | { ok: true; input: Omit<TournamentCreateInput, 'createdById'> }
  | { ok: false; message: string };

/** Parse a create body: `name` is required, everything else has a PRD default. */
export function validateTournamentCreate(body: Record<string, unknown>): CreateValidation {
  const parsed = parseTournamentFields(body);
  if (!parsed.ok) return parsed;
  const merged = {
    name: body['name'],
    description: parsed.fields.description ?? null,
    maxPlayers: parsed.fields.maxPlayers ?? DEFAULT_MAX_PLAYERS,
    startingChips: parsed.fields.startingChips ?? DEFAULT_STARTING_CHIPS,
    smallBlind: parsed.fields.smallBlind ?? DEFAULT_SMALL_BLIND,
    bigBlind: parsed.fields.bigBlind ?? DEFAULT_BIG_BLIND,
    blindInterval: parsed.fields.blindInterval ?? DEFAULT_BLIND_INTERVAL,
    startsAt: parsed.fields.startsAt ?? null,
  };
  const checked = validateConfig(merged);
  if (!checked.ok) return checked;
  return {
    ok: true,
    input: {
      name: (merged.name as string).trim(),
      description: merged.description === null ? null : (merged.description as string).trim(),
      maxPlayers: merged.maxPlayers,
      startingChips: merged.startingChips,
      smallBlind: merged.smallBlind,
      bigBlind: merged.bigBlind,
      blindInterval: merged.blindInterval,
      startsAt: merged.startsAt,
    },
  };
}

type PatchValidation = { ok: true; patch: TournamentPatch } | { ok: false; message: string };

/**
 * Parse a PATCH body against the current record. Unknown fields
 * (`status`, `id`, `createdById`, `createdAt`) are ignored — status moves
 * only through the lifecycle endpoints (TRN-04/TRN-05). At least one
 * updatable field is required.
 */
export function validateTournamentPatch(
  body: Record<string, unknown>,
  current: TournamentRecord,
): PatchValidation {
  const parsed = parseTournamentFields(body);
  if (!parsed.ok) return parsed;
  const fields = parsed.fields;
  const hasField =
    'name' in body ||
    'description' in body ||
    'maxPlayers' in body ||
    'startingChips' in body ||
    'smallBlind' in body ||
    'bigBlind' in body ||
    'blindInterval' in body ||
    'startsAt' in body;
  if (!hasField) {
    return {
      ok: false,
      message:
        'At least one updatable field is required: name, description, maxPlayers, startingChips, smallBlind, bigBlind, blindInterval, startsAt',
    };
  }
  const merged = {
    name: fields.name ?? current.name,
    description: fields.description !== undefined ? fields.description : current.description,
    maxPlayers: fields.maxPlayers ?? current.maxPlayers,
    startingChips: fields.startingChips ?? current.startingChips,
    smallBlind: fields.smallBlind ?? current.smallBlind,
    bigBlind: fields.bigBlind ?? current.bigBlind,
    blindInterval: fields.blindInterval ?? current.blindInterval,
    startsAt: fields.startsAt !== undefined ? fields.startsAt : current.startsAt,
  };
  const checked = validateConfig(merged);
  if (!checked.ok) return checked;
  const patch: TournamentPatch = {};
  if ('name' in body) patch.name = (merged.name as string).trim();
  if ('description' in body) {
    patch.description = merged.description === null ? null : (merged.description as string).trim();
  }
  if (fields.maxPlayers !== undefined) patch.maxPlayers = merged.maxPlayers;
  if (fields.startingChips !== undefined) patch.startingChips = merged.startingChips;
  if (fields.smallBlind !== undefined) patch.smallBlind = merged.smallBlind;
  if (fields.bigBlind !== undefined) patch.bigBlind = merged.bigBlind;
  if (fields.blindInterval !== undefined) patch.blindInterval = merged.blindInterval;
  if (fields.startsAt !== undefined) patch.startsAt = merged.startsAt;
  return { ok: true, patch };
}

type ParsedFields = {
  name?: string;
  description?: string | null;
  maxPlayers?: number;
  startingChips?: number;
  smallBlind?: number;
  bigBlind?: number;
  blindInterval?: number;
  startsAt?: Date | null;
};

/**
 * Shared field parsing for create + patch: type-checks each present field
 * and normalises `startsAt` to a `Date` (or `null` to clear it). Range and
 * cross-field checks live in `validateConfig`, which runs on merged values.
 */
function parseTournamentFields(
  body: Record<string, unknown>,
): { ok: true; fields: ParsedFields } | { ok: false; message: string } {
  const fields: ParsedFields = {};
  if ('name' in body) {
    if (typeof body['name'] !== 'string') {
      return { ok: false, message: 'name must be a string' };
    }
    fields.name = body['name'];
  }
  if ('description' in body) {
    const value = body['description'];
    if (value !== null && typeof value !== 'string') {
      return { ok: false, message: 'description must be null or a string' };
    }
    fields.description = value as string | null;
  }
  for (const key of ['maxPlayers', 'startingChips', 'smallBlind', 'bigBlind', 'blindInterval'] as const) {
    if (key in body) {
      if (typeof body[key] !== 'number') {
        return { ok: false, message: `${key} must be a number` };
      }
      fields[key] = body[key] as number;
    }
  }
  if ('startsAt' in body) {
    const value = body['startsAt'];
    if (value === null) {
      fields.startsAt = null;
    } else if (typeof value === 'string' && value.trim().length > 0 && !Number.isNaN(Date.parse(value))) {
      fields.startsAt = new Date(value);
    } else {
      return { ok: false, message: 'startsAt must be null or a valid ISO-8601 date string' };
    }
  }
  return { ok: true, fields };
}

export class InMemoryTournamentStore implements TournamentStore {
  private byId = new Map<string, TournamentRecord>();

  async create(input: TournamentCreateInput): Promise<TournamentRecord> {
    const record: TournamentRecord = {
      id: randomUUID(),
      name: input.name,
      description: input.description,
      status: 'DRAFT',
      maxPlayers: input.maxPlayers,
      startingChips: input.startingChips,
      smallBlind: input.smallBlind,
      bigBlind: input.bigBlind,
      blindInterval: input.blindInterval,
      startsAt: input.startsAt,
      blindClockStartedAt: null,
      pausedAt: null,
      pausedDurationMs: 0,
      createdById: input.createdById,
      createdAt: new Date(),
    };
    this.byId.set(record.id, record);
    return record;
  }

  async findById(id: string): Promise<TournamentRecord | null> {
    return this.byId.get(id) ?? null;
  }

  async listAll(): Promise<TournamentRecord[]> {
    return [...this.byId.values()].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }

  async update(id: string, patch: TournamentPatch): Promise<TournamentRecord | null> {
    const record = this.byId.get(id);
    if (!record) return null;
    if (patch.name !== undefined) record.name = patch.name;
    if (patch.description !== undefined) record.description = patch.description;
    if (patch.maxPlayers !== undefined) record.maxPlayers = patch.maxPlayers;
    if (patch.startingChips !== undefined) record.startingChips = patch.startingChips;
    if (patch.smallBlind !== undefined) record.smallBlind = patch.smallBlind;
    if (patch.bigBlind !== undefined) record.bigBlind = patch.bigBlind;
    if (patch.blindInterval !== undefined) record.blindInterval = patch.blindInterval;
    if (patch.startsAt !== undefined) record.startsAt = patch.startsAt;
    return record;
  }

  async updateStatus(id: string, status: TournamentStatus): Promise<TournamentRecord | null> {
    const record = this.byId.get(id);
    if (!record) return null;
    record.status = status;
    return record;
  }

  async updateBlindClock(id: string, patch: BlindClockPatch): Promise<TournamentRecord | null> {
    const record = this.byId.get(id);
    if (!record) return null;
    if (patch.blindClockStartedAt !== undefined) record.blindClockStartedAt = patch.blindClockStartedAt;
    if (patch.pausedAt !== undefined) record.pausedAt = patch.pausedAt;
    if (patch.pausedDurationMs !== undefined) record.pausedDurationMs = patch.pausedDurationMs;
    return record;
  }
}
