import { materialTemplatesTool, wikiSearchTool } from './content';
import { metroLineTool, metroStationTool } from './metro';
import { poiNoticesTool, serviceNoticesTool } from './notices';
import { alongLinePlacesTool, nearbyPlacesTool, searchPlacesTool } from './places';
import { planNavigationTool, planRouteTool } from './routes';
import {
  railwayBigscreenTool,
  railwayEmuTool,
  railwayPrefixTool,
  railwayStationTool,
  railwayTrainTool,
} from './railway';
import { operationDetailTool, queryTravelSchedulesTool, searchSiteContentTool } from './site';
import { searchReleaseNotesTool } from './release-notes';
import { serverStatusTool } from './server-status';
import {
  journeyPlanTool,
  lineTimetableTool,
  networkHealthTool,
  searchTransitTool,
} from './transit';
import { weatherCurrentTool } from './weather';
import {
  AssistantToolInputError,
  emptyToolResult,
  type AssistantTool,
  type AssistantToolResult,
  type AssistantToolRunContext,
  type ToolInputSchema,
} from './types';
import { isLindongDisabled, type AssistantScope } from '../scope';

export type {
  AssistantStationCard,
  AssistantTool,
  AssistantToolCard,
  AssistantToolNavigationContext,
  AssistantToolReference,
  AssistantToolResult,
  AssistantToolRunContext,
  ToolInputSchema,
} from './types';

/**
 * 问一问与 MCP 共用同一份只读工具清单。
 * 新增能力时只在这里注册一次，两端自动同步。
 */
export const assistantTools: AssistantTool<never>[] = [
  searchPlacesTool,
  searchTransitTool,
  nearbyPlacesTool,
  alongLinePlacesTool,
  lineTimetableTool,
  journeyPlanTool,
  planRouteTool,
  planNavigationTool,
  poiNoticesTool,
  serviceNoticesTool,
  networkHealthTool,
  wikiSearchTool,
  materialTemplatesTool,
  searchSiteContentTool,
  searchReleaseNotesTool,
  operationDetailTool,
  queryTravelSchedulesTool,
  serverStatusTool,
  railwayStationTool,
  railwayTrainTool,
  railwayBigscreenTool,
  railwayEmuTool,
  railwayPrefixTool,
  weatherCurrentTool,
  metroStationTool,
  metroLineTool,
];

const maximumSummaryLength = 4000;

export interface AssistantToolRunOutcome {
  tool: AssistantTool<never>;
  result: AssistantToolResult;
  isError: boolean;
}

export function getAssistantTool(name: string): AssistantTool<never> | undefined {
  return assistantTools.find((tool) => tool.name === name);
}

/** 未登录用户调用外部接口工具时的固定提示；不透露上游接口与 Key 细节。 */
const loginRequiredToolMessage =
  '这个工具会调用第三方数据接口，仅登录雨城通（临东通）后可用；请先登录网页版问一问再试。';

function inToolScope(tool: AssistantTool<never>, allowedScopes?: AssistantScope[]) {
  if (!allowedScopes) return true;
  // 常开的「使用说明」不等于站内检索权限。整组关闭后，只有现实工具有独立数据源。
  if (isLindongDisabled(allowedScopes) && tool.scope !== 'reality') return false;
  return !tool.scope || allowedScopes.includes(tool.scope);
}

function visibleToolsFor(authenticated: boolean, allowedScopes?: AssistantScope[]) {
  return assistantTools.filter(
    (tool) => (authenticated || !tool.requiresAuth) && inToolScope(tool, allowedScopes),
  );
}

/** 统一的工具执行入口：校验参数、捕获异常，确保问一问的流不会被打断。 */
export async function runAssistantTool(
  name: string,
  rawInput: unknown,
  context: AssistantToolRunContext,
): Promise<AssistantToolRunOutcome> {
  const tool = getAssistantTool(name);
  if (!tool) {
    const names = visibleToolsFor(context.authenticated, context.allowedScopes).map(
      (item) => item.name,
    );
    return {
      tool: unknownTool(name),
      result: emptyToolResult(`没有名为“${name}”的工具。可用工具：${names.join('、') || '无'}。`),
      isError: true,
    };
  }
  // 外部接口工具只对登录用户开放：即使模型绕过注册表直接发起调用，也在执行前拦截。
  if (tool.requiresAuth && !context.authenticated) {
    return {
      tool,
      result: emptyToolResult(loginRequiredToolMessage),
      isError: true,
    };
  }
  if (!inToolScope(tool, context.allowedScopes)) {
    return {
      tool,
      result: emptyToolResult('本群未开启这个范围的问答，无法调用对应的工具。'),
      isError: true,
    };
  }

  try {
    const input = normalizeToolInput(tool, rawInput);
    const result = await tool.run(input as never, context);
    return {
      tool,
      result: {
        summary: result.summary.slice(0, maximumSummaryLength),
        references: result.references.slice(0, 20),
        ...(result.cards?.length ? { cards: result.cards.slice(0, 4) } : {}),
      },
      isError: false,
    };
  } catch (error) {
    const message =
      error instanceof AssistantToolInputError
        ? error.message
        : error instanceof Error
          ? error.message
          : '工具执行失败。';
    return {
      tool,
      result: emptyToolResult(`${tool.title}执行失败：${message}`),
      isError: true,
    };
  }
}

/**
 * 路线规划类工具在导航页的补充说明。
 * 路线工具本身仍然只用于出发前规划；导航中的“还有多远/下个路口/是否偏航”等状态问题
 * 先依据本轮“当前导航”上下文回答，不能因为“下个路口”就重新规划路线。
 */
const navigationPlanningToolNote =
  '路线导航中（页面提供了“当前导航”上下文时），用户问“还有多远/下一段/下个路口/是否走反或偏航/终点在哪/播报关了吗”等状态问题时，先依据当前导航上下文回答，不要用本工具重新规划；只有出发前规划或用户明确要求规划一条新路线时才使用本工具。';

function describeToolForModel(tool: AssistantTool<never>): string {
  if (tool.name === 'plan_route' || tool.name === 'plan_navigation') {
    return `${tool.description}${navigationPlanningToolNote}`;
  }
  return tool.description;
}

/**
 * OpenAI 兼容的 function calling 定义。
 * - preferredNames：意图层给出的工具优先排在前面；
 * - allowedScopes：按群范围过滤，不传表示不限制（网页与 MCP）；
 * - authenticated：是否已登录；未登录时过滤掉 `requiresAuth` 工具。
 *   默认 true 只为兼容既有内部调用，运行时入口必须显式传值。
 */
export function buildOpenAiToolDefinitions(
  preferredNames: string[] = [],
  allowedScopes?: AssistantScope[],
  authenticated = true,
) {
  const preferred = new Set(preferredNames);
  const ordered = visibleToolsFor(authenticated, allowedScopes).sort(
    (left, right) => Number(preferred.has(right.name)) - Number(preferred.has(left.name)),
  );
  return ordered.map((tool) => ({
    type: 'function' as const,
    function: {
      name: tool.name,
      description: describeToolForModel(tool),
      parameters: tool.inputSchema,
    },
  }));
}

/** MCP tools/list 的定义，标注只读，客户端可以据此跳过确认。 */
export function buildMcpToolDefinitions(authenticated = true) {
  return assistantTools
    .filter((tool) => authenticated || !tool.requiresAuth)
    .map((tool) => ({
      name: tool.name,
      title: tool.title,
      description: tool.description,
      inputSchema: tool.inputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    }));
}

/** 给系统提示词用的工具清单；模型不支持 function calling 时也能看懂有哪些能力。 */
export function buildAssistantToolPrompt(
  authenticated = true,
  allowedScopes?: AssistantScope[],
): string {
  const visibleTools = visibleToolsFor(authenticated, allowedScopes);
  if (visibleTools.length === 0) {
    return '';
  }

  return [
    '可用工具（只读）：',
    ...visibleTools.map((tool) => `- ${tool.name}：${describeToolForModel(tool)}`),
  ].join('\n');
}

function unknownTool(name: string): AssistantTool<never> {
  return {
    name,
    title: '未知工具',
    description: '',
    inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
    run: async () => emptyToolResult(''),
  };
}

function normalizeToolInput(tool: AssistantTool<never>, raw: unknown): Record<string, unknown> {
  if (raw === undefined || raw === null) {
    if (tool.inputSchema.required.length > 0) {
      throw new AssistantToolInputError(
        `${tool.name} 缺少必填参数：${tool.inputSchema.required.join('、')}。`,
      );
    }
    return {};
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AssistantToolInputError(`${tool.name} 的参数必须是 JSON 对象。`);
  }

  const source = raw as Record<string, unknown>;
  const result: Record<string, unknown> = {};

  for (const [key, schema] of Object.entries(tool.inputSchema.properties)) {
    const value = source[key];
    if (value === undefined || value === null) {
      if (tool.inputSchema.required.includes(key)) {
        throw new AssistantToolInputError(`${tool.name} 缺少必填参数：${key}。`);
      }
      continue;
    }

    switch (schema.type) {
      case 'string': {
        const text = typeof value === 'string' ? value.trim() : '';
        if (!text) {
          if (tool.inputSchema.required.includes(key)) {
            throw new AssistantToolInputError(`${tool.name} 的参数 ${key} 不能为空。`);
          }
          continue;
        }
        if (schema.enum && !schema.enum.includes(text)) {
          throw new AssistantToolInputError(
            `${tool.name} 的参数 ${key} 只能是：${schema.enum.join('、')}。`,
          );
        }
        result[key] = text.slice(0, 500);
        break;
      }
      case 'number':
      case 'integer': {
        const numeric = typeof value === 'number' ? value : Number(value);
        if (!Number.isFinite(numeric)) {
          throw new AssistantToolInputError(`${tool.name} 的参数 ${key} 必须是数字。`);
        }
        const clamped = Math.min(
          schema.maximum ?? Number.POSITIVE_INFINITY,
          Math.max(schema.minimum ?? Number.NEGATIVE_INFINITY, numeric),
        );
        result[key] = schema.type === 'integer' ? Math.round(clamped) : clamped;
        break;
      }
      case 'boolean': {
        if (typeof value !== 'boolean') {
          throw new AssistantToolInputError(`${tool.name} 的参数 ${key} 必须是布尔值。`);
        }
        result[key] = value;
        break;
      }
      case 'array': {
        const list = Array.isArray(value)
          ? value
          : typeof value === 'string'
            ? value.split(/[,，、]/u)
            : undefined;
        if (!list) {
          throw new AssistantToolInputError(`${tool.name} 的参数 ${key} 必须是数组。`);
        }
        result[key] = list
          .filter((item): item is string => typeof item === 'string')
          .map((item) => item.trim())
          .filter(Boolean)
          .slice(0, 10);
        break;
      }
    }
  }

  return result;
}

/** 供校验脚本检查工具定义自身的一致性。 */
export function assertToolSchema(schema: ToolInputSchema): string[] {
  const issues: string[] = [];
  for (const key of schema.required) {
    if (!(key in schema.properties)) {
      issues.push(`必填参数 ${key} 没有在 properties 中声明`);
    }
  }
  for (const [key, property] of Object.entries(schema.properties)) {
    if (!property.description) {
      issues.push(`参数 ${key} 缺少 description`);
    }
  }
  return issues;
}
