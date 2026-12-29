import type { AssistantIntentResult } from './intent';

/**
 * 问一问的按群范围。
 *
 * 网页 `/ask` 不传 capabilities，所有范围都开着；QQ 群聊由机器人按群配置传入，
 * 服务端在检索和模型调用之前就能拦截被关闭的范围，不产生检索和 token 成本。
 *
 * 范围按两个来源分组：
 * - 「临东服」：临东服务器（虚构世界）的资料、公交、公告与地图；
 * - 「现实」：中国铁路、真实城市天气、OpenMap 地铁与真实城市事实。
 * 通用问答单列，不属于临东服。
 */
export type AssistantScope =
  'basics' | 'server' | 'transit' | 'operations' | 'map' | 'reality' | 'general';

export interface AssistantCapabilities {
  server: boolean;
  transit: boolean;
  operations: boolean;
  map: boolean;
  reality: boolean;
  general: boolean;
}

export const assistantScopeLabels: Record<AssistantScope, string> = {
  basics: '使用说明',
  server: '临东服资料',
  transit: '公交与线路',
  operations: '公告与运营',
  map: '地图与地点',
  reality: '现实查询',
  general: '通用问答',
};

/** 可被群配置开关的能力位；basics（使用说明）始终开放，不在这里。 */
export type AssistantCapabilityKey = Exclude<AssistantScope, 'basics'>;

export const assistantCapabilityKeys = [
  'server',
  'transit',
  'operations',
  'map',
  'reality',
  'general',
] as const satisfies readonly AssistantCapabilityKey[];

/** 「临东服」范围组：机器人 `/模块 关 临东服` 只批量关闭这四个范围。 */
export const lindongAssistantScopes = [
  'server',
  'transit',
  'operations',
  'map',
] as const satisfies readonly AssistantCapabilityKey[];

/** 「现实」范围组：中国铁路、真实城市天气、OpenMap 地铁与真实城市事实。 */
export const realityAssistantScopes = [
  'reality',
] as const satisfies readonly AssistantCapabilityKey[];

export interface AssistantScopeGroup {
  id: 'lindong' | 'reality' | 'general';
  label: string;
  scopes: readonly AssistantCapabilityKey[];
}

/** 范围分组；机器人帮助文案、`/模块` 批量开关和范围提示词共用这一份口径。 */
export const assistantScopeGroups: readonly AssistantScopeGroup[] = [
  { id: 'lindong', label: '临东服', scopes: lindongAssistantScopes },
  { id: 'reality', label: '现实', scopes: realityAssistantScopes },
  { id: 'general', label: '通用问答', scopes: ['general'] },
];

/**
 * 兼容旧版机器人：字段缺失或不是布尔值时不启用范围控制。
 *
 * `reality` 是后加的能力位。旧版机器人把铁路工具算在「公交与线路」范围里，
 * 请求里没有 `reality` 字段时取 `transit` 的值，保持旧版的启停行为；
 * 新机器人显式传 `reality` 后以它为准。
 */
export function normalizeAssistantCapabilities(value: unknown): AssistantCapabilities | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const capabilities: AssistantCapabilities = {
    server: true,
    transit: true,
    operations: true,
    map: true,
    reality: true,
    general: true,
  };
  let seen = false;
  for (const key of assistantCapabilityKeys) {
    if (typeof record[key] === 'boolean') {
      capabilities[key] = record[key] as boolean;
      seen = true;
    }
  }
  if (typeof record.reality !== 'boolean' && typeof record.transit === 'boolean') {
    capabilities.reality = capabilities.transit;
  }
  return seen ? capabilities : undefined;
}

export function allowedScopesFor(capabilities: AssistantCapabilities): AssistantScope[] {
  return ['basics', ...assistantCapabilityKeys.filter((key) => capabilities[key] === true)];
}

/** 未传范围（网页、私聊、MCP）和只关部分临东服模块都保留原有站内能力。 */
export function isLindongDisabled(allowedScopes?: readonly AssistantScope[]): boolean {
  return Boolean(
    allowedScopes && !lindongAssistantScopes.some((key) => allowedScopes.includes(key)),
  );
}

/**
 * 意图 → 范围。返回 undefined 表示不参与范围控制（例如账号类问题交给原有预检）。
 */
export function scopeForIntent(intent: AssistantIntentResult): AssistantScope | undefined {
  switch (intent.intent) {
    case 'public_info':
      switch (intent.reasonCode) {
        case 'public_info.transit':
          return 'transit';
        case 'public_info.operations':
          return 'operations';
        // 旧版分析结果里天气走独立的 reasonCode；旧映射同样归到现实查询。
        case 'public_info.reality':
        case 'public_info.weather':
          return 'reality';
        case 'public_info.place':
        case 'public_info.place_nearby':
        case 'public_info.page_anchor':
        case 'public_info.navigation_destination_nearby':
        case 'public_info.map':
          return 'map';
        case 'public_info.wiki':
          return 'server';
        default:
          return undefined;
      }
    case 'route':
      return intent.needsAccount ? undefined : 'transit';
    // 导航页状态/动作与导航页附近锚点只在网页导航页出现，归到地图范围。
    case 'navigation_status':
      return 'map';
    case 'nearby':
      return intent.reasonCode.startsWith('nearby.navigation') ? 'map' : undefined;
    case 'server_status':
      return 'server';
    case 'site_help':
    case 'smalltalk':
    case 'feedback':
      return 'basics';
    case 'unknown':
      return 'general';
    default:
      return undefined;
  }
}

export interface AssistantScopePrecheck {
  text: string;
  reasonCode: string;
}

/**
 * 命中已关闭范围时返回固定文案；调用方应在检索之前短路。
 * - 除通用问答外的范围：低置信度不拦，避免把正常问题误判成别的范围；
 * - 通用问答（unknown）的置信度天然是 low，只在没有历史时拦，追问继承上文。
 */
export function buildAssistantScopePrecheck({
  result,
  capabilities,
  hasHistory = false,
}: {
  result: AssistantIntentResult;
  capabilities?: AssistantCapabilities;
  hasHistory?: boolean;
}): AssistantScopePrecheck | null {
  if (!capabilities) {
    return null;
  }
  let scope = scopeForIntent(result);
  // 通常由账号预检处理；整组关闭时不应再引导绑定、定位或查询玩家身份。
  if (!scope && isLindongDisabled(allowedScopesFor(capabilities))) {
    if (result.intent === 'identity') scope = 'server';
    if (result.intent === 'nearby' || result.intent === 'self_location') scope = 'map';
    if (result.intent === 'route' || result.reasonCode === 'public_info.ticket_purchase') {
      scope = 'transit';
    }
  }
  if (!scope || scope === 'basics') {
    return null;
  }
  if (scope === 'general') {
    // unknown 的置信度天然是 low；只有没有历史、确实像通用提问时才拦。
    if (hasHistory) {
      return null;
    }
  } else if (result.confidence === 'low') {
    return null;
  }
  if (capabilities[scope] !== false) {
    return null;
  }
  const label = assistantScopeLabels[scope];
  const subject = label.endsWith('问答') ? label : `「${label}」问答`;
  return {
    text: `本群未开启${subject}。群主或管理员可以 @我 发送 /模块 开启。`,
    reasonCode: `group_scope.${scope}_disabled`,
  };
}

/** 整组范围都被关闭时，提示词里额外点明分组口径（目前只有临东服是多范围组）。 */
function findFullyClosedScopeGroups(capabilities: AssistantCapabilities): AssistantScopeGroup[] {
  return assistantScopeGroups.filter(
    (group) =>
      group.scopes.length > 1 && group.scopes.every((scope) => capabilities[scope] === false),
  );
}

/** 提示词里的范围声明；全部开启时不额外增加内容。 */
export function buildAssistantScopePrompt(capabilities?: AssistantCapabilities): string {
  if (!capabilities) {
    return '';
  }
  const disabled = assistantCapabilityKeys.filter((key) => capabilities[key] === false);
  if (disabled.length === 0) {
    return '';
  }
  const enabledLabels = allowedScopesFor(capabilities).map((scope) => assistantScopeLabels[scope]);
  const fullyClosedGroups = findFullyClosedScopeGroups(capabilities);
  // 整组关闭时不逐一列出子能力，避免模型在自我介绍里复述它们。
  const disabledLabels = disabled
    .filter((key) => !fullyClosedGroups.some((group) => group.scopes.includes(key)))
    .map((key) => assistantScopeLabels[key]);
  return [
    `本群只开放以下问一问范围：${enabledLabels.join('、')}。`,
    fullyClosedGroups.length && capabilities.reality
      ? '现实查询包括中国铁路、真实城市天气和地铁信息。'
      : '',
    disabledLabels.length ? `${disabledLabels.join('、')}在本群未开启。` : '',
    fullyClosedGroups.length > 0
      ? `${fullyClosedGroups.map((group) => `「${group.label}」`).join('、')}整组范围在本群都未开启。`
      : '',
    '属于未开启范围的问题，直接说明本群未开启该范围，不要用常识、推测或别处的资料代答。',
  ].join('');
}
