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
 * transport sanity bound (`MAX_CHAT_MESSAGE_LENGTH`): a message longer
 * than that is rejected as `invalid_payload` rather than broadcast.
 * Empty (blank) text is likewise rejected.
 */

/** How many messages of history a room keeps (and a join receives). */
export const CHAT_HISTORY_LIMIT = 100;

/** Transport sanity bound on one message (CHAT-02 owns the product limit). */
export const MAX_CHAT_MESSAGE_LENGTH = 2000;

export type ChatScope = 'table' | 'tournament';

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

/** True for the two scopes `chat:send` accepts. */
export function isChatScope(value: unknown): value is ChatScope {
  return value === 'table' || value === 'tournament';
}

/**
 * Clean the raw `text` of a `chat:send` payload: trim it, and return
 * `null` when it is not a string, is blank, or exceeds the transport
 * bound — all three are `invalid_payload` at the gateway.
 */
export function cleanChatText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (text.length === 0 || text.length > MAX_CHAT_MESSAGE_LENGTH) return null;
  return text;
}

/** "Alice (ali)" / "Alice" — the same display rule as the web client. */
export function chatDisplayName(user: { fullName: string; nickname: string | null }): string {
  return user.nickname ? `${user.fullName} (${user.nickname})` : user.fullName;
}
