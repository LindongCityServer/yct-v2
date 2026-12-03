/**
 * 车次字头表：2026-11-25 普速车次改字头（T→N、K/无字头→V、Z 保留），
 * 2026-12 下旬动车组字头调整（新增 X 等）。
 *
 * 数据是包内快照（data/railway-prefixes.json），机器人 /字头 与网页 railway_prefix 共用；
 * 快照缺失或损坏时退回内置的最小字头表。
 */
import prefixSnapshot from '../data/railway-prefixes.json' with { type: 'json' };

const FALLBACK_ENTRIES = [
  { prefix: 'G', kind: '高速动车组', note: '高铁/城际高速，编号 1–9999' },
  { prefix: 'D', kind: '动车组', note: '时速 160–250 km/h 的动车组' },
  { prefix: 'C', kind: '城际动车组', note: '城际线路，京津/沪宁等' },
  { prefix: 'S', kind: '市域列车', note: '市域/市郊铁路' },
  { prefix: 'X', kind: '高速动车组（2026 新增）', note: '2026 年 12 月下旬起启用，更高速度等级' },
  { prefix: 'Z', kind: '直达特快', note: '普速，2026-11-25 后保留 Z 字头' },
  { prefix: 'N', kind: '特快', note: '2026-11-25 起替代原 T 字头' },
  { prefix: 'V', kind: '快速', note: '2026-11-25 起替代原 K 字头及无字头普速' },
  { prefix: 'Y', kind: '旅游列车', note: '普速旅游专列' },
  { prefix: 'B', kind: '货运班列', note: '货运，不办理客运' },
  { prefix: 'K', kind: '快速（旧字头）', note: '2026-11-25 前使用，现已并入 V' },
  { prefix: 'T', kind: '特快（旧字头）', note: '2026-11-25 前使用，现已并入 N' },
  { prefix: 'L', kind: '临时旅客列车', note: '节假日加开，历史常见' },
];

const FALLBACK_NOTES = [
  '2026-11-25 0 时起普速旅客列车启用新字头：原 T→N，原 K 及无字头数字→V，Z 保留；普速旅游 Y；货运班列 B。',
  '动车组车次暂时不变，计划 2026 年 12 月下旬变更（新增 X 等字头）。',
  '车次号规则以中国铁路 12306 公告为准。',
];

const fallbackPrefixBook = {
  prefixes: FALLBACK_ENTRIES.slice().sort((left, right) =>
    left.prefix.localeCompare(right.prefix, 'en'),
  ),
  notes: FALLBACK_NOTES.slice(),
};

let prefixStore = { book: null, fallback: false };

function textValue(value) {
  return typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim();
}

/** 归一化字头表：去重、按字头字母排序、补齐 notes。 */
export function normalizePrefixBook(payload) {
  const seen = new Set();
  const prefixes = [];
  for (const item of Array.isArray(payload?.prefixes) ? payload.prefixes : []) {
    const prefix = textValue(item?.prefix).toUpperCase();
    if (!prefix || seen.has(prefix)) {
      continue;
    }
    seen.add(prefix);
    prefixes.push({
      prefix,
      kind: textValue(item?.kind),
      note: textValue(item?.note),
    });
  }
  prefixes.sort((left, right) => left.prefix.localeCompare(right.prefix, 'en'));
  const notes = (Array.isArray(payload?.notes) ? payload.notes : []).map(textValue).filter(Boolean);
  return {
    prefixes,
    notes,
    version: textValue(payload?.version),
  };
}

/** 读取包内字头快照；缺失/损坏时退回内置表（进程内缓存，只告警一次）。 */
export function loadPrefixBook(logger) {
  if (prefixStore.book) {
    return prefixStore.book;
  }
  try {
    const book = normalizePrefixBook(prefixSnapshot);
    if (book.prefixes.length === 0) {
      throw new Error('字头表为空');
    }
    prefixStore = { book, fallback: false };
    return book;
  } catch (error) {
    prefixStore = { book: fallbackPrefixBook, fallback: true };
    logger?.warn?.('铁路字头表读取失败，使用内置兜底：', error?.message ?? error);
    return prefixStore.book;
  }
}

export function clearPrefixBookCache() {
  prefixStore = { book: null, fallback: false };
}

/** 原始快照（诊断用；正常运行请用 loadPrefixBook）。 */
export function readPrefixSnapshot() {
  return prefixSnapshot;
}

/** 车次号 → 字头条目：先整体字母（如 G1 → G），再前 2 位，再前 1 位。 */
export function findPrefixEntry(book, trainCode) {
  const letters = /^[A-Z]+/u.exec(textValue(trainCode).toUpperCase())?.[0] ?? '';
  if (!letters) {
    return null;
  }
  const prefixes = Array.isArray(book?.prefixes) ? book.prefixes : [];
  return (
    prefixes.find((item) => item.prefix === letters) ??
    prefixes.find((item) => item.prefix === letters.slice(0, 2)) ??
    prefixes.find((item) => item.prefix === letters.slice(0, 1)) ??
    null
  );
}
