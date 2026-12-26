import { randomUUID } from 'node:crypto';

/** 公开 API 的统一错误体；`issues` 只用于表单校验失败时补充字段级原因。 */
export interface ApiErrorBody {
  error: string;
  message: string;
  requestId: string;
  issues?: unknown;
}

export interface ApiSuccessResult<T> {
  ok: true;
  data: T;
}

export interface ApiFailureResult {
  ok: false;
  response: Response;
}

const requestIdPattern = /^[A-Za-z0-9._:-]{1,64}$/;

/** 复用上游/网关传入的 requestId，非法值直接丢弃，避免日志注入。 */
export function resolveApiRequestId(request: Request): string {
  const incoming = request.headers.get('x-request-id')?.trim();
  return incoming && requestIdPattern.test(incoming) ? incoming : randomUUID();
}

export function jsonApiError(
  request: Request,
  status: number,
  error: string,
  message: string,
  options: { requestId?: string; issues?: unknown; headers?: HeadersInit } = {},
): Response {
  const requestId = options.requestId ?? resolveApiRequestId(request);
  const body: ApiErrorBody = {
    error,
    message,
    requestId,
    ...(options.issues === undefined ? {} : { issues: options.issues }),
  };
  const headers = new Headers(options.headers);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Request-Id', requestId);
  return new Response(JSON.stringify(body), { status, headers });
}

/**
 * 安全读取 JSON 请求体：空体或非法 JSON 返回 400，而不是把异常抛给框架变成 HTML 500。
 */
export async function readApiJsonBody<T = unknown>(
  request: Request,
): Promise<ApiSuccessResult<T> | ApiFailureResult> {
  try {
    return { ok: true, data: (await request.json()) as T };
  } catch {
    return {
      ok: false,
      response: jsonApiError(request, 400, 'invalid_json', '请求体不是合法的 JSON。'),
    };
  }
}

type ApiRouteHandler<TRequest extends Request, TContext> = (
  request: TRequest,
  context: TContext,
) => Promise<Response> | Response;

/**
 * 统一兜底未捕获异常，保证公开 API 始终返回 JSON。
 *
 * 只处理真正的意外异常；业务失败仍应由 handler 自己返回结构化错误。
 */
export function withApiHandler<TContext = unknown, TRequest extends Request = Request>(
  handler: ApiRouteHandler<TRequest, TContext>,
): ApiRouteHandler<TRequest, TContext> {
  return async (request, context) => {
    try {
      return await handler(request, context);
    } catch (error) {
      const requestId = resolveApiRequestId(request);
      console.error(
        '[api-unhandled]',
        JSON.stringify({
          requestId,
          method: request.method,
          path: readRequestPath(request),
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      return jsonApiError(request, 500, 'internal_error', '服务暂时不可用，请稍后再试。', {
        requestId,
      });
    }
  };
}

function readRequestPath(request: Request): string {
  try {
    return new URL(request.url).pathname;
  } catch {
    return '';
  }
}
