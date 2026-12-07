/**
 * TET-04 — the Tết stage screen (`apps/web/src/components/TetStage.tsx`).
 *
 * Purely presentational: it renders one `TetGameState` (TET-02 engine)
 * + the current question (TET-03 bank) and never mutates the game.
 * The MC panel (TET-05) drives the transitions; this component only
 * shows them — plus the fullscreen + sound toggles that belong on the
 * stage itself.
 *
 * The one rule the stage must never break: the answer is rendered
 * ONLY in the `answerReveal` / `scoring` phases. Before the MC
 * reveals it, the question card shows the question (and, for V4/V5,
 * the options — without marking the correct one), the anagram tiles,
 * or the picture hint, and nothing else. V5 bets are never shown.
 */

import { useEffect, useRef } from 'react';
import {
  currentRound,
  currentRoundMode,
  remainingMs,
  type TetGameState,
  type TetPhase,
} from '../lib/tet/engine';
import { getQuestion } from '../lib/tet/questions';
import { playTetSound } from '../lib/tet/sound';
import {
  answeredTeams,
  confettiPieces,
  countdownSeconds,
  formatCountdown,
  isAnswerRevealed,
  leaderName,
  nextRoundName,
  roundScoreDelta,
  soundForTransition,
  stageOutcome,
  timerFraction,
  winnerDisplayName,
} from '../lib/tet/stage';
import styles from './TetStage.module.css';

export interface TetStageProps {
  state: TetGameState;
  /** Wall-clock `Date.now()` the parent ticks (drives the countdown). */
  nowMs: number;
  soundEnabled: boolean;
  isFullscreen: boolean;
  /** True when the last fullscreen request was refused by the browser. */
  fullscreenError: boolean;
  onToggleSound: () => void;
  onToggleFullscreen: () => void;
}

const OPTION_LETTERS = ['A', 'B', 'C', 'D'] as const;

function teamDisplayName(state: TetGameState, team: 'A' | 'B'): string {
  return team === 'A' ? state.setup.teamA : state.setup.teamB;
}

export default function TetStage({
  state,
  nowMs,
  soundEnabled,
  isFullscreen,
  fullscreenError,
  onToggleSound,
  onToggleFullscreen,
}: TetStageProps) {
  const round = currentRound(state);
  const question = getQuestion(round.id, state.questionIndex);
  const revealed = isAnswerRevealed(state.phase);
  const outcome = stageOutcome(state);
  const remaining = remainingMs(state.timer, nowMs);
  // QA TET-04 — once time is up the clock reads 0: the paused timer
  // kept showing the seconds left at the moment it stopped (e.g. 13),
  // which contradicted the "Hết giờ!" message.
  const displayRemaining = state.phase === 'timeUp' ? 0 : remaining;
  const displayFraction =
    state.phase === 'timeUp' ? 0 : timerFraction(state.timer, nowMs);
  const secondsLeft = countdownSeconds(displayRemaining);
  const lowTime =
    state.timer.running && state.phase === 'timerRunning' && secondsLeft <= 3;
  const leader = leaderName(state);
  // QA TET-04 — in both-answer rounds, show which teams have already
  // answered (never whether they were right — that stays hidden).
  const mode = currentRoundMode(state);
  const answered = answeredTeams(state);

  // Sound effects fire once per phase transition (correct / wrong /
  // win). The ref remembers the previous phase; the effect itself
  // never sets state.
  const prevPhaseRef = useRef<TetPhase>(state.phase);
  useEffect(() => {
    const prevPhase = prevPhaseRef.current;
    prevPhaseRef.current = state.phase;
    if (!soundEnabled) return;
    const sound = soundForTransition(prevPhase, state);
    if (sound !== null) {
      playTetSound(sound);
    }
  }, [state, soundEnabled]);

  if (state.phase === 'gameOver') {
    const winner = winnerDisplayName(state);
    const showConfetti = state.winner === 'A' || state.winner === 'B';
    return (
      <section aria-label="Kết quả chung cuộc" className={styles.stage}>
        {showConfetti && (
          <div aria-hidden="true" className={styles.confetti}>
            {confettiPieces(48).map((piece, index) => (
              <span
                key={index}
                className={styles.confettiPiece}
                style={{
                  left: `${piece.leftPct}%`,
                  width: `${piece.sizePx}px`,
                  height: `${piece.sizePx}px`,
                  backgroundColor: piece.color,
                  borderRadius: piece.round ? '50%' : '2px',
                  transform: `rotate(${piece.rotateDeg}deg)`,
                  animationDelay: `${piece.delayMs}ms`,
                  animationDuration: `${piece.durationMs}ms`,
                }}
              />
            ))}
          </div>
        )}
        <div className={styles.champion}>
          <p className={styles.championCrown}>VUA TIẾNG VIỆT 2027</p>
          <p className={styles.championName}>{winner}</p>
          <p className={styles.championScores}>
            {state.setup.teamA} {state.scores.A} — {state.scores.B}{' '}
            {state.setup.teamB}
          </p>
          <div className={styles.iconButtons} style={{ justifyContent: 'center', marginTop: '1.5rem' }}>
            <button type="button" className={styles.iconButton} onClick={onToggleFullscreen}>
              {isFullscreen ? 'Thoát toàn màn hình' : 'Toàn màn hình'}
            </button>
            <button type="button" className={styles.iconButton} onClick={onToggleSound}>
              Âm thanh: {soundEnabled ? 'Bật' : 'Tắt'}
            </button>
          </div>
          {fullscreenError && (
            <p className={styles.questionHint} role="alert">
              Không bật được toàn màn hình trong trình duyệt này — hãy thử
              phím F11.
            </p>
          )}
        </div>
      </section>
    );
  }

  if (state.phase === 'roundOver') {
    const delta = roundScoreDelta(state.scoreLog, round.id);
    const next = nextRoundName(state);
    return (
      <section aria-label="Tổng kết vòng" className={styles.stage}>
        <div className={styles.summary}>
          <h2 className={styles.summaryTitle}>
            Kết thúc Vòng {round.id} — {round.name}
          </h2>
          <div className={styles.summaryScores}>
            <p className={styles.summaryTeam}>
              {state.setup.teamA}: {state.scores.A} điểm
              <span className={styles.summaryDelta}>
                +{delta.A} điểm vòng này
              </span>
            </p>
            <p className={styles.summaryTeam}>
              {state.setup.teamB}: {state.scores.B} điểm
              <span className={styles.summaryDelta}>
                +{delta.B} điểm vòng này
              </span>
            </p>
          </div>
          {leader !== null && (
            <p className={styles.summaryNext}>Đang dẫn đầu: {leader}</p>
          )}
          {next !== null && (
            <p className={styles.summaryNext}>Tiếp theo: {next}</p>
          )}
        </div>
      </section>
    );
  }

  const questionCardClass = [
    styles.questionCard,
    outcome === 'correct' ? styles.questionCardCorrect : '',
    outcome === 'wrong' ? styles.questionCardWrong : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <section aria-label="Sân khấu Vua Tiếng Việt" className={styles.stage}>
      <div className={styles.stageTopBar}>
        <div>
          <h1 className={styles.gameTitle}>Vua Tiếng Việt</h1>
          <p className={styles.gameSubtitle}>Đại Chiến Tết 2027</p>
        </div>
        <div className={styles.iconButtons}>
          <button type="button" className={styles.iconButton} onClick={onToggleFullscreen}>
            {isFullscreen ? 'Thoát toàn màn hình' : 'Toàn màn hình'}
          </button>
          <button type="button" className={styles.iconButton} onClick={onToggleSound}>
            Âm thanh: {soundEnabled ? 'Bật' : 'Tắt'}
          </button>
        </div>
      </div>
      {fullscreenError && (
        <p className={styles.questionHint} role="alert">
          Không bật được toàn màn hình trong trình duyệt này — hãy thử phím
          F11.
        </p>
      )}

      <div className={styles.scoreboard}>
        <div
          className={[
            styles.teamCard,
            state.scores.A > state.scores.B ? styles.teamCardLeading : '',
            state.answeringTeam === 'A' ? styles.teamCardAnswering : '',
          ]
            .filter(Boolean)
            .join(' ')}
        >
          <p className={styles.teamName}>{state.setup.teamA}</p>
          <p className={styles.teamScore}>{state.scores.A}</p>
          {state.answeringTeam === 'A' && (
            <span className={styles.teamBadge}>Đang trả lời</span>
          )}
        </div>
        <p aria-hidden="true" className={styles.scoreDivider}>
          VS
        </p>
        <div
          className={[
            styles.teamCard,
            state.scores.B > state.scores.A ? styles.teamCardLeading : '',
            state.answeringTeam === 'B' ? styles.teamCardAnswering : '',
          ]
            .filter(Boolean)
            .join(' ')}
        >
          <p className={styles.teamName}>{state.setup.teamB}</p>
          <p className={styles.teamScore}>{state.scores.B}</p>
          {state.answeringTeam === 'B' && (
            <span className={styles.teamBadge}>Đang trả lời</span>
          )}
        </div>
      </div>

      <div className={styles.questionArea}>
        <p className={styles.roundLine}>
          Vòng {round.id} — {round.name} · Câu {state.questionIndex + 1}/
          {round.questionCount} · {round.points} điểm
        </p>

        {state.phase === 'ready' ? (
          <div className={questionCardClass}>
            <p className={styles.readyNote}>
              Chuẩn bị câu {state.questionIndex + 1} — MC bấm “Hiện câu hỏi”
              để bắt đầu ({round.durationSeconds} giây).
            </p>
          </div>
        ) : question === undefined ? (
          <div className={questionCardClass}>
            <p className={styles.readyNote}>
              Không tìm thấy câu hỏi cho vòng này.
            </p>
          </div>
        ) : (
          <div className={questionCardClass} key={question.id} aria-live="polite">
            <p className={styles.questionText}>{question.question}</p>

            {question.type === 'anagram' && question.scrambled !== undefined && (
              <div
                className={styles.letterTiles}
                aria-label={`Các chữ cái xáo trộn: ${question.scrambled}`}
              >
                {[...question.scrambled].map((char, index) =>
                  char === ' ' ? (
                    <span key={index} className={styles.letterSpace} aria-hidden="true" />
                  ) : (
                    <span key={index} className={styles.letterTile} aria-hidden="true">
                      {char}
                    </span>
                  ),
                )}
              </div>
            )}

            {question.type === 'picture' && question.svgHint !== undefined && (
              <div
                className={styles.svgHint}
                dangerouslySetInnerHTML={{ __html: question.svgHint }}
              />
            )}

            {(question.type === 'quiz' || question.type === 'final') &&
              question.options !== undefined && (
                <div className={styles.options}>
                  {question.options.map((option, index) => {
                    const isCorrect = revealed && option === question.answer;
                    return (
                      <div
                        key={option}
                        className={[
                          styles.option,
                          isCorrect ? styles.optionCorrect : '',
                          revealed && !isCorrect ? styles.optionDimmed : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                      >
                        <span className={styles.optionLetter}>
                          {OPTION_LETTERS[index] ?? String(index + 1)}
                        </span>
                        <span>{option}</span>
                      </div>
                    );
                  })}
                </div>
              )}

            {state.phase === 'timeUp' && (
              <p className={styles.questionHint}>Hết giờ! MC mở đáp án để công bố.</p>
            )}
            {state.failedTeams.length > 0 && state.phase === 'timerRunning' && (
              <p className={styles.questionHint}>
                {state.failedTeams
                  .map((team) => teamDisplayName(state, team))
                  .join(', ')}{' '}
                đã trả lời sai — đội còn lại được cướp lượt.
              </p>
            )}

            {(mode === 'bothAnswer' || mode === 'betting') &&
              state.phase === 'timerRunning' &&
              answered.length > 0 && (
                <p className={styles.questionHint}>
                  {answered
                    .map((team) => teamDisplayName(state, team))
                    .join(', ')}{' '}
                  đã trả lời — chờ đội còn lại.
                </p>
              )}

            {revealed && (
              <div className={styles.reveal}>
                <p
                  className={[
                    styles.revealAnswer,
                    outcome === 'wrong' ? styles.revealAnswerWrong : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                >
                  Đáp án: {question.answer}
                </p>
                <p className={styles.revealExplanation}>{question.explanation}</p>
              </div>
            )}
          </div>
        )}
      </div>

      <div className={styles.timerRow}>
        <span className={styles.timerLabel}>
          {state.phase === 'questionVisible'
            ? 'Sẵn sàng'
            : state.phase === 'answering'
              ? 'Đang trả lời'
              : state.phase === 'timeUp'
                ? 'Hết giờ'
                : state.timer.running
                  ? 'Thời gian còn lại'
                  : 'Đồng hồ'}
        </span>
        <span
          className={[
            styles.timerDigits,
            lowTime ? styles.timerDigitsLow : '',
          ]
            .filter(Boolean)
            .join(' ')}
          aria-label={`Còn ${secondsLeft} giây`}
        >
          {formatCountdown(displayRemaining)}
        </span>
        <div className={styles.timerBar} aria-hidden="true">
          <div
            className={[
              styles.timerBarFill,
              lowTime ? styles.timerBarFillLow : '',
            ]
              .filter(Boolean)
              .join(' ')}
            style={{ width: `${displayFraction * 100}%` }}
          />
        </div>
      </div>
    </section>
  );
}
