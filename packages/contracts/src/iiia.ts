/**
 * IIIA 1.1 的合法数字档位：|Z - S| ≤ 1 时折叠为 0–5，否则按「主旨思路、实现过程」写两位。
 * 作品主题围绕 AI 时在末尾追加星号，例如 IIIA4*。
 */
export const IIIA_BASE_RATINGS = [
  'IIIA0',
  'IIIA1',
  'IIIA2',
  'IIIA3',
  'IIIA4',
  'IIIA5',
  'IIIA02',
  'IIIA03',
  'IIIA04',
  'IIIA05',
  'IIIA13',
  'IIIA14',
  'IIIA15',
  'IIIA20',
  'IIIA24',
  'IIIA25',
  'IIIA30',
  'IIIA31',
  'IIIA35',
  'IIIA40',
  'IIIA41',
  'IIIA42',
  'IIIA50',
  'IIIA51',
  'IIIA52',
  'IIIA53',
] as const;

export type IiiaBaseRating = (typeof IIIA_BASE_RATINGS)[number];
export type IiiaRating = IiiaBaseRating | `${IiiaBaseRating}*`;

/** IIIA 1.1 的六档配色级别（0–5），对应规范页的 c0–c5。 */
export const IIIA_LEVELS = [0, 1, 2, 3, 4, 5] as const;
export type IiiaLevel = (typeof IIIA_LEVELS)[number];

export const IIIA_RATINGS: readonly IiiaRating[] = IIIA_BASE_RATINGS.flatMap((rating) => [
  rating,
  `${rating}*` as IiiaRating,
]);

const IIIA_RATING_SET = new Set<string>(IIIA_RATINGS);
const IIIA_BASE_RATING_SET = new Set<string>(IIIA_BASE_RATINGS);

const IIIA_SINGLE_LEVEL_DESCRIPTIONS: Record<string, string> = {
  '0': '全程人工',
  '1': 'AI 只当参考',
  '2': 'AI 打下手',
  '3': 'AI 干重活，人把关',
  '4': 'AI 主导，人打下手',
  '5': '全程 AI',
};

export function isIiiaBaseRating(value: unknown): value is IiiaBaseRating {
  return typeof value === 'string' && IIIA_BASE_RATING_SET.has(value);
}

export function isIiiaRating(value: unknown): value is IiiaRating {
  return typeof value === 'string' && IIIA_RATING_SET.has(value);
}

/** 接受 IIIA4、4、IIIA-4、iiia4 等写法，统一为规范标签；非法档位返回 undefined。 */
export function normalizeIiiaRating(value: unknown): IiiaRating | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }

  const compact = value.trim().toUpperCase().replace(/\s+/g, '');
  const match = /^(?:IIIA[-_]?)?(\d{1,2})(\*)?$/.exec(compact);
  if (!match) {
    return undefined;
  }

  const candidate = `IIIA${match[1]}${match[2] ?? ''}`;
  return isIiiaRating(candidate) ? candidate : undefined;
}

export function getIiiaBaseRating(rating: IiiaRating): IiiaBaseRating {
  return (rating.endsWith('*') ? rating.slice(0, -1) : rating) as IiiaBaseRating;
}

/**
 * 标签的配色级别，与 IIIA 规范页一致：
 * - 一位档直接取该数字；
 * - 两位档取「主旨思路 / 实现过程」中较高的一维（max）；
 * - 星号只表示 AI 主题，不影响级别。
 */
export function getIiiaLevel(rating: IiiaRating): IiiaLevel {
  const digits = getIiiaBaseRating(rating).slice(4);
  return Math.max(...Array.from(digits, (digit) => Number(digit))) as IiiaLevel;
}

export function isIiiaAiTheme(rating: IiiaRating | undefined): boolean {
  return Boolean(rating?.endsWith('*'));
}

export function buildIiiaRating(
  base: IiiaBaseRating | '',
  aiTheme: boolean,
): IiiaRating | undefined {
  if (!base) {
    return undefined;
  }

  return (aiTheme ? `${base}*` : base) as IiiaRating;
}

export function describeIiiaRating(rating: IiiaRating): string {
  const base = getIiiaBaseRating(rating);
  const digits = base.slice(4);
  const description =
    digits.length === 1
      ? (IIIA_SINGLE_LEVEL_DESCRIPTIONS[digits] ?? '')
      : `主旨思路 ${digits[0]} · 实现过程 ${digits[1]}`;

  return rating.endsWith('*') ? `${description}；主题围绕 AI` : description;
}
