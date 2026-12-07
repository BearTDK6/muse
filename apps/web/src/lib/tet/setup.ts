/**
 * TET-01 — pure setup helpers for "Vua Tiếng Việt – Đại Chiến Tết 2027"
 * (PRD §4.1, §5.4). No React, no browser APIs: the component owns
 * localStorage, this module owns the rules so they can be unit tested
 * with plain `node --test`.
 */

/** LocalStorage key for the saved setup (TET-02 restores the same key). */
export const TET_SETUP_STORAGE_KEY = 'tet-setup-v1';

export const DEFAULT_TEAM_A_NAME = 'Đội Mâm Ngũ Quả';
export const DEFAULT_TEAM_B_NAME = 'Đội Bánh Chưng';

export const MAX_TEAM_NAME_LENGTH = 40;
export const MAX_MC_NAME_LENGTH = 40;

export interface TetSetup {
  teamA: string;
  teamB: string;
  /** Optional MC name; empty string means "no MC name given". */
  mcName: string;
}

export interface TetRoundInfo {
  id: number;
  name: string;
  questionCount: number;
  points: number;
  durationSeconds: number;
  description: string;
}

/**
 * The 5 rounds (PRD §4.1). Base points add up to 650; the PRD's stated
 * maximum of 700 counts the final round's secret betting on top.
 */
export const TET_ROUNDS: readonly TetRoundInfo[] = [
  {
    id: 1,
    name: 'Khởi động',
    questionCount: 10,
    points: 10,
    durationSeconds: 10,
    description: 'Trả lời nhanh, mỗi câu đúng được 10 điểm.',
  },
  {
    id: 2,
    name: 'Xáo chữ',
    questionCount: 5,
    points: 20,
    durationSeconds: 20,
    description: 'Sắp xếp lại các chữ cái thành từ đúng chủ đề Tết.',
  },
  {
    id: 3,
    name: 'Đuổi hình bắt chữ',
    questionCount: 5,
    points: 20,
    durationSeconds: 20,
    description: 'Nhìn gợi ý hình và đoán từ/cụm từ.',
  },
  {
    id: 4,
    name: 'Đấu trí ngày Xuân',
    questionCount: 5,
    points: 30,
    durationSeconds: 20,
    description: 'Câu hỏi khó hơn, hai đội luân phiên hoặc giành quyền trả lời.',
  },
  {
    id: 5,
    name: 'Chung kết',
    questionCount: 5,
    points: 40,
    durationSeconds: 30,
    description:
      'Hai đội cược bí mật tối đa bằng điểm đang có: đúng cộng điểm cược, sai trừ điểm cược, điểm không xuống dưới 0.',
  },
];

export const TET_TOTAL_QUESTIONS = TET_ROUNDS.reduce(
  (sum, round) => sum + round.questionCount,
  0,
);

/** Base points (no final-round betting): 10×10 + 5×20 + 5×20 + 5×30 + 5×40. */
export const TET_BASE_MAX_POINTS = TET_ROUNDS.reduce(
  (sum, round) => sum + round.questionCount * round.points,
  0,
);

export function defaultSetup(): TetSetup {
  return { teamA: DEFAULT_TEAM_A_NAME, teamB: DEFAULT_TEAM_B_NAME, mcName: '' };
}

function cleanName(value: string, fallback: string): string {
  const trimmed = value.trim();
  return trimmed === '' ? fallback : trimmed;
}

/**
 * Normalise raw setup input: trim names, fall back to the default team
 * names when a field is blank, and cap lengths. Never throws.
 */
export function normalizeSetup(input: Partial<TetSetup>): TetSetup {
  return {
    teamA: cleanName(input.teamA ?? '', DEFAULT_TEAM_A_NAME).slice(
      0,
      MAX_TEAM_NAME_LENGTH,
    ),
    teamB: cleanName(input.teamB ?? '', DEFAULT_TEAM_B_NAME).slice(
      0,
      MAX_TEAM_NAME_LENGTH,
    ),
    mcName: (input.mcName ?? '').trim().slice(0, MAX_MC_NAME_LENGTH),
  };
}

/**
 * Validate a setup before the game starts. Returns human-readable
 * (Vietnamese) error messages; an empty array means the setup is valid.
 * Blank team names are fine — they fall back to the defaults — but the
 * two teams must not end up with the same name.
 */
export function validateSetup(input: Partial<TetSetup>): string[] {
  const errors: string[] = [];
  const setup = normalizeSetup(input);
  if (
    setup.teamA.toLocaleLowerCase('vi') === setup.teamB.toLocaleLowerCase('vi')
  ) {
    errors.push('Tên hai đội phải khác nhau.');
  }
  if ((input.teamA ?? '').trim().length > MAX_TEAM_NAME_LENGTH) {
    errors.push(`Tên đội không quá ${MAX_TEAM_NAME_LENGTH} ký tự.`);
  }
  if ((input.teamB ?? '').trim().length > MAX_TEAM_NAME_LENGTH) {
    errors.push(`Tên đội không quá ${MAX_TEAM_NAME_LENGTH} ký tự.`);
  }
  if ((input.mcName ?? '').trim().length > MAX_MC_NAME_LENGTH) {
    errors.push(`Tên MC không quá ${MAX_MC_NAME_LENGTH} ký tự.`);
  }
  return errors;
}

export function serializeSetup(setup: TetSetup): string {
  return JSON.stringify(normalizeSetup(setup));
}

/**
 * Parse a saved setup (e.g. from localStorage). Returns `null` for
 * anything that is not a well-formed saved setup, so a corrupt entry
 * never crashes the page — the caller falls back to the defaults.
 */
export function parseSetup(raw: unknown): TetSetup | null {
  if (typeof raw !== 'string' || raw === '') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const candidate = parsed as Partial<TetSetup>;
  if (typeof candidate.teamA !== 'string') return null;
  if (typeof candidate.teamB !== 'string') return null;
  if (typeof candidate.mcName !== 'string') return null;
  const setup = normalizeSetup(candidate);
  return validateSetup(setup).length === 0 ? setup : null;
}
