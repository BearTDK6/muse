import type { Server as HttpServer } from 'node:http';
import { Server as SocketServer, type Socket } from 'socket.io';
import { bearerToken, verifyJwt, type AuthConfig, type JwtPayload } from './auth.ts';
import {
  buildGameStateSnapshot,
  InMemoryGameStateStore,
  type GameStateStore,
} from './game-state.ts';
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

export function createGateway(httpServer: HttpServer, deps: GatewayDeps): SocketServer {
  const { auth, tournaments, registrations, tables } = deps;
  const gameStates = deps.gameStates ?? new InMemoryGameStateStore();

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
  });

  return io;
}
