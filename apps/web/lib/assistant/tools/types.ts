import type { LocaleCode } from '@yct/contracts';
import type { AssistantReference } from '../retrieval';
import type { AssistantScope } from '../scope';

/** 工具产出的引用不需要编号，由调用方（问一问或 MCP）统一分配。 */
export type AssistantToolReference = Omit<AssistantReference, 'id'>;

/**
 * 工具返回的结构化卡片。网页问一问通过 SSE 原样下发给前端渲染；
 * 与 ```ui 指令不同，卡片数据由工具确定，不依赖模型输出 JSON。
 */
export interface AssistantStationCard {
  type: 'station';
  name: string;
  code: string;
  pinyin: string;
  short: string;
  city: string;
  cityCode: string;
  province: string;
  bureau: string;
  tmis: string;
  sameCityCount: number;
  sameCityName: string;
  source: string;
  snapshotVersion: string;
}

export interface AssistantTrainCard {
  type: 'train';
  trainCode: string;
  date: string;
  from: string;
  to: string;
  depart: string;
  arrive: string;
  trainType: string;
  carType: string;
  runner: string;
  source: string;
  delaysKnown: boolean;
  stops: Array<{
    station: string;
    arrive: string;
    depart: string;
    stopTime: number;
    delay: string;
  }>;
}

export interface AssistantBoardCard {
  type: 'board';
  stationName: string;
  stationCode: string;
  date: string;
  direction: 'departure' | 'arrival' | 'all';
  total: number;
  source: string;
  rows: Array<{
    time: string;
    trainCode: string;
    kind: 'departure' | 'arrival';
    otherStation: string;
    platform: string;
    status: string;
    tone: string;
  }>;
}

/**
 * 天气卡片：当前实况 + 多日预报 + 预警 + 昨日。
 * 数据来自共享包 @yct/weather-query，与 QQ 机器人 /天气 共用同一份查询结果。
 */
export interface AssistantWeatherCard {
  type: 'weather';
  /** 完整地点标题，例如「上海市浦东新区」「辽宁省沈阳市铁西区」。 */
  place: string;
  /** 查询命中的「省+市」，例如「辽宁沈阳」；同省同名区县靠它区分，网页卡暂不单独展示。 */
  regionLabel: string;
  /** 更新时间，例如「11-17 20:00更新」；wttr.in 来源为空串。 */
  updatedAt: string;
  /** 数据来源说明，例如「高德天气」「wttr.in」。 */
  source: string;
  current: {
    /** 温度字符串，例如「15」；拿不到时为「--」。 */
    temp: string;
    condition: string;
    /** 体感温度；高德没有该字段，为空串。 */
    feels: string;
    /** 湿度百分比数值；未知为空串。 */
    humidity: string;
    /** 风描述，例如「西北风 ≤3级」「风 11 km/h」。 */
    wind: string;
  };
  /** 今天起最多 5 天（工具按入参 days 截取）。 */
  days: Array<{
    label: string;
    low: string;
    high: string;
    condition: string;
  }>;
  /** 按地点过滤后的气象预警；没有预警时为空数组。 */
  alerts: Array<{
    title: string;
    /** 蓝色 / 黄色 / 橙色 / 红色；无级别时为空串。 */
    level: string;
    type: string;
    issuedAt: string;
  }>;
  /** Open-Meteo 昨日天气；取不到时省略。 */
  yesterday?: {
    low: string;
    high: string;
    condition: string;
  };
}

/**
 * 通用列表卡：轻量结构化结果（车组近期担当、车次字头等）。
 * 每行三列：label（左侧主信息）/ detail（中间补充）/ value（右侧数值）。
 */
export interface AssistantListCard {
  type: 'list';
  title: string;
  /** 副标题，例如「车组运用 · 共 12 条」「车次字头 · 共 13 个」。 */
  eyebrow: string;
  /** 顶部元信息，一行一条（配属、数据来源等）。 */
  meta: string[];
  rows: Array<{ label: string; detail: string; value: string }>;
  footer: string;
}

export type AssistantToolCard =
  | AssistantStationCard
  | AssistantTrainCard
  | AssistantBoardCard
  | AssistantWeatherCard
  | AssistantListCard;

/**
 * 传入只读工具的导航上下文子集：`/map/navigate` 页面的本轮导航快照。
 * 只用于 `nearby_places` 的 `current`/`destination` 锚点等只读计算；
 * 不用于授权，也不包含他人位置；QQ/MCP 不会传入。
 */
export interface AssistantToolNavigationContext {
  phase: 'prepare' | 'running' | 'paused' | 'arrived';
  simulated: boolean;
  mode: 'walk' | 'taxi';
  currentRoadLabel?: string;
  origin: { label: string; coordinate: [number, number] };
  destination: { label: string; coordinate: [number, number] };
  position?: {
    x: number;
    z: number;
    observedAt: string;
    ageSeconds: number;
    presence?: 'online' | 'offline';
    stale?: boolean;
    source: 'live' | 'simulated';
  };
}

export interface AssistantToolRunContext {
  locale: LocaleCode;
  pathname?: string;
  /** 仅在意图层确认需要本人位置时传入；供“从我这里出发”的路线工具使用。 */
  currentLocation?: { playerName: string; x: number; z: number };
  /**
   * 仅 `/map/navigate` 导航页传入（来自已归一的 page.navigation）。
   * 供 `nearby_places` 用导航当前位置/终点做锚点；不是授权依据。
   */
  navigation?: AssistantToolNavigationContext;
  /** 按群范围过滤后的允许范围；MCP 不传，表示不限制。 */
  allowedScopes?: AssistantScope[];
  /**
   * 当前请求是否已登录雨城通（临东通）。
   * 工具会调用第三方 / 外部接口时（`requiresAuth`），未登录一律拒绝执行。
   */
  authenticated: boolean;
}

export interface AssistantToolResult {
  /** 给模型直接阅读的纯文本结论。 */
  summary: string;
  references: AssistantToolReference[];
  /** 可选的结构化卡片；问一问前端直接渲染，MCP 忽略。 */
  cards?: AssistantToolCard[];
}

export interface ToolInputProperty {
  type: 'string' | 'number' | 'integer' | 'boolean' | 'array';
  description: string;
  enum?: string[];
  items?: { type: 'string' };
  minimum?: number;
  maximum?: number;
  default?: string | number | boolean;
}

/** 标准 JSON Schema 子集；同一份定义同时给 function calling 与 MCP 使用。 */
export interface ToolInputSchema {
  type: 'object';
  properties: Record<string, ToolInputProperty>;
  required: string[];
  additionalProperties: false;
}

export interface AssistantTool<Input extends object = Record<string, unknown>> {
  name: string;
  title: string;
  description: string;
  /** 按群范围；不填表示任何范围都可用。 */
  scope?: AssistantScope;
  /**
   * 工具会调用第三方 / 外部接口（天气、高德等），仅登录用户可用。
   * 未登录时注册表不暴露该工具，直接调用会被 `runAssistantTool` 拒绝。
   */
  requiresAuth?: boolean;
  inputSchema: ToolInputSchema;
  run(input: Input, context: AssistantToolRunContext): Promise<AssistantToolResult>;
}

export class AssistantToolInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AssistantToolInputError';
  }
}

export function emptyToolResult(summary: string): AssistantToolResult {
  return { summary, references: [] };
}
