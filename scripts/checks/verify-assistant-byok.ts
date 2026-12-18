import assert from 'node:assert/strict';
import { test } from 'node:test';
import { POST as chatRoute } from '../../apps/web/app/api/assistant/chat/route';
import { getAssistantProvider } from '../../apps/web/lib/assistant/providers';

/**
 * 匿名 BYOK 聊天门禁 + 导航页快答预算的端到端（路由层）验证：
 * - 匿名无 Key：拒绝并提示登录/配置 Key，不请求上游；
 * - 匿名自带 Key：可以问答，上游只用访客 Key，绝不用站点默认 Key；
 * - 导航页快答：请求体关闭 thinking、收紧 max_tokens、系统提示要求一句话短答；
 * - 普通页面 BYOK：保持原有思考/输出预算。
 */

interface UpstreamCall {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}

const providerSse = 'data: {"choices":[{"delta":{"content":"你好！"}}]}\n\ndata: [DONE]\n\n';

function parseSseText(text: string): string {
  let content = '';
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const raw = line.slice(5).trim();
    if (!raw || raw === '[DONE]') continue;
    try {
      const payload = JSON.parse(raw) as { text?: unknown };
      if (typeof payload.text === 'string') content += payload.text;
    } catch {
      // ignore
    }
  }
  return content;
}

async function callChat(options: {
  visitorKey?: string;
  page?: Record<string, unknown>;
  message?: string;
  providerId?: string;
  model?: string;
}) {
  const calls: UpstreamCall[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers = new Headers(init?.headers);
    let body: Record<string, unknown> = {};
    if (typeof init?.body === 'string') {
      try {
        body = JSON.parse(init.body) as Record<string, unknown>;
      } catch {
        body = {};
      }
    }
    calls.push({ url, headers, body });
    return new Response(providerSse, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  }) as typeof fetch;

  try {
    const headers = new Headers({
      'content-type': 'application/json',
      accept: 'text/event-stream',
    });
    if (options.visitorKey) {
      headers.set('x-yct-provider-key', options.visitorKey);
    }
    const response = await chatRoute(
      new Request('http://localhost/api/assistant/chat', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          providerId: options.providerId ?? 'deepseek',
          model: options.model ?? 'deepseek-v4-flash',
          locale: 'zh-CN',
          messages: [{ role: 'user', content: options.message ?? '你好' }],
          page: options.page ?? { pathname: '/' },
        }),
      }),
    );
    const text = await response.text();
    return { status: response.status, text, content: parseSseText(text), calls };
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test('匿名 BYOK 聊天与导航快答：门禁、访客 Key 优先、快答预算', async () => {
  const originalKey = process.env.YCT_WEB_ASSISTANT_KEY;
  const originalProvider = process.env.YCT_WEB_ASSISTANT_PROVIDER;
  const originalModel = process.env.YCT_WEB_ASSISTANT_MODEL;
  const originalDeepseekKey = process.env.YCT_DEEPSEEK_API_KEY;
  process.env.YCT_WEB_ASSISTANT_KEY = 'sk-site-default-should-not-leak';
  process.env.YCT_WEB_ASSISTANT_PROVIDER = 'deepseek';
  process.env.YCT_WEB_ASSISTANT_MODEL = 'deepseek-v4-flash';
  delete process.env.YCT_DEEPSEEK_API_KEY;
  try {
    // 1) 匿名无 Key：使用站点默认模型必须先登录；不能悄悄用站点 Key。
    const anonymous = await callChat({ page: { pathname: '/' } });
    assert.equal(anonymous.status, 401, '匿名无 Key 应被拒绝');
    assert.equal(anonymous.calls.length, 0, '匿名无 Key 不应请求上游');
    assert.match(anonymous.text, /login_required|登录|模型 Key/u);

    // 2) 匿名自带 Key + 导航页：允许使用模型，上游只用访客 Key，并走快答预算。
    const navVisitor = await callChat({
      visitorKey: 'sk-visitor-nav',
      page: { pathname: '/map/navigate', title: '路线导航' },
    });
    assert.equal(navVisitor.status, 200, '匿名自带 Key 应可使用模型回答');
    assert.equal(navVisitor.calls.length, 1, '导航页短答应只调用一次模型');
    const navCall = navVisitor.calls[0]!;
    assert.match(navCall.url, /deepseek\.com\/chat\/completions/u);
    assert.equal(
      navCall.headers.get('authorization'),
      'Bearer sk-visitor-nav',
      '上游必须使用访客自己的 Key',
    );
    assert.equal(
      navCall.body.thinking && (navCall.body.thinking as { type?: string }).type,
      'disabled',
    );
    assert.equal(navCall.body.max_tokens, 600);
    assert.equal(navCall.body.stream, true);
    const navSystem = String(
      (navCall.body.messages as Array<{ role?: string; content?: string }>)?.[0]?.content ?? '',
    );
    assert.match(navSystem, /导航页的即时语音问答/u);
    assert.match(navSystem, /不要展示思考/u);
    assert.match(navVisitor.content, /你好/u, '匿名 BYOK 回答应正常流式返回');
    assert.ok(
      navVisitor.text.includes('"earlyAnswer":true'),
      '无工具的导航短答应允许客户端首句完整即提前播报',
    );

    // 2.1) 导航页但需要工具的问题：不提前播报首句，等工具结果与最终校验后再播。
    const navToolCall = await callChat({
      visitorKey: 'sk-visitor-nav-tool',
      page: {
        pathname: '/map/navigate',
        title: '路线导航',
        navigation: {
          phase: 'running',
          source: 'simulated',
          mode: 'walk',
          routeEvent: 'none',
          progress: {
            distance: 80,
            totalDistance: 400,
            remainingDistance: 320,
            remainingMinutes: 2,
          },
          nextAction: { instruction: '左转', distance: 20 },
        },
      },
      message: '临东站附近有什么好吃的',
    });
    assert.equal(navToolCall.status, 200);
    assert.ok(
      navToolCall.text.includes('"earlyAnswer":false'),
      '启用工具的导航问题不得首句提前播报（工具调用/校验可能 reset 或替换首句）',
    );

    // 3) 普通页面匿名 BYOK：不加入导航快答预算（仍按普通问答）。
    const normalVisitor = await callChat({
      visitorKey: 'sk-visitor-normal',
      page: { pathname: '/' },
    });
    assert.equal(normalVisitor.status, 200);
    assert.equal(normalVisitor.calls.length, 1);
    const normalCall = normalVisitor.calls[0]!;
    assert.equal(normalCall.body.thinking, undefined, '普通页面不强制关闭 thinking');
    assert.equal(normalCall.body.max_tokens, 1400);
    assert.equal(normalCall.headers.get('authorization'), 'Bearer sk-visitor-normal');
    assert.ok(normalVisitor.text.includes('"earlyAnswer":false'), '普通页面不提前播报');

    // 4) 即使站点配置了默认 Key，匿名无 Key 也不能回退；带访客 Key 时仍明确用访客 Key。
    assert.equal(anonymous.calls.length, 0);
    assert.equal(
      navCall.headers.get('authorization')?.includes('sk-site-default-should-not-leak'),
      false,
    );

    // 5) 显式自带 Key 的非导航页面 + 站点 Key：验证站点 Key 不泄露到访客请求。
    const normalCall2 = normalVisitor.calls[0]!;
    assert.equal(
      normalCall2.headers.get('authorization')?.includes('sk-site-default-should-not-leak'),
      false,
    );

    // 6) GLM / MiMo 匿名 BYOK + 导航快答：同样关闭 thinking，并走对应服务商端点。
    const glmCall = await callChat({
      visitorKey: 'sk-visitor-glm',
      providerId: 'glm',
      model: 'glm-4-flash',
      page: { pathname: '/map/navigate', title: '路线导航' },
    });
    assert.equal(glmCall.status, 200);
    assert.match(glmCall.calls[0]!.url, /bigmodel\.cn\/api\/paas\/v4\/chat\/completions/u);
    assert.equal(
      (glmCall.calls[0]!.body.thinking as { type?: string } | undefined)?.type,
      'disabled',
    );
    assert.equal(glmCall.calls[0]!.body.max_tokens, 600);

    const glmForcedCall = await callChat({
      visitorKey: 'sk-visitor-glm-forced',
      providerId: 'glm',
      model: 'glm-5.3',
      page: { pathname: '/map/navigate', title: '路线导航' },
    });
    assert.equal(glmForcedCall.status, 200);
    assert.equal(
      glmForcedCall.calls[0]!.body.model,
      'glm-4-flash',
      '导航快答遇到强制思考的 GLM 模型时改用可关闭思考的 glm-4-flash',
    );
    assert.equal(
      (glmForcedCall.calls[0]!.body.thinking as { type?: string } | undefined)?.type,
      'disabled',
    );
    assert.equal(glmForcedCall.calls[0]!.body.max_tokens, 600);

    // 普通页面仍保留用户选择的 GLM-5.3（不因导航快答降级模型）。
    const glmNormalCall = await callChat({
      visitorKey: 'sk-visitor-glm-normal',
      providerId: 'glm',
      model: 'glm-5.3',
      page: { pathname: '/' },
    });
    assert.equal(glmNormalCall.status, 200);
    assert.equal(glmNormalCall.calls[0]!.body.model, 'glm-5.3');
    assert.equal(glmNormalCall.calls[0]!.body.thinking, undefined);
    assert.equal(glmNormalCall.calls[0]!.body.max_tokens, 1400);

    const mimoCall = await callChat({
      visitorKey: 'sk-visitor-mimo',
      providerId: 'mimo',
      model: 'mimo-v2.6-pro',
      page: { pathname: '/map/navigate', title: '路线导航' },
    });
    assert.equal(mimoCall.status, 200);
    assert.match(mimoCall.calls[0]!.url, /xiaomimimo\.com\/v1\/chat\/completions/u);
    assert.equal(
      (mimoCall.calls[0]!.body.thinking as { type?: string } | undefined)?.type,
      'disabled',
    );
    assert.equal(mimoCall.calls[0]!.body.max_completion_tokens, 600);

    // 7) 大模型 TTS 语种能力：DeepSeek 自动识别中文/粤语/英文；GLM 只有中文；
    //    DeepSeek/MiMo 的粤语听感都不像粤语，当前不再开放用户选择；两者只保留中文/英文。
    assert.deepEqual(getAssistantProvider('deepseek')?.ttsLanguages, ['zh', 'en']);
    assert.deepEqual(getAssistantProvider('glm')?.ttsLanguages, ['zh']);
    assert.deepEqual(getAssistantProvider('mimo')?.ttsLanguages, ['zh', 'en']);
    assert.deepEqual(getAssistantProvider('deepseek')?.ttsExperimentalLanguages, []);
    assert.deepEqual(getAssistantProvider('glm')?.ttsExperimentalLanguages, []);
    assert.deepEqual(getAssistantProvider('mimo')?.ttsExperimentalLanguages, []);
  } finally {
    if (originalKey === undefined) delete process.env.YCT_WEB_ASSISTANT_KEY;
    else process.env.YCT_WEB_ASSISTANT_KEY = originalKey;
    if (originalProvider === undefined) delete process.env.YCT_WEB_ASSISTANT_PROVIDER;
    else process.env.YCT_WEB_ASSISTANT_PROVIDER = originalProvider;
    if (originalModel === undefined) delete process.env.YCT_WEB_ASSISTANT_MODEL;
    else process.env.YCT_WEB_ASSISTANT_MODEL = originalModel;
    if (originalDeepseekKey === undefined) delete process.env.YCT_DEEPSEEK_API_KEY;
    else process.env.YCT_DEEPSEEK_API_KEY = originalDeepseekKey;
  }
});
