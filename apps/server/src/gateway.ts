import type { Server as HttpServer } from 'node:http';
import {
  applyHandAction,
  BettingError,
  completeHand,
  createHand,
  dealHand,
  HandError,
  publicHandView,
  startNextHand,
  type BettingActionType,
  type HandState,
} from '@company-poker-club/poker-engine';
import { Server as SocketServer, type Socket } from 'socket.io';
import { bearerToken, verifyJwt, type AuthConfig, type JwtPayload } from './auth.ts';
import {
  buildGameStateSnapshot,
  InMemoryGameStateStore,
  type GameStateStore,
} from './game-state.ts';
import {
  InMemoryIdempotencyStore,
  type IdempotencyStore,
} from './idempotency.ts';
import type { RegistrationStore } from './registrations.ts';
import type { TableStore } from './tables.ts';
import type { TournamentStore } from './tournaments.ts';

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
 * message `unauthorized` and never reaches a room.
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
 * CORS is open (`origin: true`) for now because the web app runs on a
 * different origin in dev and the REST API sets no CORS policy either;
 * the JWT is the auth boundary, not the origin. Tightening CORS is a
 * QA-03 (security review) follow-up.
 */

export interface GatewayDeps {
  auth: AuthConfig;
  tournaments: TournamentStore;
  registrations: RegistrationStore;
  tables: TableStore;
  /** Live hands per table; defaults to a fresh in-memory store. */
  gameStates?: GameStateStore;
  /** Processed action keys; defaults to a fresh in-memory store. */
  idempotency?: IdempotencyStore;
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
  const { auth, tournaments, registrations, tables } = deps;
  const gameStates = deps.gameStates ?? new InMemoryGameStateStore();
  const idempotency = deps.idempotency ?? new InMemoryIdempotencyStore();
  const runAtTable = createTableLocks();

  const io = new SocketServer(httpServer, {
    cors: { origin: true, credentials: true },
  });

  io.use((socket, next) => {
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
    socket.data.userId = payload.sub;
    socket.data.email = payload.email;
    socket.data.role = payload.role;
    return next();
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
      const snapshot = buildGameStateSnapshot(table, gameStates.getHand(tableId), userId);
      socket.emit('game:state', snapshot);
      ok(ack, { tableId });
    });

    socket.on('game:leave_table', async (payload: unknown, ack: unknown) => {
      const tableId = stringField(payload, 'tableId');
      if (!tableId) {
        fail(socket, ack, 'invalid_payload', 'game:leave_table requires { tableId }');
        return;
      }
      await socket.leave(tableRoomId(tableId));
      ok(ack, { tableId });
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
          let hand: HandState | null = gameStates.getHand(tableId);
          if (hand) {
            if (BETTING_PHASES.includes(hand.phase)) {
              fail(socket, ack, 'hand_in_progress', `hand ${hand.handNumber} is still in progress`);
              return;
            }
            if (hand.phase === 'showdown') hand = completeHand(hand);
            if (hand.phase === 'hand-completed') hand = startNextHand(hand);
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
            const dealerSeat = table.seats.find(
              (seat) => seat.seatNumber === table.dealerSeatNumber,
            );
            const dealerIndex = dealerSeat
              ? Math.max(
                  players.findIndex((p) => p.id === dealerSeat.userId),
                  0,
                )
              : 0;
            hand = createHand({
              players,
              dealerIndex,
              smallBlind: tournament.smallBlind,
              bigBlind: tournament.bigBlind,
            });
          }
          gameStates.setHand(tableId, hand);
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
      });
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
          const serverTime = new Date().toISOString();
          const publicView = publicHandView(next);
          io.to(tableRoomId(tableId)).emit('game:action_updated', {
            tableId,
            handNumber: next.handNumber,
            action: actionEcho,
            hand: publicView,
            serverTime,
          });
          if (next.phase === 'hand-completed') {
            io.to(tableRoomId(tableId)).emit('game:hand_completed', {
              tableId,
              handNumber: next.handNumber,
              hand: publicView,
              winnerId: next.winnerId,
              payouts: next.payouts,
              serverTime,
            });
          }
          if (isAck(ack)) ack(result);
        } catch {
          fail(socket, ack, 'internal_error', 'failed to apply the action');
        }
      });
    });
  });

  return io;
}
