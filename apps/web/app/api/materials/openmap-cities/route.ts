import { NextResponse } from 'next/server';
import { listOpenMapCities } from '../../../../lib/openmap-city-source';
import {
  compareMetroWayfindingCityStyleReadiness,
  resolveMetroWayfindingCityLocalStyleId,
  resolveMetroWayfindingCityStyleReadiness,
  supportsMetroWayfindingCityRobotMaterial,
} from '../../../../lib/metro-wayfinding-city-style';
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
 * 每个城市附带 `localStyleSupported` / `localStyleId`：机器人随机物料的 OpenMap 数据源
 * 只允许从「已有本地样式（或已确认可直接复用其他城市样式）」的城市抽取
 * （2026-12-01 用户要求），机器人侧据此在 `/数据源` 阶段就给出可读提示。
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
    const cities = await listOpenMapCities(
      source.baseUrl ? { baseUrl: source.baseUrl } : undefined,
    );
    const items = cities
      .map((city) => ({
        ...city,
        // 机器人随机物料的白名单口径：必须已有本地样式且允许机器人抽取（福州暂不抽）。
        localStyleSupported: supportsMetroWayfindingCityRobotMaterial(city.id),
        localStyleId: resolveMetroWayfindingCityLocalStyleId(city.id),
        // 模板库 / 数据源弹窗的样式准备程度（2026-12-01 用户要求）：chip 要能反映。
        localStyleReadiness: resolveMetroWayfindingCityStyleReadiness(city.id),
      }))
      // 有本地样式的排前面：已实现 → 已注册待实拍 → 北京经典兜底；同档按城市名。
      .sort(
        (left, right) =>
          compareMetroWayfindingCityStyleReadiness(
            left.localStyleReadiness,
            right.localStyleReadiness,
          ) || left.name.localeCompare(right.name, 'zh-CN'),
      );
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
