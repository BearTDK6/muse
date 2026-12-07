/**
 * TET-03 — the 30-question bank for "Vua Tiếng Việt – Đại Chiến Tết 2027"
 * (PRD §5.4, §9; issue #81). Pure data + tiny lookup helpers: no React,
 * no browser APIs, no network, so it can be unit tested with plain
 * `node --test` like the other `lib/tet` modules.
 *
 * Content mix (PRD §9, 30 questions): từ vựng 20% (6), thành ngữ/tục
 * ngữ ~25% (7), văn hóa/phong tục Tết ~25% (8), chơi chữ/câu đố mẹo
 * 20% (6), ca dao/câu đối/văn học 10% (3). Difficulty rises inside
 * each round. Every question has a clear answer + an explanation for
 * the MC; no question hinges on ambiguous spelling or obscure
 * specialist knowledge.
 *
 * Round shapes (from `setup.ts` / TET_ROUNDS):
 *   V1 Khởi động — 10 × 10 pts, 10 s, type `quick` (open answer).
 *   V2 Xáo chữ — 5 × 20 pts, 20 s, type `anagram` (`scrambled` holds
 *     the shuffled letters of the answer).
 *   V3 Đuổi hình bắt chữ — 5 × 20 pts, 20 s, type `picture`
 *     (`svgHint` is an inline SVG drawing; no binary images in MVP).
 *   V4 Đấu trí ngày Xuân — 5 × 30 pts, 20 s, type `quiz` (4 options).
 *   V5 Chung kết — 5 × 40 pts, 30 s, type `final` (4 options).
 */

import { TET_ROUNDS } from './setup.ts';

/** Question shape per round (PRD §5.4). */
export type TetQuestionType =
  | 'quick'
  | 'anagram'
  | 'picture'
  | 'quiz'
  | 'final';

/** Content mix categories (PRD §9). */
export type TetQuestionCategory =
  | 'vocabulary'
  | 'idiom'
  | 'culture'
  | 'wordplay'
  | 'literature';

export interface Question {
  /** Stable id, e.g. `v1-q01` — the `vN` prefix always matches `roundId`. */
  id: string;
  /** 1..5, matching `TET_ROUNDS`. */
  roundId: number;
  type: TetQuestionType;
  category: TetQuestionCategory;
  question: string;
  answer: string;
  /** Short explanation the MC reads out after revealing the answer. */
  explanation: string;
  /** Multiple-choice options (V4/V5 only); always includes `answer`. */
  options?: readonly string[];
  /** Shuffled letters of the answer (V2 only). */
  scrambled?: string;
  /** Inline SVG hint, drawn on the stage (V3 only). Never contains the answer text. */
  svgHint?: string;
  /** Points for a correct answer — always the round's `points`. */
  points: number;
  /** Seconds on the timer — always the round's `durationSeconds`. */
  duration: number;
}

function q(
  id: string,
  roundId: number,
  type: TetQuestionType,
  category: TetQuestionCategory,
  question: string,
  answer: string,
  explanation: string,
  extra?: Partial<Pick<Question, 'options' | 'scrambled' | 'svgHint'>>,
): Question {
  const round = TET_ROUNDS[roundId - 1];
  return {
    id,
    roundId,
    type,
    category,
    question,
    answer,
    explanation,
    ...extra,
    points: round.points,
    duration: round.durationSeconds,
  };
}

// ---------------------------------------------------------------------------
// V1 — Khởi động (10 câu × 10 điểm, 10 giây)
// ---------------------------------------------------------------------------

const ROUND_1: readonly Question[] = [
  q(
    'v1-q01',
    1,
    'quick',
    'vocabulary',
    'Ngày đầu tiên của năm mới âm lịch được gọi là gì?',
    'Mùng 1 Tết',
    'Mùng 1 tháng Giêng âm lịch là ngày đầu tiên của năm mới — ngày quan trọng nhất của Tết.',
  ),
  q(
    'v1-q02',
    1,
    'quick',
    'culture',
    'Cây nào được dựng trước sân nhà vào dịp Tết để xua đuổi ma quỷ, cầu may mắn cả năm?',
    'Cây nêu',
    'Cây nêu là cây tre cao dựng trước nhà từ 23 tháng Chạp đến mùng 7 Tết, trên ngọn treo chuông, khánh và lá cờ.',
  ),
  q(
    'v1-q03',
    1,
    'quick',
    'idiom',
    'Hoàn thành câu tục ngữ: "Đói cho sạch, …"',
    'Rách cho thơm',
    'Câu đầy đủ: "Đói cho sạch, rách cho thơm" — dù nghèo khó vẫn giữ nhân cách trong sạch.',
  ),
  q(
    'v1-q04',
    1,
    'quick',
    'vocabulary',
    'Từ Hán-Việt nào có nghĩa là "năm mới"?',
    'Tân niên',
    '"Tân" là mới, "niên" là năm — "tân niên" nghĩa là năm mới, thường gặp trong lời chúc Tết.',
  ),
  q(
    'v1-q05',
    1,
    'quick',
    'culture',
    'Loài hoa nào là biểu tượng Tết của miền Nam?',
    'Hoa mai',
    'Miền Nam chưng mai vàng, miền Bắc chưng đào hồng — hai loài hoa đặc trưng của Tết hai miền.',
  ),
  q(
    'v1-q06',
    1,
    'quick',
    'literature',
    'Hoàn thành câu ca dao: "Tháng giêng là tháng ăn chơi, tháng hai …"',
    'Cờ bạc',
    'Câu đầy đủ: "Tháng giêng là tháng ăn chơi, tháng hai cờ bạc, tháng ba rượu chè."',
  ),
  q(
    'v1-q07',
    1,
    'quick',
    'idiom',
    'Điền từ còn thiếu trong lời chúc Tết: "An khang …"',
    'Thịnh vượng',
    '"An khang thịnh vượng" là lời chúc Tết quen thuộc: bình an, khỏe mạnh, giàu có, phát đạt.',
  ),
  q(
    'v1-q08',
    1,
    'quick',
    'wordplay',
    'Đố chữ: chữ nào thêm dấu sắc thành "cá", thêm dấu huyền thành "cà"?',
    'Ca',
    '"Ca" thêm dấu sắc thành "cá", thêm dấu huyền thành "cà" — chỉ đổi dấu mà thành từ khác hẳn.',
  ),
  q(
    'v1-q09',
    1,
    'quick',
    'vocabulary',
    'Khoảnh khắc chuyển giao giữa năm cũ và năm mới được gọi là gì?',
    'Giao thừa',
    'Giao thừa là thời khắc cuối năm cũ, đầu năm mới — lúc cúng giao thừa và đón lộc đầu năm.',
  ),
  q(
    'v1-q10',
    1,
    'quick',
    'culture',
    'Sáng mùng 1 Tết, người đầu tiên bước vào nhà được gọi là người gì?',
    'Xông đất',
    'Người xông đất (xông nhà) đầu năm được tin là mang vận may hay vận xui cho cả gia đình trong năm mới.',
  ),
];

// ---------------------------------------------------------------------------
// V2 — Xáo chữ (5 câu × 20 điểm, 20 giây)
// ---------------------------------------------------------------------------

const ROUND_2: readonly Question[] = [
  q(
    'v2-q01',
    2,
    'anagram',
    'wordplay',
    'Sắp xếp các chữ cái sau thành tên một loài hoa Tết: O – À – Đ',
    'Đào',
    'Hoa đào là biểu tượng Tết của miền Bắc, nở rộ mỗi độ xuân về.',
    { scrambled: 'O À Đ' },
  ),
  q(
    'v2-q02',
    2,
    'anagram',
    'wordplay',
    'Sắp xếp các chữ cái sau thành tên một loài hoa Tết: A – I – M',
    'Mai',
    'Hoa mai vàng là biểu tượng Tết của miền Nam.',
    { scrambled: 'A I M' },
  ),
  q(
    'v2-q03',
    2,
    'anagram',
    'wordplay',
    'Sắp xếp các chữ cái sau thành tên một món ăn Tết: N – G – H – Á – C – H – B – Ư – N',
    'Bánh chưng',
    'Bánh chưng là món ăn không thể thiếu trong mâm cỗ Tết miền Bắc, gói bằng lá dong, nhân đậu xanh thịt mỡ.',
    { scrambled: 'N G H Á C H B Ư N' },
  ),
  q(
    'v2-q04',
    2,
    'anagram',
    'wordplay',
    'Sắp xếp các chữ cái sau thành tên phong bao đỏ ngày Tết: Ì – L – X – Ì',
    'Lì xì',
    'Lì xì là phong bao đỏ đựng tiền mừng tuổi, trao cho trẻ em và người già đầu năm để cầu may mắn.',
    { scrambled: 'Ì L X Ì' },
  ),
  q(
    'v2-q05',
    2,
    'anagram',
    'wordplay',
    'Sắp xếp các chữ cái sau thành tên thứ nổ vang trời đêm giao thừa: O – A – H – P – Á – O – H',
    'Pháo hoa',
    'Pháo hoa thắp sáng bầu trời đêm giao thừa, báo hiệu năm mới đã sang.',
    { scrambled: 'O A H P Á O H' },
  ),
];

// ---------------------------------------------------------------------------
// V3 — Đuổi hình bắt chữ (5 câu × 20 điểm, 20 giây)
// Gợi ý là hình vẽ SVG nội tuyến (không dùng ảnh binary ở MVP).
// ---------------------------------------------------------------------------

const ROUND_3: readonly Question[] = [
  q(
    'v3-q01',
    3,
    'picture',
    'culture',
    'Nhìn hình và đoán món ăn Tết (miền Bắc):',
    'Bánh chưng',
    'Hình vuông xanh lá dong, buộc lạt — bánh chưng, món ăn tượng trưng cho đất, gắn với truyền thuyết Lang Liêu.',
    {
      svgHint:
        '<svg viewBox="0 0 120 120" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Gợi ý hình: bánh vuông màu xanh lá"><rect x="18" y="18" width="84" height="84" rx="10" fill="#2e7d32"/><rect x="30" y="30" width="60" height="60" rx="6" fill="#43a047"/><path d="M60 18v84M18 60h84" stroke="#1b5e20" stroke-width="5"/><path d="M30 30l60 60M90 30l-60 60" stroke="#66bb6a" stroke-width="3"/></svg>',
    },
  ),
  q(
    'v3-q02',
    3,
    'picture',
    'vocabulary',
    'Nhìn hình và đoán loài hoa Tết (miền Bắc):',
    'Hoa đào',
    'Năm cánh hoa màu hồng đào nở trên cành — hoa đào, biểu tượng Tết miền Bắc.',
    {
      svgHint:
        '<svg viewBox="0 0 120 120" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Gợi ý hình: hoa năm cánh màu hồng"><path d="M60 18v84M30 40l60 40M90 40l-60 40" stroke="#6d4c41" stroke-width="5" stroke-linecap="round"/><circle cx="60" cy="26" r="12" fill="#f48fb1"/><circle cx="82" cy="42" r="12" fill="#f48fb1"/><circle cx="76" cy="70" r="12" fill="#f48fb1"/><circle cx="44" cy="70" r="12" fill="#f48fb1"/><circle cx="38" cy="42" r="12" fill="#f48fb1"/><circle cx="60" cy="50" r="8" fill="#ffd54f"/></svg>',
    },
  ),
  q(
    'v3-q03',
    3,
    'picture',
    'culture',
    'Nhìn hình và đoán phong bao đỏ ngày Tết:',
    'Lì xì',
    'Phong bao đỏ, nắp gập, có đồng tiền vàng — lì xì mừng tuổi đầu năm.',
    {
      svgHint:
        '<svg viewBox="0 0 120 120" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Gợi ý hình: phong bao đỏ"><rect x="30" y="20" width="60" height="80" rx="6" fill="#c62828"/><path d="M30 34l30 22 30-22" stroke="#ffc107" stroke-width="4" fill="none"/><circle cx="60" cy="72" r="16" fill="#ffc107"/><circle cx="60" cy="72" r="9" fill="none" stroke="#c62828" stroke-width="3"/></svg>',
    },
  ),
  q(
    'v3-q04',
    3,
    'picture',
    'culture',
    'Nhìn hình và đoán mâm quả chưng Tết:',
    'Mâm ngũ quả',
    'Năm loại quả bày trên mâm — mâm ngũ quả, tượng trưng cho ngũ phúc: phú, quý, thọ, khang, ninh.',
    {
      svgHint:
        '<svg viewBox="0 0 120 120" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Gợi ý hình: mâm tròn với năm quả nhiều màu"><ellipse cx="60" cy="88" rx="48" ry="12" fill="#8d6e63"/><circle cx="38" cy="66" r="13" fill="#fdd835"/><circle cx="60" cy="54" r="13" fill="#43a047"/><circle cx="82" cy="66" r="13" fill="#e53935"/><circle cx="48" cy="80" r="11" fill="#fb8c00"/><circle cx="72" cy="80" r="11" fill="#8e24aa"/></svg>',
    },
  ),
  q(
    'v3-q05',
    3,
    'picture',
    'literature',
    'Nhìn hình và đoán vật trang trí Tết bằng giấy đỏ, treo hai bên cửa:',
    'Câu đối',
    'Hai dải giấy đỏ treo đối xứng hai bên cửa, viết chữ vàng — câu đối Tết.',
    {
      svgHint:
        '<svg viewBox="0 0 120 120" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Gợi ý hình: hai dải giấy đỏ dọc"><rect x="22" y="14" width="26" height="92" rx="4" fill="#c62828"/><rect x="72" y="14" width="26" height="92" rx="4" fill="#c62828"/><rect x="27" y="19" width="16" height="82" fill="none" stroke="#ffc107" stroke-width="2"/><rect x="77" y="19" width="16" height="82" fill="none" stroke="#ffc107" stroke-width="2"/><circle cx="35" cy="55" r="5" fill="#ffc107"/><circle cx="85" cy="55" r="5" fill="#ffc107"/></svg>',
    },
  ),
];

// ---------------------------------------------------------------------------
// V4 — Đấu trí ngày Xuân (5 câu × 30 điểm, 20 giây)
// ---------------------------------------------------------------------------

const ROUND_4: readonly Question[] = [
  q(
    'v4-q01',
    4,
    'quiz',
    'idiom',
    'Hoàn thành câu: "Mùng một Tết cha, mùng hai Tết mẹ, mùng ba …"',
    'Tết thầy',
    'Câu đầy đủ: "Mùng một Tết cha, mùng hai Tết mẹ, mùng ba Tết thầy" — mùng 3 đi chúc Tết thầy cô, nhớ ơn người dạy dỗ.',
    { options: ['Tết thầy', 'Tết bạn', 'Tết làng', 'Tết vua'] },
  ),
  q(
    'v4-q02',
    4,
    'quiz',
    'culture',
    'Theo phong tục miền Bắc, mâm ngũ quả ngày Tết thường KHÔNG có quả nào sau đây?',
    'Dưa hấu',
    'Mâm ngũ quả miền Bắc thường có chuối, bưởi, quất, hồng, đào; dưa hấu là quả chưng Tết phổ biến ở miền Nam.',
    { options: ['Chuối', 'Bưởi', 'Quất', 'Dưa hấu'] },
  ),
  q(
    'v4-q03',
    4,
    'quiz',
    'idiom',
    '"Ăn Tết" trong câu "Năm nay nhà mình ăn Tết to" có nghĩa là gì?',
    'Đón Tết, tổ chức Tết',
    '"Ăn Tết" không chỉ là ăn uống mà là đón Tết, tổ chức Tết — cả nhà sum vầy, cúng bái, vui chơi ngày Tết.',
    {
      options: [
        'Ăn nhiều món Tết',
        'Đón Tết, tổ chức Tết',
        'Đi ăn nhà hàng ngày Tết',
        'Mua sắm quần áo Tết',
      ],
    },
  ),
  q(
    'v4-q04',
    4,
    'quiz',
    'literature',
    'Câu đối "Tối ba mươi, co cẳng đạp thằng Bần ra cửa / Sáng mồng một, giơ tay bồng ông Phúc vào nhà" là của ai?',
    'Nguyễn Công Trứ',
    'Câu đối Tết tương truyền là của Nguyễn Công Trứ, dí dỏm tiễn cái nghèo (thằng Bần) ra cửa và đón cái phúc (ông Phúc) vào nhà ngày đầu năm.',
    {
      options: ['Nguyễn Công Trứ', 'Tú Xương', 'Hồ Xuân Hương', 'Nguyễn Khuyến'],
    },
  ),
  q(
    'v4-q05',
    4,
    'quiz',
    'idiom',
    '"Đầu năm mua muối, cuối năm mua vôi" — theo quan niệm dân gian, mua muối đầu năm để cầu điều gì?',
    'Sự mặn mà, may mắn',
    'Muối mặn tượng trưng cho sự đậm đà, mặn mà; mua muối đầu năm để cầu một năm mặn mà, may mắn, tình cảm bền chặt.',
    {
      options: [
        'Sự mặn mà, may mắn',
        'Nhà cửa kiên cố',
        'Mùa màng bội thu',
        'Con cháu đông đúc',
      ],
    },
  ),
];

// ---------------------------------------------------------------------------
// V5 — Chung kết (5 câu × 40 điểm, 30 giây)
// ---------------------------------------------------------------------------

const ROUND_5: readonly Question[] = [
  q(
    'v5-q01',
    5,
    'final',
    'vocabulary',
    'Từ "Tết" bắt nguồn từ chữ Hán nào?',
    'Tiết',
    'Chữ "Tết" là cách đọc trại của chữ "Tiết" (tiết lễ, thời tiết) — Tết là dịp tiết lễ lớn nhất trong năm.',
    { options: ['Tiết', 'Tân', 'Xuân', 'Niên'] },
  ),
  q(
    'v5-q02',
    5,
    'final',
    'idiom',
    'Trong cụm từ "Tết nhất", chữ "nhất" có nghĩa là gì?',
    'Quan trọng nhất, lớn nhất',
    '"Tết nhất" nghĩa là Tết lớn nhất, quan trọng nhất trong năm — "nhất" ở đây là nhất trong các dịp lễ.',
    {
      options: [
        'Thứ nhất trong năm',
        'Quan trọng nhất, lớn nhất',
        'Chỉ có một lần',
        'Đầu tiên của tháng',
      ],
    },
  ),
  q(
    'v5-q03',
    5,
    'final',
    'culture',
    'Lễ cúng ông Công ông Táo diễn ra vào ngày nào âm lịch?',
    '23 tháng Chạp',
    'Ngày 23 tháng Chạp, nhà nào cũng cúng ông Công ông Táo, tiễn Táo quân về trời bẩm báo việc nhà trong năm.',
    {
      options: ['23 tháng Chạp', '30 tháng Chạp', 'Mùng 1 Tết', 'Rằm tháng Giêng'],
    },
  ),
  q(
    'v5-q04',
    5,
    'final',
    'vocabulary',
    'Từ láy nào sau đây chỉ tiếng pháo nổ ngày Tết?',
    'Đì đùng',
    '"Đì đùng" là từ láy mô phỏng tiếng pháo nổ vang trời đêm giao thừa.',
    { options: ['Đì đùng', 'Lách tách', 'Râm ran', 'Xì xào'] },
  ),
  q(
    'v5-q05',
    5,
    'final',
    'culture',
    'Bài thơ chúc Tết nổi tiếng có câu "Năm mới, thắng lợi càng mới, thành công càng nhiều" là của ai?',
    'Hồ Chí Minh',
    'Câu này nằm trong bài thơ chúc Tết Giáp Ngọ 1954 của Chủ tịch Hồ Chí Minh: "Năm mới, thắng lợi càng mới, thành công càng nhiều."',
    { options: ['Hồ Chí Minh', 'Tố Hữu', 'Xuân Diệu', 'Nguyễn Du'] },
  ),
];

/** The full 30-question bank, in play order (V1 → V5). */
export const TET_QUESTIONS: readonly Question[] = [
  ...ROUND_1,
  ...ROUND_2,
  ...ROUND_3,
  ...ROUND_4,
  ...ROUND_5,
];

/**
 * Questions of one round (1..5), in play order. Returns an empty array
 * for an unknown round instead of throwing.
 */
export function questionsForRound(roundId: number): readonly Question[] {
  return TET_QUESTIONS.filter((question) => question.roundId === roundId);
}

/**
 * One question by round + 0-based index inside the round, matching the
 * engine's `roundIndex`/`questionIndex`. Returns `undefined` out of range.
 */
export function getQuestion(
  roundId: number,
  questionIndex: number,
): Question | undefined {
  return questionsForRound(roundId)[questionIndex];
}
