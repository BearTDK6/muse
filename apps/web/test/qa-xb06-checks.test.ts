import assert from 'node:assert/strict';
import test from 'node:test';
import { blackjackActionAmountText } from '../src/lib/blackjack-table.ts';

// QA XB-06 — the replay action log must show the payout on every SETTLE
// row, including a loss (payout 0). Live QA found a lost hand rendering
// bare `SETTLE` with no amount next to `SETTLE 100` / `SETTLE 200`,
// which reads as a missing amount rather than "paid nothing".
test('QA XB-06: replay action log shows SETTLE 0 on a loss', () => {
  assert.equal(blackjackActionAmountText('SETTLE', 0), ' 0');
  assert.equal(blackjackActionAmountText('SETTLE', 200), ' 200');
  assert.equal(blackjackActionAmountText('SETTLE', 600), ' 600');
  assert.equal(blackjackActionAmountText('BET', 100), ' 100');
  assert.equal(blackjackActionAmountText('DEAL', 0), '');
  assert.equal(blackjackActionAmountText('HIT', 0), '');
  assert.equal(blackjackActionAmountText('STAND', 0), '');
});
