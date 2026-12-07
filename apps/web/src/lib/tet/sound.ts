/**
 * TET-04 — synthesized sound effects for the Tết stage
 * (`apps/web/src/lib/tet/sound.ts`). No binary audio files: every
 * effect is a short schedule of Web Audio oscillator notes (PRD: âm
 * thanh đúng/sai/chiến thắng bằng Web Audio API tổng hợp).
 *
 * The schedules are pure data (`tetSoundSchedule`) so they can be
 * unit tested with plain `node --test`; `playTetSound` is the thin
 * browser wrapper — it no-ops (returns `false`) when there is no
 * `AudioContext` (SSR, `node --test`), and never throws, so a stage
 * without audio permission can never break the game.
 *
 * Autoplay note: a fresh `AudioContext` starts `suspended` until the
 * page has seen a user gesture. The MC always clicks to start the
 * game, so by the time a sound fires the context can resume; if it
 * still cannot, the effect is silently skipped.
 */

export type TetSoundKind = 'correct' | 'wrong' | 'win';

export const TET_SOUND_KINDS: readonly TetSoundKind[] = [
  'correct',
  'wrong',
  'win',
];

export interface TetSoundNote {
  /** Frequency in Hz. */
  freq: number;
  /** Offset from the start of the effect, in milliseconds. */
  atMs: number;
  /** Note length, in milliseconds. */
  durMs: number;
  type: OscillatorType;
  /** Peak gain (0..1). */
  gain: number;
}

function note(
  freq: number,
  atMs: number,
  durMs: number,
  type: OscillatorType,
  gain: number,
): TetSoundNote {
  return { freq, atMs, durMs, type, gain };
}

/**
 * The note schedule for one effect.
 * - `correct`: a bright ascending arpeggio (C5 E5 G5 C6).
 * - `wrong`: two low descending buzzes (A3 → G3).
 * - `win`: a six-note fanfare (C5 E5 G5 C6 E6 G6).
 */
export function tetSoundSchedule(kind: TetSoundKind): readonly TetSoundNote[] {
  switch (kind) {
    case 'correct':
      return [
        note(523.25, 0, 160, 'triangle', 0.25),
        note(659.25, 90, 160, 'triangle', 0.25),
        note(783.99, 180, 160, 'triangle', 0.25),
        note(1046.5, 270, 320, 'triangle', 0.28),
      ];
    case 'wrong':
      return [
        note(220, 0, 280, 'sawtooth', 0.16),
        note(196, 220, 380, 'sawtooth', 0.16),
      ];
    case 'win':
      return [
        note(523.25, 0, 170, 'triangle', 0.25),
        note(659.25, 120, 170, 'triangle', 0.25),
        note(783.99, 240, 170, 'triangle', 0.25),
        note(1046.5, 360, 200, 'triangle', 0.28),
        note(1318.5, 500, 200, 'triangle', 0.28),
        note(1568, 640, 520, 'triangle', 0.3),
      ];
    default:
      return [];
  }
}

/**
 * Play one effect through a fresh `AudioContext`. Returns `true` when
 * the notes were scheduled, `false` when audio is unavailable (no
 * `AudioContext`, suspended context that refuses to resume, or any
 * error while scheduling).
 */
export function playTetSound(kind: TetSoundKind): boolean {
  const AudioContextClass =
    typeof globalThis !== 'undefined'
      ? (globalThis as { AudioContext?: typeof AudioContext }).AudioContext
      : undefined;
  if (typeof AudioContextClass !== 'function') return false;
  try {
    const ctx = new AudioContextClass();
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }
    const startAt = ctx.currentTime + 0.02;
    for (const scheduledNote of tetSoundSchedule(kind)) {
      const osc = ctx.createOscillator();
      const gainNode = ctx.createGain();
      osc.type = scheduledNote.type;
      osc.frequency.setValueAtTime(scheduledNote.freq, startAt);
      const at = startAt + scheduledNote.atMs / 1000;
      const dur = scheduledNote.durMs / 1000;
      gainNode.gain.setValueAtTime(0, at);
      gainNode.gain.linearRampToValueAtTime(scheduledNote.gain, at + 0.02);
      gainNode.gain.exponentialRampToValueAtTime(0.001, at + dur);
      osc.connect(gainNode);
      gainNode.connect(ctx.destination);
      osc.start(at);
      osc.stop(at + dur + 0.05);
    }
    // Let the context close itself once the notes have played out.
    const totalMs = tetSoundSchedule(kind).reduce(
      (max, scheduledNote) => Math.max(max, scheduledNote.atMs + scheduledNote.durMs),
      0,
    );
    window.setTimeout(() => {
      void ctx.close().catch(() => undefined);
    }, totalMs + 300);
    return true;
  } catch {
    return false;
  }
}
