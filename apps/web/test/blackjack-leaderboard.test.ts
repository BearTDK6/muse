/**
 * XB-07 — unit tests for the blackjack leaderboard client helpers
 * (`apps/web/src/lib/leaderboard.ts`): the best-hand label shown on
 * the board and in the profile. Pure functions only: no React, no
 * fetch, run with plain `node --test`.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatBlackjackBestHand } from '../src/lib/leaderboard.ts';

describe('formatBlackjackBestHand', () => {
  it('labels every best-hand value, and none before the first win', () => {
    assert.equal(formatBlackjackBestHand('blackjack'), 'Blackjack');
    assert.equal(formatBlackjackBestHand('xi-ban'), 'Xì bàn');
    assert.equal(formatBlackjackBestHand('five-card'), 'Ngũ linh');
    assert.equal(formatBlackjackBestHand('win'), 'Win');
    assert.equal(formatBlackjackBestHand(null), '—');
    assert.equal(formatBlackjackBestHand('bogus'), '—');
  });
});
