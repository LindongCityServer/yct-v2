import type { LocaleCode } from '@yct/contracts';
import type { MapNavigationPlanResult } from '../map-route-plan/service';
import { appPath } from '../app-paths';
import type { LiveLocation, LiveLocationFreshness } from './live-location';

export type LiveNavigationLocationStatus = LiveLocation['status'];
export type LiveNavigationFreshness = LiveLocationFreshness;
/** `GET /api/map/navigation/live-location` 的 `live` 数据；只包含当前账号本人。 */
export type LiveNavigationLocation = LiveLocation;

export type LiveLocationErrorCode = 'login_required' | 'binding_required' | 'network' | 'server';

export type LiveLocationFetchResult =
  | { ok: true; live: LiveNavigationLocation; receivedAt: number }
  | { ok: false; code: LiveLocationErrorCode; status?: number; message?: string };

export async function fetchLiveNavigationLocation(
  options: {
    signal?: AbortSignal;
  } = {},
): Promise<LiveLocationFetchResult> {
  let response: Response;
  try {
    response = await fetch(appPath('/api/map/navigation/live-location'), {
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal: options.signal,
    });
  } catch {
    return { ok: false, code: 'network' };
  }

  let payload: {
    live?: LiveNavigationLocation;
    error?: { code?: string; message?: string };
  } | null = null;
  try {
    payload = (await response.json()) as {
      live?: LiveNavigationLocation;
      error?: { code?: string; message?: string };
    };
  } catch {
    payload = null;
  }

  if (response.status === 401) {
    return {
      ok: false,
      code: 'login_required',
      status: 401,
      message: payload?.error?.message,
    };
  }
  if (response.status === 403) {
    return {
      ok: false,
      code: 'binding_required',
      status: 403,
      message: payload?.error?.message,
    };
  }
  if (!response.ok || !payload?.live) {
    return {
      ok: false,
      code: 'server',
      status: response.status,
      message: payload?.error?.message,
    };
  }

  return { ok: true, live: payload.live, receivedAt: Date.now() };
}

export interface NavigationReplanRequest {
  destination: {
    markerId?: string;
    coordinate?: [number, number];
    label?: string;
  };
  locale?: LocaleCode;
  mode: 'walk' | 'taxi';
  optionId?: string;
  origin: {
    coordinate: [number, number];
    label?: string;
  };
}

export type NavigationReplanFetchResult =
  | { ok: true; plan: MapNavigationPlanResult }
  | { ok: false; status?: number; code?: string; message?: string };

export async function fetchNavigationReplan(
  input: NavigationReplanRequest,
  options: { signal?: AbortSignal } = {},
): Promise<NavigationReplanFetchResult> {
  let response: Response;
  try {
    response = await fetch(appPath('/api/map/navigation/replan'), {
      method: 'POST',
      cache: 'no-store',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      signal: options.signal,
    });
  } catch {
    return { ok: false, code: 'network', message: undefined };
  }

  let payload: { plan?: MapNavigationPlanResult; errorCode?: string; message?: string } | null =
    null;
  try {
    payload = (await response.json()) as {
      plan?: MapNavigationPlanResult;
      errorCode?: string;
      message?: string;
    };
  } catch {
    payload = null;
  }

  if (!response.ok || !payload?.plan) {
    return {
      ok: false,
      status: response.status,
      code: payload?.errorCode,
      message: payload?.message,
    };
  }
  return { ok: true, plan: payload.plan };
}
