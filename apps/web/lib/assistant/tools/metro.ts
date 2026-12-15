import {
  OPENMAP_METRO_QUERY_SITE_URL,
  OPENMAP_METRO_QUERY_SOURCE_NAME,
  runMetroQuery,
  type MetroLineResponse,
  type MetroQueryErrorResponse,
  type MetroStationResponse,
  type MetroTimetableDirectionInfo,
  type MetroTimetableInfo,
} from '../../openmap-metro-query';
import type { AssistantTool, AssistantToolReference, AssistantToolResult } from './types';
import type { MetroStationTransferInfo } from '../../openmap-metro-transfer-policy';

/**
 * 问一问「现实查询」范围的城市地铁查询工具。
 *
 * 数据与 `/api/metro/query` 同一份 CGo OpenMap 城市数据（AGPL-3.0 / ODbL）：
 * - 车站：所属线路/颜色、换乘线路、站内/站外换乘的免费与付费规则、对端站与国铁接驳、
 *   出入口、无障碍电梯、运营单位、开通状态、首末班；
 * - 线路：交路站序（支持多交路支线）、换乘站、首末站、运营单位、未开通区段、首末班；
 * - 首末班只在部分城市收录（大连 / 长春 / 呼和浩特 / 沈阳等）；沈阳来自车站卡片
 *   `stacard/data.js`，按夏季/冬季分别给出首末班；哈尔滨等城市如实返回
 *   `timetableAvailable=false`，**不推算、不编造**；
 * - 不含班次（车次号/发车间隔）、票价与实时运营状态；直通/共线关系来自 OpenMap
 *   源码外的人工白名单，只以提示文案出现。
 *
 * scope 是 `reality`（现实查询）；城市用中文名或 OpenMap 城市 id，例如「沈阳」「shenyang」。
 */
const METRO_TOOL_SOURCE_NOTE = `${OPENMAP_METRO_QUERY_SOURCE_NAME}（AGPL-3.0 / ODbL）：线网拓扑不含班次与票价；首末班在部分城市（大连/长春/呼和浩特/沈阳等）收录，其中沈阳按夏季/冬季给出；哈尔滨等城市暂未收录；直通/共线以车内报站和当地官方信息为准。`;

interface MetroStationToolInput {
  city: string;
  station: string;
}

interface MetroLineToolInput {
  city: string;
  line: string;
}

function formatMetroQueryError(error: MetroQueryErrorResponse): string {
  const lines = [error.message];
  if (error.candidates?.length) {
    lines.push(
      `候选：${error.candidates
        .map((candidate) =>
          candidate.type === 'station'
            ? `${candidate.name}${candidate.lines?.length ? `（${candidate.lines.join('、')}）` : ''}`
            : `${candidate.name}（线路 id ${candidate.id}）`,
        )
        .join('；')}。`,
    );
  }
  lines.push(`数据来源：${METRO_TOOL_SOURCE_NOTE}`);
  return lines.join('\n');
}

/** 一条首末班方向的文字：保留工作日/休息日、夏季/冬季的标签语义。 */
function formatTimetableDirectionText(
  direction: MetroTimetableDirectionInfo,
  options: { withLine?: boolean } = {},
): string {
  const parts: string[] = [];
  if (options.withLine && direction.lineName) parts.push(direction.lineName);
  parts.push(`往 ${direction.destination}`);
  parts.push(`首 ${direction.first || '—'}`);
  parts.push(`末 ${direction.last || '—'}`);
  if (direction.firstWorkday || direction.firstRestday) {
    parts.push(
      `工作日首 ${direction.firstWorkday ?? '—'} / 休息日首 ${direction.firstRestday ?? '—'}`,
    );
  }
  if (direction.lastWorkday || direction.lastRestday) {
    parts.push(
      `工作日末 ${direction.lastWorkday ?? '—'} / 休息日末 ${direction.lastRestday ?? '—'}`,
    );
  }
  if (direction.firstSummer || direction.firstWinter) {
    parts.push(`夏季首 ${direction.firstSummer ?? '—'} / 冬季首 ${direction.firstWinter ?? '—'}`);
  }
  if (direction.lastSummer || direction.lastWinter) {
    parts.push(`夏季末 ${direction.lastSummer ?? '—'} / 冬季末 ${direction.lastWinter ?? '—'}`);
  }
  // 季节分列已经表达了标签时，不再重复输出「夏季/冬季」这个 serviceLabel。
  const hasSeasonFields = Boolean(
    direction.firstSummer || direction.firstWinter || direction.lastSummer || direction.lastWinter,
  );
  if (direction.serviceLabel && !(hasSeasonFields && direction.serviceLabel === '夏季/冬季')) {
    parts.push(direction.serviceLabel);
  }
  return parts.join('，');
}

function formatTimetableBlock(
  timetable: MetroTimetableInfo | undefined,
  options: { withLine?: boolean; max?: number } = {},
): string[] {
  if (!timetable) return [];
  const max = options.max ?? 8;
  const shown = timetable.directions.slice(0, max);
  const lines = [
    `首末班（${timetable.source}）：`,
    ...shown.map(
      (direction) =>
        `  - ${formatTimetableDirectionText(direction, { withLine: options.withLine })}`,
    ),
    timetable.directions.length > shown.length
      ? `  - …共 ${timetable.directions.length} 个方向，可查具体线路`
      : '',
    timetable.note ? `  说明：${timetable.note}` : '',
  ];
  return lines.filter(Boolean);
}

/** 无首末班数据时的稳定说明（不编造时刻）。 */
function timetableUnavailableText(note: string | undefined): string {
  return `首末班：${note ?? '该城市暂未收录首末班数据。'}`;
}

/** 站内/站外换乘方式：免费/付费规则、具名对端站与国铁接驳；与 QQ 车站卡共用同一份数据。 */
function formatStationTransferInfo(transferInfo: MetroStationTransferInfo[] | undefined): string {
  if (!transferInfo?.length) return '';
  return transferInfo
    .map((info) => {
      const parts = [info.summary || '换乘方式待核实'];
      const counterpartText = (info.counterparts ?? [])
        .map(
          (counterpart) =>
            `${counterpart.railway ? '国铁' : ''}${counterpart.name}${
              counterpart.lines.length ? `（${counterpart.lines.join('/')}）` : ''
            }`,
        )
        .join('、');
      if (counterpartText) parts.push(`对端站：${counterpartText}`);
      if (info.lineNames.length > 0) parts.push(`涉及线路：${info.lineNames.join(' / ')}`);
      if (info.conditions.length > 0) parts.push(`条件：${info.conditions.join('；')}`);
      return parts.join('；');
    })
    .join('；');
}

function formatStationSummary(response: MetroStationResponse): string {
  const { city, station } = response;
  const transferInfoText = formatStationTransferInfo(station.transferInfo);
  const lineText = station.lines
    .map((line) => {
      const tags = [
        line.color ?? '',
        line.operator ?? '',
        line.status === 'unopened' ? '未开通' : line.status === 'partial' ? '部分未开通' : '',
        line.foreign ? '跨城示意' : '',
      ].filter(Boolean);
      return `${line.name}${tags.length ? `（${tags.join('，')}）` : ''}`;
    })
    .join('、');
  const exitsText = station.exitsAvailable
    ? station.exits.length
      ? `出入口 ${station.exits.length} 个：${station.exits
          .slice(0, 8)
          .map((exit) => {
            const parts = [
              exit.code,
              exit.description ?? '',
              exit.status === 'closed' ? '暂停使用' : '',
            ]
              .filter(Boolean)
              .join(' ');
            return parts;
          })
          .join('、')}${station.exits.length > 8 ? ' 等' : ''}。`
      : 'OpenMap 未收录本站出入口。'
    : '该城市没有出入口数据（OpenMap data_exits.js 缺失）。';
  const accessibleText = station.accessibilityKnown
    ? station.accessible
      ? `无障碍电梯：${station.exits
          .filter((exit) => exit.accessible)
          .map((exit) => exit.code)
          .join('、')} 口（OpenMap 设施数据推导）。`
      : 'OpenMap 设施数据里没有可推导到地面—站厅无障碍电梯的出口。'
    : '无障碍电梯信息未收录。';
  const lines = [
    `${city.name}·${station.name}站（${station.opened ? '已开通' : 'OpenMap 标记为未开通'}）。`,
    `所属线路：${lineText || 'OpenMap 没有收录所属线路'}。`,
    station.isTransfer ? `换乘站：${station.transfer.join('、')}。` : '不是换乘站。',
    transferInfoText ? `换乘方式：${transferInfoText}` : '',
    exitsText,
    accessibleText,
    station.operators.length ? `运营单位：${station.operators.join('；')}。` : '',
    ...(station.timetableAvailable && station.timetable
      ? formatTimetableBlock(station.timetable, { withLine: true, max: 6 })
      : [timetableUnavailableText(station.timetableNote)]),
    station.officialQueryUrl ? `官网查询：${station.officialQueryUrl}` : '',
    station.note ?? '',
    `数据来源：${METRO_TOOL_SOURCE_NOTE}`,
  ];
  return lines.filter(Boolean).join('\n');
}

function formatLineSummary(response: MetroLineResponse): string {
  const { city, line } = response;
  const statusText =
    line.status === 'unopened' ? '未开通' : line.status === 'partial' ? '部分未开通' : '已开通';
  const lineStations = (way: { stations: Array<{ name: string; opened: boolean }> }): string =>
    way.stations
      .map((station) => `${station.name}${station.opened ? '' : '（未开通）'}`)
      .join('、');
  const waysText =
    line.ways.length > 1
      ? line.ways
          .map((way) => `交路 ${way.name}（${way.stations.length} 站）：${lineStations(way)}`)
          .join('\n')
      : `站序（${line.firstStation}→${line.lastStation}，共 ${line.stationCount} 站）：${lineStations(
          line.ways[0] ?? { stations: line.stations },
        )}`;
  const lines = [
    `${city.name}·${line.name}（${statusText}，${line.stationCount} 站，颜色 ${line.color ?? '未提供'}）。`,
    `首末站：${line.firstStation}—${line.lastStation}。`,
    line.operator ? `运营单位：${line.operator}。` : '',
    line.ways.length > 1
      ? `共 ${line.ways.length} 条交路，端点：${line.terminals.join('、')}。`
      : '',
    waysText,
    line.transferStations.length
      ? `换乘站：${line.transferStations.join('、')}。`
      : '没有换乘站标记。',
    ...(line.timetableAvailable && line.timetable
      ? formatTimetableBlock(line.timetable, { max: 4 })
      : [timetableUnavailableText(line.timetableNote)]),
    ...line.notes,
    `数据来源：${METRO_TOOL_SOURCE_NOTE}`,
  ];
  return lines.filter(Boolean).join('\n');
}

function buildStationReferences(response: MetroStationResponse): AssistantToolReference[] {
  const { city, station } = response;
  const transferInfoText = formatStationTransferInfo(station.transferInfo);
  const references: AssistantToolReference[] = [
    {
      title: `${city.name}·${station.name}`,
      source: 'OpenMap 地铁车站',
      snippet: [
        station.lines.map((line) => line.name).join('、'),
        station.isTransfer ? `换乘 ${station.transfer.join('、')}` : '',
        station.exitsAvailable ? `出入口 ${station.exits.length} 个` : '',
        station.opened ? '已开通' : '未开通',
        station.timetableAvailable ? '含首末班' : '无首末班',
      ]
        .filter(Boolean)
        .join(' · '),
      tone: 'station',
      context: [
        `车站：${city.name} ${station.name}`,
        `所属线路：${station.lines.map((line) => line.name).join('、')}`,
        station.isTransfer ? `换乘线路：${station.transfer.join('、')}` : '',
        transferInfoText ? `换乘方式：${transferInfoText}` : '',
        station.exitsAvailable
          ? `出入口：${station.exits
              .map((exit) => `${exit.code}${exit.description ? ` ${exit.description}` : ''}`)
              .join('；')}`
          : '出入口数据未收录',
        station.accessibilityKnown
          ? `无障碍电梯：${
              station.exits
                .filter((exit) => exit.accessible)
                .map((exit) => exit.code)
                .join('、') || '未推导到'
            }`
          : '无障碍电梯：未收录',
        station.operators.length ? `运营单位：${station.operators.join('；')}` : '',
        station.timetableAvailable && station.timetable
          ? formatTimetableBlock(station.timetable, { withLine: true, max: 8 }).join('；')
          : timetableUnavailableText(station.timetableNote),
        station.officialQueryUrl ? `官网查询：${station.officialQueryUrl}` : '',
        station.note ?? '',
      ]
        .filter(Boolean)
        .join('；'),
    },
  ];
  for (const line of station.lines) {
    references.push({
      title: `${line.name}${line.foreign ? '（跨城示意）' : ''}`,
      source: 'OpenMap 地铁线路',
      ...(line.color ? { color: line.color } : {}),
      snippet: [
        line.operator,
        line.status === 'open' ? '已开通' : line.status === 'partial' ? '部分未开通' : '未开通',
      ]
        .filter(Boolean)
        .join(' · '),
      tone: 'line',
      context: `线路：${city.name} ${line.name}；状态：${line.status}；${line.operator ? `运营单位：${line.operator}` : ''}`,
    });
  }
  references.push(buildSourceReference(response.source.license, response.source.sourceUrl));
  return references;
}

function buildLineReferences(response: MetroLineResponse): AssistantToolReference[] {
  const { city, line } = response;
  const references: AssistantToolReference[] = [
    {
      title: `${city.name}·${line.name}`,
      source: 'OpenMap 地铁线路',
      ...(line.color ? { color: line.color } : {}),
      snippet: [
        `${line.firstStation}→${line.lastStation}`,
        `经过 ${line.stationCount} 站`,
        line.status === 'open' ? '已开通' : line.status === 'partial' ? '部分未开通' : '未开通',
        line.operator,
      ]
        .filter(Boolean)
        .join(' · '),
      tone: 'line',
      context: [
        `线路：${city.name} ${line.name}`,
        `首末站：${line.firstStation}—${line.lastStation}；共 ${line.stationCount} 站；状态：${line.status}`,
        line.ways.length > 1
          ? `交路：${line.ways
              .map(
                (way) => `${way.name}（${way.stations.map((station) => station.name).join('→')}）`,
              )
              .join('；')}`
          : `站序：${line.stations.map((station) => station.name).join('→')}`,
        line.transferStations.length ? `换乘站：${line.transferStations.join('、')}` : '',
        line.operator ? `运营单位：${line.operator}` : '',
        line.timetableAvailable && line.timetable
          ? formatTimetableBlock(line.timetable, { max: 4 }).join('；')
          : timetableUnavailableText(line.timetableNote),
        ...line.notes,
      ]
        .filter(Boolean)
        .join('；'),
    },
  ];
  const transferNames = new Set(line.transferStations);
  for (const station of line.stations.filter((item) => transferNames.has(item.name)).slice(0, 5)) {
    references.push({
      title: `${city.name}·${station.name}`,
      source: 'OpenMap 换乘站',
      snippet: `换乘站 · ${station.opened ? '已开通' : '未开通'}`,
      tone: 'station',
      context: `换乘站：${city.name} ${station.name}（可继续查该站的线路与出入口）`,
    });
  }
  references.push(buildSourceReference(response.source.license, response.source.sourceUrl));
  return references;
}

function buildSourceReference(license: string, sourceUrl: string): AssistantToolReference {
  return {
    title: `${OPENMAP_METRO_QUERY_SOURCE_NAME} 数据来源`,
    source: OPENMAP_METRO_QUERY_SOURCE_NAME,
    href: OPENMAP_METRO_QUERY_SITE_URL,
    snippet: `许可 ${license} · ${sourceUrl}`,
    tone: 'page',
    context: `地铁数据来自 ${OPENMAP_METRO_QUERY_SOURCE_NAME}（${OPENMAP_METRO_QUERY_SITE_URL}，许可 ${license}），本次实际数据源：${sourceUrl}。`,
  };
}

export const metroStationTool: AssistantTool<MetroStationToolInput> = {
  name: 'metro_station',
  title: '城市地铁车站',
  scope: 'reality',
  description:
    '查询真实城市的地铁车站：所属线路与线路色、换乘线路、站内/站外换乘的免费/付费规则、具名对端站与国铁接驳、出入口与无障碍电梯、运营单位、开通状态、首末班（部分城市）。数据来自 CGo OpenMap（AGPL-3.0 / ODbL），不含班次与票价；首末班在大连/长春/呼和浩特/沈阳等城市收录（沈阳按夏季/冬季分列），哈尔滨等城市会明确返回暂未收录。城市可传中文名或 OpenMap 城市 id（如“沈阳”“shenyang”）。',
  inputSchema: {
    type: 'object',
    properties: {
      city: {
        type: 'string',
        description: '城市中文名或 OpenMap 城市 id，例如“沈阳”“上海”“shenyang”。',
      },
      station: {
        type: 'string',
        description: '地铁站名，例如“青年大街”“人民广场”。',
      },
    },
    required: ['city', 'station'],
    additionalProperties: false,
  },
  async run(input): Promise<AssistantToolResult> {
    const response = await runMetroQuery({ city: input.city, station: input.station });
    if (!response.ok) {
      return { summary: formatMetroQueryError(response), references: [] };
    }
    if (response.kind !== 'station') {
      return { summary: formatMetroQueryError(toUnexpectedResponse()), references: [] };
    }
    return {
      summary: formatStationSummary(response),
      references: buildStationReferences(response),
    };
  },
};

export const metroLineTool: AssistantTool<MetroLineToolInput> = {
  name: 'metro_line',
  title: '城市地铁线路',
  scope: 'reality',
  description:
    '查询真实城市的地铁线路：站序（含多交路/支线的每条交路）、换乘站、首末站、运营单位、线路颜色、未开通区段与首末班（部分城市）。数据来自 CGo OpenMap（AGPL-3.0 / ODbL），不含班次与票价；首末班在大连/长春/呼和浩特/沈阳等城市收录（沈阳按夏季/冬季分列），哈尔滨等城市会明确返回暂未收录。线路名支持“1号线”“一号线”“地铁1号线”或线路 id（如 M1）。',
  inputSchema: {
    type: 'object',
    properties: {
      city: {
        type: 'string',
        description: '城市中文名或 OpenMap 城市 id，例如“上海”“北京”“shanghai”。',
      },
      line: {
        type: 'string',
        description: '地铁线路名或 id，例如“1号线”“一号线”“地铁1号线”“M1”。',
      },
    },
    required: ['city', 'line'],
    additionalProperties: false,
  },
  async run(input): Promise<AssistantToolResult> {
    const response = await runMetroQuery({ city: input.city, line: input.line });
    if (!response.ok) {
      return { summary: formatMetroQueryError(response), references: [] };
    }
    if (response.kind !== 'line') {
      return { summary: formatMetroQueryError(toUnexpectedResponse()), references: [] };
    }
    return {
      summary: formatLineSummary(response),
      references: buildLineReferences(response),
    };
  },
};

/** `runMetroQuery` 按入参分派，正常不会走到「查询类型不符」；这里给模型一个可读兜底。 */
function toUnexpectedResponse(): MetroQueryErrorResponse {
  return {
    ok: false,
    error: 'invalid_request',
    message: '查询没有返回预期的车站/线路结果，请换一种说法再试。',
  };
}

/** 导出给校验脚本用：工具层格式化函数不依赖网络即可断言。 */
export const metroToolFormattingForTests = {
  formatStationSummary,
  formatLineSummary,
  formatStationTransferInfo,
  formatMetroQueryError,
};
