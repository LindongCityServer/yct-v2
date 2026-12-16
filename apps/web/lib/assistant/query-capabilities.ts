import type { LocaleCode } from '@yct/contracts';

/**
 * 多跳/否定/组合查询的结构化能力。
 *
 * 路线工具只支持点对点；集合补集和途经点没有对应工具时必须明确“能力未接入”，
 * 不能把问题直接丢给模型自由发挥，更不能编造一条不存在的线路。
 */

export interface WaypointQuery {
  origin?: string;
  transfer?: string;
  destination?: string;
  /** 问句里明确出现了“先…再…/停留/中途”等多段结构。 */
  segments: number;
}

/** 识别“先到 B 再去 C”“在 B 停留后去 C”“A 坐 317 到 B 再换地铁去 C”。 */
export function detectWaypointQuery(query: string): WaypointQuery | undefined {
  if (!/先去|再到|然后再|再换|然后换|中途|停留|之后去|接着去/u.test(query)) {
    return undefined;
  }
  const origin = /从\s*([^，。！？?、；;]{2,16}?)\s*(?:坐|乘|搭|出发)/u.exec(query)?.[1]?.trim();
  const destinations = [
    ...query.matchAll(
      /(?:到|去|前往)\s*([^，。！？?、；;]{2,16}?)(?=\s*(?:[，。！？?、；;]|再|然后|之后|接着|停留|$))/gu,
    ),
  ]
    .map((match) => match[1]?.trim())
    .filter((name): name is string => Boolean(name));
  return {
    origin,
    transfer: destinations[0],
    destination: destinations.at(-1),
    segments: Math.max(2, destinations.length),
  };
}

/** 多段行程的统一话术骨架：能分段就给分段指引，不伪造直达方案。 */
export function buildWaypointGuidance(query: WaypointQuery): string {
  const legs: string[] = [];
  if (query.origin && query.transfer) {
    legs.push(`${query.origin}→${query.transfer}`);
  }
  if (query.transfer && query.destination) {
    legs.push(`${query.transfer}→${query.destination}`);
  }
  return [
    '途经点/多段换乘暂不支持一次性规划。',
    legs.length > 0
      ? `请分段规划：${legs.join('、')}，每段可用地图路线规划查看方案。`
      : '请在地图上分段设置起点和终点，逐段查看方案。',
    '不要编造一条不存在的直达线路或换乘方案。',
  ].join('');
}

export interface ExclusionQuery {
  stationName: string;
  mode: 'bus' | 'metro' | 'all';
}

/** 识别“哪些公交线路不经过临东站”这类集合补集问法。 */
export function detectExclusionQuery(query: string): ExclusionQuery | undefined {
  const match =
    /(?:哪些|哪条|哪几条|有没有)?\s*(公交|巴士|地铁|轨道|线路|车)\s*(?:线路)?\s*(?:不经过|不途经|不过|不停)\s*([^，。！？?\s]{2,12})/u.exec(
      query,
    );
  if (!match?.[2]) {
    return undefined;
  }
  return {
    stationName: match[2].trim(),
    mode: /地铁|轨道/u.test(match[1] ?? '')
      ? 'metro'
      : match[1] === '公交' || match[1] === '巴士'
        ? 'bus'
        : 'all',
  };
}

export interface ExclusionLineSource {
  name: string;
  mode?: string;
  stationNames: string[];
}

/**
 * 按站点包含关系做集合补集。数据只覆盖已收录线路，
 * 返回结果时要说明“仅限已收录线路”，不能暗示这是全网穷举。
 */
export function findLinesExcludingStation(
  lines: ExclusionLineSource[],
  query: ExclusionQuery,
): ExclusionLineSource[] {
  return lines
    .filter((line) => {
      if (query.mode === 'bus' && line.mode !== 'bus') {
        return false;
      }
      if (query.mode === 'metro' && line.mode !== 'metro') {
        return false;
      }
      return !line.stationNames.includes(query.stationName);
    })
    .sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'));
}

export function buildExclusionSnippet(
  lines: ExclusionLineSource[],
  query: ExclusionQuery,
  locale: LocaleCode,
): string {
  if (lines.length === 0) {
    return locale === 'en'
      ? `No line in the recorded network avoids ${query.stationName}; this only covers recorded lines and is not an exhaustive network claim.`
      : `已收录线路中暂时没有不经过「${query.stationName}」的线路；结果只覆盖已收录线路，不能据此断言全网不存在。`;
  }
  const names = lines.slice(0, 30).map((line) => line.name);
  return `${
    locale === 'en' ? 'Recorded lines that avoid the station' : '已收录线路中不经过该站的线路'
  }（${lines.length} 条）：${names.join('、')}${
    lines.length > names.length ? ' 等' : ''
  }。结果只覆盖已收录线路，不能据此断言其他线路一定经过或不经过。`;
}
