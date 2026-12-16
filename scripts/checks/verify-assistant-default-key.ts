/**
 * 问一问站点默认模型校验：Key/服务商解析、公开配置接口、推荐项路由与限流。
 *
 * 运行：pnpm assistant:default-key:check
 */
import {
  normalizeAssistantModel,
  resolveAssistantRequestAuth,
  resolveAssistantSiteDefault,
} from '../../apps/web/lib/assistant/default-key';
import {
  consumeAssistantDefaultKeyRateLimit,
  resetAssistantDefaultKeyRateLimits,
} from '../../apps/web/lib/assistant/default-key-rate-limit';
import { resolveAssistantAsrApiKey } from '../../apps/web/lib/assistant/asr';
import { createQqBotSignature, verifyQqBotSignature } from '../../apps/web/lib/qq-bot-signature';
import { GET as assistantConfigRoute } from '../../apps/web/app/api/assistant/config/route';
import { POST as suggestionsRoute } from '../../apps/web/app/api/assistant/suggestions/route';
import { POST as chatRoute } from '../../apps/web/app/api/assistant/chat/route';
import { ensureAssistantLoginSession } from './assistant-check-session';

let passed = 0;
let failed = 0;

function check(name: string, ok: boolean, detail?: string) {
  if (ok) {
    passed += 1;
    console.log(`✅ ${name}`);
  } else {
    failed += 1;
    console.log(`❌ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function checkSiteDefaultResolution() {
  console.log('── 1. 站点默认模型解析 ────────────────────────');

  const empty = resolveAssistantSiteDefault({});
  check('没有配置 Key 时不可用', empty.available === false);
  check('默认服务商是 DeepSeek', empty.providerId === 'deepseek');
  check('默认模型取服务商默认值', empty.model === 'deepseek-v4-flash');

  const configured = resolveAssistantSiteDefault({
    YCT_WEB_ASSISTANT_KEY: '  sk-site  ',
    YCT_WEB_ASSISTANT_PROVIDER: 'glm',
    YCT_WEB_ASSISTANT_MODEL: 'glm-4.5',
  });
  check('配置 Key 后可用', configured.available === true);
  check('可以指定默认服务商', configured.providerId === 'glm');
  check('可以指定默认模型', configured.model === 'glm-4.5');

  const invalidProvider = resolveAssistantSiteDefault({
    YCT_WEB_ASSISTANT_KEY: 'sk-site',
    YCT_WEB_ASSISTANT_PROVIDER: 'not-a-provider',
  });
  check('未知服务商回退 DeepSeek', invalidProvider.providerId === 'deepseek');

  const invalidModel = resolveAssistantSiteDefault({
    YCT_WEB_ASSISTANT_KEY: 'sk-site',
    YCT_WEB_ASSISTANT_MODEL: 'bad model!',
  });
  check('非法模型名回退默认模型', invalidModel.model === 'deepseek-v4-flash');

  check(
    '模型名规范化保留合法字符',
    normalizeAssistantModel(' deepseek-v4-pro ') === 'deepseek-v4-pro',
  );
  check('模型名拒绝空格与特殊字符', normalizeAssistantModel('bad model') === undefined);
}

function checkRequestAuth() {
  console.log('── 2. 访客 Key / 站点默认 Key 优先级 ───────────');

  const visitor = resolveAssistantRequestAuth({
    visitorKey: '  sk-visitor  ',
    visitorProviderId: 'glm',
    visitorModel: 'glm-4.5',
    environment: { YCT_WEB_ASSISTANT_KEY: 'sk-site', YCT_WEB_ASSISTANT_PROVIDER: 'deepseek' },
  });
  check(
    '访客 Key 优先',
    visitor.ok && visitor.auth.source === 'visitor' && visitor.auth.apiKey === 'sk-visitor',
  );
  check(
    '访客可以选择自己的服务商与模型',
    visitor.ok && visitor.auth.provider.id === 'glm' && visitor.auth.model === 'glm-4.5',
  );

  const visitorInvalidProvider = resolveAssistantRequestAuth({
    visitorKey: 'sk-visitor',
    visitorProviderId: 'not-a-provider',
    environment: { YCT_WEB_ASSISTANT_KEY: 'sk-site' },
  });
  check(
    '访客 Key + 未知服务商返回 400',
    !visitorInvalidProvider.ok &&
      visitorInvalidProvider.status === 400 &&
      visitorInvalidProvider.code === 'invalid_provider',
  );

  const site = resolveAssistantRequestAuth({
    visitorKey: '',
    visitorProviderId: 'mimo',
    visitorModel: 'mimo-v2.6-pro',
    environment: {
      YCT_WEB_ASSISTANT_KEY: 'sk-site',
      YCT_WEB_ASSISTANT_PROVIDER: 'glm',
      YCT_WEB_ASSISTANT_MODEL: 'glm-4.5',
    },
  });
  check(
    '没有访客 Key 时使用站点默认 Key',
    site.ok && site.auth.source === 'site' && site.auth.apiKey === 'sk-site',
  );
  check(
    '站点默认模式忽略浏览器传的服务商/模型',
    site.ok && site.auth.provider.id === 'glm' && site.auth.model === 'glm-4.5',
  );

  const missing = resolveAssistantRequestAuth({ visitorKey: '', environment: {} });
  check(
    '两边都没有 Key 时返回 401',
    !missing.ok && missing.status === 401 && missing.code === 'missing_key',
  );
}

async function checkConfigRoute() {
  console.log('── 3. 公开模型配置接口 ───────────────────────');
  const originalKey = process.env.YCT_WEB_ASSISTANT_KEY;
  const originalProvider = process.env.YCT_WEB_ASSISTANT_PROVIDER;
  const originalModel = process.env.YCT_WEB_ASSISTANT_MODEL;

  try {
    delete process.env.YCT_WEB_ASSISTANT_KEY;
    delete process.env.YCT_WEB_ASSISTANT_PROVIDER;
    delete process.env.YCT_WEB_ASSISTANT_MODEL;
    // 配置接口需要读取登录态；匿名请求等价于未登录用户，只能看到 defaultKeyAvailable 而非 Key。
    const anonymousRequest = () =>
      new Request('http://localhost/api/assistant/config', {
        headers: { Accept: 'application/json' },
      });
    const unavailable = await assistantConfigRoute(anonymousRequest());
    const unavailablePayload = (await unavailable.json()) as {
      defaultKeyAvailable?: boolean;
      signedIn?: boolean;
    };
    check(
      '未配置时返回不可用',
      unavailable.status === 200 && unavailablePayload.defaultKeyAvailable === false,
    );
    check('匿名请求返回未登录', unavailablePayload.signedIn === false);

    process.env.YCT_WEB_ASSISTANT_KEY = 'sk-secret-site-key';
    process.env.YCT_WEB_ASSISTANT_PROVIDER = 'glm';
    process.env.YCT_WEB_ASSISTANT_MODEL = 'glm-4.5';
    const response = await assistantConfigRoute(anonymousRequest());
    const text = await response.text();
    const payload = JSON.parse(text) as {
      defaultKeyAvailable?: boolean;
      providerId?: string;
      model?: string;
      signedIn?: boolean;
    };
    check(
      '已配置时返回可用与服务商/模型',
      response.status === 200 &&
        payload.defaultKeyAvailable === true &&
        payload.providerId === 'glm' &&
        payload.model === 'glm-4.5',
    );
    check('匿名请求不会因此获得登录态', payload.signedIn === false);
    check('配置接口不泄露 Key', !text.includes('sk-secret-site-key'));
    check('配置接口禁止缓存', response.headers.get('cache-control') === 'no-store');
  } finally {
    if (originalKey === undefined) delete process.env.YCT_WEB_ASSISTANT_KEY;
    else process.env.YCT_WEB_ASSISTANT_KEY = originalKey;
    if (originalProvider === undefined) delete process.env.YCT_WEB_ASSISTANT_PROVIDER;
    else process.env.YCT_WEB_ASSISTANT_PROVIDER = originalProvider;
    if (originalModel === undefined) delete process.env.YCT_WEB_ASSISTANT_MODEL;
    else process.env.YCT_WEB_ASSISTANT_MODEL = originalModel;
  }
}

async function checkSuggestionsRoute() {
  console.log('── 4. 推荐项路由使用站点默认 Key ───────────────');
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.YCT_WEB_ASSISTANT_KEY;
  const originalProvider = process.env.YCT_WEB_ASSISTANT_PROVIDER;
  const originalModel = process.env.YCT_WEB_ASSISTANT_MODEL;
  const requests: Array<{
    url: string;
    headers: Headers;
    body: { model?: string };
  }> = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({
      url: String(input),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)) as { model?: string },
    });
    return Response.json({ choices: [{ message: { content: '["问A","问B","问C"]' } }] });
  }) as typeof fetch;
  resetAssistantDefaultKeyRateLimits();
  const cookie = await ensureAssistantLoginSession();

  try {
    process.env.YCT_WEB_ASSISTANT_KEY = 'sk-site';
    process.env.YCT_WEB_ASSISTANT_PROVIDER = 'glm';
    process.env.YCT_WEB_ASSISTANT_MODEL = 'glm-4.5';

    const anonymousResponse = await suggestionsRoute(
      new Request('http://127.0.0.1/api/assistant/suggestions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'followup',
          locale: 'zh-CN',
          query: '匿名推荐项',
          answer: '匿名回答',
          page: { pathname: '/', title: '首页', highlights: [] },
        }),
      }),
    );
    check(
      '未登录时推荐项返回 login_required',
      anonymousResponse.status === 401 &&
        ((await anonymousResponse.json()) as { error?: { code?: string } }).error?.code ===
          'login_required',
    );

    const request = new Request('http://127.0.0.1/api/assistant/suggestions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({
        mode: 'followup',
        locale: 'zh-CN',
        query: '中华路沿线有哪些公交站',
        answer: '沿线有 A、B 两个站。',
        page: { pathname: '/map', title: '地图', highlights: [] },
      }),
    });
    const response = await suggestionsRoute(request);
    const payload = (await response.json()) as { suggestions?: string[] };
    check(
      '没有访客 Key 时推荐项仍可用',
      response.status === 200 && Array.isArray(payload.suggestions),
    );
    check(
      '推荐项请求使用站点默认 Key',
      requests[0]?.headers.get('authorization') === 'Bearer sk-site',
    );
    check(
      '推荐项请求使用站点默认服务商/模型',
      requests[0]?.url === 'https://open.bigmodel.cn/api/paas/v4/chat/completions' &&
        requests[0]?.body.model === 'glm-4.5',
    );

    const visitorRequest = new Request('http://127.0.0.1/api/assistant/suggestions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        cookie,
        'x-yct-provider-key': 'sk-visitor',
      },
      body: JSON.stringify({
        mode: 'followup',
        locale: 'zh-CN',
        providerId: 'mimo',
        model: 'mimo-v2.6-pro',
        query: '问题',
        answer: '回答',
        page: { pathname: '/', title: '首页', highlights: [] },
      }),
    });
    const visitorResponse = await suggestionsRoute(visitorRequest);
    check(
      '访客 Key 仍优先于站点默认 Key',
      visitorResponse.status === 200 &&
        requests.at(-1)?.headers.get('authorization') === 'Bearer sk-visitor',
    );
    check(
      '访客 Key 使用自己的服务商/模型',
      requests.at(-1)?.url === 'https://api.xiaomimimo.com/v1/chat/completions' &&
        requests.at(-1)?.body.model === 'mimo-v2.6-pro',
    );
  } finally {
    globalThis.fetch = originalFetch;
    resetAssistantDefaultKeyRateLimits();
    if (originalKey === undefined) delete process.env.YCT_WEB_ASSISTANT_KEY;
    else process.env.YCT_WEB_ASSISTANT_KEY = originalKey;
    if (originalProvider === undefined) delete process.env.YCT_WEB_ASSISTANT_PROVIDER;
    else process.env.YCT_WEB_ASSISTANT_PROVIDER = originalProvider;
    if (originalModel === undefined) delete process.env.YCT_WEB_ASSISTANT_MODEL;
    else process.env.YCT_WEB_ASSISTANT_MODEL = originalModel;
  }
}

async function checkChatRouteGates() {
  console.log('── 5. 聊天路由登录 / 机器人签名 / Key 门禁 ────');
  const originalKey = process.env.YCT_WEB_ASSISTANT_KEY;
  const originalProvider = process.env.YCT_WEB_ASSISTANT_PROVIDER;
  const originalModel = process.env.YCT_WEB_ASSISTANT_MODEL;
  const originalSecret = process.env.YCT_QQ_MATERIAL_SECRET;
  const cookie = await ensureAssistantLoginSession();
  process.env.YCT_QQ_MATERIAL_SECRET = 'assistant-check-secret';

  const buildRequest = (
    options: {
      key?: string;
      providerId?: string;
      channel?: string;
      withoutCookie?: boolean;
      signature?: string;
    } = {},
  ) => {
    const rawBody = JSON.stringify({
      providerId: options.providerId,
      model: 'deepseek-v4-flash',
      locale: 'zh-CN',
      ...(options.channel ? { channel: options.channel } : {}),
      messages: [{ role: 'user', content: '你好' }],
    });
    return {
      rawBody,
      request: new Request('http://127.0.0.1/api/assistant/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(options.withoutCookie ? {} : { cookie }),
          ...(options.key ? { 'x-yct-provider-key': options.key } : {}),
          ...(options.signature ? { 'x-yct-bot-signature': options.signature } : {}),
        },
        body: rawBody,
      }),
    };
  };

  try {
    delete process.env.YCT_WEB_ASSISTANT_KEY;
    delete process.env.YCT_WEB_ASSISTANT_PROVIDER;
    delete process.env.YCT_WEB_ASSISTANT_MODEL;

    const anonymous = buildRequest({ withoutCookie: true });
    const anonymousResponse = await chatRoute(anonymous.request);
    check(
      '网页端未登录返回 login_required',
      anonymousResponse.status === 401 &&
        ((await anonymousResponse.json()) as { error?: { code?: string } }).error?.code ===
          'login_required',
    );

    const unsignedBot = buildRequest({
      channel: 'qq-group',
      withoutCookie: true,
      key: 'sk-visitor',
    });
    const unsignedBotResponse = await chatRoute(unsignedBot.request);
    check(
      '机器人 channel 缺少签名返回 bot_signature_required',
      unsignedBotResponse.status === 401 &&
        ((await unsignedBotResponse.json()) as { error?: { code?: string } }).error?.code ===
          'bot_signature_required',
    );

    const signature = createQqBotSignature({
      secret: 'assistant-check-secret',
      body: unsignedBot.rawBody,
    });
    check(
      '机器人签名通过网页端同一套 HMAC 校验',
      verifyQqBotSignature({
        secret: 'assistant-check-secret',
        signature,
        body: unsignedBot.rawBody,
      }).ok,
    );
    check(
      '机器人签名对篡改后的请求体失效',
      !verifyQqBotSignature({
        secret: 'assistant-check-secret',
        signature,
        body: `${unsignedBot.rawBody} `,
      }).ok,
    );

    const missing = await chatRoute(buildRequest().request);
    check(
      '没有访客 Key 且站点未配置时返回 missing_key',
      missing.status === 401 &&
        ((await missing.json()) as { error?: { code?: string } }).error?.code === 'missing_key',
    );

    const invalidProvider = await chatRoute(
      buildRequest({ key: 'sk-visitor', providerId: 'not-a-provider' }).request,
    );
    check(
      '访客 Key + 未知服务商返回 invalid_provider',
      invalidProvider.status === 400 &&
        ((await invalidProvider.json()) as { error?: { code?: string } }).error?.code ===
          'invalid_provider',
    );
  } finally {
    if (originalKey === undefined) delete process.env.YCT_WEB_ASSISTANT_KEY;
    else process.env.YCT_WEB_ASSISTANT_KEY = originalKey;
    if (originalProvider === undefined) delete process.env.YCT_WEB_ASSISTANT_PROVIDER;
    else process.env.YCT_WEB_ASSISTANT_PROVIDER = originalProvider;
    if (originalModel === undefined) delete process.env.YCT_WEB_ASSISTANT_MODEL;
    else process.env.YCT_WEB_ASSISTANT_MODEL = originalModel;
    if (originalSecret === undefined) delete process.env.YCT_QQ_MATERIAL_SECRET;
    else process.env.YCT_QQ_MATERIAL_SECRET = originalSecret;
  }
}

function checkRateLimit() {
  console.log('── 6. 站点默认 Key 限流与语音 Key 回退 ───────');
  resetAssistantDefaultKeyRateLimits();
  let chatAllowed = 0;
  let chatBlocked = false;
  for (let index = 0; index < 12; index += 1) {
    const result = consumeAssistantDefaultKeyRateLimit('chat', 'ip-a');
    if (result.allowed) chatAllowed += 1;
    else chatBlocked = true;
  }
  check('聊天按 IP 限流（每分钟 8 次）', chatAllowed === 8 && chatBlocked);

  resetAssistantDefaultKeyRateLimits();
  let suggestionsAllowed = 0;
  for (let index = 0; index < 25; index += 1) {
    if (consumeAssistantDefaultKeyRateLimit('suggestions', 'ip-b').allowed) suggestionsAllowed += 1;
  }
  check('推荐项按 IP 限流（每分钟 20 次）', suggestionsAllowed === 20);

  const otherIp = consumeAssistantDefaultKeyRateLimit('chat', 'ip-c');
  check('不同来源 IP 互不影响', otherIp.allowed);

  resetAssistantDefaultKeyRateLimits();

  check(
    '语音 Key 可以复用站点默认聊天 Key（DeepSeek）',
    resolveAssistantAsrApiKey('', { YCT_WEB_ASSISTANT_KEY: 'sk-chat' }) === 'sk-chat',
  );
  check(
    '站点默认服务商不是 DeepSeek 时语音不复用聊天 Key',
    resolveAssistantAsrApiKey('', {
      YCT_WEB_ASSISTANT_KEY: 'sk-chat',
      YCT_WEB_ASSISTANT_PROVIDER: 'glm',
    }) === '',
  );
  check(
    '专用语音 Key 优先于聊天 Key',
    resolveAssistantAsrApiKey('', {
      YCT_DEEPSEEK_ASR_KEY: 'sk-asr',
      YCT_WEB_ASSISTANT_KEY: 'sk-chat',
    }) === 'sk-asr',
  );
}

async function main() {
  checkSiteDefaultResolution();
  checkRequestAuth();
  await checkConfigRoute();
  await checkSuggestionsRoute();
  await checkChatRouteGates();
  checkRateLimit();

  console.log('');
  console.log(`通过 ${passed}，失败 ${failed}`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

void main();
