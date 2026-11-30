import { NextResponse } from 'next/server';
import { listOpenMapCities } from '../../../../lib/openmap-city-source';
import {
  openMapSourceErrorHeaders,
  resolveOpenMapLocalSource,
  resolveOpenMapSourceResponseHeaders,
} from '../../../../lib/openmap-local-source';

/**
 * CGo OpenMap 官方城市目录。
 * 数据来自官方站（或仓库镜像），服务端缓存 1 小时，供工作台「从官方源加载」与
 * QQ 机器人 `/数据源 开放地图` 使用。
 *
 * 本地管理员联调：请求会话是本地管理员且配置了 `YCT_OPENMAP_LOCAL_BASE_URL` 时，
 * 改为从本地 OpenMap dev server 读取，并在响应里标记 `sourceKind: 'local-admin'`
 * （普通用户/生产始终 `official`），响应头 `Cache-Control: no-store`。
 * 因为响应随 Cookie 身份变化，必须 Vary: Cookie；路由强制动态，避免静态缓存串味。
 */
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const source = await resolveOpenMapLocalSource(request);
  const headers = resolveOpenMapSourceResponseHeaders(source.sourceKind);
  const sourceLabel =
    source.sourceKind === 'local-admin' ? '本地 OpenMap 联调源' : 'CGo OpenMap 官方城市目录';
  try {
    const items = await listOpenMapCities(source.baseUrl ? { baseUrl: source.baseUrl } : undefined);
    return NextResponse.json({ items, sourceKind: source.sourceKind }, { headers });
  } catch (error) {
    return NextResponse.json(
      {
        error: 'openmap_cities_unavailable',
        message: `${sourceLabel}暂时无法加载：${error instanceof Error ? error.message : String(error)}`,
      },
      { status: 502, headers: openMapSourceErrorHeaders() },
    );
  }
}
