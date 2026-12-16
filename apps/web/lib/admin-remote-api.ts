import { randomUUID } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { publishDomainEvent } from './app-event-bus';

/**
 * 管理员远程批量管理接口的内部实现。
 *
 * 远程接口不复制各业务的写库逻辑，而是通过同源内部请求复用现有
 * `/api/admin/**` 路由的校验、工作流、事件与审计。这样 POI、翻译、行政区划、
 * 地图设置、线路与班次的行为与后台页面完全一致。
 */

export const remoteAdminResourceCatalog = [
  {
    id: 'pois',
    name: '地图 POI',
    paths: [
      'GET /api/admin/map/poi-submissions',
      'PATCH /api/admin/map/legacy-markers/{markerId}',
      'DELETE /api/admin/map/legacy-markers/{markerId}',
      'PATCH /api/admin/map/poi-submissions/{poiId}',
      'POST /api/admin/map/poi-submissions/{poiId}/publish',
    ],
  },
  {
    id: 'translations',
    name: '实体翻译',
    paths: ['GET /api/admin/entity-translations', 'POST /api/admin/entity-translations'],
  },
  {
    id: 'administrative-areas',
    name: '行政区划',
    paths: [
      'GET /api/admin/map/administrative-areas',
      'POST /api/admin/map/administrative-areas',
      'PATCH /api/admin/map/administrative-areas/{areaId}',
      'POST /api/admin/map/administrative-areas/{areaId}/status',
    ],
  },
  {
    id: 'map-settings',
    name: '地图设置',
    paths: ['GET /api/admin/map/spatial-profile', 'PUT /api/admin/map/spatial-profile'],
  },
  {
    id: 'routes',
    name: '线路',
    paths: [
      'GET /api/admin/transit/datasets',
      'POST /api/admin/transit/datasets/{revisionId}/lines',
      'PATCH /api/admin/transit/datasets/{revisionId}/lines/{lineSourceId}',
      'PATCH /api/admin/transit/datasets/{revisionId}/stations/{stationSourceId}',
      'POST /api/admin/transit/datasets/{revisionId}/submit',
      'POST /api/admin/transit/datasets/{revisionId}/publish',
    ],
  },
  {
    id: 'schedules',
    name: '班次',
    paths: [
      'GET /api/admin/travel/schedule-revisions',
      'POST /api/admin/travel/schedule-revisions/{revisionId}/trips',
      'PATCH /api/admin/travel/schedule-revisions/{revisionId}/trips',
      'PATCH /api/admin/travel/schedule-revisions/{revisionId}/trips/{tripInstanceId}',
      'DELETE /api/admin/travel/schedule-revisions/{revisionId}/trips/{tripInstanceId}',
      'POST /api/admin/travel/schedule-revisions/{revisionId}/publish',
    ],
  },
  {
    id: 'sessions',
    name: '登录会话',
    paths: ['POST /api/admin/sessions/revoke'],
  },
] as const;

interface RemoteResourceRule {
  resource: string;
  pattern: RegExp;
}

const remoteResourceRules: RemoteResourceRule[] = [
  {
    resource: 'pois',
    pattern:
      /^\/api\/admin\/map\/(?:legacy-markers|poi-submissions|poi-categories|poi-category-icons|poi-conflict-decisions|poi-submission-image-reviews|poi-station-bindings)(?:\/|$)/u,
  },
  {
    resource: 'translations',
    pattern: /^\/api\/admin\/entity-translations(?:\/|$)/u,
  },
  {
    resource: 'administrative-areas',
    pattern: /^\/api\/admin\/map\/administrative-areas(?:\/|$)/u,
  },
  {
    resource: 'map-settings',
    pattern: /^\/api\/admin\/map\/spatial-profile(?:\/|$)/u,
  },
  {
    resource: 'routes',
    pattern: /^\/api\/admin\/transit(?:\/|$)/u,
  },
  {
    resource: 'schedules',
    pattern: /^\/api\/admin\/travel\/schedule-revisions(?:\/|$)/u,
  },
  {
    resource: 'sessions',
    pattern: /^\/api\/admin\/sessions(?:\/|$)/u,
  },
];

const allowedMethods = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
export const remoteAdminMaxOperations = 50;
const maxRequestBodyCharacters = 512 * 1024;
const maxResponseBodyCharacters = 1024 * 1024;

export interface RemoteAdminOperation {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  body?: unknown;
}

export interface RemoteAdminOperationResult {
  index: number;
  method: string;
  path: string;
  resource: string;
  status: number;
  ok: boolean;
  body?: unknown;
  truncated?: boolean;
  durationMs: number;
}

export function resolveRemoteAdminResource(pathname: string): string | undefined {
  return remoteResourceRules.find((rule) => rule.pattern.test(pathname))?.resource;
}

export function parseRemoteAdminOperations(input: unknown):
  | {
      ok: true;
      operations: RemoteAdminOperation[];
    }
  | { ok: false; message: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, message: '请求体必须是包含 operations 的对象。' };
  }
  const operations = (input as { operations?: unknown }).operations;
  if (!Array.isArray(operations) || operations.length === 0) {
    return { ok: false, message: 'operations 必须是非空数组。' };
  }
  if (operations.length > remoteAdminMaxOperations) {
    return {
      ok: false,
      message: `单次最多执行 ${remoteAdminMaxOperations} 个操作，当前 ${operations.length} 个。`,
    };
  }
  const parsed: RemoteAdminOperation[] = [];
  for (const [index, item] of operations.entries()) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, message: `operations[${index}] 必须是对象。` };
    }
    const candidate = item as { method?: unknown; path?: unknown; body?: unknown };
    const method = typeof candidate.method === 'string' ? candidate.method.toUpperCase() : '';
    if (!allowedMethods.has(method)) {
      return {
        ok: false,
        message: `operations[${index}].method 必须是 ${[...allowedMethods].join('/')} 之一。`,
      };
    }
    const path = typeof candidate.path === 'string' ? candidate.path.trim() : '';
    if (!path.startsWith('/api/admin/')) {
      return {
        ok: false,
        message: `operations[${index}].path 必须以 /api/admin/ 开头。`,
      };
    }
    const url = new URL(path, 'http://remote-admin.invalid');
    if (url.origin !== 'http://remote-admin.invalid' || !resolveRemoteAdminResource(url.pathname)) {
      return {
        ok: false,
        message: `operations[${index}].path 不在远程管理允许范围内：${path}`,
      };
    }
    const bodyText = candidate.body === undefined ? '' : JSON.stringify(candidate.body);
    if (bodyText.length > maxRequestBodyCharacters) {
      return {
        ok: false,
        message: `operations[${index}].body 超过 ${Math.round(
          maxRequestBodyCharacters / 1024,
        )} KB 限制。`,
      };
    }
    parsed.push({
      method: method as RemoteAdminOperation['method'],
      path: url.pathname + url.search,
      ...(candidate.body === undefined ? {} : { body: candidate.body }),
    });
  }
  return { ok: true, operations: parsed };
}

export async function executeRemoteAdminOperations(
  request: NextRequest,
  operations: RemoteAdminOperation[],
  options: { dryRun?: boolean } = {},
): Promise<RemoteAdminOperationResult[]> {
  const origin = request.nextUrl.origin;
  const forwardedHeaders = buildForwardedHeaders(request);
  const results: RemoteAdminOperationResult[] = [];
  for (const [index, operation] of operations.entries()) {
    const resource = resolveRemoteAdminResource(new URL(operation.path, origin).pathname) ?? '';
    if (options.dryRun) {
      results.push({
        index,
        method: operation.method,
        path: operation.path,
        resource,
        status: 200,
        ok: true,
        body: { dryRun: true },
        durationMs: 0,
      });
      continue;
    }
    const startedAt = Date.now();
    try {
      const response = await fetch(new URL(operation.path, origin), {
        method: operation.method,
        headers: {
          ...forwardedHeaders,
          ...(operation.body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: operation.body === undefined ? undefined : JSON.stringify(operation.body),
        cache: 'no-store',
        signal: AbortSignal.timeout(20_000),
      });
      const text = await response.text();
      const truncated = text.length > maxResponseBodyCharacters;
      const body = parseResponseBody(
        truncated ? text.slice(0, maxResponseBodyCharacters) : text,
        response.headers.get('content-type'),
      );
      results.push({
        index,
        method: operation.method,
        path: operation.path,
        resource,
        status: response.status,
        ok: response.ok,
        body,
        ...(truncated ? { truncated: true } : {}),
        durationMs: Date.now() - startedAt,
      });
    } catch (error) {
      results.push({
        index,
        method: operation.method,
        path: operation.path,
        resource,
        status: 502,
        ok: false,
        body: {
          error: 'remote_admin_subrequest_failed',
          message: error instanceof Error ? error.message : String(error),
        },
        durationMs: Date.now() - startedAt,
      });
    }
  }
  return results;
}

function buildForwardedHeaders(request: NextRequest): Record<string, string> {
  const headers: Record<string, string> = { accept: 'application/json' };
  const cookie = request.headers.get('cookie');
  if (cookie) {
    headers.cookie = cookie;
  }
  const authorization = request.headers.get('authorization');
  if (authorization) {
    headers.authorization = authorization;
  }
  const apiToken = request.headers.get('x-yct-admin-api-token');
  if (apiToken) {
    headers['x-yct-admin-api-token'] = apiToken;
  }
  return headers;
}

function parseResponseBody(text: string, contentType: string | null): unknown {
  if (!text) {
    return undefined;
  }
  if (contentType?.includes('application/json')) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
  return text;
}

export async function publishRemoteAdminBatchEvent(input: {
  actorId: string;
  results: RemoteAdminOperationResult[];
}): Promise<void> {
  const succeeded = input.results.filter((result) => result.ok).length;
  await publishDomainEvent({
    eventId: `event_${randomUUID()}`,
    type: 'AdminRemoteBatchExecuted',
    occurredAt: new Date().toISOString(),
    actor: { type: 'admin', id: input.actorId },
    payload: {
      actorId: input.actorId,
      operationCount: input.results.length,
      succeeded,
      failed: input.results.length - succeeded,
      resources: Array.from(new Set(input.results.map((result) => result.resource))).filter(
        Boolean,
      ),
      operations: input.results.map((result) => ({
        method: result.method,
        path: result.path,
        status: result.status,
        ok: result.ok,
        durationMs: result.durationMs,
      })),
      occurredAt: new Date().toISOString(),
    },
  });
}
