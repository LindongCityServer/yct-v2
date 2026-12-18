/**
 * 语音播报文本预处理（浏览器 TTS 与大模型 TTS 共用）：
 *
 * 1. 把阿拉伯数字改写成对应语言的读法：中文/粤语用汉字数字（含时间、百分比、小数、
 *    量词前的“两”等），英文用英文数词；
 * 2. 把长句按句/分句切成较短的 TTS 请求片段：导航起播句、长回答或提醒不必等整段
 *    合成完才开口，首段可以更早开始播放。
 *
 * 这里只做纯文本处理，便于单测；请求调度与音频播放由 stage / client TTS 负责。
 */

export type NavigationSpeechNumberLanguage = 'zh' | 'yue' | 'en';

export interface NavigationSpeechChunkOptions {
  /** 语言：未显式提供 maxChars 时，中文/粤语默认 24 字，英文默认 64 字符。 */
  language?: NavigationSpeechNumberLanguage;
  /** 单个片段的目标最大字符数（可显式覆盖）。 */
  maxChars?: number;
}

const chineseDigits = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
const chineseSmallUnits = ['', '十', '百', '千'];
const chineseBigUnits = ['', '万', '亿', '万亿'];
const chineseMeasureWords =
  /^(?:个|分钟|小时|天|次|格|条|站|公里|千米|米|块|元|位|名|辆|班|层|口|侧|周|月|年|岁|秒|件|份|张|间|座|栋|楼|台|部|本|场|句|段)/u;

const englishOnes = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
];
const englishTens = [
  '',
  '',
  'twenty',
  'thirty',
  'forty',
  'fifty',
  'sixty',
  'seventy',
  'eighty',
  'ninety',
];
const englishScales = [
  { value: 1_000_000_000_000, word: 'trillion' },
  { value: 1_000_000_000, word: 'billion' },
  { value: 1_000_000, word: 'million' },
  { value: 1_000, word: 'thousand' },
];

/** 导航/提醒/回答里常见的阿拉伯数字 → 对应语言的读法。 */
export function verbalizeNavigationSpeechNumbers(
  text: string,
  language: NavigationSpeechNumberLanguage,
): string {
  if (!text || !/\d/.test(text)) {
    return text;
  }
  let output = text;

  // 1) 时间（22:05 / 8:00），先处理避免被拆成小时与分钟两个独立数字。
  output = output.replace(
    /(?<!\d)(\d{1,2}):(\d{2})(?!\d)/gu,
    (match, hourText: string, minuteText: string) => {
      const hour = Number(hourText);
      const minute = Number(minuteText);
      if (!Number.isFinite(hour) || !Number.isFinite(minute) || hour > 23 || minute > 59) {
        return match;
      }
      if (language === 'en') {
        const hourWords = englishInteger(hour);
        if (minute === 0) {
          return `${hourWords} o'clock`;
        }
        if (minute < 10) {
          return `${hourWords} oh ${englishInteger(minute)}`;
        }
        return `${hourWords} ${englishInteger(minute)}`;
      }
      const hourWord = hour === 2 ? '两' : chineseInteger(hour);
      if (minute === 0) {
        return `${hourWord}点整`;
      }
      return `${hourWord}点${minute < 10 ? '零' : ''}${chineseInteger(minute)}分`;
    },
  );

  // 2) 百分比（50%）。
  output = output.replace(
    /(?<!\d)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?%/gu,
    (_match, integerText: string, fractionText?: string) => {
      const integerWords = verbalizeIntegerToken(integerText, language);
      const fractionWords = fractionText ? verbalizeFractionDigits(fractionText, language) : '';
      if (language === 'en') {
        return fractionText
          ? `${integerWords} point ${fractionWords} percent`
          : `${integerWords} percent`;
      }
      return fractionText ? `百分之${integerWords}点${fractionWords}` : `百分之${integerWords}`;
    },
  );

  // 3) 字母紧邻数字（如 K881 路）：先留出空格，英文避免粘成 "Keight..."。
  output = output.replace(/([A-Za-z])(?=\d)/gu, '$1 ');

  // 4) 英文序数（1st / 2nd / 3rd / 4th / 21st…）：先整体转成英文序数词，
  //    否则继续走普通数字会得到 "two-nd"、"one-st"。
  if (language === 'en') {
    output = output.replace(
      /(?<![A-Za-z0-9])(\d{1,3}(?:,\d{3})+|\d+)(st|nd|rd|th)\b/giu,
      (match, token: string) => {
        const value = Number(token.replace(/,/gu, ''));
        if (!Number.isSafeInteger(value) || value < 0) return match;
        return englishOrdinal(value);
      },
    );
  }

  // 5) 普通数字（含千分位、小数、量词前的“两”）。
  output = output.replace(
    /(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?/gu,
    (
      match,
      integerText: string,
      fractionText: string | undefined,
      offset: number,
      whole: string,
    ) => {
      const integerWords = verbalizeIntegerToken(integerText, language);
      const fractionWords = fractionText ? verbalizeFractionDigits(fractionText, language) : '';
      if (language === 'en') {
        return fractionText ? `${integerWords} point ${fractionWords}` : integerWords;
      }
      const before = whole.slice(0, offset);
      const after = whole.slice(offset + match.length);
      // 序数（“第 2 个路口”“第 2 次”）必须读“二”；只有量词前的基数 2 才读“两”。
      const isOrdinal = /第\s*$/u.test(before);
      const useLiang =
        !isOrdinal &&
        !fractionText &&
        /^2$/u.test(integerText.replace(/,/gu, '')) &&
        !/^0\d/u.test(integerText) &&
        chineseMeasureWords.test(after.replace(/^\s+/u, ''));
      const integer = useLiang && integerWords === '二' ? '两' : integerWords;
      return fractionText ? `${integer}点${fractionWords}` : integer;
    },
  );

  // 6) 中文/粤语：去掉汉字与汉字/中文标点之间因模板留下的空格，让数字与量词连读自然。
  if (language !== 'en') {
    output = output
      .replace(/([\u3000-\u303f\u3400-\u9fff\uf900-\ufaff])\s+/gu, '$1')
      .replace(/\s+([\u3000-\u303f\u3400-\u9fff\uf900-\ufaff])/gu, '$1');
  }
  return output.replace(/\s+/gu, ' ').trim();
}

function verbalizeIntegerToken(token: string, language: 'zh' | 'yue' | 'en'): string {
  const normalized = token.replace(/,/gu, '');
  // 001 / 02 这类带前导零的编号逐位读，避免被当成 1 / 2。
  if (/^0\d+/u.test(normalized)) {
    return [...normalized]
      .map((digit) =>
        language === 'en'
          ? (englishOnes[Number(digit)] ?? digit)
          : (chineseDigits[Number(digit)] ?? digit),
      )
      .join(language === 'en' ? ' ' : '');
  }
  const value = Number(normalized);
  if (!Number.isSafeInteger(value) || value < 0) {
    return token;
  }
  return language === 'en' ? englishInteger(value) : chineseInteger(value);
}

function verbalizeFractionDigits(fractionText: string, language: 'zh' | 'yue' | 'en'): string {
  if (language === 'en') {
    return [...fractionText].map((digit) => englishOnes[Number(digit)] ?? digit).join(' ');
  }
  return [...fractionText].map((digit) => chineseDigits[Number(digit)] ?? digit).join('');
}

function chineseInteger(value: number): string {
  if (value === 0) {
    return '零';
  }
  if (value < 0 || !Number.isSafeInteger(value)) {
    return String(value);
  }
  const groups: number[] = [];
  let remaining = value;
  while (remaining > 0) {
    groups.push(remaining % 10_000);
    remaining = Math.floor(remaining / 10_000);
  }
  let result = '';
  let pendingZero = false;
  for (let index = groups.length - 1; index >= 0; index -= 1) {
    const group = groups[index]!;
    if (group === 0) {
      if (result) {
        pendingZero = true;
      }
      continue;
    }
    if (result && (pendingZero || group < 1_000)) {
      result += '零';
    }
    result += chineseFourDigitGroup(group) + (chineseBigUnits[index] ?? '');
    pendingZero = false;
  }
  return result.replace(/^一十/u, '十');
}

function chineseFourDigitGroup(group: number): string {
  const digits = String(group).padStart(4, '0');
  let result = '';
  let pendingZero = false;
  for (let index = 0; index < 4; index += 1) {
    const digit = Number(digits[index]);
    if (digit === 0) {
      if (result) {
        pendingZero = true;
      }
      continue;
    }
    if (pendingZero) {
      result += '零';
      pendingZero = false;
    }
    result += chineseDigits[digit]! + chineseSmallUnits[3 - index]!;
  }
  return result;
}

function englishInteger(value: number): string {
  if (value === 0) {
    return 'zero';
  }
  if (value < 0 || !Number.isSafeInteger(value)) {
    return String(value);
  }
  if (value < 20) {
    return englishOnes[value]!;
  }
  if (value < 100) {
    const tens = Math.floor(value / 10);
    const ones = value % 10;
    return ones === 0 ? englishTens[tens]! : `${englishTens[tens]}-${englishOnes[ones]!}`;
  }
  if (value < 1_000) {
    const hundreds = Math.floor(value / 100);
    const rest = value % 100;
    return rest === 0
      ? `${englishOnes[hundreds]} hundred`
      : `${englishOnes[hundreds]} hundred ${englishInteger(rest)}`;
  }
  for (const scale of englishScales) {
    if (value >= scale.value) {
      const count = Math.floor(value / scale.value);
      const rest = value % scale.value;
      const prefix = `${englishInteger(count)} ${scale.word}`;
      return rest === 0 ? prefix : `${prefix} ${englishInteger(rest)}`;
    }
  }
  return String(value);
}

const englishOrdinalWords: Readonly<Record<string, string>> = {
  zero: 'zeroth',
  one: 'first',
  two: 'second',
  three: 'third',
  four: 'fourth',
  five: 'fifth',
  six: 'sixth',
  seven: 'seventh',
  eight: 'eighth',
  nine: 'ninth',
  ten: 'tenth',
  eleven: 'eleventh',
  twelve: 'twelfth',
  thirteen: 'thirteenth',
  fourteen: 'fourteenth',
  fifteen: 'fifteenth',
  sixteen: 'sixteenth',
  seventeen: 'seventeenth',
  eighteen: 'eighteenth',
  nineteen: 'nineteenth',
  twenty: 'twentieth',
  thirty: 'thirtieth',
  forty: 'fortieth',
  fifty: 'fiftieth',
  sixty: 'sixtieth',
  seventy: 'seventieth',
  eighty: 'eightieth',
  ninety: 'ninetieth',
  hundred: 'hundredth',
  thousand: 'thousandth',
  million: 'millionth',
  billion: 'billionth',
  trillion: 'trillionth',
};

/**
 * 阿拉伯数字序数 → 英文序数词：2nd → second，21st → twenty-first。
 * 先取基数词，再只改最后一个词（复合词可能带连字符），保留前缀。
 */
function englishOrdinal(value: number): string {
  const cardinal = englishInteger(value);
  const match = /^(.*?)([a-z]+)$/i.exec(cardinal);
  if (!match) return cardinal;
  const prefix = match[1] ?? '';
  const last = (match[2] ?? '').toLowerCase();
  const ordinal =
    englishOrdinalWords[last] ?? (last.endsWith('y') ? `${last.slice(0, -1)}ieth` : `${last}th`);
  return `${prefix}${ordinal}`;
}

/**
 * 把语音文本切成较短的 TTS 片段：
 * - 优先按句号/问号/感叹号/分号断句；
 * - 单句超过 maxChars 时按逗号/顿号/冒号再切，并贪心合并小分句；
 * - 仍超长时按空格（英文）或定长（中文）兜底切分。
 * 保留原标点，只去掉片段首尾空白；不改变文字内容。
 */
export function splitNavigationSpeechChunks(
  text: string,
  options: NavigationSpeechChunkOptions = {},
): string[] {
  const normalized = text.replace(/\s+/gu, ' ').trim();
  if (!normalized) {
    return [];
  }
  const maxChars = Math.max(
    12,
    Math.floor(options.maxChars ?? (options.language === 'en' ? 64 : 24)),
  );
  const sentences = splitSpeechSentences(normalized);
  const chunks: string[] = [];
  for (const sentence of sentences) {
    const cleanSentence = sentence.trim();
    if (!cleanSentence) {
      continue;
    }
    if (cleanSentence.length <= maxChars) {
      chunks.push(cleanSentence);
      continue;
    }
    const clauses = splitSpeechClauses(cleanSentence);
    // 英文分句合并时必须补回空格（trim 会丢掉分句前的空格）；中文/粤语直接相连。
    const clauseSeparator = options.language === 'en' ? ' ' : '';
    let current = '';
    for (const clause of clauses) {
      const cleanClause = clause.trim();
      if (!cleanClause) {
        continue;
      }
      if (cleanClause.length > maxChars) {
        if (current) {
          chunks.push(current);
          current = '';
        }
        chunks.push(...hardSplitSpeechText(cleanClause, maxChars));
        continue;
      }
      if (!current) {
        current = cleanClause;
      } else if ((current + clauseSeparator + cleanClause).length <= maxChars) {
        current += clauseSeparator + cleanClause;
      } else {
        chunks.push(current);
        current = cleanClause;
      }
    }
    if (current) {
      chunks.push(current);
    }
  }
  return chunks;
}

function splitSpeechSentences(text: string): string[] {
  const result: string[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    let boundary =
      char === '。' ||
      char === '！' ||
      char === '？' ||
      char === '!' ||
      char === '?' ||
      char === '；' ||
      char === ';';
    if (!boundary && char === '.') {
      const next = text[index + 1] ?? '';
      const previous = text[index - 1] ?? '';
      const isDecimal = /\d/u.test(previous) && /\d/u.test(next);
      const isAbbreviation = /(?:^|\s)(?:mr|mrs|ms|dr|st|vs|etc|e\.g|i\.e)\.$/iu.test(
        text.slice(0, index + 1),
      );
      boundary = !isDecimal && !isAbbreviation && (next === '' || /\s/u.test(next));
    }
    if (!boundary) {
      continue;
    }
    // 把紧随其后的闭合引号/括号并入当前句。
    let end = index + 1;
    while (end < text.length && /["'”’)\]]/u.test(text[end]!)) {
      end += 1;
    }
    result.push(text.slice(start, end));
    start = end;
    index = end - 1;
  }
  if (start < text.length) {
    result.push(text.slice(start));
  }
  return result.filter((sentence) => sentence.trim().length > 0);
}

function splitSpeechClauses(sentence: string): string[] {
  const result: string[] = [];
  let start = 0;
  for (let index = 0; index < sentence.length; index += 1) {
    const char = sentence[index]!;
    const isCjkClause =
      char === '，' || char === '、' || char === '：' || char === '；' || char === ';';
    const isAsciiClause =
      (char === ',' || char === ':' || char === ';') &&
      (index + 1 >= sentence.length || /\s/u.test(sentence[index + 1]!));
    if (isCjkClause || isAsciiClause) {
      result.push(sentence.slice(start, index + 1));
      start = index + 1;
    }
  }
  if (start < sentence.length) {
    result.push(sentence.slice(start));
  }
  return result.filter((clause) => clause.trim().length > 0);
}

function hardSplitSpeechText(text: string, maxChars: number): string[] {
  const chunks: string[] = [];
  let remaining = text.trim();
  while (remaining.length > maxChars) {
    let cut = maxChars;
    const windowText = remaining.slice(0, maxChars + 1);
    const lastSpace = Math.max(
      windowText.lastIndexOf(' '),
      windowText.lastIndexOf('，'),
      windowText.lastIndexOf('、'),
    );
    if (lastSpace >= Math.floor(maxChars / 2)) {
      cut = lastSpace + 1;
    }
    const piece = remaining.slice(0, cut).trim();
    if (piece) {
      chunks.push(piece);
    }
    remaining = remaining.slice(cut).trim();
  }
  if (remaining) {
    chunks.push(remaining);
  }
  return chunks;
}
