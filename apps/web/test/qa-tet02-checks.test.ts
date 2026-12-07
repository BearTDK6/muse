/**
 * QA TET-02 — independent edge checks for the Tết game engine
 * (`apps/web/src/lib/tet/engine.ts`, dev commit `5c6790c`, issue #86).
 * Written from the QA issue's checklist, not from the dev tests:
 * wrong-phase transitions, steal/both-answer/alternate/betting scoring,
 * timestamp timer behaviour, idempotent scoring + undo, persistence
 * round-trip, and a full 30-question game. Kept as regression tests.
 *
 * Base points (setup.ts): V1 10x10=100, V2 5x20=100, V3 5x20=100,
 * V4 5x30=150 — 450 split between the teams before the V5 final
 * (390/60 when the designated team always answers correctly).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyScore,
  assignAnswering,
  buzz,
  callTimeUp,
  createGame,
  currentRoundMode,
  designatedTeam,
  endGame,
  expireTimer,
  markAnswer,
  nextQuestion,
  nextRound,
  parseGame,
  pauseTimerAction,
  placeBet,
  recordAnswer,
  remainingMs,
  resetGame,
  resumeTimerAction,
  revealAnswer,
  serializeGame,
  showQuestion,
  startTimerAction,
  timerExpired,
  undoLastScore,
  type TetGameState,
  type TetTeamId,
} from '../src/lib/tet/engine.ts';
import { defaultSetup } from '../src/lib/tet/setup.ts';

const NOW = 1_000_000;

function fresh(): TetGameState {
  return createGame(defaultSetup());
}

/** Drive the current question to `scoring` with the given answers. */
function playQuestion(
  state: TetGameState,
  answers: Partial<Record<TetTeamId, boolean>>,
  opts: { buzzTeam?: TetTeamId } = {},
): TetGameState {
  let s = showQuestion(state);
  s = startTimerAction(s, NOW);
  const mode = currentRoundMode(s);
  if (mode === 'buzzSteal' || mode === 'alternate') {
    const first =
      opts.buzzTeam ?? (mode === 'alternate' ? designatedTeam(s) : 'A');
    s = buzz(s, first, NOW);
    s = markAnswer(s, first, answers[first] === true, NOW);
    // Wrong answer in a steal round hands the question to the other team.
    if (s.phase === 'timerRunning') {
      const other: TetTeamId = first === 'A' ? 'B' : 'A';
      s = buzz(s, other, NOW);
      s = markAnswer(s, other, answers[other] === true, NOW);
    }
    if (s.phase === 'timeUp') s = revealAnswer(s);
  } else {
    for (const team of ['A', 'B'] as const) {
      if (answers[team] !== undefined) {
        s = recordAnswer(s, team, answers[team] as boolean, NOW);
      }
    }
    if (s.phase === 'timerRunning') {
      s = expireTimer(s, NOW + 999_000);
      if (s.phase === 'timeUp') s = revealAnswer(s);
    }
  }
  assert.equal(s.phase, 'answerReveal');
  return applyScore(s);
}

/** Play the current question with `team` answering correctly. */
function answerCorrectly(state: TetGameState, team: TetTeamId): TetGameState {
  return playQuestion(state, { [team]: true }, { buzzTeam: team });
}

/** Play rounds 1-3 with A winning everything (A = 300). */
function toRound4(): TetGameState {
  let s = fresh();
  for (let round = 0; round < 3; round += 1) {
    const count = [10, 5, 5][round];
    for (let q = 0; q < count; q += 1) {
      s = answerCorrectly(s, 'A');
      s = nextQuestion(s);
    }
    s = nextRound(s);
  }
  assert.equal(s.roundIndex, 3);
  assert.deepEqual(s.scores, { A: 300, B: 0 });
  return s;
}

/** Play rounds 1-4 with the designated team winning everything.
 * V4 alternates the designated team, so A scores 3 of its 5 questions
 * (90) and B scores 2 (60): A = 390, B = 60. */
function toRound5(): TetGameState {
  let s = fresh();
  for (let round = 0; round < 4; round += 1) {
    const count = [10, 5, 5, 5][round];
    for (let q = 0; q < count; q += 1) {
      if (round === 3) {
        // V4: only the designated team may answer.
        s = playQuestion(s, { [designatedTeam(s)]: true });
      } else {
        s = answerCorrectly(s, 'A');
      }
      s = nextQuestion(s);
    }
    s = nextRound(s);
  }
  assert.equal(s.roundIndex, 4);
  assert.deepEqual(s.scores, { A: 390, B: 60 });
  return s;
}

describe('QA TET-02 — wrong-phase transitions never corrupt the game', () => {
  it('applyScore / nextQuestion / revealAnswer / undo refuse the wrong phase', () => {
    const s = fresh();
    assert.equal(applyScore(s), s);
    assert.equal(nextQuestion(s), s);
    assert.equal(revealAnswer(s), s);
    assert.equal(undoLastScore(s), s);
    assert.equal(endGame(s, NOW).phase, 'gameOver');
    assert.equal(endGame(endGame(s, NOW), NOW).phase, 'gameOver');
  });

  it('showQuestion twice, buzz/recordAnswer in the wrong mode are no-ops', () => {
    let s = showQuestion(fresh());
    assert.equal(showQuestion(s), s);
    assert.equal(buzz(s, 'A', NOW), s); // timer not running yet
    assert.equal(recordAnswer(s, 'A', true, NOW), s); // V1 is buzzSteal
    s = startTimerAction(s, NOW);
    assert.equal(recordAnswer(s, 'A', true, NOW), s); // still buzzSteal
    assert.equal(placeBet(s, 'A', 10), s); // not round 5
  });

  it('markAnswer by the wrong team and buzz by the non-designated team are rejected (V4)', () => {
    let s = toRound4();
    assert.equal(designatedTeam(s), 'A'); // question 1 of V4 -> A
    s = showQuestion(s);
    s = startTimerAction(s, NOW);
    assert.equal(buzz(s, 'B', NOW), s); // B is not designated
    s = buzz(s, 'A', NOW);
    assert.equal(markAnswer(s, 'B', true, NOW), s); // B is not answering
    s = markAnswer(s, 'A', true, NOW);
    assert.equal(s.phase, 'answerReveal');
  });

  it('nextQuestion refuses to run before the question is scored', () => {
    let s = showQuestion(fresh());
    s = startTimerAction(s, NOW);
    s = buzz(s, 'A', NOW);
    s = markAnswer(s, 'A', true, NOW);
    assert.equal(s.phase, 'answerReveal');
    assert.equal(nextQuestion(s), s); // not scored yet
    s = applyScore(s);
    assert.equal(nextQuestion(s).questionIndex, 1);
  });
});

describe('QA TET-02 — steal rounds V1/V3', () => {
  it('wrong buzz hands a fresh full-length timer to the other team', () => {
    let s = showQuestion(fresh());
    s = startTimerAction(s, NOW);
    s = buzz(s, 'A', NOW + 4000); // 4s of the 10s timer used
    s = markAnswer(s, 'A', false, NOW + 4000);
    assert.equal(s.phase, 'timerRunning');
    assert.deepEqual(s.failedTeams, ['A']);
    assert.equal(s.timer.durationMs, 10_000);
    assert.equal(remainingMs(s.timer, NOW + 4000), 10_000);
    assert.equal(s.timer.deadlineMs, NOW + 4000 + 10_000);
    // The failed team cannot buzz again; the other team can and scores.
    assert.equal(buzz(s, 'A', NOW + 4000), s);
    s = buzz(s, 'B', NOW + 5000);
    s = markAnswer(s, 'B', true, NOW + 5000);
    s = applyScore(s);
    assert.deepEqual(s.scores, { A: 0, B: 10 });
  });

  it('both teams wrong ends the question with no points', () => {
    const s = playQuestion(fresh(), { A: false, B: false });
    assert.equal(s.phase, 'scoring');
    assert.deepEqual(s.scores, { A: 0, B: 0 });
    assert.equal(s.scoreLog.length, 0);
    // Undo with nothing scored for this question leaves state alone.
    assert.equal(undoLastScore(s), s);
    assert.equal(s.phase, 'scoring');
  });

  it('callTimeUp while answering also hands the steal to the other team', () => {
    let s = showQuestion(fresh());
    s = startTimerAction(s, NOW);
    s = buzz(s, 'A', NOW);
    s = callTimeUp(s, NOW + 1000);
    assert.equal(s.phase, 'timerRunning');
    assert.deepEqual(s.failedTeams, ['A']);
    assert.equal(remainingMs(s.timer, NOW + 1000), 10_000);
  });

  it('assignAnswering lets the MC pick the answering team (V1)', () => {
    let s = showQuestion(fresh());
    s = startTimerAction(s, NOW);
    s = assignAnswering(s, 'B', NOW);
    assert.equal(s.answeringTeam, 'B');
    s = markAnswer(s, 'B', true, NOW);
    s = applyScore(s);
    assert.deepEqual(s.scores, { A: 0, B: 10 });
  });
});

describe('QA TET-02 — both-answer round V2', () => {
  function toRound2(): TetGameState {
    let s = fresh();
    for (let q = 0; q < 10; q += 1) {
      s = answerCorrectly(s, 'A');
      s = nextQuestion(s);
    }
    assert.equal(s.phase, 'roundOver');
    const advanced = nextRound(s);
    assert.deepEqual(advanced.scores, { A: 100, B: 0 });
    return advanced;
  }

  it('each correct team scores independently; a wrong team scores nothing', () => {
    const s = playQuestion(toRound2(), { A: true, B: false });
    assert.deepEqual(s.scores, { A: 120, B: 0 });
    assert.equal(s.scoreLog.filter((e) => e.roundId === 2).length, 1);
  });

  it('both correct scores both teams', () => {
    const s = playQuestion(toRound2(), { A: true, B: true });
    assert.deepEqual(s.scores, { A: 120, B: 20 });
  });

  it('a team may correct its recorded answer before both have answered', () => {
    let s = showQuestion(toRound2());
    s = startTimerAction(s, NOW);
    s = recordAnswer(s, 'A', true, NOW);
    assert.equal(s.phase, 'timerRunning'); // B has not answered yet
    s = recordAnswer(s, 'A', false, NOW); // A changes its mind
    s = recordAnswer(s, 'B', true, NOW);
    assert.equal(s.phase, 'answerReveal');
    s = applyScore(s);
    assert.deepEqual(s.scores, { A: 100, B: 20 });
  });

  it('buzz / assignAnswering are rejected in a both-answer round', () => {
    let s = showQuestion(toRound2());
    s = startTimerAction(s, NOW);
    assert.equal(buzz(s, 'A', NOW), s);
    assert.equal(assignAnswering(s, 'A', NOW), s);
  });
});

describe('QA TET-02 — alternate round V4', () => {
  it('designated team alternates A/B/A/B per question; wrong answer ends it, no steal', () => {
    let s = toRound4();
    assert.equal(designatedTeam(s), 'A');
    s = playQuestion(s, { A: false });
    assert.equal(s.phase, 'scoring');
    assert.deepEqual(s.scores, { A: 300, B: 0 });
    s = nextQuestion(s);
    assert.equal(designatedTeam(s), 'B');
    s = playQuestion(s, { B: true }, { buzzTeam: 'B' });
    assert.deepEqual(s.scores, { A: 300, B: 30 });
  });

  it('assignAnswering overrides the V4 rotation for the MC', () => {
    let s = toRound4();
    s = showQuestion(s);
    s = startTimerAction(s, NOW);
    s = assignAnswering(s, 'B', NOW); // designated is A, MC picks B
    assert.equal(s.answeringTeam, 'B');
    s = markAnswer(s, 'B', true, NOW);
    s = applyScore(s);
    assert.deepEqual(s.scores, { A: 300, B: 30 });
  });
});

describe('QA TET-02 — betting round V5', () => {
  it('bets are clamped to 0..current score and only in ready phase of round 5', () => {
    let s = toRound5();
    s = placeBet(s, 'A', 9999);
    assert.equal(s.bets.A, 390); // clamped to the score
    s = placeBet(s, 'A', -5);
    assert.equal(s.bets.A, 0);
    s = placeBet(s, 'B', 9999);
    assert.equal(s.bets.B, 60); // B has 60 points from V4
    s = placeBet(s, 'B', 0);
    assert.equal(s.bets.B, 0);
    s = showQuestion(s);
    assert.equal(placeBet(s, 'A', 100), s); // no longer ready
    assert.equal(placeBet(s, 'A', 100).bets.A, 0);
  });

  it('correct adds the bet, wrong subtracts it, no answer loses it too', () => {
    let s = toRound5();
    s = placeBet(s, 'A', 100);
    s = playQuestion(s, { A: true, B: undefined });
    assert.deepEqual(s.scores, { A: 490, B: 60 });
    s = nextQuestion(s);
    s = placeBet(s, 'A', 200);
    s = playQuestion(s, { A: false, B: undefined });
    assert.deepEqual(s.scores, { A: 290, B: 60 });
    s = nextQuestion(s);
    // A bets and does not answer: the bet is lost.
    s = placeBet(s, 'A', 50);
    s = playQuestion(s, { A: undefined, B: undefined });
    assert.deepEqual(s.scores, { A: 240, B: 60 });
  });

  it('losing the whole score floors at 0 and undo restores it exactly', () => {
    let s = toRound5();
    s = placeBet(s, 'A', 390);
    s = playQuestion(s, { A: false, B: undefined });
    assert.equal(s.scores.A, 0);
    const undone = undoLastScore(s);
    assert.equal(undone.scores.A, 390);
    assert.equal(undone.phase, 'answerReveal');
    assert.equal(undone.scored, false);
    assert.equal(applyScore(undone).scores.A, 0);
  });

  it('a restored save whose bet exceeds the score clamps the loss at 0', () => {
    let t = toRound5();
    t = placeBet(t, 'A', 100);
    const raw = JSON.parse(serializeGame(t));
    raw.bets.A = 500; // hand-edited save: bet larger than the score
    const loaded = parseGame(JSON.stringify(raw), NOW);
    assert.ok(loaded);
    const played = playQuestion(loaded, { A: false, B: undefined });
    assert.equal(played.scores.A, 0);
    const entry = played.scoreLog.find((e) => e.roundId === 5);
    assert.ok(entry);
    assert.equal(entry.delta, -500);
    assert.equal(entry.appliedDelta, -390); // clamped at the 0 floor
    assert.equal(undoLastScore(played).scores.A, 390);
  });

  it('applyScore is idempotent: a double call never double-scores', () => {
    let s = toRound5();
    s = placeBet(s, 'A', 100);
    s = playQuestion(s, { A: true, B: undefined });
    assert.equal(s.scores.A, 490);
    assert.equal(applyScore(s), s);
    assert.equal(s.scores.A, 490);
    assert.equal(s.scoreLog.filter((e) => e.roundId === 5).length, 1);
  });
});

describe('QA TET-02 — timestamp timer', () => {
  it('pause/resume preserves the remaining time; a big clock jump expires it', () => {
    let s = showQuestion(fresh());
    s = startTimerAction(s, NOW);
    s = pauseTimerAction(s, NOW + 3000);
    assert.equal(remainingMs(s.timer, NOW + 3000), 7000);
    assert.equal(s.timer.running, false);
    s = resumeTimerAction(s, NOW + 3000);
    assert.equal(remainingMs(s.timer, NOW + 8000), 2000);
    // Switching tabs for a long time: deadline long past.
    assert.equal(timerExpired(s.timer, NOW + 999_000), true);
    assert.equal(remainingMs(s.timer, NOW + 999_000), 0);
    s = expireTimer(s, NOW + 999_000);
    assert.equal(s.phase, 'timeUp');
  });

  it('expireTimer refuses to fire before the deadline', () => {
    let s = showQuestion(fresh());
    s = startTimerAction(s, NOW);
    assert.equal(expireTimer(s, NOW + 5000), s);
    assert.equal(expireTimer(s, NOW + 9999), s);
  });

  it('pausing a stopped timer and resuming a finished timer are no-ops', () => {
    const s = showQuestion(fresh());
    assert.equal(pauseTimerAction(s, NOW), s);
    assert.equal(resumeTimerAction(s, NOW), s);
  });
});

describe('QA TET-02 — persistence', () => {
  it('serialize/parse round-trips a mid-game state exactly', () => {
    let s = fresh();
    s = answerCorrectly(s, 'A');
    s = nextQuestion(s);
    s = showQuestion(s);
    s = startTimerAction(s, NOW);
    const raw = serializeGame(s);
    const restored = parseGame(raw, NOW + 1000);
    assert.ok(restored);
    assert.deepEqual(restored, {
      ...s,
      timer: { ...s.timer, remainingMs: remainingMs(s.timer, NOW + 1000) },
    });
  });

  it('parseGame returns null for corrupt, wrong-version and out-of-range saves', () => {
    assert.equal(parseGame('not json'), null);
    assert.equal(parseGame(''), null);
    assert.equal(parseGame(null), null);
    assert.equal(parseGame(JSON.stringify({ version: 2 })), null);
    const bad = JSON.parse(serializeGame(fresh()));
    bad.roundIndex = 99;
    assert.equal(parseGame(JSON.stringify(bad)), null);
    const badPhase = JSON.parse(serializeGame(fresh()));
    badPhase.phase = 'nope';
    assert.equal(parseGame(JSON.stringify(badPhase)), null);
    const badScores = JSON.parse(serializeGame(fresh()));
    badScores.scores.A = -5;
    assert.equal(parseGame(JSON.stringify(badScores)), null);
  });

  it('a deadline that passed while the page was closed shows 0 ms left', () => {
    let s = showQuestion(fresh());
    s = startTimerAction(s, NOW); // 10s timer, deadline NOW+10000
    const raw = serializeGame(s);
    const restored = parseGame(raw, NOW + 60_000);
    assert.ok(restored);
    assert.equal(remainingMs(restored.timer, NOW + 60_000), 0);
    assert.equal(timerExpired(restored.timer, NOW + 60_000), true);
    const expired = expireTimer(restored, NOW + 60_000);
    assert.equal(expired.phase, 'timeUp');
  });

  it('a running timer restored before its deadline keeps its remaining time', () => {
    let s = showQuestion(fresh());
    s = startTimerAction(s, NOW);
    const restored = parseGame(serializeGame(s), NOW + 4000);
    assert.ok(restored);
    assert.equal(remainingMs(restored.timer, NOW + 4000), 6000);
    assert.equal(restored.timer.running, true);
  });
});

describe('QA TET-02 — full 30-question game', () => {
  it('playing all 30 questions ends in gameOver with the right winner and totals', () => {
    let s = fresh();
    // A answers every question it may answer; B always answers wrong.
    // V4 only lets the designated team answer, so A scores 3 of its 5
    // questions there (90). Expected A = 100+100+100+90+500 = 890.
    for (let round = 0; round < 5; round += 1) {
      const count = [10, 5, 5, 5, 5][round];
      for (let q = 0; q < count; q += 1) {
        if (round === 4) s = placeBet(s, 'A', 100);
        s = playQuestion(s, { A: true, B: false });
        assert.equal(s.scores.B, 0);
        s = nextQuestion(s);
      }
      if (round < 4) {
        assert.equal(s.phase, 'roundOver');
        s = nextRound(s);
      }
    }
    assert.equal(s.phase, 'gameOver');
    assert.equal(s.winner, 'A');
    assert.deepEqual(s.scores, { A: 890, B: 0 });
    assert.equal(s.scoreLog.length, 28); // 2 V4 questions had no correct answer
    // A fresh game with the same setup starts from zero.
    const restarted = resetGame(s);
    assert.deepEqual(restarted.scores, { A: 0, B: 0 });
    assert.equal(restarted.phase, 'ready');
    assert.equal(restarted.questionIndex, 0);
    assert.equal(restarted.roundIndex, 0);
  });

  it('equal scores at the end report a draw', () => {
    let s = fresh();
    s = answerCorrectly(s, 'A'); // A +10
    s = nextQuestion(s);
    s = answerCorrectly(s, 'B'); // B +10
    s = nextQuestion(s);
    assert.deepEqual(s.scores, { A: 10, B: 10 });
    s = endGame(s, NOW);
    assert.equal(s.phase, 'gameOver');
    assert.equal(s.winner, 'draw');
  });
});
