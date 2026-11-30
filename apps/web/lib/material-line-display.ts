/**
 * 线路显示名拆分：把「101路区间」拆成编号 101 与后缀 区间。
 * 服务端解析与工作台套用共用同一份规则，避免两边拆法不一致。
 */
export function parseMaterialTransitLineDisplay(lineName: string): {
  number: string;
  suffix: string;
} {
  const normalizedName = lineName.trim();
  const numericPrefixMatch = normalizedName.match(/^([0-9０-９]+)(.+)$/u);
  if (numericPrefixMatch) {
    return { number: numericPrefixMatch[1], suffix: numericPrefixMatch[2] };
  }
  const roadSuffixMatch = normalizedName.match(/^(.*?)(路.*)$/u);
  if (roadSuffixMatch?.[1]?.trim() && roadSuffixMatch[2]) {
    return { number: roadSuffixMatch[1].trim(), suffix: roadSuffixMatch[2] };
  }
  return { number: normalizedName, suffix: '路' };
}

export function getMaterialTransitLineSuffix(lineName: string): string {
  return parseMaterialTransitLineDisplay(lineName).suffix;
}

/**
 * 线路概览牌一个槽位只呈现一个线路编号：自动套用车站信息时，同一编号的
 * 重复记录只保留第一条。
 *
 * 重复来源有两类，牌面上都只能看到一个编号，写两遍等于重复：
 * - 同一条线路的上下行记录被方向判定归到同一组（数据缺少分方向站牌引用时常见）；
 * - 区间 / 支线 / 夜班等不同线路的显示编号相同（`152路` 与 `152路区间` 都是「152」）。
 *
 * 调用方传入「取显示编号」的函数，服务端可用包含人工覆盖值的解析结果，
 * 工作台与机器人用 `parseMaterialTransitLineDisplay` 的名称拆分结果。
 */
export function dedupeMaterialTransitLineNumbers<TLine>(
  lines: readonly TLine[],
  getNumber: (line: TLine) => string,
): TLine[] {
  const seen = new Set<string>();
  const deduped: TLine[] = [];
  for (const line of lines) {
    const number = getNumber(line).trim();
    if (number) {
      if (seen.has(number)) {
        continue;
      }
      seen.add(number);
    }
    deduped.push(line);
  }
  return deduped;
}
