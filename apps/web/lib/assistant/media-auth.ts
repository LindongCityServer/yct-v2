import { isAssistantProviderId, type AssistantProviderId } from './providers';
import { consumeAssistantVoiceRateLimit } from './voice-rate-limit';
import { readWebAssistantAccess } from './web-access';

/**
 * `/api/assistant/transcribe` 与 `/api/assistant/tts` 共用的媒体访问策略：
 *
 * - 访客自带 Key（BYOK）：匿名也允许，不限流、不校验来源（费用由访客承担）；
 * - 没有访客 Key：必须登录，且只能使用站点默认服务商 + 站点 Key；同源校验 + 按 IP 限流；
 * - 站点默认服务商永远不取请求体/请求头里的 providerId，避免把站点 Key 发给别的服务商。
 *
 * 这里只负责「用谁的 Key」，不导入 `asr.ts` / `tts.ts`；站点能力由路由传入各自的
 * 解析函数（`resolveAssistantAsrSiteAuth` / `resolveAssistantTtsSiteAuth`），避免循环依赖。
 */

export type AssistantMediaKind = 'asr' | 'tts';

export const MAXIMUM_MEDIA_KEY_LENGTH = 512;
export const defaultAssistantMediaProviderId: AssistantProviderId = 'deepseek';

/** 站点默认媒体能力：服务商 + 站点 Key。 */
export interface AssistantMediaSiteAuth {
  providerId: AssistantProviderId;
  apiKey: string;
}

export type AssistantMediaProviderResult =
  | { ok: true; providerId: AssistantProviderId }
  | { ok: false; status: 400; code: 'invalid_provider'; message: string };

export type AssistantMediaAuthOutcome =
  | { ok: true; source: 'visitor'; apiKey: string }
  | { ok: true; source: 'site'; apiKey: string; providerId: AssistantProviderId }
  | {
      ok: false;
      status: 401 | 403 | 429;
      code: 'invalid_key' | 'voice_key_missing' | 'forbidden_origin' | 'rate_limited';
      message: string;
      headers?: Record<string, string>;
    };

interface AssistantMediaMessages {
  visitorKeyMissing: string;
  siteKeyMissing: string;
  invalidKey: string;
  forbiddenOrigin: string;
  rateLimited: string;
}

const mediaMessages: Record<AssistantMediaKind, AssistantMediaMessages> = {
  asr: {
    visitorKeyMissing: '语音识别需要配置自己的模型 Key，或登录后使用站点默认模型。',
    siteKeyMissing: '语音识别需要配置自己的模型 Key，或由站点配置默认模型。',
    invalidKey: '语音识别 Key 无效。',
    forbiddenOrigin: '语音识别只接受来自本站页面的请求。',
    rateLimited: '语音识别请求过多，请稍后再试。',
  },
  tts: {
    visitorKeyMissing: '语音合成需要配置自己的模型 Key，或登录后使用站点默认模型。',
    siteKeyMissing: '语音合成需要配置自己的模型 Key，或由站点配置默认模型。',
    invalidKey: '语音合成 Key 无效。',
    forbiddenOrigin: '语音合成只接受来自本站页面的请求。',
    rateLimited: '语音合成请求过多，请稍后再试。',
  },
};

const invalidProviderMessage = '不支持的语音服务商。';

/** 读取访客自带 Key 请求头（`x-yct-provider-key`）；没有时返回空字符串。 */
export function readAssistantMediaVisitorKey(request: Request): string {
  return request.headers.get('x-yct-provider-key')?.trim() ?? '';
}

/** 把请求里的服务商标识归一成已知服务商；空值或未知值返回 null。 */
export function normalizeAssistantMediaProviderId(value: unknown): AssistantProviderId | null {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  return isAssistantProviderId(normalized) ? normalized : null;
}

/**
 * 解析访客自带 Key 对应的服务商：
 * - `x-yct-provider-id` 请求头优先（仅在带访客 Key 时调用）；
 * - 没有请求头时读请求体里的 `providerId`（TTS 的 JSON 字段 / ASR 的 multipart 字段）；
 * - 都没有时默认 DeepSeek，兼容旧版只带 DeepSeek Key 的客户端。
 * 非空但未知的服务商直接返回 `invalid_provider`，不会悄悄回退到 DeepSeek。
 */
export function resolveAssistantMediaProviderId(input: {
  headerValue?: string | null;
  bodyValue?: unknown;
  defaultProviderId?: AssistantProviderId;
}): AssistantMediaProviderResult {
  const headerValue = typeof input.headerValue === 'string' ? input.headerValue.trim() : '';
  if (headerValue) {
    const providerId = normalizeAssistantMediaProviderId(headerValue);
    return providerId
      ? { ok: true, providerId }
      : { ok: false, status: 400, code: 'invalid_provider', message: invalidProviderMessage };
  }

  const bodyValue = input.bodyValue;
  if (bodyValue !== undefined && bodyValue !== null) {
    if (typeof bodyValue !== 'string') {
      return { ok: false, status: 400, code: 'invalid_provider', message: invalidProviderMessage };
    }
    const trimmed = bodyValue.trim();
    if (trimmed) {
      const providerId = normalizeAssistantMediaProviderId(trimmed);
      return providerId
        ? { ok: true, providerId }
        : { ok: false, status: 400, code: 'invalid_provider', message: invalidProviderMessage };
    }
  }

  return { ok: true, providerId: input.defaultProviderId ?? defaultAssistantMediaProviderId };
}

/**
 * 媒体接口的访问门禁与限流：
 * - 带访客 Key：直接放行（匿名可用、不限流、不校验站点来源）；
 * - 不带访客 Key：必须登录；跨站嵌入返回 403 `forbidden_origin`；未登录返回 401 `voice_key_missing`；
 * - 登录后没有站点 Key：401 `voice_key_missing`；
 * - 站点默认 Key：同源浏览器校验 + 按 IP 限流（ASR 10 次/分钟，TTS 30 次/分钟，互不占用）。
 */
export async function authorizeAssistantMediaRequest(input: {
  request: Request;
  kind: AssistantMediaKind;
  visitorKey: string;
  resolveSiteAuth: () => AssistantMediaSiteAuth | null;
}): Promise<AssistantMediaAuthOutcome> {
  const messages = mediaMessages[input.kind];
  const visitorKey = input.visitorKey.trim();
  if (visitorKey) {
    if (visitorKey.length > MAXIMUM_MEDIA_KEY_LENGTH) {
      return { ok: false, status: 401, code: 'invalid_key', message: messages.invalidKey };
    }
    return { ok: true, source: 'visitor', apiKey: visitorKey };
  }

  const access = await readWebAssistantAccess(input.request);
  if (!access.ok) {
    if (access.reason === 'cross_site_embed') {
      return {
        ok: false,
        status: 403,
        code: 'forbidden_origin',
        message: messages.forbiddenOrigin,
      };
    }
    return {
      ok: false,
      status: 401,
      code: 'voice_key_missing',
      message: messages.visitorKeyMissing,
    };
  }

  const siteAuth = input.resolveSiteAuth();
  const siteKey = siteAuth?.apiKey.trim() ?? '';
  if (!siteAuth || !siteKey) {
    return { ok: false, status: 401, code: 'voice_key_missing', message: messages.siteKeyMissing };
  }

  // 使用站点默认 Key 时只接受同源浏览器请求，避免其他站点通过浏览器放大费用。
  if (isAssistantMediaCrossOriginBrowserRequest(input.request)) {
    return { ok: false, status: 403, code: 'forbidden_origin', message: messages.forbiddenOrigin };
  }

  const rateLimit = consumeAssistantVoiceRateLimit(
    resolveAssistantMediaClientKey(input.request),
    input.kind,
  );
  if (!rateLimit.allowed) {
    return {
      ok: false,
      status: 429,
      code: 'rate_limited',
      message: messages.rateLimited,
      headers: { 'Retry-After': String(rateLimit.retryAfterSeconds) },
    };
  }

  return { ok: true, source: 'site', apiKey: siteKey, providerId: siteAuth.providerId };
}

/** 站点默认 Key 限流用的来源 IP（反向代理可传 x-forwarded-for / x-real-ip）。 */
export function resolveAssistantMediaClientKey(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return forwarded || request.headers.get('x-real-ip')?.trim() || 'anonymous';
}

/**
 * 浏览器跨站 POST 会带 Origin；用站点默认 Key 时要求它和本站 Host 一致。
 * 没有 Origin 的请求（服务器到服务器、本地测试）不在浏览器跨站场景里，按来源 IP 限流处理。
 * 反向代理需要保留 Host 或设置 x-forwarded-host / YCT_PUBLIC_SITE_URL。
 */
export function isAssistantMediaCrossOriginBrowserRequest(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (!origin) {
    return false;
  }
  if (origin === 'null') {
    return true;
  }

  let originHost: string;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return true;
  }

  const hosts = new Set<string>();
  for (const value of [
    request.headers.get('x-forwarded-host'),
    request.headers.get('host'),
    new URL(request.url).host,
  ]) {
    const host = value?.split(',')[0]?.trim().toLowerCase();
    if (host) {
      hosts.add(host);
    }
  }
  const publicSiteUrl = process.env.YCT_PUBLIC_SITE_URL?.trim();
  if (publicSiteUrl) {
    try {
      hosts.add(new URL(publicSiteUrl).host.toLowerCase());
    } catch {
      // 配置值不合法时忽略，交给 Host / x-forwarded-host 判断。
    }
  }

  return !hosts.has(originHost);
}
