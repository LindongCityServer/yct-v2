import { jsonApiError } from '../../../lib/api-response';

/**
 * 未匹配的 /api/* 兜底：必须返回 JSON，不能让 Next 回落到 HTML 404 页面。
 * 客户端按 JSON 解析错误体时，HTML 404 会变成「Unexpected token <」类问题。
 */
function notFound(request: Request): Response {
  return jsonApiError(request, 404, 'api_not_found', '请求的 API 路径不存在。');
}

export const GET = notFound;
export const POST = notFound;
export const PUT = notFound;
export const PATCH = notFound;
export const DELETE = notFound;
export const OPTIONS = notFound;

export function HEAD(request: Request): Response {
  const response = notFound(request);
  return new Response(null, { status: response.status, headers: response.headers });
}
