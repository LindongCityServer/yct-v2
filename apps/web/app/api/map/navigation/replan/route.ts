import { NextRequest, NextResponse } from 'next/server';
import type { LocaleCode } from '@yct/contracts';
import { markResponseNoStore } from '../../../../../lib/http-cache';
import { isLocaleCode } from '../../../../../lib/locale';
import {
  MapRoutePlanError,
  planMapNavigationReplan,
  type MapNavigationPlanResult,
  type MapRouteEndpointInput,
} from '../../../../../lib/map-route-plan/service';
import { resolveRequestLocale } from '../../../../../lib/site-metadata';

export const dynamic = 'force-dynamic';

interface ReplanRequestValue {
  origin: MapRouteEndpointInput;
  destination: MapRouteEndpointInput;
  /** 同时给了 markerId 与坐标时的坐标兜底：原 POI 标记失效时仍能按终点坐标重算。 */
  destinationFallback?: MapRouteEndpointInput;
  mode: 'walk' | 'taxi';
  optionId?: string;
  locale?: LocaleCode;
}

/**
 * 实时导航重新规划（POST，起点坐标只放在请求体，不写 URL/日志）。
 *
 * 终点优先按 markerId 解析以保留 POI 出入口；没有 markerId 或原 markerId 已失效时用坐标。
 * 原 optionId 仍可导航时沿用，否则在同 mode 下回退到第一条可导航方案；
 * 错误形状与 /api/map/navigation-plan 一致：{ errorCode, message }。
 */
export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse(400, 'invalid_replan_request', '请求体不是合法的 JSON。');
  }

  const parsed = parseReplanRequestBody(body);
  if (!parsed.ok) {
    return errorResponse(400, 'invalid_replan_request', parsed.message);
  }

  const locale = parsed.value.locale ?? (await resolveRequestLocale());
  try {
    let plan: MapNavigationPlanResult;
    try {
      plan = await planMapNavigationReplan({
        origin: parsed.value.origin,
        destination: parsed.value.destination,
        mode: parsed.value.mode,
        optionId: parsed.value.optionId,
        locale,
      });
    } catch (error) {
      const fallback = parsed.value.destinationFallback;
      if (!fallback || !(error instanceof MapRoutePlanError) || error.kind !== 'not_found') {
        throw error;
      }
      // 原 POI 标记已不存在（如地图快照刷新）时退回原终点坐标，避免实时重规划因 POI 消失而失败。
      plan = await planMapNavigationReplan({
        origin: parsed.value.origin,
        destination: fallback,
        mode: parsed.value.mode,
        optionId: parsed.value.optionId,
        locale,
      });
    }
    return markResponseNoStore(NextResponse.json({ plan }));
  } catch (error) {
    if (error instanceof MapRoutePlanError) {
      const status =
        error.kind === 'unavailable' ? 503 : error.kind === 'not_navigable' ? 422 : 404;
      return errorResponse(status, error.kind, error.message);
    }
    return errorResponse(500, 'route_planning_failed', '路线导航方案生成失败，请稍后重试。');
  }
}

function parseReplanRequestBody(
  body: unknown,
): { ok: true; value: ReplanRequestValue } | { ok: false; message: string } {
  if (!isRecord(body)) {
    return { ok: false, message: '请求体需要是 JSON 对象。' };
  }

  const origin = parseOrigin(body.origin);
  if (!origin) {
    return { ok: false, message: 'origin.coordinate 需要是 [x, z] 两个有限数字。' };
  }

  const destination = parseDestination(body.destination);
  if (!destination) {
    return { ok: false, message: 'destination 需要提供 markerId 或 [x, z] 坐标。' };
  }

  const mode = body.mode === 'walk' || body.mode === 'taxi' ? body.mode : undefined;
  if (!mode) {
    return { ok: false, message: 'mode 只支持 walk 或 taxi。' };
  }

  if (body.optionId !== undefined && body.optionId !== null && typeof body.optionId !== 'string') {
    return { ok: false, message: 'optionId 需要是字符串。' };
  }
  const optionId =
    typeof body.optionId === 'string' ? body.optionId.trim() || undefined : undefined;
  // 与 /api/map/navigation-plan 一致：locale 缺失或非法时跟随请求语言。
  const locale =
    typeof body.locale === 'string' && isLocaleCode(body.locale) ? body.locale : undefined;

  return {
    ok: true,
    value: {
      origin,
      destination: destination.primary,
      ...(destination.fallback ? { destinationFallback: destination.fallback } : {}),
      mode,
      optionId,
      locale,
    },
  };
}

function parseOrigin(raw: unknown): MapRouteEndpointInput | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const coordinate = parseCoordinate(raw.coordinate);
  if (!coordinate) {
    return undefined;
  }
  const label = parseOptionalText(raw.label);
  if (label === null) {
    return undefined;
  }
  return { coordinate, ...(label ? { label } : {}) };
}

function parseDestination(raw: unknown):
  | {
      primary: MapRouteEndpointInput;
      fallback?: MapRouteEndpointInput;
    }
  | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const markerId = parseOptionalText(raw.markerId);
  if (markerId === null) {
    return undefined;
  }
  const label = parseOptionalText(raw.label);
  if (label === null) {
    return undefined;
  }
  let coordinate: [number, number] | undefined;
  if (raw.coordinate !== undefined && raw.coordinate !== null) {
    coordinate = parseCoordinate(raw.coordinate);
    if (!coordinate) {
      return undefined;
    }
  }
  if (!markerId && !coordinate) {
    return undefined;
  }
  if (markerId) {
    // 有真实地点 ID 时让服务端用它，才能保留 POI 的出入口和接驳点解析；
    // 同时保留坐标作为原 POI 标记失效时的兜底。
    return {
      primary: { markerId, ...(label ? { label } : {}) },
      ...(coordinate ? { fallback: { coordinate, ...(label ? { label } : {}) } } : {}),
    };
  }
  return { primary: { coordinate: coordinate as [number, number], ...(label ? { label } : {}) } };
}

function parseOptionalText(value: unknown): string | undefined | null {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'string') {
    // 用 null 表示字段存在但类型不合法；undefined 表示未传或为空。
    return null;
  }
  const trimmed = value.trim();
  return trimmed || undefined;
}

function parseCoordinate(value: unknown): [number, number] | undefined {
  if (!Array.isArray(value) || value.length !== 2) {
    return undefined;
  }
  const [x, z] = value;
  if (
    typeof x !== 'number' ||
    typeof z !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(z)
  ) {
    return undefined;
  }
  return [x, z];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function errorResponse(status: number, errorCode: string, message: string): NextResponse {
  return markResponseNoStore(NextResponse.json({ errorCode, message }, { status }));
}
