/**
 * QA TET-03 (issue #87) — independent checks for the Tết question bank
 * (`apps/web/src/lib/tet/questions.ts`), written from the QA checklist
 * and real-world knowledge, not from the dev tests. Kept as regression.
 *
 * Two content errors found by this QA and fixed in the same run:
 *  - v4-q04: the couplet "Thịt mỡ, dưa hành, câu đối đỏ / Cây nêu,
 *    tràng pháo, bánh chưng xanh" is a FOLK couplet (câu đối dân gian),
 *    not Nguyễn Công Trứ's — every source calls it dân gian/truyền
 *    tụng. The question now uses the couplet genuinely attributed to
 *    Nguyễn Công Trứ ("Tối ba mươi, co cẳng đạp thằng Bần ra cửa /
 *    Sáng mồng một, giơ tay bồng ông Phúc vào nhà", tương truyền).
 *  - v5-q05: the quoted line "Năm mới thắng lợi mới" is a paraphrase;
 *    the exact line in Hồ Chí Minh's Giáp Ngọ 1954 Tết poem is
 *    "Năm mới, thắng lợi càng mới, thành công càng nhiều."
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  TET_QUESTIONS,
  getQuestion,
  questionsForRound,
  type Question,
} from '../src/lib/tet/questions.ts';
import {
  TET_BASE_MAX_POINTS,
  TET_ROUNDS,
  TET_TOTAL_QUESTIONS,
} from '../src/lib/tet/setup.ts';

/** Letters of a string: keep Unicode letters only, upper-cased, sorted. */
function letterBag(value: string): string {
  return [...value.replace(/[^\p{L}]/gu, '').toUpperCase()].sort().join('');
}

function byId(id: string): Question {
  const found = TET_QUESTIONS.find((q) => q.id === id);
  assert.ok(found, `${id} missing from the bank`);
  return found as Question;
}

describe('QA TET-03 — independent checks', () => {
  it('30 questions, counts/points/duration match TET_ROUNDS, base max 650', () => {
    assert.equal(TET_QUESTIONS.length, 30);
    assert.equal(TET_TOTAL_QUESTIONS, 30);
    assert.equal(TET_BASE_MAX_POINTS, 650);
    for (const round of TET_ROUNDS) {
      const qs = questionsForRound(round.id);
      assert.equal(qs.length, round.questionCount, `round ${round.id} count`);
      for (const q of qs) {
        assert.equal(q.points, round.points, `${q.id} points`);
        assert.equal(q.duration, round.durationSeconds, `${q.id} duration`);
      }
    }
  });

  it('ids unique, prefix matches round, type matches round mode', () => {
    const expectedType: Record<number, Question['type']> = {
      1: 'quick',
      2: 'anagram',
      3: 'picture',
      4: 'quiz',
      5: 'final',
    };
    const ids = TET_QUESTIONS.map((q) => q.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const q of TET_QUESTIONS) {
      assert.match(q.id, new RegExp(`^v${q.roundId}-q\\d{2}$`), q.id);
      assert.equal(q.type, expectedType[q.roundId], q.id);
    }
  });

  it('content mix is within ±1 of PRD §9 (actual: vocab 6, idiom 6, culture 9, wordplay 6, literature 3)', () => {
    const counts: Record<string, number> = {};
    for (const q of TET_QUESTIONS) {
      counts[q.category] = (counts[q.category] ?? 0) + 1;
    }
    // PRD §9 targets on 30 questions: 6 / 7 / 8 / 6 / 3.
    // Note: the real mix is idiom 6 (not 7) and culture 9 (not 8) —
    // inside the ±1 tolerance the QA checklist allows.
    assert.equal(counts.vocabulary, 6, 'vocabulary');
    assert.equal(counts.idiom, 6, 'idiom');
    assert.equal(counts.culture, 9, 'culture');
    assert.equal(counts.wordplay, 6, 'wordplay');
    assert.equal(counts.literature, 3, 'literature');
    assert.ok(Math.abs(counts.idiom - 7) <= 1);
    assert.ok(Math.abs(counts.culture - 8) <= 1);
  });

  it('every question has a non-empty question/answer/explanation, answer not leaked in the question', () => {
    for (const q of TET_QUESTIONS) {
      assert.ok(q.question.trim().length > 0, `${q.id}: question`);
      assert.ok(q.answer.trim().length > 0, `${q.id}: answer`);
      assert.ok(
        q.explanation.trim().length >= 20,
        `${q.id}: explanation too short`,
      );
      assert.ok(
        !q.question
          .toLocaleLowerCase('vi')
          .includes(q.answer.toLocaleLowerCase('vi')),
        `${q.id}: question leaks the answer`,
      );
    }
  });

  it('V2 anagrams: scrambled letters match the answer AND the letters printed in the question, and are really shuffled', () => {
    for (const q of questionsForRound(2)) {
      assert.ok(q.scrambled, `${q.id}: scrambled missing`);
      assert.equal(
        letterBag(q.scrambled as string),
        letterBag(q.answer),
        `${q.id}: scrambled != answer letters`,
      );
      // The letters printed in the question text (after the colon).
      const listed = q.question.split(':').at(-1) as string;
      assert.equal(
        letterBag(listed),
        letterBag(q.answer),
        `${q.id}: letters printed in the question != answer letters`,
      );
      // Actually shuffled, not the answer in order.
      const answerLetters = q.answer.replace(/\s+/g, '').toUpperCase();
      const scrambledLetters = (q.scrambled as string)
        .replace(/\s+/g, '')
        .toUpperCase();
      assert.notEqual(
        scrambledLetters,
        answerLetters,
        `${q.id}: scrambled is the answer in order`,
      );
      assert.equal(q.options, undefined, `${q.id}: anagram must not have options`);
      assert.equal(q.svgHint, undefined, `${q.id}: anagram must not have svgHint`);
    }
  });

  it('V3 pictures: valid inline SVG with a viewBox and shapes, never containing the full answer', () => {
    for (const q of questionsForRound(3)) {
      assert.ok(q.svgHint, `${q.id}: svgHint missing`);
      const svg = q.svgHint as string;
      assert.ok(svg.startsWith('<svg'), `${q.id}: not an svg`);
      assert.ok(svg.endsWith('</svg>'), `${q.id}: unclosed svg`);
      assert.match(svg, /viewBox="0 0 120 120"/, `${q.id}: no viewBox`);
      assert.match(svg, /xmlns="http:\/\/www\.w3\.org\/2000\/svg"/, `${q.id}: no xmlns`);
      assert.match(svg, /<(rect|circle|path|ellipse)\b/, `${q.id}: no shape`);
      assert.ok(
        !svg.toLocaleLowerCase('vi').includes(q.answer.toLocaleLowerCase('vi')),
        `${q.id}: svg leaks the answer`,
      );
      // Balanced <svg> tags.
      assert.equal((svg.match(/<svg/g) ?? []).length, 1, `${q.id}: svg count`);
      assert.equal(
        (svg.match(/<\/svg>/g) ?? []).length,
        1,
        `${q.id}: closing svg count`,
      );
      assert.equal(q.options, undefined, `${q.id}: picture must not have options`);
      assert.equal(q.scrambled, undefined, `${q.id}: picture must not have scrambled`);
    }
  });

  it('V4/V5 multiple choice: exactly 4 distinct options, answer present exactly once', () => {
    for (const roundId of [4, 5]) {
      for (const q of questionsForRound(roundId)) {
        assert.ok(q.options, `${q.id}: options missing`);
        const options = q.options as readonly string[];
        assert.equal(options.length, 4, `${q.id}: option count`);
        assert.equal(new Set(options).size, 4, `${q.id}: duplicate options`);
        assert.equal(
          options.filter((o) => o === q.answer).length,
          1,
          `${q.id}: answer must appear exactly once`,
        );
        for (const option of options) {
          assert.ok(option.trim().length > 0, `${q.id}: empty option`);
        }
        assert.equal(q.scrambled, undefined, `${q.id}: quiz must not have scrambled`);
        assert.equal(q.svgHint, undefined, `${q.id}: quiz must not have svgHint`);
      }
    }
  });

  it('factual anchors verified against real knowledge', () => {
    // Well-known proverbs / ca dao.
    assert.equal(byId('v1-q03').answer, 'Rách cho thơm'); // "Đói cho sạch, rách cho thơm"
    assert.equal(byId('v1-q06').answer, 'Cờ bạc'); // "...tháng hai cờ bạc, tháng ba rượu chè"
    assert.equal(byId('v4-q01').answer, 'Tết thầy'); // "Mùng ba Tết thầy"
    assert.equal(byId('v4-q05').answer, 'Sự mặn mà, may mắn'); // "Đầu năm mua muối"
    // Etymology + customs.
    assert.equal(byId('v5-q01').answer, 'Tiết'); // "Tết" < "Tiết"
    assert.equal(byId('v5-q03').answer, '23 tháng Chạp'); // cúng ông Công ông Táo
    assert.equal(byId('v5-q04').answer, 'Đì đùng'); // tiếng pháo
    // QA fix: "Thịt mỡ, dưa hành..." is a FOLK couplet, not Nguyễn Công Trứ's.
    // The question must use the couplet genuinely attributed to him.
    const q04 = byId('v4-q04');
    assert.ok(q04.question.includes('co cẳng đạp thằng Bần'), 'v4-q04 question');
    assert.ok(!q04.question.includes('Thịt mỡ'), 'v4-q04 must not use the folk couplet');
    assert.equal(q04.answer, 'Nguyễn Công Trứ');
    assert.ok(
      q04.explanation.includes('tương truyền'),
      'v4-q04 explanation must note the attribution is traditional',
    );
    // QA fix: exact line from Hồ Chí Minh's Giáp Ngọ 1954 Tết poem.
    const q05 = byId('v5-q05');
    assert.ok(
      q05.question.includes('Năm mới, thắng lợi càng mới'),
      'v5-q05 must quote the exact line',
    );
    assert.equal(q05.answer, 'Hồ Chí Minh');
    assert.ok(q05.explanation.includes('1954'), 'v5-q05 explanation must cite 1954');
  });

  it('getQuestion walks the whole bank in play order (all 30 reachable)', () => {
    const seen: string[] = [];
    for (let roundId = 1; roundId <= 5; roundId += 1) {
      for (let index = 0; index < TET_ROUNDS[roundId - 1].questionCount; index += 1) {
        const q = getQuestion(roundId, index);
        assert.ok(q, `round ${roundId} index ${index}`);
        seen.push((q as Question).id);
      }
    }
    assert.equal(seen.length, 30);
    assert.deepEqual(seen, TET_QUESTIONS.map((q) => q.id));
    assert.equal(getQuestion(1, 10), undefined);
    assert.equal(getQuestion(6, 0), undefined);
  });
});
