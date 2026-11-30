import { NextResponse } from 'next/server';
import { loadOpenMapCityBundle } from '../../../../../lib/openmap-city-source';
import {
  openMapSourceErrorHeaders,
  resolveOpenMapLocalSource,
  resolveOpenMapSourceResponseHeaders,
} from '../../../../../lib/openmap-local-source';

interface RouteContext {
  params: Promise<{ cityId: string }>;
}

/**
 * 加载单个 CGo OpenMap 官方城市项目：几何快照 + 站内资料（supplement：出入口/无障碍电梯）
 * + 运营单位（中英文名 + wordmark/logo）+ 许可与来源 + 当前状态口径审计信息。
 * 只读接口，不需要登录：城市数据本身是公开的开源数据。
 *
 * 可选文件（data_exits/data_facilities/data_opening/data_notopen/data_opening_history）
 * 缺失一律按「该城市没有这项数据」处理，不报错；哈尔滨/呼和浩特等数据缺口由
 * docs/OPENMAP_DATA_SOURCE.md 与 tmp/OPENMAP-CITY-DATA-REQUEST.md 记录。
 *
 * 本地管理员联调：会话是本地管理员且配置了 `YCT_OPENMAP_LOCAL_BASE_URL` 时，从本地
 * OpenMap dev server 读取并返回 `sourceKind: 'local-admin'`，响应头 no-store；
 * 普通用户/生产仍读官方源（原缓存头）。响应随 Cookie 身份变化，因此 Vary: Cookie。
 */
export const dynamic = 'force-dynamic';

export async function GET(request: Request, context: RouteContext) {
  const { cityId } = await context.params;
  const source = await resolveOpenMapLocalSource(request);
  const headers = resolveOpenMapSourceResponseHeaders(source.sourceKind);
  try {
    const bundle = await loadOpenMapCityBundle(
      cityId,
      source.baseUrl ? { baseUrl: source.baseUrl } : undefined,
    );
    return NextResponse.json({ ...bundle, sourceKind: source.sourceKind }, { headers });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const notFound = message.includes('没有城市');
    return NextResponse.json(
      {
        error: notFound ? 'openmap_city_not_found' : 'openmap_city_unavailable',
        message,
      },
      { status: notFound ? 404 : 502, headers: openMapSourceErrorHeaders() },
    );
  }
}
