import { readAssistantTransitOverview } from '../../transit-data';
import { readTransitStationDetails } from '../../transit-station-details';
import {
  buildJourneyPlanReferences,
  buildLineTimetableReference,
  buildNetworkHealthSummaryReference,
  getTransitLineOperationStatusLabel,
} from '../extra-retrieval';
import { isBarePlaceCategoryQuery } from '../place-synonyms';
import { buildStationSnippet, rankSearchMatches } from '../retrieval';
import { normalizeLineName } from '../entity-normalize';
import { emptyToolResult, type AssistantTool, type AssistantToolResult } from './types';
import { normalizeToolServiceDate, parseServiceDate } from '../service-date';

interface SearchTransitInput {
  query: string;
  kind?: 'line' | 'station' | 'all';
  limit?: number;
}

export const searchTransitTool: AssistantTool<SearchTransitInput> = {
  name: 'search_transit',
  scope: 'transit',
  title: '搜索线路与站点',
  description:
    '检索公交/地铁线路和站点详情，返回线路经过的站点、票价、运营方和运营状态（含未开通线路），或站点的设施、出口与换乘信息。未开通线路可以查站序，但没有首末班和乘车方案。',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: '线路名或站点名，例如“3 路”“中心站”。' },
      kind: {
        type: 'string',
        description: '检索范围：line 只查线路，station 只查站点，all 两者都查（默认）。',
        enum: ['line', 'station', 'all'],
      },
      limit: { type: 'number', description: '每类返回条数，默认 4。', minimum: 1, maximum: 10 },
    },
    required: ['query'],
    additionalProperties: false,
  },
  async run(input): Promise<AssistantToolResult> {
    const query = input.query.trim();
    const kind = input.kind ?? 'all';
    const limit = input.limit ?? 4;
    const [overview, stations] = await Promise.all([
      readAssistantTransitOverview(),
      readTransitStationDetails(),
    ]);

    const references: AssistantToolResult['references'] = [];
    // 纯线路号（999路/881路支线）必须整名命中；站名（临东站）和裸类别词（车站）按正文宽召回。
    const lineNumberOnly = /^\s*\d{1,4}路(?:区间|支线)?\s*$/u.test(query);

    if (kind !== 'station') {
      const lines = rankSearchMatches(
        overview.lines,
        query,
        (line) => [
          line.name,
          line.operator,
          line.firstStationName,
          line.lastStationName,
          ...line.stationNames,
        ],
        limit,
        { strictEntity: lineNumberOnly },
      );
      for (const line of lines) {
        const stationNames = line.stationNames.slice(0, 40);
        const statusLabel = getTransitLineOperationStatusLabel(line.operationStatus);
        references.push({
          title: statusLabel ? `${line.name}（${statusLabel}）` : line.name,
          source: '线路',
          href: `/map?line=${encodeURIComponent(line.id)}`,
          color: line.color,
          tone: 'line',
          snippet: [
            statusLabel,
            line.firstStationName && line.lastStationName
              ? `${line.firstStationName} → ${line.lastStationName}`
              : undefined,
            stationNames.length > 0
              ? `经过 ${line.stationNames.length} 站：${stationNames.join(' → ')}${
                  line.stationNames.length > stationNames.length ? ' …' : ''
                }`
              : line.operator,
            line.fare,
          ]
            .filter(Boolean)
            .join(' · '),
        });
      }
    }

    if (kind !== 'line') {
      const matches = rankSearchMatches(
        stations.items,
        query,
        (station) => [station.lineName, station.stationName],
        limit,
        // 站点名由“线路 · 站点”组成，裸站名与类别词都要宽召回，不能按整串严格匹配。
        { strictEntity: lineNumberOnly && !isBarePlaceCategoryQuery(query) },
      );
      const lineIds = new Map(overview.lines.map((line) => [line.name, line.id]));
      const lineStatuses = new Map(overview.lines.map((line) => [line.name, line.operationStatus]));
      for (const station of matches) {
        const lineId = lineIds.get(station.lineName);
        const statusLabel = getTransitLineOperationStatusLabel(lineStatuses.get(station.lineName));
        references.push({
          title: `${station.lineName} · ${station.stationName}`,
          source: '站点',
          href: lineId ? `/map?line=${encodeURIComponent(lineId)}` : undefined,
          tone: 'station',
          snippet: [statusLabel, buildStationSnippet(station)].filter(Boolean).join(' · '),
        });
      }
    }

    if (references.length === 0) {
      return emptyToolResult(`站内没有收录与“${query}”匹配的线路或站点。`);
    }

    return {
      summary: [
        `找到 ${references.length} 条与“${query}”相关的线路/站点：`,
        ...references.map(
          (reference, index) =>
            `${index + 1}. [${reference.source}] ${reference.title}${
              reference.snippet ? `：${reference.snippet}` : ''
            }`,
        ),
      ].join('\n'),
      references,
    };
  },
};

interface LineTimetableInput {
  line: string;
  serviceDate?: string;
}

export const lineTimetableTool: AssistantTool<LineTimetableInput> = {
  name: 'line_timetable',
  scope: 'transit',
  title: '线路发车时刻',
  description:
    '查询某条线路的运营状态（已开通/未开通/已关闭）和首末班、上下行下一班发车时间。时间以北京时间计算，可直接回答“末班车还有吗”；未开通线路会明确说明暂无首末班和发车时刻。',
  inputSchema: {
    type: 'object',
    properties: {
      line: { type: 'string', description: '线路名称，例如“3 路”。' },
      serviceDate: {
        type: 'string',
        description: '运营日：今天/明天/后天/周X/YYYY-MM-DD；留空表示今天。',
      },
    },
    required: ['line'],
    additionalProperties: false,
  },
  async run(input): Promise<AssistantToolResult> {
    const lineText = input.line.trim();
    const overview = await readAssistantTransitOverview();
    const query = normalizeTransitLineName(lineText);
    const matches = overview.lines
      .map((line) => ({ line, name: normalizeTransitLineName(line.name) }))
      .map((entry) => ({ ...entry, score: getTransitLineMatchScore(entry.name, query) }))
      .filter((entry) => entry.score > 0)
      .sort(
        (left, right) =>
          right.score - left.score ||
          left.name.length - right.name.length ||
          left.name.localeCompare(right.name, 'zh-CN'),
      );

    if (matches.length === 0) {
      return emptyToolResult(`站内没有收录线路“${lineText}”。`);
    }

    // 同一匹配层级可能有多条线路（例如“181”同时命中主线和支线），全部返回；
    // 但用户明确写“181路”时，精确匹配会优先，不会混入支线。
    const bestScore = matches[0]!.score;
    const bestMatches = matches.filter((entry) => entry.score === bestScore).slice(0, 4);
    const today = parseServiceDate('今天').serviceDate;
    const serviceDate = normalizeToolServiceDate(input.serviceDate) ?? today;
    const references = bestMatches.map((entry) =>
      buildLineTimetableReference(entry.line, undefined, { serviceDate, today }),
    );
    return {
      summary: [
        bestMatches.length > 1
          ? `找到 ${bestMatches.length} 条与“${lineText}”相关的线路：`
          : undefined,
        ...references.map(
          (reference, index) =>
            `${bestMatches.length > 1 ? `${index + 1}. ` : ''}${reference.title}：${reference.snippet}`,
        ),
      ]
        .filter(Boolean)
        .join('\n'),
      references,
    };
  },
};

/**
 * 线路名归一：中文数字转阿拉伯数字（三号线→3号线、十二路→12路）、去空白、统一小写。
 * 模型可能把用户原话“三号线”直接作为 line 参数传入，不归一化会误报“站内没有收录”。
 */
function normalizeTransitLineName(value: string): string {
  return normalizeLineName(value);
}

export function getTransitLineMatchScore(name: string, query: string): number {
  if (!name || !query) {
    return 0;
  }
  if (name === query) {
    return 3;
  }
  if (name.startsWith(query)) {
    return 2;
  }
  // 数字/字母编号线路不能让“包含”关系越界：881 路不能命中 K881 路，70 路不能命中 170 路。
  return containsWithLineBoundary(name, query) || containsWithLineBoundary(query, name) ? 1 : 0;
}

/**
 * 判断 needle 是否以完整编号边界出现在 haystack 中。
 * 编号线路的字符集是数字、字母和“路/号线”等后缀，因此出现位置的前一个字符不能是字母数字，
 * 且 needle 以数字结尾时后一个字符不能继续是数字（881 不匹配 K881，70 不匹配 170）。
 */
function containsWithLineBoundary(haystack: string, needle: string): boolean {
  if (!needle) {
    return false;
  }
  let from = 0;
  for (;;) {
    const index = haystack.indexOf(needle, from);
    if (index < 0) {
      return false;
    }
    const before = index > 0 ? haystack[index - 1]! : '';
    const afterIndex = index + needle.length;
    const after = afterIndex < haystack.length ? haystack[afterIndex]! : '';
    const beforeOk = !before || !/[a-z0-9]/iu.test(before);
    const endsWithDigit = /[0-9]$/u.test(needle);
    const afterOk = !after || !(endsWithDigit && /[0-9]/u.test(after));
    if (beforeOk && afterOk) {
      return true;
    }
    from = index + 1;
  }
}

interface JourneyPlanInput {
  origin: string;
  destination: string;
  serviceDate?: string;
}

export const journeyPlanTool: AssistantTool<JourneyPlanInput> = {
  name: 'plan_journey',
  scope: 'transit',
  title: '换乘方案',
  description:
    '按临东市班次数据规划从起点站到终点站的乘车方案，返回出发/到达时间、耗时、换乘次数和购票状态。这是服务器内（虚构）的临东客运班次，不是现实世界中国铁路的 12306 车次；查真实火车请用 railway_train。',
  inputSchema: {
    type: 'object',
    properties: {
      origin: { type: 'string', description: '起点站名称。' },
      destination: { type: 'string', description: '终点站名称。' },
      serviceDate: {
        type: 'string',
        description: '乘车日期，格式 YYYY-MM-DD；留空表示今天（北京时间）。',
      },
    },
    required: ['origin', 'destination'],
    additionalProperties: false,
  },
  async run(input): Promise<AssistantToolResult> {
    const references = await buildJourneyPlanReferences(input.origin, input.destination, {
      serviceDate: normalizeToolServiceDate(input.serviceDate),
    });
    if (references.length === 0) {
      return emptyToolResult(
        `没有查到“${input.origin}”到“${input.destination}”的可行班次方案，可能是站名不匹配或当日无班次。`,
      );
    }

    return {
      summary: references
        .map((reference, index) => `${index + 1}. ${reference.title}：${reference.snippet}`)
        .join('\n'),
      references,
    };
  },
};

export const networkHealthTool: AssistantTool = {
  name: 'network_health',
  scope: 'transit',
  title: '线网数据健康',
  description:
    '报告当前收录的线路数、站点数、不完整线路和换乘站数量，用于解释“为什么某条线路没有数据”。',
  inputSchema: {
    type: 'object',
    properties: {},
    required: [],
    additionalProperties: false,
  },
  async run(): Promise<AssistantToolResult> {
    const reference = await buildNetworkHealthSummaryReference();
    return {
      summary: `${reference.title}：${reference.snippet}`,
      references: [reference],
    };
  },
};
