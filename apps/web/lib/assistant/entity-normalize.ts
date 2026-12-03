import { pinyin } from 'pinyin-pro';

const pinyinCache = new Map<string, string>();
const maximumFuzzyNameLength = 12;

/** 线路名先归一化中文数字与空白；其他实体只做安全的大小写/标点归一化。 */
export function normalizeEntityText(value: string): string {
  return normalizeLineNumbers(
    value
      .toLocaleLowerCase()
      .replace(/[\s\u3000]+/g, '')
      .replace(/[·•・'’"“”‘’()（）[\]【】_-]/g, ''),
  );
}

export function normalizeLineName(value: string): string {
  return normalizeEntityText(value).replace(/(?:公共交通|公交|地铁|轨道交通)/gu, '');
}

/** 繁体不做逐字猜测，繁简同形异读由 pinyin-pro 的无调拼音桥接。 */
export function toEntityPinyinKey(value: string): string {
  const normalized = normalizeEntityText(value);
  const cached = pinyinCache.get(normalized);
  if (cached !== undefined) {
    return cached;
  }
  const key = pinyin(normalized, { toneType: 'none', type: 'array' })
    .join('')
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]/g, '');
  if (pinyinCache.size > 3000) {
    pinyinCache.clear();
  }
  pinyinCache.set(normalized, key);
  return key;
}

/**
 * 从自然语言问句里识别被点名的线路/站点/POI。
 * 返回实体的标准名称，供现有 rankSearchMatches 作为额外候选词。
 * 拼音整名命中；3 字以上短名称允许一个编辑距离，2 字名称不做纠错以免误召回。
 */
export function findEntityNamesInQuery(query: string, candidateNames: Iterable<string>): string[] {
  return matchEntityNames(
    query,
    [...candidateNames].map((name) => ({ name })),
  ).map((match) => match.name);
}

/** 与 findEntityNamesInQuery 相同，但复用调用方已算好的候选归一化结果。 */
export function matchEntityNames<T extends { name: string }>(
  query: string,
  candidates: T[],
): Array<T & { score: number; normalizedName: string }> {
  const normalizedQuery = normalizeEntityText(query);
  const pinyinQuery = toEntityPinyinKey(query);
  const found = new Map<string, { candidate: T; score: number; normalizedName: string }>();
  const directNames: string[] = [];

  for (const candidate of candidates) {
    const name = candidate.name?.trim();
    if (!name || name.length < 2 || name.length > 40) {
      continue;
    }
    const normalizedName = normalizeEntityText(name);
    if (normalizedName.length < 2) {
      continue;
    }

    let score = 0;
    if (hasEntityOccurrence(normalizedQuery, normalizedName)) {
      score = 300 + normalizedName.length;
    } else {
      const pinyinName = toEntityPinyinKey(name);
      if (pinyinName.length >= 4 && pinyinQuery.includes(pinyinName)) {
        score = 240 + pinyinName.length;
      } else if (
        normalizedName.length >= 3 &&
        normalizedName.length <= maximumFuzzyNameLength &&
        normalizedQuery.length <= 120 &&
        containsNearName(normalizedQuery, normalizedName)
      ) {
        score = 160 + normalizedName.length;
      }
    }

    if (score >= 300) {
      directNames.push(name);
    }
    if (score >= 240 && score < 300 && normalizedName.length <= 2) {
      // 两字中文名的全拼只有 4 个字母，容易从普通英文/拼音句子里误命中。
      continue;
    }
    if (score > 0) {
      const previous = found.get(name);
      if (!previous || score > previous.score) {
        found.set(name, { candidate, score, normalizedName });
      }
    }
  }

  // 原句已经明确写出更长的实体时，编辑距离兜底不得再把一字之差的近名实体一起召回。
  if (directNames.length > 0) {
    const longestDirect = Math.max(...directNames.map((name) => name.length));
    for (const [name, entry] of found) {
      if (entry.score < 300 && name.length <= longestDirect) {
        found.delete(name);
      }
    }
  }

  return [...found.values()]
    .sort(
      (left, right) =>
        right.score - left.score || right.candidate.name.length - left.candidate.name.length,
    )
    .map((entry) => ({
      ...entry.candidate,
      score: entry.score,
      normalizedName: entry.normalizedName,
    }));
}

/** 数字线路必须完整出现，避免“170路”同时包含“70路”而把支线/短线一起抬高。 */
function hasEntityOccurrence(query: string, name: string): boolean {
  let start = query.indexOf(name);
  while (start >= 0) {
    const lineNumber = /^[a-z]?\d+(?:路|号线)$/u.test(name);
    const previous = query[start - 1];
    if (!lineNumber || !previous || !/[a-z0-9]/iu.test(previous)) {
      return true;
    }
    start = query.indexOf(name, start + 1);
  }
  return false;
}

function containsNearName(query: string, name: string): boolean {
  if (query.length < name.length - 1) {
    return false;
  }
  // 中文问句通常没有空格；按名称长度及其 ±1 窗口滑动，避免对整句做通用模糊匹配。
  for (const length of [name.length, name.length - 1, name.length + 1]) {
    if (length < 2 || length > query.length) {
      continue;
    }
    for (let start = 0; start + length <= query.length; start += 1) {
      if (isWithinOneEdit(query.slice(start, start + length), name)) {
        return true;
      }
    }
  }
  return false;
}

function isWithinOneEdit(left: string, right: string): boolean {
  const lengthDifference = Math.abs(left.length - right.length);
  if (lengthDifference > 1) {
    return false;
  }
  let leftIndex = 0;
  let rightIndex = 0;
  let edits = 0;
  while (leftIndex < left.length && rightIndex < right.length) {
    if (left[leftIndex] === right[rightIndex]) {
      leftIndex += 1;
      rightIndex += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) {
      return false;
    }
    if (left.length > right.length) {
      leftIndex += 1;
    } else if (right.length > left.length) {
      rightIndex += 1;
    } else {
      leftIndex += 1;
      rightIndex += 1;
    }
  }
  edits += left.length - leftIndex + right.length - rightIndex;
  return edits <= 1;
}

const chineseDigits: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

/** “一号线/十二路/二十一路”统一为阿拉伯数字，仅处理线路编号片段。 */
function normalizeLineNumbers(value: string): string {
  return value.replace(/([零〇一二两三四五六七八九十百]+)(号线|路)/gu, (_, digits, suffix) => {
    const parsed = parseChineseNumber(digits);
    return parsed === undefined ? `${digits}${suffix}` : `${parsed}${suffix}`;
  });
}

function parseChineseNumber(value: string): number | undefined {
  if (!value) {
    return undefined;
  }
  if (/^[零〇一二两三四五六七八九]$/u.test(value)) {
    return chineseDigits[value];
  }
  if (value.includes('百')) {
    const [hundredsText, rest = ''] = value.split('百');
    const hundreds = hundredsText ? chineseDigits[hundredsText] : 1;
    const remainder = rest ? (parseChineseNumber(rest) ?? 0) : 0;
    return hundreds === undefined ? undefined : hundreds * 100 + remainder;
  }
  if (value.includes('十')) {
    const [tensText, onesText = ''] = value.split('十');
    const tens = tensText ? chineseDigits[tensText] : 1;
    const ones = onesText ? chineseDigits[onesText] : 0;
    return tens === undefined ? undefined : tens * 10 + ones;
  }
  let result = 0;
  for (const char of value) {
    const digit = chineseDigits[char];
    if (digit === undefined) {
      return undefined;
    }
    result = result * 10 + digit;
  }
  return result;
}
