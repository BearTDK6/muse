/**
 * TET-05 — pure helpers for the MC host panel
 * (`apps/web/src/lib/tet/host.ts`). No React, no browser APIs: the
 * panel component owns rendering and the keyboard listener, this
 * module owns the rules — which key does what in which phase, and
 * how one panel action maps onto one engine transition — so they can
 * be unit tested with plain `node --test`.
 *
 * Shortcuts (see `HOST_SHORTCUTS` for the help text the panel
 * shows; keys are matched case-insensitively on `event.key`):
 *   Q            show the question (`ready`)
 *   Space        start / pause / resume the timer
 *   T            reset the timer to its full length (`timerRunning`)
 *   E            expire the timer immediately (`timerRunning`)
 *   1 / 2        buzz in for team A / B (V1, V3, V4) — or record a
 *                correct answer for team A / B (V2, V5)
 *   3 / 4        record a wrong answer for team A / B (V2, V5)
 *   D / S        the answering team was right / wrong (`answering`)
 *   X            the answering team ran out of time (`answering`)
 *   R            reveal the answer (`timeUp`)
 *   C            confirm the score (`answerReveal`)
 *   U            undo the score just confirmed (`scoring`)
 *   N            next question (`scoring`) / next round (`roundOver`)
 *   H            collapse / expand the panel (UI only)
 *
 * Shortcuts never fire while the MC is typing in a field (the
 * component checks `event.target`); they are also ignored with
 * Ctrl/Cmd/Alt held, and on key repeat (holding Space must not
 * flicker the timer on and off).
 */

import {
  applyScore,
  assignAnswering,
  buzz,
  callTimeUp,
  currentRound,
  currentRoundMode,
  endGame,
  forceExpireTimer,
  markAnswer,
  nextQuestion,
  nextRound,
  pauseTimerAction,
  recordAnswer,
  resetGame,
  resetTimerAction,
  resumeTimerAction,
  revealAnswer,
  showQuestion,
  startTimerAction,
  undoLastScore,
  type TetGameState,
  type TetTeamId,
} from './engine.ts';

/** One panel action: exactly one engine transition (or a UI toggle). */
export type HostAction =
  | 'showQuestion'
  | 'startTimer'
  | 'pauseTimer'
  | 'resumeTimer'
  | 'resetTimer'
  | 'expireTimer'
  | 'buzzA'
  | 'buzzB'
  | 'assignA'
  | 'assignB'
  | 'markCorrect'
  | 'markWrong'
  | 'timeUpAnswer'
  | 'recordCorrectA'
  | 'recordCorrectB'
  | 'recordWrongA'
  | 'recordWrongB'
  | 'revealAnswer'
  | 'applyScore'
  | 'undoScore'
  | 'nextQuestion'
  | 'nextRound'
  | 'endGame'
  | 'resetGame'
  | 'togglePanel';

/**
 * Run one panel action against the engine. Every branch calls a
 * single engine transition, so the engine's own guards apply: an
 * action that does not fit the current phase/mode is a no-op and
 * can never corrupt a running game. `togglePanel` is UI-only and
 * leaves the state untouched (the component intercepts it).
 */
export function applyHostAction(
  state: TetGameState,
  action: HostAction,
  now: number,
): TetGameState {
  switch (action) {
    case 'showQuestion':
      return showQuestion(state);
    case 'startTimer':
      return startTimerAction(state, now);
    case 'pauseTimer':
      return pauseTimerAction(state, now);
    case 'resumeTimer':
      return resumeTimerAction(state, now);
    case 'resetTimer':
      return resetTimerAction(state);
    case 'expireTimer':
      return forceExpireTimer(state, now);
    case 'buzzA':
      return buzz(state, 'A', now);
    case 'buzzB':
      return buzz(state, 'B', now);
    case 'assignA':
      return assignAnswering(state, 'A', now);
    case 'assignB':
      return assignAnswering(state, 'B', now);
    case 'markCorrect':
      return state.answeringTeam === null
        ? state
        : markAnswer(state, state.answeringTeam, true, now);
    case 'markWrong':
      return state.answeringTeam === null
        ? state
        : markAnswer(state, state.answeringTeam, false, now);
    case 'timeUpAnswer':
      return callTimeUp(state, now);
    case 'recordCorrectA':
      return recordAnswer(state, 'A', true, now);
    case 'recordCorrectB':
      return recordAnswer(state, 'B', true, now);
    case 'recordWrongA':
      return recordAnswer(state, 'A', false, now);
    case 'recordWrongB':
      return recordAnswer(state, 'B', false, now);
    case 'revealAnswer':
      return revealAnswer(state);
    case 'applyScore':
      return applyScore(state);
    case 'undoScore':
      return undoLastScore(state);
    case 'nextQuestion':
      return nextQuestion(state);
    case 'nextRound':
      return nextRound(state);
    case 'endGame':
      return endGame(state, now);
    case 'resetGame':
      return resetGame(state);
    case 'togglePanel':
      return state;
  }
}

/**
 * Which panel action (if any) a pressed key triggers in the current
 * game state. Returns `null` when the key has no meaning right now
 * — the panel ignores it instead of guessing.
 */
export function resolveShortcut(
  key: string,
  state: TetGameState,
): HostAction | null {
  const mode = currentRoundMode(state);
  switch (key.toLowerCase()) {
    case 'h':
      return 'togglePanel';
    case 'q':
      return state.phase === 'ready' ? 'showQuestion' : null;
    case ' ':
      if (state.phase === 'questionVisible') return 'startTimer';
      if (state.phase === 'timerRunning') {
        return state.timer.running ? 'pauseTimer' : 'resumeTimer';
      }
      return null;
    case 't':
      return state.phase === 'timerRunning' ? 'resetTimer' : null;
    case 'e':
      return state.phase === 'timerRunning' ? 'expireTimer' : null;
    case '1':
      if (state.phase !== 'timerRunning') return null;
      if (mode === 'buzzSteal' || mode === 'alternate') return 'buzzA';
      return 'recordCorrectA';
    case '2':
      if (state.phase !== 'timerRunning') return null;
      if (mode === 'buzzSteal' || mode === 'alternate') return 'buzzB';
      return 'recordCorrectB';
    case '3':
      if (state.phase !== 'timerRunning') return null;
      if (mode === 'bothAnswer' || mode === 'betting') return 'recordWrongA';
      return null;
    case '4':
      if (state.phase !== 'timerRunning') return null;
      if (mode === 'bothAnswer' || mode === 'betting') return 'recordWrongB';
      return null;
    case 'd':
      return state.phase === 'answering' && state.answeringTeam !== null
        ? 'markCorrect'
        : null;
    case 's':
      return state.phase === 'answering' && state.answeringTeam !== null
        ? 'markWrong'
        : null;
    case 'x':
      return state.phase === 'answering' ? 'timeUpAnswer' : null;
    case 'r':
      return state.phase === 'timeUp' ? 'revealAnswer' : null;
    case 'c':
      return state.phase === 'answerReveal' ? 'applyScore' : null;
    case 'u':
      return state.phase === 'scoring' ? 'undoScore' : null;
    case 'n':
      if (state.phase === 'scoring') return 'nextQuestion';
      if (state.phase === 'roundOver') return 'nextRound';
      return null;
    default:
      return null;
  }
}

export interface HostShortcutHelp {
  /** Key as shown on the panel (`Space`, `1 / 2`, ...). */
  key: string;
  label: string;
}

/** Help text for every shortcut, in the order the panel shows them. */
export const HOST_SHORTCUTS: readonly HostShortcutHelp[] = [
  { key: 'Q', label: 'Hiện câu hỏi' },
  { key: 'Space', label: 'Bắt đầu / tạm dừng / tiếp tục đồng hồ' },
  { key: 'T', label: 'Đặt lại đồng hồ về đủ thời gian' },
  { key: 'E', label: 'Hết giờ ngay' },
  {
    key: '1 / 2',
    label: 'Đội 1 / Đội 2 giành quyền (V1, V3, V4) hoặc trả lời đúng (V2, V5)',
  },
  { key: '3 / 4', label: 'Đội 1 / Đội 2 trả lời sai (V2, V5)' },
  { key: 'D / S', label: 'Đội đang trả lời: đúng / sai' },
  { key: 'X', label: 'Hết giờ trả lời' },
  { key: 'R', label: 'Mở đáp án' },
  { key: 'C', label: 'Chốt điểm' },
  { key: 'U', label: 'Hoàn tác điểm vừa chốt' },
  { key: 'N', label: 'Câu tiếp theo / vòng tiếp theo' },
  { key: 'H', label: 'Ẩn / hiện bảng điều khiển' },
];

export interface TetQuestionStatus {
  /** 0-based index within the round. */
  index: number;
  /** True once the question has a score in the log. */
  scored: boolean;
  /** True for the question currently on the stage. */
  current: boolean;
}

/**
 * Status of every question in the current round, for the panel's
 * question picker. Scored questions are shown done and cannot be
 * picked again (`selectQuestion` refuses them too).
 */
export function questionStatuses(state: TetGameState): TetQuestionStatus[] {
  const round = currentRound(state);
  return Array.from({ length: round.questionCount }, (_, index) => ({
    index,
    scored: state.scoredQuestions.some(
      (entry) =>
        entry.roundId === round.id && entry.questionIndex === index,
    ),
    current: index === state.questionIndex,
  }));
}

/** Vietnamese label for a phase, shown on the panel status line. */
export function phaseLabel(state: TetGameState): string {
  switch (state.phase) {
    case 'ready':
      return 'Chờ hiện câu';
    case 'questionVisible':
      return 'Đã hiện câu';
    case 'timerRunning':
      return state.timer.running ? 'Đang chạy đồng hồ' : 'Đồng hồ tạm dừng';
    case 'answering':
      return 'Đang trả lời';
    case 'timeUp':
      return 'Hết giờ';
    case 'answerReveal':
      return 'Đã mở đáp án';
    case 'scoring':
      return 'Đã chốt điểm';
    case 'roundOver':
      return 'Hết vòng';
    case 'gameOver':
      return 'Kết thúc';
  }
}

/** Vietnamese label for the current round mode. */
export function modeLabel(state: TetGameState): string {
  switch (currentRoundMode(state)) {
    case 'buzzSteal':
      return 'Giành quyền';
    case 'bothAnswer':
      return 'Cả hai trả lời';
    case 'alternate':
      return 'Luân phiên';
    case 'betting':
      return 'Chung kết cược';
  }
}

/** Display name of a team in this game. */
export function teamName(state: TetGameState, team: TetTeamId): string {
  return team === 'A' ? state.setup.teamA : state.setup.teamB;
}

/**
 * QA TET-05 — teams with no bet on the current V5 question while
 * the question is live. A V5 bet belongs to one question only
 * (the engine clears bets on `nextQuestion`), so a team that was
 * never (re-)bet scores 0 even for a correct answer — the panel
 * warns about that instead of letting the MC find out at scoring
 * time. Empty outside round 5, and empty in `ready` (the bet box
 * itself is showing there), `roundOver` and `gameOver`.
 */
export function zeroBetTeams(state: TetGameState): TetTeamId[] {
  if (currentRound(state).id !== 5) return [];
  switch (state.phase) {
    case 'questionVisible':
    case 'timerRunning':
    case 'answering':
    case 'timeUp':
      break;
    default:
      return [];
  }
  const teams: TetTeamId[] = [];
  if (state.bets.A === 0) teams.push('A');
  if (state.bets.B === 0) teams.push('B');
  return teams;
}
