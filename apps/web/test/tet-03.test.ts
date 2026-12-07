/**
 * TET-03 — tests for the Tết question bank
 * (`apps/web/src/lib/tet/questions.ts`). Pure data: no React, no
 * browser APIs, run with plain `node --test`.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  TET_QUESTIONS,
  getQuestion,
  questionsForRound,
  type Question,
} from '../src/lib/tet/questions.ts';
import { TET_ROUNDS } from '../src/lib/tet/setup.ts';

/** Letters of a string, spaces removed, for anagram comparison. */
function letterBag(value: string): string {
  return [...value.replace(/\s+/g, '').toUpperCase()].sort().join('');
}

const EXPECTED_TYPE: Record<number, Question['type']> = {
  1: 'quick',
  2: 'anagram',
  3: 'picture',
  4: 'quiz',
  5: 'final',
};

describe('TET-03 question bank', () => {
  it('has exactly 30 questions', () => {
    assert.equal(TET_QUESTIONS.length, 30);
  });

  it('has the right count per round (10+5+5+5+5)', () => {
    for (const round of TET_ROUNDS) {
      assert.equal(
        questionsForRound(round.id).length,
        round.questionCount,
        `round ${round.id}`,
      );
    }
  });

  it('has unique ids, and the id prefix matches the round', () => {
    const ids = TET_QUESTIONS.map((q) => q.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const q of TET_QUESTIONS) {
      assert.match(q.id, new RegExp(`^v${q.roundId}-q\\d{2}$`), q.id);
    }
  });

  it('points and duration match the round config', () => {
    for (const q of TET_QUESTIONS) {
      const round = TET_ROUNDS[q.roundId - 1];
      assert.equal(q.points, round.points, q.id);
      assert.equal(q.duration, round.durationSeconds, q.id);
    }
  });

  it('every question has a non-empty question, answer and explanation', () => {
    for (const q of TET_QUESTIONS) {
      assert.ok(q.question.trim().length > 0, `${q.id}: question`);
      assert.ok(q.answer.trim().length > 0, `${q.id}: answer`);
      assert.ok(q.explanation.trim().length > 0, `${q.id}: explanation`);
    }
  });

  it('question type matches the round mode', () => {
    for (const q of TET_QUESTIONS) {
      assert.equal(q.type, EXPECTED_TYPE[q.roundId], q.id);
    }
  });

  it('no two questions share the same question text', () => {
    const texts = TET_QUESTIONS.map((q) => q.question);
    assert.equal(new Set(texts).size, texts.length);
  });

  it('V2 anagrams: scrambled letters are exactly the answer letters', () => {
    for (const q of questionsForRound(2)) {
      assert.ok(q.scrambled, `${q.id}: scrambled missing`);
      assert.equal(
        letterBag(q.scrambled as string),
        letterBag(q.answer),
        q.id,
      );
      assert.ok(!q.scrambled?.includes(q.answer), `${q.id}: scrambled leaks answer`);
    }
  });

  it('V3 pictures: every question has an inline SVG hint without the answer', () => {
    for (const q of questionsForRound(3)) {
      assert.ok(q.svgHint, `${q.id}: svgHint missing`);
      assert.ok(q.svgHint?.startsWith('<svg'), `${q.id}: not an svg`);
      assert.ok(q.svgHint?.includes('</svg>'), `${q.id}: unclosed svg`);
      assert.ok(
        !q.svgHint?.toLocaleLowerCase('vi').includes(q.answer.toLocaleLowerCase('vi')),
        `${q.id}: svg leaks the answer`,
      );
    }
  });

  it('V4/V5 multiple choice: 4 distinct options including the answer', () => {
    for (const roundId of [4, 5]) {
      for (const q of questionsForRound(roundId)) {
        assert.ok(q.options, `${q.id}: options missing`);
        assert.equal(q.options?.length, 4, `${q.id}: option count`);
        assert.equal(new Set(q.options).size, 4, `${q.id}: duplicate options`);
        assert.ok(q.options?.includes(q.answer), `${q.id}: answer not in options`);
      }
    }
  });

  it('V1 quick questions carry no options, scrambled letters or svg hint', () => {
    for (const q of questionsForRound(1)) {
      assert.equal(q.options, undefined, q.id);
      assert.equal(q.scrambled, undefined, q.id);
      assert.equal(q.svgHint, undefined, q.id);
    }
  });

  it('content mix follows PRD §9 (vocab 20%, idiom 25%, culture 25%, wordplay 20%, literature 10%)', () => {
    const counts: Record<string, number> = {};
    for (const q of TET_QUESTIONS) {
      counts[q.category] = (counts[q.category] ?? 0) + 1;
    }
    // Bands allow ±1 question of rounding around the PRD percentages.
    assert.ok(counts.vocabulary >= 5 && counts.vocabulary <= 7, `vocabulary: ${counts.vocabulary}`);
    assert.ok(counts.idiom >= 6 && counts.idiom <= 9, `idiom: ${counts.idiom}`);
    assert.ok(counts.culture >= 6 && counts.culture <= 9, `culture: ${counts.culture}`);
    assert.ok(counts.wordplay >= 5 && counts.wordplay <= 7, `wordplay: ${counts.wordplay}`);
    assert.ok(counts.literature >= 2 && counts.literature <= 4, `literature: ${counts.literature}`);
  });

  it('questionsForRound returns [] for an unknown round', () => {
    assert.deepEqual(questionsForRound(0), []);
    assert.deepEqual(questionsForRound(6), []);
  });

  it('getQuestion finds questions by round + index and undefined out of range', () => {
    assert.equal(getQuestion(1, 0)?.id, 'v1-q01');
    assert.equal(getQuestion(1, 9)?.id, 'v1-q10');
    assert.equal(getQuestion(5, 4)?.id, 'v5-q05');
    assert.equal(getQuestion(1, 10), undefined);
    assert.equal(getQuestion(3, -1), undefined);
    assert.equal(getQuestion(6, 0), undefined);
  });
});
