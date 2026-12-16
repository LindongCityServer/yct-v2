/**
 * 实体数据口径校验：
 * 站点 POI 的描述文本是生成时的快照，结构化站点实体才是线路集合的权威来源。
 * 这里把两者对齐，冲突时以结构化实体为准，并给出告警。
 */

export interface StationLineSource {
  stationName: string;
  lineName?: string;
  transfers?: Array<{ line: string }>;
}

/** 从“6 号线和 10 号线换乘”这类描述里解析线路号集合。 */
export function parseDeclaredLineNumbers(text: string | undefined): string[] {
  if (!text) {
    return [];
  }
  return [
    ...new Set(
      [...text.matchAll(/(\d+)\s*号线/gu)].map((match) => match[1]).filter(Boolean) as string[],
    ),
  ].sort((left, right) => Number(left) - Number(right));
}

/** 结构化站点资料的线路集合：本站线路 + 换乘线路。 */
export function collectStationLineNames(station: StationLineSource): string[] {
  const names = [station.lineName, ...(station.transfers ?? []).map((transfer) => transfer.line)];
  return [
    ...new Set(
      names.filter((name): name is string => Boolean(name?.trim())).map((name) => name.trim()),
    ),
  ];
}

export interface StationConsistencyResult {
  structuredLines: string[];
  declaredLines: string[];
  conflict: boolean;
}

/** 比较 POI 描述里的线路集合与结构化站点实体。 */
export function checkStationDescriptionConsistency(input: {
  description?: string;
  stations: StationLineSource[];
}): StationConsistencyResult {
  const structuredLines = [
    ...new Set(input.stations.flatMap((station) => collectStationLineNames(station))),
  ];
  const declaredLines = parseDeclaredLineNumbers(input.description);
  const structuredNumbers = new Set(
    structuredLines.flatMap((line) => parseDeclaredLineNumbers(line)),
  );
  const conflict =
    declaredLines.length > 0 &&
    structuredNumbers.size > 0 &&
    (declaredLines.length !== structuredNumbers.size ||
      declaredLines.some((line) => !structuredNumbers.has(line)));
  return { structuredLines, declaredLines, conflict };
}

/** 站点名 → 结构化线路集合索引，供检索层复用。 */
export function buildStationLineIndex(stations: StationLineSource[]): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const station of stations) {
    const name = station.stationName?.trim();
    if (!name) {
      continue;
    }
    const lines = index.get(name) ?? [];
    for (const line of collectStationLineNames(station)) {
      if (!lines.includes(line)) {
        lines.push(line);
      }
    }
    index.set(name, lines);
  }
  return index;
}

/**
 * 生成一致的站点摘要：冲突时丢弃快照描述里的线路断言，
 * 改用结构化站点实体，避免回答同时出现“6 号线”和“3 号线”。
 */
export function reconcileStationSnippet(input: {
  description?: string;
  stations: StationLineSource[];
}): string | undefined {
  const result = checkStationDescriptionConsistency(input);
  return reconcileDescriptionWithLines({
    description: input.description,
    structuredLines: result.structuredLines,
  });
}

/** 已有结构化线路集合时直接对齐描述文本。 */
export function reconcileDescriptionWithLines(input: {
  description?: string;
  structuredLines: string[];
}): string | undefined {
  const declaredLines = parseDeclaredLineNumbers(input.description);
  const structuredNumbers = new Set(
    input.structuredLines.flatMap((line) => parseDeclaredLineNumbers(line)),
  );
  const conflict =
    declaredLines.length > 0 &&
    structuredNumbers.size > 0 &&
    (declaredLines.length !== structuredNumbers.size ||
      declaredLines.some((line) => !structuredNumbers.has(line)));
  if (!conflict) {
    return input.description;
  }
  return `站点资料：${input.structuredLines.join('、')}（以结构化站点实体为准）`;
}
