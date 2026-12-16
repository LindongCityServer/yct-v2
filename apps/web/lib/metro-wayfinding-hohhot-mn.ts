/**
 * 呼和浩特本地样式的**蒙文行词表**（中文 → 传统蒙古文）。
 *
 * ## 这个文件是干什么的
 *
 * 导视牌蒙文行（`kind: 'mn'`）的文案由两段来源拼成：
 * 1. **专名**（本站站名、线路终点站名）——来自 OpenMap `data_stations.js` 的 `mn` 字段，
 *    是权威数据，走 `names` 参数传进来；
 * 2. **固定标识语**（出口 / 卫生间 / 换乘 / 号线 …）——OpenMap 里没有，只能查本文件的词表。
 *
 * ## ⚠️ 词表状态：初稿，待母语者校订
 *
 * 下面每一条蒙文都是按常见译法起草的**初稿**，没有经过母语使用者校订。
 * 真实标识上写错蒙文比不写更糟，所以：
 * - 词表集中在**这一个文件**里，改一行就全局生效（工作台模板库、QQ 机器人出图同源）；
 * - 查不到译法的文本**不插蒙文行**（宁可留白，也不给假蒙文）；
 * - 修改时请保持「一个中文词条 = 一段蒙文」的粒度，不要在下游写死文案。
 *
 * 专名不加任何格助词：蒙文行按「一个词一列」竖排，加助词会把语音/语法细节暴露在
 * 每一列里，反而更容易出错；等母语者给出统一的连接规则再补。
 */

/** 汉语标识语 → 传统蒙古文（胡都木文）。键一律去掉空白。 */
export const METRO_WAYFINDING_HOHHOT_MN_GLOSSARY: Readonly<Record<string, string>> = {
  出口: 'ᠭᠠᠷᠠᠬᠤ',
  入口: 'ᠣᠷᠣᠬᠤ',
  地铁: 'ᠮᠡᠲᠷᠣ',
  站: 'ᠥᠷᠲᠡᠭᠡ',
  号线: 'ᠱᠤᠭᠤᠮ',
  方向: 'ᠵᠦᠭ',
  开往: 'ᠵᠦᠭ',
  终点: 'ᠲᠥᠭᠰᠭᠡᠯ',
  换乘: 'ᠬᠠᠷᠢᠯᠴᠠᠨ ᠰᠠᠭᠤᠬᠤ',
  乘车: 'ᠲᠡᠷᠭᠡᠨ ᠳᠦ ᠰᠠᠭᠤᠬᠤ',
  上车: 'ᠲᠡᠷᠭᠡᠨ ᠳᠦ ᠭᠠᠷᠬᠤ',
  下楼: 'ᠳᠣᠷᠣᠭᠰᠢ ᠪᠤᠤᠬᠤ',
  上楼: 'ᠳᠡᠭᠡᠭᠰᠢ ᠭᠠᠷᠬᠤ',
  由此下楼: 'ᠡᠨᠳᠡᠡᠴᠡ ᠳᠣᠷᠣᠭᠰᠢ ᠪᠤᠤᠬᠤ',
  电梯: 'ᠯᠢᠹᠲ',
  无障碍电梯: 'ᠰᠠᠲᠤᠭᠠᠯ ᠦᠭᠡᠢ ᠯᠢᠹᠲ',
  自动售票: 'ᠡᠥᠷᠡᠭᠡ ᠲᠠᠰᠠᠯᠭᠠ ᠶᠢᠨ ᠭᠠᠵᠠᠷ',
  售票处: 'ᠲᠠᠰᠠᠯᠭᠠ ᠶᠢᠨ ᠭᠠᠵᠠᠷ',
  候车室: 'ᠬᠦᠯᠢᠶᠡᠭᠡᠨ ᠦ ᠭᠠᠵᠠᠷ',
  空调候车室: 'ᠠᠭᠠᠷ ᠤᠨ ᠬᠥᠷᠥᠭᠡᠲᠦ ᠬᠦᠯᠢᠶᠡᠭᠡᠨ ᠦ ᠭᠠᠵᠠᠷ',
  卫生间: 'ᠪᠡᠶᠡ ᠵᠠᠰᠠᠬᠤ ᠭᠠᠵᠠᠷ',
  电梯与卫生间: 'ᠯᠢᠹᠲ ᠪᠣᠯᠤᠨ ᠪᠡᠶᠡ ᠵᠠᠰᠠᠬᠤ ᠭᠠᠵᠠᠷ',
};

/**
 * 需要母语者校订的词条清单（供校验脚本 / 交接文档引用，不含逻辑）。
 * 与 {@link METRO_WAYFINDING_HOHHOT_MN_GLOSSARY} 的键保持一致。
 */
export const METRO_WAYFINDING_HOHHOT_MN_GLOSSARY_TERMS: readonly string[] = Object.keys(
  METRO_WAYFINDING_HOHHOT_MN_GLOSSARY,
);

/** 专名表条目：中文写法 → 蒙文写法。 */
export interface MetroWayfindingMnName {
  chinese: string;
  mn: string;
}

/** 蒙文行的翻译上下文：专名表（本站 + 终点站）。 */
export type MetroWayfindingMnNameTable = ReadonlyMap<string, string>;

const MN_LINE_PATTERN = /^([0-9]{1,2})\s*号线$/u;

/**
 * 线路名称的蒙文 = **序数词词尾 + 线路正字**，与 CGo hohhot 线路徽标同口径。
 *
 * 参考 `cgo-shenyang/city/hohhot/data_lines.js`：
 * - `M1.mn = "ᠳ᠋ᠦᠭᠡᠷ ᠱᠤᠭᠤᠮ"`（1号线，-дүгээр шугам）
 * - `M2.mn = "ᠳ᠋ᠤᠭᠠᠷ ᠱᠤᠭᠤᠮ"`（2号线，-дугаар шугам）
 *
 * 那两个值里**没有数字**：徽标上的「1 / 2」是单独画的大字，蒙文只承担词尾与中心词，
 * 所以这里也只补词尾 + ᠱᠤᠭᠤᠮ，数字仍由相邻的线路编号大文本负责。
 * 词尾按元音和谐选形：前元音 -дүгээр（1 / 4 / 9），后元音 -дугаар（2 / 3 / 5–8 / 10）。
 */
const MN_LINE_WORD = 'ᠱᠤᠭᠤᠮ';
const MN_LINE_ORDINAL_SUFFIX: Readonly<Record<string, string>> = {
  '1': 'ᠳ᠋ᠦᠭᠡᠷ',
  '2': 'ᠳ᠋ᠤᠭᠠᠷ',
  '3': 'ᠳᠤᠭᠠᠷ',
  '4': 'ᠳᠦᠭᠡᠷ',
  '5': 'ᠳᠤᠭᠠᠷ',
  '6': 'ᠳᠤᠭᠠᠷ',
  '7': 'ᠳᠤᠭᠠᠷ',
  '8': 'ᠳᠤᠭᠠᠷ',
  '9': 'ᠳᠦᠭᠡᠷ',
  '10': 'ᠳᠤᠭᠠᠷ',
};

/** 线路编号 → 蒙文「N 号线」。已知序数词尾时给「词尾 + 线路」，否则只给线路正字。 */
export function resolveMetroWayfindingHohhotMnLineText(lineNumber: string): string {
  const number = lineNumber.trim().replace(/^0+(?=\d)/u, '');
  const suffix = MN_LINE_ORDINAL_SUFFIX[number];
  return suffix ? `${suffix} ${MN_LINE_WORD}` : MN_LINE_WORD;
}
const MN_TOWARDS_PATTERN = /^开往\s*(.+)$/u;
const MN_TERMINUS_PATTERN = /^终点\s*(.+)$/u;
const MN_TRANSFER_PATTERN = /^换乘\s*(.+)$/u;
const MN_STATION_SUFFIX_PATTERN = /^(.+?)站$/u;
const MN_DIRECTION_PATTERN = /^(.+?)方向$/u;

function normalizeGlossarySource(value: string): string {
  return value.replace(/[\s\u3000]+/gu, '');
}

/** 专名查表：中文原样、去掉末尾「站」、加「站」三种写法都试一次。 */
function resolveMnName(value: string, names: MetroWayfindingMnNameTable): string {
  const text = value.trim();
  if (!text) return '';
  const candidates = [text, text.replace(/站$/u, ''), `${text.replace(/站$/u, '')}站`];
  for (const candidate of candidates) {
    const hit = names.get(candidate) ?? names.get(normalizeGlossarySource(candidate));
    if (hit) return hit;
  }
  return '';
}

/**
 * 把一段中文标识语翻成蒙文；翻不出来时返回空串（调用方据此**不插**蒙文行）。
 *
 * 匹配顺序：整串词表 → 「N 号线」→「开往 X / 终点 X / 换乘 X」→「X 站」→ 专名。
 * 输出的词之间用半角空格分隔，渲染层按空格分列（一个词一列）。
 */
export function resolveMetroWayfindingHohhotMnText(
  value: string,
  names: MetroWayfindingMnNameTable = new Map(),
): string {
  const source = value.replace(/[\s\u3000]+/gu, ' ').trim();
  if (!source) return '';
  const compact = normalizeGlossarySource(source);
  const glossary = METRO_WAYFINDING_HOHHOT_MN_GLOSSARY;
  if (glossary[compact]) return glossary[compact];

  const lineMatch = MN_LINE_PATTERN.exec(compact);
  if (lineMatch) {
    return resolveMetroWayfindingHohhotMnLineText(lineMatch[1]!);
  }
  const towardsMatch = MN_TOWARDS_PATTERN.exec(source);
  if (towardsMatch) {
    const name = resolveMnName(towardsMatch[1]!, names);
    if (name) return `${name} ${glossary['开往']}`;
  }
  const terminusMatch = MN_TERMINUS_PATTERN.exec(source);
  if (terminusMatch) {
    const name = resolveMnName(terminusMatch[1]!, names);
    if (name) return `${name} ${glossary['终点']}`;
  }
  const transferMatch = MN_TRANSFER_PATTERN.exec(source);
  if (transferMatch) {
    const inner = resolveMetroWayfindingHohhotMnText(transferMatch[1]!, names);
    if (inner) return `${glossary['换乘']} ${inner}`;
  }
  // 实拍口径：牌面写「XXX 方向」而不是「开往 XXX」，蒙文是「专名 + ᠵᠦᠭ」。
  const directionMatch = MN_DIRECTION_PATTERN.exec(source);
  if (directionMatch) {
    const inner = resolveMetroWayfindingHohhotMnText(directionMatch[1]!, names);
    if (inner) return `${inner} ${glossary['方向']}`;
  }
  const stationMatch = MN_STATION_SUFFIX_PATTERN.exec(source);
  if (stationMatch) {
    const name = resolveMnName(stationMatch[1]!, names);
    if (name) return name;
  }
  return resolveMnName(source, names);
}
