/**
 * CHAT-01 — unit tests for the chat list helpers
 * (`apps/web/src/lib/poker-table.ts`). Pure functions only: no React,
 * no Socket.IO, run with plain `node --test`.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  appendChatMessage,
  replaceChatHistory,
  sortChatMessages,
  type ChatMessage,
} from '../src/lib/poker-table.ts';

function message(overrides: Partial<ChatMessage> & { id: string }): ChatMessage {
  return {
    scope: 'table',
    scopeId: 't1',
    userId: 'u1',
    displayName: 'Alice',
    avatarUrl: null,
    text: 'hi',
    createdAt: '2026-12-05T10:00:00.000Z',
    ...overrides,
  };
}

describe('chat list helpers', () => {
  it('sorts history oldest-first', () => {
    const sorted = sortChatMessages([
      message({ id: 'c', createdAt: '2026-12-05T10:02:00.000Z' }),
      message({ id: 'a', createdAt: '2026-12-05T10:00:00.000Z' }),
      message({ id: 'b', createdAt: '2026-12-05T10:01:00.000Z' }),
    ]);
    assert.deepEqual(
      sorted.map((m) => m.id),
      ['a', 'b', 'c'],
    );
  });

  it('replaces history deduped and capped', () => {
    const replaced = replaceChatHistory(
      [
        message({ id: 'b', createdAt: '2026-12-05T10:01:00.000Z' }),
        message({ id: 'a', createdAt: '2026-12-05T10:00:00.000Z' }),
        message({ id: 'a', createdAt: '2026-12-05T10:00:00.000Z' }),
        message({ id: 'c', createdAt: '2026-12-05T10:02:00.000Z' }),
      ],
      2,
    );
    assert.deepEqual(
      replaced.map((m) => m.id),
      ['b', 'c'],
      'duplicate dropped, oldest-first, keeps the newest 2',
    );
  });

  it('appends a new message, ignores a duplicate id, and caps the list', () => {
    const first = message({ id: 'a' });
    const second = message({ id: 'b', createdAt: '2026-12-05T10:01:00.000Z' });
    const list = appendChatMessage([first], second);
    assert.deepEqual(
      list.map((m) => m.id),
      ['a', 'b'],
    );
    assert.equal(appendChatMessage(list, second), list, 'same id twice returns the same list');
    const capped = appendChatMessage(list, message({ id: 'c' }), 2);
    assert.deepEqual(
      capped.map((m) => m.id),
      ['b', 'c'],
    );
  });
});
