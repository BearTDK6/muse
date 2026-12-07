/**
 * TET-01 — unit tests for the Tết setup helpers
 * (`apps/web/src/lib/tet/setup.ts`). Pure functions only: no React,
 * no browser APIs, run with plain `node --test`.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_TEAM_A_NAME,
  DEFAULT_TEAM_B_NAME,
  TET_BASE_MAX_POINTS,
  TET_ROUNDS,
  TET_TOTAL_QUESTIONS,
  normalizeSetup,
  parseSetup,
  serializeSetup,
  validateSetup,
} from '../src/lib/tet/setup.ts';

describe('TET-01 setup defaults', () => {
  it('defaults to the PRD team names', () => {
    assert.equal(DEFAULT_TEAM_A_NAME, 'Đội Mâm Ngũ Quả');
    assert.equal(DEFAULT_TEAM_B_NAME, 'Đội Bánh Chưng');
  });

  it('blank team names fall back to the defaults, MC stays optional', () => {
    assert.deepEqual(normalizeSetup({ teamA: '  ', teamB: '', mcName: '' }), {
      teamA: 'Đội Mâm Ngũ Quả',
      teamB: 'Đội Bánh Chưng',
      mcName: '',
    });
  });

  it('trims names and caps them at 40 characters', () => {
    const setup = normalizeSetup({
      teamA: `  ${'A'.repeat(50)}  `,
      teamB: 'Đội B',
      mcName: '  MC Anh  ',
    });
    assert.equal(setup.teamA.length, 40);
    assert.equal(setup.teamB, 'Đội B');
    assert.equal(setup.mcName, 'MC Anh');
  });
});

describe('TET-01 setup validation', () => {
  it('accepts distinct team names and an empty MC name', () => {
    assert.deepEqual(validateSetup({ teamA: 'Đội A', teamB: 'Đội B' }), []);
  });

  it('rejects two teams with the same name (case-insensitive)', () => {
    const errors = validateSetup({ teamA: 'Đội A', teamB: 'đội a' });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /khác nhau/);
  });

  it('accepts blank team names — they fall back to distinct defaults', () => {
    assert.deepEqual(validateSetup({ teamA: '', teamB: '' }), []);
  });

  it('rejects names longer than 40 characters', () => {
    const errors = validateSetup({ teamA: 'A'.repeat(41), teamB: 'Đội B' });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /40/);
  });
});

describe('TET-01 setup serialisation', () => {
  it('round-trips through JSON and back', () => {
    const setup = { teamA: 'Đội A', teamB: 'Đội B', mcName: 'MC Anh' };
    assert.deepEqual(parseSetup(serializeSetup(setup)), setup);
  });

  it('returns null for corrupt or wrong-shaped saved data', () => {
    assert.equal(parseSetup(''), null);
    assert.equal(parseSetup('not json'), null);
    assert.equal(parseSetup('{"teamA": 1}'), null);
    assert.equal(parseSetup('{"teamA":"A"}'), null);
    assert.equal(parseSetup(null), null);
    assert.equal(parseSetup(42), null);
  });

  it('rejects a saved setup whose teams ended up identical', () => {
    assert.equal(
      parseSetup(JSON.stringify({ teamA: 'Đội A', teamB: 'đội a', mcName: '' })),
      null,
    );
  });
});

describe('TET-01 rounds (PRD §4.1)', () => {
  it('has 5 rounds and 30 questions in total', () => {
    assert.equal(TET_ROUNDS.length, 5);
    assert.equal(TET_TOTAL_QUESTIONS, 30);
    assert.deepEqual(
      TET_ROUNDS.map((round) => round.questionCount),
      [10, 5, 5, 5, 5],
    );
  });

  it('matches the PRD points and durations per round', () => {
    assert.deepEqual(
      TET_ROUNDS.map((round) => [round.points, round.durationSeconds]),
      [
        [10, 10],
        [20, 20],
        [20, 20],
        [30, 20],
        [40, 30],
      ],
    );
    assert.equal(TET_BASE_MAX_POINTS, 650);
  });

  it('has unique round ids and a description for every round', () => {
    assert.equal(new Set(TET_ROUNDS.map((round) => round.id)).size, 5);
    for (const round of TET_ROUNDS) {
      assert.ok(round.name.length > 0);
      assert.ok(round.description.length > 0);
    }
  });
});
