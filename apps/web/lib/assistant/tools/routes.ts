import {
  formatMapRoutePlanSummary,
  MapRoutePlanError,
  planMapRoute,
  type MapRoutePlanRequest,
} from '../../map-route-plan/service';
import type { RouteTransportMode } from '../../map-route-plan';
import { emptyToolResult, type AssistantTool, type AssistantToolResult } from './types';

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

/**
 * 地点到地点的地图路线规划。
 * 与 plan_journey 的分工：plan_journey 按班次时刻表算站点换乘，plan_route 复用地图道路与线路图算实际走法。
 */
export const planRouteTool: AssistantTool<PlanRouteInput> = {
  name: 'plan_route',
  scope: 'transit',
  title: '地图路线规划',
  description:
    '规划两个地图地点之间的步行、打车和公共交通路线，返回耗时、距离、票价、换乘次数、到发时刻与文字步骤。可按指定出发时刻（timeMode=departure）或期望到达时刻（timeMode=arrival）结合已发布班次与线路发车时刻规划；适合“从A到B怎么走”“打车多久”“几点前到怎么坐车”这类问题；站点间的班次换乘请用 plan_journey。省略 origin 或 origin 写“我的位置”时，使用提问者账号最后记录的位置作为起点（仅在该账号已绑定并验证时可用）。',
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
    const originText = input.origin?.trim() ?? '';
    const useCurrentLocation =
      input.useCurrentLocation === true || !originText || currentLocationAliases.test(originText);
    const currentLocation = context.currentLocation;
    if (useCurrentLocation && !currentLocation) {
      return emptyToolResult(
        '没有查到你的最后记录位置，无法以“我的位置”为起点规划路线。请进入服务器后稍等片刻，或改用具体地点作为起点。',
      );
    }

    const request: MapRoutePlanRequest = {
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
        references: result.options.slice(0, 3).map((option) => ({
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
        })),
      };
    } catch (error) {
      if (error instanceof MapRoutePlanError) {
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
        return emptyToolResult(`${error.message}${candidateText}`);
      }
      throw error;
    }
  },
};
