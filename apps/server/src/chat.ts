import { randomUUID } from 'node:crypto';

/**
 * CHAT-01 — table chat + tournament chat (PRD §5.3 Screen 4,
 * docs/api-contract.md §2).
 *
 * Two scopes, two rooms (the Socket.IO rooms WS-01 already built):
 * - `table` — one table's room (`table:<id>`): only the players seated
 *   at that table (and admins spectating it) ever see these messages.
 * - `tournament` — the whole tournament's room (`tournament:<id>`):
 *   every registered player of the tournament, at any table, sees them.
 *
 * A message carries its sender's display name + avatar at send time
 * (snapshotted from the user record, so a later profile change does
 * not rewrite history) and a server timestamp (`createdAt`, ISO-8601).
 *
 * History is in-memory, capped at `CHAT_HISTORY_LIMIT` messages per
 * room (oldest evicted first) — same trade-off as the live game state
 * (WS-01): chat is only meaningful while the server process lives, and
 * a restart drops every socket anyway. The gateway sends the recent
 * history to a socket when it joins a room, so a player who joins late
 * still sees what was said. Persisting chat to the DB is a follow-up,
 * not part of CHAT-01.
 *
 * Length/sanitization/mute/rate-limit are CHAT-02, not here — except a
 * transport sanity bound (`CHAT_MESSAGE_MAX_LENGTH`): a message longer
 * than that is rejected as `message_too_long` rather than broadcast.
 * Empty (blank) text is rejected as `invalid_payload`.
 *
 * CHAT-02 — moderation (PRD CHAT-06/07/08, docs/api-contract.md §2):
 * - Product length limit: `CHAT_MESSAGE_MAX_LENGTH` (500 chars).
 * - Sanitization: control characters are stripped before the message
 *   is stored, so pasted terminal output / control sequences can never
 *   reach another player's screen.
 * - Per-user rate limit: `InMemoryChatRateLimiter` (10 messages per
 *   10s sliding window per user, across both scopes).
 * - Admin mute: `InMemoryChatMuteStore` — an admin mutes a user in
 *   one room (`scope` + `scopeId`); a muted user cannot send in that
 *   room until unmuted or the mute expires.
 * - Isolation: the gateway treats the chat path as fallible — a chat
 *   store that throws answers `chat_unavailable` on `chat:send`
 *   and never breaks a join or a game action. Mutes live in their
 *   own store, so `chat:mute` keeps working even when the message
 *   store is dead.
 *
 * XB-08 — the same store + moderation also serve the free-play
 * blackjack tables, under scope `blackjack` (room
 * `blackjack-table:<id>`): only the players seated at that table
 * (and admins spectating it) ever see these messages, exactly like
 * the poker `table` scope. The mute store is scope-agnostic, so a
 * mute in a blackjack room never silences the same user at a poker
 * table, and vice versa.
 */

/** How many messages of history a room keeps (and a join receives). */
export const CHAT_HISTORY_LIMIT = 100;

/** Product length limit on one message (PRD CHAT-07). */
export const CHAT_MESSAGE_MAX_LENGTH = 500;

/** Back-compat alias for the CHAT-01 transport bound name. */
export const MAX_CHAT_MESSAGE_LENGTH = CHAT_MESSAGE_MAX_LENGTH;

/** Per-user rate limit: at most this many accepted messages … */
export const CHAT_RATE_LIMIT_MAX_MESSAGES = 10;
/** … inside this sliding window (ms). */
export const CHAT_RATE_LIMIT_WINDOW_MS = 10_000;

/** XB-08 — a blackjack table's chat room. Same rules as `table`: only the seated players of that blackjack table (and admins spectating it) may send or receive. */
export type ChatScope = 'table' | 'tournament' | 'blackjack';

/** One chat message, as broadcast on `chat:new_message` / `chat:history`. */
export interface ChatMessage {
  id: string;
  scope: ChatScope;
  scopeId: string;
  userId: string;
  /** Display name at send time: "Alice (ali)" / "Alice" (same rule as the web `displayName`). */
  displayName: string;
  /** Avatar URL at send time, or null when the sender has none. */
  avatarUrl: string | null;
  text: string;
  /** Server time the message was accepted (ISO-8601). */
  createdAt: string;
}

/** Fields the gateway supplies when a message is sent. */
export interface NewChatMessage {
  scope: ChatScope;
  scopeId: string;
  userId: string;
  displayName: string;
  avatarUrl: string | null;
  text: string;
}

export interface ChatStore {
  /** Append a message (assigns `id` + `createdAt`) and return it. */
  add(message: NewChatMessage): ChatMessage;
  /** Recent history for a room, oldest first (at most `limit`, default `CHAT_HISTORY_LIMIT`). */
  history(scope: ChatScope, scopeId: string, limit?: number): ChatMessage[];
}

export class InMemoryChatStore implements ChatStore {
  private rooms = new Map<string, ChatMessage[]>();

  add(message: NewChatMessage): ChatMessage {
    const full: ChatMessage = {
      ...message,
      id: randomUUID(),
      createdAt: new Date().toISOString(),
    };
    const key = roomKey(message.scope, message.scopeId);
    const list = this.rooms.get(key) ?? [];
    list.push(full);
    while (list.length > CHAT_HISTORY_LIMIT) list.shift();
    this.rooms.set(key, list);
    return full;
  }

  history(scope: ChatScope, scopeId: string, limit: number = CHAT_HISTORY_LIMIT): ChatMessage[] {
    const list = this.rooms.get(roomKey(scope, scopeId)) ?? [];
    // `slice(-0)` is `slice(0)` (the whole list), so guard limit <= 0
    // explicitly: "at most `limit`" means 0 messages when limit is 0.
    if (limit <= 0) return [];
    return list.slice(-limit);
  }
}

function roomKey(scope: ChatScope, scopeId: string): string {
  return `${scope}:${scopeId}`;
}

/** True for the scopes `chat:send` / `chat:mute` accept. */
export function isChatScope(value: unknown): value is ChatScope {
  return value === 'table' || value === 'tournament' || value === 'blackjack';
}

/**
 * Strip control characters from chat text: C0 controls (except tab and
 * newline, which are harmless in a message), DEL and C1 controls, and
 * carriage returns (a pasted `\r\n` becomes a single `\n`). Emoji and
 * all other printable characters pass through untouched.
 */
export function sanitizeChatText(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\r]/g, '');
}

/** Result of cleaning a `chat:send` `text` field. */
export type CleanChatTextResult =
  | { ok: true; text: string }
  | { ok: false; error: 'invalid_payload' | 'message_too_long' };

/**
 * Clean the raw `text` of a `chat:send` payload: trim it, strip
 * control characters, and reject it when it is not a string, is blank
 * after cleaning (`invalid_payload`), or exceeds the product length
 * limit (`message_too_long`).
 */
export function cleanChatText(value: unknown): CleanChatTextResult {
  if (typeof value !== 'string') return { ok: false, error: 'invalid_payload' };
  const text = sanitizeChatText(value.trim());
  if (text.length === 0) return { ok: false, error: 'invalid_payload' };
  if (text.length > CHAT_MESSAGE_MAX_LENGTH) return { ok: false, error: 'message_too_long' };
  return { ok: true, text };
}

/** "Alice (ali)" / "Alice" — the same display rule as the web client. */
export function chatDisplayName(user: { fullName: string; nickname: string | null }): string {
  return user.nickname ? `${user.fullName} (${user.nickname})` : user.fullName;
}

export interface RateLimitCheck {
  allowed: boolean;
  /** Ms until the oldest message in the window ages out (0 when allowed). */
  retryAfterMs: number;
}

export interface ChatRateLimiter {
  /** Sliding-window check for one user; does NOT record anything. */
  check(userId: string, nowMs?: number): RateLimitCheck;
  /** Record one accepted message for the user (call only on success). */
  record(userId: string, nowMs?: number): void;
}

/**
 * Per-user anti-spam rate limit (PRD CHAT-08): at most
 * `CHAT_RATE_LIMIT_MAX_MESSAGES` accepted messages per
 * `CHAT_RATE_LIMIT_WINDOW_MS` sliding window, across all scopes —
 * a burst in table chat also spends the tournament-chat budget, so a
 * spammer cannot dodge the limit by switching tabs. Only accepted
 * messages are recorded: a rejected message never consumes budget.
 * `nowMs` is injectable so tests can move the clock instead of
 * sleeping through the window.
 */
export class InMemoryChatRateLimiter implements ChatRateLimiter {
  private readonly sentAtByUser = new Map<string, number[]>();
  private readonly maxMessages: number;
  private readonly windowMs: number;

  constructor(
    maxMessages: number = CHAT_RATE_LIMIT_MAX_MESSAGES,
    windowMs: number = CHAT_RATE_LIMIT_WINDOW_MS,
  ) {
    this.maxMessages = maxMessages;
    this.windowMs = windowMs;
  }

  check(userId: string, nowMs: number = Date.now()): RateLimitCheck {
    const recent = this.recent(userId, nowMs);
    if (recent.length < this.maxMessages) return { allowed: true, retryAfterMs: 0 };
    return { allowed: false, retryAfterMs: recent[0]! + this.windowMs - nowMs };
  }

  record(userId: string, nowMs: number = Date.now()): void {
    const recent = this.recent(userId, nowMs);
    recent.push(nowMs);
    this.sentAtByUser.set(userId, recent);
  }

  /** Timestamps inside the window, oldest first (expired ones pruned). */
  private recent(userId: string, nowMs: number): number[] {
    const list = this.sentAtByUser.get(userId) ?? [];
    const cutoff = nowMs - this.windowMs;
    const recent = list.filter((t) => t > cutoff);
    if (recent.length !== list.length) this.sentAtByUser.set(userId, recent);
    return recent;
  }
}

export interface ChatMute {
  scope: ChatScope;
  scopeId: string;
  userId: string;
  /** ISO-8601 expiry, or null for an indefinite mute. */
  mutedUntil: string | null;
}

export interface ChatMuteStore {
  /** Mute a user in one room; `durationMs` null/omitted = indefinite. */
  mute(scope: ChatScope, scopeId: string, userId: string, durationMs?: number | null, nowMs?: number): ChatMute;
  /** Lift a mute; true when a mute existed. */
  unmute(scope: ChatScope, scopeId: string, userId: string): boolean;
  /** True when the user is currently muted in that room (expired mutes don't count). */
  isMuted(scope: ChatScope, scopeId: string, userId: string, nowMs?: number): boolean;
  /** The live mute, or null when there is none. */
  find(scope: ChatScope, scopeId: string, userId: string, nowMs?: number): ChatMute | null;
}

/**
 * Admin mute (PRD CHAT-06): a mute lives in exactly one room
 * (`scope` + `scopeId`), so muting a spammer at one table never
 * silences them in tournament chat, and vice versa. Mutes are
 * in-memory like chat history; a restart clears them, same as the
 * sockets they moderate. Expired mutes are treated as absent and
 * pruned lazily on read.
 */
export class InMemoryChatMuteStore implements ChatMuteStore {
  private readonly mutes = new Map<string, number | null>();

  mute(
    scope: ChatScope,
    scopeId: string,
    userId: string,
    durationMs?: number | null,
    nowMs: number = Date.now(),
  ): ChatMute {
    const mutedUntilMs =
      durationMs === undefined || durationMs === null ? null : nowMs + durationMs;
    this.mutes.set(muteKey(scope, scopeId, userId), mutedUntilMs);
    return {
      scope,
      scopeId,
      userId,
      mutedUntil: mutedUntilMs === null ? null : new Date(mutedUntilMs).toISOString(),
    };
  }

  unmute(scope: ChatScope, scopeId: string, userId: string): boolean {
    return this.mutes.delete(muteKey(scope, scopeId, userId));
  }

  isMuted(scope: ChatScope, scopeId: string, userId: string, nowMs: number = Date.now()): boolean {
    return this.find(scope, scopeId, userId, nowMs) !== null;
  }

  find(
    scope: ChatScope,
    scopeId: string,
    userId: string,
    nowMs: number = Date.now(),
  ): ChatMute | null {
    const key = muteKey(scope, scopeId, userId);
    if (!this.mutes.has(key)) return null;
    const mutedUntilMs = this.mutes.get(key)!;
    if (mutedUntilMs !== null && mutedUntilMs <= nowMs) {
      this.mutes.delete(key);
      return null;
    }
    return {
      scope,
      scopeId,
      userId,
      mutedUntil: mutedUntilMs === null ? null : new Date(mutedUntilMs).toISOString(),
    };
  }
}

function muteKey(scope: ChatScope, scopeId: string, userId: string): string {
  return `${scope}:${scopeId}:${userId}`;
}
