import { NextRequest, NextResponse } from 'next/server';
import type { LocaleCode } from '@yct/contracts';
import { isLocaleCode } from '../../../../lib/locale';
import { readMapNavigationRouteIntent } from '../../../../lib/map-navigation/route-intent';
import {
  MapRoutePlanError,
  planMapNavigation,
  type MapRouteEndpointInput,
} from '../../../../lib/map-route-plan/service';
import { resolveRequestLocale } from '../../../../lib/site-metadata';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;
  const intent = readMapNavigationRouteIntent(searchParams);
  if (!intent) {
    return NextResponse.json(
      {
        errorCode: 'invalid_route_intent',
        message: '导航链接缺少完整的起点、终点、出行方式或方案标识。',
      },
      { status: 400 },
    );
  }

  const localeParam = searchParams.get('locale');
  const locale: LocaleCode = isLocaleCode(localeParam) ? localeParam : await resolveRequestLocale();

  try {
    const result = await planMapNavigation({
      origin: toEndpointInput(intent.originId, intent.origin, intent.originLabel),
      destination: toEndpointInput(
        intent.destinationId,
        intent.destination,
        intent.destinationLabel,
      ),
      mode: intent.mode,
      optionId: intent.optionId,
      locale,
    });
    return NextResponse.json({ plan: result });
  } catch (error) {
    if (error instanceof MapRoutePlanError) {
      const status =
        error.kind === 'unavailable' ? 503 : error.kind === 'not_navigable' ? 422 : 404;
      return NextResponse.json(
        {
          errorCode: error.kind,
          message: error.message,
        },
        { status },
      );
    }
    return NextResponse.json(
      {
        errorCode: 'route_planning_failed',
        message: '路线导航方案生成失败，请稍后重试。',
      },
      { status: 500 },
    );
  }
}

function toEndpointInput(
  markerId: string | undefined,
  coordinate: [number, number],
  label: string,
): MapRouteEndpointInput {
  if (markerId) {
    // 有真实地点 ID 时让服务端用它，才能保留 POI 的出入口和接驳点解析。
    return { markerId, label };
  }
  return { coordinate, label };
}
