/**
 * XB-08 — unit tests for the blackjack table chat client reuse
 * (`apps/web/src/lib/poker-table.ts`): the `blackjack` scope rides
 * the same `ChatMessage` shape + history/append helpers as poker
 * chat, so a blackjack message sorts, dedupes and caps exactly like
 * a poker one. Pure functions only: no React, no fetch, run with
 * plain `node --test`.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  appendChatMessage,
  replaceChatHistory,
  sortChatMessages,
  type ChatMessage,
} from '../src/lib/poker-table.ts';

function message(id: string, text: string, createdAt: string): ChatMessage {
  return {
    id,
    scope: 'blackjack',
    scopeId: 'table-1',
    userId: 'alice',
    displayName: 'Alice',
    avatarUrl: null,
    text,
    createdAt,
  };
}

describe('blackjack chat reuses the poker chat helpers', () => {
  it('history replaces, sorts oldest-first and dedupes by id', () => {
    const second = message('m2', 'second', '2026-12-08T00:00:02.000Z');
    const first = message('m1', 'first', '2026-12-08T00:00:01.000Z');
    const history = replaceChatHistory([second, first, first]);
    assert.deepEqual(
      history.map((m) => m.text),
      ['first', 'second'],
    );
  });

  it('a new message appends; the ack + broadcast echo dedupes by id', () => {
    const first = message('m1', 'hello', '2026-12-08T00:00:01.000Z');
    const appended = appendChatMessage([first], { ...first });
    assert.equal(appended.length, 1);
    const second = message('m2', 'hi', '2026-12-08T00:00:02.000Z');
    assert.deepEqual(
      appendChatMessage(appended, second).map((m) => m.text),
      ['hello', 'hi'],
    );
  });

  it('blackjack messages sort alongside poker messages by timestamp', () => {
    const poker: ChatMessage = {
      ...message('p1', 'poker', '2026-12-08T00:00:03.000Z'),
      scope: 'table',
    };
    const bj = message('b1', 'blackjack', '2026-12-08T00:00:01.000Z');
    assert.deepEqual(
      sortChatMessages([poker, bj]).map((m) => m.text),
      ['blackjack', 'poker'],
    );
  });
});
