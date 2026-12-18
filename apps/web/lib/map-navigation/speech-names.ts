import { pinyin } from 'pinyin-pro';
import { verbalizeNavigationSpeechNumbers } from '../navigation-ask/speech-text';
import { expandEnglishAbbreviationsForSpeech } from './speech';

/**
 * 英文导航播报里的地名处理：
 *
 * 地图英文标签大多由「汉语拼音 + 英文类别后缀」生成（如 怒江街 → Nujiang St.）。
 * 英文播报只需要把其中「拼音部分」换回对应汉字（Nujiang → 怒江），
 * 英文后缀/翻译（St. → Street）保持英文，这样读出来是「怒江 Street」
 * 而不是整条路名都变成中文「怒江街」。只改语音文本，不改地图显示。
 */
export interface NavigationSpeechNameMarker {
  label?: string;
  categoryId?: string;
  localizedLabels?: Partial<Record<string, string>>;
}

export interface NavigationSpeechNameIndex {
  /** 去重后的可替换英文地名变体数量。 */
  aliasCount: number;
  replace(text: string): string;
}

const CJK_PATTERN = /[\u3400-\u9fff\uf900-\ufaff]/u;
const LATIN_WORD_PATTERN = /[A-Za-z]+/gu;

/**
 * 常见英文地名类别词/介词：它们是翻译而不是拼音，避免像 “Lane” 被误拆成
 * 拼音 la + ne，或 “Park” 被当成拼音。
 */
const ENGLISH_NON_PINYIN_WORDS = new Set([
  'a',
  'an',
  'and',
  'at',
  'ave',
  'avenue',
  'blvd',
  'boulevard',
  'bridge',
  'building',
  'bus',
  'center',
  'centre',
  'city',
  'college',
  'court',
  'crossing',
  'department',
  'district',
  'drive',
  'east',
  'exit',
  'expressway',
  'expwy',
  'floor',
  'forest',
  'garden',
  'gardens',
  'gate',
  'hall',
  'he',
  'highway',
  'hill',
  'hospital',
  'hotel',
  'in',
  'industrial',
  'inn',
  'international',
  'lane',
  'line',
  'ln',
  'lot',
  'main',
  'mall',
  'market',
  'me',
  'metro',
  'middle',
  'mount',
  'mountain',
  'new',
  'no',
  'north',
  'number',
  'of',
  'old',
  'on',
  'one',
  'park',
  'parking',
  'passenger',
  'place',
  'plaza',
  'port',
  'public',
  'rd',
  'residential',
  'river',
  'road',
  'room',
  'route',
  'school',
  'service',
  'square',
  'station',
  'st',
  'street',
  'supermarket',
  'south',
  'the',
  'to',
  'tower',
  'tunnel',
  'university',
  'upper',
  'lower',
  'village',
  'way',
  'we',
  'west',
  'zone',
]);

function normalizeSpeechName(value: string): string {
  return value.replace(/\s+/gu, ' ').trim().toLowerCase();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

/** 取源标签里的汉字；英文/数字只作为原样保留的部分，不参与拼音对齐。 */
function extractChineseCharacters(source: string): string[] {
  return [...source].filter((character) => CJK_PATTERN.test(character));
}

/** 与翻译生成器一致：按整段取拼音；若对齐失败则逐字回退。 */
function extractPinyinSyllables(source: string, characters: string[]): string[] {
  const aligned = pinyin(source, { toneType: 'none', type: 'array', nonZh: 'consecutive' }).filter(
    (item) => /^[a-z]+$/u.test(item),
  );
  if (aligned.length === characters.length) {
    return aligned;
  }
  return characters.map((character) =>
    pinyin(character, { toneType: 'none' }).replace(/[^a-z]/gu, ''),
  );
}

/**
 * 把一个英文单词/连写拼音对齐到源中文的连续子串。
 * 从 cursor 之后查找，允许跳过已被英文后缀翻译掉的汉字（如 北站路金阳大街 中 路 → Rd.）。
 */
function findPinyinSpan(
  syllables: readonly string[],
  cursor: number,
  token: string,
): { start: number; end: number } | null {
  for (let start = cursor; start < syllables.length; start += 1) {
    let joined = '';
    for (let end = start; end < syllables.length; end += 1) {
      joined += syllables[end]!;
      if (joined === token) {
        return { start, end: end + 1 };
      }
      if (!token.startsWith(joined)) {
        break;
      }
    }
  }
  return null;
}

/** 建立「英文拼音词 → 中文原字」映射，例如 Nujiang → 怒江、Bainiao → 百鸟。 */
function buildPinyinMappings(
  source: string,
  english: string,
): Array<{ token: string; chinese: string }> {
  const characters = extractChineseCharacters(source);
  if (characters.length === 0) return [];
  const syllables = extractPinyinSyllables(source, characters);
  const mappings: Array<{ token: string; chinese: string }> = [];
  let cursor = 0;
  for (const match of english.matchAll(LATIN_WORD_PATTERN)) {
    const token = match[0];
    const normalized = token.toLowerCase();
    if (normalized.length < 2 || ENGLISH_NON_PINYIN_WORDS.has(normalized)) {
      continue;
    }
    const span = findPinyinSpan(syllables, cursor, normalized);
    if (!span) continue;
    mappings.push({
      token,
      chinese: characters.slice(span.start, span.end).join(''),
    });
    cursor = span.end;
  }
  return mappings;
}

/** 在整条英文地名内替换拼音词，保留英文后缀、方向词和翻译。 */
function replacePinyinTokens(
  text: string,
  mappings: readonly { token: string; chinese: string }[],
): string {
  let result = text;
  const ordered = [...mappings].sort((left, right) => right.token.length - left.token.length);
  for (const { token, chinese } of ordered) {
    // 允许数字紧邻（3hao → 3号），但不允许单词内部半截匹配（Donghai 不能只换 Dong）。
    const pattern = new RegExp(`(?<![A-Za-z])${escapeRegExp(token)}(?![A-Za-z])`, 'giu');
    result = result.replace(pattern, chinese);
  }
  return result;
}

/**
 * 由地图 marker 构建替换索引。
 * - 只收录「拼音部分」可替换的英文标签；纯英文翻译（如 Building 10、Park）保持不变；
 * - 同时收录原标签、缩写展开后、数字口语化后的变体，以匹配播报前的规范化文本；
 * - 去掉标签末尾句号，避免替换时吞掉句子停顿；
 * - 同一英文别名对应不同中文改写时放弃替换，宁可不换也不张冠李戴；
 * - 不处理 player 标记。
 */
export function buildNavigationSpeechNameIndex(
  markers: readonly NavigationSpeechNameMarker[],
): NavigationSpeechNameIndex {
  const aliases = new Map<string, string | null>();

  const addAlias = (rawAlias: string, transformed: string) => {
    const normalized = normalizeSpeechName(rawAlias).replace(/\.$/u, '').trimEnd();
    if (!normalized || !/[A-Za-z]{2,}/u.test(normalized)) {
      return;
    }
    const value = transformed.trim().replace(/\.$/u, '').trimEnd();
    const existing = aliases.get(normalized);
    if (existing === undefined) {
      aliases.set(normalized, value);
    } else if (existing !== value) {
      aliases.set(normalized, null);
    }
  };

  for (const marker of markers) {
    if (marker.categoryId === 'player') {
      continue;
    }
    const source = marker.label?.trim();
    const english = marker.localizedLabels?.en?.trim();
    if (!source || !english || source === english || !CJK_PATTERN.test(source)) {
      continue;
    }
    const mappings = buildPinyinMappings(source, english);
    if (mappings.length === 0) {
      continue;
    }
    const expanded = expandEnglishAbbreviationsForSpeech(english);
    const variants = new Set([
      english,
      expanded,
      verbalizeNavigationSpeechNumbers(english, 'en'),
      verbalizeNavigationSpeechNumbers(expanded, 'en'),
    ]);
    for (const variant of variants) {
      const transformed = replacePinyinTokens(variant, mappings);
      if (transformed === variant) continue;
      addAlias(variant, transformed);
    }
  }

  const patterns = [...aliases.entries()]
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
    .map(([alias]) => alias)
    .sort((left, right) => right.length - left.length);

  const lookup = new Map(aliases);
  let pattern: RegExp | null = null;
  if (patterns.length > 0) {
    const alternatives = patterns.map((alias) => alias.split(' ').map(escapeRegExp).join('\\s+'));
    pattern = new RegExp(`(?<![A-Za-z0-9])(?:${alternatives.join('|')})(?![A-Za-z0-9])`, 'giu');
  }

  return {
    aliasCount: patterns.length,
    replace(text: string): string {
      if (!text || !pattern) {
        return text;
      }
      return text.replace(pattern, (match) => {
        const transformed = lookup.get(normalizeSpeechName(match));
        return typeof transformed === 'string' ? transformed : match;
      });
    },
  };
}
