import {
  findPrefixEntry,
  findStopDelay,
  loadPrefixBook,
  loadStationIndex,
  queryEmu,
  queryStationBoard,
  queryTrain,
  resolveStations,
  trainDisplayCode,
  trainEndpointLabel,
  type RailwayEmuResult,
} from '@yct/railway-query';
import type { AssistantTool, AssistantToolResult } from './types';

interface RailwayStationInput {
  query: string;
  limit?: number;
}

/**
 * 全国铁路车站档案：本地车站快照（12306 主表 + rail.re 补丁）解析站名/电报码/拼音。
 *
 * POC 阶段先返回车站档案卡，不加载求闻百科封面；车次 / 大屏 / 天气工具随后接入共享查询包。
 */
export const railwayStationTool: AssistantTool<RailwayStationInput> = {
  name: 'railway_station',
  scope: 'transit',
  title: '铁路车站档案',
  description:
    '查询中国铁路车站档案：站名、电报码、拼音、铁路局、城市、TMIS 与同城车站数量。支持站名、电报码（如 VNP）或拼音（如 bjn）查询。',
  inputSchema: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: '车站名、电报码或拼音，例如“北京南”“VNP”“bjn”。',
      },
      limit: {
        type: 'number',
        description: '候选车站数量，默认 5。',
        minimum: 1,
        maximum: 8,
      },
    },
    required: ['query'],
    additionalProperties: false,
  },
  async run(input): Promise<AssistantToolResult> {
    const query = input.query.trim();
    const index = loadStationIndex();
    if (!index) {
      return {
        summary: '铁路车站快照暂时不可用（未生成或读取失败）。请在服务器上重新生成车站快照后再试。',
        references: [],
      };
    }

    const resolution = resolveStations(index, query, { limit: input.limit ?? 5 });

    // 输入的是城市名：按同城车站列表回答，不强行挑一个车站。
    if (resolution.kind === 'city') {
      const cityStations = (index.byCity.get(resolution.city) ?? []).slice(0, 12);
      if (cityStations.length === 0) {
        return {
          summary: `没有找到「${query}」对应的车站。`,
          references: [],
        };
      }
      return {
        summary: `${resolution.city}共收录 ${index.byCity.get(resolution.city)?.length ?? cityStations.length} 个车站：${cityStations
          .map((station) => `${station.name}（${station.code}）`)
          .join('、')}。可继续问具体车站的档案。`,
        references: cityStations.map((station) => buildReference(station)),
      };
    }

    if (resolution.list.length === 0) {
      return {
        summary: `没有找到「${query}」对应的车站。可以试试完整站名、电报码（如 VNP）或拼音（如 bjn）。`,
        references: [],
      };
    }

    const stations = resolution.list;
    const primary = stations[0]!;
    const sameCity = index.byCity.get(primary.city) ?? [];
    const pinyin =
      primary.short && primary.short !== primary.pinyin
        ? `${primary.pinyin}（${primary.short}）`
        : primary.pinyin;
    const lines = [
      `${primary.name}站：电报码 ${primary.code || '—'}，${primary.bureau || '路局未知'}，${primary.city || primary.province || '城市未知'}。`,
      `拼音 ${pinyin || '—'}；城市码 ${primary.cityCode || '—'}；TMIS ${primary.tmis || '暂无'}；同城 ${sameCity.length} 站。`,
      stations.length > 1
        ? `匹配到多个车站（${stations.length}）：${stations.map((station) => `${station.name}（${station.code}）`).join('、')}。`
        : '',
      `数据来自本地车站快照${index.version ? `（${index.version}）` : ''}。`,
    ].filter(Boolean);

    return {
      summary: lines.join('\n'),
      references: stations.map((station) => buildReference(station)),
      cards: [
        {
          type: 'station',
          name: primary.name,
          code: primary.code,
          pinyin: primary.pinyin,
          short: primary.short,
          city: primary.city,
          cityCode: primary.cityCode,
          province: primary.province,
          bureau: primary.bureau,
          tmis: primary.tmis,
          sameCityCount: sameCity.length,
          sameCityName: primary.city,
          source: '铁路车站快照',
          snapshotVersion: index.version,
        },
      ],
    };
  },
};

function buildReference(station: {
  name: string;
  code: string;
  city: string;
  bureau: string;
  pinyin: string;
}) {
  return {
    title: station.name,
    source: '铁路车站',
    snippet: [station.code, station.bureau, station.city].filter(Boolean).join(' · '),
    tone: 'station',
    context: `车站：${station.name}；电报码：${station.code}；拼音：${station.pinyin}；铁路局：${station.bureau}；城市：${station.city}`,
  };
}

interface RailwayTrainInput {
  trainCode: string;
  date?: string;
}

interface RailwayBigscreenInput {
  station: string;
  direction?: 'departure' | 'arrival' | 'all';
  date?: string;
}

/**
 * 全国铁路车次时刻：RailGo 优先，12306 备用；返回经停、正晚点和可展开时间轴卡片。
 */
export const railwayTrainTool: AssistantTool<RailwayTrainInput> = {
  name: 'railway_train',
  scope: 'transit',
  title: '全国铁路车次',
  description:
    '查询中国铁路车次的完整经停、到发时刻、正晚点、车型与担当。支持车次号（G1、D7、K53）和可选日期（今天、明天、YYYY-MM-DD）。不是城市公交班次。',
  inputSchema: {
    type: 'object',
    properties: {
      trainCode: {
        type: 'string',
        description: '车次号，例如 G1、D7、K53。',
      },
      date: {
        type: 'string',
        description: '可选：今天 / 明天 / 后天 / YYYY-MM-DD；留空表示今天。',
      },
    },
    required: ['trainCode'],
    additionalProperties: false,
  },
  async run(input): Promise<AssistantToolResult> {
    const dateKey = resolveRailwayDate(input.date);
    let result;
    try {
      result = await queryTrain({ trainCode: input.trainCode, dateKey });
    } catch (error) {
      return {
        summary: error instanceof Error ? error.message : '车次查询失败，请稍后再试。',
        references: [],
      };
    }
    const model = result.model;
    if (!model) {
      return {
        summary: result.sawEmpty
          ? `没查到 ${input.trainCode} 在 ${dateKey} 的运行数据：可能是车次号不对、当日不开行，或车次已改名。`
          : `车次数据暂时取不到（RailGo / 12306 都没有响应），稍后再试。`,
        references: [],
      };
    }
    const end = trainEndpointLabel(model);
    const displayCode = trainDisplayCode(model);
    const stops = end.stops.map((stop, index) => {
      const delay = findStopDelay(stop, model.delays);
      return {
        station: stop.station,
        arrive: index === 0 ? '' : stop.arrive,
        depart: index === stopsLength(model) - 1 ? '' : stop.depart,
        stopTime: stop.stopTime ?? 0,
        delay:
          delay && delay.delayTime > 0
            ? `${delay.status === '早点' ? '早' : '晚'}${delay.delayTime}分`
            : '',
      };
    });
    const schedule = [end.depart ? `${end.depart} 开` : '', end.arrive ? `${end.arrive} 到` : '']
      .filter(Boolean)
      .join('，');
    const meta = [model.carType, model.runner ? `担当 ${model.runner}` : '']
      .filter(Boolean)
      .join(' · ');
    const summary = [
      `${displayCode}：${end.from} → ${end.to}（${model.date}）`,
      `${schedule || '时刻待更新'}；共 ${model.stops.length} 站${meta ? `；${meta}` : ''}`,
      `数据来源：${model.source === 'railgo' ? 'RailGo' : '中国铁路 12306'}${
        model.delaysKnown ? '（含正晚点）' : ''
      }`,
    ].join('\n');
    return {
      summary,
      references: [
        {
          title: `${displayCode} ${end.from} → ${end.to}`,
          source: model.source === 'railgo' ? 'RailGo' : '中国铁路 12306',
          snippet: [schedule, meta].filter(Boolean).join(' · '),
          tone: 'schedule',
          context: `车次：${displayCode}；日期：${model.date}；${end.from} → ${end.to}；${schedule}；${meta}`,
        },
      ],
      cards: [
        {
          type: 'train',
          trainCode: displayCode,
          date: model.date,
          from: end.from,
          to: end.to,
          depart: end.depart,
          arrive: end.arrive,
          trainType: model.trainType,
          carType: model.carType,
          runner: model.runner,
          source: model.source === 'railgo' ? 'RailGo' : '中国铁路 12306',
          delaysKnown: model.delaysKnown,
          stops: stops.slice(0, 80),
        },
      ],
    };
  },
};

/**
 * 车站大屏：按车站 + 日期查 12306 到发班次，返回可滚动大屏表格卡片。
 */
export const railwayBigscreenTool: AssistantTool<RailwayBigscreenInput> = {
  name: 'railway_bigscreen',
  scope: 'transit',
  title: '车站大屏',
  description:
    '查询中国铁路车站当日出发或到达大屏（12306 车站大屏），返回车次、时刻、始发/终到、站台和正晚点状态。需要车站名或电报码。',
  inputSchema: {
    type: 'object',
    properties: {
      station: {
        type: 'string',
        description: '车站名、电报码或拼音，例如“北京南”“VNP”“bjn”。',
      },
      direction: {
        type: 'string',
        description: '方向：departure 出发（默认）、arrival 到达、all 全部。',
        enum: ['departure', 'arrival', 'all'],
      },
      date: {
        type: 'string',
        description: '可选：今天 / 明天 / YYYY-MM-DD；留空表示今天。',
      },
    },
    required: ['station'],
    additionalProperties: false,
  },
  async run(input): Promise<AssistantToolResult> {
    const index = loadStationIndex();
    if (!index) {
      return {
        summary: '铁路车站快照暂时不可用，无法查询车站大屏。',
        references: [],
      };
    }
    const resolution = resolveStations(index, input.station, { limit: 3 });
    const station = resolution.list[0];
    if (!station) {
      return {
        summary: `没有找到「${input.station}」对应的车站，无法查询大屏。可以试试完整站名或电报码。`,
        references: [],
      };
    }
    const dateKey = resolveRailwayDate(input.date);
    const direction = input.direction ?? 'departure';
    const now = beijingNowParts();
    const explicitDate = typeof input.date === 'string' && input.date.trim().length > 0;
    let board;
    try {
      board = await queryStationBoard({ station, dateKey, direction });
    } catch {
      return {
        summary: '车站大屏暂时不可用（12306 大屏接口没有响应），稍后再试。',
        references: [],
      };
    }
    let effectiveDate = board.date;
    let dateLabel =
      effectiveDate === now.dateKey
        ? '今天'
        : effectiveDate === shiftDateKey(now.dateKey, 1)
          ? '明天'
          : effectiveDate;
    let allRows = board.rows;
    // 和机器人 /大屏 一致：今天只看当前时刻之后，今天没有后续车次时自动看明天。
    if (effectiveDate === now.dateKey) {
      allRows = allRows.filter((row) => row.time >= now.clock);
    }
    if (allRows.length === 0 && !explicitDate) {
      const tomorrow = shiftDateKey(now.dateKey, 1);
      try {
        board = await queryStationBoard({ station, dateKey: tomorrow, direction });
        effectiveDate = board.date;
        dateLabel = '明天';
        allRows = board.rows;
      } catch {
        // 明天失败就按今天无车处理。
      }
    }
    const rows = allRows.slice(0, 24);
    if (rows.length === 0) {
      return {
        summary: `${station.name} 在 ${dateLabel}的${directionLabel(direction)}大屏暂时没有符合条件的车次。`,
        references: [],
      };
    }
    const summary = [
      `${station.name} ${dateLabel} ${directionLabel(direction)}大屏：共 ${allRows.length} 趟${
        allRows.length > rows.length ? `（列出前 ${rows.length} 趟）` : ''
      }`,
      ...rows
        .slice(0, 6)
        .map(
          (row) =>
            `${row.time} ${row.trainCode} ${row.kind === 'departure' ? '→' : '←'} ${row.otherStation}${row.status.text !== '—' ? `（${row.status.text}）` : ''}`,
        ),
      '数据来源：中国铁路 12306 车站大屏。',
    ].join('\n');
    return {
      summary,
      references: [
        {
          ...buildReference(station),
          snippet: `大屏 · ${dateLabel} · ${directionLabel(direction)} ${allRows.length} 趟`,
        },
      ],
      cards: [
        {
          type: 'board',
          stationName: station.name,
          stationCode: station.code,
          date: effectiveDate,
          direction,
          total: allRows.length,
          source: '中国铁路 12306 车站大屏',
          rows: rows.map((row) => ({
            time: row.time,
            trainCode: row.trainCode,
            kind: row.kind === 'arrival' ? 'arrival' : 'departure',
            otherStation: row.otherStation,
            platform: row.platform,
            status: row.status.text,
            tone: row.status.tone,
          })),
        },
      ],
    };
  },
};

interface RailwayEmuInput {
  unit: string;
}

/**
 * 全国铁路车组（动车组）运用：共享查询包的 `queryEmu`。
 *
 * RailGo EMU 主源 + rail.re 备用；返回配属（铁路局 / 动车所 / 车型）与近期担当车次，
 * 车组号带不带连字符都能查。卡片是轻量列表（日期 + 重联标记 + 车次号）。
 */
export const railwayEmuTool: AssistantTool<RailwayEmuInput> = {
  name: 'railway_emu',
  scope: 'transit',
  title: '动车组车组查询',
  description:
    '查询中国铁路动车组车组（如“CR400BF-A-5057”“CR400BFA5066”）的配属路局、动车所、车型和近期担当车次（含重联标记）。不是车次时刻；查车次请用 railway_train。',
  inputSchema: {
    type: 'object',
    properties: {
      unit: {
        type: 'string',
        description: '车组号，例如“CR400BF-A-5057”“CR400BFA5066”，带不带连字符、有没有空格都可以。',
      },
    },
    required: ['unit'],
    additionalProperties: false,
  },
  async run(input): Promise<AssistantToolResult> {
    let result: RailwayEmuResult;
    try {
      result = await queryEmu({ unit: input.unit });
    } catch (error) {
      return {
        summary: error instanceof Error ? error.message : '车组查询失败，请稍后再试。',
        references: [],
      };
    }

    const unit = result.unit || input.unit.trim().toUpperCase();
    const sourceLabel =
      result.source === 'railgo' ? 'RailGo' : result.source === 'railre' ? 'rail.re' : '';
    const carParts = result.car
      ? [
          result.car.bureau,
          result.car.depot,
          result.car.model ? `车型 ${result.car.model}` : '',
        ].filter(Boolean)
      : [];
    const carText = carParts.length > 0 ? `配属：${carParts.join(' · ')}。` : '';
    const shown = result.rows.slice(0, 10);
    const rowText = shown
      .map((row) => `${row.date} ${row.trainNum}${row.coupling ? '（重联）' : ''}`)
      .join('；');
    const dutyText =
      rowText === ''
        ? ''
        : `近期担当：${rowText}${result.rows.length > shown.length ? ` 等 ${result.rows.length} 条` : ''}。`;

    let summary: string;
    if (result.rows.length > 0) {
      summary = [
        `${unit} 运用记录（${sourceLabel || 'RailGo'}）：共 ${result.rows.length} 条。`,
        carText,
        dutyText,
      ]
        .filter(Boolean)
        .join('\n');
    } else if (result.car) {
      summary = [`${unit} 的配属信息：`, carText, '近期暂无担当记录。'].filter(Boolean).join('\n');
    } else if (result.sawEmpty) {
      summary = `没查到车组「${input.unit.trim()}」。试试完整车组号（如 CR400BF-A-5057、CR400BFA5066）。`;
    } else {
      summary = '车组数据暂时取不到（RailGo / rail.re 都没有响应），稍后再试。';
    }

    const meta = [
      result.car?.bureau ? `配属 ${result.car.bureau}` : '',
      result.car?.depot ?? '',
      result.car?.model ? `车型 ${result.car.model}` : '',
      sourceLabel ? `数据 ${sourceLabel}` : '',
    ].filter(Boolean);

    return {
      summary,
      references: [
        {
          title: `${unit} 运用`,
          source: sourceLabel || '铁路车组',
          snippet: [carParts.join(' · '), `近期担当 ${result.rows.length} 条`]
            .filter(Boolean)
            .join(' · '),
          tone: 'schedule',
          context: [
            `车组：${unit}`,
            carParts.length > 0 ? `配属：${carParts.join(' · ')}` : '',
            dutyText || '近期担当：暂无',
          ]
            .filter(Boolean)
            .join('；'),
        },
      ],
      cards: [
        {
          type: 'list',
          title: `${unit} 运用`,
          eyebrow: `车组运用 · ${result.rows.length} 条`,
          meta,
          rows: result.rows.slice(0, 30).map((row) => ({
            label: row.date,
            detail: row.coupling ? '重联' : '',
            value: row.trainNum,
          })),
          footer: `数据：${sourceLabel || '铁路车组'} · 车次时刻可用 railway_train 查`,
        },
      ],
    };
  },
};

interface RailwayPrefixInput {
  query?: string;
}

const RAILWAY_PREFIX_USAGE =
  '用法：/字头 V 查看字头规则，/字头 G1 解读车次号；留空则列出全部已收录字头。';
const RAILWAY_PREFIX_UNKNOWN =
  '这个字头还没有收录，可能已改名（2026-11-25 后 T→N、K→V），以 12306 为准。';

/**
 * 车次字头：共享查询包的字头表（`loadPrefixBook` / `findPrefixEntry`）。
 *
 * 支持三种问法：留空列全部字头；单字母查字头规则；车次号（如 G1）解读所属字头。
 */
export const railwayPrefixTool: AssistantTool<RailwayPrefixInput> = {
  name: 'railway_prefix',
  scope: 'transit',
  title: '车次字头',
  description:
    '查询中国铁路车次字头的含义与编号规则（G 高速动车组、D 动车组、C 城际、V 快速等），或解读一个车次号属于哪个字头（如 G1、V547、Z21）。留空则列出全部已收录字头。不是车次时刻；查实时时刻请用 railway_train。',
  inputSchema: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: '字头（如“V”“G”）或车次号（如“G1”“V547”）；留空列出全部字头。',
      },
    },
    required: [],
    additionalProperties: false,
  },
  async run(input): Promise<AssistantToolResult> {
    const book = loadPrefixBook();
    const raw = (input.query ?? '').trim().toUpperCase().replace(/\s+/gu, '');

    // 不带参数：列出全部字头。
    if (!raw) {
      const lines = book.prefixes.map((item) => `${item.prefix} ${item.kind || '未分类'}`);
      const notes = book.notes.slice(0, 2);
      return {
        summary: [
          `车次字头共 ${book.prefixes.length} 个：${lines.join('、')}。`,
          ...notes,
          '可查单个字头（如“字头 V”）或用车次号解读（如“字头 G1”）。',
        ].join('\n'),
        references: [
          {
            title: '车次字头表',
            source: '中国铁路 12306 公告',
            snippet: `共 ${book.prefixes.length} 个字头`,
            tone: 'schedule',
            context: [`字头表：${lines.join('、')}`, ...notes].join('；'),
          },
        ],
        cards: [
          {
            type: 'list',
            title: '车次字头',
            eyebrow: `字头规则 · 共 ${book.prefixes.length} 个`,
            meta: ['规则：中国铁路 12306 公告'],
            rows: book.prefixes.map((item) => ({
              label: `${item.prefix} ${item.kind || '未分类'}`,
              detail: item.note,
              value: '',
            })),
            footer: '可查单个字头（如“字头 V”）或用车次号解读（如“字头 G1”）',
          },
        ],
      };
    }

    // 车次号（字母 + 数字）：解读所属字头。
    if (/^[A-Z]{1,2}\d{1,4}$/u.test(raw)) {
      const entry = findPrefixEntry(book, raw);
      if (!entry) {
        return {
          summary: `${RAILWAY_PREFIX_UNKNOWN}\n查询实时数据仍可发送“车次 ${raw}”。`,
          references: [],
        };
      }
      const notes = book.notes.slice(0, 2);
      return {
        summary: [
          `${raw} 属于 ${entry.prefix} 字头（${entry.kind || '未分类'}）：${entry.note}。`,
          ...notes,
        ].join('\n'),
        references: [
          {
            title: `${raw} · ${entry.prefix} 字头`,
            source: '中国铁路 12306 公告',
            snippet: `${entry.prefix} ${entry.kind || '未分类'}`,
            tone: 'schedule',
            context: [
              `车次：${raw}`,
              `字头：${entry.prefix}（${entry.kind || '未分类'}）`,
              `说明：${entry.note}`,
            ].join('；'),
          },
        ],
        cards: [
          {
            type: 'list',
            title: `${raw} · ${entry.prefix} 字头`,
            eyebrow: '车次号解读',
            meta: [`字头 ${entry.prefix}`, entry.kind].filter(Boolean),
            rows: [
              { label: '说明', detail: entry.note, value: '' },
              { label: '实时时刻', detail: '查询车次', value: `车次 ${raw}` },
            ],
            footer: '规则：中国铁路 12306 公告',
          },
        ],
      };
    }

    // 单字母：查该字头规则；两个字母视为未知字头（和机器人 /字头 一致）。
    if (/^[A-Z]$/u.test(raw)) {
      const entry = book.prefixes.find((item) => item.prefix === raw);
      if (!entry) {
        return { summary: RAILWAY_PREFIX_UNKNOWN, references: [] };
      }
      const notes = book.notes.slice(0, 2);
      return {
        summary: [`${entry.prefix} ${entry.kind || '字头'}：${entry.note}。`, ...notes].join('\n'),
        references: [
          {
            title: `${entry.prefix} 字头`,
            source: '中国铁路 12306 公告',
            snippet: `${entry.prefix} ${entry.kind || '未分类'}`,
            tone: 'schedule',
            context: [
              `字头：${entry.prefix}`,
              `类型：${entry.kind || '未分类'}`,
              `说明：${entry.note}`,
            ].join('；'),
          },
        ],
        cards: [
          {
            type: 'list',
            title: `${entry.prefix} ${entry.kind || '字头'}`,
            eyebrow: '字头规则',
            meta: [`字头 ${entry.prefix}`, entry.kind].filter(Boolean),
            rows: [
              { label: '说明', detail: entry.note, value: '' },
              { label: '实时时刻', detail: '查询车次', value: `车次 ${entry.prefix}1` },
            ],
            footer: '规则：中国铁路 12306 公告',
          },
        ],
      };
    }

    if (/^[A-Z]{2}$/u.test(raw)) {
      return { summary: RAILWAY_PREFIX_UNKNOWN, references: [] };
    }
    return { summary: RAILWAY_PREFIX_USAGE, references: [] };
  },
};

function stopsLength(model: { stops: unknown[] }): number {
  return model.stops.length;
}

function directionLabel(direction: string): string {
  return direction === 'arrival' ? '到达' : direction === 'all' ? '到发' : '出发';
}

function beijingNowParts(nowMs = Date.now()): { dateKey: string; clock: string } {
  const date = new Date(nowMs + 8 * 60 * 60 * 1000);
  return {
    dateKey: `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(
      date.getUTCDate(),
    ).padStart(2, '0')}`,
    clock: `${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')}`,
  };
}

function shiftDateKey(dateKey: string, days: number): string {
  const [year, month, day] = dateKey.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(
    date.getUTCDate(),
  ).padStart(2, '0')}`;
}

/** 北京时间日期 key；支持今天/明天/后天/YYYY-MM-DD。 */
function resolveRailwayDate(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  const now = Date.now();
  const beijing = new Date(now + 8 * 60 * 60 * 1000);
  const shift = (days: number) => {
    const date = new Date(beijing.getTime() + days * 24 * 60 * 60 * 1000);
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(
      date.getUTCDate(),
    ).padStart(2, '0')}`;
  };
  if (!text || /^今天|今日$/u.test(text)) {
    return shift(0);
  }
  if (/^明天|明日$/u.test(text)) {
    return shift(1);
  }
  if (/^后天$/u.test(text)) {
    return shift(2);
  }
  const relative = /^\+(\d{1,2})$/u.exec(text);
  if (relative) {
    return shift(Number(relative[1]));
  }
  if (/^\d{4}-\d{2}-\d{2}$/u.test(text)) {
    return text;
  }
  return shift(0);
}
