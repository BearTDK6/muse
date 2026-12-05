import test from 'node:test';
import assert from 'node:assert/strict';
import { BLIND_LEVELS, blindLevelAt } from '../src/blinds.ts';
import { pointsForRank } from '../src/points.ts';

test('blind structure has 8 levels of 10 minutes', () => {
  assert.equal(BLIND_LEVELS.length, 8);
  assert.ok(BLIND_LEVELS.every((l) => l.durationMinutes === 10));
  assert.deepEqual(
    BLIND_LEVELS.map((l) => [l.smallBlind, l.bigBlind]),
    [
      [50, 100],
      [100, 200],
      [150, 300],
      [200, 400],
      [300, 600],
      [500, 1000],
      [750, 1500],
      [1000, 2000],
    ],
  );
});

test('blindLevelAt follows the 10-minute clock and caps at level 8', () => {
  assert.equal(blindLevelAt(0).level, 1);
  assert.equal(blindLevelAt(9).level, 1);
  assert.equal(blindLevelAt(10).level, 2);
  assert.equal(blindLevelAt(25).level, 3);
  assert.equal(blindLevelAt(79).level, 8);
  assert.equal(blindLevelAt(500).level, 8);
});

test('blindLevelAt honours a custom level duration (tournament blindInterval)', () => {
  assert.equal(blindLevelAt(4, 5).level, 1);
  assert.equal(blindLevelAt(5, 5).level, 2);
  assert.equal(blindLevelAt(14, 5).level, 3);
  assert.equal(blindLevelAt(39, 5).level, 8);
  assert.equal(blindLevelAt(500, 5).level, 8);
  assert.equal(blindLevelAt(0, 1).level, 1);
  assert.equal(blindLevelAt(7, 1).level, 8);
});

test('pointsForRank follows the PRD fixed-points table', () => {
  assert.equal(pointsForRank(1), 100);
  assert.equal(pointsForRank(2), 80);
  assert.equal(pointsForRank(3), 65);
  assert.equal(pointsForRank(4), 55);
  assert.equal(pointsForRank(5), 45);
  assert.equal(pointsForRank(6), 45);
  assert.equal(pointsForRank(7), 30);
  assert.equal(pointsForRank(10), 30);
  assert.equal(pointsForRank(11), 20);
  assert.equal(pointsForRank(15), 20);
  assert.equal(pointsForRank(16), 10);
  assert.equal(pointsForRank(20), 10);
});

test('pointsForRank rejects out-of-range ranks', () => {
  assert.throws(() => pointsForRank(0), /between 1 and 20/);
  assert.throws(() => pointsForRank(21), /between 1 and 20/);
});
