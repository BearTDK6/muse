/**
 * LB-02 — unit tests for the leaderboard client helpers
 * (`apps/web/src/lib/leaderboard.ts`). Pure functions only: no React,
 * no fetch, run with plain `node --test`.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  currentMonthKey,
  departmentsOf,
  filterByDepartment,
  formatLeaderboardName,
  isMonthKey,
  type LeaderboardEntry,
} from '../src/lib/leaderboard.ts';

function entry(overrides: Partial<LeaderboardEntry> & { userId: string }): LeaderboardEntry {
  return {
    rank: 1,
    displayName: 'Alice',
    avatarUrl: null,
    department: null,
    totalPoints: 100,
    tournaments: 1,
    wins: 1,
    top3Finishes: 1,
    bestRank: 1,
    ...overrides,
  };
}

describe('leaderboard helpers', () => {
  it('formats the display name with the nickname, like chat', () => {
    assert.equal(formatLeaderboardName('Alice', 'ali'), 'Alice (ali)');
    assert.equal(formatLeaderboardName('Alice', null), 'Alice');
  });

  it('validates month keys', () => {
    assert.equal(isMonthKey('2026-12'), true);
    assert.equal(isMonthKey('2026-01'), true);
    assert.equal(isMonthKey('2026-13'), false);
    assert.equal(isMonthKey('2026-1'), false);
    assert.equal(isMonthKey(''), false);
  });

  it('derives the current month key in local time', () => {
    assert.equal(currentMonthKey(new Date(2026, 11, 5)), '2026-12');
    assert.equal(currentMonthKey(new Date(2027, 0, 1)), '2027-01');
  });

  it('lists distinct departments, alphabetical, skipping null', () => {
    assert.deepEqual(
      departmentsOf([
        entry({ userId: 'a', department: 'Engineering' }),
        entry({ userId: 'b', department: 'Design' }),
        entry({ userId: 'c', department: 'Engineering' }),
        entry({ userId: 'd', department: null }),
      ]),
      ['Design', 'Engineering'],
    );
    assert.deepEqual(departmentsOf([]), []);
  });

  it('filters by department case-insensitively; null/blank means all', () => {
    const entries = [
      entry({ userId: 'a', department: 'Engineering' }),
      entry({ userId: 'b', department: 'Design' }),
      entry({ userId: 'c', department: null }),
    ];
    assert.deepEqual(
      filterByDepartment(entries, 'engineering').map((e) => e.userId),
      ['a'],
    );
    assert.deepEqual(
      filterByDepartment(entries, '  DESIGN ').map((e) => e.userId),
      ['b'],
    );
    assert.deepEqual(
      filterByDepartment(entries, 'Sales').map((e) => e.userId),
      [],
    );
    assert.deepEqual(
      filterByDepartment(entries, null).map((e) => e.userId),
      ['a', 'b', 'c'],
    );
    assert.deepEqual(
      filterByDepartment(entries, '   ').map((e) => e.userId),
      ['a', 'b', 'c'],
    );
  });
});
