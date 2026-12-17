import {
  getAssistantProvider,
  type AssistantProvider,
  type AssistantProviderId,
} from './providers';

/**
 * 网页版问一问的站点级默认模型。
 *
 * 配置 `YCT_WEB_ASSISTANT_KEY` 后，已登录且没有自带 Key 的用户会使用站点默认 Key；
 * 匿名用户不会回退站点默认 Key（只能使用自己的模型 Key）；
 * 访客自己配置了 Key 时仍然优先使用访客自己的，方便区分额度与费用。
 * 默认模型可以通过 `YCT_WEB_ASSISTANT_PROVIDER` / `YCT_WEB_ASSISTANT_MODEL` 指定。
 */
export interface AssistantSiteDefault {
  available: boolean;
  providerId: AssistantProviderId;
  model: string;
}

export interface AssistantRequestAuth {
  apiKey: string;
  provider: AssistantProvider;
  model: string;
  source: 'visitor' | 'site';
}

export type AssistantRequestAuthResult =
  | { ok: true; auth: AssistantRequestAuth }
  | {
      ok: false;
      status: 400 | 401;
      code: 'missing_key' | 'invalid_provider';
      message: string;
    };

const fallbackProviderId: AssistantProviderId = 'deepseek';

export function resolveAssistantSiteDefault(
  environment: Record<string, string | undefined> = process.env,
): AssistantSiteDefault {
  const provider =
    getAssistantProvider((environment.YCT_WEB_ASSISTANT_PROVIDER ?? '').trim()) ??
    getAssistantProvider(fallbackProviderId)!;
  const model =
    normalizeAssistantModel(environment.YCT_WEB_ASSISTANT_MODEL) ?? provider.defaultModel;

  return {
    available: Boolean(resolveAssistantSiteDefaultKey(environment)),
    providerId: provider.id,
    model,
  };
}

export function resolveAssistantSiteDefaultKey(
  environment: Record<string, string | undefined> = process.env,
): string {
  return (environment.YCT_WEB_ASSISTANT_KEY ?? '').trim();
}

/**
 * 决定这次请求用哪个 Key 和模型：
 * - 访客带了访问头 Key：完全按访客配置的服务商和模型；
 * - 没带：回退到站点默认 Key 和服务商/模型；
 * - 两边都没有：返回 missing_key，前端会引导配置。
 */
export function resolveAssistantRequestAuth(input: {
  visitorKey: string;
  visitorProviderId?: unknown;
  visitorModel?: unknown;
  environment?: Record<string, string | undefined>;
}): AssistantRequestAuthResult {
  const environment = input.environment ?? process.env;
  const visitorKey = input.visitorKey.trim();

  if (visitorKey) {
    const provider = getAssistantProvider(
      typeof input.visitorProviderId === 'string' ? input.visitorProviderId : '',
    );
    if (!provider) {
      return {
        ok: false,
        status: 400,
        code: 'invalid_provider',
        message: '不支持的模型提供商。',
      };
    }

    return {
      ok: true,
      auth: {
        apiKey: visitorKey,
        provider,
        model: normalizeAssistantModel(input.visitorModel) ?? provider.defaultModel,
        source: 'visitor',
      },
    };
  }

  const siteKey = resolveAssistantSiteDefaultKey(environment);
  if (!siteKey) {
    return {
      ok: false,
      status: 401,
      code: 'missing_key',
      message: '请先配置你的模型 API Key。',
    };
  }

  const site = resolveAssistantSiteDefault(environment);
  const provider = getAssistantProvider(site.providerId)!;
  return {
    ok: true,
    auth: {
      apiKey: siteKey,
      provider,
      model: site.model,
      source: 'site',
    },
  };
}

export function normalizeAssistantModel(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }

  const model = value.trim();
  if (!model || model.length > 120 || !/^[a-zA-Z0-9._:/-]+$/.test(model)) {
    return undefined;
  }
  return model;
}
