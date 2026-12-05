import type { Server as HttpServer } from 'node:http';
import {
  applyHandAction,
  applyTimeout,
  BettingError,
  canMergeTables,
  completeHand,
  createHand,
  createTimerForTurn,
  createWaitingHand,
  dealHand,
  HandError,
  mergeTables,
  mergeWouldDissolveTable,
  pointsForRank,
  publicHandView,
  startNextHand,
  TURN_TIMEOUT_MS,
  type BettingActionType,
  type HandState,
  type TableSnapshot,
  type TurnTimer,
} from '@company-poker-club/poker-engine';
import { Server as SocketServer, type Socket } from 'socket.io';
import { bearerToken, verifyJwt, type AuthConfig, type JwtPayload } from './auth.ts';
import type { AuditLogStore } from './audit.ts';
import { createSocketCorsChecker, DEFAULT_ALLOWED_ORIGINS } from './cors.ts';
import {
  CHAT_MESSAGE_MAX_LENGTH,
  chatDisplayName,
  cleanChatText,
  InMemoryChatMuteStore,
  InMemoryChatRateLimiter,
  InMemoryChatStore,
  isChatScope,
  type ChatMuteStore,
  type ChatRateLimiter,
  type ChatScope,
  type ChatStore,
} from './chat.ts';
import {
  buildGameStateSnapshot,
  InMemoryGameStateStore,
  type GameStateStore,
} from './game-state.ts';
import {
  InMemoryIdempotencyStore,
  type IdempotencyStore,
} from './idempotency.ts';
import {
  graceRemainingMs,
  InMemoryReconnectStore,
  isWithinGrace,
  RECONNECT_GRACE_MS,
  type ReconnectStore,
} from './reconnect.ts';
import type { RegistrationStore } from './registrations.ts';
import {
  buildTournamentStandings,
  InMemoryTournamentEliminationStore,
  InMemoryTournamentResultStore,
  type TournamentEliminationStore,
  type TournamentResultRecord,
  type TournamentResultStore,
} from './results.ts';
import { pickDealerSeatNumber, toPublicTable, type MergeTablePlan, type TableRecord, type TableStore } from './tables.ts';
import type { TournamentStore } from './tournaments.ts';
import { deriveFullName, type UserStore } from './users.ts';

/**
 * WS-01 — Socket.IO gateway: auth + rooms + game state snapshot
 * (PRD §9, docs/api-contract.md §2/§3).
 *
 * Connection flow (PRD §9.1): login → JWT → connect → validate JWT →
 * join tournament room → join table room → receive `game:state`.
 *
 * Auth: the JWT from login is sent as `auth: { token }` on connect
 * (Socket.IO convention); an `Authorization: Bearer` header is also
 * accepted. A missing, malformed or expired token is rejected in the
 * connection middleware, so the client sees `connect_error` with
 * message `unauthorized` and never reaches a room. The middleware also
 * resolves the user from the store (QA-03): a disabled account's token
 * is rejected, and the role is read from the database, not the token.
 *
 * Rooms (PRD §10 "Validate session và room permissions"):
 * - `tournament:<id>` — a registered player of that tournament, or an
 *   admin. Receives `tournament:updated` / `tournament:started`.
 * - `table:<id>` — a player seated at that table, or an admin
 *   (spectator: not a hand player, so `privateHandView` gives them no
 *   hole cards). Receives the per-table game events.
 *
 * `game:join_table` also joins the table's tournament room, and the
 * server answers the joining socket — only that socket — with a
 * `game:state` snapshot: the public table plus the hand as a *private*
 * view for the requester (their own hole cards only; the deck never
 * leaves the server, PRD §9.3).
 *
 * Ack protocol: every handler takes an optional ack callback. With an
 * ack, the server answers `{ ok: true, ... }` or
 * `{ ok: false, error: <code>, message: <...> }`. Without an ack, a
 * failure is also emitted as `gateway:error` so a fire-and-forget
 * client still learns about it. Error codes: `invalid_payload`,
 * `tournament_not_found`, `not_registered`, `table_not_found`,
 * `not_seated`.
 *
 * WS-02 — `game:start_hand` (admin only) deals a hand at a table, and
 * `game:action` applies one player action:
 * - `game:action` payload: `{ tableId, action, amount?, idempotencyKey,
 *   handId? }` where `action` is a betting action (`fold` / `check` /
 *   `call` / `bet` / `raise` / `all-in`), `amount` is the raise-to total
 *   for `bet` / `raise` (the engine rejects an amount on the other
 *   actions), `idempotencyKey` is a client-generated UUID, and `handId`
 *   — when present — must match the live hand's `handNumber`.
 * - The sender must hold an active seat at the table (admin spectators
 *   cannot act). The action is validated by the engine (`applyHandAction`):
 *   an illegal action is rejected with the engine's stable error code
 *   (`not_your_turn`, `illegal_check`, `raise_too_small`, …) and the
 *   hand is untouched.
 * - On success the hand is stored and `game:action_updated` is broadcast
 *   to the whole table room — the *public* hand view, so no hole cards
 *   or deck ever leak to another player — and the sender's ack carries
 *   `{ ok: true, tableId, handNumber, action }`. An action that ends the
 *   hand early (everyone else folded) also broadcasts
 *   `game:hand_completed` with the winner and payouts.
 * - Idempotency: a replayed key answers with the stored ack result plus
 *   `duplicate: true` and applies nothing — no state change, no second
 *   broadcast. Only successfully applied actions record their key.
 * - Actions at one table are serialized (a per-table promise chain) so
 *   two actions arriving together cannot both apply against the same
 *   stale hand state and lose one of them; the same serialization
 *   covers `game:start_hand`.
 *
 * CORS is an allowlist (issue #58, see `cors.ts`): only the origins
 * in `CORS_ALLOWED_ORIGINS` (dev default: the local web app on
 * :3000) may connect from a browser or read REST responses; the JWT
 * is still the auth boundary, origin is a second layer.
 *
 * WS-03 — disconnect / reconnect with a 60s grace period:
 * - A disconnect never costs a seat or chips: seats live in the table
 *   store and the live hand in the game-state store, so dropping a
 *   socket changes neither. The gateway only records *when* a seated
 *   player dropped (see `reconnect.ts`) and tells the table room with
 *   `game:player_disconnected` (`graceEndsAt`, so the UI can show a
 *   "reconnecting…" countdown). A second tab of the same player still
 *   in the room means no disconnect is recorded at all.
 * - `game:reconnect` (`{ tableId }`) resumes the session: the player
 *   rejoins the table + tournament rooms and receives the latest
 *   `game:state` snapshot (their own hole cards, never the deck). No
 *   action is replayed — the snapshot *is* the current state — and
 *   the room hears `game:player_reconnected`. The ack is
 *   `{ ok: true, tableId, reconnected, graceRemainingMs }`: `reconnected`
 *   is true when a disconnect record was resumed, `graceRemainingMs`
 *   is the grace left at reconnect time (0 when expired or absent).
 *   Reconnecting after grace still works — the seat is kept — the
 *   player just may have been auto-played in the meantime.
 * - Turn timer (ENG-04 engine, driven here): after every deal and
 *   every action the gateway arms a turn timer for the player to act
 *   (default `TURN_TIMEOUT_MS`, 20s). When it fires, the fallback
 *   (Check if legal, else Fold) is applied through the hand machine
 *   and broadcast as `game:action_updated` with `timeout: true`
 *   (plus `game:hand_completed` when the hand ends). While the player
 *   to act is disconnected and still inside grace, the timer waits
 *   for grace to end instead of firing — the timer only auto-plays
 *   *after* grace. A player who reconnects after their turn deadline
 *   slipped by gets a fresh full turn instead of being auto-played
 *   the instant they return.
 *
 * CHAT-01 — table chat + tournament chat (see `chat.ts`):
 * - `chat:send` (`{ scope, scopeId, text }`) posts one message. Scope
 *   `table` is only for the seated players of that table (admins may
 *   spectate + speak); scope `tournament` is only for the registered
 *   players of that tournament (or admins). The message carries the
 *   sender's display name + avatar (snapshotted from the user record)
 *   and a server timestamp, and is broadcast as `chat:new_message`
 *   to the scope's room — so table chat never leaves its table, and
 *   tournament chat reaches every registered player at any table.
 * - History: joining a room also sends `chat:history` (recent
 *   messages, oldest first) to the joining socket only, so a player
 *   who joins late still sees what was said.
 * - Blank text is rejected as `invalid_payload`; text over the
 *   500-char product limit as `message_too_long`; unknown
 *   scopes/rooms and unseated/unregistered senders are rejected with
 *   the usual room codes. Control characters are stripped before the
 *   message is stored (CHAT-02 sanitization).
 *
 * CHAT-02 — chat moderation (see `chat.ts`):
 * - `chat:mute` (`{ scope, scopeId, userId, muted, durationMs? }`,
 *   admin only) mutes/unmutes one user in one room; a mute lasts
 *   until unmuted or `durationMs` elapses (max 24h). The room hears
 *   `chat:muted` (`{ scope, scopeId, userId, muted, mutedUntil }`).
 *   A muted user sending in that room gets `muted` and nothing is
 *   broadcast; the mute is per-room, so table and tournament chat
 *   are moderated independently.
 * - Per-user rate limit: 10 accepted messages per 10s sliding window
 *   (both scopes share one budget). A burst past that is rejected
 *   with `rate_limited` (ack carries `retryAfterMs`); rejected
 *   messages never consume budget.
 * - Isolation (PRD: "chat server lỗi, người chơi vẫn tiếp tục được
 *   ván Poker"): the chat path is fallible by design — a chat store
 *   that throws answers `chat_unavailable` on `chat:send`, history
 *   failures never break a join, and the game handlers
 *   (`game:start_hand`, `game:action`, …) never touch the chat
 *   store, so killing chat leaves the game running. `chat:mute`
 *   keeps working too: mutes live in their own store, not the
 *   message store.
 *
 * LB-01 — tournament completion (see `results.ts`):
 * - When a hand completes, its result is persisted to the table's
 *   seats (chips after the hand; 0-chip players are eliminated and
 *   their seat goes inactive), the eliminations are recorded in
 *   elimination order, and the room hears `game:player_eliminated`
 *   with the player's final rank and points.
 * - When exactly one player still has chips anywhere in the
 *   tournament, it closes: status COMPLETED, one `TournamentResult`
 *   row per player (rank by elimination order, champion rank 1) and
 *   the `UserPoints` aggregates move in the same atomic step, an
 *   audit row (`tournament.complete`, actor `system`), and the
 *   tournament room hears `tournament:completed` +
 *   `leaderboard:updated`. Recording is idempotent — re-running
 *   completion changes nothing — and `game:start_hand` on a completed
 *   tournament is rejected with `tournament_completed`.
 * - Persistence is best-effort around the game: a seat write that
 *   fails is logged and the hand still broadcasts, so a DB outage
 *   never freezes a table mid-tournament; the next hand completion
 *   (or the next `game:start_hand`) retries the completion check.
 *
 * LB-01b — multi-table merge (ENG-04 engine, wired here):
 * - After a hand completes, when every table is between hands and the
 *   survivors fit on fewer tables, the tables merge: the survivors
 *   are re-seated (balanced, ≤ 6 per table) onto the surviving
 *   tables, the dissolved tables close (`CLOSED`), and each surviving
 *   table gets a fresh dealer seat. Eliminated players' seats are
 *   kept (renumbered after the survivors) — the final standings need
 *   every seat ever dealt in.
 * - The merge runs after the completing hand's table lock releases,
 *   holding every involved table's lock (in id order) so a hand can
 *   never be dealt from pre-merge seats while the merge is re-seating
 *   them, and never while any table is mid-hand. A merge that would
 *   dissolve nothing, or that finds a table mid-hand, is a no-op.
 * - Moved players' sockets leave the dissolved table room, join the
 *   new one, and receive a fresh `game:state` snapshot (plus the new
 *   table's chat history); every socket at a surviving table gets a
 *   fresh snapshot too (seats and dealer changed); the tournament
 *   room hears `game:table_balanced` with the new layout.
 * - A table whose stored hand went stale because of a merge deals its
 *   next hand fresh from its current seats (keeping the hand-number
 *   sequence) instead of advancing the old hand; `game:start_hand`
 *   on a dissolved table is rejected with `table_closed`.
 */

export interface GatewayDeps {
  auth: AuthConfig;
  users: UserStore;
  tournaments: TournamentStore;
  registrations: RegistrationStore;
  tables: TableStore;
  /** Live hands per table; defaults to a fresh in-memory store. */
  gameStates?: GameStateStore;
  /** Processed action keys; defaults to a fresh in-memory store. */
  idempotency?: IdempotencyStore;
  /** Disconnect records; defaults to a fresh in-memory store. */
  reconnect?: ReconnectStore;
  /** Chat messages + history; defaults to a fresh in-memory store. */
  chat?: ChatStore;
  /** Admin mutes; defaults to a fresh in-memory store. */
  chatMutes?: ChatMuteStore;
  /** Per-user chat rate limit; defaults to a fresh in-memory limiter. */
  chatRateLimiter?: ChatRateLimiter;
  /** Tournament results + points; defaults to a fresh in-memory store. */
  results?: TournamentResultStore;
  /** Elimination order per tournament; defaults to a fresh in-memory store. */
  eliminations?: TournamentEliminationStore;
  /** Audit log for tournament completion; optional — skipped when absent. */
  audit?: AuditLogStore;
  /** Grace period after a disconnect (ms). Defaults to `RECONNECT_GRACE_MS` (60s). */
  reconnectGraceMs?: number;
  /** Turn length (ms). Defaults to `TURN_TIMEOUT_MS` (20s). */
  turnTimeoutMs?: number;
  /**
   * CORS allowlist (issue #58) for the Socket.IO handshake: only
   * these origins may connect from a browser. Defaults to
   * `DEFAULT_ALLOWED_ORIGINS` (the local web app on :3000) when
   * omitted. A connection with no `Origin` header (non-browser client)
   * is allowed through — see `cors.ts`.
   */
  corsAllowedOrigins?: string[];
}

export interface GatewaySocketData {
  userId: string;
  email: string;
  role: string;
}

type GatewaySocket = Socket;

type Ack = (result: Record<string, unknown>) => void;

export function tournamentRoomId(tournamentId: string): string {
  return `tournament:${tournamentId}`;
}

export function tableRoomId(tableId: string): string {
  return `table:${tableId}`;
}

function isAck(value: unknown): value is Ack {
  return typeof value === 'function';
}

function fail(socket: GatewaySocket, ack: unknown, error: string, message: string): void {
  if (isAck(ack)) {
    ack({ ok: false, error, message });
    return;
  }
  socket.emit('gateway:error', { error, message });
}

function ok(ack: unknown, extra: Record<string, unknown> = {}): void {
  if (isAck(ack)) ack({ ok: true, ...extra });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringField(payload: unknown, field: string): string | null {
  if (!isRecord(payload)) return null;
  const value = payload[field];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

const ACTION_TYPES: readonly BettingActionType[] = [
  'fold',
  'check',
  'call',
  'bet',
  'raise',
  'all-in',
];

/** Hand phases in which betting is live (an action can be applied). */
const BETTING_PHASES: readonly string[] = ['pre-flop', 'flop', 'turn', 'river'];

/** CHAT-02 — longest a `chat:mute` may last (24h; longer mutes are rejected). */
const MAX_MUTE_DURATION_MS = 24 * 60 * 60 * 1000;

function isEngineError(error: unknown): error is BettingError | HandError {
  return error instanceof BettingError || error instanceof HandError;
}

/**
 * Serialize mutations at one table: each table gets a promise chain, so
 * a second `game:action` (or `game:start_hand`) waits for the first to
 * finish applying before it reads the hand. Without this, two actions
 * arriving together could both apply against the same stale hand state
 * and the second store would silently drop the first. The chain never
 * breaks: a rejection is swallowed for chaining purposes while the
 * caller still awaits (and handles) the real result.
 */
function createTableLocks(): (tableId: string, fn: () => Promise<void>) => Promise<void> {
  const chains = new Map<string, Promise<void>>();
  return (tableId, fn) => {
    const previous = chains.get(tableId) ?? Promise.resolve();
    const run = previous.then(fn);
    chains.set(
      tableId,
      run.then(
        () => undefined,
        () => undefined,
      ),
    );
    return run;
  };
}

export function createGateway(httpServer: HttpServer, deps: GatewayDeps): SocketServer {
  const { auth, users, tournaments, registrations, tables } = deps;
  const gameStates = deps.gameStates ?? new InMemoryGameStateStore();
  const idempotency = deps.idempotency ?? new InMemoryIdempotencyStore();
  const reconnects = deps.reconnect ?? new InMemoryReconnectStore();
  const chat = deps.chat ?? new InMemoryChatStore();
  const chatMutes = deps.chatMutes ?? new InMemoryChatMuteStore();
  const chatRateLimiter = deps.chatRateLimiter ?? new InMemoryChatRateLimiter();
  const results = deps.results ?? new InMemoryTournamentResultStore();
  const eliminations = deps.eliminations ?? new InMemoryTournamentEliminationStore();
  const audit = deps.audit;
  const reconnectGraceMs = deps.reconnectGraceMs ?? RECONNECT_GRACE_MS;
  const turnTimeoutMs = deps.turnTimeoutMs ?? TURN_TIMEOUT_MS;
  const runAtTable = createTableLocks();

  /** Tables each connected socket is seated at (socket id → table ids). */
  const seatedBySocket = new Map<string, Set<string>>();

  /** LB-01 — tournaments with a completion already running (re-run guard). */
  const finalizingTournaments = new Set<string>();

  const io = new SocketServer(httpServer, {
    // CORS (issue #58) — the allowlist replaces the old open
    // `origin: true`: only the web app's origin(s) may connect from a
    // browser; anything else is refused at the handshake. The JWT is
    // still the auth boundary — origin is a second layer, not a
    // replacement for it.
    cors: {
      origin: createSocketCorsChecker(deps.corsAllowedOrigins ?? [...DEFAULT_ALLOWED_ORIGINS]),
      credentials: true,
    },
  });

  /**
   * CHAT-02 — chat is isolated from the game path: a chat store that
   * throws must never break a join/reconnect (history is best-effort)
   * or a game action. History failures are swallowed here; `chat:send`
   * / `chat:mute` answer `chat_unavailable` instead.
   */
  function emitChatHistory(socket: GatewaySocket, scope: ChatScope, scopeId: string): void {
    try {
      socket.emit('chat:history', {
        scope,
        scopeId,
        messages: chat.history(scope, scopeId),
        serverTime: new Date().toISOString(),
      });
    } catch {
      // History is best-effort: the join already succeeded.
    }
  }
  /** Broadcast a hand update to the whole table room (public view only). */
  function broadcastActionUpdated(
    tableId: string,
    hand: HandState,
    action: Record<string, unknown>,
    extra: Record<string, unknown> = {},
  ): void {
    io.to(tableRoomId(tableId)).emit('game:action_updated', {
      tableId,
      handNumber: hand.handNumber,
      action,
      hand: publicHandView(hand),
      serverTime: new Date().toISOString(),
      ...extra,
    });
  }

  /** Broadcast an early hand win to the whole table room. */
  function broadcastHandCompleted(tableId: string, hand: HandState): void {
    io.to(tableRoomId(tableId)).emit('game:hand_completed', {
      tableId,
      handNumber: hand.handNumber,
      hand: publicHandView(hand),
      winnerId: hand.winnerId,
      payouts: hand.payouts,
      serverTime: new Date().toISOString(),
    });
  }

  /**
   * LB-01b — the players still standing at one table. A table with a
   * live hand reports the hand's players — every player dealt into a
   * live hand is still standing (nobody is eliminated until the hand
   * completes), including a player who is all-in for their last
   * chips: their seat still shows pre-hand chips and the hand shows
   * 0, but they may still win the pot. A table between hands reports
   * its active seats — a completed hand's chips are already persisted
   * to the seats, and the stored hand may be stale after a merge
   * moved players in or out, so it must never stand in for the seats.
   * (A stale completed hand undercounts the field: the merge's moved
   * players vanish from it, which once closed a tournament early
   * with a 400-chip "champion" and announced elimination ranks that
   * the final standings then contradicted.)
   */
  function survivorsAtTable(table: TableRecord): { userId: string; chips: number }[] {
    const hand = gameStates.getHand(table.id);
    if (hand && hand.phase !== 'hand-completed' && hand.phase !== 'waiting') {
      return hand.players.map((player) => ({ userId: player.id, chips: player.chips }));
    }
    return table.seats
      .filter((seat) => seat.isActive && seat.chipBalance > 0)
      .map((seat) => ({ userId: seat.userId, chips: seat.chipBalance }));
  }

  /**
   * LB-01 — players who still have chips anywhere in the tournament.
   */
  async function alivePlayers(
    tournamentId: string,
  ): Promise<{ userId: string; chips: number }[]> {
    const tableList = await tables.listByTournament(tournamentId);
    const alive = new Map<string, number>();
    for (const table of tableList) {
      // LB-01b — a dissolved table's seats live on at the surviving
      // tables; its rows are history, not live players.
      if (table.status === 'CLOSED') continue;
      for (const survivor of survivorsAtTable(table)) {
        alive.set(survivor.userId, survivor.chips);
      }
    }
    return [...alive.entries()].map(([userId, chips]) => ({ userId, chips }));
  }

  /** Broadcast a tournament's final standings to its room. */
  function broadcastTournamentCompleted(
    tournamentId: string,
    resultRows: readonly TournamentResultRecord[],
  ): void {
    const serverTime = new Date().toISOString();
    const standings = resultRows.map((row) => ({
      userId: row.userId,
      finalRank: row.finalRank,
      finalChips: row.finalChips,
      pointsEarned: row.pointsEarned,
    }));
    const payload = {
      tournamentId,
      championId: resultRows.find((row) => row.finalRank === 1)?.userId ?? null,
      results: standings,
      serverTime,
    };
    io.to(tournamentRoomId(tournamentId)).emit('tournament:completed', payload);
    io.to(tournamentRoomId(tournamentId)).emit('leaderboard:updated', {
      tournamentId,
      results: standings,
      serverTime,
    });
  }

  /**
   * LB-01 — close a tournament once its results exist: flip the
   * status to COMPLETED and (when the status was not COMPLETED yet)
   * tell the room. Returns null when the tournament does not exist,
   * is cancelled, or still has more than one player standing.
   * Idempotent: when results already exist, the only writes are the
   * status repair above — a second run never re-records results or
   * re-awards points.
   */
  async function finalizeTournament(tournamentId: string): Promise<{ created: boolean } | null> {
    if (finalizingTournaments.has(tournamentId)) return null;
    finalizingTournaments.add(tournamentId);
    try {
      const tournament = await tournaments.findById(tournamentId);
      if (!tournament || tournament.status === 'CANCELLED') return null;
      const existing = await results.listByTournament(tournamentId);
      if (existing.length > 0) {
        if (tournament.status !== 'COMPLETED') {
          await tournaments.updateStatus(tournamentId, 'COMPLETED');
          broadcastTournamentCompleted(tournamentId, existing);
        }
        return { created: false };
      }
      const alive = await alivePlayers(tournamentId);
      if (alive.length !== 1) return null;
      const champion = alive[0]!;
      const tableList = await tables.listByTournament(tournamentId);
      const playerIds = [...new Set(tableList.flatMap((t) => t.seats.map((s) => s.userId)))];
      const standings = buildTournamentStandings({
        playerIds,
        eliminations: eliminations.listByTournament(tournamentId),
        championId: champion.userId,
        championChips: champion.chips,
      });
      let recorded: { created: boolean; results: TournamentResultRecord[] };
      try {
        recorded = await results.recordResults(tournamentId, standings);
      } catch (error) {
        console.error(`[lb-01] failed to record results for tournament ${tournamentId}:`, error);
        return null;
      }
      if (!recorded.created) {
        // Lost a race with another completion: ensure the status, but
        // do not re-broadcast — the winning run already told the room.
        if (tournament.status !== 'COMPLETED') {
          await tournaments.updateStatus(tournamentId, 'COMPLETED');
          broadcastTournamentCompleted(tournamentId, recorded.results);
        }
        return { created: false };
      }
      await tournaments.updateStatus(tournamentId, 'COMPLETED');
      if (audit) {
        try {
          await audit.write({
            actorId: 'system',
            action: 'tournament.complete',
            entity: 'Tournament',
            entityId: tournamentId,
            detail: { championId: champion.userId, playerCount: playerIds.length, results: standings },
          });
        } catch {
          // Audit is best-effort: the results are already recorded.
        }
      }
      broadcastTournamentCompleted(tournamentId, recorded.results);
      // The tournament is over: drop the live hands (and their turn
      // timers) so no table can deal another hand. No table is
      // mid-hand here — completion only runs with one player left.
      for (const table of tableList) {
        gameStates.clearHand(table.id);
        clearArmedTimer(table.id);
      }
      return { created: true };
    } finally {
      finalizingTournaments.delete(tournamentId);
    }
  }

  /**
   * LB-01 — close the tournament when a table just played down to one
   * player and that player is the last one standing anywhere. Used by
   * the `game:start_hand` path when `startNextHand` refuses to deal:
   * the hand-completion hook is the normal trigger, this is the retry
   * when that hook could not run (e.g. its seat write failed).
   */
  async function finalizeTournamentIfSingleSurvivor(tournamentId: string): Promise<boolean> {
    const alive = await alivePlayers(tournamentId);
    if (alive.length !== 1) return false;
    const finalized = await finalizeTournament(tournamentId);
    return finalized !== null;
  }

  /**
   * LB-01 — persist one completed hand and, when it ends the
   * tournament, close it. Runs after `game:hand_completed` is
   * broadcast, inside the table's serialized mutation lock:
   * 1. seats take the hand's final chips (0-chip players go inactive);
   * 2. each player the engine eliminated is recorded in elimination
   *    order and announced with their final rank + points (rank =
   *    survivors + position among this hand's eliminations, most
   *    chips at hand start first);
   * 3. with exactly one player left standing, the tournament closes.
   * A seat write that fails is logged and skipped — the game never
   * blocks on persistence (the next hand completion or `start_hand`
   * retries the completion check).
   * Returns the tournament id when more than one player is still
   * standing — the caller then tries a table merge (LB-01b) after
   * this table's lock releases — or null when the table is unknown,
   * the tournament just closed, or nobody is left.
   */
  async function onHandCompleted(tableId: string, completedHand: HandState): Promise<string | null> {
    const table = await tables.findById(tableId);
    if (!table) return null;
    const tournamentId = table.tournamentId;
    try {
      await tables.updateSeats(
        tableId,
        completedHand.players.map((player) => ({
          userId: player.id,
          chipBalance: player.chips,
          isActive: player.chips > 0,
        })),
      );
    } catch (error) {
      console.error(
        `[lb-01] failed to persist hand ${completedHand.handNumber} seats at table ${tableId}:`,
        error,
      );
    }
    const alive = await alivePlayers(tournamentId);
    // Most chips at hand start = eliminated latest in this hand =
    // best rank among this hand's eliminations. For an eliminated
    // player `contributed` is exactly their starting stack (they put
    // everything in and won nothing back), so it is the tie-break.
    // The user-id tie-break MUST match buildTournamentStandings: on a
    // full tie (same hand, same chips) the smaller user id sorts
    // earlier there, i.e. takes the worse rank — so here the larger
    // user id must come first (best rank). Sorting user id ascending
    // here would announce ranks the final standings then contradict.
    const eliminatedThisHand = completedHand.eliminatedPlayerIds
      .map((userId) => {
        const player = completedHand.players.find((p) => p.id === userId);
        return { userId, chipsAtHandStart: player?.contributed ?? 0 };
      })
      .sort((a, b) => {
        if (a.chipsAtHandStart !== b.chipsAtHandStart) {
          return b.chipsAtHandStart - a.chipsAtHandStart;
        }
        return a.userId > b.userId ? -1 : a.userId < b.userId ? 1 : 0;
      });
    const serverTime = new Date().toISOString();
    eliminatedThisHand.forEach((elim, index) => {
      const recorded = eliminations.record(tournamentId, {
        userId: elim.userId,
        tournamentId,
        tableId,
        handNumber: completedHand.handNumber,
        chipsAtHandStart: elim.chipsAtHandStart,
        eliminatedAt: new Date(),
      });
      if (!recorded) return;
      const finalRank = alive.length + index + 1;
      io.to(tournamentRoomId(tournamentId)).emit('game:player_eliminated', {
        tableId,
        tournamentId,
        userId: elim.userId,
        handNumber: completedHand.handNumber,
        finalRank,
        pointsEarned: pointsForRank(finalRank),
        serverTime,
      });
    });
    if (alive.length === 1) {
      await finalizeTournament(tournamentId);
      return null;
    } else if (alive.length === 0) {
      console.error(
        `[lb-01] tournament ${tournamentId} has no players with chips after hand ${completedHand.handNumber} at table ${tableId}`,
      );
      return null;
    }
    return tournamentId;
  }

  /**
   * Run a function while holding several tables' locks, in table-id
   * order. Every multi-table mutation uses the same order, so two of
   * them can never deadlock waiting on each other's tables. Single
   * -table paths take only one lock, so they never hold a lock this
   * helper wants while waiting on one it holds.
   */
  async function runAtTablesSorted<T>(tableIds: readonly string[], fn: () => Promise<T>): Promise<T> {
    let result: T | undefined;
    const sorted = [...tableIds].sort();
    const run = async (index: number): Promise<void> => {
      if (index >= sorted.length) {
        result = await fn();
        return;
      }
      await runAtTable(sorted[index]!, () => run(index + 1));
    };
    await run(0);
    return result as T;
  }

  /**
   * LB-01b — merge a tournament's tables when the survivors fit on
   * fewer of them. Runs after a hand-completion's table lock releases
   * (see the `game:action` / timer / `game:start_hand` paths), so it
   * never runs while holding a table lock: it takes every involved
   * table's lock (in id order) itself, re-checks that all tables are
   * still between hands, and only then re-seats anyone. A hand that
   * starts while the merge is deciding blocks the merge (the table
   * is mid-hand by the time the locks are held), and a hand that
   * starts after the merge sees the new seats.
   *
   * Returns the merged layout, or null when no merge was needed (one
   * table left, no table dissolvable, or any table mid-hand) or the
   * store refused the merge. A store failure is logged and swallowed
   * — the game never blocks on the merge; the next hand completion
   * retries it.
   */
  async function tryMergeTables(
    tournamentId: string,
  ): Promise<{ tables: TableRecord[]; closedTableIds: string[] } | null> {
    const openTables = (await tables.listByTournament(tournamentId)).filter(
      (table) => table.status !== 'CLOSED',
    );
    if (openTables.length < 2) return null;
    const tableIds = openTables.map((table) => table.id);
    return runAtTablesSorted(tableIds, async () => {
      // Re-read inside the locks: a hand may have started at one of
      // these tables since the caller decided to try a merge.
      const fresh = (await tables.listByTournament(tournamentId)).filter(
        (table) => table.status !== 'CLOSED',
      );
      if (fresh.length < 2) return null;
      // LB-01b — survivorsAtTable: a live hand's players are all still
      // standing; between hands the seats are authoritative (a
      // completed hand may be stale after a merge moved players in).
      // A completed hand counts as between hands — the engine only
      // blocks the betting/showdown phases.
      const snapshots: TableSnapshot[] = fresh.map((table) => {
        const hand = gameStates.getHand(table.id);
        return {
          id: table.id,
          playerIds: survivorsAtTable(table).map((survivor) => survivor.userId),
          handPhase: hand ? hand.phase : null,
        };
      });
      let merged: TableSnapshot[];
      try {
        if (!canMergeTables(snapshots) || !mergeWouldDissolveTable(snapshots)) return null;
        merged = mergeTables(snapshots);
      } catch (error) {
        console.error(`[lb-01b] merge check failed for tournament ${tournamentId}:`, error);
        return null;
      }
      const mergedIds = new Set(merged.map((entry) => entry.id));
      const closedTableIds = fresh.map((table) => table.id).filter((id) => !mergedIds.has(id));
      // Chips per survivor, from the same source as the snapshots.
      const chipsByUser = new Map<string, number>();
      for (const table of fresh) {
        for (const survivor of survivorsAtTable(table)) {
          chipsByUser.set(survivor.userId, survivor.chips);
        }
      }
      const plans: MergeTablePlan[] = merged.map((entry) => ({
        tableId: entry.id,
        seats: entry.playerIds.map((userId) => ({
          userId,
          chipBalance: chipsByUser.get(userId) ?? 0,
        })),
        dealerSeatNumber: pickDealerSeatNumber(entry.playerIds.length),
      }));
      let result: { tables: TableRecord[]; closedTableIds: string[] } | null;
      try {
        result = await tables.applyMerge(tournamentId, plans, closedTableIds);
      } catch (error) {
        console.error(`[lb-01b] failed to merge tables for tournament ${tournamentId}:`, error);
        return null;
      }
      if (!result) return null;
      // Drop the completed hands at dissolved tables: they are fully
      // persisted (seats + eliminations) and no hand will ever be
      // dealt there again. Surviving tables keep their completed hand
      // — the next `game:start_hand` advances it, or deals fresh from
      // the new seats when the merge made it stale.
      for (const id of closedTableIds) {
        gameStates.clearHand(id);
        clearArmedTimer(id);
      }
      const serverTime = new Date().toISOString();
      // Sockets seated at a dissolved table move to their new table
      // room and get a fresh snapshot (plus the new table's chat
      // history, like a join). Admin spectators hold no seat, so they
      // stay — the layout broadcast below tells them where to go.
      const movedSockets = new Set<string>();
      for (const closedId of closedTableIds) {
        const roomSockets = await io.in(tableRoomId(closedId)).fetchSockets();
        for (const roomSocket of roomSockets) {
          const viewerId = (roomSocket.data as GatewaySocketData).userId;
          if (!viewerId) continue;
          const newTable = result.tables.find((candidate) =>
            candidate.seats.some((seat) => seat.userId === viewerId && seat.isActive),
          );
          if (!newTable) continue;
          const socket = io.sockets.sockets.get(roomSocket.id);
          if (!socket) continue;
          await socket.leave(tableRoomId(closedId));
          await socket.join(tableRoomId(newTable.id));
          let tablesForSocket = seatedBySocket.get(roomSocket.id);
          if (!tablesForSocket) {
            tablesForSocket = new Set<string>();
            seatedBySocket.set(roomSocket.id, tablesForSocket);
          }
          tablesForSocket.delete(closedId);
          tablesForSocket.add(newTable.id);
          socket.emit(
            'game:state',
            buildGameStateSnapshot(newTable, gameStates.getHand(newTable.id), viewerId),
          );
          emitChatHistory(socket, 'table', newTable.id);
          movedSockets.add(roomSocket.id);
        }
      }
      // Everyone at a surviving table gets a fresh snapshot too: seats
      // and the dealer changed even when the table id did not.
      for (const table of result.tables) {
        const roomSockets = await io.in(tableRoomId(table.id)).fetchSockets();
        for (const roomSocket of roomSockets) {
          const viewerId = (roomSocket.data as GatewaySocketData).userId;
          if (!viewerId || movedSockets.has(roomSocket.id)) continue;
          io.to(roomSocket.id).emit(
            'game:state',
            buildGameStateSnapshot(table, gameStates.getHand(table.id), viewerId),
          );
        }
      }
      io.to(tournamentRoomId(tournamentId)).emit('game:table_balanced', {
        tournamentId,
        tables: result.tables.map((table) => toPublicTable(table)),
        closedTableIds,
        serverTime,
      });
      return result;
    });
  }

  /**
   * WS-03 — turn-timer driver (ENG-04 engine, driven by the gateway).
   * One armed timer per table: the `TurnTimer` for the player to act
   * plus the `setTimeout` that fires it. The stored timer's deadline
   * is the *turn* deadline and never moves; the timeout only decides
   * *when* to check it: while the player to act is disconnected and
   * still inside grace, the check waits for grace to end instead of
   * firing at the turn deadline.
   */
  interface ArmedTimer {
    timer: TurnTimer;
    timeout: NodeJS.Timeout;
  }
  const armedTimers = new Map<string, ArmedTimer>();

  function clearArmedTimer(tableId: string): void {
    const armed = armedTimers.get(tableId);
    if (armed) {
      clearTimeout(armed.timeout);
      armedTimers.delete(tableId);
    }
  }

  /** When the armed timer should next be checked (grace-aware). */
  function effectiveFireAtMs(tableId: string, timer: TurnTimer, nowMs: number): number {
    const record = reconnects.find(timer.playerId, tableId);
    if (record && isWithinGrace(record, nowMs)) {
      return Math.max(timer.deadlineMs, record.graceEndsAtMs);
    }
    return timer.deadlineMs;
  }

  function scheduleArmedTimer(tableId: string, timer: TurnTimer): void {
    const existing = armedTimers.get(tableId);
    if (existing) clearTimeout(existing.timeout);
    const nowMs = Date.now();
    const delayMs = Math.max(0, effectiveFireAtMs(tableId, timer, nowMs) - nowMs);
    const timeout = setTimeout(() => {
      void onTurnTimerFired(tableId, timer);
    }, delayMs);
    // A pending turn timer must never keep the server process alive.
    timeout.unref?.();
    armedTimers.set(tableId, { timer, timeout });
  }

  /**
   * Arm (or re-arm) the turn timer for the live hand at a table. A
   * timer for the same player / hand / street keeps its original
   * deadline — re-arming must not silently grant a fresh turn.
   */
  function armTurnTimer(tableId: string, hand: HandState | null): void {
    if (!hand) {
      clearArmedTimer(tableId);
      return;
    }
    const next = createTimerForTurn(hand, Date.now(), { timeoutMs: turnTimeoutMs });
    if (!next) {
      clearArmedTimer(tableId);
      return;
    }
    const existing = armedTimers.get(tableId);
    if (
      existing &&
      existing.timer.playerId === next.playerId &&
      existing.timer.handNumber === next.handNumber &&
      existing.timer.street === next.street
    ) {
      scheduleArmedTimer(tableId, existing.timer);
      return;
    }
    scheduleArmedTimer(tableId, next);
  }

  /**
   * One timer check, serialized per table like any other mutation.
   * Re-arms for the live turn when the timer went stale, waits for
   * grace when the player to act is still inside it, and otherwise
   * auto-plays the fallback through the hand machine.
   */
  async function onTurnTimerFired(tableId: string, timer: TurnTimer): Promise<void> {
    let mergeTournamentId: string | null = null;
    await runAtTable(tableId, async () => {
      const nowMs = Date.now();
      const hand = gameStates.getHand(tableId);
      if (!hand) {
        clearArmedTimer(tableId);
        return;
      }
      const live = createTimerForTurn(hand, nowMs, { timeoutMs: turnTimeoutMs });
      if (!live) {
        clearArmedTimer(tableId);
        return;
      }
      // The turn moved on since this timer was armed: arm the live one.
      if (
        live.playerId !== timer.playerId ||
        live.handNumber !== timer.handNumber ||
        live.street !== timer.street
      ) {
        armTurnTimer(tableId, hand);
        return;
      }
      // The player to act is disconnected but still inside grace: wait
      // for grace to end instead of auto-playing.
      const record = reconnects.find(timer.playerId, tableId);
      if (record && isWithinGrace(record, nowMs)) {
        scheduleArmedTimer(tableId, timer);
        return;
      }
      const result = applyTimeout(hand, timer, nowMs);
      if (!result.timedOut) {
        // A reschedule raced the fire, or the turn is not expirable:
        // re-arm from the live hand.
        armTurnTimer(tableId, hand);
        return;
      }
      // A timeout that runs the showdown out leaves the hand in phase
      // `showdown` — the engine separates "run the showdown" from "mark
      // the hand complete". Complete it here so the room hears the
      // result exactly like an early win (see the `game:action` path).
      let state = result.state;
      if (state.phase === 'showdown') state = completeHand(state);
      gameStates.setHand(tableId, state);
      broadcastActionUpdated(
        tableId,
        state,
        { playerId: timer.playerId, type: result.action?.type },
        { timeout: true },
      );
      if (state.phase === 'hand-completed') {
        broadcastHandCompleted(tableId, state);
        // LB-01 — persist the hand, record eliminations, maybe close
        // the tournament. Inside the table lock, like the action path.
        // LB-01b — the merge itself runs after this lock releases
        // (it needs every table's lock; see tryMergeTables).
        mergeTournamentId = await onHandCompleted(tableId, state);
      }
      armTurnTimer(tableId, state);
    });
    if (mergeTournamentId) await tryMergeTables(mergeTournamentId);
  }

  // QA-03 — the middleware resolves the user from the store, so a
  // disabled account is rejected here too and the role comes from the
  // database, not from the token payload: a token issued before a
  // disable (or a role change) must not keep working for its full
  // lifetime. A missing user (deleted account) is rejected as well.
  io.use((socket, next) => {
    void (async () => {
      const raw =
        (isRecord(socket.handshake.auth) && typeof socket.handshake.auth['token'] === 'string'
          ? (socket.handshake.auth['token'] as string)
          : null) ?? bearerToken(socket.handshake.headers.authorization);
      if (!raw) return next(new Error('unauthorized'));
      let payload: JwtPayload | null;
      try {
        payload = verifyJwt(raw, auth.jwtSecret);
      } catch {
        return next(new Error('unauthorized'));
      }
      if (!payload) return next(new Error('unauthorized'));
      let user: Awaited<ReturnType<typeof users.findById>>;
      try {
        user = await users.findById(payload.sub);
      } catch {
        return next(new Error('unauthorized'));
      }
      if (!user || user.status === 'DISABLED') return next(new Error('unauthorized'));
      socket.data.userId = user.id;
      socket.data.email = user.email;
      socket.data.role = user.role;
      return next();
    })().catch(() => next(new Error('unauthorized')));
  });

  io.on('connection', (socket: GatewaySocket) => {
    const userId = socket.data.userId;
    const isAdmin = socket.data.role === 'ADMIN';

    socket.on('tournament:join', async (payload: unknown, ack: unknown) => {
      const tournamentId = stringField(payload, 'tournamentId');
      if (!tournamentId) {
        fail(socket, ack, 'invalid_payload', 'tournament:join requires { tournamentId }');
        return;
      }
      const tournament = await tournaments.findById(tournamentId);
      if (!tournament) {
        fail(socket, ack, 'tournament_not_found', `tournament ${tournamentId} does not exist`);
        return;
      }
      if (!isAdmin) {
        const registration = await registrations.findActive(tournamentId, userId);
        if (!registration) {
          fail(socket, ack, 'not_registered', 'only registered players may join this tournament room');
          return;
        }
      }
      await socket.join(tournamentRoomId(tournamentId));
      // CHAT-01 — the joining socket also gets the tournament chat
      // history, so a player who joins late sees what was said.
      emitChatHistory(socket, 'tournament', tournamentId);
      ok(ack, { tournamentId });
    });

    socket.on('game:join_table', async (payload: unknown, ack: unknown) => {
      const tableId = stringField(payload, 'tableId');
      if (!tableId) {
        fail(socket, ack, 'invalid_payload', 'game:join_table requires { tableId }');
        return;
      }
      const table = await tables.findById(tableId);
      if (!table) {
        fail(socket, ack, 'table_not_found', `table ${tableId} does not exist`);
        return;
      }
      const seated = table.seats.some((seat) => seat.userId === userId && seat.isActive);
      if (!seated && !isAdmin) {
        fail(socket, ack, 'not_seated', 'only seated players may join this table room');
        return;
      }
      await socket.join(tableRoomId(tableId));
      await socket.join(tournamentRoomId(table.tournamentId));
      if (seated) {
        // WS-03 — remember the seat so a later socket drop can record
        // the disconnect (admin spectators hold no seat).
        let tablesForSocket = seatedBySocket.get(socket.id);
        if (!tablesForSocket) {
          tablesForSocket = new Set<string>();
          seatedBySocket.set(socket.id, tablesForSocket);
        }
        tablesForSocket.add(tableId);
      }
      const snapshot = buildGameStateSnapshot(table, gameStates.getHand(tableId), userId);
      socket.emit('game:state', snapshot);
      // CHAT-01 — table history + tournament history, to this socket
      // only, so a player who joins late sees what was said.
      emitChatHistory(socket, 'table', tableId);
      emitChatHistory(socket, 'tournament', table.tournamentId);
      ok(ack, { tableId });
    });

    socket.on('game:leave_table', async (payload: unknown, ack: unknown) => {
      const tableId = stringField(payload, 'tableId');
      if (!tableId) {
        fail(socket, ack, 'invalid_payload', 'game:leave_table requires { tableId }');
        return;
      }
      seatedBySocket.get(socket.id)?.delete(tableId);
      await socket.leave(tableRoomId(tableId));
      ok(ack, { tableId });
    });

    // CHAT-01 — post one chat message to a table room or a tournament
    // room. Table chat is only for the seated players of that table
    // (admins may spectate + speak); tournament chat is only for the
    // registered players of that tournament (or admins). The message
    // carries the sender's display name + avatar (snapshotted from the
    // user record) and a server timestamp, and is broadcast to the
    // scope's room as `chat:new_message` — table chat never leaves its
    // table, tournament chat reaches every registered player at any
    // table. The ack carries the stored message, so the sender can
    // render it immediately (the broadcast reaches them too, and the
    // UI dedupes by message id).
    //
    // CHAT-02 — moderation, in order: mute (`muted`), then the
    // per-user rate limit (`rate_limited`, ack carries `retryAfterMs`),
    // then store + broadcast. A muted or throttled message is never
    // stored and never broadcast, and never consumes rate budget. The
    // store + broadcast are wrapped so a chat failure answers
    // `chat_unavailable` instead of breaking the socket or the game.
    socket.on('chat:send', async (payload: unknown, ack: unknown) => {
      if (!isRecord(payload)) {
        fail(socket, ack, 'invalid_payload', 'chat:send requires { scope, scopeId, text }');
        return;
      }
      const scope = payload['scope'];
      if (!isChatScope(scope)) {
        fail(socket, ack, 'invalid_payload', 'chat:send requires scope "table" or "tournament"');
        return;
      }
      const scopeId = stringField(payload, 'scopeId');
      const cleaned = cleanChatText(payload['text']);
      if (!scopeId || !cleaned.ok) {
        if (!cleaned.ok && cleaned.error === 'message_too_long') {
          fail(
            socket,
            ack,
            'message_too_long',
            `chat messages are at most ${CHAT_MESSAGE_MAX_LENGTH} characters`,
          );
          return;
        }
        fail(
          socket,
          ack,
          'invalid_payload',
          'chat:send requires { scope, scopeId, text } with non-empty text',
        );
        return;
      }
      const text = cleaned.text;
      let roomId: string;
      if (scope === 'table') {
        const table = await tables.findById(scopeId);
        if (!table) {
          fail(socket, ack, 'table_not_found', `table ${scopeId} does not exist`);
          return;
        }
        const seated = table.seats.some((seat) => seat.userId === userId && seat.isActive);
        if (!seated && !isAdmin) {
          fail(socket, ack, 'not_seated', 'only seated players may chat at this table');
          return;
        }
        roomId = tableRoomId(scopeId);
      } else {
        const tournament = await tournaments.findById(scopeId);
        if (!tournament) {
          fail(socket, ack, 'tournament_not_found', `tournament ${scopeId} does not exist`);
          return;
        }
        if (!isAdmin) {
          const registration = await registrations.findActive(scopeId, userId);
          if (!registration) {
            fail(socket, ack, 'not_registered', 'only registered players may chat in this tournament');
            return;
          }
        }
        roomId = tournamentRoomId(scopeId);
      }
      if (chatMutes.isMuted(scope, scopeId, userId)) {
        fail(socket, ack, 'muted', 'you are muted in this chat');
        return;
      }
      const limit = chatRateLimiter.check(userId);
      if (!limit.allowed) {
        if (isAck(ack)) {
          ack({
            ok: false,
            error: 'rate_limited',
            message: `slow down — try again in ${Math.ceil(limit.retryAfterMs / 1000)}s`,
            retryAfterMs: limit.retryAfterMs,
          });
        } else {
          socket.emit('gateway:error', { error: 'rate_limited', message: 'slow down — try again shortly' });
        }
        return;
      }
      try {
        const sender = await users.findById(userId);
        const message = chat.add({
          scope,
          scopeId,
          userId,
          displayName: sender ? chatDisplayName(sender) : deriveFullName(socket.data.email),
          avatarUrl: sender?.avatarUrl ?? null,
          text,
        });
        chatRateLimiter.record(userId);
        io.to(roomId).emit('chat:new_message', { ...message, serverTime: message.createdAt });
        ok(ack, { message });
      } catch {
        fail(socket, ack, 'chat_unavailable', 'chat is temporarily unavailable — the game is unaffected');
      }
    });

    // CHAT-02 — admin mute/unmute for one room. Only admins may mute;
    // the target must be a real user. `muted: true` mutes (until
    // unmuted, or `durationMs` later, at most 24h); `muted: false`
    // lifts the mute. The room hears `chat:muted` so every client can
    // update its mute state (and the muted user sees why they cannot
    // send). A chat failure answers `chat_unavailable`, never breaks
    // the game.
    socket.on('chat:mute', async (payload: unknown, ack: unknown) => {
      if (!isAdmin) {
        fail(socket, ack, 'forbidden', 'only admins may mute players in chat');
        return;
      }
      if (!isRecord(payload)) {
        fail(socket, ack, 'invalid_payload', 'chat:mute requires { scope, scopeId, userId, muted }');
        return;
      }
      const scope = payload['scope'];
      if (!isChatScope(scope)) {
        fail(socket, ack, 'invalid_payload', 'chat:mute requires scope "table" or "tournament"');
        return;
      }
      const scopeId = stringField(payload, 'scopeId');
      const targetUserId = stringField(payload, 'userId');
      const muted = payload['muted'];
      const rawDuration = payload['durationMs'];
      const durationMs =
        rawDuration === undefined
          ? undefined
          : typeof rawDuration === 'number' && Number.isInteger(rawDuration) && rawDuration > 0
            ? rawDuration
            : null;
      if (!scopeId || !targetUserId || typeof muted !== 'boolean' || durationMs === null) {
        fail(
          socket,
          ack,
          'invalid_payload',
          'chat:mute requires { scope, scopeId, userId, muted } with an optional positive integer durationMs',
        );
        return;
      }
      if (durationMs !== undefined && durationMs > MAX_MUTE_DURATION_MS) {
        fail(socket, ack, 'invalid_payload', 'chat:mute durationMs is at most 24 hours');
        return;
      }
      try {
        if (scope === 'table') {
          const table = await tables.findById(scopeId);
          if (!table) {
            fail(socket, ack, 'table_not_found', `table ${scopeId} does not exist`);
            return;
          }
        } else {
          const tournament = await tournaments.findById(scopeId);
          if (!tournament) {
            fail(socket, ack, 'tournament_not_found', `tournament ${scopeId} does not exist`);
            return;
          }
        }
        const target = await users.findById(targetUserId);
        if (!target) {
          fail(socket, ack, 'user_not_found', `user ${targetUserId} does not exist`);
          return;
        }
        let mutedUntil: string | null;
        if (muted) {
          mutedUntil = chatMutes.mute(scope, scopeId, targetUserId, durationMs).mutedUntil;
        } else {
          chatMutes.unmute(scope, scopeId, targetUserId);
          mutedUntil = null;
        }
        // QA-03 — muting is an admin moderation action: it gets an
        // audit row (best-effort, like the completion audit below).
        if (audit) {
          try {
            await audit.write({
              actorId: userId,
              action: muted ? 'chat.mute' : 'chat.unmute',
              entity: 'Chat',
              entityId: scopeId,
              detail: { scope, userId: targetUserId, muted, mutedUntil },
            });
          } catch {
            // Audit is best-effort: the mute itself already applied.
          }
        }
        const serverTime = new Date().toISOString();
        const roomId = scope === 'table' ? tableRoomId(scopeId) : tournamentRoomId(scopeId);
        io.to(roomId).emit('chat:muted', { scope, scopeId, userId: targetUserId, muted, mutedUntil, serverTime });
        ok(ack, { scope, scopeId, userId: targetUserId, muted, mutedUntil });
      } catch {
        fail(socket, ack, 'chat_unavailable', 'chat is temporarily unavailable — the game is unaffected');
      }
    });

    // WS-03 — resume a dropped session: rejoin the table + tournament
    // rooms and receive the latest snapshot. No action is ever
    // replayed — the snapshot *is* the current state — and the seat
    // and chips are exactly where the hand left them.
    socket.on('game:reconnect', async (payload: unknown, ack: unknown) => {
      const tableId = stringField(payload, 'tableId');
      if (!tableId) {
        fail(socket, ack, 'invalid_payload', 'game:reconnect requires { tableId }');
        return;
      }
      const table = await tables.findById(tableId);
      if (!table) {
        fail(socket, ack, 'table_not_found', `table ${tableId} does not exist`);
        return;
      }
      const seated = table.seats.some((seat) => seat.userId === userId && seat.isActive);
      if (!seated && !isAdmin) {
        fail(socket, ack, 'not_seated', 'only seated players may reconnect to this table');
        return;
      }
      const nowMs = Date.now();
      const record = reconnects.find(userId, tableId);
      const resumed = record !== null;
      const graceRemaining = record ? graceRemainingMs(record, nowMs) : 0;
      if (record) reconnects.clear(userId, tableId);
      await socket.join(tableRoomId(tableId));
      await socket.join(tournamentRoomId(table.tournamentId));
      if (seated) {
        let tablesForSocket = seatedBySocket.get(socket.id);
        if (!tablesForSocket) {
          tablesForSocket = new Set<string>();
          seatedBySocket.set(socket.id, tablesForSocket);
        }
        tablesForSocket.add(tableId);
      }
      const hand = gameStates.getHand(tableId);
      socket.emit('game:state', buildGameStateSnapshot(table, hand, userId));
      // CHAT-01 — history again on resume: the socket may have missed
      // messages while it was down.
      emitChatHistory(socket, 'table', tableId);
      emitChatHistory(socket, 'tournament', table.tournamentId);
      if (resumed) {
        io.to(tableRoomId(tableId)).emit('game:player_reconnected', {
          tableId,
          userId,
          serverTime: new Date(nowMs).toISOString(),
        });
      }
      // Turn timer: when the deadline slipped by while they were away,
      // grant a fresh full turn instead of auto-playing the instant
      // they return; otherwise resume the live timer (grace no longer
      // applies once they are back).
      const armed = armedTimers.get(tableId);
      if (hand && armed && armed.timer.playerId === userId && nowMs >= armed.timer.deadlineMs) {
        clearArmedTimer(tableId);
        armTurnTimer(tableId, hand);
      } else if (armed) {
        scheduleArmedTimer(tableId, armed.timer);
      }
      ok(ack, { tableId, reconnected: resumed, graceRemainingMs: graceRemaining });
    });

    // WS-03 — a socket drop never costs a seat or chips: record *when*
    // the seated player dropped (60s grace) and tell the table room.
    // A second tab of the same player still in the room means no
    // disconnect is recorded at all. The timer for their turn, if any,
    // is re-armed so it waits for grace to end instead of firing.
    socket.on('disconnect', () => {
      const tableIds = seatedBySocket.get(socket.id);
      seatedBySocket.delete(socket.id);
      if (!tableIds || tableIds.size === 0) return;
      void (async () => {
        const nowMs = Date.now();
        for (const tableId of tableIds) {
          const roomSockets = await io.in(tableRoomId(tableId)).fetchSockets();
          const stillConnected = roomSockets.some(
            (roomSocket) => (roomSocket.data as GatewaySocketData).userId === userId,
          );
          if (stillConnected) continue;
          const record = reconnects.record(userId, tableId, nowMs, reconnectGraceMs);
          io.to(tableRoomId(tableId)).emit('game:player_disconnected', {
            tableId,
            userId,
            disconnectedAt: new Date(record.disconnectedAtMs).toISOString(),
            graceEndsAt: new Date(record.graceEndsAtMs).toISOString(),
            serverTime: new Date(nowMs).toISOString(),
          });
          const armed = armedTimers.get(tableId);
          if (armed) scheduleArmedTimer(tableId, armed.timer);
        }
      })();
    });

    // WS-02 — deal a hand at a table (admin only). When a hand is already
    // live and betting, this is rejected (`hand_in_progress`); when the
    // previous hand finished (`showdown` / `hand-completed`), it advances
    // to the next hand (button moves, 0-chip players are eliminated by
    // the engine) and deals again. The first hand is built from the
    // table's active seats (chip balances are the starting stacks) with
    // the tournament's blinds and the table's dealer seat.
    socket.on('game:start_hand', (payload: unknown, ack: unknown) => {
      const tableId = stringField(payload, 'tableId');
      if (!tableId) {
        fail(socket, ack, 'invalid_payload', 'game:start_hand requires { tableId }');
        return;
      }
      // LB-01b — the merge runs after this lock releases (see
      // tryMergeTables); remember the tournament for it here.
      let mergeTournamentId: string | null = null;
      const afterLock = () => {
        if (mergeTournamentId) void tryMergeTables(mergeTournamentId);
      };
      void runAtTable(tableId, async () => {
        try {
          if (!isAdmin) {
            fail(socket, ack, 'forbidden', 'only admins may start a hand');
            return;
          }
          const table = await tables.findById(tableId);
          if (!table) {
            fail(socket, ack, 'table_not_found', `table ${tableId} does not exist`);
            return;
          }
          // LB-01b — a dissolved table deals no more hands.
          if (table.status === 'CLOSED') {
            fail(socket, ack, 'table_closed', `table ${tableId} was closed by a table merge`);
            return;
          }
          const tournament = await tournaments.findById(table.tournamentId);
          if (!tournament) {
            fail(
              socket,
              ack,
              'tournament_not_found',
              `tournament ${table.tournamentId} does not exist`,
            );
            return;
          }
          // LB-01 — a completed tournament deals no more hands.
          if (tournament.status === 'COMPLETED') {
            fail(
              socket,
              ack,
              'tournament_completed',
              `tournament ${table.tournamentId} is complete`,
            );
            return;
          }
          // LB-01b — index of the table's dealer seat within a player
          // list (0 when the dealer seat is empty or its player is
          // gone — e.g. after a merge re-seated the table).
          const dealerIndexFor = (t: TableRecord, userIds: readonly string[]): number => {
            const dealerSeat = t.seats.find((seat) => seat.seatNumber === t.dealerSeatNumber);
            return dealerSeat ? Math.max(userIds.indexOf(dealerSeat.userId), 0) : 0;
          };
          let hand: HandState | null = gameStates.getHand(tableId);
          if (hand) {
            if (BETTING_PHASES.includes(hand.phase)) {
              fail(socket, ack, 'hand_in_progress', `hand ${hand.handNumber} is still in progress`);
              return;
            }
            if (hand.phase === 'showdown') hand = completeHand(hand);
            if (hand.phase === 'hand-completed') {
              // LB-01 — a hand that only completes here (both live
              // paths complete showdowns eagerly, so this is just a
              // safety net) still persists its result before the next
              // hand is dealt.
              mergeTournamentId = await onHandCompleted(tableId, hand);
              // LB-01b — the table may have been re-seated by a merge
              // since this hand was dealt (players moved in or out):
              // the stored hand's survivors no longer match the
              // table's active seats. Deal fresh from the seats —
              // keeping the hand-number sequence so idempotency keys
              // from the old hand can never match the new one —
              // instead of advancing a stale hand.
              const freshTable = (await tables.findById(tableId)) ?? table;
              const seatPlayers = freshTable.seats
                .filter((seat) => seat.isActive && seat.chipBalance > 0)
                .sort((a, b) => a.seatNumber - b.seatNumber);
              const seatIds = seatPlayers.map((seat) => seat.userId).sort();
              const handIds = hand.players
                .filter((player) => player.chips > 0)
                .map((player) => player.id)
                .sort();
              const seatsMatchHand =
                seatIds.length === handIds.length &&
                seatIds.every((id, index) => id === handIds[index]);
              if (!seatsMatchHand) {
                if (seatIds.length < 2) {
                  // The merge left this table with fewer than two
                  // players: close the tournament when this was the
                  // last player standing, else the action moved to
                  // another table.
                  const finalized = await finalizeTournamentIfSingleSurvivor(table.tournamentId);
                  if (finalized) {
                    fail(
                      socket,
                      ack,
                      'tournament_completed',
                      `tournament ${table.tournamentId} is complete`,
                    );
                    return;
                  }
                  fail(
                    socket,
                    ack,
                    'not_enough_players',
                    `a hand needs at least 2 players with chips (got ${seatIds.length})`,
                  );
                  return;
                }
                hand = createWaitingHand({
                  players: seatPlayers.map((seat) => ({ id: seat.userId, chips: seat.chipBalance })),
                  dealerIndex: dealerIndexFor(
                    freshTable,
                    seatPlayers.map((seat) => seat.userId),
                  ),
                  smallBlind: tournament.smallBlind,
                  bigBlind: tournament.bigBlind,
                  handNumber: hand.handNumber + 1,
                });
              } else {
                try {
                  hand = startNextHand(hand);
                } catch (error) {
                  if (isEngineError(error) && error.code === 'not_enough_players') {
                    // The table is down to one player: if that player is
                    // the last one standing in the whole tournament,
                    // close it instead of dealing.
                    const finalized = await finalizeTournamentIfSingleSurvivor(table.tournamentId);
                    if (finalized) {
                      fail(
                        socket,
                        ack,
                        'tournament_completed',
                        `tournament ${table.tournamentId} is complete`,
                      );
                      return;
                    }
                  }
                  throw error;
                }
              }
            }
            hand = dealHand(hand);
          } else {
            const players = table.seats
              .filter((seat) => seat.isActive && seat.chipBalance > 0)
              .sort((a, b) => a.seatNumber - b.seatNumber)
              .map((seat) => ({ id: seat.userId, chips: seat.chipBalance }));
            if (players.length < 2) {
              fail(
                socket,
                ack,
                'not_enough_players',
                `a hand needs at least 2 players with chips (got ${players.length})`,
              );
              return;
            }
            hand = createHand({
              players,
              dealerIndex: dealerIndexFor(
                table,
                players.map((player) => player.id),
              ),
              smallBlind: tournament.smallBlind,
              bigBlind: tournament.bigBlind,
            });
          }
          gameStates.setHand(tableId, hand);
          armTurnTimer(tableId, hand);
          const serverTime = new Date().toISOString();
          io.to(tableRoomId(tableId)).emit('game:hand_started', {
            tableId,
            handNumber: hand.handNumber,
            hand: publicHandView(hand),
            serverTime,
          });
          // Each socket in the room also gets its own private snapshot,
          // so every player learns their new hole cards (a room broadcast
          // cannot carry per-player cards).
          const roomSockets = await io.in(tableRoomId(tableId)).fetchSockets();
          for (const roomSocket of roomSockets) {
            const viewerId = (roomSocket.data as GatewaySocketData).userId;
            if (!viewerId) continue;
            io.to(roomSocket.id).emit(
              'game:state',
              buildGameStateSnapshot(table, hand, viewerId),
            );
          }
          ok(ack, { tableId, handNumber: hand.handNumber });
        } catch (error) {
          if (isEngineError(error)) {
            fail(socket, ack, error.code, error.message);
            return;
          }
          fail(socket, ack, 'internal_error', 'failed to start a hand');
        }
      }).then(afterLock, afterLock);
    });

    // WS-02 — apply one player action, then broadcast the new public
    // state to the whole table room. See the module docstring for the
    // payload, idempotency and serialization rules.
    socket.on('game:action', (payload: unknown, ack: unknown) => {
      const tableId = stringField(payload, 'tableId');
      if (!tableId) {
        fail(socket, ack, 'invalid_payload', 'game:action requires { tableId, action, idempotencyKey }');
        return;
      }
      // LB-01b — the merge runs after this lock releases (see
      // tryMergeTables); remember the tournament for it here.
      let mergeTournamentId: string | null = null;
      const afterLock = () => {
        if (mergeTournamentId) void tryMergeTables(mergeTournamentId);
      };
      void runAtTable(tableId, async () => {
        try {
          if (!isRecord(payload)) {
            fail(socket, ack, 'invalid_payload', 'game:action requires { tableId, action, idempotencyKey }');
            return;
          }
          const rawAction = payload['action'];
          const actionType =
            typeof rawAction === 'string' && (ACTION_TYPES as readonly string[]).includes(rawAction)
              ? (rawAction as BettingActionType)
              : null;
          const rawAmount = payload['amount'];
          const amount = rawAmount === undefined ? undefined : rawAmount;
          const key = stringField(payload, 'idempotencyKey');
          const rawHandId = payload['handId'];
          const handId =
            rawHandId === undefined ? undefined : typeof rawHandId === 'string' ? rawHandId : null;
          if (!actionType || !key || handId === null || (amount !== undefined && typeof amount !== 'number')) {
            fail(
              socket,
              ack,
              'invalid_payload',
              'game:action requires { tableId, action, idempotencyKey } with an optional integer amount and handId',
            );
            return;
          }
          const table = await tables.findById(tableId);
          if (!table) {
            fail(socket, ack, 'table_not_found', `table ${tableId} does not exist`);
            return;
          }
          const seated = table.seats.some((seat) => seat.userId === userId && seat.isActive);
          if (!seated) {
            fail(socket, ack, 'not_seated', 'only seated players may act at this table');
            return;
          }
          const hand = gameStates.getHand(tableId);
          if (!hand) {
            fail(socket, ack, 'no_hand', `no hand is in progress at table ${tableId}`);
            return;
          }
          if (handId !== undefined && handId !== String(hand.handNumber)) {
            fail(
              socket,
              ack,
              'hand_mismatch',
              `handId ${handId} does not match the live hand ${hand.handNumber}`,
            );
            return;
          }
          const stored = idempotency.find(tableId, userId, hand.handNumber, key);
          if (stored) {
            if (isAck(ack)) ack({ ...stored, duplicate: true });
            return;
          }
          let next: HandState;
          try {
            next = applyHandAction(hand, userId, { type: actionType, amount });
          } catch (error) {
            if (isEngineError(error)) {
              fail(socket, ack, error.code, error.message);
              return;
            }
            throw error;
          }
          // An action that runs the showdown out leaves the hand in
          // phase `showdown` — the engine separates "run the showdown"
          // from "mark the hand complete". Complete it here so the room
          // hears the result (and `game:hand_completed` below fires)
          // exactly like an early win; otherwise a showdown hand would
          // sit at `showdown` forever and the table UI could never show
          // it as completed or deal the next hand (WS-04 live dev).
          if (next.phase === 'showdown') next = completeHand(next);
          gameStates.setHand(tableId, next);
          const actionEcho: Record<string, unknown> = { playerId: userId, type: actionType };
          if (amount !== undefined) actionEcho['amount'] = amount;
          const result: Record<string, unknown> = {
            ok: true,
            tableId,
            handNumber: next.handNumber,
            action: actionEcho,
          };
          idempotency.record(tableId, userId, next.handNumber, key, result);
          broadcastActionUpdated(tableId, next, actionEcho);
          if (next.phase === 'hand-completed') {
            broadcastHandCompleted(tableId, next);
            // LB-01 — persist the hand, record eliminations, maybe
            // close the tournament. Still inside the table lock, so
            // the next action cannot start before the seats are saved.
            // LB-01b — the merge itself runs after this lock releases
            // (it needs every table's lock; see tryMergeTables).
            mergeTournamentId = await onHandCompleted(tableId, next);
          }
          armTurnTimer(tableId, next);
          if (isAck(ack)) ack(result);
        } catch {
          fail(socket, ack, 'internal_error', 'failed to apply the action');
        }
      }).then(afterLock, afterLock);
    });
  });

  return io;
}
