import {
  formatMapRoutePlanSummary,
  MapRoutePlanError,
  planMapNavigation,
  planMapRoute,
  type MapNavigationPlanResult,
  type MapRoutePlanRequest,
} from '../../map-route-plan/service';
import {
  formatRoutePlanDistance,
  formatRoutePlanMinutes,
  type RouteTransportMode,
} from '../../map-route-plan';
import {
  emptyToolResult,
  type AssistantTool,
  type AssistantToolResult,
  type AssistantToolRunContext,
} from './types';

interface PlanRouteInput {
  origin?: string;
  destination: string;
  originId?: string;
  destinationId?: string;
  modes?: string[];
  limit?: number;
  time?: string;
  timeMode?: 'departure' | 'arrival';
  /** 省略 origin 或 origin 写“我的位置”时，用当前账号最后记录位置作为起点。 */
  useCurrentLocation?: boolean;
}

const routeTransportModes = new Set<RouteTransportMode>([
  'walk',
  'taxi',
  'bus',
  'metro',
  'tram',
  'coach',
  'ferry',
  'railway',
]);

const currentLocationAliases = /^(我的位置|当前位置|我这里|我这|我)$/u;

interface RouteEndpointFields {
  origin?: string;
  destination: string;
  originId?: string;
  destinationId?: string;
  useCurrentLocation?: boolean;
}

/** 路线规划与逐向导航共用端点解析，保持“我的位置”和地点 ID 的口径一致。 */
function resolveRouteEndpoints(
  input: RouteEndpointFields,
  context: AssistantToolRunContext,
):
  | {
      ok: true;
      origin: MapRoutePlanRequest['origin'];
      destination: MapRoutePlanRequest['destination'];
    }
  | { ok: false; message: string } {
  const originText = input.origin?.trim() ?? '';
  const useCurrentLocation =
    input.useCurrentLocation === true || !originText || currentLocationAliases.test(originText);
  const currentLocation = context.currentLocation;
  if (useCurrentLocation && !currentLocation) {
    return {
      ok: false,
      message:
        '没有查到你的最后记录位置，无法以“我的位置”为起点规划路线。请进入服务器后稍等片刻，或改用具体地点作为起点。',
    };
  }
  return {
    ok: true,
    origin: useCurrentLocation
      ? {
          coordinate: [currentLocation!.x, currentLocation!.z],
          label: '我的位置',
        }
      : {
          name: originText,
          markerId: input.originId,
        },
    destination: {
      name: input.destination,
      markerId: input.destinationId,
    },
  };
}

/** 路线规划/导航失败时给模型的可读提示（含地点候选）。 */
function formatMapRouteError(error: MapRoutePlanError): string {
  const candidateText =
    error.candidates.length > 0
      ? `\n候选地点：${error.candidates
          .map(
            (candidate) =>
              `${candidate.label}${candidate.categoryId ? `（${candidate.categoryId}）` : ''}${
                candidate.id ? `［${candidate.id}］` : ''
              }`,
          )
          .join('、')}`
      : '';
  return `${error.message}${candidateText}`;
}

/**
 * 地点到地点的地图路线规划。
 * 与 plan_journey 的分工：plan_journey 按班次时刻表算站点换乘，plan_route 复用地图道路与线路图算实际走法。
 */
export const planRouteTool: AssistantTool<PlanRouteInput> = {
  name: 'plan_route',
  scope: 'transit',
  title: '地图路线规划',
  description:
    '规划两个地图地点之间的步行、打车和公共交通路线，返回耗时、距离、票价、换乘次数、到发时刻与文字步骤。可按指定出发时刻（timeMode=departure）或期望到达时刻（timeMode=arrival）结合已发布班次与线路发车时刻规划；适合“从A到B怎么走”“打车多久”“几点前到怎么坐车”这类问题；站点间的班次换乘请用 plan_journey。省略 origin 或 origin 写“我的位置”时，使用提问者账号最后记录的位置作为起点（仅在该账号已绑定并验证时可用）。小区、楼栋等区域或建筑也可以直接作为起终点；其中可逐向导航的单一步行或打车方案会在返回资料里附带模拟导航链接（按估算速度演示，不读取或跟随玩家实时位置）。',
  inputSchema: {
    type: 'object',
    properties: {
      origin: { type: 'string', description: '起点地点名称，例如“中心站”“尚瑞超市”。' },
      destination: { type: 'string', description: '终点地点名称。' },
      originId: {
        type: 'string',
        description: '起点地点 ID；已知 ID 时优先使用，可避免重名歧义。',
      },
      destinationId: { type: 'string', description: '终点地点 ID。' },
      modes: {
        type: 'array',
        description:
          '允许的交通方式，可选 walk、taxi、bus、metro、tram、coach、ferry、railway；留空默认步行+公交+地铁+有轨电车。',
        items: { type: 'string' },
      },
      limit: { type: 'number', description: '返回方案数，默认 5。', minimum: 1, maximum: 10 },
      time: {
        type: 'string',
        description: '出行时刻，格式 HH:mm；留空表示当前时刻。',
      },
      timeMode: {
        type: 'string',
        enum: ['departure', 'arrival'],
        description: '时间口径：departure 表示出发时间，arrival 表示期望到达时间。',
      },
      useCurrentLocation: {
        type: 'boolean',
        description: '为 true 时用提问者账号最后记录的位置作为起点；也可以直接省略 origin。',
      },
    },
    required: ['destination'],
    additionalProperties: false,
  },
  async run(input, context): Promise<AssistantToolResult> {
    const modes = (input.modes ?? []).filter((mode): mode is RouteTransportMode =>
      routeTransportModes.has(mode as RouteTransportMode),
    );
    const endpoints = resolveRouteEndpoints(input, context);
    if (!endpoints.ok) {
      return emptyToolResult(endpoints.message);
    }
    const request: MapRoutePlanRequest = {
      origin: endpoints.origin,
      destination: endpoints.destination,
      modes: modes.length > 0 ? modes : undefined,
      locale: context.locale,
      limit: input.limit,
      time: input.time,
      timeMode: input.timeMode,
    };

    try {
      const result = await planMapRoute(request);
      return {
        summary: formatMapRoutePlanSummary(result),
        references: result.options.slice(0, 3).flatMap((option) => {
          const references: AssistantToolResult['references'] = [
            {
              title: `${result.origin.label} → ${result.destination.label} · ${option.title}`,
              source: '路线规划',
              href: option.mapUrl,
              asOf: result.asOf,
              tone: 'route',
              snippet: [
                option.summary,
                `约 ${option.estimatedMinutes} 分钟`,
                `换乘 ${option.transferCount} 次`,
                option.steps.length > 0
                  ? option.steps.map((step) => step.label).join(' → ')
                  : undefined,
              ]
                .filter(Boolean)
                .join(' · '),
            },
          ];
          if (option.navigationUrl) {
            references.push({
              title: `${result.origin.label} → ${result.destination.label} · ${option.title} · 模拟导航`,
              source: '路线导航',
              href: option.navigationUrl,
              asOf: result.asOf,
              tone: 'route',
              snippet:
                '按已规划路线和估算速度演示整段行程，提供逐步指引与语音播报；不会读取或跟随玩家实时位置。',
            });
          }
          return references;
        }),
      };
    } catch (error) {
      if (error instanceof MapRoutePlanError) {
        return emptyToolResult(formatMapRouteError(error));
      }
      throw error;
    }
  },
};

interface PlanNavigationInput {
  origin?: string;
  destination: string;
  originId?: string;
  destinationId?: string;
  /** 只支持单一路面方式：walk 步行（默认）或 taxi 打车。 */
  mode?: 'walk' | 'taxi';
  useCurrentLocation?: boolean;
}

/** 逐向导航摘要：按子段列出道路与动作点，供模型直接转述；不渲染网页端的语音/视角状态。 */
export function formatNavigationPlanSummary(result: MapNavigationPlanResult): string {
  const modeLabel = result.mode === 'taxi' ? '打车' : '步行';
  const lines = [
    `${result.origin.label} → ${result.destination.label} · ${result.title}（${modeLabel}，约 ${result.estimatedMinutes} 分钟，${formatRoutePlanDistance(result.estimatedDistance)}）：`,
    '说明：这是模拟导航，按估算速度演示整段行程，不读取或跟随玩家实时位置；以下为逐向指引。',
  ];
  if (result.navigation.legs.length === 0) {
    lines.push('这次方案没有可用的导航子段。');
    return lines.join('\n');
  }
  result.navigation.legs.forEach((leg, legIndex) => {
    const legLabel = leg.label || (leg.mode === 'taxi' ? '打车' : '步行');
    const legMinutes = Math.max(1, Math.round(leg.durationSeconds / 60));
    lines.push(
      `${legIndex + 1}. ${legLabel}：${leg.startLabel} → ${leg.endLabel}（${formatRoutePlanDistance(leg.distance)}，${formatRoutePlanMinutes(legMinutes)}${leg.initialRoadLabel ? `，初始沿${leg.initialRoadLabel}` : ''}）`,
    );
    const actions = leg.actions.slice(0, 12);
    for (const action of actions) {
      lines.push(`   - ${action.label}`);
    }
    if (leg.actions.length > actions.length) {
      lines.push(`   - …另有 ${leg.actions.length - actions.length} 个动作，可在网页导航页查看`);
    }
  });
  return lines.join('\n');
}

/**
 * 路线逐向导航（单一步行/打车方案）。
 * 复用 plan_route 的端点解析与规划，再由 planMapNavigation 取完整的动作点与距离；
 * 公交、地铁等换乘方案不提供逐向导航，仍走 plan_route / plan_journey。
 */
export const planNavigationTool: AssistantTool<PlanNavigationInput> = {
  name: 'plan_navigation',
  scope: 'transit',
  title: '路线逐向导航',
  description:
    '为一段步行或打车路线生成逐向导航指令：按子段列出道路、转弯/直行、上下车点与到达提示，并返回模拟导航链接。适合“从A走到B经过哪些路口”“在哪个路口转弯”“步行路线怎么走”这类问题。只支持整条路线都沿道路的单纯步行或打车方案；公交、地铁、班车换乘请用 plan_route 或 plan_journey。模拟导航按估算速度演示，不读取或跟随玩家实时位置；省略 origin 或写“我的位置”时使用提问者账号最后记录的位置。',
  inputSchema: {
    type: 'object',
    properties: {
      origin: { type: 'string', description: '起点地点名称，例如“中心站”“尚瑞超市”。' },
      destination: { type: 'string', description: '终点地点名称。' },
      originId: {
        type: 'string',
        description: '起点地点 ID；已知 ID 时优先使用，可避免重名歧义。',
      },
      destinationId: { type: 'string', description: '终点地点 ID。' },
      mode: {
        type: 'string',
        description: '交通方式：walk 步行（默认）或 taxi 打车；一次只支持一种。',
        enum: ['walk', 'taxi'],
      },
      useCurrentLocation: {
        type: 'boolean',
        description: '为 true 时用提问者账号最后记录的位置作为起点；也可以直接省略 origin。',
      },
    },
    required: ['destination'],
    additionalProperties: false,
  },
  async run(input, context): Promise<AssistantToolResult> {
    const mode = input.mode === 'taxi' ? 'taxi' : 'walk';
    const endpoints = resolveRouteEndpoints(input, context);
    if (!endpoints.ok) {
      return emptyToolResult(endpoints.message);
    }

    try {
      const route = await planMapRoute({
        origin: endpoints.origin,
        destination: endpoints.destination,
        modes: [mode],
        locale: context.locale,
        limit: 10,
      });
      if (route.options.length === 0) {
        return emptyToolResult(
          `没有查到“${route.origin.label}”到“${route.destination.label}”的${mode === 'taxi' ? '打车' : '步行'}路线。`,
        );
      }
      const option = route.options.find((entry) => Boolean(entry.navigationUrl));
      if (!option) {
        return emptyToolResult(
          '这段路线暂时无法提供逐向导航：只有整条路线都沿道路的单纯步行或打车方案才支持。公交、地铁、班车换乘请改用 plan_route 或 plan_journey。',
        );
      }
      const navigation = await planMapNavigation({
        origin: endpoints.origin,
        destination: endpoints.destination,
        mode,
        optionId: option.id,
        locale: context.locale,
      });
      return {
        summary: formatNavigationPlanSummary(navigation),
        references: [
          {
            title: `${navigation.origin.label} → ${navigation.destination.label} · ${navigation.title} · 模拟导航`,
            source: '路线导航',
            href: option.navigationUrl,
            asOf: navigation.asOf,
            tone: 'route',
            snippet:
              '按已规划路线和估算速度演示整段行程，提供逐步指引与语音播报；不会读取或跟随玩家实时位置。',
          },
          {
            title: `${navigation.origin.label} → ${navigation.destination.label} · ${navigation.title}`,
            source: '路线规划',
            href: option.mapUrl,
            asOf: navigation.asOf,
            tone: 'route',
            snippet: `${option.summary} · 约 ${option.estimatedMinutes} 分钟 · ${formatRoutePlanDistance(option.estimatedDistance)}`,
          },
        ],
      };
    } catch (error) {
      if (error instanceof MapRoutePlanError) {
        return emptyToolResult(formatMapRouteError(error));
      }
      throw error;
    }
  },
};
