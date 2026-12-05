import { NextResponse } from 'next/server';
import {
  metroQueryHttpStatus,
  parseMetroQuerySearchParams,
  runMetroQuery,
  type MetroQueryErrorResponse,
} from '../../../../lib/openmap-metro-query';
import {
  openMapSourceErrorHeaders,
  resolveOpenMapLocalSource,
  resolveOpenMapSourceResponseHeaders,
} from '../../../../lib/openmap-local-source';

/**
 * 地铁查询只读接口（CGo OpenMap 数据源）。
 *
 * 供 QQ 机器人 `/地铁查询` 与网页问一问复用，避免机器人重复解析 OpenMap 原始 `.js` 数据：
 *
 * ```
 * GET /api/metro/query                          → 可用城市列表
 * GET /api/metro/query?city=shenyang            → 城市概览（线路清单/站数）
 * GET /api/metro/query?city=shenyang&station=青年大街
 * GET /api/metro/query?city=shenyang&line=1号线
 * GET /api/metro/query?city=shenyang&q=青年
 * GET /api/metro/query?q=人民广场               → 跨城搜索（不带 city，返回 kind:'cross-city' 候选）
 * GET /api/metro/query?station=人民广场          → 跨城搜索（只查车站）
 * GET /api/metro/query?line=1号线                → 跨城搜索（只查线路）
 * ```
 *
 * - `city` 支持城市中文名或 OpenMap 城市 id；**不带 `city` 但带 station/line/q 时走跨城搜索**：
 *   轻量索引按需加载城市（并发 10、总 deadline 8 秒、索引缓存 10 分钟），超时返回已完成部分并带
 *   `partial:true`；同城同名站合并、跨城同名默认返回全部候选；
 * - `station` / `line` / `q` 三选一，同时传多个返回 400；
 * - 成功响应统一带 `source`（CGo OpenMap / AGPL-3.0 / ODbL / sourceUrl / fetchedAt）与
 *   `disclaimer`（不含班次/票价；首末班仅部分城市收录；直通/共线以官方为准）；
 * - 车站/线路另带 `timetableAvailable`：有首末班数据时给 `timetable`（方向/首末班/来源/工作日休息日/
 *   夏冬季标签），无数据时给 `timetableNote` 稳定说明（不返回空对象、不编造）；沈阳另有 `officialQueryUrl`；
 * - 错误：`invalid_request` / `city_not_found` / `city_unavailable` / `not_found` /
 *   `ambiguous`，HTTP 400/404/404/502/400（`metroQueryHttpStatus`）。
 *
 * 缓存：`loadOpenMapCityBundle` 与 `fetchOpenMapFile`（含可选 `data_timetable.js`）都带 1 小时
 * Next data cache，数据集另有 1 小时进程内缓存（按数据源根 + 城市隔离）。本地管理员联调（`YCT_OPENMAP_LOCAL_BASE_URL`）
 * 与物料接口同一判定：本地源 no-store + Vary: Cookie，普通用户/生产保持官方源缓存头。
 */
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const source = await resolveOpenMapLocalSource(request);
  const parsed = parseMetroQuerySearchParams(new URL(request.url).searchParams);
  if (!parsed.ok) {
    return NextResponse.json(parsed.error, {
      status: metroQueryHttpStatus(parsed.error),
      headers: openMapSourceErrorHeaders(),
    });
  }
  try {
    const response = await runMetroQuery(
      parsed.params,
      source.baseUrl ? { baseUrl: source.baseUrl } : undefined,
    );
    if (!response.ok) {
      return NextResponse.json(response, {
        status: metroQueryHttpStatus(response),
        headers: openMapSourceErrorHeaders(),
      });
    }
    // 已选定日期的首末班不能被 HTTP 缓存带过午夜；partial 候选也须允许立即补齐。
    const timeSensitive =
      (response.kind === 'station' && Boolean(response.station.timetable?.context)) ||
      (response.kind === 'line' && Boolean(response.line.timetable?.context)) ||
      (response.kind === 'cross-city' && response.partial);
    return NextResponse.json(response, {
      status: 200,
      headers: {
        ...resolveOpenMapSourceResponseHeaders(source.sourceKind),
        ...(timeSensitive ? { 'Cache-Control': 'no-store' } : {}),
      },
    });
  } catch (error) {
    const payload: MetroQueryErrorResponse = {
      ok: false,
      error: 'city_unavailable',
      message: `地铁查询暂时不可用：${error instanceof Error ? error.message : String(error)}`,
    };
    return NextResponse.json(payload, {
      status: 502,
      headers: openMapSourceErrorHeaders(),
    });
  }
}
