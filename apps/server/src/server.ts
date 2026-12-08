import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { balanceTables, publicHandView, type Card } from '@company-poker-club/poker-engine';
import type { Server as SocketServer } from 'socket.io';
import type { AuditLogEntry, AuditLogStore } from './audit.ts';
import { bearerToken, isWhitelisted, signJwt, verifyJwt, type AuthConfig } from './auth.ts';
import {
  InMemoryBlackjackTableStore,
  toPublicBlackjackHand,
  toPublicBlackjackHandDetail,
  toPublicBlackjackHistoryEntry,
  toPublicBlackjackTable,
  validateBlackjackTableCreate,
  validateChipAmount,
  zeroBlackjackPoints,
  type BlackjackHandDetail,
  type BlackjackHandHistoryEntry,
  type BlackjackTableRecord,
  type BlackjackTableStore,
} from './blackjack.ts';
import { computeBlindClock, toPublicBlindClock } from './blind-clock.ts';
import type { ChatMuteStore, ChatRateLimiter, ChatStore } from './chat.ts';
import { corsHeadersForOrigin, corsPreflightHeaders, DEFAULT_ALLOWED_ORIGINS } from './cors.ts';
import { createGateway, type BlackjackGatewayEvents } from './gateway.ts';
import { InMemoryGameStateStore, type GameStateStore } from './game-state.ts';
import {
  toPublicRegistration,
  type RegistrationStore,
} from './registrations.ts';
import {
  aggregateLeaderboard,
  blackjackLeaderboard,
  InMemoryTournamentResultStore,
  isMonthKey,
  monthKeyOf,
  tournamentLeaderboard,
  type LeaderboardProfile,
  type TournamentEliminationStore,
  type TournamentResultStore,
} from './results.ts';
import {
  toPublicTable,
  type TableRecord,
  type TableStore,
} from './tables.ts';
import {
  toPublicTournament,
  validateTournamentCreate,
  validateTournamentPatch,
  type TournamentStore,
} from './tournaments.ts';
import {
  deriveFullName,
  toPublicProfile,
  toPublicUser,
  type ProfilePatch,
  type PublicProfile,
  type UserRecord,
  type UserStatus,
  type UserStore,
  type WalletStore,
} from './users.ts';

/**
 * AUTH-01 — HTTP surface (PRD §Module 01, docs/api-contract.md).
 *
 * `createAppServer` is a factory so tests can run the real HTTP stack
 * against an in-memory user store; `index.ts` wires the Prisma store.
 * Error shape follows the API contract: `{ "error": "<code>", "message": "..." }`.
 */

export interface AppConfig {
  auth: AuthConfig;
  users: UserStore;
  /** AUTH-03 — admin actions (disable/enable) are written to the audit log. */
  audit: AuditLogStore;
  /** TRN-01 — admin tournament CRUD. */
  tournaments: TournamentStore;
  /** TRN-02 — tournament registration (once per user). */
  registrations: RegistrationStore;
  /** TRN-04 — poker tables created at tournament start. */
  tables: TableStore;
  /**
   * WS-01 — live hands per table for the Socket.IO gateway. Optional:
   * a fresh in-memory store is created when omitted. Tests pass their
   * own store so they can seed a hand and assert on the snapshot.
   */
  gameStates?: GameStateStore;
  /**
   * WS-03 — gateway timing overrides (tests only): grace after a
   * disconnect and turn length in ms. Production uses the defaults
   * (60s grace, 20s turn).
   */
  reconnectGraceMs?: number;
  turnTimeoutMs?: number;
  /**
   * CHAT-02 — chat moderation stores for the gateway (tests only):
   * a fresh in-memory store/limiter is created when omitted. Tests
   * inject a failing chat store to prove a dead chat path never
   * blocks the game, and a clock-controlled limiter/mute store.
   */
  chat?: ChatStore;
  chatMutes?: ChatMuteStore;
  chatRateLimiter?: ChatRateLimiter;
  /**
   * LB-01 — tournament results + elimination order for the gateway
   * (tests only): fresh in-memory stores are created when omitted.
   * Production wires the Prisma result store (`index.ts`); the
   * elimination order stays in memory (see `results.ts`).
   */
  results?: TournamentResultStore;
  eliminations?: TournamentEliminationStore;
  /**
   * XB-03 — free-play blackjack tables (tests only): a fresh in-memory
   * store is created when omitted. Production wires the Prisma store
   * (`index.ts`). The in-memory store moves chips through
   * `blackjackWallets` (defaults to the `users` store, which implements
   * `WalletStore`); the Prisma store moves them inside its own
   * transaction and ignores this.
   */
  blackjack?: BlackjackTableStore;
  blackjackWallets?: WalletStore;
  /**
   * XB-04 — blackjack WS timers (tests only): the betting window and
   * the hit/stand turn length (defaults 20s each, see
   * `blackjack-game.ts`), plus a shoe factory for deterministic hands
   * in tests. Production uses the defaults and a shuffled shoe.
   */
  blackjackBettingTimeoutMs?: number;
  blackjackTurnTimeoutMs?: number;
  blackjackDeck?: () => Card[];
  /**
   * CORS allowlist (issue #58) shared by the REST API and the gateway:
   * only these origins get `Access-Control-Allow-Origin` / a WS
   * handshake. Defaults to `DEFAULT_ALLOWED_ORIGINS` (the local web
   * app on :3000) when omitted; production passes the resolved
   * `CORS_ALLOWED_ORIGINS` env list via `index.ts`.
   */
  corsAllowedOrigins?: string[];
}

const MAX_JSON_BODY_BYTES = 64 * 1024;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_FULL_NAME_LENGTH = 100;
const MAX_NICKNAME_LENGTH = 30;
const MAX_DEPARTMENT_LENGTH = 100;
const MAX_AVATAR_URL_LENGTH = 2048;
const MAX_ADMIN_LIST_LIMIT = 100;
const DEFAULT_ADMIN_LIST_LIMIT = 100;
const MAX_TOURNAMENT_LIST_LIMIT = 100;
const DEFAULT_TOURNAMENT_LIST_LIMIT = 100;

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

type PatchValidation = { ok: true; patch: ProfilePatch } | { ok: false; message: string };

/**
 * AUTH-02 — validate a profile patch. Only `fullName`, `nickname`,
 * `avatarUrl` and `department` are updatable; `email`, `role`, `status`,
 * `id` and `createdAt` in the body are ignored (email is immutable).
 * `null` clears an optional field; `undefined` (absent key) leaves it.
 */
function validateProfilePatch(body: Record<string, unknown>): PatchValidation {
  const patch: ProfilePatch = {};
  let hasField = false;
  if ('fullName' in body) {
    hasField = true;
    const value = body['fullName'];
    if (
      typeof value !== 'string' ||
      value.trim().length === 0 ||
      value.trim().length > MAX_FULL_NAME_LENGTH
    ) {
      return { ok: false, message: 'fullName must be a non-empty string of at most 100 characters' };
    }
    patch.fullName = value.trim();
  }
  if ('nickname' in body) {
    hasField = true;
    const value = body['nickname'];
    if (value === null) {
      patch.nickname = null;
    } else if (
      typeof value === 'string' &&
      value.trim().length >= 1 &&
      value.trim().length <= MAX_NICKNAME_LENGTH
    ) {
      patch.nickname = value.trim();
    } else {
      return { ok: false, message: 'nickname must be null or a string of 1-30 characters' };
    }
  }
  if ('avatarUrl' in body) {
    hasField = true;
    const value = body['avatarUrl'];
    if (value === null) {
      patch.avatarUrl = null;
    } else if (
      typeof value === 'string' &&
      value.trim().length >= 1 &&
      value.trim().length <= MAX_AVATAR_URL_LENGTH &&
      isHttpUrl(value.trim())
    ) {
      patch.avatarUrl = value.trim();
    } else {
      return { ok: false, message: 'avatarUrl must be null or a valid http(s) URL of at most 2048 characters' };
    }
  }
  if ('department' in body) {
    hasField = true;
    const value = body['department'];
    if (value === null) {
      patch.department = null;
    } else if (
      typeof value === 'string' &&
      value.trim().length >= 1 &&
      value.trim().length <= MAX_DEPARTMENT_LENGTH
    ) {
      patch.department = value.trim();
    } else {
      return { ok: false, message: 'department must be null or a string of 1-100 characters' };
    }
  }
  if (!hasField) {
    return {
      ok: false,
      message: 'At least one updatable field is required: fullName, nickname, avatarUrl, department',
    };
  }
  return { ok: true, patch };
}

/** Resolve the Bearer JWT to the calling user, or `null` when unauthenticated. */
async function authenticate(
  req: IncomingMessage,
  users: UserStore,
  jwtSecret: string,
): Promise<UserRecord | null> {
  const token = bearerToken(req.headers.authorization);
  const payload = token ? verifyJwt(token, jwtSecret) : null;
  if (!payload) return null;
  const user = await users.findById(payload.sub);
  // QA-03 — a disabled account's token stops working immediately: the
  // JWT alone is not enough, the account must still be ACTIVE. Without
  // this check a token issued before the disable stayed valid for its
  // full 24h lifetime (login already refused, but every other endpoint
  // and the WS gateway kept accepting it).
  if (!user || user.status === 'DISABLED') return null;
  return user;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

/**
 * LB-02 — resolve the public profile (name, avatar, department) of every
 * user behind a set of result rows. Users with no row anymore (deleted
 * after their results were recorded — the FK prevents this in Prisma,
 * but the in-memory store has no FK) are left out; the aggregation
 * functions skip results without a profile.
 */
async function leaderboardProfiles(
  users: UserStore,
  userIds: readonly string[],
): Promise<Map<string, LeaderboardProfile>> {
  const profiles = new Map<string, LeaderboardProfile>();
  for (const userId of new Set(userIds)) {
    const user = await users.findById(userId);
    if (user) {
      profiles.set(userId, {
        userId,
        fullName: user.fullName,
        nickname: user.nickname,
        avatarUrl: user.avatarUrl,
        department: user.department,
      });
    }
  }
  return profiles;
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > MAX_JSON_BODY_BYTES) {
      throw Object.assign(new Error('request body too large'), { status: 413 });
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (text.trim().length === 0) return {};
  return JSON.parse(text);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function createAppServer(config: AppConfig): Server {
  const { auth, users, audit, tournaments, registrations, tables } = config;
  const gameStates = config.gameStates ?? new InMemoryGameStateStore();
  /**
   * ADMIN-01 — the Socket.IO server behind the gateway, kept so the
   * admin overview can count who is online right now. Assigned below
   * when the gateway is created (synchronously, before this factory
   * returns), so every request handler sees it.
   */
  let gatewayIo: SocketServer | null = null;

  /** ADMIN-01 — distinct user ids behind the currently connected sockets. */
  function onlineUserIds(): string[] {
    if (!gatewayIo) return [];
    const ids = new Set<string>();
    for (const socket of gatewayIo.sockets.sockets.values()) {
      const userId = (socket.data as { userId?: unknown }).userId;
      if (typeof userId === 'string') ids.add(userId);
    }
    return [...ids].sort();
  }

  /** ADMIN-01 — an audit row with the actor's public profile attached. */
  async function enrichAuditEntry(entry: AuditLogEntry): Promise<Record<string, unknown>> {
    const actor = entry.actorId === 'system' ? null : await users.findById(entry.actorId);
    return {
      id: entry.id,
      actorId: entry.actorId,
      actor: actor ? toPublicProfile(actor) : null,
      action: entry.action,
      entity: entry.entity,
      entityId: entry.entityId,
      detail: entry.detail,
      createdAt: entry.createdAt.toISOString(),
    };
  }

  /** ADMIN-01 — a table with each seat's public profile attached. */
  async function enrichTable(table: TableRecord): Promise<Record<string, unknown>> {
    const publicTable = toPublicTable(table);
    const seats: Array<Record<string, unknown>> = [];
    for (const seat of publicTable.seats) {
      const player = await users.findById(seat.userId);
      seats.push({ ...seat, user: player ? toPublicProfile(player) : null });
    }
    return { ...publicTable, seats };
  }

  /**
   * ADMIN-01 — the live hand at a table, reduced to what an admin
   * needs to see on the dashboard: phase, pot, board size, how many
   * are still in, and whose turn it is. Built from the *public* hand
   * view, so no hole cards (and never the deck) can leak through it.
   * A hand that already finished (`hand-completed`) stays in the game
   * state store until the next hand is dealt — the table UI needs it
   * for the results banner — but it is not a live hand, so the
   * overview reports `hand: null` between hands (QA ADMIN-01).
   */
  function liveHandSummary(tableId: string): Record<string, unknown> | null {
    const hand = gameStates.getHand(tableId);
    if (!hand) return null;
    const view = publicHandView(hand);
    if (view.phase === 'hand-completed') return null;
    return {
      phase: view.phase,
      handNumber: view.handNumber,
      pot: view.pot,
      boardCards: view.board.length,
      playersActive: view.players.filter((player) => !player.folded).length,
      playersAllIn: view.players.filter((player) => player.allIn).length,
      toActPlayerId: view.toActPlayerId,
    };
  }

  /**
   * ADMIN-01 — statuses whose tournaments have tables in play. A
   * tournament has tables from STARTING on; COMPLETED/CANCELLED (and
   * the pre-start statuses) have no live tables to show.
   */
  const LIVE_TOURNAMENT_STATUSES = new Set(['STARTING', 'IN_PROGRESS', 'PAUSED']);
  /**
   * LB-02 — one shared result store for the gateway (LB-01 records
   * results here) and the leaderboard routes below. Creating it here —
   * like `gameStates` — instead of once per request is what makes the
   * HTTP board see the results the gateway just recorded when the
   * caller did not inject a store.
   */
  const results = config.results ?? new InMemoryTournamentResultStore();
  /**
   * XB-03 — the blackjack store for the routes below. The in-memory
   * default moves chips through the `users` store (both user stores
   * implement `WalletStore`); a caller that injects a bare `UserStore`
   * test double can pass `blackjackWallets` explicitly instead.
   */
  const blackjack: BlackjackTableStore =
    config.blackjack ??
    new InMemoryBlackjackTableStore(
      config.blackjackWallets ?? (users as unknown as WalletStore),
    );

  /**
   * XB-04 — the REST ↔ WS seam for blackjack: the gateway fills in
   * `onBlackjackBetPlaced` when it starts (see `gateway.ts`), and the
   * bet route below calls it after a successful bet so the 20s
   * betting timer arms even when nobody has joined the table's WS
   * room yet.
   */
  const blackjackEvents: BlackjackGatewayEvents = {};

  /** XB-03 — a blackjack table with each seat's public profile attached. */
  async function enrichBlackjackTable(table: BlackjackTableRecord): Promise<Record<string, unknown>> {
    const publicTable = toPublicBlackjackTable(table);
    const seats: Array<Record<string, unknown>> = [];
    for (const seat of publicTable.seats) {
      const player = await users.findById(seat.userId);
      seats.push({ ...seat, user: player ? toPublicProfile(player) : null });
    }
    return { ...publicTable, seats };
  }

  /** XB-06 — a history entry with the dealer + each player's profile attached. */
  async function enrichBlackjackHistoryEntry(
    entry: BlackjackHandHistoryEntry,
  ): Promise<Record<string, unknown>> {
    const base = toPublicBlackjackHistoryEntry(entry);
    const dealer = await users.findById(entry.dealerUserId);
    const players: Array<Record<string, unknown>> = [];
    for (const player of entry.players) {
      const user = await users.findById(player.userId);
      players.push({ ...player, user: user ? toPublicProfile(user) : null });
    }
    return { ...base, dealer: dealer ? toPublicProfile(dealer) : null, players };
  }

  /** XB-06 — a hand detail with profiles on the dealer, the players and the action log. */
  async function enrichBlackjackHandDetail(
    entry: BlackjackHandDetail,
  ): Promise<Record<string, unknown>> {
    const base = await enrichBlackjackHistoryEntry(entry);
    const actions: Array<Record<string, unknown>> = [];
    for (const action of (toPublicBlackjackHandDetail(entry).actions as Array<Record<string, unknown>>)) {
      const user = await users.findById(action.userId as string);
      actions.push({ ...action, user: user ? toPublicProfile(user) : null });
    }
    return { ...base, actions };
  }

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

      // CORS (issue #58) — one allowlist for REST and the gateway
      // (see `cors.ts`). An allowed browser origin gets
      // `Access-Control-Allow-Origin` (echoed) + credentials; any other
      // origin gets no CORS headers, so the browser blocks the
      // response. A request with no `Origin` header is not a browser
      // cross-origin request and passes through untouched. Preflight
      // is answered here so OPTIONS never reaches the routes below.
      const allowedOrigins = config.corsAllowedOrigins ?? [...DEFAULT_ALLOWED_ORIGINS];
      const requestOrigin = req.headers.origin;
      if (req.method === 'OPTIONS') {
        const preflight = corsPreflightHeaders(requestOrigin, allowedOrigins);
        res.writeHead(204, preflight ?? {});
        res.end();
        return;
      }
      const corsHeaders = corsHeadersForOrigin(requestOrigin, allowedOrigins);
      if (corsHeaders !== null) {
        for (const [name, value] of Object.entries(corsHeaders)) res.setHeader(name, value);
      }

      if (req.method === 'GET' && url.pathname === '/health') {
        sendJson(res, 200, { status: 'ok', service: 'company-poker-club', version: '0.1.0' });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/') {
        sendJson(res, 200, {
          service: 'company-poker-club',
          docs: 'See docs/api-contract.md for the full API surface.',
        });
        return;
      }

      // POST /api/auth/login — company-email whitelist login, issues a JWT.
      if (req.method === 'POST' && url.pathname === '/api/auth/login') {
        let body: unknown;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          const status = (err as { status?: number }).status ?? 400;
          sendJson(res, status, {
            error: 'invalid_json',
            message: status === 413 ? 'Request body too large' : 'Request body must be valid JSON',
          });
          return;
        }
        if (!isRecord(body)) {
          sendJson(res, 400, { error: 'validation_error', message: 'Request body must be a JSON object' });
          return;
        }
        const email = typeof body['email'] === 'string' ? body['email'].trim() : '';
        const fullName = typeof body['fullName'] === 'string' ? body['fullName'] : undefined;
        if (!EMAIL_RE.test(email)) {
          sendJson(res, 400, { error: 'validation_error', message: 'A valid email is required' });
          return;
        }
        if (!isWhitelisted(email, auth.allowedEmails)) {
          sendJson(res, 403, {
            error: 'not_whitelisted',
            message: 'This email is not whitelisted for Company Poker Club',
          });
          return;
        }
        let user = await users.findByEmail(email);
        if (!user) {
          user = await users.create({ email, fullName: deriveFullName(email, fullName) });
        }
        if (user.status === 'DISABLED') {
          sendJson(res, 403, { error: 'account_disabled', message: 'This account is disabled' });
          return;
        }
        const token = signJwt(
          { sub: user.id, email: user.email, role: user.role },
          auth.jwtSecret,
          auth.jwtExpiresInSeconds,
        );
        sendJson(res, 200, { token, user: toPublicUser(user) });
        return;
      }

      // GET /api/users/me — requires a valid Bearer JWT.
      if (req.method === 'GET' && url.pathname === '/api/users/me') {
        const user = await authenticate(req, users, auth.jwtSecret);
        if (!user) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        sendJson(res, 200, toPublicUser(user));
        return;
      }

      // PATCH /api/users/me — AUTH-02: update the caller's own profile.
      // Email is immutable: an `email` field in the body is ignored.
      if (req.method === 'PATCH' && url.pathname === '/api/users/me') {
        const user = await authenticate(req, users, auth.jwtSecret);
        if (!user) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        let body: unknown;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          const status = (err as { status?: number }).status ?? 400;
          sendJson(res, status, {
            error: 'invalid_json',
            message: status === 413 ? 'Request body too large' : 'Request body must be valid JSON',
          });
          return;
        }
        if (!isRecord(body)) {
          sendJson(res, 400, { error: 'validation_error', message: 'Request body must be a JSON object' });
          return;
        }
        const validated = validateProfilePatch(body);
        if (!validated.ok) {
          sendJson(res, 400, { error: 'validation_error', message: validated.message });
          return;
        }
        const updated = await users.updateProfile(user.id, validated.patch);
        if (!updated) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        sendJson(res, 200, toPublicUser(updated));
        return;
      }

      // GET /api/admin/users — AUTH-03: admin-only user list (paginated).
      // Returns the full user shape (incl. email + status) so an admin can
      // manage accounts; players must use GET /api/users/:id instead.
      if (req.method === 'GET' && url.pathname === '/api/admin/users') {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        if (caller.role !== 'ADMIN') {
          sendJson(res, 403, { error: 'forbidden', message: 'Admin role is required' });
          return;
        }
        const limitRaw = url.searchParams.get('limit');
        const offsetRaw = url.searchParams.get('offset');
        const limit = limitRaw === null ? DEFAULT_ADMIN_LIST_LIMIT : Number(limitRaw);
        const offset = offsetRaw === null ? 0 : Number(offsetRaw);
        if (
          !Number.isInteger(limit) ||
          limit < 1 ||
          limit > MAX_ADMIN_LIST_LIMIT ||
          !Number.isInteger(offset) ||
          offset < 0
        ) {
          sendJson(res, 400, {
            error: 'validation_error',
            message: 'limit must be an integer between 1 and 100 and offset a non-negative integer',
          });
          return;
        }
        const all = await users.listAll();
        const page = all.slice(offset, offset + limit);
        sendJson(res, 200, { users: page.map(toPublicUser), total: all.length });
        return;
      }

      // PATCH /api/admin/users/:id/status — AUTH-03: admin disable/enable.
      // A status change is written to `audit_logs` (action `user.disable` /
      // `user.enable`, entity `User`); a no-op (same status) returns 200
      // without a new audit row. An admin cannot disable their own account.
      const adminStatusMatch =
        req.method === 'PATCH' ? /^\/api\/admin\/users\/([^/]+)\/status$/.exec(url.pathname) : null;
      if (adminStatusMatch) {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        if (caller.role !== 'ADMIN') {
          sendJson(res, 403, { error: 'forbidden', message: 'Admin role is required' });
          return;
        }
        let body: unknown;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          const status = (err as { status?: number }).status ?? 400;
          sendJson(res, status, {
            error: 'invalid_json',
            message: status === 413 ? 'Request body too large' : 'Request body must be valid JSON',
          });
          return;
        }
        if (!isRecord(body)) {
          sendJson(res, 400, { error: 'validation_error', message: 'Request body must be a JSON object' });
          return;
        }
        const status = body['status'];
        if (status !== 'ACTIVE' && status !== 'DISABLED') {
          sendJson(res, 400, {
            error: 'validation_error',
            message: 'status must be ACTIVE or DISABLED',
          });
          return;
        }
        const targetId = adminStatusMatch[1]!;
        if (targetId === caller.id && status === 'DISABLED') {
          sendJson(res, 403, {
            error: 'cannot_disable_self',
            message: 'An admin cannot disable their own account',
          });
          return;
        }
        const target = await users.findById(targetId);
        if (!target) {
          sendJson(res, 404, { error: 'not_found', message: 'User not found' });
          return;
        }
        if (target.status === status) {
          sendJson(res, 200, toPublicUser(target));
          return;
        }
        // Capture the old status first: `target` may alias the stored
        // record (in-memory store mutates in place), so reading
        // `target.status` after the update would give the new status.
        const previousStatus = target.status;
        const updated = await users.updateStatus(targetId, status as UserStatus);
        if (!updated) {
          sendJson(res, 404, { error: 'not_found', message: 'User not found' });
          return;
        }
        await audit.write({
          actorId: caller.id,
          action: status === 'DISABLED' ? 'user.disable' : 'user.enable',
          entity: 'User',
          entityId: targetId,
          detail: { previousStatus, newStatus: status },
        });
        sendJson(res, 200, toPublicUser(updated));
        return;
      }

      // POST /api/tournaments — TRN-01: admin creates a tournament.
      // Omitted config fields fall back to the PRD §Module 02 defaults
      // (max 20 players, 10,000 chips, blinds 50/100, 10-min levels).
      // Created in status DRAFT; `createdById` is the calling admin.
      if (req.method === 'POST' && url.pathname === '/api/tournaments') {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        if (caller.role !== 'ADMIN') {
          sendJson(res, 403, { error: 'forbidden', message: 'Admin role is required' });
          return;
        }
        let body: unknown;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          const status = (err as { status?: number }).status ?? 400;
          sendJson(res, status, {
            error: 'invalid_json',
            message: status === 413 ? 'Request body too large' : 'Request body must be valid JSON',
          });
          return;
        }
        if (!isRecord(body)) {
          sendJson(res, 400, { error: 'validation_error', message: 'Request body must be a JSON object' });
          return;
        }
        const validated = validateTournamentCreate(body);
        if (!validated.ok) {
          sendJson(res, 400, { error: 'validation_error', message: validated.message });
          return;
        }
        const created = await tournaments.create({ ...validated.input, createdById: caller.id });
        // QA-03 — creating a tournament is an admin game-state change:
        // it gets an audit row like start/pause/cancel do.
        await audit.write({
          actorId: caller.id,
          action: 'tournament.create',
          entity: 'Tournament',
          entityId: created.id,
          detail: { name: created.name },
        });
        sendJson(res, 201, toPublicTournament(created));
        return;
      }

      // GET /api/tournaments — TRN-01: paginated list, oldest first.
      // Any authenticated user may list tournaments (players need it to
      // browse and register in TRN-02).
      if (req.method === 'GET' && url.pathname === '/api/tournaments') {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        const limitRaw = url.searchParams.get('limit');
        const offsetRaw = url.searchParams.get('offset');
        const limit = limitRaw === null ? DEFAULT_TOURNAMENT_LIST_LIMIT : Number(limitRaw);
        const offset = offsetRaw === null ? 0 : Number(offsetRaw);
        if (
          !Number.isInteger(limit) ||
          limit < 1 ||
          limit > MAX_TOURNAMENT_LIST_LIMIT ||
          !Number.isInteger(offset) ||
          offset < 0
        ) {
          sendJson(res, 400, {
            error: 'validation_error',
            message: 'limit must be an integer between 1 and 100 and offset a non-negative integer',
          });
          return;
        }
        const all = await tournaments.listAll();
        const page = all.slice(offset, offset + limit);
        sendJson(res, 200, { tournaments: page.map(toPublicTournament), total: all.length });
        return;
      }

      // GET /api/tournaments/:id — TRN-01: one tournament, any
      // authenticated user; unknown id → 404.
      const tournamentIdMatch =
        req.method === 'GET' ? /^\/api\/tournaments\/([^/]+)$/.exec(url.pathname) : null;
      if (tournamentIdMatch) {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        const tournament = await tournaments.findById(tournamentIdMatch[1]!);
        if (!tournament) {
          sendJson(res, 404, { error: 'not_found', message: 'Tournament not found' });
          return;
        }
        sendJson(res, 200, toPublicTournament(tournament));
        return;
      }

      // GET /api/tournaments/:id/leaderboard — LB-02: this tournament's
      // final standings (LB-01 result rows, best rank first), each entry
      // enriched with the player's display name, avatar and department.
      // Any authenticated user; unknown id → 404. A tournament that has
      // not completed yet has no results: `completed: false` and an empty
      // `entries` list (live chip standings are not a leaderboard — the
      // board only ever shows recorded, final results).
      const tournamentLeaderboardMatch =
        req.method === 'GET' ? /^\/api\/tournaments\/([^/]+)\/leaderboard$/.exec(url.pathname) : null;
      if (tournamentLeaderboardMatch) {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer <redacted> is required' });
          return;
        }
        const tournament = await tournaments.findById(tournamentLeaderboardMatch[1]!);
        if (!tournament) {
          sendJson(res, 404, { error: 'not_found', message: 'Tournament not found' });
          return;
        }
        const rows = await results.listByTournament(tournament.id);
        const profiles = await leaderboardProfiles(
          users,
          rows.map((row) => row.userId),
        );
        sendJson(res, 200, {
          tournament: toPublicTournament(tournament),
          completed: tournament.status === 'COMPLETED' && rows.length > 0,
          entries: tournamentLeaderboard(rows, profiles),
        });
        return;
      }

      // GET /api/leaderboard/global — LB-02: the global board, aggregated
      // across every completed tournament (PRD §5.3 Screen 5, "All Time
      // Ranking" tab). `?month=YYYY-MM` narrows to the tournaments that
      // completed in that month ("Monthly Ranking" tab); an invalid month
      // → 400 `validation_error`. `?department=X` keeps only players of
      // that department (case-insensitive exact match); `departments`
      // lists every department present on the unfiltered board so the
      // client can offer it as a filter without a second call. Any
      // authenticated user.
      if (req.method === 'GET' && url.pathname === '/api/leaderboard/global') {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer <redacted> is required' });
          return;
        }
        const monthRaw = url.searchParams.get('month');
        const month = monthRaw === null || monthRaw === '' ? null : monthRaw;
        if (month !== null && !isMonthKey(month)) {
          sendJson(res, 400, {
            error: 'validation_error',
            message: 'month must be YYYY-MM with a month from 01 to 12',
          });
          return;
        }
        const departmentRaw = url.searchParams.get('department');
        const department =
          departmentRaw === null || departmentRaw.trim() === '' ? null : departmentRaw.trim();
        const allRows = await results.listAllResults();
        const rows =
          month === null ? allRows : allRows.filter((row) => monthKeyOf(row.createdAt) === month);
        const profiles = await leaderboardProfiles(
          users,
          rows.map((row) => row.userId),
        );
        const entries = aggregateLeaderboard(rows, profiles);
        const departments = [...new Set(entries.map((entry) => entry.department).filter((d) => d !== null))].sort(
          (a, b) => a!.localeCompare(b!),
        );
        const filtered =
          department === null
            ? entries
            : entries.filter(
                (entry) => entry.department !== null && entry.department.toLowerCase() === department.toLowerCase(),
              );
        sendJson(res, 200, {
          scope: month === null ? 'all-time' : 'monthly',
          month,
          department,
          departments,
          entries: filtered,
        });
        return;
      }

      // GET /api/admin/overview — ADMIN-01: everything the admin
      // dashboard needs in one call: employee totals, who is online
      // right now (distinct users behind the connected sockets),
      // tournament counts by status, the most recent tournaments, the
      // live tables of every tournament in play (seats + a hand
      // summary with no hole cards), and the latest audit rows.
      // Admin-only: anonymous → 401, player → 403.
      if (req.method === 'GET' && url.pathname === '/api/admin/overview') {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        if (caller.role !== 'ADMIN') {
          sendJson(res, 403, { error: 'forbidden', message: 'Admin role is required' });
          return;
        }
        const allUsers = await users.listAll();
        const onlineIds = onlineUserIds();
        const onlineUsers: PublicProfile[] = [];
        for (const id of onlineIds) {
          const user = await users.findById(id);
          if (user) onlineUsers.push(toPublicProfile(user));
        }
        const allTournaments = await tournaments.listAll();
        const byStatus: Record<string, number> = {};
        let activeCount = 0;
        let completedCount = 0;
        for (const tournament of allTournaments) {
          byStatus[tournament.status] = (byStatus[tournament.status] ?? 0) + 1;
          if (LIVE_TOURNAMENT_STATUSES.has(tournament.status)) activeCount++;
          if (tournament.status === 'COMPLETED') completedCount++;
        }
        const recentTournaments = [...allTournaments]
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          .slice(0, 20);
        const liveTables: Array<Record<string, unknown>> = [];
        for (const tournament of allTournaments) {
          if (!LIVE_TOURNAMENT_STATUSES.has(tournament.status)) continue;
          const stored = await tables.listByTournament(tournament.id);
          for (const table of stored) {
            liveTables.push({
              tournament: toPublicTournament(tournament),
              table: await enrichTable(table),
              hand: liveHandSummary(table.id),
            });
          }
        }
        const recent = await audit.list(20);
        const recentAudit: Array<Record<string, unknown>> = [];
        for (const entry of recent) recentAudit.push(await enrichAuditEntry(entry));
        sendJson(res, 200, {
          employees: {
            total: allUsers.length,
            active: allUsers.filter((user) => user.status === 'ACTIVE').length,
            disabled: allUsers.filter((user) => user.status === 'DISABLED').length,
          },
          online: { count: onlineUsers.length, users: onlineUsers },
          tournaments: {
            total: allTournaments.length,
            active: activeCount,
            completed: completedCount,
            byStatus,
          },
          recentTournaments: recentTournaments.map(toPublicTournament),
          liveTables,
          recentAudit,
        });
        return;
      }

      // GET /api/admin/audit-log — ADMIN-01: the game log, newest
      // first, paginated (`?limit=` 1–100, default 20; `?offset=`,
      // default 0). Each entry carries its actor's public profile
      // (`null` for the `system` actor). Admin-only.
      if (req.method === 'GET' && url.pathname === '/api/admin/audit-log') {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        if (caller.role !== 'ADMIN') {
          sendJson(res, 403, { error: 'forbidden', message: 'Admin role is required' });
          return;
        }
        const limitRaw = url.searchParams.get('limit');
        const offsetRaw = url.searchParams.get('offset');
        const limit = limitRaw === null ? 20 : Number(limitRaw);
        const offset = offsetRaw === null ? 0 : Number(offsetRaw);
        if (
          !Number.isInteger(limit) ||
          limit < 1 ||
          limit > 100 ||
          !Number.isInteger(offset) ||
          offset < 0
        ) {
          sendJson(res, 400, {
            error: 'validation_error',
            message: 'limit must be an integer between 1 and 100 and offset a non-negative integer',
          });
          return;
        }
        const entries = await audit.list(limit, offset);
        const total = await audit.count();
        const enriched: Array<Record<string, unknown>> = [];
        for (const entry of entries) enriched.push(await enrichAuditEntry(entry));
        sendJson(res, 200, { entries: enriched, total, limit, offset });
        return;
      }

      // GET /api/admin/tournaments/:id/history — ADMIN-01: one
      // tournament's history for the dashboard: the tournament, its
      // final standings (empty + `completed: false` while it has not
      // finished), its tables with seats, and the audit rows about
      // this tournament, newest first. Admin-only; unknown id → 404.
      const tournamentHistoryMatch =
        req.method === 'GET' ? /^\/api\/admin\/tournaments\/([^/]+)\/history$/.exec(url.pathname) : null;
      if (tournamentHistoryMatch) {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        if (caller.role !== 'ADMIN') {
          sendJson(res, 403, { error: 'forbidden', message: 'Admin role is required' });
          return;
        }
        const tournament = await tournaments.findById(tournamentHistoryMatch[1]!);
        if (!tournament) {
          sendJson(res, 404, { error: 'not_found', message: 'Tournament not found' });
          return;
        }
        const rows = await results.listByTournament(tournament.id);
        const profiles = await leaderboardProfiles(
          users,
          rows.map((row) => row.userId),
        );
        const storedTables = await tables.listByTournament(tournament.id);
        const enrichedTables: Array<Record<string, unknown>> = [];
        for (const table of storedTables) enrichedTables.push(await enrichTable(table));
        const auditEntries = await audit.listByEntity('Tournament', tournament.id, 100);
        const enrichedAudit: Array<Record<string, unknown>> = [];
        for (const entry of auditEntries) enrichedAudit.push(await enrichAuditEntry(entry));
        sendJson(res, 200, {
          tournament: toPublicTournament(tournament),
          completed: tournament.status === 'COMPLETED' && rows.length > 0,
          entries: tournamentLeaderboard(rows, profiles),
          tables: enrichedTables,
          audit: enrichedAudit,
        });
        return;
      }

      // PATCH /api/tournaments/:id — TRN-01: admin edits a DRAFT
      // tournament. `status` is not patchable here: it moves only through
      // the lifecycle endpoints (TRN-04 start, TRN-05 pause/cancel).
      // Editing a non-DRAFT tournament → 409 `tournament_not_editable`.
      const tournamentPatchMatch =
        req.method === 'PATCH' ? /^\/api\/tournaments\/([^/]+)$/.exec(url.pathname) : null;
      if (tournamentPatchMatch) {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        if (caller.role !== 'ADMIN') {
          sendJson(res, 403, { error: 'forbidden', message: 'Admin role is required' });
          return;
        }
        let body: unknown;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          const status = (err as { status?: number }).status ?? 400;
          sendJson(res, status, {
            error: 'invalid_json',
            message: status === 413 ? 'Request body too large' : 'Request body must be valid JSON',
          });
          return;
        }
        if (!isRecord(body)) {
          sendJson(res, 400, { error: 'validation_error', message: 'Request body must be a JSON object' });
          return;
        }
        const tournament = await tournaments.findById(tournamentPatchMatch[1]!);
        if (!tournament) {
          sendJson(res, 404, { error: 'not_found', message: 'Tournament not found' });
          return;
        }
        if (tournament.status !== 'DRAFT') {
          sendJson(res, 409, {
            error: 'tournament_not_editable',
            message: 'Only a DRAFT tournament can be edited',
          });
          return;
        }
        const validated = validateTournamentPatch(body, tournament);
        if (!validated.ok) {
          sendJson(res, 400, { error: 'validation_error', message: validated.message });
          return;
        }
        const updated = await tournaments.update(tournament.id, validated.patch);
        if (!updated) {
          sendJson(res, 404, { error: 'not_found', message: 'Tournament not found' });
          return;
        }
        // QA-03 — editing a tournament is an admin game-state change:
        // it gets an audit row like start/pause/cancel do.
        await audit.write({
          actorId: caller.id,
          action: 'tournament.update',
          entity: 'Tournament',
          entityId: tournament.id,
          detail: { patch: validated.patch as unknown as Record<string, unknown> },
        });
        sendJson(res, 200, toPublicTournament(updated));
        return;
      }

      // POST /api/tournaments/:id/register — TRN-02: any authenticated
      // user registers for a tournament. Registration is open while the
      // tournament is DRAFT or REGISTRATION: there is no separate
      // open-registration endpoint yet, so a freshly created (DRAFT)
      // tournament already accepts registrations, and registration closes
      // once check-in starts (TRN-03) or the tournament starts (TRN-04).
      // A second registration → 409 `already_registered` (no duplicate
      // row); a full tournament (`maxPlayers` active registrations) →
      // 409 `tournament_full`. 201 with the registration + the caller's
      // public profile.
      const tournamentRegisterMatch =
        req.method === 'POST' ? /^\/api\/tournaments\/([^/]+)\/register$/.exec(url.pathname) : null;
      if (tournamentRegisterMatch) {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        const tournament = await tournaments.findById(tournamentRegisterMatch[1]!);
        if (!tournament) {
          sendJson(res, 404, { error: 'not_found', message: 'Tournament not found' });
          return;
        }
        if (tournament.status !== 'DRAFT' && tournament.status !== 'REGISTRATION') {
          sendJson(res, 409, {
            error: 'registration_closed',
            message: 'Registration is closed for this tournament',
          });
          return;
        }
        const result = await registrations.register(tournament.id, caller.id, tournament.maxPlayers);
        if (!result.ok) {
          if (result.reason === 'already_registered') {
            sendJson(res, 409, {
              error: 'already_registered',
              message: 'You are already registered for this tournament',
            });
          } else {
            sendJson(res, 409, {
              error: 'tournament_full',
              message: 'This tournament is full',
            });
          }
          return;
        }
        sendJson(res, 201, {
          ...toPublicRegistration(result.registration),
          user: toPublicProfile(caller),
        });
        return;
      }

      // DELETE /api/tournaments/:id/register — TRN-02: cancel your own
      // registration before the tournament starts. Allowed while DRAFT,
      // REGISTRATION or CHECK_IN; once STARTING (or later) → 409
      // `registration_closed`. No active registration → 404
      // `registration_not_found`. 200 with the cancelled registration.
      const tournamentCancelMatch =
        req.method === 'DELETE' ? /^\/api\/tournaments\/([^/]+)\/register$/.exec(url.pathname) : null;
      if (tournamentCancelMatch) {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        const tournament = await tournaments.findById(tournamentCancelMatch[1]!);
        if (!tournament) {
          sendJson(res, 404, { error: 'not_found', message: 'Tournament not found' });
          return;
        }
        if (
          tournament.status !== 'DRAFT' &&
          tournament.status !== 'REGISTRATION' &&
          tournament.status !== 'CHECK_IN'
        ) {
          sendJson(res, 409, {
            error: 'registration_closed',
            message: 'Registration can no longer be cancelled for this tournament',
          });
          return;
        }
        const cancelled = await registrations.cancel(tournament.id, caller.id);
        if (!cancelled) {
          sendJson(res, 404, {
            error: 'registration_not_found',
            message: 'You are not registered for this tournament',
          });
          return;
        }
        sendJson(res, 200, {
          ...toPublicRegistration(cancelled),
          user: toPublicProfile(caller),
        });
        return;
      }

      // GET /api/tournaments/:id/registrations — TRN-02: active
      // registrations (REGISTERED + CHECKED_IN), oldest first, with each
      // player's public profile. Any authenticated user (the waiting room
      // in TRN-03 shows the participant list). Cancelled registrations
      // are not listed.
      const tournamentRegistrationsMatch =
        req.method === 'GET' ? /^\/api\/tournaments\/([^/]+)\/registrations$/.exec(url.pathname) : null;
      if (tournamentRegistrationsMatch) {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        const tournament = await tournaments.findById(tournamentRegistrationsMatch[1]!);
        if (!tournament) {
          sendJson(res, 404, { error: 'not_found', message: 'Tournament not found' });
          return;
        }
        const active = await registrations.listActive(tournament.id);
        const entries: Array<Record<string, unknown>> = [];
        for (const registration of active) {
          const player = await users.findById(registration.userId);
          entries.push({
            ...toPublicRegistration(registration),
            user: player ? toPublicProfile(player) : null,
          });
        }
        sendJson(res, 200, { registrations: entries, total: entries.length });
        return;
      }

      // POST /api/tournaments/:id/checkin — TRN-03: a registered player
      // confirms they are playing. Only an active registration can check
      // in (`REGISTERED` → `CHECKED_IN`, the "ready" state the waiting
      // room shows): a player who never registered (or cancelled) gets
      // 409 `not_registered`, and a second check-in gets 409
      // `already_checked_in` with no state change. Check-in is open
      // while the tournament is DRAFT, REGISTRATION or CHECK_IN; once
      // STARTING (or later) → 409 `checkin_closed`. 200 with the
      // checked-in registration + the caller's public profile.
      const tournamentCheckinMatch =
        req.method === 'POST' ? /^\/api\/tournaments\/([^/]+)\/checkin$/.exec(url.pathname) : null;
      if (tournamentCheckinMatch) {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        const tournament = await tournaments.findById(tournamentCheckinMatch[1]!);
        if (!tournament) {
          sendJson(res, 404, { error: 'not_found', message: 'Tournament not found' });
          return;
        }
        if (
          tournament.status !== 'DRAFT' &&
          tournament.status !== 'REGISTRATION' &&
          tournament.status !== 'CHECK_IN'
        ) {
          sendJson(res, 409, {
            error: 'checkin_closed',
            message: 'Check-in is closed for this tournament',
          });
          return;
        }
        const result = await registrations.checkIn(tournament.id, caller.id);
        if (!result.ok) {
          if (result.reason === 'not_registered') {
            sendJson(res, 409, {
              error: 'not_registered',
              message: 'Only registered players can check in',
            });
          } else {
            sendJson(res, 409, {
              error: 'already_checked_in',
              message: 'You have already checked in',
            });
          }
          return;
        }
        sendJson(res, 200, {
          ...toPublicRegistration(result.registration),
          user: toPublicProfile(caller),
        });
        return;
      }

      // GET /api/tournaments/:id/waiting-room — TRN-03: everything the
      // waiting-room screen needs in one call: the tournament (incl.
      // settings + `startsAt`), the participant list with ready state
      // (`REGISTERED` = not ready, `CHECKED_IN` = ready), counts, and
      // `serverTime` — the server clock at response time. The countdown
      // runs on server time: the client derives its clock offset from
      // `serverTime` instead of trusting the browser clock, so a wrong
      // client clock cannot shift the countdown. `startsAt` may be
      // `null` (no start time set yet) — then there is no countdown.
      // Any authenticated user; unknown id → 404.
      const tournamentWaitingRoomMatch =
        req.method === 'GET' ? /^\/api\/tournaments\/([^/]+)\/waiting-room$/.exec(url.pathname) : null;
      if (tournamentWaitingRoomMatch) {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        const tournament = await tournaments.findById(tournamentWaitingRoomMatch[1]!);
        if (!tournament) {
          sendJson(res, 404, { error: 'not_found', message: 'Tournament not found' });
          return;
        }
        const active = await registrations.listActive(tournament.id);
        const participants: Array<Record<string, unknown>> = [];
        let checkedInCount = 0;
        for (const registration of active) {
          if (registration.status === 'CHECKED_IN') checkedInCount++;
          const player = await users.findById(registration.userId);
          participants.push({
            ...toPublicRegistration(registration),
            user: player ? toPublicProfile(player) : null,
          });
        }
        sendJson(res, 200, {
          tournament: toPublicTournament(tournament),
          serverTime: new Date().toISOString(),
          startsAt: tournament.startsAt ? tournament.startsAt.toISOString() : null,
          participants,
          registeredCount: active.length - checkedInCount,
          checkedInCount,
          total: active.length,
          seatsLeft: Math.max(0, tournament.maxPlayers - active.length),
        });
        return;
      }

      // POST /api/admin/tournaments/:id/start — TRN-04: an admin starts
      // the tournament. The player list locks (registration and
      // check-in already close once the status leaves DRAFT /
      // REGISTRATION / CHECK_IN), active registrations are split into
      // balanced tables with `balanceTables` (20 players → 4 tables of
      // 5, max 6 per table), every seat is funded with the tournament's
      // `startingChips`, each table gets one dealer button on a random
      // seat, and the tournament moves to STARTING. Starting needs at
      // least 2 registered players → 409 `not_enough_players`; starting
      // from any other status (already STARTING or later) → 409
      // `tournament_not_startable`. The start is written to `audit_logs`
      // (action `tournament.start`, entity `Tournament`). 200 with the
      // tournament + the created tables (seats carry each player's
      // public profile and a `dealerButton` flag).
      const tournamentStartMatch =
        req.method === 'POST' ? /^\/api\/admin\/tournaments\/([^/]+)\/start$/.exec(url.pathname) : null;
      if (tournamentStartMatch) {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        if (caller.role !== 'ADMIN') {
          sendJson(res, 403, { error: 'forbidden', message: 'Admin role is required' });
          return;
        }
        const tournament = await tournaments.findById(tournamentStartMatch[1]!);
        if (!tournament) {
          sendJson(res, 404, { error: 'not_found', message: 'Tournament not found' });
          return;
        }
        if (
          tournament.status !== 'DRAFT' &&
          tournament.status !== 'REGISTRATION' &&
          tournament.status !== 'CHECK_IN'
        ) {
          sendJson(res, 409, {
            error: 'tournament_not_startable',
            message: `A tournament in status ${tournament.status} cannot be started`,
          });
          return;
        }
        const active = await registrations.listActive(tournament.id);
        if (active.length < 2) {
          sendJson(res, 409, {
            error: 'not_enough_players',
            message: 'At least 2 registered players are required to start a tournament',
          });
          return;
        }
        const groups = balanceTables(active.map((r) => r.userId));
        const createdTables = await tables.createTables(
          tournament.id,
          groups,
          tournament.startingChips,
        );
        const previousStatus = tournament.status;
        const started = await tournaments.updateStatus(tournament.id, 'STARTING');
        if (!started) {
          sendJson(res, 404, { error: 'not_found', message: 'Tournament not found' });
          return;
        }
        await audit.write({
          actorId: caller.id,
          action: 'tournament.start',
          entity: 'Tournament',
          entityId: tournament.id,
          detail: {
            previousStatus,
            newStatus: 'STARTING',
            playerCount: active.length,
            tableCount: createdTables.length,
          },
        });
        const enrichedTables: Array<Record<string, unknown>> = [];
        for (const table of createdTables) {
          const publicTable = toPublicTable(table);
          const seats: Array<Record<string, unknown>> = [];
          for (const seat of publicTable.seats) {
            const player = await users.findById(seat.userId);
            seats.push({ ...seat, user: player ? toPublicProfile(player) : null });
          }
          enrichedTables.push({ ...publicTable, seats });
        }
        sendJson(res, 200, { tournament: toPublicTournament(started), tables: enrichedTables });
        return;
      }

      // GET /api/tournaments/:id/tables — TRN-04: the tables created at
      // start, by table number, with seats (each seat carries the
      // player's public profile and a `dealerButton` flag). Any
      // authenticated user; empty before the tournament starts; unknown
      // id → 404.
      const tournamentTablesMatch =
        req.method === 'GET' ? /^\/api\/tournaments\/([^/]+)\/tables$/.exec(url.pathname) : null;
      if (tournamentTablesMatch) {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        const tournament = await tournaments.findById(tournamentTablesMatch[1]!);
        if (!tournament) {
          sendJson(res, 404, { error: 'not_found', message: 'Tournament not found' });
          return;
        }
        const stored = await tables.listByTournament(tournament.id);
        const enriched: Array<Record<string, unknown>> = [];
        for (const table of stored) {
          const publicTable = toPublicTable(table);
          const seats: Array<Record<string, unknown>> = [];
          for (const seat of publicTable.seats) {
            const player = await users.findById(seat.userId);
            seats.push({ ...seat, user: player ? toPublicProfile(player) : null });
          }
          enriched.push({ ...publicTable, seats });
        }
        sendJson(res, 200, { tables: enriched, total: enriched.length });
        return;
      }

      // POST /api/admin/tournaments/:id/begin — TRN-05: an admin begins
      // play. Only a STARTING tournament (tables already assigned by
      // TRN-04) can begin: the status moves to IN_PROGRESS and the
      // blind clock is anchored at the server time of this call
      // (`blindClockStartedAt`), so blind levels advance from level 1
      // from here on. Beginning from any other status → 409
      // `tournament_not_beginable`. Written to `audit_logs` (action
      // `tournament.begin`). 200 with the tournament.
      const tournamentBeginMatch =
        req.method === 'POST' ? /^\/api\/admin\/tournaments\/([^/]+)\/begin$/.exec(url.pathname) : null;
      if (tournamentBeginMatch) {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        if (caller.role !== 'ADMIN') {
          sendJson(res, 403, { error: 'forbidden', message: 'Admin role is required' });
          return;
        }
        const tournament = await tournaments.findById(tournamentBeginMatch[1]!);
        if (!tournament) {
          sendJson(res, 404, { error: 'not_found', message: 'Tournament not found' });
          return;
        }
        if (tournament.status !== 'STARTING') {
          sendJson(res, 409, {
            error: 'tournament_not_beginable',
            message: `A tournament in status ${tournament.status} cannot begin play`,
          });
          return;
        }
        const previousStatus = tournament.status;
        const now = new Date();
        await tournaments.updateBlindClock(tournament.id, {
          blindClockStartedAt: now,
          pausedAt: null,
          pausedDurationMs: 0,
        });
        const begun = await tournaments.updateStatus(tournament.id, 'IN_PROGRESS');
        if (!begun) {
          sendJson(res, 404, { error: 'not_found', message: 'Tournament not found' });
          return;
        }
        await audit.write({
          actorId: caller.id,
          action: 'tournament.begin',
          entity: 'Tournament',
          entityId: tournament.id,
          detail: {
            previousStatus,
            newStatus: 'IN_PROGRESS',
            blindClockStartedAt: now.toISOString(),
          },
        });
        sendJson(res, 200, toPublicTournament(begun));
        return;
      }

      // POST /api/admin/tournaments/:id/pause — TRN-05: an admin pauses
      // play. Only IN_PROGRESS → PAUSED; the pause instant is stored
      // (`pausedAt`) so the blind clock freezes from here — elapsed
      // play time stops growing until `resume`. Any other status → 409
      // `tournament_not_pausable`. Written to `audit_logs` (action
      // `tournament.pause`). 200 with the tournament.
      const tournamentPauseMatch =
        req.method === 'POST' ? /^\/api\/admin\/tournaments\/([^/]+)\/pause$/.exec(url.pathname) : null;
      if (tournamentPauseMatch) {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        if (caller.role !== 'ADMIN') {
          sendJson(res, 403, { error: 'forbidden', message: 'Admin role is required' });
          return;
        }
        const tournament = await tournaments.findById(tournamentPauseMatch[1]!);
        if (!tournament) {
          sendJson(res, 404, { error: 'not_found', message: 'Tournament not found' });
          return;
        }
        if (tournament.status !== 'IN_PROGRESS') {
          sendJson(res, 409, {
            error: 'tournament_not_pausable',
            message: `A tournament in status ${tournament.status} cannot be paused`,
          });
          return;
        }
        const previousStatus = tournament.status;
        const now = new Date();
        await tournaments.updateBlindClock(tournament.id, { pausedAt: now });
        const paused = await tournaments.updateStatus(tournament.id, 'PAUSED');
        if (!paused) {
          sendJson(res, 404, { error: 'not_found', message: 'Tournament not found' });
          return;
        }
        await audit.write({
          actorId: caller.id,
          action: 'tournament.pause',
          entity: 'Tournament',
          entityId: tournament.id,
          detail: { previousStatus, newStatus: 'PAUSED', pausedAt: now.toISOString() },
        });
        sendJson(res, 200, toPublicTournament(paused));
        return;
      }

      // POST /api/admin/tournaments/:id/resume — TRN-05: an admin
      // resumes a paused tournament. Only PAUSED → IN_PROGRESS: the
      // finished pause (`now - pausedAt`) is added to
      // `pausedDurationMs` and `pausedAt` is cleared, so the blind
      // clock continues exactly where it froze. Any other status →
      // 409 `tournament_not_resumable`. Written to `audit_logs`
      // (action `tournament.resume`, detail carries the finished
      // `pausedMs`). 200 with the tournament.
      const tournamentResumeMatch =
        req.method === 'POST' ? /^\/api\/admin\/tournaments\/([^/]+)\/resume$/.exec(url.pathname) : null;
      if (tournamentResumeMatch) {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        if (caller.role !== 'ADMIN') {
          sendJson(res, 403, { error: 'forbidden', message: 'Admin role is required' });
          return;
        }
        const tournament = await tournaments.findById(tournamentResumeMatch[1]!);
        if (!tournament) {
          sendJson(res, 404, { error: 'not_found', message: 'Tournament not found' });
          return;
        }
        if (tournament.status !== 'PAUSED' || !tournament.pausedAt) {
          sendJson(res, 409, {
            error: 'tournament_not_resumable',
            message: `A tournament in status ${tournament.status} cannot be resumed`,
          });
          return;
        }
        const previousStatus = tournament.status;
        const now = new Date();
        const pausedMs = now.getTime() - tournament.pausedAt.getTime();
        await tournaments.updateBlindClock(tournament.id, {
          pausedAt: null,
          pausedDurationMs: tournament.pausedDurationMs + pausedMs,
        });
        const resumed = await tournaments.updateStatus(tournament.id, 'IN_PROGRESS');
        if (!resumed) {
          sendJson(res, 404, { error: 'not_found', message: 'Tournament not found' });
          return;
        }
        await audit.write({
          actorId: caller.id,
          action: 'tournament.resume',
          entity: 'Tournament',
          entityId: tournament.id,
          detail: { previousStatus, newStatus: 'IN_PROGRESS', pausedMs },
        });
        sendJson(res, 200, toPublicTournament(resumed));
        return;
      }

      // POST /api/admin/tournaments/:id/cancel — TRN-05: an admin
      // cancels a tournament. Allowed from DRAFT, REGISTRATION,
      // CHECK_IN, STARTING, IN_PROGRESS and PAUSED — i.e. any time
      // before the tournament completes — but not from COMPLETED or
      // CANCELLED → 409 `tournament_not_cancellable`. Written to
      // `audit_logs` (action `tournament.cancel`, detail carries the
      // `previousStatus`). 200 with the tournament.
      const tournamentCancelAdminMatch =
        req.method === 'POST' ? /^\/api\/admin\/tournaments\/([^/]+)\/cancel$/.exec(url.pathname) : null;
      if (tournamentCancelAdminMatch) {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        if (caller.role !== 'ADMIN') {
          sendJson(res, 403, { error: 'forbidden', message: 'Admin role is required' });
          return;
        }
        const tournament = await tournaments.findById(tournamentCancelAdminMatch[1]!);
        if (!tournament) {
          sendJson(res, 404, { error: 'not_found', message: 'Tournament not found' });
          return;
        }
        if (tournament.status === 'COMPLETED' || tournament.status === 'CANCELLED') {
          sendJson(res, 409, {
            error: 'tournament_not_cancellable',
            message: `A tournament in status ${tournament.status} cannot be cancelled`,
          });
          return;
        }
        const previousStatus = tournament.status;
        const cancelled = await tournaments.updateStatus(tournament.id, 'CANCELLED');
        if (!cancelled) {
          sendJson(res, 404, { error: 'not_found', message: 'Tournament not found' });
          return;
        }
        await audit.write({
          actorId: caller.id,
          action: 'tournament.cancel',
          entity: 'Tournament',
          entityId: tournament.id,
          detail: { previousStatus, newStatus: 'CANCELLED' },
        });
        sendJson(res, 200, toPublicTournament(cancelled));
        return;
      }

      // GET /api/tournaments/:id/clock — TRN-05: the server-side blind
      // clock for one tournament. The level is derived from the server
      // time at the call (`serverTime`), never from a client clock:
      // `elapsedMs` counts play time only (pauses excluded), `level`
      // follows `blindLevelAt` with the tournament's `blindInterval`,
      // and `levelRemainingMs` / `levelEndsAt` describe the current
      // level. Before `begin` the clock is not started (`started:
      // false`, level 1). Any authenticated user; unknown id → 404.
      const tournamentClockMatch =
        req.method === 'GET' ? /^\/api\/tournaments\/([^/]+)\/clock$/.exec(url.pathname) : null;
      if (tournamentClockMatch) {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        const tournament = await tournaments.findById(tournamentClockMatch[1]!);
        if (!tournament) {
          sendJson(res, 404, { error: 'not_found', message: 'Tournament not found' });
          return;
        }
        const now = new Date();
        sendJson(res, 200, {
          tournament: toPublicTournament(tournament),
          clock: toPublicBlindClock(computeBlindClock(tournament, now), now),
        });
        return;
      }

      // GET /api/users/:id — AUTH-02: public profile of another player
      // (no email, no account status). Any authenticated user may read it.
      const userIdMatch = req.method === 'GET' ? /^\/api\/users\/([^/]+)$/.exec(url.pathname) : null;
      if (userIdMatch) {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        const target = await users.findById(userIdMatch[1]!);
        if (!target) {
          sendJson(res, 404, { error: 'not_found', message: 'User not found' });
          return;
        }
        sendJson(res, 200, toPublicProfile(target));
        return;
      }

      // POST /api/blackjack/tables — XB-03: any authenticated user opens
      // a free-play table (name, minBet, maxBet, optional maxPlayers
      // 2–6, default 6). Created OPEN with no dealer and no seats; the
      // first bet opens the first hand and picks its dealer (XB-03
      // rotation). 201 with the table (seats carry public profiles).
      if (req.method === 'POST' && url.pathname === '/api/blackjack/tables') {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        let body: unknown;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          const status = (err as { status?: number }).status ?? 400;
          sendJson(res, status, {
            error: 'invalid_json',
            message: status === 413 ? 'Request body too large' : 'Request body must be valid JSON',
          });
          return;
        }
        if (!isRecord(body)) {
          sendJson(res, 400, { error: 'validation_error', message: 'Request body must be a JSON object' });
          return;
        }
        const validated = validateBlackjackTableCreate(body);
        if (!validated.ok) {
          sendJson(res, 400, { error: 'validation_error', message: validated.message });
          return;
        }
        const created = await blackjack.createTable({
          ...validated.input,
          createdById: caller.id,
        });
        await audit.write({
          actorId: caller.id,
          action: 'blackjack.table.create',
          entity: 'BlackjackTable',
          entityId: created.id,
          detail: {
            name: created.name,
            minBet: created.minBet,
            maxBet: created.maxBet,
            maxPlayers: created.maxPlayers,
          },
        });
        sendJson(res, 201, await enrichBlackjackTable(created));
        return;
      }

      // GET /api/blackjack/tables — XB-03: open + in-play tables, oldest
      // first, with seats + public profiles (the lobby shows who is
      // sitting where and who is dealing). Any authenticated user.
      if (req.method === 'GET' && url.pathname === '/api/blackjack/tables') {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        const all = await blackjack.listTables();
        const enriched: Array<Record<string, unknown>> = [];
        for (const table of all) enriched.push(await enrichBlackjackTable(table));
        sendJson(res, 200, { tables: enriched, total: enriched.length });
        return;
      }

      // GET /api/blackjack/tables/:id — XB-03: one table with seats +
      // public profiles. Any authenticated user; unknown id → 404.
      const blackjackTableMatch =
        req.method === 'GET' ? /^\/api\/blackjack\/tables\/([^/]+)$/.exec(url.pathname) : null;
      if (blackjackTableMatch) {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        const table = await blackjack.findById(blackjackTableMatch[1]!);
        if (!table) {
          sendJson(res, 404, { error: 'not_found', message: 'Blackjack table not found' });
          return;
        }
        sendJson(res, 200, await enrichBlackjackTable(table));
        return;
      }

      // POST /api/blackjack/tables/:id/join — XB-03: buy in. Moves
      // `buyIn` chips wallet -> a new seat (lowest free seat number).
      // `buyIn` must be an integer >= the table's minBet and <= the
      // wallet balance. 201 with the table, the seat and the wallet
      // balance after the move. A second join → 409 `already_seated`
      // (no second seat, no second deduction); a closed/full table or
      // a short wallet → 409.
      const blackjackJoinMatch =
        req.method === 'POST' ? /^\/api\/blackjack\/tables\/([^/]+)\/join$/.exec(url.pathname) : null;
      if (blackjackJoinMatch) {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        let body: unknown;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          const status = (err as { status?: number }).status ?? 400;
          sendJson(res, status, {
            error: 'invalid_json',
            message: status === 413 ? 'Request body too large' : 'Request body must be valid JSON',
          });
          return;
        }
        if (!isRecord(body)) {
          sendJson(res, 400, { error: 'validation_error', message: 'Request body must be a JSON object' });
          return;
        }
        const validated = validateChipAmount(body, 'buyIn');
        if (!validated.ok) {
          sendJson(res, 400, { error: 'validation_error', message: validated.message });
          return;
        }
        const result = await blackjack.join(blackjackJoinMatch[1]!, caller.id, validated.amount);
        if (!result.ok) {
          if (result.reason === 'table_not_found') {
            sendJson(res, 404, { error: 'not_found', message: 'Blackjack table not found' });
          } else if (result.reason === 'buy_in_too_small') {
            sendJson(res, 409, {
              error: 'buy_in_too_small',
              message: 'Buy-in must be at least the table minimum bet',
            });
          } else if (result.reason === 'insufficient_wallet') {
            sendJson(res, 409, {
              error: 'insufficient_wallet',
              message: 'Not enough chips in your wallet for this buy-in',
            });
          } else if (result.reason === 'table_full') {
            sendJson(res, 409, { error: 'table_full', message: 'This table is full' });
          } else if (result.reason === 'table_closed') {
            sendJson(res, 409, { error: 'table_closed', message: 'This table is closed' });
          } else {
            sendJson(res, 409, {
              error: 'already_seated',
              message: 'You already have a seat at this table',
            });
          }
          return;
        }
        await audit.write({
          actorId: caller.id,
          action: 'blackjack.table.join',
          entity: 'BlackjackTable',
          entityId: result.table.id,
          detail: { buyIn: validated.amount, seatNumber: result.seat.seatNumber },
        });
        sendJson(res, 201, {
          table: await enrichBlackjackTable(result.table),
          seat: result.seat,
          walletBalance: result.walletBalance,
        });
        return;
      }

      // POST /api/blackjack/tables/:id/leave — XB-03: leave the table.
      // Refunds the seat's full chip balance to the wallet and removes
      // the seat. Refused while the caller has a bet in the table's open
      // hand (409 `has_active_bet`) or is dealing it (409
      // `dealer_of_active_hand`) — those chips are at stake until the
      // hand settles. No seat → 404 `not_seated`.
      const blackjackLeaveMatch =
        req.method === 'POST' ? /^\/api\/blackjack\/tables\/([^/]+)\/leave$/.exec(url.pathname) : null;
      if (blackjackLeaveMatch) {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        const result = await blackjack.leave(blackjackLeaveMatch[1]!, caller.id);
        if (!result.ok) {
          if (result.reason === 'table_not_found') {
            sendJson(res, 404, { error: 'not_found', message: 'Blackjack table not found' });
          } else if (result.reason === 'not_seated') {
            sendJson(res, 404, { error: 'not_seated', message: 'You have no seat at this table' });
          } else if (result.reason === 'dealer_of_active_hand') {
            sendJson(res, 409, {
              error: 'dealer_of_active_hand',
              message: 'The dealer cannot leave while a hand is in play',
            });
          } else {
            sendJson(res, 409, {
              error: 'has_active_bet',
              message: 'You cannot leave while your bet is in an open hand',
            });
          }
          return;
        }
        await audit.write({
          actorId: caller.id,
          action: 'blackjack.table.leave',
          entity: 'BlackjackTable',
          entityId: result.table.id,
          detail: { refundedChips: result.refundedChips },
        });
        sendJson(res, 200, {
          table: await enrichBlackjackTable(result.table),
          refundedChips: result.refundedChips,
          walletBalance: result.walletBalance,
        });
        return;
      }

      // POST /api/blackjack/tables/:id/topup — XB-03: move more chips
      // wallet -> seat (the "nạp thêm" half: a player whose seat fell
      // below minBet tops up instead of leaving and rejoining). 200
      // with the table, the seat and the wallet balance after the move.
      const blackjackTopUpMatch =
        req.method === 'POST' ? /^\/api\/blackjack\/tables\/([^/]+)\/topup$/.exec(url.pathname) : null;
      if (blackjackTopUpMatch) {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        let body: unknown;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          const status = (err as { status?: number }).status ?? 400;
          sendJson(res, status, {
            error: 'invalid_json',
            message: status === 413 ? 'Request body too large' : 'Request body must be valid JSON',
          });
          return;
        }
        if (!isRecord(body)) {
          sendJson(res, 400, { error: 'validation_error', message: 'Request body must be a JSON object' });
          return;
        }
        const validated = validateChipAmount(body, 'amount');
        if (!validated.ok) {
          sendJson(res, 400, { error: 'validation_error', message: validated.message });
          return;
        }
        const result = await blackjack.topUp(blackjackTopUpMatch[1]!, caller.id, validated.amount);
        if (!result.ok) {
          if (result.reason === 'table_not_found') {
            sendJson(res, 404, { error: 'not_found', message: 'Blackjack table not found' });
          } else if (result.reason === 'table_closed') {
            sendJson(res, 409, { error: 'table_closed', message: 'This table is closed' });
          } else if (result.reason === 'insufficient_wallet') {
            sendJson(res, 409, {
              error: 'insufficient_wallet',
              message: 'Not enough chips in your wallet for this top-up',
            });
          } else {
            sendJson(res, 409, {
              error: 'not_seated',
              message: 'You have no seat at this table',
            });
          }
          return;
        }
        await audit.write({
          actorId: caller.id,
          action: 'blackjack.table.topup',
          entity: 'BlackjackTable',
          entityId: result.table.id,
          detail: { amount: validated.amount, seatNumber: result.seat.seatNumber },
        });
        sendJson(res, 200, {
          table: await enrichBlackjackTable(result.table),
          seat: result.seat,
          walletBalance: result.walletBalance,
        });
        return;
      }

      // POST /api/blackjack/tables/:id/bet — XB-03: bet in the table's
      // open hand. The first bet opens the hand (BETTING, dealer picked
      // by rotation, table flips to PLAYING); later bets join it. The
      // bet is deducted from the seat at once and held in the hand
      // until XB-04 settles it. 201 for a new bet, 200 when the request
      // replays an identical earlier bet (same amount, same hand — no
      // second deduction); a different amount in the same hand → 409
      // `already_bet`. The dealer cannot bet in their own hand, and a
      // bet is refused when no seat at the table can deal.
      const blackjackBetMatch =
        req.method === 'POST' ? /^\/api\/blackjack\/tables\/([^/]+)\/bet$/.exec(url.pathname) : null;
      if (blackjackBetMatch) {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        let body: unknown;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          const status = (err as { status?: number }).status ?? 400;
          sendJson(res, status, {
            error: 'invalid_json',
            message: status === 413 ? 'Request body too large' : 'Request body must be valid JSON',
          });
          return;
        }
        if (!isRecord(body)) {
          sendJson(res, 400, { error: 'validation_error', message: 'Request body must be a JSON object' });
          return;
        }
        const validated = validateChipAmount(body, 'amount');
        if (!validated.ok) {
          sendJson(res, 400, { error: 'validation_error', message: validated.message });
          return;
        }
        const result = await blackjack.bet(blackjackBetMatch[1]!, caller.id, validated.amount);
        if (!result.ok) {
          if (result.reason === 'table_not_found') {
            sendJson(res, 404, { error: 'not_found', message: 'Blackjack table not found' });
          } else if (result.reason === 'table_closed') {
            sendJson(res, 409, { error: 'table_closed', message: 'This table is closed' });
          } else if (result.reason === 'not_seated') {
            sendJson(res, 409, {
              error: 'not_seated',
              message: 'You have no seat at this table',
            });
          } else if (result.reason === 'betting_closed') {
            sendJson(res, 409, {
              error: 'betting_closed',
              message: 'Betting is closed for the hand in progress',
            });
          } else if (result.reason === 'bet_out_of_range') {
            sendJson(res, 409, {
              error: 'bet_out_of_range',
              message: 'Bet must be between the table minimum and maximum',
            });
          } else if (result.reason === 'insufficient_seat_chips') {
            sendJson(res, 409, {
              error: 'insufficient_seat_chips',
              message: 'Not enough chips at your seat for this bet',
            });
          } else if (result.reason === 'dealer_cannot_bet') {
            sendJson(res, 409, {
              error: 'dealer_cannot_bet',
              message: 'The dealer cannot bet in their own hand',
            });
          } else if (result.reason === 'no_eligible_dealer') {
            sendJson(res, 409, {
              error: 'no_eligible_dealer',
              message: 'No player at this table can deal this hand',
            });
          } else {
            sendJson(res, 409, {
              error: 'already_bet',
              message: 'You already bet in this hand',
            });
          }
          return;
        }
        if (!result.replayed) {
          await audit.write({
            actorId: caller.id,
            action: 'blackjack.table.bet',
            entity: 'BlackjackTable',
            entityId: result.table.id,
            detail: {
              amount: result.bet.bet,
              handId: result.hand.id,
              handNumber: result.hand.handNumber,
            },
          });
          // XB-04 — arm the 20s betting timer (auto-deal when it
          // fires); a replayed bet changes nothing, so it arms nothing.
          blackjackEvents.onBlackjackBetPlaced?.(result.table.id);
        }
        sendJson(res, result.replayed ? 200 : 201, {
          table: await enrichBlackjackTable(result.table),
          hand: toPublicBlackjackHand(result.hand),
          bet: result.bet,
          replayed: result.replayed,
        });
        return;
      }

      // GET /api/blackjack/tables/:id/history — XB-06: settled hands at
      // one table, newest first, paginated (`limit` 1–100, default 20;
      // `offset` >= 0, default 0). Only SETTLED hands appear — cards
      // are revealed only at settle. Any authenticated user; unknown
      // table → 404.
      const blackjackHistoryMatch =
        req.method === 'GET'
          ? /^\/api\/blackjack\/tables\/([^/]+)\/history$/.exec(url.pathname)
          : null;
      if (blackjackHistoryMatch) {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        const table = await blackjack.findById(blackjackHistoryMatch[1]!);
        if (!table) {
          sendJson(res, 404, { error: 'not_found', message: 'Blackjack table not found' });
          return;
        }
        const limitRaw = url.searchParams.get('limit');
        const offsetRaw = url.searchParams.get('offset');
        const limit = limitRaw === null ? 20 : Number(limitRaw);
        const offset = offsetRaw === null ? 0 : Number(offsetRaw);
        if (
          !Number.isInteger(limit) ||
          limit < 1 ||
          limit > MAX_ADMIN_LIST_LIMIT ||
          !Number.isInteger(offset) ||
          offset < 0
        ) {
          sendJson(res, 400, {
            error: 'validation_error',
            message: 'limit must be an integer between 1 and 100 and offset a non-negative integer',
          });
          return;
        }
        const page = await blackjack.listHandHistory(table.id, limit, offset);
        const hands: Array<Record<string, unknown>> = [];
        for (const hand of page.hands) hands.push(await enrichBlackjackHistoryEntry(hand));
        sendJson(res, 200, { hands, total: page.total, limit: page.limit, offset: page.offset });
        return;
      }

      // GET /api/blackjack/tables/:id/history/:handId — XB-06: replay
      // one settled hand in full (cards, bets, results, action log).
      // Unknown table or hand — or a hand that has not settled yet —
      // → 404, so live cards never leak through this endpoint.
      const blackjackHandDetailMatch =
        req.method === 'GET'
          ? /^\/api\/blackjack\/tables\/([^/]+)\/history\/([^/]+)$/.exec(url.pathname)
          : null;
      if (blackjackHandDetailMatch) {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        const table = await blackjack.findById(blackjackHandDetailMatch[1]!);
        if (!table) {
          sendJson(res, 404, { error: 'not_found', message: 'Blackjack table not found' });
          return;
        }
        const detail = await blackjack.getHandDetail(table.id, blackjackHandDetailMatch[2]!);
        if (!detail) {
          sendJson(res, 404, { error: 'not_found', message: 'Blackjack hand not found' });
          return;
        }
        sendJson(res, 200, await enrichBlackjackHandDetail(detail));
        return;
      }

      // GET /api/blackjack/me/stats — XB-06: the caller's personal
      // blackjack stats from settled hands (hands, wins/losses/pushes,
      // total profit, blackjack / xì bàn / ngũ linh counts, hands
      // dealt). `?tableId=` scopes the stats to one table (unknown
      // table → 404); without it the stats cover every table.
      if (req.method === 'GET' && url.pathname === '/api/blackjack/me/stats') {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        const tableId = url.searchParams.get('tableId');
        if (tableId !== null) {
          const table = await blackjack.findById(tableId);
          if (!table) {
            sendJson(res, 404, { error: 'not_found', message: 'Blackjack table not found' });
            return;
          }
        }
        sendJson(res, 200, await blackjack.playerStats(caller.id, tableId ?? undefined));
        return;
      }

      // GET /api/blackjack/leaderboard — XB-07: the separate blackjack
      // board (`UserBlackjackPoints`, never mixed with poker points),
      // ranked by total profit desc then total wins desc. Any
      // authenticated user; `?department=X` filters like the global
      // poker board.
      if (req.method === 'GET' && url.pathname === '/api/blackjack/leaderboard') {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer <redacted> is required' });
          return;
        }
        const departmentRaw = url.searchParams.get('department');
        const department =
          departmentRaw === null || departmentRaw.trim() === '' ? null : departmentRaw.trim();
        const rows = await blackjack.listBlackjackLeaderboard();
        const profiles = await leaderboardProfiles(
          users,
          rows.map((row) => row.userId),
        );
        const entries = blackjackLeaderboard(rows, profiles);
        const departments = [...new Set(entries.map((entry) => entry.department).filter((d) => d !== null))].sort(
          (a, b) => a!.localeCompare(b!),
        );
        const filtered =
          department === null
            ? entries
            : entries.filter(
                (entry) => entry.department !== null && entry.department.toLowerCase() === department.toLowerCase(),
              );
        sendJson(res, 200, { department, departments, entries: filtered });
        return;
      }

      // GET /api/blackjack/me/points — XB-07: the caller's own
      // leaderboard row. A player with no settled hand yet gets a
      // zero row (not a 404), so the profile section can render
      // without a special case.
      if (req.method === 'GET' && url.pathname === '/api/blackjack/me/points') {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer <redacted> is required' });
          return;
        }
        const row = await blackjack.getUserBlackjackPoints(caller.id);
        sendJson(res, 200, row ?? zeroBlackjackPoints(caller.id));
        return;
      }

      // GET /api/admin/blackjack/tables — XB-08: every blackjack
      // table including CLOSED ones, oldest first, with seats +
      // public profiles. Admin-only: anonymous → 401, player → 403.
      // Players see the same open tables through
      // GET /api/blackjack/tables; this one is the admin's list.
      if (req.method === 'GET' && url.pathname === '/api/admin/blackjack/tables') {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer <redacted> is required' });
          return;
        }
        if (caller.role !== 'ADMIN') {
          sendJson(res, 403, { error: 'forbidden', message: 'Admin role is required' });
          return;
        }
        const all = await blackjack.listAllTables();
        const tables: Array<Record<string, unknown>> = [];
        for (const table of all) tables.push(await enrichBlackjackTable(table));
        sendJson(res, 200, { tables });
        return;
      }

      // POST /api/admin/blackjack/tables/:id/close — XB-08: admin
      // closes a table. The open hand (if any) is cancelled with
      // every bet refunded to its seat, every seat's chips go back
      // to its owner's wallet, and the table becomes CLOSED.
      // Already closed → 409 `table_closed`; unknown table → 404.
      // The gateway hook clears the live hand + timers and tells
      // the room (`blackjack:table_closed`).
      const blackjackAdminCloseMatch =
        req.method === 'POST'
          ? /^\/api\/admin\/blackjack\/tables\/([^/]+)\/close$/.exec(url.pathname)
          : null;
      if (blackjackAdminCloseMatch) {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer <redacted> is required' });
          return;
        }
        if (caller.role !== 'ADMIN') {
          sendJson(res, 403, { error: 'forbidden', message: 'Admin role is required' });
          return;
        }
        const result = await blackjack.closeTable(blackjackAdminCloseMatch[1]!);
        if (!result.ok) {
          if (result.reason === 'table_not_found') {
            sendJson(res, 404, { error: 'not_found', message: 'Blackjack table not found' });
          } else {
            sendJson(res, 409, { error: 'table_closed', message: 'Blackjack table is already closed' });
          }
          return;
        }
        await audit.write({
          actorId: caller.id,
          action: 'blackjack.table.close',
          entity: 'BlackjackTable',
          entityId: result.table.id,
          detail: {
            cancelledHandId: result.cancelledHandId,
            refundedSeats: result.refundedSeats,
          },
        });
        blackjackEvents.onBlackjackTableClosed?.(result.table.id);
        sendJson(res, 200, {
          table: await enrichBlackjackTable(result.table),
          cancelledHandId: result.cancelledHandId,
          refundedSeats: result.refundedSeats,
        });
        return;
      }

      // POST /api/admin/blackjack/tables/:id/kick — XB-08: admin
      // kicks one player off a table (`{ userId }`). The seat's full
      // chip balance goes back to that player's wallet. Refused
      // while the player has a bet in the open hand (409
      // `has_active_bet`) or is dealing it (409
      // `dealer_of_active_hand`) — close the table instead. No seat
      // → 404 `not_seated`. The gateway hook drops the kicked
      // player's sockets from the room (`blackjack:player_kicked`).
      const blackjackAdminKickMatch =
        req.method === 'POST'
          ? /^\/api\/admin\/blackjack\/tables\/([^/]+)\/kick$/.exec(url.pathname)
          : null;
      if (blackjackAdminKickMatch) {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer <redacted> is required' });
          return;
        }
        if (caller.role !== 'ADMIN') {
          sendJson(res, 403, { error: 'forbidden', message: 'Admin role is required' });
          return;
        }
        const body = await readJsonBody(req).catch(() => null);
        const targetUserId =
          isRecord(body) && typeof body['userId'] === 'string' ? body['userId'].trim() : '';
        if (targetUserId === '') {
          sendJson(res, 400, { error: 'validation_error', message: 'userId is required' });
          return;
        }
        const result = await blackjack.kick(blackjackAdminKickMatch[1]!, targetUserId);
        if (!result.ok) {
          if (result.reason === 'table_not_found') {
            sendJson(res, 404, { error: 'not_found', message: 'Blackjack table not found' });
          } else if (result.reason === 'not_seated') {
            sendJson(res, 404, { error: 'not_seated', message: 'That player has no seat at this table' });
          } else if (result.reason === 'dealer_of_active_hand') {
            sendJson(res, 409, {
              error: 'dealer_of_active_hand',
              message: 'The dealer cannot be kicked while a hand is in play',
            });
          } else {
            sendJson(res, 409, {
              error: 'has_active_bet',
              message: 'That player cannot be kicked while their bet is in an open hand',
            });
          }
          return;
        }
        await audit.write({
          actorId: caller.id,
          action: 'blackjack.table.kick',
          entity: 'BlackjackTable',
          entityId: result.table.id,
          detail: { userId: targetUserId, refundedChips: result.refundedChips },
        });
        blackjackEvents.onBlackjackPlayerKicked?.(result.table.id, targetUserId);
        sendJson(res, 200, {
          table: await enrichBlackjackTable(result.table),
          refundedChips: result.refundedChips,
          walletBalance: result.walletBalance,
        });
        return;
      }

      sendJson(res, 404, { error: 'not_found', path: url.pathname });
    })().catch((err: unknown) => {
      console.error('Unhandled request error:', err);
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'internal_error', message: 'Internal server error' });
      }
    });
  });

  // WS-01 — Socket.IO gateway on the same HTTP server: JWT auth on
  // connect, tournament/table rooms, `game:state` snapshot. The
  // returned server is kept (ADMIN-01) so the admin overview can count
  // who is online right now.
  gatewayIo = createGateway(server, {
    auth,
    users,
    tournaments,
    registrations,
    tables,
    gameStates,
    chat: config.chat,
    chatMutes: config.chatMutes,
    chatRateLimiter: config.chatRateLimiter,
    results,
    eliminations: config.eliminations,
    audit,
    reconnectGraceMs: config.reconnectGraceMs,
    turnTimeoutMs: config.turnTimeoutMs,
    corsAllowedOrigins: config.corsAllowedOrigins,
    blackjack,
    blackjackBettingTimeoutMs: config.blackjackBettingTimeoutMs,
    blackjackTurnTimeoutMs: config.blackjackTurnTimeoutMs,
    blackjackDeck: config.blackjackDeck,
    blackjackEvents,
  });

  return server;
}
