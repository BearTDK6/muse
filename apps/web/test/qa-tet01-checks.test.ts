/**
 * QA TET-01 (issue #85) — independent edge checks on the real
 * `apps/web/src/lib/tet/setup.ts` from dev commit 7249a30.
 * Kept as regression tests. Pure functions only: no React, no browser APIs.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_TEAM_A_NAME,
  DEFAULT_TEAM_B_NAME,
  MAX_MC_NAME_LENGTH,
  MAX_TEAM_NAME_LENGTH,
  TET_BASE_MAX_POINTS,
  TET_ROUNDS,
  TET_TOTAL_QUESTIONS,
  defaultSetup,
  normalizeSetup,
  parseSetup,
  serializeSetup,
  validateSetup,
} from '../src/lib/tet/setup.ts';

describe('QA TET-01 — defaults and round config', () => {
  it('defaults are Mâm Ngũ Quả / Bánh Chưng, MC empty', () => {
    assert.deepEqual(defaultSetup(), {
      teamA: DEFAULT_TEAM_A_NAME,
      teamB: DEFAULT_TEAM_B_NAME,
      mcName: '',
    });
    assert.equal(DEFAULT_TEAM_A_NAME, 'Đội Mâm Ngũ Quả');
    assert.equal(DEFAULT_TEAM_B_NAME, 'Đội Bánh Chưng');
  });

  it('5 rounds, 30 questions, 650 base points, PRD §4.1 values', () => {
    assert.equal(TET_ROUNDS.length, 5);
    assert.equal(TET_TOTAL_QUESTIONS, 30);
    assert.equal(TET_BASE_MAX_POINTS, 650);
    assert.deepEqual(
      TET_ROUNDS.map((r) => [r.questionCount, r.points, r.durationSeconds]),
      [
        [10, 10, 10],
        [5, 20, 20],
        [5, 20, 20],
        [5, 30, 20],
        [5, 40, 30],
      ],
    );
    assert.deepEqual(
      TET_ROUNDS.map((r) => r.name),
      [
        'Khởi động',
        'Xáo chữ',
        'Đuổi hình bắt chữ',
        'Đấu trí ngày Xuân',
        'Chung kết',
      ],
    );
  });
});

describe('QA TET-01 — duplicate team names are rejected', () => {
  it('identical names rejected', () => {
    assert.deepEqual(validateSetup({ teamA: 'A', teamB: 'A' }), [
      'Tên hai đội phải khác nhau.',
    ]);
  });

  it('case-insensitive and whitespace-insensitive duplicates rejected', () => {
    assert.equal(
      validateSetup({ teamA: 'Đội X', teamB: '  đội x ' }).length,
      1,
    );
    assert.equal(
      validateSetup({ teamA: 'ĐỘI X', teamB: 'đội x' }).length,
      1,
    );
  });

  it('blank names fall back to different defaults, so they are valid', () => {
    assert.deepEqual(validateSetup({ teamA: '', teamB: '' }), []);
    assert.deepEqual(validateSetup({}), []);
    assert.deepEqual(
      normalizeSetup({ teamA: '   ', teamB: '' }),
      { teamA: DEFAULT_TEAM_A_NAME, teamB: DEFAULT_TEAM_B_NAME, mcName: '' },
    );
  });

  it('distinct names are valid; MC name optional and trimmed', () => {
    assert.deepEqual(
      validateSetup({ teamA: 'Đội A', teamB: 'Đội B', mcName: '  Lan  ' }),
      [],
    );
    assert.equal(
      normalizeSetup({ teamA: 'A', teamB: 'B', mcName: '  Lan  ' }).mcName,
      'Lan',
    );
  });
});

describe('QA TET-01 — corrupt saved setup never crashes', () => {
  it('non-JSON, empty and non-string input return null', () => {
    assert.equal(parseSetup('{not json'), null);
    assert.equal(parseSetup(''), null);
    assert.equal(parseSetup(undefined), null);
    assert.equal(parseSetup(null), null);
    assert.equal(parseSetup(42), null);
    assert.equal(parseSetup('null'), null);
    assert.equal(parseSetup('[]'), null);
    assert.equal(parseSetup('"just a string"'), null);
  });

  it('wrong field types return null', () => {
    assert.equal(parseSetup('{"teamA":1,"teamB":"B","mcName":""}'), null);
    assert.equal(parseSetup('{"teamA":"A","teamB":"B"}'), null);
    assert.equal(parseSetup('{"teamA":"A","teamB":"B","mcName":null}'), null);
  });

  it('saved duplicate names are rejected (null, caller falls back)', () => {
    assert.equal(
      parseSetup('{"teamA":"X","teamB":"x","mcName":""}'),
      null,
    );
  });

  it('over-long saved names are truncated, not rejected on parse', () => {
    const long = 'X'.repeat(100);
    const parsed = parseSetup(
      JSON.stringify({ teamA: long, teamB: 'B', mcName: '' }),
    );
    assert.equal(parsed?.teamA.length, MAX_TEAM_NAME_LENGTH);
  });

  it('valid setup round-trips through serialize/parse', () => {
    const setup = { teamA: 'Đội A', teamB: 'Đội B', mcName: 'Lan' };
    assert.deepEqual(parseSetup(serializeSetup(setup)), setup);
  });
});

describe('QA TET-01 — length caps', () => {
  it('team and MC names over the cap are errors and get truncated', () => {
    const longTeam = 'T'.repeat(MAX_TEAM_NAME_LENGTH + 1);
    const longMc = 'M'.repeat(MAX_MC_NAME_LENGTH + 1);
    assert.equal(validateSetup({ teamA: longTeam, teamB: 'B' }).length, 1);
    assert.equal(
      validateSetup({ teamA: 'A', teamB: 'B', mcName: longMc }).length,
      1,
    );
    assert.equal(normalizeSetup({ teamA: longTeam, teamB: 'B' }).teamA.length, MAX_TEAM_NAME_LENGTH);
    assert.equal(
      normalizeSetup({ teamA: 'A', teamB: 'B', mcName: longMc }).mcName.length,
      MAX_MC_NAME_LENGTH,
    );
  });

  it('names exactly at the cap are valid', () => {
    assert.deepEqual(
      validateSetup({
        teamA: 'T'.repeat(MAX_TEAM_NAME_LENGTH),
        teamB: 'B',
        mcName: 'M'.repeat(MAX_MC_NAME_LENGTH),
      }),
      [],
    );
  });
});
