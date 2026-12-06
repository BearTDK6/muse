/**
 * WEB-02 — unit tests for the session client helpers
 * (`apps/web/src/lib/session.ts`). Pure functions only: no React,
 * no fetch, run with plain `node --test`.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { LeaderboardEntry } from '../src/lib/leaderboard.ts';
import {
  displayNameOf,
  isUpcomingTournament,
  isValidEmail,
  loginErrorMessage,
  myLeaderboardEntry,
  nextTournament,
  recentTournaments,
  type TournamentSummary,
} from '../src/lib/session.ts';

function tournament(
  overrides: Partial<TournamentSummary> & { id: string },
): TournamentSummary {
  return {
    name: overrides.id,
    description: null,
    status: 'DRAFT',
    maxPlayers: 20,
    startingChips: 10000,
    smallBlind: 50,
    bigBlind: 100,
    blindInterval: 10,
    startsAt: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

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

describe('isValidEmail', () => {
  it('accepts ordinary company emails and trims whitespace', () => {
    assert.equal(isValidEmail('jane@company.com'), true);
    assert.equal(isValidEmail('  jane@company.com  '), true);
  });

  it('rejects blanks, missing @ and missing domain dot', () => {
    assert.equal(isValidEmail(''), false);
    assert.equal(isValidEmail('jane'), false);
    assert.equal(isValidEmail('jane@company'), false);
    assert.equal(isValidEmail('jane @company.com'), false);
  });
});

describe('loginErrorMessage', () => {
  it('maps the server codes to friendly copy', () => {
    assert.match(loginErrorMessage('not_whitelisted'), /whitelist/);
    assert.match(loginErrorMessage('account_disabled'), /disabled/);
    assert.match(loginErrorMessage('validation_error'), /valid company email/);
  });

  it('falls back to a generic message for unknown codes', () => {
    assert.match(loginErrorMessage(undefined), /Sign-in failed/);
    assert.match(loginErrorMessage('something_else'), /Sign-in failed/);
  });
});

describe('nextTournament', () => {
  it('returns null when nothing is upcoming', () => {
    assert.equal(nextTournament([]), null);
    assert.equal(
      nextTournament([tournament({ id: 'done', status: 'COMPLETED' })]),
      null,
    );
  });

  it('prefers a live tournament over a sooner draft', () => {
    const draft = tournament({
      id: 'draft',
      status: 'DRAFT',
      startsAt: '2026-12-06T00:00:00.000Z',
    });
    const live = tournament({
      id: 'live',
      status: 'IN_PROGRESS',
      startsAt: '2026-12-07T00:00:00.000Z',
    });
    assert.equal(nextTournament([draft, live])?.id, 'live');
  });

  it('picks the soonest start among upcoming tournaments', () => {
    const later = tournament({
      id: 'later',
      status: 'REGISTRATION',
      startsAt: '2026-12-09T00:00:00.000Z',
    });
    const sooner = tournament({
      id: 'sooner',
      status: 'DRAFT',
      startsAt: '2026-12-08T00:00:00.000Z',
    });
    assert.equal(nextTournament([later, sooner])?.id, 'sooner');
  });

  it('falls back to creation time when no start time is set', () => {
    const older = tournament({ id: 'older', createdAt: '2026-12-01T00:00:00.000Z' });
    const newer = tournament({ id: 'newer', createdAt: '2026-12-03T00:00:00.000Z' });
    assert.equal(nextTournament([newer, older])?.id, 'older');
  });
});

describe('recentTournaments', () => {
  it('keeps only completed tournaments, newest first, capped at the limit', () => {
    const list = [
      tournament({ id: 'a', status: 'COMPLETED', createdAt: '2026-12-01T00:00:00.000Z' }),
      tournament({ id: 'b', status: 'COMPLETED', createdAt: '2026-12-03T00:00:00.000Z' }),
      tournament({ id: 'c', status: 'DRAFT', createdAt: '2026-12-04T00:00:00.000Z' }),
      tournament({ id: 'd', status: 'COMPLETED', createdAt: '2026-12-02T00:00:00.000Z' }),
    ];
    assert.deepEqual(
      recentTournaments(list, 2).map((t) => t.id),
      ['b', 'd'],
    );
  });
});

describe('isUpcomingTournament / myLeaderboardEntry / displayNameOf', () => {
  it('treats live and scheduled statuses as upcoming, finished ones not', () => {
    assert.equal(isUpcomingTournament({ status: 'IN_PROGRESS' }), true);
    assert.equal(isUpcomingTournament({ status: 'DRAFT' }), true);
    assert.equal(isUpcomingTournament({ status: 'COMPLETED' }), false);
    assert.equal(isUpcomingTournament({ status: 'CANCELLED' }), false);
  });

  it('finds my leaderboard row by user id', () => {
    const entries = [entry({ userId: 'u1' }), entry({ userId: 'u2', rank: 2 })];
    assert.equal(myLeaderboardEntry(entries, 'u2')?.rank, 2);
    assert.equal(myLeaderboardEntry(entries, 'nobody'), null);
  });

  it('prefers the nickname for greetings', () => {
    assert.equal(displayNameOf({ fullName: 'Jane Cooper', nickname: 'JC' }), 'JC');
    assert.equal(displayNameOf({ fullName: 'Jane Cooper', nickname: null }), 'Jane Cooper');
    assert.equal(displayNameOf({ fullName: 'Jane Cooper', nickname: '  ' }), 'Jane Cooper');
  });
});
